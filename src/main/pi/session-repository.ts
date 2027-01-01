import { existsSync, lstatSync, readdirSync, watch, type FSWatcher, unlinkSync } from 'node:fs'
import path from 'node:path'
import { SessionManager, type SettingsManager } from '@earendil-works/pi-coding-agent'
import type { PiSessionSummary } from '../../shared/types'
import { ensureSessionsDir, resolveProjectSessionsDir } from './session-dir'
import {
  cwdMatches, readDiskSession, readSessionHeader, scanSessionsDir, type UnifiedDiskSessionEntry
} from './session-store'

/** One repository per service. A directory name is never proof of project membership. */
export class SessionRepository {
  private project = ''
  private directory = ''
  private readonly cache = new Map<string, UnifiedDiskSessionEntry>()
  private watcher?: FSWatcher
  private watchTarget?: string
  private timer?: ReturnType<typeof setTimeout>
  private disposed = false
  private retryCount = 0
  private scanned = false

  constructor(
    private readonly agentDir: string,
    private readonly settings: () => Pick<SettingsManager, 'getSessionDir'>,
    private readonly changed: () => void,
    private readonly debounceMs = 150
  ) {}

  configure(project: string, create = false): string {
    const { dir } = resolveProjectSessionsDir(project, {
      agentDir: this.agentDir, settingsManager: this.settings()
    })
    if (this.project !== project || this.directory !== dir) {
      this.stop()
      this.project = project
      this.directory = dir
    }
    if (create) ensureSessionsDir(dir)
    this.watchDirectory()
    return dir
  }

  private schedule(): void {
    if (this.disposed) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.changed()
    }, this.debounceMs)
  }

  private watchDirectory(): void {
    if (this.disposed) return
    let target = this.directory
    while (!existsSync(target)) {
      const parent = path.dirname(target)
      if (parent === target) return
      target = parent
    }
    if (target === this.watchTarget && this.watcher) return
    this.watcher?.close()
    try {
      this.watchTarget = target
      this.watcher = watch(target, () => {
        if (target !== this.directory) {
          this.watchDirectory()
          if (!existsSync(this.directory)) return
        }
        this.schedule()
      })
      this.watcher.on('error', () => {
        this.watcher?.close()
        this.watcher = undefined
        this.retry()
      })
    } catch {
      this.watcher = undefined
    }
  }

  private retry(): void {
    if (this.retryCount++ < 2) this.schedule()
  }

  stop(): void {
    clearTimeout(this.timer)
    this.watcher?.close()
    this.watcher = undefined
    this.cache.clear()
    this.scanned = false
    this.retryCount = 0
  }

  dispose(): void {
    this.disposed = true
    this.stop()
  }

  scan(unreadSessionIds: ReadonlySet<string>) {
    const before = new Map(this.cache)
    let incomplete = false
    const summaries = scanSessionsDir(this.directory, {
      filterCwd: this.project, cache: this.cache, unreadSessionIds,
      onReadError: () => { incomplete = true }
    })
    if (incomplete) this.retry()
    else this.retryCount = 0
    const changed = summaries.filter(s => before.get(s.id) !== this.cache.get(s.id))
    const missing = new Map([...before].filter(([id]) => !this.cache.has(id)))
    const initial = !this.scanned
    this.scanned = true
    return { summaries, changed, missing, incomplete, initial }
  }

  /** Recheck even a warm lookup before handing a file to Pi or deleting it. */
  inspect(id: string, file: string): 'valid' | 'missing' | 'invalid' | 'unavailable' {
    if (!this.project || path.dirname(file) !== this.directory || !file.endsWith('.jsonl')) return 'invalid'
    try {
      if (!lstatSync(file).isFile()) return 'invalid'
      const header = readSessionHeader(file)
      return header?.id === id && cwdMatches(header.cwd, this.project) ? 'valid' : 'invalid'
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
      this.retry()
      return 'unavailable'
    }
  }

  find(id: string): string | null {
    const cached = this.cache.get(id)
    if (cached) return this.inspect(id, cached.sessionFile) === 'valid' ? cached.sessionFile : null
    // A direct lookup must not consume the watcher's change/deletion history.
    try {
      for (const name of readdirSync(this.directory)) {
        if (!name.endsWith('.jsonl')) continue
        const file = path.join(this.directory, name)
        if (this.inspect(id, file) === 'valid') return file
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.retry()
    }
    return null
  }

  open(id: string, file: string): SessionManager {
    const manager = SessionManager.open(file, this.directory)
    if (manager.getSessionId() !== id || !cwdMatches(manager.getCwd(), this.project)) {
      throw new Error('Session changed while opening.')
    }
    return manager
  }

  summary(id: string, file: string): PiSessionSummary | null {
    try {
      const entry = readDiskSession(file, this.project, this.cache.get(id))
      if (entry?.sessionId !== id) return null
      this.cache.set(id, entry)
      return entry.diskSummary
    } catch {
      return null
    }
  }

  forget(id: string): void {
    this.cache.delete(id)
  }

  delete(id: string, file: string): void {
    if (this.inspect(id, file) !== 'valid') throw new Error('Session no longer belongs to this project.')
    unlinkSync(file)
    this.forget(id)
  }
}
