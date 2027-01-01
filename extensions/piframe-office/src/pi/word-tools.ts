/**
 * Specialized Word Pi tools (`word_read`, `word_edit`) powered by piframe-office's
 * native zero-dependency `.docx`/`.doc` I/O and block/Markdown AST engine.
 */

import { existsSync } from 'node:fs'
import {
  appendTableRowInHtml,
  deleteTableRowInHtml,
  findHeadingSectionEnd,
  parseDocumentBlocks,
  replaceTextInDocumentHtml,
  resolveWordContentHtml,
  serializeDocumentBlocks,
  updateTableCellInHtml,
  type WordBlock
} from '../core/word/operations'
import {
  readOfficeFile,
  twipsToInches,
  writeOfficeDocument
} from '../main/project/office/index'
import type { DocumentPageMargins, OfficeFormatWarning } from '../shared/types'
import {
  errorResult,
  formatErrorMessage,
  okResult,
  resolveToolFilePath,
  truncateToolText,
  withFileLock,
  type PiToolDefinition
} from './tool-utils'

const WORD_EXTENSIONS = ['docx', 'doc'] as const
const DEFAULT_MARGINS_TWIPS: DocumentPageMargins = {
  top: 1440,
  right: 1440,
  bottom: 1440,
  left: 1440
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function countWords(blocks: WordBlock[]): number {
  let count = 0
  for (const b of blocks) {
    const trimmed = b.text.trim()
    if (!trimmed) continue
    count += trimmed.split(/\s+/).length
  }
  return count
}

function formatMarginsSummary(margins?: DocumentPageMargins): string {
  const m = margins ?? DEFAULT_MARGINS_TWIPS
  return `top ${twipsToInches(m.top)}" / right ${twipsToInches(m.right)}" / bottom ${twipsToInches(m.bottom)}" / left ${twipsToInches(m.left)}"`
}

function formatOutline(blocks: WordBlock[]): string {
  const items: string[] = []
  let tableCounter = 0
  for (const b of blocks) {
    if (b.kind === 'heading') {
      items.push(`- [${b.index}] H${b.level ?? 1}: ${b.text}`)
    } else if (b.kind === 'table') {
      items.push(
        `- [${b.index}] Table #${tableCounter} (${b.tableRows ?? 0} rows x ${b.tableCols ?? 0} cols)`
      )
      tableCounter++
    }
  }
  return items.length > 0 ? items.join('\n') : '_(no headings or tables)_'
}

export interface WordReadParams {
  path: string
  format?: 'markdown' | 'outline' | 'html'
  includeBlockIndices?: boolean
  blockOffset?: number
  maxBlocks?: number
  search?: string
  matchCase?: boolean
}

export const WORD_READ_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  required: ['path'],
  properties: {
    path: {
      type: 'string',
      description: 'Path to the .docx or .doc file relative to the workspace root.'
    },
    format: {
      type: 'string',
      enum: ['markdown', 'outline', 'html'],
      description:
        'Output format: "markdown" (default, block-indexed readable Markdown), "outline" (headings & tables only), or "html" (sanitized TipTap HTML for inspecting exact formatting).'
    },
    includeBlockIndices: {
      type: 'boolean',
      description: 'Prefix each top-level block with its 0-based index like [0], [1] for targeting in word_edit (default: true).'
    },
    blockOffset: {
      type: 'integer',
      minimum: 0,
      description: '0-based starting block index for pagination (default: 0).'
    },
    maxBlocks: {
      type: 'integer',
      minimum: 1,
      maximum: 300,
      description: 'Maximum number of blocks to return (default: 80, max: 300).'
    },
    search: {
      type: 'string',
      description: 'Optional substring to find matching blocks (returns matching blocks with their indices).'
    },
    matchCase: {
      type: 'boolean',
      description: 'Case-sensitive search (default: false).'
    }
  }
}

