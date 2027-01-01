/**
 * Main-process PTY lifecycle manager for integrated project terminals.
 *
 * - Spawns interactive login shells rooted in the active project directory.
 * - Isolates sessions strictly by owning BrowserWindow (`ownerWindowId`).
 * - Coalesces rapid PTY output chunks to avoid flooding Electron IPC.
 * - Guarantees deterministic cleanup on window close, reload, project switch, and app quit.
 */

import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, win32 } from 'node:path'
import type {
  TerminalCreateOptions,
  TerminalDataEvent,
  TerminalExitEvent,
  TerminalSessionInfo
} from '../../shared/types'
import { resolveProjectPath } from '../project/paths'

const DEFAULT_COLS = 80
const DEFAULT_ROWS = 24
const MIN_COLS = 2
const MAX_COLS = 500
const MIN_ROWS = 1
const MAX_ROWS = 200
const OUTPUT_FLUSH_DELAY_MS = 8
const OUTPUT_MAX_BUFFERED_CHARS = 32 * 1024

export interface PtyDisposable {
  dispose(): void
}

export interface PtyProcessLike {
  readonly pid: number
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(signal?: string): void
  onData(listener: (data: string) => void): PtyDisposable
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): PtyDisposable
}

export interface PtySpawnOptions {
  name?: string
  cols?: number
  rows?: number
  cwd?: string
  env?: Record<string, string | undefined>
}

export type PtySpawnFn = (
  file: string,
  args: string[],
  options: PtySpawnOptions
) => PtyProcessLike

export interface TerminalManagerOptions {
  getProjectPath: () => string | null
  onData: (ownerWindowId: number, event: TerminalDataEvent) => void
  onExit: (ownerWindowId: number, event: TerminalExitEvent) => void
  /** Injectable PTY factory for deterministic unit tests. */
  ptySpawn?: PtySpawnFn
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  flushDelayMs?: number
}

interface ManagedTerminalSession {
  id: string
  ownerWindowId: number
  pty: PtyProcessLike
  title: string
  shell: string
  cwd: string
  disposables: PtyDisposable[]
  pendingOutput: string
  flushTimer: ReturnType<typeof setTimeout> | null
  disposed: boolean
}

let cachedNodePtySpawn: PtySpawnFn | null = null
let spawnHelperChecked = false

function ensureSpawnHelperExecutable(nodePtyEntryPath: string): void {
  if (spawnHelperChecked || process.platform === 'win32') return
  spawnHelperChecked = true
  try {
    // node-pty resolves `lib/index.js`; package root is one level up.
    const pkgRoot = dirname(dirname(nodePtyEntryPath))
    const candidates = [
      join(pkgRoot, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper'),
      join(pkgRoot, 'build', 'Release', 'spawn-helper'),
      join(pkgRoot, 'build', 'Debug', 'spawn-helper')
    ]
    for (const helperPath of candidates) {
      if (!existsSync(helperPath)) continue
      const mode = statSync(helperPath).mode
      if ((mode & 0o111) === 0) {
        chmodSync(helperPath, mode | 0o755)
      }
    }
  } catch {
    // Best-effort: read-only app bundles or already-executable helpers can ignore chmod errors.
  }
}

function loadDefaultPtySpawn(): PtySpawnFn {
  if (cachedNodePtySpawn) return cachedNodePtySpawn
  const require = createRequire(import.meta.url)
  const entryPath = require.resolve('node-pty')
  ensureSpawnHelperExecutable(entryPath)
  const mod = require('node-pty') as { spawn: PtySpawnFn }
  if (typeof mod?.spawn !== 'function') {
    throw new Error('Failed to load node-pty spawn function.')
  }
  cachedNodePtySpawn = mod.spawn
  return cachedNodePtySpawn
}

export function clampTerminalDimension(
  value: unknown,
  fallback: number,
  min: number,
  max: number
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(value)))
}

