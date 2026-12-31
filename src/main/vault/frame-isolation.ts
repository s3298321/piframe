/**
 * Subframe isolation predicates preventing vault HTML documents served over
 * `piframe-asset://vault/...` from reaching external origins, Electron protocols,
 * chat media, internal `.pi/`/`.piframe/` paths, or protected vault paths.
 */

import { fromAssetUrl, PIFRAME_ASSET_HOST, PIFRAME_ASSET_SCHEME } from './paths'
import { isVaultInternalRelPath } from './protocol'

export const VAULT_ASSET_ORIGIN = `${PIFRAME_ASSET_SCHEME}://${PIFRAME_ASSET_HOST}`

export interface FrameLike {
  readonly url?: string | null
  readonly parent?: FrameLike | null
}

export interface VaultFrameIsolationOptions {
  /** Returns true when `relPath` refers to a protected file or folder. */
  isProtectedPath?: (relPath: string) => boolean
}

export interface VaultFrameRequestDetails {
  url: string
  frame?: FrameLike | null
  referrer?: string | null
  initiatorOrigin?: string | null
  resourceType?: string | null
}

export interface VaultFrameNavigationDetails {
  url: string
  isMainFrame: boolean
  frame?: FrameLike | null
  initiator?: string | FrameLike | null
}

function isVaultOriginUrl(value: string | null | undefined): boolean {
  if (typeof value !== 'string') {
    return false
  }
  const lower = value.trim().toLowerCase()
  return (
    lower === VAULT_ASSET_ORIGIN ||
    lower.startsWith(`${VAULT_ASSET_ORIGIN}/`) ||
    lower.startsWith(`${VAULT_ASSET_ORIGIN}?`) ||
    lower.startsWith(`${VAULT_ASSET_ORIGIN}#`)
  )
}

function parseVaultAssetRelPath(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (!isVaultOriginUrl(trimmed)) {
    return null
  }
  const normalized = `${VAULT_ASSET_ORIGIN}${trimmed.slice(VAULT_ASSET_ORIGIN.length)}`
  return fromAssetUrl(normalized)
}

/**
 * Walks up the frame chain (stopping before the top-level main frame, where `parent` is null)
 * and returns the nearest `piframe-asset://vault/...` document URL, or `null`.
 */
export function getVaultSubframeOriginUrl(frame: FrameLike | null | undefined): string | null {
  let curr: FrameLike | null | undefined = frame
  while (curr && curr.parent) {
    const url = curr.url
    if (typeof url === 'string' && isVaultOriginUrl(url)) {
      return url.trim()
    }
    curr = curr.parent
  }
  return null
}

/** Returns true if `frame` is a vault subframe or a nested descendant of one. */
export function isVaultSubframe(frame: FrameLike | null | undefined): boolean {
  return getVaultSubframeOriginUrl(frame) !== null
}

/**
 * Returns true if `rawUrl` is permitted inside a `piframe-asset://vault/...` subframe.
 */
export function isAllowedVaultFrameUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string') {
    return false
  }
  const lower = rawUrl.trim().toLowerCase()
  return (
    lower.startsWith(`${VAULT_ASSET_ORIGIN}/`) ||
    lower.startsWith('data:') ||
    lower === 'about:blank' ||
    lower === 'about:srcdoc' ||
    lower.startsWith(`blob:${VAULT_ASSET_ORIGIN}/`) ||
    lower.startsWith('blob:null/')
  )
}

function isDisallowedVaultTarget(
  targetUrl: string,
  originUrl: string,
  options?: VaultFrameIsolationOptions
): boolean {
  if (!isAllowedVaultFrameUrl(targetUrl)) {
    return true
  }

  if (!isVaultOriginUrl(targetUrl)) {
    return false
  }

  const targetRel = parseVaultAssetRelPath(targetUrl)
  if (targetRel === null) {
    return true
  }

  const originRel = parseVaultAssetRelPath(originUrl)

  // Standard vault HTML must not access `.pi/` or `.piframe/` files. Fail closed when
  // the originating vault URL does not resolve to an internal vault path.
  if (isVaultInternalRelPath(targetRel)) {
    if (originRel === null || !isVaultInternalRelPath(originRel)) {
      return true
    }
  }

  // Unprotected vault HTML must not access protected vault files. Fail closed when
  // the originating vault URL does not resolve to a protected vault path.
  if (options?.isProtectedPath?.(targetRel)) {
    if (originRel === null || !options.isProtectedPath(originRel)) {
      return true
    }
  }

  return false
}

/**
 * Electron `session.webRequest.onBeforeRequest` predicate for isolating vault subframes.
 */
export function shouldBlockVaultFrameRequest(
  details: VaultFrameRequestDetails,
  options?: VaultFrameIsolationOptions
): boolean {
  let originUrl = getVaultSubframeOriginUrl(details.frame)
  if (originUrl === null && details.resourceType !== 'mainFrame') {
    if (isVaultOriginUrl(details.referrer)) {
      originUrl = details.referrer!.trim()
    } else if (isVaultOriginUrl(details.initiatorOrigin)) {
      originUrl = details.initiatorOrigin!.trim()
    }
  }

  if (originUrl === null) {
    return false
  }

  return isDisallowedVaultTarget(details.url, originUrl, options)
}

/**
 * Electron `webContents.on('will-frame-navigate', ...)` predicate for isolating vault subframes.
 */
export function shouldBlockVaultFrameNavigation(
  details: VaultFrameNavigationDetails,
  options?: VaultFrameIsolationOptions
): boolean {
  if (details.isMainFrame) {
    return false
  }

  let originUrl = getVaultSubframeOriginUrl(details.frame)
  if (originUrl === null && details.initiator) {
    if (typeof details.initiator === 'string') {
      if (isVaultOriginUrl(details.initiator)) {
        originUrl = details.initiator.trim()
      }
    } else {
      originUrl = getVaultSubframeOriginUrl(details.initiator)
    }
  }

  if (originUrl === null) {
    return false
  }

  return isDisallowedVaultTarget(details.url, originUrl, options)
}
