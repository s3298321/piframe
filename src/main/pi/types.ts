/**
 * Internal interfaces for the decoupled `pi --mode rpc` backend.
 */

import type { PiSessionSummary, VaultSettings } from '../../shared/types'
import type { SessionMetaInput } from '../vault/db'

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
 * Minimal vault port required by `PiRpcService` (no Electron imports, easy to mock in tests).
 */
export interface VaultAccessPort {
  getVaultPath(): string | null
  getSettings(): VaultSettings
  listSessionMeta(): PiSessionSummary[]
  getSessionMeta(sessionId: string): PiSessionSummary | null
  upsertSessionMeta(meta: SessionMetaInput): void
  deleteSessionMeta(sessionId: string): boolean
}
