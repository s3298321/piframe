import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionToolContext, ToolDefinition } from '@earendil-works/pi-coding-agent'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createCell, parseNotebook, serializeNotebook } from '../../src/core/notebook'
import { createIsolatedBuiltinTools, createNotebookTools, ShadowWorkspace } from '../../src/main/pi'
import { VaultManager } from '../../src/main/vault'
import type { NotebookDocument } from '../../src/shared/types'

function getTool(tools: ToolDefinition[], name: string): ToolDefinition {
  const found = tools.find((tool) => tool.name === name)
  if (!found) throw new Error(`Expected tool '${name}' to exist`)
  return found
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
}

function dummyCtx(cwd: string): ExtensionToolContext {
  return {
    cwd,
    sessionManager: {
      getSessionId: () => 'notebook-tools-session',
      getSessionFile: () => undefined
    }
  } as unknown as ExtensionToolContext
}

function sampleNotebook(): NotebookDocument {
  const code = createCell('code', 'import math\nprint(math.pi)', 'code-a')
  code.execution_count = 1
  code.outputs = [
    { output_type: 'stream', name: 'stdout', text: '3.141592653589793\n' },
    { output_type: 'display_data', data: { 'image/png': 'iVBORw0KGgo=' }, metadata: {} },
    {
      output_type: 'error',
      ename: 'ValueError',
      evalue: 'bad value',
      traceback: ['\u001b[0;31mValueError\u001b[0m: bad value']
    }
  ]
  return {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {},
    cells: [createCell('markdown', '# Title', 'md-a'), code, createCell('code', 'x = 1', 'code-b')]
  }
}

