/**
 * Decoupled vault access contract and shared path helpers for the pi harness.
 */

import type {
  ContextScopeState,
  NavigationEntry,
  PiSessionSummary,
  VaultSettings
} from '../../shared/types'

export interface ActiveFileInfo {
  path: string
  inContext: boolean
}

/**
 * Port between PiHarnessService and VaultManager/VaultDatabase.
 * Kept decoupled so main/index.ts wires them together and unit tests can supply real or mock vaults.
 */
export interface VaultAccessPort {
  getVaultPath(): string | null
  getSettings(): VaultSettings
  getContextScope(): ContextScopeState
  isPathInContext(relPath: string): boolean
  /** True iff creating a new file at relPath is permitted (i.e. inside an explicitly allowlisted folder). */
  canCreateFileAt(relPath: string): boolean
  getActiveFile(): ActiveFileInfo | null
  getNavigationHistory(limit?: number): NavigationEntry[]
  listSessionMeta(): PiSessionSummary[]
  upsertSessionMeta(meta: PiSessionSummary): void
  deleteSessionMeta(sessionId: string): void
  onFilesModifiedByAi(relPaths: string[]): void
}

/**
 * Normalize a vault-relative POSIX path.
 * Returns null for empty, NUL-containing, absolute, or parent-escaping ("..") paths.
 * Returns "" for "." or "" (representing the vault root itself).
 */
export function normalizeVaultRelPath(input: string): string | null {
  if (input.includes('\0')) return null
  const normalizedSlashes = input.replace(/\\/g, '/').trim()
  if (normalizedSlashes === '' || normalizedSlashes === '.') return ''
  if (normalizedSlashes.startsWith('/')) return null
  if (/^[A-Za-z]:/.test(normalizedSlashes)) return null

  const parts = normalizedSlashes.split('/').filter((segment) => segment.length > 0 && segment !== '.')
  const resolved: string[] = []
  for (const part of parts) {
    if (part === '..') return null
    resolved.push(part)
  }
  return resolved.join('/')
}

/**
 * Create a synthetic ENOENT error so excluded paths behave identically to non-existent paths.
 */
export function createEnoentError(relOrDisplayPath: string, syscall = 'open'): NodeJS.ErrnoException {
  const err = new Error(`ENOENT: no such file or directory, ${syscall} '${relOrDisplayPath}'`) as NodeJS.ErrnoException
  err.code = 'ENOENT'
  err.syscall = syscall
  err.path = relOrDisplayPath
  return err
}
