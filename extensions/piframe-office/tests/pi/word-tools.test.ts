import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createWordEditTool, createWordReadTool } from '../../src/pi/word-tools'

describe('Word Pi tools (word_read & word_edit)', () => {
  let tempDir: string
  const readTool = createWordReadTool()
  const editTool = createWordEditTool()

  beforeEach(() => {
    tempDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'piframe-word-tools-')))
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('creates a rich .docx from Markdown and supports outline, block-indexed read, search, surgical edits, section insert, and table ops', async () => {
    const ctx = { cwd: tempDir }

    const createRes = await editTool.execute(
      'w-1',
      {
        path: 'docs/plan.docx',
        createIfMissing: true,
        operations: [
          {
            op: 'replaceAll',
            markdown: [
              '# Project Plan',
              '',
              'This is the **initial** draft with a [reference](https://example.com).',
              '',
              '## Budget',
              '',
              '| Item | Cost |',
              '| --- | --- |',
              '| Hosting | $50 |',
              '| Domain | $15 |',
              '',
              '## Next Steps',
              '',
              '- Finalize design',
              '- Ship v1'
            ].join('\n')
          },
          { op: 'setPageMargins', unit: 'inches', top: 0.75, bottom: 0.75, left: 1, right: 1 }
        ]
      },
      undefined,
      undefined,
      ctx
    )

    expect(createRes.isError).toBeUndefined()
    expect(existsSync(path.join(tempDir, 'docs/plan.docx'))).toBe(true)

    // Read outline
    const outlineRes = await readTool.execute(
      'w-2',
      { path: 'docs/plan.docx', format: 'outline' },
      undefined,
      undefined,
      ctx
    )
    expect(outlineRes.content[0]!.text).toContain('H1: Project Plan')
    expect(outlineRes.content[0]!.text).toContain('H2: Budget')
    expect(outlineRes.content[0]!.text).toContain('Table #0 (3 rows x 2 cols)')
    expect(outlineRes.content[0]!.text).toContain('top 0.75"')

    // Read markdown with block indices
    const mdRes = await readTool.execute(
      'w-3',
      { path: 'docs/plan.docx' },
      undefined,
      undefined,
      ctx
    )
    expect(mdRes.content[0]!.text).toContain('[0] # Project Plan')
    expect(mdRes.content[0]!.text).toContain('**initial**')
    expect(mdRes.content[0]!.text).toContain('[reference](https://example.com)')
    const hashV1 = String(mdRes.details.hash)

    // Surgical batch edit: formatting-preserving replaceText, insert under Budget heading, update table cell, append table row
    const editRes = await editTool.execute(
      'w-4',
      {
        path: 'docs/plan.docx',
        expectedHash: hashV1,
        operations: [
          {
            op: 'replaceText',
            find: 'initial',
            replace: 'approved',
            expectedCount: 1
          },
          {
            op: 'updateTableCell',
            tableIndex: 0,
            row: 1,
            col: 1,
            markdown: '**$65**'
          },
          {
            op: 'appendTableRow',
            tableIndex: 0,
            cells: ['Monitoring', '$20']
          },
          {
            op: 'insertBlocks',
            position: 'underHeading',
            heading: 'Budget',
            markdown: 'All costs are billed monthly.'
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(editRes.isError).toBeUndefined()

    // Verify formatting preserved on replaced text, table updated, and section paragraph inserted before "## Next Steps"
    const updatedMd = await readTool.execute('w-5', { path: 'docs/plan.docx' }, undefined, undefined, ctx)
    const text = updatedMd.content[0]!.text
    expect(text).toContain('**approved**')
    expect(text).toContain('**$65**')
    expect(text).toContain('| Monitoring | $20 |')
    expect(text.indexOf('All costs are billed monthly.')).toBeLessThan(text.indexOf('## Next Steps'))

    // Search mode
    const searchRes = await readTool.execute(
      'w-6',
      { path: 'docs/plan.docx', search: 'monitoring' },
      undefined,
      undefined,
      ctx
    )
    expect(searchRes.details.matchCount).toBe(1)
    expect(searchRes.content[0]!.text).toContain('(table)')
  })

  it('enforces transactional rollback, expectedCount guard, dryRun, and expectedHash conflict protection', async () => {
    const ctx = { cwd: tempDir }

    const seed = await editTool.execute(
      'ws-1',
      {
        path: 'memo.docx',
        createIfMissing: true,
        operations: [{ op: 'replaceAll', markdown: '# Memo\n\nAlpha and Alpha.' }]
      },
      undefined,
      undefined,
      ctx
    )
    const hashV1 = String(seed.details.hash)

    // expectedCount mismatch rolls back entire batch
    const badReplace = await editTool.execute(
      'ws-2',
      {
        path: 'memo.docx',
        operations: [
          { op: 'insertBlocks', position: 'end', markdown: 'Should not persist' },
          { op: 'replaceText', find: 'Alpha', replace: 'Beta', replaceAll: true, expectedCount: 1 }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(badReplace.isError).toBe(true)
    expect(badReplace.content[0]!.text).toContain('expected 1')

    // Dry run does not persist
    const dryRes = await editTool.execute(
      'ws-3',
      {
        path: 'memo.docx',
        dryRun: true,
        operations: [{ op: 'deleteBlocks', startBlockIndex: 1 }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(dryRes.isError).toBeUndefined()
    expect(dryRes.content[0]!.text).toContain('Dry run succeeded')

    const verify = await readTool.execute('ws-4', { path: 'memo.docx' }, undefined, undefined, ctx)
    expect(verify.details.hash).toBe(hashV1)
    expect(verify.content[0]!.text).toContain('Alpha and Alpha.')
    expect(verify.content[0]!.text).not.toContain('Should not persist')

    // Conflict check
    const conflict = await editTool.execute(
      'ws-5',
      {
        path: 'memo.docx',
        expectedHash: 'bad-hash',
        operations: [{ op: 'insertBlocks', position: 'end', markdown: 'More' }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(conflict.isError).toBe(true)
    expect(conflict.content[0]!.text).toContain('Conflict')
  })
})
