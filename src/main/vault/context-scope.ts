/**
 * Explicit allowlist context scope manager backed by VaultDatabase `context_entries`.
 * Everything in a vault is excluded from AI context by default until explicitly added.
 * Supports folder inheritance, child un-inclusion by sibling splitting, rename/move/delete
 * synchronization, and automatic inclusion of local assets referenced by in-context `.md` files.
 */

import { lstatSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import type { ContextScopeEntry, ContextScopeState } from '../../shared/types'
import type { VaultDatabase } from './db'
import {
  fromAssetUrl,
  getRealVaultRoot,
  isHiddenSystemEntry,
  isInsidePiframeDir,
  isSymlinkEscapingVault,
  normalizeAssetsDir,
  normalizeRelPath,
  resolveVaultPath
} from './paths'

const MARKDOWN_IMAGE_RE = /!\[[^\]]*\]\(([^)\n]+)\)/g
const MAX_MARKDOWN_SCAN_BYTES = 5 * 1024 * 1024

/**
 * Extracts vault-relative asset paths inside `assetsDir` referenced by markdown image links
 * `![...](...)` in `markdown`, resolving both vault-relative and note-relative targets.
 */
export function extractReferencedAssetsFromMarkdown(
  markdown: string,
  noteRelPath: string,
  assetsDir: string
): Set<string> {
  let normalizedAssetsDir: string
  try {
    normalizedAssetsDir = normalizeAssetsDir(assetsDir)
  } catch {
    return new Set()
  }

  const assetsPrefix = `${normalizedAssetsDir}/`
  const noteDir = path.posix.dirname(noteRelPath)
  const refs = new Set<string>()

  MARKDOWN_IMAGE_RE.lastIndex = 0
  let match: RegExpExecArray | null = MARKDOWN_IMAGE_RE.exec(markdown)
  while (match !== null) {
    const rawInside = match[1]?.trim() ?? ''
    const resolved = resolveMarkdownAssetTarget(rawInside, noteDir, assetsPrefix)
    if (resolved !== null) {
      refs.add(resolved)
    }
    match = MARKDOWN_IMAGE_RE.exec(markdown)
  }

  return refs
}

