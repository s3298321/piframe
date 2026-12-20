/**
 * JSON view of Jupyter notebooks for the model: numbered cells with ids, sources, and optionally outputs.
 * Shared by the notebook cell tools and the isolated `read` tool, so notebooks never reach the model as raw nbformat.
 */

import { extractMimeText } from '../../core/notebook'
import type { NotebookCell, NotebookCellType, NotebookDocument, NotebookOutput } from '../../shared/types'

/** True for paths of Jupyter notebooks, which the notebook cell tools own. */
export function isNotebookPath(path: string): boolean {
  return path.toLowerCase().endsWith('.ipynb')
}

/** Which cells to show and whether to include their outputs. */
export interface NotebookViewOptions {
  /** Cell indexes to show, in order (default: all cells). */
  cellIndexes?: number[]
  includeOutputs: boolean
}

interface CellView {
  number: number
  id: string
  type: NotebookCellType
  /** Code cells only: the run count, or null if the cell has not run. */
  executionCount?: number | null
  source: string
  /** Present when outputs are requested: the cell's outputs as text, or null if it has none. */
  output?: string | null
}

/** Renders a notebook (or some of its cells) as a JSON cell list for the model. */
export function formatNotebookForModel(relPath: string, doc: NotebookDocument, options: NotebookViewOptions): string {
  const indexes = options.cellIndexes ?? doc.cells.map((_cell, index) => index)
  const cells = indexes.map((index) => cellView(doc.cells[index]!, index, options.includeOutputs))
  return JSON.stringify({ path: relPath, cellCount: doc.cells.length, cells }, null, 2)
}

function cellView(cell: NotebookCell, index: number, includeOutputs: boolean): CellView {
  const view: CellView = { number: index + 1, id: cell.id, type: cell.cell_type, source: cell.source }
  if (cell.cell_type === 'code') view.executionCount = cell.execution_count
  if (includeOutputs) {
    view.output = cell.outputs.length > 0 ? cell.outputs.map(formatOutput).join('\n\n') : null
  }
  return view
}

// Terminal color codes in tracebacks are noise for the model.
const ANSI_ESCAPE_RE = /\u001b\[[0-9;]*[A-Za-z]/g

function formatOutput(output: NotebookOutput): string {
  switch (output.output_type) {
    case 'stream':
      return clip(output.name === 'stderr' ? `[stderr]\n${output.text}` : output.text)
    case 'execute_result':
    case 'display_data': {
      const text = extractMimeText(output.data, 'text/plain') ?? extractMimeText(output.data, 'text/markdown')
      if (text !== null) return clip(text)
      return `[${Object.keys(output.data).join(', ') || 'empty'} output]`
    }
    case 'error':
      return clip([`${output.ename}: ${output.evalue}`, ...output.traceback].join('\n').replace(ANSI_ESCAPE_RE, ''))
  }
}

// One large output (a printed DataFrame, a long loop) must not crowd out the rest of the notebook.
const MAX_OUTPUT_CHARS = 4000

function clip(text: string): string {
  const trimmed = text.replace(/\n+$/, '')
  return trimmed.length > MAX_OUTPUT_CHARS
    ? `${trimmed.slice(0, MAX_OUTPUT_CHARS)}\n[output truncated, ${trimmed.length} chars total]`
    : trimmed
}
