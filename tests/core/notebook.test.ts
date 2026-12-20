import { describe, expect, it } from 'vitest'
import {
  createCell,
  createEmptyNotebook,
  extractMimeText,
  normalizeMultiline,
  parseNotebook,
  serializeNotebook,
  toMultilineArray
} from '../../src/core/notebook'
import type { NotebookDocument } from '../../src/shared/types'

describe('core/notebook', () => {
  describe('normalizeMultiline & toMultilineArray', () => {
    it('normalizes strings, string arrays, and non-string inputs', () => {
      expect(normalizeMultiline('hello\nworld')).toBe('hello\nworld')
      expect(normalizeMultiline(['hello\n', 'world'])).toBe('hello\nworld')
      expect(normalizeMultiline([])).toBe('')
      expect(normalizeMultiline(null)).toBe('')
      expect(normalizeMultiline(undefined)).toBe('')
      expect(normalizeMultiline(42)).toBe('')
    })

    it('converts strings to nbformat multiline arrays and round-trips losslessly', () => {
      const cases: Array<[string, string[]]> = [
        ['', []],
        ['x = 1', ['x = 1']],
        ['x = 1\n', ['x = 1\n']],
        ['a\nb', ['a\n', 'b']],
        ['a\nb\n', ['a\n', 'b\n']],
        ['\n', ['\n']],
        ['\n\n', ['\n', '\n']],
        ['progress 50%\rprogress 100%\n', ['progress 50%\rprogress 100%\n']]
      ]

      for (const [input, expected] of cases) {
        const lines = toMultilineArray(input)
        expect(lines).toEqual(expected)
        expect(normalizeMultiline(lines)).toBe(input)
      }
    })
  })

  describe('extractMimeText', () => {
    it('extracts string, string[], and object MIME entries', () => {
      const bundle = {
        'text/plain': '42',
        'text/html': ['<div>\n', '  <b>hi</b>\n', '</div>'],
        'application/json': { count: 3, ok: true }
      }
      expect(extractMimeText(bundle, 'text/plain')).toBe('42')
      expect(extractMimeText(bundle, 'text/html')).toBe('<div>\n  <b>hi</b>\n</div>')
      expect(extractMimeText(bundle, 'application/json')).toBe('{\n  "count": 3,\n  "ok": true\n}')
      expect(extractMimeText(bundle, 'image/png')).toBeNull()
    })
  })

  describe('createCell & createEmptyNotebook', () => {
    it('creates normalized cells with unique valid nbformat IDs', () => {
      const a = createCell('code', 'print(1)')
      const b = createCell('markdown', '# Title')
      const c = createCell('raw')

      expect(a.cell_type).toBe('code')
      expect(a.source).toBe('print(1)')
      expect(a.execution_count).toBeNull()
      expect(a.outputs).toEqual([])
      expect(a.id).toMatch(/^[a-zA-Z0-9_-]{1,64}$/)
      expect(b.id).not.toBe(a.id)
      expect(c.cell_type).toBe('raw')
      expect(c.source).toBe('')
    })

    it('creates an empty nbformat 4.5 Python notebook with one code cell', () => {
      const doc = createEmptyNotebook()
      expect(doc.nbformat).toBe(4)
      expect(doc.nbformat_minor).toBe(5)
      expect(doc.metadata.kernelspec).toEqual({
        display_name: 'Python 3',
        language: 'python',
        name: 'python3'
      })
      expect(doc.cells).toHaveLength(1)
      expect(doc.cells[0]!.cell_type).toBe('code')
      expect(doc.cells[0]!.source).toBe('')
    })
  })

  describe('parseNotebook', () => {
    it('handles empty and minimal inputs gracefully with deterministic IDs', () => {
      const emptyA = parseNotebook('')
      const emptyB = parseNotebook('   \n\t  ')
      expect(emptyA).toEqual(emptyB)
      expect(emptyA.nbformat).toBe(4)
      expect(emptyA.nbformat_minor).toBe(5)
      expect(emptyA.cells).toHaveLength(1)
      expect(emptyA.cells[0]!.id).toBe('cell-1')

      const minimal = parseNotebook('{}')
      expect(minimal.nbformat).toBe(4)
      expect(minimal.nbformat_minor).toBe(5)
      expect(minimal.metadata).toEqual({})
      expect(minimal.cells).toEqual([])
    })

    it('throws on malformed JSON or non-object root', () => {
      expect(() => parseNotebook('{not json')).toThrow(/Invalid notebook JSON/)
      expect(() => parseNotebook('[]')).toThrow(/root value must be an object/)
      expect(() => parseNotebook('"hello"')).toThrow(/root value must be an object/)
    })

    it('assigns stable deduplicated cell IDs and normalizes nbformat 4.4 cells & outputs', () => {
      const raw = JSON.stringify({
        nbformat: 4,
        nbformat_minor: 4,
        metadata: { custom_flag: true },
        cells: [
          {
            cell_type: 'markdown',
            metadata: { collapsed: false },
            source: ['# Heading\n', 'Body text'],
            attachments: { 'fig.png': { 'image/png': 'AAAA' } }
          },
          {
            cell_type: 'code',
            id: 'dup-id',
            execution_count: 3,
            metadata: { tags: ['demo'] },
            source: ['x = 1\n', 'x + 2'],
            outputs: [
              { output_type: 'stream', name: 'stdout', text: ['line 1\n', 'line 2\n'] },
              { output_type: 'stream', name: 'stderr', text: 'warn\n' },
              {
                output_type: 'execute_result',
                execution_count: 3,
                data: {
                  'text/plain': ['3'],
                  'text/html': ['<p>\n', '3\n', '</p>'],
                  'application/json': { value: 3 }
                },
                metadata: { isolated: true }
              },
              {
                output_type: 'display_data',
                data: { 'image/png': 'iVBORw0KGgo=' },
                metadata: { 'image/png': { width: 100 } }
              },
              {
                output_type: 'error',
                ename: 'ValueError',
                evalue: 'bad input',
                traceback: ['Traceback...', 'ValueError: bad input']
              },
              { output_type: 'unknown_future_type', foo: 'bar' }
            ]
          },
          {
            cell_type: 'code',
            id: 'dup-id',
            source: 'second with duplicate id'
          }
        ]
      })

      const first = parseNotebook(raw)
      const second = parseNotebook(raw)
      expect(first).toEqual(second)

      expect(first.metadata).toEqual({ custom_flag: true })
      expect(first.cells).toHaveLength(3)

      const mdCell = first.cells[0]!
      expect(mdCell.id).toBe('cell-1')
      expect(mdCell.cell_type).toBe('markdown')
      expect(mdCell.source).toBe('# Heading\nBody text')
      expect(mdCell.attachments).toEqual({ 'fig.png': { 'image/png': 'AAAA' } })
      expect(mdCell.execution_count).toBeNull()
      expect(mdCell.outputs).toEqual([])

      const codeCell = first.cells[1]!
      expect(codeCell.id).toBe('dup-id')
      expect(codeCell.execution_count).toBe(3)
      expect(codeCell.source).toBe('x = 1\nx + 2')
      expect(codeCell.outputs).toHaveLength(5)
      expect(codeCell.outputs[0]).toEqual({
        output_type: 'stream',
        name: 'stdout',
        text: 'line 1\nline 2\n'
      })
      expect(codeCell.outputs[2]).toEqual({
        output_type: 'execute_result',
        execution_count: 3,
        data: {
          'text/plain': '3',
          'text/html': '<p>\n3\n</p>',
          'application/json': { value: 3 }
        },
        metadata: { isolated: true }
      })

      const thirdCell = first.cells[2]!
      expect(thirdCell.id).toBe('cell-3')
    })
  })

  describe('serializeNotebook', () => {
    it('serializes valid nbformat 4.5 JSON with multiline arrays, trailing newline, and lossless round-trip', () => {
      const doc: NotebookDocument = {
        nbformat: 4,
        nbformat_minor: 4,
        metadata: {
          kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' },
          custom: { author: 'piframe' }
        },
        cells: [
          {
            id: 'md-1',
            cell_type: 'markdown',
            source: '# Notes\n\nSome text',
            execution_count: null,
            outputs: [],
            metadata: { pinned: true },
            attachments: { 'note.png': { 'image/png': 'BBBB' } }
          },
          {
            id: 'code-1',
            cell_type: 'code',
            source: 'import math\nmath.pi\n',
            execution_count: 1,
            metadata: { scrolled: false },
            outputs: [
              { output_type: 'stream', name: 'stdout', text: 'hello\nworld\n' },
              {
                output_type: 'execute_result',
                execution_count: 1,
                data: {
                  'text/plain': '3.14159',
                  'text/html': '<table>\n<tr><td>3.14</td></tr>\n</table>',
                  'application/json': { pi: 3.14 }
                },
                metadata: {}
              },
              {
                output_type: 'display_data',
                data: { 'image/png': 'iVBORw0KGgoAAAANSUhEUg==' },
                metadata: {}
              },
              {
                output_type: 'error',
                ename: 'ZeroDivisionError',
                evalue: 'division by zero',
                traceback: ['ZeroDivisionError: division by zero']
              }
            ]
          },
          {
            id: 'raw-1',
            cell_type: 'raw',
            source: 'raw block',
            execution_count: null,
            outputs: [],
            metadata: { format: 'text/latex' }
          }
        ]
      }

      const serialized = serializeNotebook(doc)
      expect(serialized.endsWith('\n')).toBe(true)

      const parsedJson = JSON.parse(serialized) as {
        nbformat: number
        nbformat_minor: number
        cells: Array<Record<string, unknown>>
      }
      expect(parsedJson.nbformat).toBe(4)
      expect(parsedJson.nbformat_minor).toBe(5)

      // Markdown and raw cells must not emit outputs/execution_count keys in nbformat v4.
      expect(parsedJson.cells[0]!.outputs).toBeUndefined()
      expect(parsedJson.cells[0]!.execution_count).toBeUndefined()
      expect(parsedJson.cells[0]!.source).toEqual(['# Notes\n', '\n', 'Some text'])
      expect(parsedJson.cells[2]!.outputs).toBeUndefined()

      // Code cell source and stream text use multiline arrays ending in \n.
      expect(parsedJson.cells[1]!.source).toEqual(['import math\n', 'math.pi\n'])

      const roundTripped = parseNotebook(serialized)
      expect(roundTripped).toEqual({
        ...doc,
        nbformat_minor: 5
      })
    })
  })
})
