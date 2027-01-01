/**
 * Parser and validator for optional `"piframe"` manifests inside standard Pi extensions
 * (`package.json` -> `"piframe"` field, or sibling `piframe.json`).
 *
 * Vanilla `pi` TUI ignores `"piframe"` and `piframe.json` completely.
 */

import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import {
  BUILTIN_SETTINGS_TAB_IDS,
  type PiframeFileHandlerPriority,
  type PiframeTitleBarWindowScope
} from '../../shared/types'

export const SUPPORTED_PIFRAME_API_VERSION = 2

const RESERVED_SETTINGS_TAB_IDS = new Set<string>(BUILTIN_SETTINGS_TAB_IDS)

export interface RawPiframeFileHandler {
  id: string
  label: string
  extensions: string[]
  filenames?: string[]
  extensionless?: boolean
  priority?: PiframeFileHandlerPriority
  entry: string
}

export interface RawPiframeWorkspace {
  id: string
  label: string
  icon?: string
  entry: string
  order?: number
}

export interface RawPiframeChatBlock {
  id: string
  toolNames?: string[]
  customTypes?: string[]
  requestTypes?: string[]
  entry: string
}

export interface RawPiframeSettingsTab {
  id: string
  label: string
  icon?: string
  entry: string
}

export interface RawPiframeTitleBarItem {
  id: string
  label: string
  entry: string
  windows: PiframeTitleBarWindowScope
  order?: number
}

export interface RawPiframeFileLayer {
  id: string
  label: string
  promptEntry: string
}

export interface ParsedPiframeManifest {
  apiVersion: number
  description?: string
  main?: string
  fileHandlers: RawPiframeFileHandler[]
  workspaces: RawPiframeWorkspace[]
  chatBlocks: RawPiframeChatBlock[]
  settingsTabs: RawPiframeSettingsTab[]
  titleBarItems: RawPiframeTitleBarItem[]
  fileLayer?: RawPiframeFileLayer
}

export interface ExtensionPackageMeta {
  id: string
  name: string
  description?: string
  version?: string
  hasPiExtension: boolean
  piframe: ParsedPiframeManifest | null
  error?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sanitizeId(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/^@/, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'extension'
}

function isPathInsideDir(realRoot: string, candidate: string): boolean {
  const rel = path.relative(realRoot, candidate)
  if (rel === '') return true
  return !rel.startsWith('..') && !path.isAbsolute(rel)
}

/**
 * Resolves a manifest-relative file path strictly inside `rootDir`, rejecting traversal and escaping symlinks.
 * Returns normalized POSIX relative path from `rootDir`.
 */
export function resolveExtensionRelativePath(rootDir: string, rawRel: string): string {
  if (typeof rawRel !== 'string' || rawRel.trim().length === 0) {
    throw new Error('Extension asset path must be a non-empty string.')
  }
  if (rawRel.includes('\0')) {
    throw new Error('Extension asset path must not contain NUL bytes.')
  }
  const trimmed = rawRel.trim().replaceAll('\\', '/')
  if (trimmed.startsWith('/') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new Error(`Extension asset path must be relative: ${rawRel}`)
  }

  const realRoot = realpathSync(rootDir)
  const resolved = path.resolve(realRoot, trimmed)
  if (!isPathInsideDir(realRoot, resolved)) {
    throw new Error(`Extension asset path escapes extension root: ${rawRel}`)
  }

  if (!existsSync(resolved)) {
    throw new Error(`Extension asset does not exist: ${rawRel}`)
  }
  const stat = lstatSync(resolved)
  const realTarget = realpathSync(resolved)
  if (!isPathInsideDir(realRoot, realTarget)) {
    throw new Error(`Extension asset symlink escapes extension root: ${rawRel}`)
  }
  if (stat.isDirectory()) {
    throw new Error(`Extension asset path points to a directory: ${rawRel}`)
  }

  return path.relative(realRoot, resolved).split(path.sep).join('/')
}

function normalizeExtensionList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim().toLowerCase()
    if (!trimmed) continue
    const withDot = trimmed.startsWith('.') ? trimmed : `.${trimmed}`
    if (!out.includes(withDot)) out.push(withDot)
  }
  return out
}

