/**
 * Custom Electron protocol `piframe-asset://project/<relPath>` for safely serving
 * PDFs, images, videos, and inline sketch SVGs from the currently open project.
 */

import { createReadStream, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import * as electron from 'electron'
import type { ProjectFileLayerAssetResult } from './file-layer'
import { getFileExtension, getMediaMimeType } from './files'
import {
  fromAssetUrl,
  fromChatMediaUrl,
  getRealProjectRoot,
  isPathInsideRoot,
  normalizeRelPath,
  peekChatMediaStagingDir,
  PIFRAME_ASSET_HOST,
  PIFRAME_ASSET_SCHEME,
  resolveProjectPath,
  toProjectRelPath,
  ProjectPathError
} from './paths'

export const PIFRAME_ASSET_SCHEME_PRIVILEGE = {
  scheme: PIFRAME_ASSET_SCHEME,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    stream: true
  }
} as const

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, If-Range, Cache-Control',
  'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges'
}

const PROJECT_ORIGIN_PREFIX = `${PIFRAME_ASSET_SCHEME}://${PIFRAME_ASSET_HOST}`

/**
 * Strict offline CSP for extension-data HTML (under `.pi/` or `.piframe/`)
 * served over `piframe-asset://project/...`.
 */
export const EXTENSION_DATA_HTML_CSP = [
  "default-src 'self' piframe-asset://project",
  "script-src 'self' 'unsafe-inline' piframe-asset://project",
  "style-src 'self' 'unsafe-inline' piframe-asset://project",
  "img-src 'self' data: blob: piframe-asset://project",
  "media-src 'self' blob: piframe-asset://project",
  "font-src 'self' data: piframe-asset://project",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'self' piframe-asset://project",
  "form-action 'none'"
].join('; ')

/**
 * Project-only browser-parity CSP for standard project HTML (outside `.pi/` and `.piframe/`)
 * served over `piframe-asset://project/...`.
 */
export const PROJECT_HTML_CSP = [
  "default-src 'self' piframe-asset://project",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: piframe-asset://project",
  "style-src 'self' 'unsafe-inline' blob: piframe-asset://project",
  "img-src 'self' data: blob: piframe-asset://project",
  "media-src 'self' data: blob: piframe-asset://project",
  "font-src 'self' data: blob: piframe-asset://project",
  "connect-src 'self' data: blob: piframe-asset://project",
  "worker-src 'self' blob: piframe-asset://project",
  "frame-src 'self' blob: piframe-asset://project",
  "object-src 'none'",
  "base-uri 'self' piframe-asset://project",
  "form-action 'self' piframe-asset://project"
].join('; ')

/** Returns true iff normalized `relPath` targets `.pi`, `.piframe`, or a descendant of either. */
export function isProjectInternalRelPath(relPath: string): boolean {
  let normalized: string
  try {
    normalized = normalizeRelPath(relPath)
  } catch {
    return false
  }
  const lower = normalized.toLowerCase()
  return (
    lower === '.pi' ||
    lower === '.piframe' ||
    lower.startsWith('.pi/') ||
    lower.startsWith('.piframe/')
  )
}

function getHtmlCsp(relPath: string): string {
  return isProjectInternalRelPath(relPath) ? EXTENSION_DATA_HTML_CSP : PROJECT_HTML_CSP
}

function isProjectOriginHeader(value: string | null): boolean {
  if (!value) {
    return false
  }
  const lower = value.trim().toLowerCase()
  return (
    lower === PROJECT_ORIGIN_PREFIX ||
    lower.startsWith(`${PROJECT_ORIGIN_PREFIX}/`) ||
    lower.startsWith(`${PROJECT_ORIGIN_PREFIX}?`) ||
    lower.startsWith(`${PROJECT_ORIGIN_PREFIX}#`)
  )
}

function isFromProjectContext(request: Request): boolean {
  return (
    isProjectOriginHeader(request.headers.get('referer')) ||
    isProjectOriginHeader(request.headers.get('origin'))
  )
}

