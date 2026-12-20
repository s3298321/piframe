/**
 * Pure nbformat v4 (.ipynb) parser, serializer, and cell/MIME helpers.
 * Zero Node or Electron dependencies — safe to import in main, preload, and renderer.
 */

import type {
  NotebookCell,
  NotebookCellType,
  NotebookDocument,
  NotebookMimeBundle,
  NotebookOutput
} from '../shared/types'

const VALID_CELL_TYPES = new Set<NotebookCellType>(['code', 'markdown', 'raw'])
const CELL_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/

let fallbackCellCounter = 0

function generateCellId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  fallbackCellCounter += 1
  return `cell-${Date.now().toString(36)}-${fallbackCellCounter}`
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cloneMetadata(value: unknown): Record<string, unknown> {
  if (!isPlainRecord(value)) {
    return {}
  }
  return { ...value }
}

function defaultPythonMetadata(): Record<string, unknown> {
  return {
    kernelspec: {
      display_name: 'Python 3',
      language: 'python',
      name: 'python3'
    },
    language_info: {
      name: 'python',
      file_extension: '.py',
      mimetype: 'text/x-python'
    }
  }
}

/** Normalizes an nbformat multiline value (string or string[]) into a single string. */
export function normalizeMultiline(value: unknown): string {
  if (typeof value === 'string') {
    return value
  }
  if (Array.isArray(value)) {
    return value.map((part) => (typeof part === 'string' ? part : String(part ?? ''))).join('')
  }
  return ''
}

/** Converts a string into an nbformat multiline string[] where every line except a non-terminated last ends in `\n`. */
export function toMultilineArray(text: string): string[] {
  if (text.length === 0) {
    return []
  }
  const parts = text.split('\n')
  const endsWithNewline = text.endsWith('\n')
  const count = endsWithNewline ? parts.length - 1 : parts.length
  const lines: string[] = []
  for (let i = 0; i < count; i += 1) {
    const line = parts[i] ?? ''
    const isLast = i === count - 1
    lines.push(endsWithNewline || !isLast ? `${line}\n` : line)
  }
  return lines
}

/** Extracts a displayable string for `mime` from a `NotebookMimeBundle`, or null if absent. */
export function extractMimeText(bundle: NotebookMimeBundle, mime: string): string | null {
  const value = bundle[mime]
  if (value === undefined || value === null) {
    return null
  }
  if (typeof value === 'string') {
    return value
  }
  if (Array.isArray(value)) {
    return normalizeMultiline(value)
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value, null, 2)
    } catch {
      return String(value)
    }
  }
  return String(value)
}

/** Creates a new normalized `NotebookCell` of the given type. */
export function createCell(cellType: NotebookCellType, source = '', id?: string): NotebookCell {
  return {
    id: id !== undefined && id.length > 0 ? id : generateCellId(),
    cell_type: cellType,
    source,
    execution_count: null,
    outputs: [],
    metadata: {}
  }
}

/** Creates an empty nbformat 4.5 Python notebook with one empty code cell. */
export function createEmptyNotebook(): NotebookDocument {
  return {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: defaultPythonMetadata(),
    cells: [createCell('code')]
  }
}

function normalizeMimeBundle(raw: unknown): NotebookMimeBundle {
  if (!isPlainRecord(raw)) {
    return {}
  }
  const bundle: NotebookMimeBundle = {}
  for (const [mime, value] of Object.entries(raw)) {
    if (typeof value === 'string') {
      bundle[mime] = value
    } else if (Array.isArray(value)) {
      if (value.every((entry) => typeof entry === 'string')) {
        bundle[mime] = normalizeMultiline(value)
      } else {
        bundle[mime] = JSON.stringify(value, null, 2)
      }
    } else if (isPlainRecord(value)) {
      bundle[mime] = { ...value }
    } else if (value !== null && value !== undefined) {
      bundle[mime] = String(value)
    }
  }
  return bundle
}

function normalizeExecutionCount(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
    return value
  }
  return null
}

function normalizeOutput(raw: unknown): NotebookOutput | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  const outputType = raw.output_type
  switch (outputType) {
    case 'stream': {
      const name = raw.name === 'stderr' ? 'stderr' : 'stdout'
      return {
        output_type: 'stream',
        name,
        text: normalizeMultiline(raw.text)
      }
    }
    case 'execute_result':
      return {
        output_type: 'execute_result',
        execution_count: normalizeExecutionCount(raw.execution_count),
        data: normalizeMimeBundle(raw.data),
        metadata: cloneMetadata(raw.metadata)
      }
    case 'display_data':
      return {
        output_type: 'display_data',
        data: normalizeMimeBundle(raw.data),
        metadata: cloneMetadata(raw.metadata)
      }
    case 'error': {
      const ename = typeof raw.ename === 'string' ? raw.ename : 'Error'
      const evalue = typeof raw.evalue === 'string' ? raw.evalue : ''
      let traceback: string[]
      if (Array.isArray(raw.traceback)) {
        traceback = raw.traceback.map((line) => (typeof line === 'string' ? line : String(line ?? '')))
      } else if (typeof raw.traceback === 'string') {
        traceback = [raw.traceback]
      } else {
        traceback = []
      }
      return {
        output_type: 'error',
        ename,
        evalue,
        traceback
      }
    }
    default:
      return null
  }
}

function allocateStableCellId(rawId: unknown, index: number, usedIds: Set<string>): string {
  if (typeof rawId === 'string' && CELL_ID_RE.test(rawId) && !usedIds.has(rawId)) {
    usedIds.add(rawId)
    return rawId
  }
  const base = `cell-${index + 1}`
  if (!usedIds.has(base)) {
    usedIds.add(base)
    return base
  }
  let suffix = 2
  while (usedIds.has(`${base}-${suffix}`)) {
    suffix += 1
  }
  const unique = `${base}-${suffix}`
  usedIds.add(unique)
  return unique
}

