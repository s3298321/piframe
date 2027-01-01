import type {
  PiPackageScope,
  PiframeExtensionDescriptor,
  PiframeFileHandlerContribution
} from './types'

export interface FileHandlerOverrideTarget {
  /** Stable key stored in `ProjectSettings.fileHandlerOverrides` (e.g. `".md"`, `"name:makefile"`, `"extensionless"`). */
  key: string
  /** Human-readable description for UI labels (e.g. `".csv files"`, `"Makefile"`, `"files without extension"`). */
  label: string
}

export interface FileHandlerResolution {
  /** Effective handler to render (respects temporary per-file override, then project default). */
  active: PiframeFileHandlerContribution | null
  /** Default handler for this file according to project overrides and precedence rules (ignoring temporary per-file override). */
  defaultHandler: PiframeFileHandlerContribution | null
  /** All matching handlers ordered from highest to lowest default precedence. */
  handlers: PiframeFileHandlerContribution[]
  /** Override target key & label for persisting a per-project default, or null if no handler matches. */
  overrideTarget: FileHandlerOverrideTarget | null
}

export interface FileHandlerLookup {
  resolve: (relPath: string | null, fileOverride?: string | null) => FileHandlerResolution
  findFileHandler: (relPath: string | null, fileOverride?: string | null) => PiframeFileHandlerContribution | null
  findFileHandlers: (relPath: string | null, fileOverride?: string | null) => FileHandlerResolution
}

interface IndexedHandler {
  handler: PiframeFileHandlerContribution
  key: string
  scope: PiPackageScope
}

interface CandidateMatch extends IndexedHandler {
  /** 3 = exact filename, 2 = extension, 1 = extensionless */
  specificity: 1 | 2 | 3
}

const EMPTY_RESOLUTION: FileHandlerResolution = {
  active: null,
  defaultHandler: null,
  handlers: [],
  overrideTarget: null
}

/** Returns the canonical `<extensionId>:<handlerId>` identifier for a file handler contribution. */
export function getFileHandlerKey(
  handler: Pick<PiframeFileHandlerContribution, 'extensionId' | 'id'>
): string {
  return `${handler.extensionId}:${handler.id}`
}

function fileBasename(relPath: string): string {
  const slashIdx = relPath.lastIndexOf('/')
  return slashIdx >= 0 ? relPath.slice(slashIdx + 1) : relPath
}

function fileExtensionWithDot(baseLower: string): string {
  const dotIdx = baseLower.lastIndexOf('.')
  if (dotIdx <= 0 || dotIdx === baseLower.length - 1) return ''
  return baseLower.slice(dotIdx)
}

function addToBucket(map: Map<string, IndexedHandler[]>, key: string, entry: IndexedHandler): void {
  const list = map.get(key)
  if (list) list.push(entry)
  else map.set(key, [entry])
}

/**
 * Builds an indexed file-handler lookup supporting multi-handler ranking and overrides.
 *
 * Precedence order:
 *   1. Temporary per-file session override (`fileOverride`), if valid for this file
 *   2. Persisted per-project default override (`projectOverrides[overrideTarget.key]`), if valid
 *   3. Match specificity: exact `filenames` > `extensions` > `extensionless`
 *   4. Handler priority tier: `'default'` (implicit) > `'fallback'`
 *   5. Extension scope: `'project'` (project-local `.pi/`) > `'user'` (global `~/.pi/agent/`)
 *   6. Deterministic alphabetical tie-breaker by `<extensionId>:<handlerId>`
 */
