/**
 * Subframe isolation predicates preventing project HTML documents served over
 * `piframe-asset://project/...` from reaching external origins, Electron protocols,
 * chat media, internal `.pi/`/`.piframe/` paths, or protected project paths.
 */

import { fromAssetUrl, PIFRAME_ASSET_HOST, PIFRAME_ASSET_SCHEME } from './paths'
import { isProjectInternalRelPath } from './protocol'

export const PROJECT_ASSET_ORIGIN = `${PIFRAME_ASSET_SCHEME}://${PIFRAME_ASSET_HOST}`

export interface FrameLike {
  readonly url?: string | null
  readonly parent?: FrameLike | null
  readonly processId?: number
  readonly routingId?: number
}

export interface ProjectFrameTrustRecord {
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
 * Main-side immutable tracker of committed subframe project navigations, immune to
 * in-page `history.replaceState` / `history.pushState` URL and `Referer` spoofing.
 */
export class ProjectFrameTrustTracker {
  private readonly records = new Map<string, ProjectFrameTrustRecord>()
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
    const relPath = parseProjectAssetRelPath(url)
    if (relPath !== null) {
      this.records.set(key, {
        url: url.trim(),
        relPath,
        isInternal: isProjectInternalRelPath(relPath),
        isProtected: Boolean(options?.isProtectedPath?.(relPath))
      })
    } else {
      this.records.delete(key)
    }
  }

  getTrustedFrame(frame: FrameLike | null | undefined): ProjectFrameTrustRecord | null {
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

export interface ProjectFrameIsolationOptions {
  /** Returns true when `relPath` refers to a protected file or folder. */
  isProtectedPath?: (relPath: string) => boolean
  /** Optional Main-side committed navigation tracker immune to `history.replaceState` spoofing. */
  trustTracker?: ProjectFrameTrustTracker
}

export interface ProjectFrameRequestDetails {
  url: string
  frame?: FrameLike | null
  referrer?: string | null
  initiatorOrigin?: string | null
  resourceType?: string | null
}

export interface ProjectFrameNavigationDetails {
  url: string
  isMainFrame: boolean
  frame?: FrameLike | null
  initiator?: string | FrameLike | null
}

function isProjectOriginUrl(value: string | null | undefined): boolean {
  if (typeof value !== 'string') {
    return false
  }
  const lower = value.trim().toLowerCase()
  return (
    lower === PROJECT_ASSET_ORIGIN ||
    lower.startsWith(`${PROJECT_ASSET_ORIGIN}/`) ||
    lower.startsWith(`${PROJECT_ASSET_ORIGIN}?`) ||
    lower.startsWith(`${PROJECT_ASSET_ORIGIN}#`)
  )
}

function parseProjectAssetRelPath(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (!isProjectOriginUrl(trimmed)) {
    return null
  }
  const normalized = `${PROJECT_ASSET_ORIGIN}${trimmed.slice(PROJECT_ASSET_ORIGIN.length)}`
  return fromAssetUrl(normalized)
}

/**
 * Walks up the frame chain (stopping before the top-level main frame, where `parent` is null)
 * and returns the nearest `piframe-asset://project/...` document URL, or `null`.
 */
export function getProjectSubframeOriginUrl(frame: FrameLike | null | undefined): string | null {
  let curr: FrameLike | null | undefined = frame
  while (curr && curr.parent) {
    const url = curr.url
    if (typeof url === 'string' && isProjectOriginUrl(url)) {
      return url.trim()
    }
    curr = curr.parent
  }
  return null
}

/** Returns true if `frame` is a project subframe or a nested descendant of one. */
export function isProjectSubframe(frame: FrameLike | null | undefined): boolean {
  return getProjectSubframeOriginUrl(frame) !== null
}

/**
 * Returns true if `rawUrl` is permitted inside a `piframe-asset://project/...` subframe.
 */
export function isAllowedProjectFrameUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string') {
    return false
  }
  const lower = rawUrl.trim().toLowerCase()
  return (
    lower.startsWith(`${PROJECT_ASSET_ORIGIN}/`) ||
    lower.startsWith('data:') ||
    lower === 'about:blank' ||
    lower === 'about:srcdoc' ||
    lower.startsWith(`blob:${PROJECT_ASSET_ORIGIN}/`) ||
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
    !isProjectOriginUrl(initiator.url)
  )
}

