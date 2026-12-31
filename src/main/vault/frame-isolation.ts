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
  readonly processId?: number
  readonly routingId?: number
}

export interface VaultFrameTrustRecord {
  url: string
  relPath: string
  isInternal: boolean
  isProtected: boolean
}

export interface RecordCommittedNavigationOptions {
  isProtectedPath?: (relPath: string) => boolean
}

function makeFrameKey(processId: unknown, routingId: unknown): string | null {
  if (
    typeof processId === 'number' &&
    Number.isFinite(processId) &&
    typeof routingId === 'number' &&
    Number.isFinite(routingId)
  ) {
    return `${processId}:${routingId}`
  }
  return null
}

/**
 * Main-side immutable tracker of committed subframe vault navigations, immune to
 * in-page `history.replaceState` / `history.pushState` URL and `Referer` spoofing.
 */
export class VaultFrameTrustTracker {
  private readonly records = new Map<string, VaultFrameTrustRecord>()
  private readonly pendingHostNavigations = new Map<string, string>()

  recordCommittedNavigation(
    processId: number,
    routingId: number,
    url: string,
    options?: RecordCommittedNavigationOptions
  ): void {
    const key = makeFrameKey(processId, routingId)
    if (key === null) {
      return
    }
    const relPath = parseVaultAssetRelPath(url)
    if (relPath !== null) {
      this.records.set(key, {
        url: url.trim(),
        relPath,
        isInternal: isVaultInternalRelPath(relPath),
        isProtected: Boolean(options?.isProtectedPath?.(relPath))
      })
    } else {
      this.records.delete(key)
    }
  }

  getTrustedFrame(frame: FrameLike | null | undefined): VaultFrameTrustRecord | null {
    let curr: FrameLike | null | undefined = frame
    while (curr && curr.parent) {
      const key = makeFrameKey(curr.processId, curr.routingId)
      if (key !== null) {
        const record = this.records.get(key)
        if (record) {
          return record
        }
      }
      curr = curr.parent
    }
    return null
  }

  allowHostNavigation(frame: FrameLike | null | undefined, url: string): void {
    const key = makeFrameKey(frame?.processId, frame?.routingId)
    if (key === null) {
      return
    }
    this.pendingHostNavigations.set(key, url.trim())
  }

  consumeHostNavigation(frame: FrameLike | null | undefined, url: string): boolean {
    const key = makeFrameKey(frame?.processId, frame?.routingId)
    if (key === null) {
      return false
    }
    const expected = this.pendingHostNavigations.get(key)
    if (expected === undefined || expected !== url.trim()) {
      return false
    }
    this.pendingHostNavigations.delete(key)
    return true
  }

  clearProcess(processId: number): void {
    const prefix = `${processId}:`
    for (const key of this.records.keys()) {
      if (key.startsWith(prefix)) {
        this.records.delete(key)
      }
    }
    for (const key of this.pendingHostNavigations.keys()) {
      if (key.startsWith(prefix)) {
        this.pendingHostNavigations.delete(key)
      }
    }
  }

  clearAll(): void {
    this.records.clear()
    this.pendingHostNavigations.clear()
  }
}

export interface VaultFrameIsolationOptions {
  /** Returns true when `relPath` refers to a protected file or folder. */
  isProtectedPath?: (relPath: string) => boolean
  /** Optional Main-side committed navigation tracker immune to `history.replaceState` spoofing. */
  trustTracker?: VaultFrameTrustTracker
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

function isHostMainFrame(initiator: string | FrameLike | null | undefined): boolean {
  if (!initiator || typeof initiator !== 'object') {
    return false
  }
  return (
    initiator.parent == null &&
    typeof initiator.url === 'string' &&
    initiator.url.trim().length > 0 &&
    !isVaultOriginUrl(initiator.url)
  )
}

function isDisallowedVaultTargetForTrust(
  targetUrl: string,
  trusted: VaultFrameTrustRecord | null,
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

  if (isVaultInternalRelPath(targetRel)) {
    if (trusted === null || !trusted.isInternal) {
      return true
    }
  }

  if (options?.isProtectedPath?.(targetRel)) {
    if (trusted === null || !trusted.isProtected) {
      return true
    }
  }

  return false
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
  if (
    details.resourceType === 'subFrame' &&
    options?.trustTracker?.consumeHostNavigation(details.frame, details.url)
  ) {
    if (!isAllowedVaultFrameUrl(details.url)) {
      return true
    }
    return isVaultOriginUrl(details.url) && parseVaultAssetRelPath(details.url) === null
  }

  if (options?.trustTracker) {
    const trusted = options.trustTracker.getTrustedFrame(details.frame)
    const fromVaultContext =
      trusted !== null ||
      isVaultSubframe(details.frame) ||
      (details.resourceType !== 'mainFrame' &&
        (isVaultOriginUrl(details.referrer) || isVaultOriginUrl(details.initiatorOrigin)))

    if (!fromVaultContext) {
      return false
    }

    return isDisallowedVaultTargetForTrust(details.url, trusted, options)
  }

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

  if (isHostMainFrame(details.initiator)) {
    if (!isAllowedVaultFrameUrl(details.url)) {
      return true
    }
    if (isVaultOriginUrl(details.url)) {
      if (parseVaultAssetRelPath(details.url) === null) {
        return true
      }
      options?.trustTracker?.allowHostNavigation(details.frame, details.url)
    }
    return false
  }

  if (options?.trustTracker) {
    const initiatorFrame =
      details.initiator && typeof details.initiator === 'object' ? details.initiator : null
    const trusted =
      options.trustTracker.getTrustedFrame(details.frame) ??
      options.trustTracker.getTrustedFrame(initiatorFrame)
    const fromVaultContext =
      trusted !== null ||
      isVaultSubframe(details.frame) ||
      (typeof details.initiator === 'string'
        ? isVaultOriginUrl(details.initiator)
        : isVaultSubframe(initiatorFrame))

    if (!fromVaultContext) {
      return false
    }

    return isDisallowedVaultTargetForTrust(details.url, trusted, options)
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