export function resolveDefaultShell(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): { shell: string; args: string[]; title: string } {
  if (platform === 'win32') {
    const shell = env['COMSPEC']?.trim() || 'powershell.exe'
    return { shell, args: [], title: win32.basename(shell).replace(/\.exe$/i, '') || 'shell' }
  }

  const envShell = env['SHELL']?.trim()
  const fallbackShell =
    platform === 'darwin'
      ? '/bin/zsh'
      : existsSync('/bin/bash')
        ? '/bin/bash'
        : '/bin/sh'
  const shell = envShell && envShell.length > 0 ? envShell : fallbackShell
  const name = basename(shell) || 'shell'
  // Launch interactive login shells on macOS/Linux so user PATH (Homebrew, nvm, etc.)
  // is available even when piframe is started from Finder/Dock.
  const args = name === 'sh' ? [] : ['-l']
  return { shell, args, title: name }
}

export function buildTerminalEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    if (typeof value === 'string') {
      result[key] = value
    }
  }
  delete result['ELECTRON_RUN_AS_NODE']
  result['TERM'] = 'xterm-256color'
  result['COLORTERM'] = 'truecolor'
  result['TERM_PROGRAM'] = 'piframe'
  if (platform === 'darwin' && !result['LANG'] && !result['LC_ALL']) {
    result['LANG'] = 'en_US.UTF-8'
  }
  return result
}

export class TerminalManager {
  private readonly getProjectPath: () => string | null
  private readonly emitData: (ownerWindowId: number, event: TerminalDataEvent) => void
  private readonly emitExit: (ownerWindowId: number, event: TerminalExitEvent) => void
  private readonly customPtySpawn?: PtySpawnFn
  private readonly platform: NodeJS.Platform
  private readonly baseEnv: NodeJS.ProcessEnv
  private readonly flushDelayMs: number
  private readonly sessions = new Map<string, ManagedTerminalSession>()

  constructor(options: TerminalManagerOptions) {
    this.getProjectPath = options.getProjectPath
    this.emitData = options.onData
    this.emitExit = options.onExit
    this.customPtySpawn = options.ptySpawn
    this.platform = options.platform ?? process.platform
    this.baseEnv = options.env ?? process.env
    this.flushDelayMs = options.flushDelayMs ?? OUTPUT_FLUSH_DELAY_MS
  }

