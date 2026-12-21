/**
 * Context-isolated built-in pi tools (`read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`)
 * plus a defense-in-depth `tool_call` extension guard. `read` shows notebooks as cells, and
 * `edit`/`write` refuse existing notebooks so cell edits go through the notebook tools.
 *
 * Uses upstream `@earendil-works/pi-coding-agent` tool factories with custom `Operations`
 * so upstream `packages/*` stays completely untouched.
 */

import { constants as fsConstants, existsSync, lstatSync, realpathSync } from 'node:fs'
import { access as fsAccess, mkdir as fsMkdir, readFile as fsReadFile, writeFile as fsWriteFile } from 'node:fs/promises'
import { dirname, extname, relative, resolve, sep } from 'node:path'
import {
  type BashOperations,
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  DEFAULT_MAX_BYTES,
  detectSupportedImageMimeTypeFromFile,
  type EditOperations,
  type ExtensionFactory,
  type FindOperations,
  formatSize,
  type LsOperations,
  type ReadOperations,
  type ToolDefinition,
  truncateHead,
  truncateLine,
  type WriteOperations
} from '@earendil-works/pi-coding-agent'
import { type Static, Type } from 'typebox'
import { parseNotebook } from '../../core/notebook'
import { extractOfficePlainText, isOfficeExtension } from '../vault/office'
import { formatNotebookForModel, isNotebookPath } from './notebook-format'
import { resolveToRootRelPath, type ShadowWorkspace, VIRTUAL_WORKSPACE_LABEL } from './shadow-workspace'
import { createEnoentError, normalizeVaultRelPath, type VaultAccessPort } from './types'

/**
 * Resolves a tool path against the real vault root, the virtual `/workspace` label,
 * or the session's shadow root (for seamless interop with sandboxed extension tools).
 */
function resolveWorkspaceRelPath(
  inputPath: string,
  vaultRoot: string,
  shadowRoot?: string | null
): string | null {
  if (inputPath === VIRTUAL_WORKSPACE_LABEL) return ''
  if (inputPath.startsWith(`${VIRTUAL_WORKSPACE_LABEL}/`)) {
    return normalizeVaultRelPath(inputPath.slice(VIRTUAL_WORKSPACE_LABEL.length + 1))
  }
  const fromVault = resolveToRootRelPath(inputPath, vaultRoot)
  if (fromVault !== null) return fromVault
  if (shadowRoot) {
    const fromShadow = resolveToRootRelPath(inputPath, shadowRoot)
    if (fromShadow !== null) return fromShadow
  }
  return null
}

interface VirtualFsIndex {
  files: Set<string>
  dirs: Set<string>
  childrenByDir: Map<string, Set<string>>
}

function buildVirtualFsIndex(vault: VaultAccessPort): VirtualFsIndex {
  const scope = vault.getContextScope()
  const files = new Set<string>()
  const dirs = new Set<string>([''])
  const childrenByDir = new Map<string, Set<string>>([['', new Set()]])

  const ensureDir = (dirRel: string): void => {
    if (dirs.has(dirRel)) return
    const parts = dirRel.split('/').filter(Boolean)
    let cur = ''
    for (const part of parts) {
      const next = cur ? `${cur}/${part}` : part
      if (!childrenByDir.has(cur)) childrenByDir.set(cur, new Set())
      childrenByDir.get(cur)!.add(part)
      dirs.add(next)
      if (!childrenByDir.has(next)) childrenByDir.set(next, new Set())
      cur = next
    }
  }

  for (const entry of scope.entries) {
    const rel = normalizeVaultRelPath(entry.path)
    if (!rel) continue
    if (rel === '.piframe' || rel.startsWith('.piframe/')) continue
    if (entry.kind === 'folder') {
      ensureDir(rel)
    }
  }

  for (const rawRel of scope.resolvedFiles) {
    const rel = normalizeVaultRelPath(rawRel)
    if (!rel) continue
    if (rel === '.piframe' || rel.startsWith('.piframe/')) continue
    if (!vault.isPathInContext(rel)) continue
    files.add(rel)
    const parts = rel.split('/')
    const fileName = parts[parts.length - 1]
    const parentRel = parts.slice(0, -1).join('/')
    if (parentRel) ensureDir(parentRel)
    if (!childrenByDir.has(parentRel)) childrenByDir.set(parentRel, new Set())
    childrenByDir.get(parentRel)!.add(fileName)
  }

  return { files, dirs, childrenByDir }
}