function isDisallowedProjectTargetForTrust(
  targetUrl: string,
  trusted: ProjectFrameTrustRecord | null,
  options?: ProjectFrameIsolationOptions
): boolean {
  if (!isAllowedProjectFrameUrl(targetUrl)) {
    return true
  }

  if (!isProjectOriginUrl(targetUrl)) {
    return false
  }

  const targetRel = parseProjectAssetRelPath(targetUrl)
  if (targetRel === null) {
    return true
  }

  if (isProjectInternalRelPath(targetRel)) {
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

function isDisallowedProjectTarget(
  targetUrl: string,
  originUrl: string,
  options?: ProjectFrameIsolationOptions
): boolean {
  if (!isAllowedProjectFrameUrl(targetUrl)) {
    return true
  }

  if (!isProjectOriginUrl(targetUrl)) {
    return false
  }

  const targetRel = parseProjectAssetRelPath(targetUrl)
  if (targetRel === null) {
    return true
  }

  const originRel = parseProjectAssetRelPath(originUrl)

  // Standard project HTML must not access `.pi/` or `.piframe/` files. Fail closed when
  // the originating project URL does not resolve to an internal project path.
  if (isProjectInternalRelPath(targetRel)) {
    if (originRel === null || !isProjectInternalRelPath(originRel)) {
      return true
    }
  }

  // Unprotected project HTML must not access protected project files. Fail closed when
  // the originating project URL does not resolve to a protected project path.
  if (options?.isProtectedPath?.(targetRel)) {
    if (originRel === null || !options.isProtectedPath(originRel)) {
      return true
    }
  }

  return false
}

/**
 * Electron `session.webRequest.onBeforeRequest` predicate for isolating project subframes.
 */
export function shouldBlockProjectFrameRequest(
  details: ProjectFrameRequestDetails,
  options?: ProjectFrameIsolationOptions
): boolean {
  if (
    details.resourceType === 'subFrame' &&
    options?.trustTracker?.consumeHostNavigation(details.frame, details.url)
  ) {
    if (!isAllowedProjectFrameUrl(details.url)) {
      return true
    }
    return isProjectOriginUrl(details.url) && parseProjectAssetRelPath(details.url) === null
  }

  if (options?.trustTracker) {
    const trusted = options.trustTracker.getTrustedFrame(details.frame)
    const fromProjectContext =
      trusted !== null ||
      isProjectSubframe(details.frame) ||
      (details.resourceType !== 'mainFrame' &&
        (isProjectOriginUrl(details.referrer) || isProjectOriginUrl(details.initiatorOrigin)))

    if (!fromProjectContext) {
      return false
    }

    return isDisallowedProjectTargetForTrust(details.url, trusted, options)
  }

  let originUrl = getProjectSubframeOriginUrl(details.frame)
  if (originUrl === null && details.resourceType !== 'mainFrame') {
    if (isProjectOriginUrl(details.referrer)) {
      originUrl = details.referrer!.trim()
    } else if (isProjectOriginUrl(details.initiatorOrigin)) {
      originUrl = details.initiatorOrigin!.trim()
    }
  }

  if (originUrl === null) {
    return false
  }

  return isDisallowedProjectTarget(details.url, originUrl, options)
}

/**
 * Electron `webContents.on('will-frame-navigate', ...)` predicate for isolating project subframes.
 */
export function shouldBlockProjectFrameNavigation(
  details: ProjectFrameNavigationDetails,
  options?: ProjectFrameIsolationOptions
): boolean {
  if (details.isMainFrame) {
    return false
  }

  if (isHostMainFrame(details.initiator)) {
    if (!isAllowedProjectFrameUrl(details.url)) {
      return true
    }
    if (isProjectOriginUrl(details.url)) {
      if (parseProjectAssetRelPath(details.url) === null) {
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
    const fromProjectContext =
      trusted !== null ||
      isProjectSubframe(details.frame) ||
      (typeof details.initiator === 'string'
        ? isProjectOriginUrl(details.initiator)
        : isProjectSubframe(initiatorFrame))

    if (!fromProjectContext) {
      return false
    }

    return isDisallowedProjectTargetForTrust(details.url, trusted, options)
  }

  let originUrl = getProjectSubframeOriginUrl(details.frame)
  if (originUrl === null && details.initiator) {
    if (typeof details.initiator === 'string') {
      if (isProjectOriginUrl(details.initiator)) {
        originUrl = details.initiator.trim()
      }
    } else {
      originUrl = getProjectSubframeOriginUrl(details.initiator)
    }
  }

  if (originUrl === null) {
    return false
  }

  return isDisallowedProjectTarget(details.url, originUrl, options)
}