  private resolveCwd(cwdRelPath?: string): string {
    const projectPath = this.getProjectPath()
    if (!projectPath) {
      throw new Error('Cannot open a terminal when no project is open.')
    }
    if (typeof cwdRelPath === 'string' && cwdRelPath.trim().length > 0) {
      const resolved = resolveProjectPath(projectPath, cwdRelPath)
      if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
        throw new Error(`Terminal working directory does not exist: ${cwdRelPath}`)
      }
      return resolved
    }
    return projectPath
  }

  create(ownerWindowId: number, options?: TerminalCreateOptions): TerminalSessionInfo {
    const cwd = this.resolveCwd(options?.cwdRelPath)
    const cols = clampTerminalDimension(options?.cols, DEFAULT_COLS, MIN_COLS, MAX_COLS)
    const rows = clampTerminalDimension(options?.rows, DEFAULT_ROWS, MIN_ROWS, MAX_ROWS)
    const { shell, args, title } = resolveDefaultShell(this.platform, this.baseEnv)
    const env = buildTerminalEnv(this.baseEnv, this.platform)
    const spawnFn = this.customPtySpawn ?? loadDefaultPtySpawn()

    const pty = spawnFn(shell, args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env
    })

    const id = randomUUID()
    const session: ManagedTerminalSession = {
      id,
      ownerWindowId,
      pty,
      title,
      shell,
      cwd,
      disposables: [],
      pendingOutput: '',
      flushTimer: null,
      disposed: false
    }

    const flush = (): void => {
      if (session.flushTimer !== null) {
        clearTimeout(session.flushTimer)
        session.flushTimer = null
      }
      if (session.pendingOutput.length === 0) return
      const data = session.pendingOutput
      session.pendingOutput = ''
      this.emitData(session.ownerWindowId, { id: session.id, data })
    }

    const dataDisposable = pty.onData((chunk) => {
      if (session.disposed || !chunk) return
      session.pendingOutput += chunk
      if (session.pendingOutput.length >= OUTPUT_MAX_BUFFERED_CHARS || this.flushDelayMs <= 0) {
        flush()
      } else if (session.flushTimer === null) {
        session.flushTimer = setTimeout(flush, this.flushDelayMs)
      }
    })

    const exitDisposable = pty.onExit(({ exitCode, signal }) => {
      if (session.disposed) return
      flush()
      session.disposed = true
      this.sessions.delete(session.id)
      this.cleanupSessionListeners(session)
      this.emitExit(session.ownerWindowId, {
        id: session.id,
        exitCode,
        ...(signal !== undefined ? { signal } : {})
      })
    })

    session.disposables.push(dataDisposable, exitDisposable)
    this.sessions.set(id, session)

    return {
      id,
      title,
      shell,
      cwd,
      pid: pty.pid
    }
  }

  write(ownerWindowId: number, id: string, data: string): boolean {
    if (typeof id !== 'string' || typeof data !== 'string' || data.length === 0) return false
    const session = this.sessions.get(id)
    if (!session || session.disposed || session.ownerWindowId !== ownerWindowId) return false
    try {
      session.pty.write(data)
      return true
    } catch {
      return false
    }
  }

  resize(ownerWindowId: number, id: string, cols: number, rows: number): boolean {
    if (typeof id !== 'string') return false
    const session = this.sessions.get(id)
    if (!session || session.disposed || session.ownerWindowId !== ownerWindowId) return false
    const safeCols = clampTerminalDimension(cols, DEFAULT_COLS, MIN_COLS, MAX_COLS)
    const safeRows = clampTerminalDimension(rows, DEFAULT_ROWS, MIN_ROWS, MAX_ROWS)
    try {
      session.pty.resize(safeCols, safeRows)
      return true
    } catch {
      return false
    }
  }

  kill(ownerWindowId: number, id: string): boolean {
    if (typeof id !== 'string') return false
    const session = this.sessions.get(id)
    if (!session || session.ownerWindowId !== ownerWindowId) return false
    this.terminateSession(session)
    return true
  }

  disposeWindow(ownerWindowId: number): number {
    let count = 0
    for (const session of [...this.sessions.values()]) {
      if (session.ownerWindowId === ownerWindowId) {
        this.terminateSession(session)
        count += 1
      }
    }
    return count
  }

  disposeAll(): number {
    let count = 0
    for (const session of [...this.sessions.values()]) {
      this.terminateSession(session)
      count += 1
    }
    return count
  }

  getSessionCount(ownerWindowId?: number): number {
    if (ownerWindowId === undefined) return this.sessions.size
    let count = 0
    for (const session of this.sessions.values()) {
      if (session.ownerWindowId === ownerWindowId) count += 1
    }
    return count
  }

  private cleanupSessionListeners(session: ManagedTerminalSession): void {
    if (session.flushTimer !== null) {
      clearTimeout(session.flushTimer)
      session.flushTimer = null
    }
    session.pendingOutput = ''
    for (const disposable of session.disposables) {
      try {
        disposable.dispose()
      } catch {
        // Ignore cleanup errors.
      }
    }
    session.disposables.length = 0
  }

  private terminateSession(session: ManagedTerminalSession): void {
    this.sessions.delete(session.id)
    if (session.disposed) return
    session.disposed = true
    this.cleanupSessionListeners(session)
    try {
      session.pty.kill()
    } catch {
      // Process may already have exited.
    }
  }
}