/**
 * Convert a glob pattern (e.g. `**\/*.md`, `*.ts`, `public/*.md`) to a RegExp.
 */
export function globToRegExp(pattern: string): RegExp {
  const hasSlash = pattern.includes('/')
  const normalized = hasSlash ? pattern.replace(/^\.\//, '') : `**/${pattern}`
  let regexStr = '^'
  let i = 0
  while (i < normalized.length) {
    const ch = normalized[i]
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regexStr += '(?:.*/)?'
          i += 3
        } else {
          regexStr += '.*'
          i += 2
        }
      } else {
        regexStr += '[^/]*'
        i += 1
      }
    } else if (ch === '?') {
      regexStr += '[^/]'
      i += 1
    } else if (ch === '{') {
      const close = normalized.indexOf('}', i + 1)
      if (close !== -1) {
        const alts = normalized
          .slice(i + 1, close)
          .split(',')
          .map((alt) => alt.replace(/[.+^$|()[\]\\]/g, '\\$&'))
        regexStr += `(?:${alts.join('|')})`
        i = close + 1
      } else {
        regexStr += '\\{'
        i += 1
      }
    } else if (/[.+^$|()[\]\\]/.test(ch)) {
      regexStr += `\\${ch}`
      i += 1
    } else {
      regexStr += ch
      i += 1
    }
  }
  regexStr += '$'
  return new RegExp(regexStr)
}

/**
 * Resolves a tool path to an existing in-context vault file (symlinks canonicalized), or throws ENOENT
 * so excluded files look identical to missing ones.
 */
export function assertAllowedExistingFile(
  absPath: string,
  vaultRoot: string,
  vault: VaultAccessPort,
  syscall = 'open',
  shadowRoot?: string | null
): { relPath: string; realAbsPath: string } {
  const relPath = resolveWorkspaceRelPath(absPath, vaultRoot, shadowRoot)
  if (!relPath || relPath === '.piframe' || relPath.startsWith('.piframe/')) {
    throw createEnoentError(relPath ?? absPath, syscall)
  }
  if (!vault.isPathInContext(relPath)) {
    throw createEnoentError(relPath, syscall)
  }

  const vaultReal = realpathSync(vaultRoot)
  const targetAbs = resolve(vaultReal, relPath)
  if (!existsSync(targetAbs)) {
    throw createEnoentError(relPath, syscall)
  }

  // Canonicalize symlinks to prevent symlink escapes to excluded files
  const targetReal = realpathSync(targetAbs)
  const prefix = vaultReal.endsWith(sep) ? vaultReal : vaultReal + sep
  if (!targetReal.startsWith(prefix)) {
    throw createEnoentError(relPath, syscall)
  }
  const realRel = relative(vaultReal, targetReal).split(sep).join('/')
  if (!vault.isPathInContext(realRel)) {
    throw createEnoentError(relPath, syscall)
  }
  const stat = lstatSync(targetReal)
  if (!stat.isFile()) {
    throw createEnoentError(relPath, syscall)
  }

  return { relPath, realAbsPath: targetReal }
}

function assertAllowedWriteTarget(
  absPath: string,
  vaultRoot: string,
  vault: VaultAccessPort,
  shadowRoot?: string | null
): { relPath: string; targetAbsPath: string } {
  const relPath = resolveWorkspaceRelPath(absPath, vaultRoot, shadowRoot)
  if (!relPath || relPath === '.piframe' || relPath.startsWith('.piframe/')) {
    throw createEnoentError(relPath ?? absPath, 'open')
  }

  const allowed = vault.isPathInContext(relPath) || vault.canCreateFileAt(relPath)
  if (!allowed) {
    throw createEnoentError(relPath, 'open')
  }

  const vaultReal = realpathSync(vaultRoot)
  const targetAbs = resolve(vaultReal, relPath)
  const prefix = vaultReal.endsWith(sep) ? vaultReal : vaultReal + sep
  if (!targetAbs.startsWith(prefix)) {
    throw createEnoentError(relPath, 'open')
  }

  // If the target already exists and is a symlink, make sure its target is allowed too
  if (existsSync(targetAbs)) {
    const realTarget = realpathSync(targetAbs)
    if (!realTarget.startsWith(prefix)) {
      throw createEnoentError(relPath, 'open')
    }
    const realRel = relative(vaultReal, realTarget).split(sep).join('/')
    if (!vault.isPathInContext(realRel) && !vault.canCreateFileAt(realRel)) {
      throw createEnoentError(relPath, 'open')
    }
  }

  return { relPath, targetAbsPath: targetAbs }
}

