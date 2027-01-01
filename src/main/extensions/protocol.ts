/**
 * Custom Electron protocol `piframe-ext://<extensionId>/<relPath>` for loading
 * extension renderer ES modules, stylesheets, SVGs, and assets directly from
 * discovered and trusted Pi extension directories.
 */

import { createReadStream, existsSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import * as electron from 'electron'
import type { ProtocolLike } from '../project/protocol'

export const PIFRAME_EXT_SCHEME = 'piframe-ext'

export const PIFRAME_EXT_SCHEME_PRIVILEGE = {
  scheme: PIFRAME_EXT_SCHEME,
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
  'Access-Control-Allow-Headers': 'Content-Type, Cache-Control'
}

const EXT_MIME_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.wasm': 'application/wasm',
  '.html': 'text/html; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf'
}

export function toExtensionModuleUrl(
  extensionId: string,
  relPosixPath: string,
  reloadVersion: number
): string {
  const encodedPath = relPosixPath
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return `${PIFRAME_EXT_SCHEME}://${encodeURIComponent(extensionId)}/${encodedPath}?v=${reloadVersion}`
}

export function parseExtensionUrl(rawUrl: string): { extensionId: string; relPath: string } | null {
  const lower = rawUrl.toLowerCase()
  const prefix = `${PIFRAME_EXT_SCHEME}://`
  if (!lower.startsWith(prefix)) return null

  const withoutQuery = rawUrl.slice(prefix.length).split(/[?#]/)[0] ?? ''
  const slashIdx = withoutQuery.indexOf('/')
  if (slashIdx <= 0) return null

  const rawHost = withoutQuery.slice(0, slashIdx)
  const rawRest = withoutQuery.slice(slashIdx + 1)
  if (!rawRest) return null

  let extensionId: string
  try {
    extensionId = decodeURIComponent(rawHost)
  } catch {
    return null
  }
  if (!extensionId || extensionId.includes('/') || extensionId.includes('\\')) {
    return null
  }

  const segments: string[] = []
  for (const rawSeg of rawRest.split('/')) {
    if (rawSeg === '' || rawSeg === '.') continue
    let decoded: string
    try {
      decoded = decodeURIComponent(rawSeg)
    } catch {
      return null
    }
    if (
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded.includes('\0')
    ) {
      return null
    }
    segments.push(decoded)
  }

  if (segments.length === 0) return null
  return { extensionId, relPath: segments.join('/') }
}

function isInsideRoot(realRoot: string, candidate: string): boolean {
  const rel = path.relative(realRoot, candidate)
  if (rel === '') return true
  return !rel.startsWith('..') && !path.isAbsolute(rel)
}

export function createPiframeExtHandler(
  getExtensionRootDir: (extensionId: string) => string | null
): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS })
    }

    const parsed = parseExtensionUrl(request.url)
    if (!parsed) {
      return new Response('Forbidden extension URL', { status: 403, headers: CORS_HEADERS })
    }

    const rootDir = getExtensionRootDir(parsed.extensionId)
    if (!rootDir || !existsSync(rootDir)) {
      return new Response('Extension not found', { status: 404, headers: CORS_HEADERS })
    }

    let realRoot: string
    let absPath: string
    try {
      realRoot = realpathSync(rootDir)
      const candidate = path.resolve(realRoot, parsed.relPath)
      if (!isInsideRoot(realRoot, candidate)) {
        return new Response('Forbidden', { status: 403, headers: CORS_HEADERS })
      }
      if (!existsSync(candidate)) {
        return new Response('Not found', { status: 404, headers: CORS_HEADERS })
      }
      const realCandidate = realpathSync(candidate)
      if (!isInsideRoot(realRoot, realCandidate)) {
        return new Response('Forbidden', { status: 403, headers: CORS_HEADERS })
      }
      absPath = realCandidate
    } catch {
      return new Response('Forbidden', { status: 403, headers: CORS_HEADERS })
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

    const ext = path.extname(absPath).toLowerCase()
    const contentType = EXT_MIME_TYPES[ext] ?? 'application/octet-stream'

    const headers = new Headers({
      ...CORS_HEADERS,
      'Content-Type': contentType,
      'Content-Length': String(stat.size),
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    })

    if (request.method === 'HEAD') {
      return new Response(null, { status: 200, headers })
    }

    const stream = createReadStream(absPath)
    const webStream = Readable.toWeb(stream) as ReadableStream<Uint8Array>
    return new Response(webStream, { status: 200, headers })
  }
}

export function registerPiframeExtProtocol(
  getExtensionRootDir: (extensionId: string) => string | null,
  protocolOverride?: ProtocolLike
): void {
  const targetProtocol: ProtocolLike | undefined =
    protocolOverride ?? (electron as unknown as { protocol?: ProtocolLike }).protocol

  if (!targetProtocol || typeof targetProtocol.handle !== 'function') {
    throw new Error('Electron protocol module is unavailable in this runtime.')
  }

  targetProtocol.handle(PIFRAME_EXT_SCHEME, createPiframeExtHandler(getExtensionRootDir))
}
