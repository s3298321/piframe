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

export const SERVICE_VAULT_PRIVACY = 'vault.privacy'

export function activate(ctx: PiframeMainContext): () => void {
  const layer = new PrivateFileLayer()
  const unregisterLayer = ctx.registerFileLayer ? ctx.registerFileLayer(layer) : () => {}

  const unsubChange = layer.onChange(() => {
    ctx.emit('private.statusChanged', layer.getRpcStatus(ctx.vaultPath))
  })

  const requireVaultPath = (): string => {
    if (!ctx.vaultPath) {
      throw new Error('No vault is currently open.')
    }
    return ctx.vaultPath
  }

  const unregisterPrivacyService = ctx.services?.register(SERVICE_VAULT_PRIVACY, {
    getStatus: () => layer.getRpcStatus(ctx.vaultPath),
    lock: () => {
      layer.lock()
      return layer.getRpcStatus(ctx.vaultPath)
    },
    isPrivateFile: (params) => {
      const vaultPath = requireVaultPath()
      const relPath = requireString(asRecord(params), 'path')
      return layer.isExtensionDataFilePrivate(vaultPath, relPath)
    },
    makeFilePrivate: (params) => {
      const vaultPath = requireVaultPath()
      const relPath = requireString(asRecord(params), 'path')
      return layer.makeExtensionDataFilePrivate(vaultPath, relPath)
    },
    makeFilePublic: (params) => {
      const vaultPath = requireVaultPath()
      const relPath = requireString(asRecord(params), 'path')
      return layer.makeExtensionDataFilePublic(vaultPath, relPath)
    },
    readPrivateText: (params) => {
      const vaultPath = requireVaultPath()
      const relPath = requireString(asRecord(params), 'path')
      return layer.readExtensionDataPrivateText(vaultPath, relPath)
    },
    writePrivateText: (params) => {
      const vaultPath = requireVaultPath()
      const rec = asRecord(params)
      const relPath = requireString(rec, 'path')
      if (typeof rec.content !== 'string') {
        throw new Error("Missing required 'content' parameter.")
      }
      return layer.writeExtensionDataPrivateText(vaultPath, relPath, rec.content)
    },
    renamePrivateFile: (params) => {
      const vaultPath = requireVaultPath()
      const rec = asRecord(params)
      const oldPath = requireString(rec, 'oldPath')
      const newPath = requireString(rec, 'newPath')
      return layer.renameExtensionDataPrivateFile(vaultPath, oldPath, newPath)
    },
    deletePrivateFile: (params) => {
      const vaultPath = requireVaultPath()
      const relPath = requireString(asRecord(params), 'path')
      return layer.deleteExtensionDataPrivateFile(vaultPath, relPath)
    }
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
    unregisterPrivacyService?.()
    unsubChange()
    unregisterLayer()
    layer.dispose()
  }
}

export default activate