export function createFileHandlerLookup(
  extensions: PiframeExtensionDescriptor[],
  projectOverrides?: Record<string, string>
): FileHandlerLookup {
  const byExt = new Map<string, IndexedHandler[]>()
  const byName = new Map<string, IndexedHandler[]>()
  const extensionless: IndexedHandler[] = []

  for (const ext of extensions) {
    for (const fh of ext.fileHandlers) {
      const entry: IndexedHandler = {
        handler: fh,
        key: getFileHandlerKey(fh),
        scope: ext.scope
      }
      for (const extWithDot of fh.extensions) {
        addToBucket(byExt, extWithDot.toLowerCase(), entry)
      }
      for (const filename of fh.filenames ?? []) {
        addToBucket(byName, filename.toLowerCase(), entry)
      }
      if (fh.extensionless) {
        extensionless.push(entry)
      }
    }
  }

  const normalizedOverrides = new Map<string, string>()
  if (projectOverrides) {
    for (const [rawKey, rawVal] of Object.entries(projectOverrides)) {
      const key = rawKey.trim().toLowerCase()
      const val = rawVal.trim()
      if (key && val) normalizedOverrides.set(key, val)
    }
  }

  const resolve = (
    relPath: string | null,
    fileOverride?: string | null
  ): FileHandlerResolution => {
    if (!relPath) return EMPTY_RESOLUTION

    const baseOriginal = fileBasename(relPath)
    const baseLower = baseOriginal.toLowerCase()
    const ext = fileExtensionWithDot(baseLower)

    const nameMatches = byName.get(baseLower) ?? []
    const extMatches = ext ? (byExt.get(ext) ?? []) : []
    const extensionlessMatches = !ext ? extensionless : []

    const byKey = new Map<string, CandidateMatch>()
    const register = (entries: IndexedHandler[], specificity: 1 | 2 | 3): void => {
      for (const entry of entries) {
        const existing = byKey.get(entry.key)
        if (!existing || specificity > existing.specificity) {
          byKey.set(entry.key, { ...entry, specificity })
        }
      }
    }

    register(nameMatches, 3)
    register(extMatches, 2)
    register(extensionlessMatches, 1)

    if (byKey.size === 0) return EMPTY_RESOLUTION

    const overrideTarget: FileHandlerOverrideTarget =
      nameMatches.length > 0
        ? { key: `name:${baseLower}`, label: baseOriginal }
        : ext
          ? { key: ext, label: `${ext} files` }
          : { key: 'extensionless', label: 'files without extension' }

    const rawProjectOverride = normalizedOverrides.get(overrideTarget.key)
    const validProjectOverride = rawProjectOverride && byKey.has(rawProjectOverride) ? rawProjectOverride : null

    const ranked = Array.from(byKey.values()).sort((a, b) => {
      if (validProjectOverride) {
        const aOver = a.key === validProjectOverride ? 0 : 1
        const bOver = b.key === validProjectOverride ? 0 : 1
        if (aOver !== bOver) return aOver - bOver
      }
      if (a.specificity !== b.specificity) {
        return b.specificity - a.specificity
      }
      const aPrio = a.handler.priority === 'fallback' ? 1 : 0
      const bPrio = b.handler.priority === 'fallback' ? 1 : 0
      if (aPrio !== bPrio) return aPrio - bPrio

      const aScope = a.scope === 'project' ? 0 : 1
      const bScope = b.scope === 'project' ? 0 : 1
      if (aScope !== bScope) return aScope - bScope

      return a.key.localeCompare(b.key)
    })

    const handlers = ranked.map((item) => item.handler)
    const defaultHandler = handlers[0] ?? null
    const sessionCandidate = fileOverride ? byKey.get(fileOverride)?.handler ?? null : null
    const active = sessionCandidate ?? defaultHandler

    return {
      active,
      defaultHandler,
      handlers,
      overrideTarget
    }
  }

  return {
    resolve,
    findFileHandler: (relPath, fileOverride) => resolve(relPath, fileOverride).active,
    findFileHandlers: resolve
  }
}

/**
 * Convenience resolver returning only the winning file handler for a path.
 */
export function createFileHandlerResolver(
  extensions: PiframeExtensionDescriptor[],
  projectOverrides?: Record<string, string>
): (relPath: string | null, fileOverride?: string | null) => PiframeFileHandlerContribution | null {
  return createFileHandlerLookup(extensions, projectOverrides).findFileHandler
}

/**
 * One-shot helper resolving all matching file handlers for a single path.
 */
export function resolveFileHandlers(
  extensions: PiframeExtensionDescriptor[],
  relPath: string | null,
  options?: {
    projectOverrides?: Record<string, string>
    fileOverride?: string | null
  }
): FileHandlerResolution {
  return createFileHandlerLookup(extensions, options?.projectOverrides).resolve(
    relPath,
    options?.fileOverride
  )
}
