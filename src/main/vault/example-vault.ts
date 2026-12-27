/**
 * Extension-agnostic example vault scaffolder for onboarding.
 *
 * Creates a temporary vault in a writable temp directory (e.g., `<os.tmpdir()>/piframe-example-vault`)
 * using the user's real global Pi environment (never creating an isolated Pi agent dir),
 * populates it from whichever installed extensions provide `dev-fixtures/vault/` or
 * `dev-fixtures/seed.mjs`, writes a generic starter `Welcome.md` if none was seeded,
 * and pre-trusts the newly created example vault in Pi's `ProjectTrustStore`.
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { setVaultTrustDecision } from '../pi/trust'

export const EXAMPLE_VAULT_DIR_NAME = 'piframe-example-vault'
export const EXAMPLE_VAULT_SENTINEL_REL_PATH = path.join('.piframe', 'example-vault.json')

const EXAMPLE_VAULT_SCHEMA_VERSION = 1

export interface ExampleVaultExtensionSource {
  id: string
  rootDir: string
}

export interface ScaffoldExampleVaultOptions {
  extensions: ReadonlyArray<ExampleVaultExtensionSource>
  baseDir?: string
  dirName?: string
  piAgentDir?: string
}

export interface ScaffoldExampleVaultResult {
  vaultPath: string
  seededExtensionIds: string[]
  warnings: string[]
}

function canonicalizePath(target: string): string {
  const resolved = path.resolve(target)
  if (existsSync(resolved)) {
    return realpathSync(resolved)
  }
  const missingSegments: string[] = []
  let current = resolved
  while (!existsSync(current)) {
    const parent = path.dirname(current)
    if (parent === current) break
    missingSegments.unshift(path.basename(current))
    current = parent
  }
  const realBase = existsSync(current) ? realpathSync(current) : current
  return path.join(realBase, ...missingSegments)
}

function isWithinDir(rootDir: string, candidatePath: string): boolean {
  const rel = path.relative(rootDir, candidatePath)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function isManagedExampleVault(dirPath: string): boolean {
  return existsSync(path.join(dirPath, EXAMPLE_VAULT_SENTINEL_REL_PATH))
}

function isEmptyDir(dirPath: string): boolean {
  return readdirSync(dirPath).length === 0
}

function copyTreeSafely(srcDir: string, destDir: string, vaultRoot: string): boolean {
  if (!existsSync(srcDir)) return false
  mkdirSync(destDir, { recursive: true })
  let copiedAny = false
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store' || entry.isSymbolicLink()) continue
    const srcPath = path.join(srcDir, entry.name)
    const destPath = path.resolve(destDir, entry.name)
    if (!isWithinDir(vaultRoot, destPath)) continue
    if (entry.isDirectory()) {
      if (copyTreeSafely(srcPath, destPath, vaultRoot)) {
        copiedAny = true
      }
    } else if (entry.isFile()) {
      mkdirSync(path.dirname(destPath), { recursive: true })
      copyFileSync(srcPath, destPath)
      copiedAny = true
    }
  }
  return copiedAny
}

function resolveTargetVaultDir(baseDir: string, dirName: string): string {
  const canonicalBase = canonicalizePath(baseDir)
  const preferred = path.join(canonicalBase, dirName)
  if (!existsSync(preferred)) {
    return preferred
  }
  if (isManagedExampleVault(preferred) || isEmptyDir(preferred)) {
    rmSync(preferred, { recursive: true, force: true })
    return preferred
  }
  // Never clobber an unrelated non-empty directory that lacks our sentinel.
  for (let attempt = 1; attempt <= 50; attempt += 1) {
    const candidate = path.join(canonicalBase, `${dirName}-${Date.now()}-${attempt}`)
    if (!existsSync(candidate)) return candidate
  }
  throw new Error(`Could not allocate a clean example vault directory under ${canonicalBase}.`)
}

function buildFallbackWelcomeMarkdown(): string {
  return [
    '# Welcome to the piframe Example Vault',
    '',
    'This temporary example vault was created so you can explore piframe right away using your main global Pi setup.',
    '',
    '## Getting Started',
    '',
    '- Open **Settings → Extensions** anytime to install or manage file viewers, workspaces, and Pi tools.',
    '- Open **Settings → Providers** to connect an AI provider for Pi chat.',
    '- When you are ready to work on your own files, use **File → Open Vault…** to open any folder on disk.',
    ''
  ].join('\n')
}

export async function scaffoldExampleVault(
  options: ScaffoldExampleVaultOptions
): Promise<ScaffoldExampleVaultResult> {
  const baseDir = options.baseDir ?? tmpdir()
  const dirName = options.dirName ?? EXAMPLE_VAULT_DIR_NAME
  mkdirSync(baseDir, { recursive: true })

  const vaultDir = resolveTargetVaultDir(baseDir, dirName)
  mkdirSync(vaultDir, { recursive: true })

  const sortedExtensions = [...options.extensions].sort((a, b) => a.id.localeCompare(b.id))
  const seededSet = new Set<string>()
  const warnings: string[] = []

  // Pass 1: Copy static dev-fixtures/vault/ trees from installed extensions.
  for (const ext of sortedExtensions) {
    const staticVaultFixtures = path.join(ext.rootDir, 'dev-fixtures', 'vault')
    if (!existsSync(staticVaultFixtures)) continue
    try {
      if (copyTreeSafely(staticVaultFixtures, vaultDir, vaultDir)) {
        seededSet.add(ext.id)
      }
    } catch (err) {
      warnings.push(
        `Could not copy example fixtures for ${ext.id}: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  // Pass 2: Run optional dynamic dev-fixtures/seed.mjs hooks from installed extensions.
  for (const ext of sortedExtensions) {
    const seedPath = path.join(ext.rootDir, 'dev-fixtures', 'seed.mjs')
    if (!existsSync(seedPath)) continue
    try {
      const moduleUrl = `${pathToFileURL(seedPath).href}?t=${Date.now()}`
      const mod = (await import(/* @vite-ignore */ moduleUrl)) as {
        seed?: (ctx: { vaultDir: string; extensionDir: string }) => Promise<void> | void
      }
      if (typeof mod.seed === 'function') {
        await mod.seed({ vaultDir, extensionDir: ext.rootDir })
        seededSet.add(ext.id)
      }
    } catch (err) {
      warnings.push(
        `Could not seed example files for ${ext.id}: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  // Ensure the vault always has a starter file even if no installed extension ships fixtures.
  const welcomePath = path.join(vaultDir, 'Welcome.md')
  if (!existsSync(welcomePath)) {
    writeFileSync(welcomePath, buildFallbackWelcomeMarkdown(), 'utf8')
  }

  const sentinelPath = path.join(vaultDir, EXAMPLE_VAULT_SENTINEL_REL_PATH)
  mkdirSync(path.dirname(sentinelPath), { recursive: true })
  writeFileSync(
    sentinelPath,
    `${JSON.stringify(
      {
        version: EXAMPLE_VAULT_SCHEMA_VERSION,
        createdAt: new Date().toISOString(),
        seededExtensions: [...seededSet].sort()
      },
      null,
      2
    )}\n`,
    'utf8'
  )

  // Pre-trust the newly created example vault in the user's global Pi ProjectTrustStore
  // so vault-local `.pi/piframe-extension-data/` fixtures load cleanly on open.
  setVaultTrustDecision(vaultDir, 'approved', { piAgentDir: options.piAgentDir })

  return {
    vaultPath: canonicalizePath(vaultDir),
    seededExtensionIds: [...seededSet].sort(),
    warnings
  }
}
