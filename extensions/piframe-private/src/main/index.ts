/**
 * `piframe.main` backend entry for `piframe-private`.
 *
 * Registers the `PrivateFileLayer` with `VaultManager` via `ctx.registerFileLayer`
 * and exposes renderer-only RPC methods for password setup, unlock, lock, status,
 * and password rotation. Never exposes any key material or tools to Pi sessions.
 */

import type { PiframeMainContext, PrivateActionRpcResult } from '../shared/types'
import { PrivateFileLayer } from './private-layer'

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return {}
}

function requireString(obj: Record<string, unknown>, key: string): string {
  const val = obj[key]
  if (typeof val !== 'string' || val.length === 0) {
    throw new Error(`Missing required '${key}' parameter.`)
  }
  return val
}

export function activate(ctx: PiframeMainContext): () => void {
  const layer = new PrivateFileLayer()
  const unregisterLayer = ctx.registerFileLayer ? ctx.registerFileLayer(layer) : () => {}

  const unsubChange = layer.onChange(() => {
    ctx.emit('private.statusChanged', layer.getRpcStatus(ctx.vaultPath))
  })

  ctx.registerRpc('private.getStatus', () => layer.getRpcStatus(ctx.vaultPath))

  ctx.registerRpc('private.setupPassword', (params): PrivateActionRpcResult => {
    if (!ctx.vaultPath) {
      return { ok: false, error: 'No vault is currently open.' }
    }
    try {
      const password = requireString(asRecord(params), 'password')
      const status = layer.setupPassword(ctx.vaultPath, password)
      return { ok: true, status }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })

  ctx.registerRpc('private.unlock', (params): PrivateActionRpcResult => {
    if (!ctx.vaultPath) {
      return { ok: false, error: 'No vault is currently open.' }
    }
    try {
      const password = requireString(asRecord(params), 'password')
      const status = layer.unlock(ctx.vaultPath, password)
      return { ok: true, status }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })

  ctx.registerRpc('private.lock', (): PrivateActionRpcResult => {
    layer.lock()
    return { ok: true, status: layer.getRpcStatus(ctx.vaultPath) }
  })

  ctx.registerRpc('private.changePassword', (params): PrivateActionRpcResult => {
    if (!ctx.vaultPath) {
      return { ok: false, error: 'No vault is currently open.' }
    }
    try {
      const rec = asRecord(params)
      const currentPassword = requireString(rec, 'currentPassword')
      const newPassword = requireString(rec, 'newPassword')
      const status = layer.changePassword(ctx.vaultPath, currentPassword, newPassword)
      return { ok: true, status }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })

  return () => {
    unsubChange()
    unregisterLayer()
    layer.dispose()
  }
}

export default activate