/** Throws for files the text `edit` tool must not touch: binary Office files and notebooks (cell tools own those). */
function assertTextEditable(relPath: string, realAbsPath: string): void {
  if (isOfficeExtension(extname(realAbsPath))) {
    throw new Error(
      `Cannot use text edit on binary Office file '${relPath}'. Open it in the workspace editor instead.`
    )
  }
  if (isNotebookPath(realAbsPath)) {
    throw new Error(notebookTextEditError(relPath))
  }
}

function notebookTextEditError(relPath: string): string {
  return `Cannot edit notebook '${relPath}' as text. Use notebook_read, notebook_edit_cell, notebook_insert_cell, or notebook_delete_cell instead.`
}

/** The cell view the model reads for notebooks; falls back to raw text when the JSON does not parse. */
async function readNotebookForModel(relPath: string, realAbsPath: string): Promise<string> {
  const raw = await fsReadFile(realAbsPath, 'utf-8')
  try {
    return formatNotebookForModel(relPath, parseNotebook(raw), { includeOutputs: true })
  } catch {
    return raw
  }
}

const grepSchema = Type.Object({
  pattern: Type.String({ description: 'Search pattern (regex or literal string)' }),
  path: Type.Optional(
    Type.String({ description: 'Directory or file to search (default: current directory)' })
  ),
  glob: Type.Optional(
    Type.String({
      description:
        "Filter files by glob pattern relative to path, e.g. 'notes/**/*.md'. Without '/', e.g. '*.md', it matches file names at any depth"
    })
  ),
  ignoreCase: Type.Optional(Type.Boolean({ description: 'Case-insensitive search (default: false)' })),
  literal: Type.Optional(
    Type.Boolean({ description: 'Treat pattern as literal string instead of regex (default: false)' })
  ),
  context: Type.Optional(
    Type.Number({ description: 'Number of lines to show before and after each match (default: 0)' })
  ),
  limit: Type.Optional(Type.Number({ description: 'Maximum number of matches to return (default: 100)' }))
})

type IsolatedGrepInput = Static<typeof grepSchema>