function resolveMarkdownAssetTarget(
  rawInside: string,
  noteDir: string,
  assetsPrefix: string
): string | null {
  if (rawInside.length === 0) {
    return null
  }

  // Strip optional angle brackets `<path with spaces>` or trailing title `"title"`.
  let target: string
  if (rawInside.startsWith('<')) {
    const closeIdx = rawInside.indexOf('>')
    if (closeIdx <= 1) {
      return null
    }
    target = rawInside.slice(1, closeIdx).trim()
  } else {
    target = rawInside.split(/\s+/)[0] ?? ''
  }

  if (target.length === 0) {
    return null
  }

  // Handle piframe-asset://vault/... URLs directly.
  if (target.startsWith('piframe-asset://')) {
    const parsed = fromAssetUrl(target)
    if (parsed !== null && parsed.startsWith(assetsPrefix) && !isInsidePiframeDir(parsed)) {
      return parsed
    }
    return null
  }

  // Ignore external URLs and data URIs.
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target)) {
    return null
  }

  // Strip query string and fragment identifier.
  const withoutHash = target.split('#')[0] ?? ''
  const withoutQuery = withoutHash.split('?')[0] ?? ''
  if (withoutQuery.length === 0) {
    return null
  }

  let decoded: string
  try {
    decoded = decodeURIComponent(withoutQuery)
  } catch {
    decoded = withoutQuery
  }

  const posixTarget = decoded.replaceAll('\\', '/')

  // 1. Check note-relative resolution (e.g. `../.assets/foo.png` from `notes/day1.md`).
  const joined = noteDir === '.' ? posixTarget : path.posix.join(noteDir, posixTarget)
  const normalizedFromNote = path.posix.normalize(joined).replace(/^\.\//, '')
  if (
    !normalizedFromNote.startsWith('..') &&
    !normalizedFromNote.startsWith('/') &&
    normalizedFromNote.startsWith(assetsPrefix) &&
    !isInsidePiframeDir(normalizedFromNote)
  ) {
    try {
      return normalizeRelPath(normalizedFromNote)
    } catch {
      return null
    }
  }

  // 2. Check vault-relative resolution (e.g. `.assets/foo.png` written from any note).
  const trimmedLeadingDot = posixTarget.replace(/^\.\//, '')
  if (
    !trimmedLeadingDot.startsWith('..') &&
    !trimmedLeadingDot.startsWith('/') &&
    trimmedLeadingDot.startsWith(assetsPrefix) &&
    !isInsidePiframeDir(trimmedLeadingDot)
  ) {
    try {
      return normalizeRelPath(trimmedLeadingDot)
    } catch {
      return null
    }
  }

  return null
}

function isMarkdownPath(relPath: string): boolean {
  const lower = relPath.toLowerCase()
  return lower.endsWith('.md') || lower.endsWith('.markdown')
}

export class ContextScopeManager {
  private readonly vaultPath: string
  private readonly db: VaultDatabase
  private readonly getAssetsDir: () => string

  constructor(vaultPath: string, db: VaultDatabase, getAssetsDir: () => string) {
    this.vaultPath = vaultPath
    this.db = db
    this.getAssetsDir = getAssetsDir
  }

  /**
   * Explicitly adds a file or folder in the vault to AI context.
   * Adding a folder removes redundant descendant entries.
   * Adding a path already covered by an allowlisted ancestor folder is a clean no-op.
   */
  addPath(relPath: string): ContextScopeState {
    const normalized = normalizeRelPath(relPath)
    const absPath = resolveVaultPath(this.vaultPath, normalized, { mustExist: true })
    const stat = statSync(absPath)
    const kind: 'file' | 'folder' = stat.isDirectory() ? 'folder' : 'file'

    const entries = this.db.listContextEntries()
    const coveringAncestor = this.findCoveringAncestorFolder(normalized, entries)
    if (coveringAncestor !== null) {
      return this.getState()
    }

    const now = Date.now()
    this.db.runInTransaction(() => {
      if (kind === 'folder') {
        this.db.deleteContextEntriesWithPrefix(normalized, false)
      }
      this.db.upsertContextEntry(normalized, kind, now)
    })

    return this.getState()
  }

  /**
   * Removes a path from AI context.
   * If `relPath` was inherited from an allowlisted ancestor folder, splits that ancestor
   * folder along the path down to `relPath` into its remaining siblings so pure allowlist
   * semantics are preserved.
   */
  removePath(relPath: string): ContextScopeState {
    const normalized = normalizeRelPath(relPath)
    const direct = this.db.getContextEntry(normalized)

    if (direct !== null) {
      this.db.runInTransaction(() => {
        if (direct.kind === 'folder') {
          this.db.deleteContextEntriesWithPrefix(normalized, true)
        } else {
          this.db.deleteContextEntry(normalized)
        }
      })
      return this.getState()
    }

    const entries = this.db.listContextEntries()
    const ancestor = this.findCoveringAncestorFolder(normalized, entries)
    if (ancestor === null) {
      return this.getState()
    }

    this.splitAncestorExcludingTarget(ancestor.path, normalized)
    return this.getState()
  }

  /**
   * Returns true iff `relPath` is:
   * 1. Directly in `context_entries`, OR
   * 2. Inside an allowlisted ancestor folder in `context_entries`, OR
   * 3. A local asset inside `assetsDir` explicitly referenced by an in-context `.md` file.
   */
  isPathInContext(relPath: string): boolean {
    let normalized: string
    try {
      normalized = normalizeRelPath(relPath)
    } catch {
      return false
    }

    if (isInsidePiframeDir(normalized)) {
      return false
    }

    const entries = this.db.listContextEntries()
    if (entries.length === 0) {
      return false
    }

    for (const entry of entries) {
      if (entry.path === normalized) {
        return true
      }
      if (entry.kind === 'folder' && normalized.startsWith(`${entry.path}/`)) {
        return true
      }
    }

    // Check whether `normalized` is a local asset inside assetsDir referenced by an allowlisted .md file.
    const assetsDir = this.getNormalizedAssetsDir()
    if (assetsDir !== null && normalized.startsWith(`${assetsDir}/`)) {
      const referenced = this.collectReferencedAssets(entries, assetsDir)
      return referenced.has(normalized)
    }

    return false
  }

  /** Returns true iff `relPath` itself is a direct entry in `context_entries`. */
  isDirectlyInContext(relPath: string): boolean {
    let normalized: string
    try {
      normalized = normalizeRelPath(relPath)
    } catch {
      return false
    }
    return this.db.getContextEntry(normalized) !== null
  }

  /** Returns true iff `relPath` is a directly allowlisted folder (or inside one). */
  isFolderDirectlyInContext(relPath: string): boolean {
    let normalized: string
    try {
      normalized = normalizeRelPath(relPath)
    } catch {
      return false
    }
    const entry = this.db.getContextEntry(normalized)
    return entry !== null && entry.kind === 'folder'
  }

  /**
   * Returns true iff a new file at `relPath` may be created by AI
   * (i.e. strictly inside an allowlisted folder and outside `.piframe/`).
   */
  canCreateFileAt(relPath: string): boolean {
    let normalized: string
    try {
      normalized = normalizeRelPath(relPath)
    } catch {
      return false
    }
    if (isInsidePiframeDir(normalized)) {
      return false
    }
    const entries = this.db.listContextEntries()
    return this.findCoveringAncestorFolder(normalized, entries) !== null
  }

  /**
   * Returns the current allowlist entries and all concrete vault-relative files currently in context
   * (excluding `.piframe/`, skipping escaping symlinks, including existing referenced assets).
   */
  getState(): ContextScopeState {
    const entries = this.db.listContextEntries()
    if (entries.length === 0) {
      return { entries: [], resolvedFiles: [] }
    }

    const realRoot = getRealVaultRoot(this.vaultPath)
    const assetsDir = this.getNormalizedAssetsDir()
    const resolvedSet = new Set<string>()
    const markdownFiles: string[] = []

    for (const entry of entries) {
      if (isInsidePiframeDir(entry.path)) {
        continue
      }
      if (entry.kind === 'file') {
        if (this.isExistingRegularFileInsideVault(realRoot, entry.path)) {
          resolvedSet.add(entry.path)
          if (isMarkdownPath(entry.path)) {
            markdownFiles.push(entry.path)
          }
        }
      } else {
        this.collectFilesInFolder(realRoot, entry.path, assetsDir, resolvedSet, markdownFiles)
      }
    }

    // Add existing local assets inside assetsDir referenced by any allowlisted markdown file.
    if (assetsDir !== null && markdownFiles.length > 0) {
      for (const mdRelPath of markdownFiles) {
        const refs = this.readReferencedAssetsForMarkdown(realRoot, mdRelPath, assetsDir)
        for (const assetRelPath of refs) {
          if (this.isExistingRegularFileInsideVault(realRoot, assetRelPath)) {
            resolvedSet.add(assetRelPath)
          }
        }
      }
    }

    const resolvedFiles = [...resolvedSet].sort((a, b) => a.localeCompare(b))
    return { entries, resolvedFiles }
  }

  /** Updates context_entries after a file or folder rename. */
  handleRename(oldRelPath: string, newRelPath: string): ContextScopeState {
    const oldNorm = normalizeRelPath(oldRelPath)
    const newNorm = normalizeRelPath(newRelPath)
    this.db.renameContextEntries(oldNorm, newNorm)
    this.compactRedundantEntries()
    return this.getState()
  }

  /** Updates context_entries after a file or folder move. */
  handleMove(sourceRelPath: string, destRelPath: string): ContextScopeState {
    return this.handleRename(sourceRelPath, destRelPath)
  }

  /** Removes deleted paths (and descendants if folder) from context_entries. */
  handleDelete(relPath: string): ContextScopeState {
    const normalized = normalizeRelPath(relPath)
    this.db.deleteContextEntriesWithPrefix(normalized, true)
    return this.getState()
  }

  /** Returns the set of existing referenced assets for tree/UI computation. */
  getReferencedAssets(): Set<string> {
    const assetsDir = this.getNormalizedAssetsDir()
    if (assetsDir === null) {
      return new Set()
    }
    const entries = this.db.listContextEntries()
    if (entries.length === 0) {
      return new Set()
    }
    return this.collectReferencedAssets(entries, assetsDir)
  }

  private getNormalizedAssetsDir(): string | null {
    try {
      return normalizeAssetsDir(this.getAssetsDir())
    } catch {
      return null
    }
  }

  private findCoveringAncestorFolder(
    relPath: string,
    entries: ContextScopeEntry[]
  ): ContextScopeEntry | null {
    for (const entry of entries) {
      if (entry.kind === 'folder' && relPath.startsWith(`${entry.path}/`)) {
        return entry
      }
    }
    return null
  }

  private splitAncestorExcludingTarget(ancestorPath: string, targetPath: string): void {
    const realRoot = getRealVaultRoot(this.vaultPath)
    const assetsDir = this.getAssetsDir()
    const remainder = targetPath.slice(ancestorPath.length + 1)
    const targetSegments = remainder.split('/')
    const siblingsToAdd: Array<{ path: string; kind: 'file' | 'folder' }> = []

    let currentFolder = ancestorPath

    for (let i = 0; i < targetSegments.length; i += 1) {
      const nextSegment = targetSegments[i]!
      const folderAbs = path.resolve(realRoot, currentFolder)

      let dirEntries
      try {
        dirEntries = readdirSync(folderAbs, { withFileTypes: true })
      } catch {
        break
      }

      for (const dirent of dirEntries) {
        if (dirent.name === nextSegment) {
          continue
        }
        const childRel = `${currentFolder}/${dirent.name}`
        if (isHiddenSystemEntry(childRel, assetsDir)) {
          continue
        }
        const childAbs = path.join(folderAbs, dirent.name)
        if (isSymlinkEscapingVault(realRoot, childAbs)) {
          continue
        }
        let childStat
        try {
          childStat = statSync(childAbs)
        } catch {
          continue
        }
        if (childStat.isDirectory()) {
          siblingsToAdd.push({ path: childRel, kind: 'folder' })
        } else if (childStat.isFile()) {
          siblingsToAdd.push({ path: childRel, kind: 'file' })
        }
      }

      currentFolder = `${currentFolder}/${nextSegment}`
    }

    const now = Date.now()
    this.db.runInTransaction(() => {
      this.db.deleteContextEntry(ancestorPath)
      for (const sibling of siblingsToAdd) {
        this.db.upsertContextEntry(sibling.path, sibling.kind, now)
      }
    })
  }

  private compactRedundantEntries(): void {
    const entries = this.db.listContextEntries()
    const folderPaths = entries.filter((e) => e.kind === 'folder').map((e) => e.path)
    if (folderPaths.length === 0) {
      return
    }

    const redundant: string[] = []
    for (const entry of entries) {
      for (const folder of folderPaths) {
        if (entry.path !== folder && entry.path.startsWith(`${folder}/`)) {
          redundant.push(entry.path)
          break
        }
      }
    }

    if (redundant.length > 0) {
      this.db.runInTransaction(() => {
        for (const p of redundant) {
          this.db.deleteContextEntry(p)
        }
      })
    }
  }

  private isExistingRegularFileInsideVault(realRoot: string, relPath: string): boolean {
    const absPath = path.resolve(realRoot, relPath)
    if (isSymlinkEscapingVault(realRoot, absPath)) {
      return false
    }
    try {
      const stat = statSync(absPath)
      return stat.isFile()
    } catch {
      return false
    }
  }

  private collectFilesInFolder(
    realRoot: string,
    folderRelPath: string,
    assetsDir: string | null,
    resolvedSet: Set<string>,
    markdownFiles: string[]
  ): void {
    const folderAbs = path.resolve(realRoot, folderRelPath)
    if (isSymlinkEscapingVault(realRoot, folderAbs)) {
      return
    }

    let entries
    try {
      entries = readdirSync(folderAbs, { withFileTypes: true })
    } catch {
      return
    }

    for (const entry of entries) {
      const childRel = `${folderRelPath}/${entry.name}`
      if (isInsidePiframeDir(childRel) || entry.name === '.DS_Store' || entry.name === '.git') {
        continue
      }
      if (entry.name.endsWith('.piframe.tmp')) {
        continue
      }
      // If assetsDir is hidden (starts with '.'), skip it during general folder recursion
      // unless the user explicitly allowlisted assetsDir itself (in which case folderRelPath starts with it).
      if (
        assetsDir !== null &&
        assetsDir.split('/')[0]?.startsWith('.') &&
        childRel === assetsDir &&
        folderRelPath !== assetsDir
      ) {
        continue
      }

      const childAbs = path.join(folderAbs, entry.name)
      if (isSymlinkEscapingVault(realRoot, childAbs)) {
        continue
      }

      let childStat
      try {
        childStat = statSync(childAbs)
      } catch {
        continue
      }

      if (childStat.isDirectory()) {
        this.collectFilesInFolder(realRoot, childRel, assetsDir, resolvedSet, markdownFiles)
      } else if (childStat.isFile()) {
        resolvedSet.add(childRel)
        if (isMarkdownPath(childRel)) {
          markdownFiles.push(childRel)
        }
      }
    }
  }

  private collectReferencedAssets(entries: ContextScopeEntry[], assetsDir: string): Set<string> {
    const realRoot = getRealVaultRoot(this.vaultPath)
    const resolvedSet = new Set<string>()
    const markdownFiles: string[] = []

    for (const entry of entries) {
      if (isInsidePiframeDir(entry.path)) {
        continue
      }
      if (entry.kind === 'file') {
        if (isMarkdownPath(entry.path) && this.isExistingRegularFileInsideVault(realRoot, entry.path)) {
          markdownFiles.push(entry.path)
        }
      } else {
        this.collectFilesInFolder(realRoot, entry.path, assetsDir, resolvedSet, markdownFiles)
      }
    }

    const referenced = new Set<string>()
    for (const mdRelPath of markdownFiles) {
      const refs = this.readReferencedAssetsForMarkdown(realRoot, mdRelPath, assetsDir)
      for (const ref of refs) {
        if (this.isExistingRegularFileInsideVault(realRoot, ref)) {
          referenced.add(ref)
        }
      }
    }

    return referenced
  }

  private readReferencedAssetsForMarkdown(
    realRoot: string,
    mdRelPath: string,
    assetsDir: string
  ): Set<string> {
    const absPath = path.resolve(realRoot, mdRelPath)
    if (isSymlinkEscapingVault(realRoot, absPath)) {
      return new Set()
    }
    try {
      const stat = lstatSync(absPath)
      const effectiveStat = stat.isSymbolicLink() ? statSync(absPath) : stat
      if (!effectiveStat.isFile() || effectiveStat.size > MAX_MARKDOWN_SCAN_BYTES) {
        return new Set()
      }
      const markdown = readFileSync(absPath, 'utf8')
      return extractReferencedAssetsFromMarkdown(markdown, mdRelPath, assetsDir)
    } catch {
      return new Set()
    }
  }
}