export function createWordReadTool(): PiToolDefinition<WordReadParams, Record<string, unknown>> {
  return {
    name: 'word_read',
    label: 'Read Word',
    description:
      'Inspect a Word (.docx or .doc) document as block-indexed Markdown, a heading/table outline, or sanitized HTML, with pagination and text search.',
    promptSnippet:
      'Inspect Word (.docx, .doc) documents: block-indexed Markdown, heading/table outline, HTML, page margins, and search.',
    promptGuidelines: [
      'Use word_read instead of read or bash scripts when inspecting .docx or .doc files.',
      'Use the [index] markers from word_read to target surgical edits with word_edit.'
    ],
    parameters: WORD_READ_PARAMETERS,
    annotations: {
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: false
    },
    executionMode: 'parallel',
    execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
      try {
        const resolved = resolveToolFilePath(ctx, params?.path, WORD_EXTENSIONS, {
          mustExist: true
        })
        const loaded = await readOfficeFile(resolved.projectPath, resolved.relPath)
        if (loaded.kind === 'binary') {
          return errorResult(
            `Document "${resolved.relPath}" exceeds the maximum readable size (${loaded.size} bytes).`
          )
        }
        if (loaded.kind !== 'document') {
          return errorResult(`"${resolved.relPath}" is not a Word document.`)
        }

        const blocks = parseDocumentBlocks(loaded.html)
        const words = countWords(blocks)
        const format = params.format ?? 'markdown'
        const includeIndices = params.includeBlockIndices ?? true
        const blockOffset = Math.max(0, Math.floor(params.blockOffset ?? 0))
        const maxBlocks = Math.min(300, Math.max(1, Math.floor(params.maxBlocks ?? 80)))

        const headerLines: string[] = [
          `**Document:** \`${loaded.path}\` (${loaded.format.toUpperCase()}, ${blocks.length} block${blocks.length === 1 ? '' : 's'}, ~${words} word${words === 1 ? '' : 's'}, hash: \`${loaded.hash}\`)`,
          `**Page Margins:** ${formatMarginsSummary(loaded.pageMargins)}`
        ]
        if (loaded.readOnly) {
          headerLines.push(
            `**Read-Only:** ${loaded.readOnlyReason ?? 'This legacy .doc file cannot be written back directly.'}`
          )
        }
        if (loaded.warnings.length > 0) {
          headerLines.push(
            `**Warnings:** ${loaded.warnings.map((w) => w.message).join(' | ')}`
          )
        }

        // Search mode
        if (typeof params.search === 'string' && params.search.trim().length > 0) {
          const needle = params.matchCase ? params.search : params.search.toLowerCase()
          const matches = blocks.filter((b) => {
            const hay = params.matchCase ? b.text : b.text.toLowerCase()
            return hay.includes(needle)
          })
          const matchBody =
            matches.length === 0
              ? '_(No matching blocks found)_'
              : matches
                  .slice(0, 80)
                  .map((b) => `[${b.index}] (${b.kind})\n${b.markdown || '(empty)'}`)
                  .join('\n\n')
          const body = `${headerLines.join('\n')}\n\n### Search Matches for "${params.search}" (${matches.length})\n\n${matchBody}`
          const bounded = truncateToolText(body)
          return okResult(bounded.text, {
            path: loaded.path,
            hash: loaded.hash,
            blockCount: blocks.length,
            matchCount: matches.length,
            truncated: bounded.truncated
          })
        }

        if (format === 'outline') {
          const body = `${headerLines.join('\n')}\n\n### Outline\n${formatOutline(blocks)}`
          return okResult(body, {
            path: loaded.path,
            hash: loaded.hash,
            blockCount: blocks.length,
            wordCount: words
          })
        }

        const slice = blocks.slice(blockOffset, blockOffset + maxBlocks)
        const hasMore = blockOffset + slice.length < blocks.length

        let rendered: string
        if (format === 'html') {
          rendered =
            slice.length === 0
              ? '_(empty document)_'
              : slice
                  .map((b) => (includeIndices ? `<!-- [${b.index}] ${b.kind} -->\n${b.html}` : b.html))
                  .join('\n')
        } else {
          rendered =
            slice.length === 0
              ? '_(empty document)_'
              : slice
                  .map((b) => {
                    const text = b.markdown || '(empty paragraph)'
                    return includeIndices ? `[${b.index}] ${text}` : text
                  })
                  .join('\n\n')
        }

        const moreNote = hasMore
          ? `\n\n_(Showing blocks ${blockOffset}..${blockOffset + slice.length - 1} of ${blocks.length} — pass blockOffset: ${blockOffset + slice.length} to read more)_`
          : ''

        const body = `${headerLines.join('\n')}\n\n### Content\n\n${rendered}${moreNote}`
        const bounded = truncateToolText(body)
        return okResult(bounded.text, {
          path: loaded.path,
          hash: loaded.hash,
          blockCount: blocks.length,
          blocksReturned: slice.length,
          wordCount: words,
          hasMore,
          truncated: bounded.truncated
        })
      } catch (cause: unknown) {
        return errorResult(formatErrorMessage(cause))
      }
    }
  }
}

