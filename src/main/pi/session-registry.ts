import type { SessionManager } from '@earendil-works/pi-coding-agent'
import type { SessionClaimResult } from '../../shared/types'

/** One desktop owner per session. Other Pi processes are independent writers. */
export class SessionRegistry<T extends { sessionManager: SessionManager; persisted: boolean }> {
  readonly live = new Map<string, T>()
  // A chat can be viewed before an agent is needed. Pin the Pi branch at open.
  readonly opened = new Map<string, SessionManager>()
  private readonly loading = new Map<string, Promise<T>>()
  private readonly owners = new Map<string, number>()
  private readonly owned = new Map<number, string>()
  private readonly viewed = new Map<number, string>()

  owner(id: string): number | null {
    return this.owners.get(id) ?? null
  }

  assertAccessible(id: string, windowId?: number): void {
    const owner = this.owner(id)
    if (windowId !== undefined && owner !== null && owner !== windowId) {
      throw new Error('This session is currently open in another window.')
    }
  }

  claim(windowId: number, id: string | null, changed: (id: string) => void): SessionClaimResult {
    const owner = id ? this.owner(id) : null
    if (owner !== null && owner !== windowId) return { claimed: false, ownerWindowId: owner }
    const previous = this.owned.get(windowId)
    if (previous && previous !== id) {
      this.owned.delete(windowId)
      this.owners.delete(previous)
      this.opened.delete(previous)
      this.viewed.delete(windowId)
      changed(previous)
    }
    if (id && owner !== windowId) {
      this.owners.set(id, windowId)
      this.owned.set(windowId, id)
      changed(id)
    }
    return { claimed: true, ownerWindowId: id ? windowId : null }
  }

  view(windowId: number, id: string | null): boolean {
    const owner = id ? this.owner(id) : null
    if (!id || (owner !== null && owner !== windowId)) {
      this.viewed.delete(windowId)
      return false
    }
    this.viewed.set(windowId, id)
    return true
  }

  isViewed(id: string): boolean {
    return Array.from(this.viewed.values()).includes(id)
  }

  async load(id: string, open: () => Promise<T>): Promise<T> {
    const current = this.loading.get(id)
    if (current) return current
    const pending = open()
    this.loading.set(id, pending)
    try {
      return await pending
    } finally {
      this.loading.delete(id)
    }
  }

  /** Mark first writes, then recheck absent live chats separately from disk-only records. */
  reconcile(
    seen: ReadonlySet<string>,
    missing: ReadonlyMap<string, { sessionFile: string }>,
    recheck: (id: string, previousFile?: string) => void
  ): void {
    // Rechecking can forget a chat. Snapshot membership to notify at most once.
    const tracked = new Set([...this.live.keys(), ...this.opened.keys()])
    for (const id of tracked) {
      if (!seen.has(id)) recheck(id)
      else {
        const managed = this.live.get(id)
        if (managed) managed.persisted = true
      }
    }
    for (const [id, entry] of missing) {
      if (!tracked.has(id)) recheck(id, entry.sessionFile)
    }
  }

  forget(id: string): void {
    const owner = this.owner(id)
    if (owner !== null) this.owned.delete(owner)
    this.owners.delete(id)
    this.opened.delete(id)
    for (const [win, viewed] of this.viewed) {
      if (viewed === id) this.viewed.delete(win)
    }
  }

  clear(): void {
    this.owners.clear()
    this.owned.clear()
    this.viewed.clear()
    this.opened.clear()
  }
}