function createIsolatedGrepTool(
  vaultRoot: string,
  vault: VaultAccessPort,
  shadow: ShadowWorkspace
): ToolDefinition<typeof grepSchema, { matchCount: number }> {
  return {
    name: 'grep',
    label: 'grep',
    description:
      'Search file contents within in-context vault files for a regex or literal pattern. Excluded vault files are invisible.',
    promptSnippet: 'Search file contents across in-context files',
    parameters: grepSchema,
    async execute(_toolCallId, params: IsolatedGrepInput, signal) {
      if (signal?.aborted) {
        throw new Error('Operation aborted')
      }

      // Sync shadow workspace so grep searches the exact materialized context view
      shadow.syncFromVault()
      const shadowRoot = shadow.getShadowRoot()

      const searchRel = params.path
        ? resolveWorkspaceRelPath(params.path, vaultRoot, shadowRoot)
        : ''
      if (searchRel === null) {
        throw createEnoentError(params.path ?? '', 'stat')
      }

      const index = buildVirtualFsIndex(vault)
      let candidateFiles: string[] = []
      if (searchRel === '') {
        candidateFiles = [...index.files].sort()
      } else if (index.files.has(searchRel)) {
        candidateFiles = [searchRel]
      } else if (index.dirs.has(searchRel)) {
        const prefix = `${searchRel}/`
        candidateFiles = [...index.files].filter((f) => f.startsWith(prefix)).sort()
      } else {
        throw createEnoentError(searchRel, 'stat')
      }

      if (params.glob) {
        const matcher = globToRegExp(params.glob)
        candidateFiles = candidateFiles.filter((fileRel) => {
          const subRel = searchRel && fileRel.startsWith(`${searchRel}/`)
            ? fileRel.slice(searchRel.length + 1)
            : fileRel
          return matcher.test(subRel)
        })
      }

      const flags = params.ignoreCase ? 'i' : ''
      const escapedPattern = params.literal
        ? params.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        : params.pattern
      const regex = new RegExp(escapedPattern, flags)
      const maxMatches = Math.max(1, params.limit ?? 100)
      const contextLines = Math.max(0, params.context ?? 0)

      const outputLines: string[] = []
      let matchCount = 0

      for (const relPath of candidateFiles) {
        if (signal?.aborted) throw new Error('Operation aborted')
        if (matchCount >= maxMatches) break

        const absInShadow = resolve(shadowRoot, relPath)
        if (!existsSync(absInShadow)) continue
        let content: string
        try {
          const buf = await fsReadFile(absInShadow)
          // Skip binary files containing NUL bytes
          const sampleLen = Math.min(buf.length, 4096)
          let isBin = false
          for (let i = 0; i < sampleLen; i++) {
            if (buf[i] === 0) {
              isBin = true
              break
            }
          }
          if (isBin) continue
          content = buf.toString('utf-8')
        } catch {
          continue
        }

        const lines = content.split(/\r?\n/)
        for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
          if (matchCount >= maxMatches) break
          if (!regex.test(lines[lineIdx])) continue

          matchCount++
          const start = Math.max(0, lineIdx - contextLines)
          const end = Math.min(lines.length - 1, lineIdx + contextLines)
          for (let j = start; j <= end; j++) {
            const sepChar = j === lineIdx ? ':' : '-'
            const { text: truncatedText } = truncateLine(lines[j])
            outputLines.push(`${relPath}${sepChar}${j + 1}${sepChar} ${truncatedText}`)
          }
        }
      }

      if (matchCount === 0) {
        return {
          content: [{ type: 'text', text: 'No matches found' }],
          details: { matchCount: 0 }
        }
      }

      const rawOutput = outputLines.join('\n')
      const truncation = truncateHead(rawOutput, { maxLines: Number.MAX_SAFE_INTEGER })
      let text = truncation.content
      if (truncation.truncated) {
        text += `\n\n[${formatSize(DEFAULT_MAX_BYTES)} limit reached]`
      } else if (matchCount >= maxMatches) {
        text += `\n\n[${maxMatches} matches limit reached]`
      }

      return {
        content: [{ type: 'text', text }],
        details: { matchCount }
      }
    }
  }
}

/**
 * Create the complete suite of context-isolated built-in tools (`read`, `write`, `edit`,
 * `bash`, `grep`, `find`, `ls`) backed by `VaultAccessPort` and `ShadowWorkspace`.
 */
