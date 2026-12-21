/**
 * Locates the user's independently installed `pi` CLI binary and probes its version.
 *
 * On macOS GUI launches (Finder / Dock), Electron inherits a minimal PATH that omits
 * Homebrew, nvm, fnm, volta, bun, and npm-global directories. We probe the login shell
 * PATH once and check common installation directories as a fallback.
 */

import { execFile } from 'node:child_process'
import { accessSync, constants as fsConstants } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import type { PiInstallStatus } from '../../shared/types'

const VERSION_TIMEOUT_MS = 4_000
const LOGIN_SHELL_TIMEOUT_MS = 3_000

const COMMON_FALLBACK_DIRS = [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '.local/bin',
  '.bun/bin',
  '.npm-global/bin',
  '.volta/bin',
  '.asdf/shims',
  '.mise/shims'
]

export interface PiDiscoveryResult {
  status: PiInstallStatus
  /** Resolved PATH string (enriched with login-shell PATH when available) for spawning `pi`. */
  resolvedPathEnv: string
}

export interface DiscoverPiOptions {
  configuredPath?: string | null
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  homeDir?: string
  /** Optional override for login shell PATH probe (used in tests). */
  probeLoginShellPath?: () => Promise<string | null>
  /** Optional override for `<bin> --version` probe (used in tests). */
  probeVersion?: (binaryPath: string, pathEnv: string) => Promise<{ ok: boolean; version: string | null; error?: string }>
}

function isExecutableFile(candidate: string): boolean {
  try {
    accessSync(candidate, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

function splitPathDirs(rawPath: string | undefined, delimiter: string): string[] {
  if (!rawPath) return []
  return rawPath
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
}

function mergePathStrings(parts: Array<string | undefined | null>, delimiter: string): string {
  const seen = new Set<string>()
  const merged: string[] = []
  for (const raw of parts) {
    for (const dir of splitPathDirs(raw ?? undefined, delimiter)) {
      if (!seen.has(dir)) {
        seen.add(dir)
        merged.push(dir)
      }
    }
  }
  return merged.join(delimiter)
}

function findInDirs(dirs: readonly string[], binName: string): string | null {
  for (const dir of dirs) {
    const candidate = path.join(dir, binName)
    if (isExecutableFile(candidate)) {
      return candidate
    }
  }
  return null
}

function parseVersionOutput(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const semverMatch = /(\d+\.\d+\.\d+(?:[-+][^\s]+)?)/.exec(trimmed)
  if (semverMatch) return semverMatch[1]!
  const firstLine = trimmed.split(/\r?\n/)[0]?.trim()
  return firstLine || null
}

let cachedLoginShellPath: string | null | undefined

async function defaultProbeLoginShellPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): Promise<string | null> {
  if (platform === 'win32') return null
  if (cachedLoginShellPath !== undefined) return cachedLoginShellPath

  const shell = env.SHELL?.trim() || '/bin/zsh'
  const marker = '__PIFRAME_PATH__'

  const result = await new Promise<string | null>((resolve) => {
    const child = execFile(
      shell,
      ['-ilc', `printf '%s%s%s' '${marker}' "$PATH" '${marker}'`],
      {
        env,
        timeout: LOGIN_SHELL_TIMEOUT_MS,
        maxBuffer: 64 * 1024
      },
      (err, stdout) => {
        if (err || !stdout) {
          resolve(null)
          return
        }
        const start = stdout.indexOf(marker)
        const end = stdout.lastIndexOf(marker)
        if (start >= 0 && end > start) {
          const extracted = stdout.slice(start + marker.length, end).trim()
          resolve(extracted.length > 0 ? extracted : null)
          return
        }
        resolve(null)
      }
    )
    child.stdin?.end()
  })

  cachedLoginShellPath = result
  return result
}

async function defaultProbeVersion(
  binaryPath: string,
  pathEnv: string,
  baseEnv: NodeJS.ProcessEnv
): Promise<{ ok: boolean; version: string | null; error?: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      binaryPath,
      ['--version'],
      {
        env: { ...baseEnv, PATH: pathEnv },
        timeout: VERSION_TIMEOUT_MS,
        maxBuffer: 64 * 1024
      },
      (err, stdout, stderr) => {
        if (err) {
          const detail = stderr?.trim() || err.message || 'Failed to execute pi --version'
          resolve({ ok: false, version: null, error: detail })
          return
        }
        const version = parseVersionOutput(stdout) ?? parseVersionOutput(stderr)
        resolve({ ok: true, version })
      }
    )
    child.stdin?.end()
  })
}

