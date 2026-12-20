/**
 * Cell-level Jupyter notebook tools (`notebook_read`, `notebook_edit_cell`, `notebook_insert_cell`,
 * `notebook_delete_cell`). They parse `.ipynb` files with the shared nbformat helpers, so the model
 * reads and edits cells instead of raw notebook JSON, under the same context isolation as the
 * built-in file tools.
 */

import { readFile as fsReadFile, writeFile as fsWriteFile } from 'node:fs/promises'
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import { type Static, Type } from 'typebox'
import { createCell, parseNotebook, serializeNotebook } from '../../core/notebook'
import type { NotebookCell, NotebookCellType, NotebookDocument } from '../../shared/types'
import { assertAllowedExistingFile } from './isolated-tools'
import { formatNotebookForModel, isNotebookPath } from './notebook-format'
import type { VaultAccessPort } from './types'

/** Creates the notebook cell tools for the given vault root. */
export function createNotebookTools(vaultRoot: string, vault: VaultAccessPort): ToolDefinition<any, any>[] {
  return [
    createNotebookReadTool(vaultRoot, vault),
    createNotebookEditCellTool(vaultRoot, vault),
    createNotebookInsertCellTool(vaultRoot, vault),
    createNotebookDeleteCellTool(vaultRoot, vault)
  ]
}

const pathParam = Type.String({ description: 'Path to the .ipynb notebook, relative to the vault root.' })

const cellParam = Type.String({
  description: 'Cell to target: its id, or its 1-based cell number as shown by notebook_read (e.g. "3").'
})

const cellTypeParam = Type.Unsafe<NotebookCellType>({
  type: 'string',
  enum: ['code', 'markdown', 'raw'],
  description: 'Cell type: "code" (Python), "markdown", or "raw".'
})

const readParams = Type.Object(
  {
    path: pathParam,
    cells: Type.Optional(
      Type.Array(cellParam, { description: 'Only return these cells (default: all cells).' })
    ),
    includeOutputs: Type.Optional(
      Type.Boolean({
        description:
          "Include each cell's outputs as text in `output` (null when the cell has no output). Default: false."
      })
    )
  },
  { additionalProperties: false }
)

type ReadInput = Static<typeof readParams>

function createNotebookReadTool(
  vaultRoot: string,
  vault: VaultAccessPort
): ToolDefinition<typeof readParams, { cellCount: number }> {
  return {
    name: 'notebook_read',
    label: 'Read Notebook',
    description:
      'Read a Jupyter notebook (.ipynb) as a JSON list of numbered cells: id, type, execution count, source, and with `includeOutputs` the text of each cell\'s outputs (null when there is none; images are summarized). Use this instead of `read` for notebooks.',
    promptSnippet: 'Read the cells of a Jupyter notebook',
    parameters: readParams,
    async execute(_toolCallId, params: ReadInput) {
      const { relPath, doc } = await loadNotebook(params.path, vaultRoot, vault)
      const cellIndexes = params.cells?.map((ref) => resolveCellIndex(doc, ref))
      const includeOutputs = params.includeOutputs ?? false
      return {
        content: [{ type: 'text', text: formatNotebookForModel(relPath, doc, { cellIndexes, includeOutputs }) }],
        details: { cellCount: doc.cells.length }
      }
    }
  }
}

const editParams = Type.Object(
  {
    path: pathParam,
    cell: cellParam,
    source: Type.String({ description: 'The complete new source of the cell (replaces the old source).' }),
    cell_type: Type.Optional(cellTypeParam)
  },
  { additionalProperties: false }
)

type EditInput = Static<typeof editParams>

function createNotebookEditCellTool(
  vaultRoot: string,
  vault: VaultAccessPort
): ToolDefinition<typeof editParams, { cellNumber: number }> {
  return {
    name: 'notebook_edit_cell',
    label: 'Edit Notebook Cell',
    description:
      "Replace the source of one notebook cell, optionally changing its type. Code cells keep their outputs until the user re-runs them; changing a cell's type clears its outputs.",
    promptSnippet: 'Replace the source of a Jupyter notebook cell',
    parameters: editParams,
    async execute(_toolCallId, params: EditInput) {
      const loaded = await loadNotebook(params.path, vaultRoot, vault)
      const index = resolveCellIndex(loaded.doc, params.cell)
      const cell = loaded.doc.cells[index]!
      const cellType = params.cell_type ?? cell.cell_type
      const edited: NotebookCell =
        cellType === cell.cell_type
          ? { ...cell, source: params.source }
          : { ...cell, cell_type: cellType, source: params.source, outputs: [], execution_count: null }
      const cells = loaded.doc.cells.map((existing, at) => (at === index ? edited : existing))
      await saveNotebook(loaded, { ...loaded.doc, cells }, vault)
      return {
        content: [{ type: 'text', text: `Updated cell ${index + 1} (id ${edited.id}, ${edited.cell_type}).` }],
        details: { cellNumber: index + 1 }
      }
    }
  }
}

