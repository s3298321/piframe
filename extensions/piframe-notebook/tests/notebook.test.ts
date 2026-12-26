import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import piframeNotebookExtension from '../index'
import { parseAnsi, stripAnsi } from '../src/core/ansi'
import {
  createCell,
  createEmptyNotebook,
  extractMimeText,
  normalizeMultiline,
  parseNotebook,
  serializeNotebook,
  toMultilineArray
} from '../src/core/notebook'

describe('nbformat v4 notebook parser & serializer', () => {
  it('normalizes multiline strings and arrays', () => {
    expect(normalizeMultiline('hello\nworld')).toBe('hello\nworld')
    expect(normalizeMultiline(['a\n', 'b\n', 'c'])).toBe('a\nb\nc')
    expect(normalizeMultiline(null)).toBe('')
    expect(toMultilineArray('')).toEqual([])
    expect(toMultilineArray('single')).toEqual(['single'])
    expect(toMultilineArray('a\nb\n')).toEqual(['a\n', 'b\n'])
    expect(toMultilineArray('a\nb')).toEqual(['a\n', 'b'])
  })

  it('creates an empty Python 3 notebook with one code cell', () => {
    const nb = createEmptyNotebook()
    expect(nb.nbformat).toBe(4)
    expect(nb.nbformat_minor).toBe(5)
    expect(nb.cells).toHaveLength(1)
    expect(nb.cells[0]?.cell_type).toBe('code')
    expect(nb.cells[0]?.source).toBe('')
    expect(nb.cells[0]?.outputs).toEqual([])
  })

  it('parses empty input to a minimal notebook and throws on invalid JSON', () => {
    const empty = parseNotebook('   \n')
    expect(empty.cells).toHaveLength(1)
    expect(empty.cells[0]?.id).toBe('cell-1')

    expect(() => parseNotebook('{not valid json')).toThrow(/Invalid notebook JSON/)
    expect(() => parseNotebook('[]')).toThrow(/root value must be an object/)
  })

  it('round-trips cells, rich outputs, attachments, and unknown metadata', () => {
    const raw = JSON.stringify({
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {
        kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' },
        custom_meta: { owner: 'research' }
      },
      cells: [
        {
          id: 'md-1',
          cell_type: 'markdown',
          metadata: { collapsed: false },
          source: ['# Title\n', 'Some $x^2$ text'],
          attachments: { 'img.png': { 'image/png': 'AAAA' } }
        },
        {
          id: 'code-1',
          cell_type: 'code',
          execution_count: 3,
          metadata: { tags: ['demo'] },
          source: ['print("hi")\n', '42'],
          outputs: [
            { output_type: 'stream', name: 'stdout', text: ['hi\n'] },
            {
              output_type: 'execute_result',
              execution_count: 3,
              data: { 'text/plain': '42', 'text/html': ['<b>42</b>\n', '<i>ok</i>'] },
              metadata: { isolated: true }
            },
            {
              output_type: 'display_data',
              data: { 'image/png': 'iVBORw0KGgo=' },
              metadata: {}
            },
            {
              output_type: 'error',
              ename: 'ValueError',
              evalue: 'bad input',
              traceback: ['ValueError: bad input']
            }
          ]
        },
        {
          cell_type: 'raw',
          metadata: {},
          source: 'raw text'
        }
      ]
    })

    const doc = parseNotebook(raw)
    expect(doc.cells).toHaveLength(3)
    expect(doc.cells[0]?.attachments).toEqual({ 'img.png': { 'image/png': 'AAAA' } })
    expect(doc.cells[1]?.outputs).toHaveLength(4)
    expect(doc.cells[2]?.id).toBe('cell-3')

    const serialized = serializeNotebook(doc)
    expect(serialized.endsWith('\n')).toBe(true)

    const reparsed = parseNotebook(serialized)
    expect(reparsed).toEqual(doc)
  })

  it('deduplicates duplicate cell IDs and extracts MIME text', () => {
    const doc = parseNotebook(
      JSON.stringify({
        nbformat: 4,
        nbformat_minor: 5,
        metadata: {},
        cells: [
          { id: 'dup', cell_type: 'code', source: '1' },
          { id: 'dup', cell_type: 'code', source: '2' }
        ]
      })
    )
    expect(doc.cells[0]?.id).toBe('dup')
    expect(doc.cells[1]?.id).toBe('cell-2')

    expect(extractMimeText({ 'text/plain': ['a\n', 'b'] }, 'text/plain')).toBe('a\nb')
    expect(extractMimeText({ 'application/json': { a: 1 } }, 'application/json')).toContain('"a": 1')
    expect(extractMimeText({}, 'text/plain')).toBeNull()
    expect(createCell('markdown', '# Hi', 'custom-id').id).toBe('custom-id')
  })
})

describe('ANSI parser', () => {
  it('parses SGR colors and styles and strips escape codes', () => {
    const text = '\u001b[1;31mError:\u001b[0m plain \u001b[38;2;10;20;30mrgb\u001b[0m'
    const segments = parseAnsi(text)
    expect(segments[0]).toEqual({ text: 'Error:', className: 'ansi-bold ansi-fg-red' })
    expect(segments[1]).toEqual({ text: ' plain ' })
    expect(segments[2]).toEqual({ text: 'rgb', style: { color: 'rgb(10, 20, 30)' } })
    expect(stripAnsi(text)).toBe('Error: plain rgb')
  })
})

describe('vanilla pi extension entry (index.ts)', () => {
  it('registers /notebook command without runtime dependencies', () => {
    const registerCommand = vi.fn()
    piframeNotebookExtension({ registerCommand })
    expect(registerCommand).toHaveBeenCalledTimes(1)
    expect(registerCommand.mock.calls[0]?.[0]).toBe('notebook')

    const notify = vi.fn()
    const handler = registerCommand.mock.calls[0]?.[1]?.handler
    handler?.('', { ui: { notify } })
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('piframe-notebook'), 'info')
  })

  it('declares valid Pi + piframe manifest with zero runtime npm dependencies', () => {
    const pkg = JSON.parse(
      readFileSync(path.resolve(__dirname, '../package.json'), 'utf-8')
    ) as Record<string, unknown>
    expect(pkg.name).toBe('piframe-notebook')
    expect(pkg.type).toBe('module')
    expect(pkg.dependencies).toBeUndefined()
    expect(pkg.pi).toEqual({ extensions: ['./index.ts'] })
    expect(pkg.piframe).toEqual({
      apiVersion: 1,
      topics: ['Science', 'Analysis', 'Research', 'Coding', 'Study'],
      main: './dist/piframe/main.mjs',
      fileHandlers: [
        {
          id: 'python-notebook',
          label: 'Python Notebook',
          extensions: ['.ipynb'],
          entry: './dist/piframe/notebook.mjs'
        }
      ]
    })
    expect(pkg.files).toEqual(
      expect.arrayContaining(['index.ts', 'dist/piframe/', 'resources/worker.py', 'README.md'])
    )
    expect((pkg.scripts as Record<string, string>)?.prepack).toBe('npm run build')
  })
})