function parseProjectRefererRelPath(request: Request): string | null {
  const referer = request.headers.get('referer')
  if (!referer) {
    return null
  }
  const trimmed = referer.trim()
  if (!isProjectOriginHeader(trimmed)) {
    return null
  }
  const normalized = `${PROJECT_ORIGIN_PREFIX}${trimmed.slice(PROJECT_ORIGIN_PREFIX.length)}`
  return fromAssetUrl(normalized)
}

function isHtmlAssetExtension(ext: string): boolean {
  return ext === 'html' || ext === 'htm'
}

export interface ProtocolLike {
  handle(scheme: string, handler: (request: Request) => Promise<Response> | Response): void
}

function parseByteRange(
  rangeHeader: string,
  fileSize: number
): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
  if (!match) {
    return null
  }

  const rawStart = match[1]!
  const rawEnd = match[2]!

  if (rawStart === '' && rawEnd === '') {
    return null
  }

  let start: number
  let end: number

  if (rawStart === '') {
    const suffixLength = Number.parseInt(rawEnd, 10)
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return null
    }
    start = Math.max(0, fileSize - suffixLength)
    end = fileSize - 1
  } else {
    start = Number.parseInt(rawStart, 10)
    end = rawEnd === '' ? fileSize - 1 : Math.min(fileSize - 1, Number.parseInt(rawEnd, 10))
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= fileSize) {
    return null
  }

  return { start, end }
}

export type ProtectedAssetReader = (relPath: string) => ProjectFileLayerAssetResult | null

export interface PiframeAssetHandlerOptions {
  readProtectedAsset?: ProtectedAssetReader
  /** Returns true when `relPath` refers to a protected file or folder. */
  isProtectedPath?: (relPath: string) => boolean
  /** Override for ephemeral chat-media temp directory (defaults to `os.tmpdir()/piframe-chat-media`). */
  chatMediaDir?: string
}

function buildBufferAssetResponse(
  request: Request,
  bytes: Uint8Array,
  contentType: string,
  cacheControl: string,
  csp?: string
): Response {
  const totalSize = bytes.byteLength
  const baseHeaders = new Headers({
    ...CORS_HEADERS,
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
    ...(csp ? { 'Content-Security-Policy': csp } : {})
  })

  if (request.method === 'HEAD') {
    baseHeaders.set('Content-Length', String(totalSize))
    return new Response(null, { status: 200, headers: baseHeaders })
  }

  const rangeHeader = request.headers.get('range')
  if (rangeHeader !== null && totalSize > 0) {
    const range = parseByteRange(rangeHeader, totalSize)
    if (range === null) {
      return new Response('Range Not Satisfiable', {
        status: 416,
        headers: {
          ...CORS_HEADERS,
          'Cache-Control': cacheControl,
          'Content-Range': `bytes */${totalSize}`
        }
      })
    }

    const slice = bytes.subarray(range.start, range.end + 1)
    const body = new Uint8Array(slice.byteLength)
    body.set(slice)
    baseHeaders.set('Content-Length', String(body.byteLength))
    baseHeaders.set('Content-Range', `bytes ${range.start}-${range.end}/${totalSize}`)
    return new Response(body, { status: 206, headers: baseHeaders })
  }

  const body = new Uint8Array(totalSize)
  body.set(bytes)
  baseHeaders.set('Content-Length', String(totalSize))
  return new Response(body, { status: 200, headers: baseHeaders })
}

/**
 * Creates the Fetch-API request handler for `piframe-asset://project/...`.
 * Supports full responses and HTTP byte-range requests (for PDF and video streaming),
 * as well as in-memory decrypted responses for protected project files (`Cache-Control: no-store`).
 */