// =============================================================================
// word_edit
// =============================================================================

interface WordEditParams {
  path: string
  createIfMissing?: boolean
  expectedHash?: string
  dryRun?: boolean
  operations: Array<Record<string, unknown>>
}

export const WORD_EDIT_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  required: ['path', 'operations'],
  properties: {
    path: {
      type: 'string',
      description: 'Path to the .docx (or .doc) file relative to the workspace root.'
    },
    createIfMissing: {
      type: 'boolean',
      description: 'If true, creates a new .docx document when the file does not yet exist (default: false).'
    },
    expectedHash: {
      type: 'string',
      description: 'Optional SHA-256 hash from word_read for optimistic concurrency protection.'
    },
    dryRun: {
      type: 'boolean',
      description: 'If true, validates and applies operations in memory without writing to disk (default: false).'
    },
    operations: {
      type: 'array',
      minItems: 1,
      description:
        'Ordered list of transactional Word operations. Block indices are 0-based (as shown by word_read). Content can be provided as clean Markdown ("markdown") or sanitized HTML ("html").',
      items: {
        type: 'object',
        required: ['op'],
        properties: {
          op: {
            type: 'string',
            enum: [
              'replaceAll',
              'replaceText',
              'insertBlocks',
              'replaceBlock',
              'deleteBlocks',
              'updateTableCell',
              'appendTableRow',
              'deleteTableRow',
              'setPageMargins'
            ],
            description: 'Operation kind.'
          },
          markdown: {
            type: 'string',
            description: 'Clean Markdown content (headings, bold/italic/strike/code, links, lists, blockquotes, code fences, GFM tables).'
          },
          html: {
            type: 'string',
            description: 'TipTap-compatible HTML content (use when you need custom text colors, highlights, alignment, or underline).'
          },
          find: {
            type: 'string',
            description: 'For replaceText: text or regex pattern to find.'
          },
          replace: {
            type: 'string',
            description: 'For replaceText: replacement text.'
          },
          blockIndex: {
            type: 'integer',
            minimum: 0,
            description: '0-based block index (for replaceText, insertBlocks, replaceBlock, or table ops).'
          },
          endBlockIndex: {
            type: 'integer',
            minimum: 0,
            description: '0-based inclusive end block index (for replaceBlock or deleteBlocks).'
          },
          startBlockIndex: {
            type: 'integer',
            minimum: 0,
            description: '0-based inclusive start block index (for deleteBlocks).'
          },
          matchCase: {
            type: 'boolean',
            description: 'For replaceText: case-sensitive matching (default: true).'
          },
          regex: {
            type: 'boolean',
            description: 'For replaceText: treat "find" as a JavaScript RegExp (default: false).'
          },
          replaceAll: {
            type: 'boolean',
            description: 'For replaceText: replace every match instead of only the first (default: false).'
          },
          expectedCount: {
            type: 'integer',
            minimum: 1,
            description: 'For replaceText: fail transaction if actual match count differs from expectedCount.'
          },
          position: {
            type: 'string',
            enum: ['start', 'end', 'before', 'after', 'underHeading'],
            description: 'For insertBlocks: where to insert the new blocks (default: "end").'
          },
          heading: {
            type: 'string',
            description: 'For insertBlocks(position="underHeading"): heading text to insert at the end of that section.'
          },
          tableIndex: {
            type: 'integer',
            minimum: 0,
            description: 'For table operations: 0-based index among tables in the document (default: 0).'
          },
          row: {
            type: 'integer',
            minimum: 0,
            description: 'For updateTableCell / deleteTableRow: 0-based row index inside the table.'
          },
          col: {
            type: 'integer',
            minimum: 0,
            description: 'For updateTableCell: 0-based column index inside the table row.'
          },
          cells: {
            type: 'array',
            items: { type: 'string' },
            description: 'For appendTableRow: array of cell contents for the new row.'
          },
          format: {
            type: 'string',
            enum: ['markdown', 'html'],
            description: 'For appendTableRow: how to parse cell strings (default: "markdown").'
          },
          unit: {
            type: 'string',
            enum: ['inches', 'twips'],
            description: 'For setPageMargins: margin unit (default: "inches"; 1 inch = 1440 twips).'
          },
          top: { type: 'number', minimum: 0 },
          right: { type: 'number', minimum: 0 },
          bottom: { type: 'number', minimum: 0 },
          left: { type: 'number', minimum: 0 }
        }
      }
    }
  }
}

