/**
 * Standard Pi package manager service backed directly by upstream `DefaultPackageManager`
 * and `SettingsManager` pointing at global `<agentDir>/settings.json` and vault-local
 * `<vault>/.pi/settings.json`.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import {
  DefaultPackageManager,
  type ResolvedPaths,
  SettingsManager
} from '@earendil-works/pi-coding-agent'
import type {
  PiPackageInfo,
  PiPackageProgressEvent,
  PiPackageScope
} from '../../shared/types'
import { ensurePiAgentPaths } from './agent-dir'

let cachedShellPath: string | null = null

function findExecutableInPath(binaryName: string, pathEnv: string): string | null {
  for (const dir of pathEnv.split(':')) {
    if (!dir) continue
    if (existsSync(join(dir, binaryName))) return join(dir, binaryName)
  }
  return null
}

/**
 * Resolves login-shell PATH on macOS so packaged Electron apps launched from Finder can
 * locate Homebrew / nvm / fnm / volta `npm` and `git` binaries.
 */
export function resolveHostPath(): string {
  const currentPath = process.env.PATH ?? ''
  if (process.platform !== 'darwin') return currentPath
  if (cachedShellPath !== null) return cachedShellPath

  if (findExecutableInPath('npm', currentPath) && findExecutableInPath('git', currentPath)) {
    cachedShellPath = currentPath
    return cachedShellPath
  }

  const commonPrefixes = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']
  const quickMerged = [
    ...new Set([...currentPath.split(':'), ...commonPrefixes].filter(Boolean))
  ].join(':')
  if (findExecutableInPath('npm', quickMerged) && findExecutableInPath('git', quickMerged)) {
    cachedShellPath = quickMerged
    return cachedShellPath
  }

  let resolved = currentPath
  try {
    const shell =
      process.env.SHELL && existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/zsh'
    const res = spawnSync(shell, ['-lc', 'printf %s "$PATH"'], {
      encoding: 'utf-8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    if (res.status === 0 && res.stdout && res.stdout.trim().length > 0) {
      resolved = res.stdout.trim()
    }
  } catch {
    // Fall back to current PATH + common prefixes.
  }

  const parts = new Set<string>()
  for (const segment of [...resolved.split(':'), ...currentPath.split(':'), ...commonPrefixes]) {
    if (segment && segment.trim()) parts.add(segment.trim())
  }
  cachedShellPath = [...parts].join(':')
  return cachedShellPath
}

function isRemotePackageSource(source: string): boolean {
  return /^(npm:|git:|https?:\/\/|ssh:\/\/|git@)/iu.test(source.trim())
}

function resolveConfiguredLocalPath(
  source: string,
  scope: PiPackageScope,
  cwd: string,
  agentDir: string
): string | undefined {
  const trimmed = source.trim()
  if (!trimmed || isRemotePackageSource(trimmed)) return undefined
  let expanded = trimmed
  if (trimmed === '~') {
    expanded = os.homedir()
  } else if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    expanded = join(os.homedir(), trimmed.slice(2))
  }
  if (isAbsolute(expanded)) return resolve(expanded)
  const baseDir = scope === 'project' ? join(cwd, '.pi') : agentDir
  return resolve(baseDir, expanded)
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

export interface PiPackageServiceOptions {
  cwd: string
  agentDir?: string
  projectTrusted: boolean
}

export class PiPackageService {
  readonly cwd: string
  readonly agentDir: string
  private readonly settingsManager: SettingsManager
  private readonly packageManager: DefaultPackageManager
  private readonly progressListeners = new Set<(event: PiPackageProgressEvent) => void>()

  constructor(options: PiPackageServiceOptions) {
    this.cwd = options.cwd
    this.agentDir = ensurePiAgentPaths(options.agentDir).agentDir
    this.settingsManager = SettingsManager.create(this.cwd, this.agentDir, {
      projectTrusted: options.projectTrusted
    })
    this.packageManager = new DefaultPackageManager({
      cwd: this.cwd,
      agentDir: this.agentDir,
      settingsManager: this.settingsManager,
      commandOutput: 'capture'
    })
    this.packageManager.setProgressCallback((event) => {
      const forwarded: PiPackageProgressEvent = {
        type: event.type,
        action: event.action,
        source: event.source,
        message: event.message
      }
      for (const listener of this.progressListeners) {
        try {
          listener(forwarded)
        } catch {
          // Isolate listener errors.
        }
      }
    })
  }

  getSettingsManager(): SettingsManager {
    return this.settingsManager
  }

  setProjectTrusted(trusted: boolean): void {
    this.settingsManager.setProjectTrusted(trusted)
  }

  onProgress(handler: (event: PiPackageProgressEvent) => void): () => void {
    this.progressListeners.add(handler)
    return () => {
      this.progressListeners.delete(handler)
    }
  }

  private ensureHostPath(): void {
    const hostPath = resolveHostPath()
    if (hostPath && hostPath !== process.env.PATH) {
      process.env.PATH = hostPath
    }
    const npmBin = findExecutableInPath('npm', hostPath)
    if (npmBin && npmBin !== 'npm') {
      this.settingsManager.applyOverrides({ npmCommand: [npmBin] })
    }
  }

  async resolveResources(): Promise<ResolvedPaths> {
    await this.settingsManager.reload()
    return this.packageManager.resolve()
  }

  listConfiguredPackages(): PiPackageInfo[] {
    const configured = this.packageManager.listConfiguredPackages()
    return configured.map((pkg) => {
      const resolvedPath =
        pkg.installedPath ??
        resolveConfiguredLocalPath(pkg.source, pkg.scope, this.cwd, this.agentDir)
      return {
        source: pkg.source,
        scope: pkg.scope,
        filtered: pkg.filtered,
        installedPath: pkg.installedPath,
        ...(resolvedPath ? { resolvedPath } : {}),
        version: readPackageVersion(pkg.installedPath)
      }
    })
  }

  async install(source: string, scope: PiPackageScope): Promise<PiPackageInfo[]> {
    const trimmed = source.trim()
    if (!trimmed) {
      throw new Error('Package source cannot be empty.')
    }
    this.ensureHostPath()
    if (scope === 'project' && !this.settingsManager.isProjectTrusted()) {
      throw new Error('Trust this vault’s .pi/ folder before installing vault-local packages.')
    }
    await this.packageManager.installAndPersist(trimmed, { local: scope === 'project' })
    await this.settingsManager.flush()
    return this.listConfiguredPackages()
  }

  async remove(source: string, scope: PiPackageScope): Promise<PiPackageInfo[]> {
    const trimmed = source.trim()
    if (!trimmed) {
      return this.listConfiguredPackages()
    }
    this.ensureHostPath()
    await this.packageManager.removeAndPersist(trimmed, { local: scope === 'project' })
    await this.settingsManager.flush()
    return this.listConfiguredPackages()
  }

  async update(source?: string): Promise<PiPackageInfo[]> {
    this.ensureHostPath()
    await this.packageManager.update(source?.trim() || undefined)
    await this.settingsManager.flush()
    return this.listConfiguredPackages()
  }
}