const insertParams = Type.Object(
  {
    path: pathParam,
    cell_type: cellTypeParam,
    source: Type.String({ description: 'Source of the new cell.' }),
    after: Type.Optional(
      Type.String({
        description:
          'Insert after this cell (id or 1-based number). Use "0" to insert at the top. Default: append at the end.'
      })
    )
  },
  { additionalProperties: false }
)

type InsertInput = Static<typeof insertParams>

function createNotebookInsertCellTool(
  vaultRoot: string,
  vault: VaultAccessPort
): ToolDefinition<typeof insertParams, { cellNumber: number }> {
  return {
    name: 'notebook_insert_cell',
    label: 'Insert Notebook Cell',
    description: 'Insert a new code, markdown, or raw cell into a Jupyter notebook.',
    promptSnippet: 'Insert a new cell into a Jupyter notebook',
    parameters: insertParams,
    async execute(_toolCallId, params: InsertInput) {
      const loaded = await loadNotebook(params.path, vaultRoot, vault)
      const position =
        params.after === undefined
          ? loaded.doc.cells.length
          : params.after.trim() === '0'
            ? 0
            : resolveCellIndex(loaded.doc, params.after) + 1
      const created = createCell(params.cell_type, params.source)
      const cells = [...loaded.doc.cells.slice(0, position), created, ...loaded.doc.cells.slice(position)]
      await saveNotebook(loaded, { ...loaded.doc, cells }, vault)
      return {
        content: [
          {
            type: 'text',
            text: `Inserted ${created.cell_type} cell ${position + 1} (id ${created.id}). The notebook now has ${cells.length} cells; cells after it moved down by one.`
          }
        ],
        details: { cellNumber: position + 1 }
      }
    }
  }
}

const deleteParams = Type.Object({ path: pathParam, cell: cellParam }, { additionalProperties: false })

type DeleteInput = Static<typeof deleteParams>

function createNotebookDeleteCellTool(
  vaultRoot: string,
  vault: VaultAccessPort
): ToolDefinition<typeof deleteParams, { cellNumber: number }> {
  return {
    name: 'notebook_delete_cell',
    label: 'Delete Notebook Cell',
    description: 'Delete one cell from a Jupyter notebook.',
    promptSnippet: 'Delete a cell from a Jupyter notebook',
    parameters: deleteParams,
    async execute(_toolCallId, params: DeleteInput) {
      const loaded = await loadNotebook(params.path, vaultRoot, vault)
      const index = resolveCellIndex(loaded.doc, params.cell)
      const removed = loaded.doc.cells[index]!
      const cells = loaded.doc.cells.filter((_cell, at) => at !== index)
      await saveNotebook(loaded, { ...loaded.doc, cells }, vault)
      return {
        content: [
          {
            type: 'text',
            text: `Deleted cell ${index + 1} (id ${removed.id}). The notebook now has ${cells.length} cells; cells after it moved up by one.`
          }
        ],
        details: { cellNumber: index + 1 }
      }
    }
  }
}

interface LoadedNotebook {
  relPath: string
  realAbsPath: string
  doc: NotebookDocument
}

async function loadNotebook(path: string, vaultRoot: string, vault: VaultAccessPort): Promise<LoadedNotebook> {
  const { relPath, realAbsPath } = assertAllowedExistingFile(path, vaultRoot, vault)
  if (!isNotebookPath(relPath)) {
    throw new Error(`'${relPath}' is not a Jupyter notebook (.ipynb).`)
  }
  const doc = parseNotebook(await fsReadFile(realAbsPath, 'utf-8'))
  return { relPath, realAbsPath, doc }
}

async function saveNotebook(loaded: LoadedNotebook, doc: NotebookDocument, vault: VaultAccessPort): Promise<void> {
  await fsWriteFile(loaded.realAbsPath, serializeNotebook(doc), 'utf-8')
  vault.onFilesModifiedByAi([loaded.relPath])
}

/** Resolves a cell reference (id first, then 1-based number) to an index, or throws a message the model can act on. */
function resolveCellIndex(doc: NotebookDocument, ref: string): number {
  const trimmed = ref.trim()
  const byId = doc.cells.findIndex((cell) => cell.id === trimmed)
  if (byId >= 0) return byId
  if (/^\d+$/.test(trimmed)) {
    const number = Number(trimmed)
    if (number >= 1 && number <= doc.cells.length) return number - 1
  }
  throw new Error(
    doc.cells.length === 0
      ? `Cell '${ref}' not found: the notebook has no cells.`
      : `Cell '${ref}' not found: use a cell id or a number from 1 to ${doc.cells.length}.`
  )
}