function normalizeFilenameList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim().toLowerCase()
    if (!trimmed || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0')) {
      continue
    }
    if (!out.includes(trimmed)) out.push(trimmed)
  }
  return out.length > 0 ? out : undefined
}

function normalizeStringList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: string[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item.trim().length > 0 && !out.includes(item.trim())) {
      out.push(item.trim())
    }
  }
  return out.length > 0 ? out : undefined
}

export function parsePiframeManifestObject(
  rootDir: string,
  raw: unknown
): ParsedPiframeManifest {
  if (!isRecord(raw)) {
    throw new Error('piframe manifest must be a JSON object.')
  }

  const apiVersion = raw.apiVersion === undefined ? 1 : Number(raw.apiVersion)
  if (!Number.isInteger(apiVersion) || apiVersion !== SUPPORTED_PIFRAME_API_VERSION) {
    throw new Error(
      `Unsupported piframe apiVersion: ${String(raw.apiVersion)}. Supported API version is ${SUPPORTED_PIFRAME_API_VERSION}; update the extension manifest to apiVersion ${SUPPORTED_PIFRAME_API_VERSION}.`
    )
  }

  const description =
    typeof raw.description === 'string' && raw.description.trim()
      ? raw.description.trim()
      : undefined

  let main: string | undefined
  if (raw.main !== undefined) {
    if (typeof raw.main !== 'string') {
      throw new Error('piframe.main must be a string path.')
    }
    main = resolveExtensionRelativePath(rootDir, raw.main)
  }

  const fileHandlers: RawPiframeFileHandler[] = []
  if (Array.isArray(raw.fileHandlers)) {
    for (let i = 0; i < raw.fileHandlers.length; i += 1) {
      const item = raw.fileHandlers[i]
      if (!isRecord(item)) continue
      const id =
        typeof item.id === 'string' && item.id.trim() ? sanitizeId(item.id) : `file-handler-${i + 1}`
      const label =
        typeof item.label === 'string' && item.label.trim() ? item.label.trim() : id
      const extensions = normalizeExtensionList(item.extensions)
      const filenames = normalizeFilenameList(item.filenames)
      const extensionless = item.extensionless === true
      const priority: PiframeFileHandlerPriority | undefined =
        item.priority === 'fallback'
          ? 'fallback'
          : item.priority === 'default'
            ? 'default'
            : undefined
      if (extensions.length === 0 && !filenames && !extensionless) continue
      if (typeof item.entry !== 'string') {
        throw new Error(`piframe.fileHandlers[${i}].entry must be a string path.`)
      }
      const entry = resolveExtensionRelativePath(rootDir, item.entry)
      fileHandlers.push({
        id,
        label,
        extensions,
        ...(filenames ? { filenames } : {}),
        ...(extensionless ? { extensionless: true } : {}),
        ...(priority ? { priority } : {}),
        entry
      })
    }
  }

  const workspaces: RawPiframeWorkspace[] = []
  if (Array.isArray(raw.workspaces)) {
    for (let i = 0; i < raw.workspaces.length; i += 1) {
      const item = raw.workspaces[i]
      if (!isRecord(item)) continue
      const id =
        typeof item.id === 'string' && item.id.trim() ? sanitizeId(item.id) : `workspace-${i + 1}`
      const label =
        typeof item.label === 'string' && item.label.trim() ? item.label.trim() : id
      if (typeof item.entry !== 'string') {
        throw new Error(`piframe.workspaces[${i}].entry must be a string path.`)
      }
      const entry = resolveExtensionRelativePath(rootDir, item.entry)
      const icon =
        typeof item.icon === 'string' && item.icon.trim()
          ? resolveExtensionRelativePath(rootDir, item.icon)
          : undefined
      const order =
        typeof item.order === 'number' && Number.isFinite(item.order) ? item.order : undefined
      workspaces.push({
        id,
        label,
        ...(icon ? { icon } : {}),
        entry,
        ...(order !== undefined ? { order } : {})
      })
    }
  }

  const chatBlocks: RawPiframeChatBlock[] = []
  if (Array.isArray(raw.chatBlocks)) {
    for (let i = 0; i < raw.chatBlocks.length; i += 1) {
      const item = raw.chatBlocks[i]
      if (!isRecord(item)) continue
      const id =
        typeof item.id === 'string' && item.id.trim() ? sanitizeId(item.id) : `chat-block-${i + 1}`
      if (typeof item.entry !== 'string') {
        throw new Error(`piframe.chatBlocks[${i}].entry must be a string path.`)
      }
      const entry = resolveExtensionRelativePath(rootDir, item.entry)
      const toolNames = normalizeStringList(item.toolNames)
      const customTypes = normalizeStringList(item.customTypes)
      const requestTypes = normalizeStringList(item.requestTypes)
      if (!toolNames && !customTypes && !requestTypes) continue
      chatBlocks.push({
        id,
        ...(toolNames ? { toolNames } : {}),
        ...(customTypes ? { customTypes } : {}),
        ...(requestTypes ? { requestTypes } : {}),
        entry
      })
    }
  }

  const settingsTabs: RawPiframeSettingsTab[] = []
  const seenSettingsTabIds = new Set<string>()
  if (Array.isArray(raw.settingsTabs)) {
    for (let i = 0; i < raw.settingsTabs.length; i += 1) {
      const item = raw.settingsTabs[i]
      if (!isRecord(item)) continue
      const id =
        typeof item.id === 'string' && item.id.trim()
          ? sanitizeId(item.id)
          : `settings-tab-${i + 1}`
      if (RESERVED_SETTINGS_TAB_IDS.has(id)) {
        throw new Error(
          `piframe.settingsTabs[${i}].id '${id}' is reserved for built-in Settings tabs.`
        )
      }
      if (seenSettingsTabIds.has(id)) {
        throw new Error(`Duplicate piframe.settingsTabs id '${id}'.`)
      }
      seenSettingsTabIds.add(id)
      const label =
        typeof item.label === 'string' && item.label.trim() ? item.label.trim() : id
      if (typeof item.entry !== 'string') {
        throw new Error(`piframe.settingsTabs[${i}].entry must be a string path.`)
      }
      const entry = resolveExtensionRelativePath(rootDir, item.entry)
      const icon =
        typeof item.icon === 'string' && item.icon.trim()
          ? resolveExtensionRelativePath(rootDir, item.icon)
          : undefined
      settingsTabs.push({
        id,
        label,
        ...(icon ? { icon } : {}),
        entry
      })
    }
  }

  const titleBarItems: RawPiframeTitleBarItem[] = []
  const seenTitleBarItemIds = new Set<string>()
  if (Array.isArray(raw.titleBarItems)) {
    for (let i = 0; i < raw.titleBarItems.length; i += 1) {
      const item = raw.titleBarItems[i]
      if (!isRecord(item)) continue
      const id =
        typeof item.id === 'string' && item.id.trim()
          ? sanitizeId(item.id)
          : `titlebar-item-${i + 1}`
      if (seenTitleBarItemIds.has(id)) {
        throw new Error(`Duplicate piframe.titleBarItems id '${id}'.`)
      }
      seenTitleBarItemIds.add(id)
      const label =
        typeof item.label === 'string' && item.label.trim() ? item.label.trim() : id
      if (typeof item.entry !== 'string') {
        throw new Error(`piframe.titleBarItems[${i}].entry must be a string path.`)
      }
      const entry = resolveExtensionRelativePath(rootDir, item.entry)
      let windows: PiframeTitleBarWindowScope = 'main'
      if (item.windows !== undefined) {
        if (item.windows !== 'main' && item.windows !== 'all') {
          throw new Error(
            `piframe.titleBarItems[${i}].windows must be 'main' or 'all', got '${String(item.windows)}'.`
          )
        }
        windows = item.windows
      }
      const order =
        typeof item.order === 'number' && Number.isFinite(item.order) ? item.order : undefined
      titleBarItems.push({
        id,
        label,
        entry,
        windows,
        ...(order !== undefined ? { order } : {})
      })
    }
  }

  let fileLayer: RawPiframeFileLayer | undefined
  if (raw.fileLayer !== undefined) {
    if (!isRecord(raw.fileLayer)) {
      throw new Error('piframe.fileLayer must be an object.')
    }
    const id =
      typeof raw.fileLayer.id === 'string' && raw.fileLayer.id.trim()
        ? sanitizeId(raw.fileLayer.id)
        : 'file-layer'
    const label =
      typeof raw.fileLayer.label === 'string' && raw.fileLayer.label.trim()
        ? raw.fileLayer.label.trim()
        : id
    if (typeof raw.fileLayer.promptEntry !== 'string') {
      throw new Error('piframe.fileLayer.promptEntry must be a string path.')
    }
    const promptEntry = resolveExtensionRelativePath(rootDir, raw.fileLayer.promptEntry)
    fileLayer = { id, label, promptEntry }
  }

  return {
    apiVersion,
    ...(description ? { description } : {}),
    ...(main ? { main } : {}),
    fileHandlers,
    workspaces,
    chatBlocks,
    settingsTabs,
    titleBarItems,
    ...(fileLayer ? { fileLayer } : {})
  }
}