/**
 * Parses a raw `.ipynb` JSON string into a normalized `NotebookDocument`.
 * Empty input produces a minimal nbformat 4.5 Python notebook with a stable cell ID;
 * malformed JSON throws an Error.
 */
export function parseNotebook(raw: string): NotebookDocument {
  if (raw.trim().length === 0) {
    return {
      nbformat: 4,
      nbformat_minor: 5,
      metadata: defaultPythonMetadata(),
      cells: [createCell('code', '', 'cell-1')]
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(`Invalid notebook JSON: ${message}`)
  }

  if (!isPlainRecord(parsed)) {
    throw new Error('Invalid notebook JSON: root value must be an object.')
  }

  const nbformat =
    typeof parsed.nbformat === 'number' && Number.isInteger(parsed.nbformat) && parsed.nbformat > 0
      ? parsed.nbformat
      : 4
  const nbformatMinor =
    typeof parsed.nbformat_minor === 'number' &&
    Number.isInteger(parsed.nbformat_minor) &&
    parsed.nbformat_minor >= 0
      ? parsed.nbformat_minor
      : 5

  const metadata = cloneMetadata(parsed.metadata)
  const rawCells = Array.isArray(parsed.cells) ? parsed.cells : []
  const usedIds = new Set<string>()
  const cells: NotebookCell[] = []

  for (let i = 0; i < rawCells.length; i += 1) {
    const rawCell = rawCells[i]
    if (!isPlainRecord(rawCell)) {
      continue
    }
    const cellType: NotebookCellType =
      typeof rawCell.cell_type === 'string' &&
      VALID_CELL_TYPES.has(rawCell.cell_type as NotebookCellType)
        ? (rawCell.cell_type as NotebookCellType)
        : 'code'

    const id = allocateStableCellId(rawCell.id, i, usedIds)
    const source = normalizeMultiline(rawCell.source)
    const cellMetadata = cloneMetadata(rawCell.metadata)
    const outputs: NotebookOutput[] = []
    if (cellType === 'code' && Array.isArray(rawCell.outputs)) {
      for (const rawOutput of rawCell.outputs) {
        const normalized = normalizeOutput(rawOutput)
        if (normalized !== null) {
          outputs.push(normalized)
        }
      }
    }

    const cell: NotebookCell = {
      id,
      cell_type: cellType,
      source,
      execution_count: cellType === 'code' ? normalizeExecutionCount(rawCell.execution_count) : null,
      outputs,
      metadata: cellMetadata
    }

    if (isPlainRecord(rawCell.attachments)) {
      cell.attachments = { ...rawCell.attachments }
    }

    cells.push(cell)
  }

  return {
    nbformat,
    nbformat_minor: nbformatMinor,
    metadata,
    cells
  }
}

function serializeMimeBundle(bundle: NotebookMimeBundle): Record<string, unknown> {
  const serialized: Record<string, unknown> = {}
  for (const [mime, value] of Object.entries(bundle)) {
    if (typeof value === 'string') {
      if (mime.startsWith('text/') && value.includes('\n')) {
        serialized[mime] = toMultilineArray(value)
      } else {
        serialized[mime] = value
      }
    } else if (Array.isArray(value)) {
      const joined = normalizeMultiline(value)
      if (mime.startsWith('text/') && joined.includes('\n')) {
        serialized[mime] = toMultilineArray(joined)
      } else {
        serialized[mime] = joined
      }
    } else {
      serialized[mime] = value
    }
  }
  return serialized
}

function serializeOutput(output: NotebookOutput): Record<string, unknown> {
  switch (output.output_type) {
    case 'stream':
      return {
        name: output.name,
        output_type: 'stream',
        text: toMultilineArray(output.text)
      }
    case 'execute_result':
      return {
        data: serializeMimeBundle(output.data),
        execution_count: output.execution_count,
        metadata: output.metadata,
        output_type: 'execute_result'
      }
    case 'display_data':
      return {
        data: serializeMimeBundle(output.data),
        metadata: output.metadata,
        output_type: 'display_data'
      }
    case 'error':
      return {
        ename: output.ename,
        evalue: output.evalue,
        output_type: 'error',
        traceback: [...output.traceback]
      }
  }
}

/**
 * Serializes a `NotebookDocument` to pretty-printed nbformat 4.5 JSON with multiline arrays
 * and a trailing newline, preserving unknown metadata and cell attachments.
 */
export function serializeNotebook(doc: NotebookDocument): string {
  const serializedCells = doc.cells.map((cell) => {
    const base: Record<string, unknown> =
      cell.cell_type === 'code'
        ? {
            cell_type: 'code',
            execution_count: cell.execution_count,
            id: cell.id,
            metadata: cell.metadata,
            outputs: cell.outputs.map(serializeOutput),
            source: toMultilineArray(cell.source)
          }
        : {
            cell_type: cell.cell_type,
            id: cell.id,
            metadata: cell.metadata,
            source: toMultilineArray(cell.source)
          }

    if (cell.attachments !== undefined) {
      base.attachments = cell.attachments
    }
    return base
  })

  const nbformat = doc.nbformat > 0 ? doc.nbformat : 4
  const nbformatMinor = nbformat === 4 ? Math.max(doc.nbformat_minor, 5) : doc.nbformat_minor

  const payload = {
    cells: serializedCells,
    metadata: doc.metadata,
    nbformat,
    nbformat_minor: nbformatMinor
  }

  return `${JSON.stringify(payload, null, 2)}\n`
}