export function createWordEditTool(): PiToolDefinition<WordEditParams, Record<string, unknown>> {
  return {
    name: 'word_edit',
    label: 'Edit Word',
    description:
      'Create or edit a Word (.docx or .doc) document transactionally using Markdown or HTML: full replace, formatting-preserving find/replace, block insert/replace/delete, insert under a heading, surgical table cell/row edits, and page margins.',
    promptSnippet:
      'Create or edit Word (.docx, .doc) documents transactionally using Markdown or HTML: find/replace, block/section edits, tables, and page margins.',
    promptGuidelines: [
      'Always use word_edit instead of bash/Python scripts to create or modify .docx/.doc files.',
      'Prefer surgical operations (replaceText, insertBlocks, replaceBlock, updateTableCell, appendTableRow) over replaceAll when editing existing documents.'
    ],
    parameters: WORD_EDIT_PARAMETERS,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false
    },
    executionMode: 'sequential',
    execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
      try {
        if (!Array.isArray(params?.operations) || params.operations.length === 0) {
          return errorResult('"operations" must be a non-empty array of edit operations.')
        }

        const createIfMissing = Boolean(params.createIfMissing)
        const dryRun = Boolean(params.dryRun)
        const resolved = resolveToolFilePath(ctx, params.path, WORD_EXTENSIONS, {
          mustExist: !createIfMissing
        })

        return await withFileLock(resolved.absPath, async () => {
          const existed = existsSync(resolved.absPath)
          let currentHtml = '<p></p>'
          let currentMargins: DocumentPageMargins | undefined = { ...DEFAULT_MARGINS_TWIPS }
          let initialHash: string | null = null
          let warnings: OfficeFormatWarning[] = []

          if (existed) {
            const loaded = await readOfficeFile(resolved.projectPath, resolved.relPath)
            if (loaded.kind !== 'document') {
              return errorResult(`Cannot edit "${resolved.relPath}": file is not a readable Word document.`)
            }
            if (loaded.readOnly) {
              return errorResult(
                `Cannot write directly to read-only legacy file "${resolved.relPath}": ${loaded.readOnlyReason ?? 'no .doc converter available'}. Create a .docx copy instead.`
              )
            }
            if (params.expectedHash && loaded.hash !== params.expectedHash) {
              return errorResult(
                `Conflict: "${resolved.relPath}" changed on disk (expected hash ${params.expectedHash}, current hash ${loaded.hash}). Re-read with word_read first.`,
                { conflict: true, diskHash: loaded.hash }
              )
            }
            currentHtml = loaded.html
            currentMargins = loaded.pageMargins ?? { ...DEFAULT_MARGINS_TWIPS }
            initialHash = loaded.hash
            warnings = loaded.warnings
          }

          const opSummaries: string[] = []

          for (let i = 0; i < params.operations.length; i++) {
            const rawOp = params.operations[i]
            const tag = `operations[${i}]`
            if (!isRecord(rawOp) || typeof rawOp.op !== 'string') {
              throw new Error(`${tag}: must be an object with a string "op" field.`)
            }
            const op = rawOp.op

            switch (op) {
              case 'replaceAll': {
                currentHtml = resolveWordContentHtml({
                  markdown: typeof rawOp.markdown === 'string' ? rawOp.markdown : undefined,
                  html: typeof rawOp.html === 'string' ? rawOp.html : undefined
                })
                opSummaries.push('replaceAll')
                break
              }

              case 'replaceText': {
                if (typeof rawOp.find !== 'string') {
                  throw new Error(`${tag} (replaceText): "find" must be a string.`)
                }
                if (typeof rawOp.replace !== 'string') {
                  throw new Error(`${tag} (replaceText): "replace" must be a string.`)
                }
                const res = replaceTextInDocumentHtml(currentHtml, rawOp.find, rawOp.replace, {
                  blockIndex: typeof rawOp.blockIndex === 'number' ? rawOp.blockIndex : undefined,
                  matchCase: typeof rawOp.matchCase === 'boolean' ? rawOp.matchCase : true,
                  regex: Boolean(rawOp.regex),
                  replaceAll: Boolean(rawOp.replaceAll),
                  expectedCount:
                    typeof rawOp.expectedCount === 'number' ? rawOp.expectedCount : undefined
                })
                currentHtml = res.html
                opSummaries.push(`replaceText(${res.replacements} replacement(s))`)
                break
              }

              case 'insertBlocks': {
                const insertedHtml = resolveWordContentHtml({
                  markdown: typeof rawOp.markdown === 'string' ? rawOp.markdown : undefined,
                  html: typeof rawOp.html === 'string' ? rawOp.html : undefined
                })
                const insertedBlocks = parseDocumentBlocks(insertedHtml)
                const blocks = parseDocumentBlocks(currentHtml)
                const position = typeof rawOp.position === 'string' ? rawOp.position : 'end'

                let insertAt = blocks.length
                if (position === 'start') {
                  insertAt = 0
                } else if (position === 'end') {
                  insertAt = blocks.length
                } else if (position === 'before' || position === 'after') {
                  const idx = rawOp.blockIndex
                  if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= blocks.length) {
                    throw new Error(
                      `${tag} (insertBlocks): blockIndex ${String(idx)} out of range (0..${Math.max(0, blocks.length - 1)}).`
                    )
                  }
                  insertAt = position === 'before' ? idx : idx + 1
                } else if (position === 'underHeading') {
                  if (typeof rawOp.heading !== 'string') {
                    throw new Error(`${tag} (insertBlocks): "heading" is required when position="underHeading".`)
                  }
                  insertAt = findHeadingSectionEnd(blocks, rawOp.heading)
                } else {
                  throw new Error(`${tag} (insertBlocks): invalid position "${position}".`)
                }

                const nextBlocks = [
                  ...blocks.slice(0, insertAt),
                  ...insertedBlocks,
                  ...blocks.slice(insertAt)
                ]
                currentHtml = serializeDocumentBlocks(nextBlocks)
                opSummaries.push(`insertBlocks(${insertedBlocks.length} block(s) at [${insertAt}])`)
                break
              }

              case 'replaceBlock': {
                const blocks = parseDocumentBlocks(currentHtml)
                const startIdx = rawOp.blockIndex
                if (
                  typeof startIdx !== 'number' ||
                  !Number.isInteger(startIdx) ||
                  startIdx < 0 ||
                  startIdx >= blocks.length
                ) {
                  throw new Error(
                    `${tag} (replaceBlock): blockIndex ${String(startIdx)} out of range (0..${Math.max(0, blocks.length - 1)}).`
                  )
                }
                const endIdx =
                  typeof rawOp.endBlockIndex === 'number' ? rawOp.endBlockIndex : startIdx
                if (!Number.isInteger(endIdx) || endIdx < startIdx || endIdx >= blocks.length) {
                  throw new Error(
                    `${tag} (replaceBlock): endBlockIndex ${String(endIdx)} out of range (${startIdx}..${blocks.length - 1}).`
                  )
                }
                const replacementHtml = resolveWordContentHtml({
                  markdown: typeof rawOp.markdown === 'string' ? rawOp.markdown : undefined,
                  html: typeof rawOp.html === 'string' ? rawOp.html : undefined
                })
                const replacementBlocks = parseDocumentBlocks(replacementHtml)
                const nextBlocks = [
                  ...blocks.slice(0, startIdx),
                  ...replacementBlocks,
                  ...blocks.slice(endIdx + 1)
                ]
                currentHtml = serializeDocumentBlocks(nextBlocks)
                opSummaries.push(
                  startIdx === endIdx
                    ? `replaceBlock([${startIdx}])`
                    : `replaceBlock([${startIdx}..${endIdx}])`
                )
                break
              }

              case 'deleteBlocks': {
                const blocks = parseDocumentBlocks(currentHtml)
                const startIdx =
                  typeof rawOp.startBlockIndex === 'number'
                    ? rawOp.startBlockIndex
                    : rawOp.blockIndex
                if (
                  typeof startIdx !== 'number' ||
                  !Number.isInteger(startIdx) ||
                  startIdx < 0 ||
                  startIdx >= blocks.length
                ) {
                  throw new Error(
                    `${tag} (deleteBlocks): startBlockIndex ${String(startIdx)} out of range (0..${Math.max(0, blocks.length - 1)}).`
                  )
                }
                const endIdx =
                  typeof rawOp.endBlockIndex === 'number' ? rawOp.endBlockIndex : startIdx
                if (!Number.isInteger(endIdx) || endIdx < startIdx || endIdx >= blocks.length) {
                  throw new Error(
                    `${tag} (deleteBlocks): endBlockIndex ${String(endIdx)} out of range (${startIdx}..${blocks.length - 1}).`
                  )
                }
                const nextBlocks = [...blocks.slice(0, startIdx), ...blocks.slice(endIdx + 1)]
                currentHtml = serializeDocumentBlocks(nextBlocks)
                opSummaries.push(`deleteBlocks([${startIdx}..${endIdx}])`)
                break
              }

              case 'updateTableCell': {
                if (typeof rawOp.row !== 'number' || typeof rawOp.col !== 'number') {
                  throw new Error(`${tag} (updateTableCell): "row" and "col" must be 0-based integers.`)
                }
                currentHtml = updateTableCellInHtml(currentHtml, {
                  blockIndex: typeof rawOp.blockIndex === 'number' ? rawOp.blockIndex : undefined,
                  tableIndex: typeof rawOp.tableIndex === 'number' ? rawOp.tableIndex : undefined,
                  row: rawOp.row,
                  col: rawOp.col,
                  markdown: typeof rawOp.markdown === 'string' ? rawOp.markdown : undefined,
                  html: typeof rawOp.html === 'string' ? rawOp.html : undefined
                })
                opSummaries.push(`updateTableCell(r${rawOp.row}, c${rawOp.col})`)
                break
              }

              case 'appendTableRow': {
                if (!Array.isArray(rawOp.cells)) {
                  throw new Error(`${tag} (appendTableRow): "cells" must be an array of strings.`)
                }
                currentHtml = appendTableRowInHtml(currentHtml, {
                  blockIndex: typeof rawOp.blockIndex === 'number' ? rawOp.blockIndex : undefined,
                  tableIndex: typeof rawOp.tableIndex === 'number' ? rawOp.tableIndex : undefined,
                  cells: rawOp.cells.map((c) => (c === null || c === undefined ? '' : String(c))),
                  format: rawOp.format === 'html' ? 'html' : 'markdown'
                })
                opSummaries.push(`appendTableRow(${rawOp.cells.length} cell(s))`)
                break
              }

              case 'deleteTableRow': {
                if (typeof rawOp.row !== 'number') {
                  throw new Error(`${tag} (deleteTableRow): "row" must be a 0-based integer.`)
                }
                currentHtml = deleteTableRowInHtml(currentHtml, {
                  blockIndex: typeof rawOp.blockIndex === 'number' ? rawOp.blockIndex : undefined,
                  tableIndex: typeof rawOp.tableIndex === 'number' ? rawOp.tableIndex : undefined,
                  row: rawOp.row
                })
                opSummaries.push(`deleteTableRow(r${rawOp.row})`)
                break
              }

              case 'setPageMargins': {
                const factor = rawOp.unit === 'twips' ? 1 : 1440
                const nextMargins: DocumentPageMargins = { ...(currentMargins ?? DEFAULT_MARGINS_TWIPS) }
                for (const side of ['top', 'right', 'bottom', 'left'] as const) {
                  const val = rawOp[side]
                  if (val !== undefined) {
                    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
                      throw new Error(`${tag} (setPageMargins): "${side}" must be a non-negative number.`)
                    }
                    nextMargins[side] = Math.round(val * factor)
                  }
                }
                currentMargins = nextMargins
                opSummaries.push(`setPageMargins(${formatMarginsSummary(nextMargins)})`)
                break
              }

              default:
                throw new Error(`${tag}: unknown operation "${op}".`)
            }
          }

          let nextHash = initialHash
          if (!dryRun) {
            const writeRes = await writeOfficeDocument(
              resolved.projectPath,
              resolved.relPath,
              { html: currentHtml, pageMargins: currentMargins },
              params.expectedHash ?? null
            )
            if (writeRes.status === 'conflict') {
              return errorResult(
                `Conflict while writing "${resolved.relPath}" (disk hash ${writeRes.diskHash}). Re-read with word_read first.`,
                { conflict: true, diskHash: writeRes.diskHash }
              )
            }
            nextHash = writeRes.hash
          }

          const finalBlocks = parseDocumentBlocks(currentHtml)
          const lines: string[] = [
            dryRun
              ? `**Dry run succeeded** for \`${resolved.relPath}\` (no file written)`
              : `**${existed ? 'Updated' : 'Created'}** \`${resolved.relPath}\` (${resolved.ext.toUpperCase()}, ${finalBlocks.length} block${finalBlocks.length === 1 ? '' : 's'}, ~${countWords(finalBlocks)} words, hash: \`${nextHash}\`)`,
            `**Applied (${opSummaries.length}):** ${opSummaries.join(', ')}`,
            `**Outline:**\n${formatOutline(finalBlocks)}`
          ]
          if (warnings.length > 0) {
            lines.push(
              `**Note (unmodeled source features):** ${warnings.map((w) => w.message).join(' | ')}`
            )
          }

          const bounded = truncateToolText(lines.join('\n\n'))
          return okResult(bounded.text, {
            path: resolved.relPath,
            created: !existed && !dryRun,
            dryRun,
            hash: nextHash,
            blockCount: finalBlocks.length,
            operationsApplied: opSummaries.length,
            warnings: warnings.map((w) => w.code)
          })
        })
      } catch (cause: unknown) {
        return errorResult(formatErrorMessage(cause))
      }
    }
  }
}