/**
 * Reads extension metadata and optional `"piframe"` manifest from an extension directory.
 * Checks `package.json` (`"piframe"` field) first, then falls back to `piframe.json`.
 */
export function inspectExtensionDirectory(rootDir: string): ExtensionPackageMeta {
  const dirName = path.basename(rootDir)
  let id = sanitizeId(dirName)
  let name = dirName
  let description: string | undefined
  let version: string | undefined
  let hasPiExtension =
    existsSync(path.join(rootDir, 'index.ts')) ||
    existsSync(path.join(rootDir, 'index.js')) ||
    existsSync(path.join(rootDir, 'index.mjs'))

  let rawPiframe: unknown = undefined

  const pkgJsonPath = path.join(rootDir, 'package.json')
  if (existsSync(pkgJsonPath)) {
    try {
      const parsed = JSON.parse(readFileSync(pkgJsonPath, 'utf-8')) as unknown
      if (isRecord(parsed)) {
        if (typeof parsed.name === 'string' && parsed.name.trim()) {
          name = parsed.name.trim()
          id = sanitizeId(parsed.name)
        }
        if (typeof parsed.description === 'string' && parsed.description.trim()) {
          description = parsed.description.trim()
        }
        if (typeof parsed.version === 'string' && parsed.version.trim()) {
          version = parsed.version.trim()
        }
        if (isRecord(parsed.pi)) {
          if (
            (Array.isArray(parsed.pi.extensions) && parsed.pi.extensions.length > 0) ||
            typeof parsed.pi.extensions === 'string'
          ) {
            hasPiExtension = true
          }
        }
        if (parsed.piframe !== undefined) {
          rawPiframe = parsed.piframe
        }
      }
    } catch (err) {
      return {
        id,
        name,
        hasPiExtension,
        piframe: null,
        error: `Failed to parse package.json: ${(err as Error).message}`
      }
    }
  }

  if (rawPiframe === undefined) {
    const siblingManifest = path.join(rootDir, 'piframe.json')
    if (existsSync(siblingManifest)) {
      try {
        rawPiframe = JSON.parse(readFileSync(siblingManifest, 'utf-8')) as unknown
      } catch (err) {
        return {
          id,
          name,
          ...(description ? { description } : {}),
          version,
          hasPiExtension,
          piframe: null,
          error: `Failed to parse piframe.json: ${(err as Error).message}`
        }
      }
    }
  }

  if (rawPiframe === undefined) {
    return { id, name, ...(description ? { description } : {}), version, hasPiExtension, piframe: null }
  }

  try {
    const piframe = parsePiframeManifestObject(rootDir, rawPiframe)
    const effectiveDescription = piframe.description ?? description
    return {
      id,
      name,
      ...(effectiveDescription ? { description: effectiveDescription } : {}),
      version,
      hasPiExtension,
      piframe
    }
  } catch (err) {
    return {
      id,
      name,
      ...(description ? { description } : {}),
      version,
      hasPiExtension,
      piframe: null,
      error: (err as Error).message
    }
  }
}