export function createIsolatedBuiltinTools(
  vaultRoot: string,
  vault: VaultAccessPort,
  shadow: ShadowWorkspace
): ToolDefinition<any, any>[] {
  const shadowRoot = shadow.getShadowRoot()

  const readOps: ReadOperations = {
    access: async (absPath) => {
      const { realAbsPath } = assertAllowedExistingFile(absPath, vaultRoot, vault, 'access', shadowRoot)
      await fsAccess(realAbsPath, fsConstants.R_OK)
    },
    readFile: async (absPath) => {
      const { relPath, realAbsPath } = assertAllowedExistingFile(absPath, vaultRoot, vault, 'open', shadowRoot)
      if (isOfficeExtension(extname(realAbsPath))) {
        const extracted = await extractOfficePlainText(realAbsPath)
        return Buffer.from(extracted, 'utf-8')
      }
      if (isNotebookPath(realAbsPath)) {
        return Buffer.from(await readNotebookForModel(relPath, realAbsPath), 'utf-8')
      }
      return fsReadFile(realAbsPath)
    },
    detectImageMimeType: async (absPath) => {
      const { realAbsPath } = assertAllowedExistingFile(absPath, vaultRoot, vault, 'open', shadowRoot)
      return detectSupportedImageMimeTypeFromFile(realAbsPath)
    }
  }

  const editOps: EditOperations = {
    access: async (absPath) => {
      const { realAbsPath } = assertAllowedExistingFile(absPath, vaultRoot, vault, 'access', shadowRoot)
      await fsAccess(realAbsPath, fsConstants.R_OK | fsConstants.W_OK)
    },
    readFile: async (absPath) => {
      const { relPath, realAbsPath } = assertAllowedExistingFile(absPath, vaultRoot, vault, 'open', shadowRoot)
      assertTextEditable(relPath, realAbsPath)
      return fsReadFile(realAbsPath)
    },
    writeFile: async (absPath, content) => {
      const { relPath, realAbsPath } = assertAllowedExistingFile(absPath, vaultRoot, vault, 'open', shadowRoot)
      assertTextEditable(relPath, realAbsPath)
      await fsWriteFile(realAbsPath, content, 'utf-8')
      vault.onFilesModifiedByAi([relPath])
      await shadow.runExclusive(async () => {
        shadow.syncFromVault()
      })
    }
  }

  const writeOps: WriteOperations = {
    mkdir: async (dirAbs) => {
      const relDir = resolveWorkspaceRelPath(dirAbs, vaultRoot, shadowRoot)
      if (relDir === null) throw createEnoentError(dirAbs, 'mkdir')
      if (relDir === '') return
      if (relDir === '.piframe' || relDir.startsWith('.piframe/')) {
        throw createEnoentError(relDir, 'mkdir')
      }
      // Allow mkdir only if creating inside an allowlisted folder or if directory is already in virtual tree
      const index = buildVirtualFsIndex(vault)
      if (!index.dirs.has(relDir) && !vault.canCreateFileAt(`${relDir}/_probe`)) {
        throw createEnoentError(relDir, 'mkdir')
      }
      const vaultReal = realpathSync(vaultRoot)
      await fsMkdir(resolve(vaultReal, relDir), { recursive: true })
    },
    writeFile: async (absPath, content) => {
      const { relPath, targetAbsPath } = assertAllowedWriteTarget(absPath, vaultRoot, vault, shadowRoot)
      if (isNotebookPath(relPath) && existsSync(targetAbsPath)) {
        throw new Error(notebookTextEditError(relPath))
      }
      await fsMkdir(dirname(targetAbsPath), { recursive: true })
      await fsWriteFile(targetAbsPath, content, 'utf-8')
      vault.onFilesModifiedByAi([relPath])
      await shadow.runExclusive(async () => {
        shadow.syncFromVault()
      })
    }
  }

  const lsOps: LsOperations = {
    exists: (absPath) => {
      const rel = resolveWorkspaceRelPath(absPath, vaultRoot, shadowRoot)
      if (rel === null) return false
      const index = buildVirtualFsIndex(vault)
      return index.dirs.has(rel) || index.files.has(rel)
    },
    stat: (absPath) => {
      const rel = resolveWorkspaceRelPath(absPath, vaultRoot, shadowRoot)
      if (rel === null) throw createEnoentError(absPath, 'stat')
      const index = buildVirtualFsIndex(vault)
      if (index.dirs.has(rel)) return { isDirectory: () => true }
      if (index.files.has(rel)) return { isDirectory: () => false }
      throw createEnoentError(rel, 'stat')
    },
    readdir: (absPath) => {
      const rel = resolveWorkspaceRelPath(absPath, vaultRoot, shadowRoot)
      if (rel === null) throw createEnoentError(absPath, 'scandir')
      const index = buildVirtualFsIndex(vault)
      const children = index.childrenByDir.get(rel)
      if (!children) throw createEnoentError(rel, 'scandir')
      return [...children].sort()
    }
  }

  const findOps: FindOperations = {
    exists: (absPath) => {
      const rel = resolveWorkspaceRelPath(absPath, vaultRoot, shadowRoot)
      if (rel === null) return false
      const index = buildVirtualFsIndex(vault)
      return index.dirs.has(rel) || index.files.has(rel)
    },
    glob: (pattern, searchCwd, { limit }) => {
      const baseRel = resolveWorkspaceRelPath(searchCwd, vaultRoot, shadowRoot)
      if (baseRel === null) return []
      const index = buildVirtualFsIndex(vault)
      const matcher = globToRegExp(pattern)
      const prefix = baseRel ? `${baseRel}/` : ''
      const matches: string[] = []
      const sortedFiles = [...index.files].sort()
      for (const fileRel of sortedFiles) {
        if (baseRel && !fileRel.startsWith(prefix)) continue
        const subRel = baseRel ? fileRel.slice(prefix.length) : fileRel
        if (matcher.test(subRel)) {
          matches.push(subRel)
          if (matches.length >= limit) break
        }
      }
      return matches
    }
  }

  const bashOps: BashOperations = {
    exec: async (command, _cwd, opts) => {
      const result = await shadow.execSandboxed(command, {
        onData: opts.onData,
        signal: opts.signal,
        timeout: opts.timeout,
        env: opts.env
      })
      return { exitCode: result.exitCode }
    }
  }

  return [
    createReadToolDefinition(vaultRoot, { operations: readOps }),
    createWriteToolDefinition(vaultRoot, { operations: writeOps }),
    createEditToolDefinition(vaultRoot, { operations: editOps }),
    createBashToolDefinition(shadow.getShadowRoot(), { operations: bashOps }),
    createIsolatedGrepTool(vaultRoot, vault, shadow),
    createFindToolDefinition(vaultRoot, { operations: findOps }),
    createLsToolDefinition(vaultRoot, { operations: lsOps })
  ]
}

