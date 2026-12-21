/**
 * Vault-scoped pi package manager service backed by upstream `DefaultPackageManager`.
 *
 * Persists package configuration strictly in `<vault>/.piframe/agent/settings.json`
 * (never trusting or reading `<vault>/.pi/settings.json`), resolves login-shell PATH
 * for packaged macOS Electron apps, and confines `npm` installs under macOS Seatbelt
 * so postinstall scripts cannot access excluded vault files or host secrets.
 */

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  DefaultPackageManager,
  type ResolvedPaths,
  SettingsManager
} from '@earendil-works/pi-coding-agent'
import type { PluginPackageInfo, PluginPackageProgressEvent } from '../../shared/types'
import { generatePackageInstallSeatbeltProfile } from './shadow-workspace'

type VaultSettingsScope = 'global' | 'project'
interface VaultSettingsStorage {
  withLock(scope: VaultSettingsScope, fn: (current: string | undefined) => string | undefined): void
}

/**
 * Custom SettingsStorage for pi's SettingsManager:
 * - `"global"` scope maps strictly to `<vault>/.piframe/agent/settings.json`.
 * - `"project"` scope is an empty, non-persisted stub so `<vault>/.pi/settings.json`
 *   is never read, written, or auto-executed.
 */
export class VaultAgentSettingsStorage implements VaultSettingsStorage {
  private readonly settingsPath: string

  constructor(agentDir: string) {
    this.settingsPath = join(agentDir, 'settings.json')
  }

  getSettingsPath(): string {
    return this.settingsPath
  }

  withLock(scope: VaultSettingsScope, fn: (current: string | undefined) => string | undefined): void {
    if (scope === 'project') {
      fn(undefined)
      return
    }
    const current = existsSync(this.settingsPath)
      ? readFileSync(this.settingsPath, 'utf-8')
      : undefined
    const next = fn(current)
    if (next !== undefined) {
      mkdirSync(dirname(this.settingsPath), { recursive: true, mode: 0o700 })
      const tmpPath = `${this.settingsPath}.${process.pid}.tmp`
      writeFileSync(tmpPath, next, { encoding: 'utf-8', mode: 0o600 })
      writeFileSync(this.settingsPath, next, { encoding: 'utf-8', mode: 0o600 })
      try {
        rmSync(tmpPath, { force: true })
      } catch {
        // ignore
      }
    }
  }
}

let cachedShellPath: string | null = null

/**
 * Resolve login-shell PATH on macOS so packaged Electron apps launched from Finder can
 * locate Homebrew / nvm / fnm / volta `npm` and `git` binaries.
 */
export function resolveHostPath(): string {
  const currentPath = process.env.PATH ?? ''
  if (process.platform !== 'darwin') return currentPath
  if (cachedShellPath !== null) return cachedShellPath

  // Fast path: if npm and git are already reachable on PATH, skip spawning a login shell.
  if (findExecutableInPath('npm', currentPath) && findExecutableInPath('git', currentPath)) {
    cachedShellPath = currentPath
    return cachedShellPath
  }

  const commonPrefixes = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']
  const quickMerged = [...new Set([...currentPath.split(':'), ...commonPrefixes].filter(Boolean))].join(':')
  if (findExecutableInPath('npm', quickMerged) && findExecutableInPath('git', quickMerged)) {
    cachedShellPath = quickMerged
    return cachedShellPath
  }

  let resolved = currentPath
  try {
    const shell = process.env.SHELL && existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/zsh'
    const res = spawnSync(shell, ['-lc', 'printf %s "$PATH"'], {
      encoding: 'utf-8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    if (res.status === 0 && res.stdout && res.stdout.trim().length > 0) {
      resolved = res.stdout.trim()
    }
  } catch {
    // fall back to current PATH + common prefixes
  }

  const parts = new Set<string>()
  for (const segment of [...resolved.split(':'), ...currentPath.split(':'), ...commonPrefixes]) {
    if (segment && segment.trim()) parts.add(segment.trim())
  }
  cachedShellPath = [...parts].join(':')
  return cachedShellPath
}

function findExecutableInPath(binaryName: string, pathEnv: string): string | null {
  for (const dir of pathEnv.split(':')) {
    if (!dir) continue
    const candidate = join(dir, binaryName)
    if (existsSync(candidate)) return candidate
  }
  return null
}

function readPackageVersion(installedPath?: string): string | undefined {
  if (!installedPath) return undefined
  const pkgJsonPath = join(installedPath, 'package.json')
  if (!existsSync(pkgJsonPath)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(pkgJsonPath, 'utf-8')) as { version?: unknown }
    return typeof parsed.version === 'string' ? parsed.version : undefined
  } catch {
    return undefined
  }
}

export class PluginPackageService {
  private readonly vaultPath: string
  private readonly agentDir: string
  private readonly storage: VaultAgentSettingsStorage
  private readonly settingsManager: SettingsManager
  private readonly packageManager: DefaultPackageManager
  private readonly installProfilePath: string
  private readonly progressListeners = new Set<(event: PluginPackageProgressEvent) => void>()