export function createPiframeAssetHandler(
  getProjectPath: () => string | null,
  options?: PiframeAssetHandlerOptions
): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS })
    }

    const chatMediaFileName = fromChatMediaUrl(request.url)
    if (chatMediaFileName !== null) {
      if (isFromProjectContext(request)) {
        return new Response('Forbidden', { status: 403, headers: CORS_HEADERS })
      }
      const stagingDir = peekChatMediaStagingDir(options?.chatMediaDir)
      if (!stagingDir) {
        return new Response('Not found', { status: 404, headers: CORS_HEADERS })
      }
      let realStagingDir: string
      try {
        realStagingDir = realpathSync(stagingDir)
      } catch {
        return new Response('Not found', { status: 404, headers: CORS_HEADERS })
      }
      const candidate = path.resolve(realStagingDir, chatMediaFileName)
      let realCandidate: string
      try {
        realCandidate = realpathSync(candidate)
      } catch {
        return new Response('Not found', { status: 404, headers: CORS_HEADERS })
      }
      if (!isPathInsideRoot(realStagingDir, realCandidate)) {
        return new Response('Forbidden', { status: 403, headers: CORS_HEADERS })
      }

      let stat
      try {
        stat = statSync(realCandidate)
      } catch {
        return new Response('Not found', { status: 404, headers: CORS_HEADERS })
      }
      if (!stat.isFile()) {
        return new Response('Not found', { status: 404, headers: CORS_HEADERS })
      }

      const ext = getFileExtension(chatMediaFileName)
      const contentType = getMediaMimeType(ext) ?? 'application/octet-stream'
      const baseHeaders = new Headers({
        ...CORS_HEADERS,
        'Content-Type': contentType,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff'
      })
      if (request.method === 'HEAD') {
        baseHeaders.set('Content-Length', String(stat.size))
        return new Response(null, { status: 200, headers: baseHeaders })
      }
      baseHeaders.set('Content-Length', String(stat.size))
      const stream = createReadStream(realCandidate)
      const webStream = Readable.toWeb(stream) as ReadableStream<Uint8Array>
      return new Response(webStream, { status: 200, headers: baseHeaders })
    }

    const projectPath = getProjectPath()
    if (projectPath === null) {
      return new Response('No active project', { status: 404, headers: CORS_HEADERS })
    }

    const relPath = fromAssetUrl(request.url)
    if (relPath === null) {
      return new Response('Forbidden asset URL', { status: 403, headers: CORS_HEADERS })
    }

    // Standard project HTML must not read internal .pi/ or .piframe/ files. Fail closed if
    // a project Referer/Origin cannot be resolved to a verified internal project path.
    if (isProjectInternalRelPath(relPath) && isFromProjectContext(request)) {
      const refRel = parseProjectRefererRelPath(request)
      if (refRel === null || !isProjectInternalRelPath(refRel)) {
        return new Response('Forbidden', { status: 403, headers: CORS_HEADERS })
      }
    }

    // Intercept protected project files before disk lookup.
    if (options?.readProtectedAsset) {
      let protectedResult: ProjectFileLayerAssetResult | null = null
      try {
        protectedResult = options.readProtectedAsset(relPath)
      } catch (err: unknown) {
        if (err instanceof ProjectPathError && err.code === 'ENOENT') {
          return new Response('Not found', { status: 404, headers: CORS_HEADERS })
        }
        return new Response('Forbidden', { status: 403, headers: CORS_HEADERS })
      }
      if (protectedResult !== null) {
        const isProtectedResult =
          protectedResult.status === 'locked' || protectedResult.isProtected
        if (isProtectedResult && options.isProtectedPath && isFromProjectContext(request)) {
          const refRel = parseProjectRefererRelPath(request)
          if (refRel === null || !options.isProtectedPath(refRel)) {
            return new Response('Forbidden', { status: 403, headers: CORS_HEADERS })
          }
        }
        if (protectedResult.status === 'locked') {
          return new Response('Locked', {
            status: 423,
            headers: { ...CORS_HEADERS, 'Cache-Control': 'no-store' }
          })
        }
        const ext = getFileExtension(relPath)
        const contentType = getMediaMimeType(ext) ?? 'application/octet-stream'
        return buildBufferAssetResponse(
          request,
          protectedResult.bytes,
          contentType,
          protectedResult.isProtected ? 'no-store' : 'no-cache',
          isHtmlAssetExtension(ext) ? getHtmlCsp(relPath) : undefined
        )
      }
    }

    let absPath: string
    try {
      absPath = resolveProjectPath(projectPath, relPath, {
        mustExist: true
      })
    } catch (err: unknown) {
      if (err instanceof ProjectPathError && err.code === 'ENOENT') {
        return new Response('Not found', { status: 404, headers: CORS_HEADERS })
      }
      return new Response('Forbidden', { status: 403, headers: CORS_HEADERS })
    }

    let realAbs: string
    try {
      realAbs = realpathSync(absPath)
    } catch {
      return new Response('Not found', { status: 404, headers: CORS_HEADERS })
    }

    const realRel = toProjectRelPath(getRealProjectRoot(projectPath), realAbs)
    const isInternalTarget =
      isProjectInternalRelPath(relPath) || (realRel !== null && isProjectInternalRelPath(realRel))
    if (isInternalTarget && isFromProjectContext(request)) {
      const refRel = parseProjectRefererRelPath(request)
      if (refRel === null || !isProjectInternalRelPath(refRel)) {
        return new Response('Forbidden', { status: 403, headers: CORS_HEADERS })
      }
    }

    let stat
    try {
      stat = statSync(absPath)
    } catch {
      return new Response('Not found', { status: 404, headers: CORS_HEADERS })
    }

    if (!stat.isFile()) {
      return new Response('Not found', { status: 404, headers: CORS_HEADERS })
    }

    const ext = getFileExtension(relPath)
    const contentType = getMediaMimeType(ext) ?? 'application/octet-stream'

    const baseHeaders = new Headers({
      ...CORS_HEADERS,
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      ...(isHtmlAssetExtension(ext)
        ? {
            'Content-Security-Policy': isInternalTarget
              ? EXTENSION_DATA_HTML_CSP
              : PROJECT_HTML_CSP
          }
        : {})
    })

    if (request.method === 'HEAD') {
      baseHeaders.set('Content-Length', String(stat.size))
      return new Response(null, { status: 200, headers: baseHeaders })
    }

    const rangeHeader = request.headers.get('range')
    if (rangeHeader !== null && stat.size > 0) {
      const range = parseByteRange(rangeHeader, stat.size)
      if (range === null) {
        return new Response('Range Not Satisfiable', {
          status: 416,
          headers: { ...CORS_HEADERS, 'Content-Range': `bytes */${stat.size}` }
        })
      }

      const chunkSize = range.end - range.start + 1
      baseHeaders.set('Content-Length', String(chunkSize))
      baseHeaders.set('Content-Range', `bytes ${range.start}-${range.end}/${stat.size}`)

      const stream = createReadStream(absPath, { start: range.start, end: range.end })
      const webStream = Readable.toWeb(stream) as ReadableStream<Uint8Array>
      return new Response(webStream, { status: 206, headers: baseHeaders })
    }

    baseHeaders.set('Content-Length', String(stat.size))
    const stream = createReadStream(absPath)
    const webStream = Readable.toWeb(stream) as ReadableStream<Uint8Array>
    return new Response(webStream, { status: 200, headers: baseHeaders })
  }
}

/**
 * Registers the `piframe-asset` scheme handler with Electron's `protocol.handle`.
 * Must be called after `app.whenReady()` (with `PIFRAME_ASSET_SCHEME_PRIVILEGE` passed to
 * `protocol.registerSchemesAsPrivileged` prior to `app.whenReady()`).
 */
export function registerPiframeAssetProtocol(
  getProjectPath: () => string | null,
  protocolOverride?: ProtocolLike,
  options?: PiframeAssetHandlerOptions
): void {
  const targetProtocol: ProtocolLike | undefined =
    protocolOverride ?? (electron as unknown as { protocol?: ProtocolLike }).protocol

  if (!targetProtocol || typeof targetProtocol.handle !== 'function') {
    throw new Error('Electron protocol module is unavailable in this runtime.')
  }

  targetProtocol.handle(PIFRAME_ASSET_SCHEME, createPiframeAssetHandler(getProjectPath, options))
}