export function resetLoginShellPathCache(): void {
  cachedLoginShellPath = undefined
}

export async function discoverPiBinary(options: DiscoverPiOptions = {}): Promise<PiDiscoveryResult> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const home = options.homeDir ?? homedir()
  const delimiter = platform === 'win32' ? ';' : ':'
  const binName = platform === 'win32' ? 'pi.cmd' : 'pi'
  const configuredPath =
    typeof options.configuredPath === 'string' && options.configuredPath.trim().length > 0
      ? options.configuredPath.trim()
      : null

  const fallbackDirs = COMMON_FALLBACK_DIRS.map((dir) =>
    path.isAbsolute(dir) ? dir : path.join(home, dir)
  )

  const probeVersion =
    options.probeVersion ?? ((bin: string, pathEnv: string) => defaultProbeVersion(bin, pathEnv, env))

  // 1. Explicit user-configured path takes priority.
  if (configuredPath) {
    const resolvedConfigured = configuredPath.startsWith('~/')
      ? path.join(home, configuredPath.slice(2))
      : path.resolve(configuredPath)
    const loginPath =
      (await (options.probeLoginShellPath
        ? options.probeLoginShellPath()
        : defaultProbeLoginShellPath(env, platform))) ?? null
    const pathEnv = mergePathStrings(
      [path.dirname(resolvedConfigured), env.PATH, loginPath, fallbackDirs.join(delimiter)],
      delimiter
    )

    if (!isExecutableFile(resolvedConfigured)) {
      return {
        resolvedPathEnv: pathEnv,
        status: {
          installed: false,
          binaryPath: null,
          configuredPath,
          version: null,
          source: 'configured',
          error: `Configured pi binary is not executable or does not exist: ${configuredPath}`
        }
      }
    }

    const probe = await probeVersion(resolvedConfigured, pathEnv)
    if (!probe.ok) {
      return {
        resolvedPathEnv: pathEnv,
        status: {
          installed: false,
          binaryPath: resolvedConfigured,
          configuredPath,
          version: null,
          source: 'configured',
          error: probe.error ?? 'Failed to verify configured pi binary.'
        }
      }
    }

    return {
      resolvedPathEnv: pathEnv,
      status: {
        installed: true,
        binaryPath: resolvedConfigured,
        configuredPath,
        version: probe.version,
        source: 'configured'
      }
    }
  }

  // 2. Check current process PATH.
  const processDirs = splitPathDirs(env.PATH, delimiter)
  let foundPath = findInDirs(processDirs, binName)
  let source: PiInstallStatus['source'] = foundPath ? 'path' : 'none'

  // 3. Probe login shell PATH (needed on macOS Finder/Dock GUI launches).
  let loginPath: string | null = null
  if (!foundPath) {
    loginPath = await (options.probeLoginShellPath
      ? options.probeLoginShellPath()
      : defaultProbeLoginShellPath(env, platform))
    if (loginPath) {
      const hit = findInDirs(splitPathDirs(loginPath, delimiter), binName)
      if (hit) {
        foundPath = hit
        source = 'login-shell'
      }
    }
  }

  // 4. Common fallback install directories.
  if (!foundPath) {
    const hit = findInDirs(fallbackDirs, binName)
    if (hit) {
      foundPath = hit
      source = 'common-path'
    }
  }

  const resolvedPathEnv = mergePathStrings(
    [
      foundPath ? path.dirname(foundPath) : null,
      env.PATH,
      loginPath,
      fallbackDirs.join(delimiter)
    ],
    delimiter
  )

  if (!foundPath) {
    return {
      resolvedPathEnv,
      status: {
        installed: false,
        binaryPath: null,
        configuredPath: null,
        version: null,
        source: 'none'
      }
    }
  }

  const probe = await probeVersion(foundPath, resolvedPathEnv)
  if (!probe.ok) {
    return {
      resolvedPathEnv,
      status: {
        installed: false,
        binaryPath: foundPath,
        configuredPath: null,
        version: null,
        source,
        error: probe.error ?? `Found pi at ${foundPath}, but --version failed.`
      }
    }
  }

  return {
    resolvedPathEnv,
    status: {
      installed: true,
      binaryPath: foundPath,
      configuredPath: null,
      version: probe.version,
      source
    }
  }
}