  constructor(vaultPath: string) {
    this.vaultPath = vaultPath
    this.agentDir = join(vaultPath, '.piframe', 'agent')
    mkdirSync(this.agentDir, { recursive: true, mode: 0o700 })

    const vaultHash = createHash('sha256').update(vaultPath).digest('hex').slice(0, 12)
    const profileDir = join(tmpdir(), 'piframe-pkg-sandbox')
    mkdirSync(profileDir, { recursive: true, mode: 0o700 })
    this.installProfilePath = join(profileDir, `${vaultHash}-${process.pid}.sb`)

    this.storage = new VaultAgentSettingsStorage(this.agentDir)
    this.settingsManager = SettingsManager.fromStorage(this.storage, { projectTrusted: false })

    this.packageManager = new DefaultPackageManager({
      cwd: this.vaultPath,
      agentDir: this.agentDir,
      settingsManager: this.settingsManager,
      commandOutput: 'capture'
    })
    this.packageManager.setProgressCallback((event) => {
      const forwarded: PluginPackageProgressEvent = {
        type: event.type,
        action: event.action,
        source: event.source,
        message: event.message
      }
      for (const listener of this.progressListeners) {
        try {
          listener(forwarded)
        } catch {
          // isolate listener errors
        }
      }
    })
  }

  getAgentDir(): string {
    return this.agentDir
  }

  getSettingsManager(): SettingsManager {
    return this.settingsManager
  }

  onProgress(handler: (event: PluginPackageProgressEvent) => void): () => void {
    this.progressListeners.add(handler)
    return () => {
      this.progressListeners.delete(handler)
    }
  }

  /**
   * Configure pi's `npmCommand` override so npm invocations run through macOS Seatbelt,
   * denying access to excluded vault files and host secrets during install/postinstall.
   */
  private configureSandboxedNpmCommand(): void {
    const hostPath = resolveHostPath()
    if (hostPath && hostPath !== process.env.PATH) {
      process.env.PATH = hostPath
    }

    const npmBin = findExecutableInPath('npm', hostPath) ?? 'npm'
    if (process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec')) {
      const npmDir = join(this.agentDir, 'npm')
      const gitDir = join(this.agentDir, 'git')
      mkdirSync(npmDir, { recursive: true, mode: 0o700 })
      mkdirSync(gitDir, { recursive: true, mode: 0o700 })
      const profile = generatePackageInstallSeatbeltProfile({
        realVaultPath: this.vaultPath,
        allowedWriteDirs: [npmDir, gitDir],
        allowSshRead: false
      })
      writeFileSync(this.installProfilePath, profile, { encoding: 'utf-8', mode: 0o600 })
      this.settingsManager.applyOverrides({
        npmCommand: ['/usr/bin/sandbox-exec', '-f', this.installProfilePath, npmBin]
      })
    } else if (npmBin !== 'npm') {
      this.settingsManager.applyOverrides({
        npmCommand: [npmBin]
      })
    }
  }

  async resolveResources(): Promise<ResolvedPaths> {
    await this.settingsManager.reload()
    return this.packageManager.resolve()
  }

  listConfiguredPackages(): PluginPackageInfo[] {
    const configured = this.packageManager.listConfiguredPackages()
    return configured
      .filter((pkg) => pkg.scope === 'user')
      .map((pkg) => ({
        source: pkg.source,
        scope: pkg.scope,
        filtered: pkg.filtered,
        installedPath: pkg.installedPath,
        version: readPackageVersion(pkg.installedPath)
      }))
  }

  async install(source: string): Promise<void> {
    const trimmed = source.trim()
    if (!trimmed) {
      throw new Error('Package source cannot be empty.')
    }
    this.configureSandboxedNpmCommand()
    await this.packageManager.installAndPersist(trimmed, { local: false })
    await this.settingsManager.flush()
  }

  async remove(source: string): Promise<boolean> {
    const trimmed = source.trim()
    if (!trimmed) return false
    this.configureSandboxedNpmCommand()
    const removed = await this.packageManager.removeAndPersist(trimmed, { local: false })
    await this.settingsManager.flush()
    return removed
  }

  async update(source?: string): Promise<void> {
    this.configureSandboxedNpmCommand()
    await this.packageManager.update(source?.trim() || undefined)
    await this.settingsManager.flush()
  }

  async checkUpdates(): Promise<Array<{ source: string; displayName: string; type: 'npm' | 'git'; scope: 'user' | 'project' }>> {
    this.configureSandboxedNpmCommand()
    return this.packageManager.checkForAvailableUpdates()
  }

  /**
   * Persist per-extension enable/disable state inside `<vault>/.piframe/agent/settings.json`
   * using a custom `piframeDisabledExtensions` array in our settings file (cleanly isolated from
   * upstream pi settings keys).
   */
  getDisabledExtensionIds(): Set<string> {
    const settingsPath = this.storage.getSettingsPath()
    if (!existsSync(settingsPath)) return new Set()
    try {
      const raw = JSON.parse(readFileSync(settingsPath, 'utf-8')) as {
        piframeDisabledExtensions?: unknown
      }
      if (!Array.isArray(raw.piframeDisabledExtensions)) return new Set()
      return new Set(
        raw.piframeDisabledExtensions.filter((v): v is string => typeof v === 'string' && v.length > 0)
      )
    } catch {
      return new Set()
    }
  }

  async setExtensionEnabled(extensionKey: string, enabled: boolean): Promise<void> {
    const disabled = this.getDisabledExtensionIds()
    if (enabled) {
      disabled.delete(extensionKey)
    } else {
      disabled.add(extensionKey)
    }
    this.storage.withLock('global', (current) => {
      let parsed: Record<string, unknown> = {}
      if (current) {
        try {
          parsed = JSON.parse(current) as Record<string, unknown>
        } catch {
          parsed = {}
        }
      }
      parsed.piframeDisabledExtensions = [...disabled].sort()
      return JSON.stringify(parsed, null, 2) + '\n'
    })
  }

  dispose(): void {
    try {
      if (existsSync(this.installProfilePath)) {
        rmSync(this.installProfilePath, { force: true })
      }
    } catch {
      // ignore cleanup error
    }
  }
}
