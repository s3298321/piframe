/**
 * Internal interfaces for the embedded Pi SDK backend.
 */

import type { VaultSettings } from '../../shared/types'

export interface ImageContent {
  type: 'image'
  data: string
  mimeType: string
}

export type PiImageNormalizer = (
  bytes: Uint8Array,
  mimeType: string
) => { bytes: Uint8Array; mimeType: string } | null

/**
 * Minimal vault port required by `PiSdkService` (no Electron imports, easy to mock in tests).
 */
export interface VaultAccessPort {
  getVaultPath(): string | null
  getSettings(): VaultSettings
  setProjectTrusted?(vaultPath: string, trusted: boolean): void
  isProtectedPath?(relPath: string): boolean
  isProtectedDiskPath?(diskRelPath: string): boolean
  getUnreadSessionIds(): string[]
  isSessionUnread(sessionId: string): boolean
  setSessionUnread(sessionId: string, unread: boolean): void
  pruneUnreadSessions(validSessionIds: ReadonlySet<string>): void
}