describe('Notebook cell tools', () => {
  let tempRoot: string
  let vaultManager: VaultManager
  let vaultPath: string
  let shadow: ShadowWorkspace

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'piframe-notebook-tools-'))
    const vaultDir = join(tempRoot, 'vault')
    const userDataDir = join(tempRoot, 'user-data')
    mkdirSync(vaultDir, { recursive: true })
    mkdirSync(userDataDir, { recursive: true })
    vaultManager = new VaultManager({ userDataDir, watchDebounceMs: 25, showItemInFolder: () => {} })
    vaultPath = vaultManager.open(vaultDir).vault.path

    vaultManager.createFolder('', 'public')
    vaultManager.createFolder('', 'private')
    writeFileSync(join(vaultPath, 'public/analysis.ipynb'), serializeNotebook(sampleNotebook()))
    writeFileSync(join(vaultPath, 'public/notes.md'), '# Notes\n')
    writeFileSync(join(vaultPath, 'private/secret.ipynb'), serializeNotebook(sampleNotebook()))
    vaultManager.addPathToContext('public')

    shadow = new ShadowWorkspace(vaultManager, 'notebook-tools-test')
    shadow.syncFromVault()
  })

  afterEach(() => {
    shadow.dispose()
    vaultManager.close()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  const run = (tool: ToolDefinition, params: Record<string, unknown>) =>
    tool.execute('call', params, undefined, undefined, dummyCtx(vaultPath))

  const readDisk = (): NotebookDocument =>
    parseNotebook(readFileSync(join(vaultPath, 'public/analysis.ipynb'), 'utf-8'))

  it('notebook_read lists numbered cells as JSON, with outputs only on request and null when a cell has none', async () => {
    const tool = getTool(createNotebookTools(vaultPath, vaultManager), 'notebook_read')
    const plain = JSON.parse(textOf(await run(tool, { path: 'public/analysis.ipynb' })))

    expect(plain).toEqual({
      path: 'public/analysis.ipynb',
      cellCount: 3,
      cells: [
        { number: 1, id: 'md-a', type: 'markdown', source: '# Title' },
        { number: 2, id: 'code-a', type: 'code', executionCount: 1, source: 'import math\nprint(math.pi)' },
        { number: 3, id: 'code-b', type: 'code', executionCount: null, source: 'x = 1' }
      ]
    })

    const withOutputs = JSON.parse(
      textOf(await run(tool, { path: 'public/analysis.ipynb', cells: ['2', 'code-b'], includeOutputs: true }))
    )
    expect(withOutputs.cellCount).toBe(3)
    expect(withOutputs.cells.map((cell: { number: number }) => cell.number)).toEqual([2, 3])
    expect(withOutputs.cells[0].output).toBe(
      '3.141592653589793\n\n[image/png output]\n\nValueError: bad value\nValueError: bad value'
    )
    expect(withOutputs.cells[1].output).toBeNull()
  })

  it('notebook_edit_cell replaces one cell source and keeps outputs unless the type changes', async () => {
    const tool = getTool(createNotebookTools(vaultPath, vaultManager), 'notebook_edit_cell')

    await run(tool, { path: 'public/analysis.ipynb', cell: '2', source: 'print(math.e)' })
    let doc = readDisk()
    expect(doc.cells[1]).toMatchObject({ id: 'code-a', source: 'print(math.e)', execution_count: 1 })
    expect(doc.cells[1]!.outputs).toHaveLength(3)
    expect(doc.cells[0]!.source).toBe('# Title')

    await run(tool, { path: 'public/analysis.ipynb', cell: 'code-a', source: '## Now markdown', cell_type: 'markdown' })
    doc = readDisk()
    expect(doc.cells[1]).toMatchObject({ cell_type: 'markdown', source: '## Now markdown', outputs: [] })
  })

  it('notebook_insert_cell inserts at the top, after a cell, or at the end', async () => {
    const tool = getTool(createNotebookTools(vaultPath, vaultManager), 'notebook_insert_cell')

    const top = textOf(await run(tool, { path: 'public/analysis.ipynb', cell_type: 'markdown', source: 'Intro', after: '0' }))
    expect(top).toContain('Inserted markdown cell 1')
    await run(tool, { path: 'public/analysis.ipynb', cell_type: 'code', source: 'y = 2', after: 'code-a' })
    await run(tool, { path: 'public/analysis.ipynb', cell_type: 'raw', source: 'end' })

    expect(readDisk().cells.map((cell) => cell.source)).toEqual([
      'Intro',
      '# Title',
      'import math\nprint(math.pi)',
      'y = 2',
      'x = 1',
      'end'
    ])
  })

  it('notebook_delete_cell removes one cell and reports bad cell references', async () => {
    const tools = createNotebookTools(vaultPath, vaultManager)
    await run(getTool(tools, 'notebook_delete_cell'), { path: 'public/analysis.ipynb', cell: 'md-a' })
    expect(readDisk().cells.map((cell) => cell.id)).toEqual(['code-a', 'code-b'])

    await expect(run(getTool(tools, 'notebook_delete_cell'), { path: 'public/analysis.ipynb', cell: '7' })).rejects.toThrow(
      "Cell '7' not found: use a cell id or a number from 1 to 2."
    )
  })

  it('hides private notebooks and rejects files that are not notebooks', async () => {
    const tools = createNotebookTools(vaultPath, vaultManager)
    await expect(run(getTool(tools, 'notebook_read'), { path: 'private/secret.ipynb' })).rejects.toMatchObject({
      code: 'ENOENT'
    })
    await expect(
      run(getTool(tools, 'notebook_edit_cell'), { path: 'private/secret.ipynb', cell: '1', source: 'x' })
    ).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(run(getTool(tools, 'notebook_read'), { path: 'public/notes.md' })).rejects.toThrow(
      "'public/notes.md' is not a Jupyter notebook (.ipynb)."
    )
  })

  it('read shows notebooks as cells with outputs, while edit and write refuse to change existing notebooks as text', async () => {
    const builtins = createIsolatedBuiltinTools(vaultPath, vaultManager, shadow)

    const readView = JSON.parse(textOf(await run(getTool(builtins, 'read'), { path: 'public/analysis.ipynb' })))
    expect(readView.cells[1]).toMatchObject({ id: 'code-a', output: expect.stringContaining('3.14159') })
    expect(readView.cells[2].output).toBeNull()

    await expect(
      run(getTool(builtins, 'edit'), {
        path: 'public/analysis.ipynb',
        edits: [{ oldText: 'x = 1', newText: 'x = 2' }]
      })
    ).rejects.toThrow('Use notebook_read, notebook_edit_cell, notebook_insert_cell, or notebook_delete_cell')
    await expect(
      run(getTool(builtins, 'write'), { path: 'public/analysis.ipynb', content: '{}' })
    ).rejects.toThrow('Cannot edit notebook')
    expect(readDisk().cells).toHaveLength(3)

    // Creating a new notebook with write stays possible.
    await run(getTool(builtins, 'write'), { path: 'public/new.ipynb', content: serializeNotebook(sampleNotebook()) })
    expect(readFileSync(join(vaultPath, 'public/new.ipynb'), 'utf-8')).toContain('"cell_type"')
  })
})
