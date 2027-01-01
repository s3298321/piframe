/**
 * Extension-agnostic example project scaffolder for onboarding.
 *
 * Creates a temporary project in a writable temp directory (e.g., `<os.tmpdir()>/piframe-example-project`)
 * using the user's real global Pi environment (never creating an isolated Pi agent dir),
 * populates it from whichever installed extensions provide `dev-fixtures/project/` or
 * `dev-fixtures/seed.mjs`, writes a generic starter `Welcome.md` if none was seeded,
 * and pre-trusts the newly created example project in Pi's `ProjectTrustStore`.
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
import { setProjectTrustDecision } from '../pi/trust'

export const EXAMPLE_PROJECT_DIR_NAME = 'piframe-example-project'
export const EXAMPLE_PROJECT_SENTINEL_REL_PATH = path.join('.piframe', 'example-project.json')

const EXAMPLE_PROJECT_SCHEMA_VERSION = 1

export interface ExampleProjectExtensionSource {
  id: string
  rootDir: string
}

export interface ScaffoldExampleProjectOptions {
  extensions: ReadonlyArray<ExampleProjectExtensionSource>
  baseDir?: string
  dirName?: string
  piAgentDir?: string
}

export interface ScaffoldExampleProjectResult {
  projectPath: string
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

function isManagedExampleProject(dirPath: string): boolean {
  return existsSync(path.join(dirPath, EXAMPLE_PROJECT_SENTINEL_REL_PATH))
}

function isEmptyDir(dirPath: string): boolean {
  return readdirSync(dirPath).length === 0
}

function copyTreeSafely(srcDir: string, destDir: string, projectRoot: string): boolean {
  if (!existsSync(srcDir)) return false
  mkdirSync(destDir, { recursive: true })
  let copiedAny = false
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store' || entry.isSymbolicLink()) continue
    const srcPath = path.join(srcDir, entry.name)
    const destPath = path.resolve(destDir, entry.name)
    if (!isWithinDir(projectRoot, destPath)) continue
    if (entry.isDirectory()) {
      if (copyTreeSafely(srcPath, destPath, projectRoot)) {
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

function resolveTargetProjectDir(baseDir: string, dirName: string): string {
  const canonicalBase = canonicalizePath(baseDir)
  const preferred = path.join(canonicalBase, dirName)
  if (!existsSync(preferred)) {
    return preferred
  }
  if (isManagedExampleProject(preferred) || isEmptyDir(preferred)) {
    rmSync(preferred, { recursive: true, force: true })
    return preferred
  }
  // Never clobber an unrelated non-empty directory that lacks our sentinel.
  for (let attempt = 1; attempt <= 50; attempt += 1) {
    const candidate = path.join(canonicalBase, `${dirName}-${Date.now()}-${attempt}`)
    if (!existsSync(candidate)) return candidate
  }
  throw new Error(`Could not allocate a clean example project directory under ${canonicalBase}.`)
}

function buildFallbackWelcomeMarkdown(): string {
  return [
    '# Welcome to the piframe Example Project',
    '',
    'This temporary example project was created so you can explore piframe right away using your main global Pi setup.',
    '',
    '## Getting Started',
    '',
    '- Open **Settings → Extensions** anytime to install or manage file viewers, workspaces, and Pi tools.',
    '- Open **Settings → Providers** to connect an AI provider for Pi chat.',
    '- When you are ready to work on your own files, use **File → Open Project…** to open any folder on disk.',
    ''
  ].join('\n')
}

export async function scaffoldExampleProject(
  options: ScaffoldExampleProjectOptions
): Promise<ScaffoldExampleProjectResult> {
  const baseDir = options.baseDir ?? tmpdir()
  const dirName = options.dirName ?? EXAMPLE_PROJECT_DIR_NAME
  mkdirSync(baseDir, { recursive: true })

  const projectDir = resolveTargetProjectDir(baseDir, dirName)
  mkdirSync(projectDir, { recursive: true })

  const sortedExtensions = [...options.extensions].sort((a, b) => a.id.localeCompare(b.id))
  const seededSet = new Set<string>()
  const warnings: string[] = []

  // Pass 1: Copy static dev-fixtures/project/ trees from installed extensions.
  for (const ext of sortedExtensions) {
    const staticProjectFixtures = path.join(ext.rootDir, 'dev-fixtures', 'project')
    if (!existsSync(staticProjectFixtures)) continue
    try {
      if (copyTreeSafely(staticProjectFixtures, projectDir, projectDir)) {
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
        seed?: (ctx: { projectDir: string; extensionDir: string }) => Promise<void> | void
      }
      if (typeof mod.seed === 'function') {
        await mod.seed({ projectDir, extensionDir: ext.rootDir })
        seededSet.add(ext.id)
      }
    } catch (err) {
      warnings.push(
        `Could not seed example files for ${ext.id}: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  // Ensure the project always has a starter file even if no installed extension ships fixtures.
  const welcomePath = path.join(projectDir, 'Welcome.md')
  if (!existsSync(welcomePath)) {
    writeFileSync(welcomePath, buildFallbackWelcomeMarkdown(), 'utf8')
  }

  const sentinelPath = path.join(projectDir, EXAMPLE_PROJECT_SENTINEL_REL_PATH)
  mkdirSync(path.dirname(sentinelPath), { recursive: true })
  writeFileSync(
    sentinelPath,
    `${JSON.stringify(
      {
        version: EXAMPLE_PROJECT_SCHEMA_VERSION,
        createdAt: new Date().toISOString(),
        seededExtensions: [...seededSet].sort()
      },
      null,
      2
    )}\n`,
    'utf8'
  )

  // Pre-trust the newly created example project in the user's global Pi ProjectTrustStore
  // so project-local `.pi/piframe-extension-data/` fixtures load cleanly on open.
  setProjectTrustDecision(projectDir, 'approved', { piAgentDir: options.piAgentDir })

  return {
    projectPath: canonicalizePath(projectDir),
    seededExtensionIds: [...seededSet].sort(),
    warnings
  }
}