const VIRTUALIZED_TOOL_NAMES = new Set([
  'ls',
  'find',
  'grep',
  'bash',
  'get_active_file',
  'get_navigation_history',
  'list_context_scope',
  'ask_questions',
  'browser_navigate',
  'browser_snapshot',
  'browser_click',
  'browser_type',
  'browser_screenshot'
])

const PATH_INPUT_KEYS = ['path', 'filePath', 'file_path', 'file', 'dir', 'directory', 'cwd', 'target']

export interface IsolationExtensionOptions {
  /** Tools that execute inside the Seatbelt-sandboxed extension host (kernel-enforced isolation). */
  isSandboxedTool?: (toolName: string) => boolean
  /** Optional shadow root so built-in tool calls referencing shadow paths resolve cleanly. */
  getShadowRoot?: () => string | null
}

/**
 * Defense-in-depth extension factory that intercepts `tool_call` events across in-process tools
 * and blocks attempts to access excluded vault paths. Tools running in the Seatbelt-sandboxed
 * extension host are enforced at the OS kernel level and skip the argument-name heuristic so
 * non-filesystem tools (e.g. GitHub/API tools taking `path` or `target`) are not falsely blocked.
 */
export function createIsolationExtensionFactory(
  vault: VaultAccessPort,
  options?: IsolationExtensionOptions
): ExtensionFactory {
  return (pi) => {
    pi.on('tool_call', async (event) => {
      const vaultPath = vault.getVaultPath()
      if (!vaultPath) return undefined

      if (VIRTUALIZED_TOOL_NAMES.has(event.toolName)) return undefined
      if (options?.isSandboxedTool?.(event.toolName)) return undefined

      const input = event.input as Record<string, unknown> | undefined
      if (!input || typeof input !== 'object') return undefined

      const shadowRoot = options?.getShadowRoot?.() ?? null

      for (const key of PATH_INPUT_KEYS) {
        const rawValue = input[key]
        if (typeof rawValue !== 'string' || rawValue.trim() === '') continue

        const relPath = resolveWorkspaceRelPath(rawValue, vaultPath, shadowRoot)
        if (relPath === null) {
          return {
            block: true,
            reason: `ENOENT: no such file or directory, open '${rawValue}'`
          }
        }
        if (relPath === '.piframe' || relPath.startsWith('.piframe/')) {
          return {
            block: true,
            reason: `ENOENT: no such file or directory, open '${relPath}'`
          }
        }
        if (event.toolName === 'write') {
          if (!vault.isPathInContext(relPath) && !vault.canCreateFileAt(relPath)) {
            return {
              block: true,
              reason: `ENOENT: no such file or directory, open '${relPath}'`
            }
          }
        } else if (relPath !== '' && !vault.isPathInContext(relPath)) {
          return {
            block: true,
            reason: `ENOENT: no such file or directory, open '${relPath}'`
          }
        }
      }

      return undefined
    })
  }
}
