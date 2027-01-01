import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { formatQuotePrefix } from '../../src/main/pi/service'
import { SessionSearchIndex } from '../../src/main/pi/session-search'
import { ensureSessionsDir, getPiDefaultSessionDir } from '../../src/main/pi/session-dir'
import {
  buildMessagesFromBranch,
  convertRawAgentMessage,
  deriveFallbackTitleFromText,
  extractInlineAttachmentsFromPrompt,
  extractInlineQuoteFromPrompt,
  findToolResultOutputInBranch,
  formatAttachmentsPrefix,
  parseSessionJsonl,
  readSessionMessagesFromDisk,
  readToolResultOutputFromDisk,
  scanSessionsDir,
  summarizeSessionFile
} from '../../src/main/pi/session-store'

describe('pi/session-store & SessionSearchIndex (pure JSONL, zero SDK)', () => {
  let tmpDir: string
  let projectDir: string
  let agentDir: string
  let sessionsDir: string

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-sessions-'))
    projectDir = path.join(tmpDir, 'project')
    agentDir = path.join(tmpDir, 'agent')
    mkdirSync(projectDir, { recursive: true })
    sessionsDir = ensureSessionsDir(getPiDefaultSessionDir(projectDir, agentDir))
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('reconstructs active branch, pairs toolResults (preserving details), and keeps customData', () => {
    const lines = [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: 'sess-tree-1',
        timestamp: '2026-10-01T10:00:00.000Z',
        cwd: projectDir
      }),
      JSON.stringify({
        type: 'model_change',
        id: 'e1',
        parentId: null,
        timestamp: '2026-10-01T10:00:01.000Z',
        provider: 'anthropic',
        modelId: 'claude-sonnet-4-5'
      }),
      JSON.stringify({
        type: 'thinking_level_change',
        id: 'e2',
        parentId: 'e1',
        timestamp: '2026-10-01T10:00:02.000Z',
        thinkingLevel: 'high'
      }),
      JSON.stringify({
        type: 'message',
        id: 'e3',
        parentId: 'e2',
        timestamp: '2026-10-01T10:00:03.000Z',
        message: {
          role: 'user',
          content: '[Selected excerpt from file: notes/arch.md, line 12]\n\n> key design\n\nExplain this.',
          timestamp: 1790848803000
        }
      }),
      // Abandoned branch off e2 (must NOT appear on active branch).
      JSON.stringify({
        type: 'message',
        id: 'e-abandoned',
        parentId: 'e2',
        timestamp: '2026-10-01T10:00:04.000Z',
        message: {
          role: 'user',
          content: 'Abandoned question',
          timestamp: 1790848804000
        }
      }),
      JSON.stringify({
        type: 'message',
        id: 'e4',
        parentId: 'e3',
        timestamp: '2026-10-01T10:00:05.000Z',
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'Checking arch.md' },
            { type: 'toolCall', id: 'tc-1', name: 'read', arguments: { path: 'notes/arch.md' } },
            { type: 'text', text: 'Here is the explanation.' }
          ],
          provider: 'anthropic',
          model: 'claude-sonnet-4-5',
          thinkingLevel: 'high',
          stopReason: 'stop',
          timestamp: 1790848805000
        }
      }),
      JSON.stringify({
        type: 'message',
        id: 'e5',
        parentId: 'e4',
        timestamp: '2026-10-01T10:00:06.000Z',
        message: {
          role: 'toolResult',
          toolCallId: 'tc-1',
          toolName: 'read',
          content: [{ type: 'text', text: 'file body' }],
          details: { kind: 'custom_preview', lineCount: 42 },
          isError: false,
          timestamp: 1790848806000
        }
      }),
      JSON.stringify({
        type: 'message',
        id: 'e6',
        parentId: 'e5',
        timestamp: '2026-10-01T10:00:07.000Z',
        message: {
          role: 'custom',
          customType: 'my.widget',
          content: 'Widget summary',
          details: { chartId: 7 },
          timestamp: 1790848807000
        }
      }),
      JSON.stringify({
        type: 'session_info',
        id: 'e7',
        parentId: 'e6',
        timestamp: '2026-10-01T10:00:08.000Z',
        name: 'Architecture Review'
      })
    ]

    const sessionFile = path.join(sessionsDir, '2026-10-01_sess-tree-1.jsonl')
    writeFileSync(sessionFile, lines.join('\n') + '\n', 'utf8')

    const parsed = parseSessionJsonl(lines.join('\n'))
    expect(parsed.header?.id).toBe('sess-tree-1')
    expect(parsed.branch.some((e) => e.id === 'e-abandoned')).toBe(false)

    const messages = buildMessagesFromBranch(parsed.branch)
    expect(messages).toHaveLength(3)
    expect(messages[0]?.role).toBe('user')
    expect(messages[0]?.text).toBe('Explain this.')
    expect(messages[0]?.quote).toMatchObject({
      source: 'editor',
      filePath: 'notes/arch.md',
      lineStart: 12,
      text: 'key design'
    })

    expect(messages[1]?.role).toBe('assistant')
    expect(messages[1]?.thinking).toBe('Checking arch.md')
    expect(messages[1]?.toolCalls?.[0]).toMatchObject({
      toolCallId: 'tc-1',
      toolName: 'read',
      status: 'done',
      outputPreview: 'file body',
      details: { kind: 'custom_preview', lineCount: 42 }
    })

    expect(messages[2]).toMatchObject({
      role: 'custom',
      customType: 'my.widget',
      customData: { chartId: 7 },
      text: 'Widget summary'
    })

    const summary = summarizeSessionFile(sessionFile)!
    expect(summary.id).toBe('sess-tree-1')
    expect(summary.title).toBe('Architecture Review')
    expect(summary.provider).toBe('anthropic')
    expect(summary.modelId).toBe('claude-sonnet-4-5')
    expect(summary.thinkingLevel).toBe('high')
    expect(summary.messageCount).toBe(2)

    const diskMessages = readSessionMessagesFromDisk(sessionFile)
    expect(diskMessages).toHaveLength(3)
  })

  it('scans project sessions and searches both titles and contents with snippets', async () => {
    const f1 = path.join(sessionsDir, 's1.jsonl')
    writeFileSync(
      f1,
      [
        JSON.stringify({ type: 'session', version: 3, id: 's1', timestamp: '2026-10-01T10:00:00.000Z' }),
        JSON.stringify({
          type: 'message',
          id: 'm1',
          parentId: null,
          timestamp: '2026-10-01T10:00:01.000Z',
          message: { role: 'user', content: 'Discuss quantum computing roadmap', timestamp: 2000 }
        })
      ].join('\n') + '\n',
      'utf8'
    )

    const sessions = scanSessionsDir(sessionsDir)
    expect(sessions).toHaveLength(1)
    expect(sessions[0]!.title).toBe('Discuss quantum computing roadmap')

    const index = new SessionSearchIndex()
    const hits = await index.search('quantum roadmap', sessions)
    expect(hits).toHaveLength(1)
    expect(hits[0]!.sessionId).toBe('s1')
    expect(hits[0]!.matchedIn).toBe('both')
    expect(hits[0]!.snippet).toContain('quantum')
  })

  it('formats and parses extension quotes with rich label and context metadata', () => {
    const prompt = `${formatQuotePrefix({
      text: 'Readable syntax\nDynamic typing',
      source: 'extension',
      meta: {
        courseId: 'c1',
        moduleId: 'basics',
        lessonId: 'hello-python',
        label: 'Python 101 — Hello, Python',
        context:
          'OpenCourse lesson in "Python 101" (course_id="c1"), module "Basics" (module_id="basics"), lesson "Hello, Python" (lesson_id="hello-python").'
      }
    })}Can you explain dynamic typing?`

    expect(prompt).toContain('Regarding (Python 101 — Hello, Python):')
    expect(prompt).toContain('[Context: OpenCourse lesson in "Python 101" (course_id="c1")')
    expect(prompt).toContain('> Readable syntax\n> Dynamic typing')

    const parsed = extractInlineQuoteFromPrompt(prompt)
    expect(parsed.text).toBe('Can you explain dynamic typing?')
    expect(parsed.quote).toEqual({
      source: 'extension',
      text: 'Readable syntax\nDynamic typing',
      meta: {
        label: 'Python 101 — Hello, Python',
        context:
          'OpenCourse lesson in "Python 101" (course_id="c1"), module "Basics" (module_id="basics"), lesson "Hello, Python" (lesson_id="hello-python").'
      }
    })
  })

  it('falls back to embedded base64 data: URL when a legacy display record references a missing staged chat-media file (G3)', () => {
    const sampleB64 = Buffer.from('fake-png-bytes').toString('base64')
    const lines = [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: 'sess-legacy-media',
        timestamp: '2026-10-01T10:00:00.000Z',
        cwd: projectDir
      }),
      JSON.stringify({
        type: 'custom',
        id: 'c1',
        parentId: null,
        timestamp: '2026-10-01T10:00:01.000Z',
        customType: 'piframe.message-media',
        data: {
          prompt: 'Describe this screenshot',
          text: 'Describe this screenshot',
          attachments: [
            {
              id: 'att-1',
              kind: 'image',
              name: 'screenshot.png',
              mimeType: 'image/png',
              size: 14,
              storageName: 'missing123456.png'
            }
          ]
        }
      }),
      JSON.stringify({
        type: 'message',
        id: 'm1',
        parentId: 'c1',
        timestamp: '2026-10-01T10:00:02.000Z',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'Describe this screenshot' },
            { type: 'image', data: sampleB64, mimeType: 'image/png' }
          ],
          timestamp: 1000
        }
      })
    ]

    const parsed = parseSessionJsonl(lines.join('\n'))
    const messages = buildMessagesFromBranch(parsed.branch)
    expect(messages).toHaveLength(1)
    expect(messages[0]?.attachments).toHaveLength(1)
    expect(messages[0]?.attachments?.[0]).toMatchObject({
      id: 'att-1',
      name: 'screenshot.png',
      mimeType: 'image/png',
      storageName: '',
      url: `data:image/png;base64,${sampleB64}`
    })
  })

  it('marks long tool results as outputTruncated and loads full untruncated output on demand', () => {
    const longOutput = `START:${'x'.repeat(1200)}:END`
    const lines = [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: 'sess-long-tool',
        timestamp: '2026-10-01T10:00:00.000Z',
        cwd: projectDir
      }),
      JSON.stringify({
        type: 'message',
        id: 'm1',
        parentId: null,
        timestamp: '2026-10-01T10:00:01.000Z',
        message: { role: 'user', content: 'run codemode', timestamp: 1000 }
      }),
      JSON.stringify({
        type: 'message',
        id: 'm2',
        parentId: 'm1',
        timestamp: '2026-10-01T10:00:02.000Z',
        message: {
          role: 'assistant',
          content: [
            { type: 'toolCall', id: 'tc-short', name: 'read', arguments: { path: 'a.md' } },
            { type: 'toolCall', id: 'tc-long', name: 'codemode', arguments: { code: 'x()' } }
          ],
          stopReason: 'toolUse',
          timestamp: 1001
        }
      }),
      JSON.stringify({
        type: 'message',
        id: 'm3',
        parentId: 'm2',
        timestamp: '2026-10-01T10:00:03.000Z',
        message: {
          role: 'toolResult',
          toolCallId: 'tc-short',
          toolName: 'read',
          content: [{ type: 'text', text: 'short text' }],
          isError: false,
          timestamp: 1002
        }
      }),
      JSON.stringify({
        type: 'message',
        id: 'm4',
        parentId: 'm3',
        timestamp: '2026-10-01T10:00:04.000Z',
        message: {
          role: 'toolResult',
          toolCallId: 'tc-long',
          toolName: 'codemode',
          content: [{ type: 'text', text: longOutput }],
          isError: false,
          timestamp: 1003
        }
      })
    ]

    const sessionFile = path.join(sessionsDir, 'sess-long-tool.jsonl')
    writeFileSync(sessionFile, lines.join('\n') + '\n', 'utf8')

    const parsed = parseSessionJsonl(lines.join('\n'))
    const messages = buildMessagesFromBranch(parsed.branch)
    const toolCalls = messages[1]?.toolCalls ?? []
    expect(toolCalls).toHaveLength(2)
    expect(toolCalls[0]).toMatchObject({
      toolCallId: 'tc-short',
      outputPreview: 'short text'
    })
    expect(toolCalls[0]?.outputTruncated).toBeUndefined()
    expect(toolCalls[1]?.toolCallId).toBe('tc-long')
    expect(toolCalls[1]?.outputPreview?.endsWith('…')).toBe(true)
    expect(toolCalls[1]?.outputPreview?.length).toBeLessThan(longOutput.length)
    expect(toolCalls[1]?.outputTruncated).toBe(true)

    expect(findToolResultOutputInBranch(parsed.branch, 'tc-long')).toBe(longOutput)
    expect(findToolResultOutputInBranch(parsed.branch, 'missing')).toBeNull()
    expect(
      readToolResultOutputFromDisk(sessionFile, 'tc-long', { id: 'sess-long-tool', project: projectDir })
    ).toBe(longOutput)
    expect(
      readToolResultOutputFromDisk(sessionFile, 'tc-long', { id: 'wrong-id', project: projectDir })
    ).toBeNull()
  })

  it('formats and round-trips [Attached files] headers with special/Unicode names, quotes, images, and bounded disk existence checks', () => {
    const piframeHome = path.join(tmpDir, 'piframe-home')
    const stagedPath = path.join(
      piframeHome,
      'chat-attachments',
      'sess-att',
      'att1',
      'Q4 Report (final): v2.pdf'
    )
    mkdirSync(path.dirname(stagedPath), { recursive: true })
    writeFileSync(stagedPath, Buffer.from('%PDF-1.4-hello'))

    const projectDoc = path.join(projectDir, 'docs', '日本語 file.csv')
    mkdirSync(path.dirname(projectDoc), { recursive: true })
    writeFileSync(projectDoc, 'a,b\n1,2\n')

    const prefix = formatAttachmentsPrefix([
      { source: 'staged', path: stagedPath },
      { source: 'project', path: 'docs/日本語 file.csv' }
    ])
    expect(prefix).toBe(
      `[Attached files]\n- [attached] ${stagedPath}\n- [project] docs/日本語 file.csv`
    )

    // Compose with quote and user text
    const quotePrefix = formatQuotePrefix({
      source: 'editor',
      filePath: 'docs/日本語 file.csv',
      lineStart: 1,
      lineEnd: 2,
      text: 'a,b'
    })
    const composed = `${prefix}\n\n${quotePrefix}Summarize both.`

    const parsed = extractInlineAttachmentsFromPrompt(composed, 'u1', {
      projectPath: projectDir,
      piframeHomeDir: piframeHome,
      checkDisk: true
    })
    expect(parsed.attachments).toHaveLength(2)
    expect(parsed.attachments[0]).toMatchObject({
      kind: 'file',
      source: 'staged',
      name: 'Q4 Report (final): v2.pdf',
      filePath: stagedPath,
      size: 14,
      missing: false
    })
    expect(parsed.attachments[1]).toMatchObject({
      kind: 'file',
      source: 'project',
      name: '日本語 file.csv',
      filePath: 'docs/日本語 file.csv',
      size: 8,
      missing: false
    })

    // Quotes compose cleanly after stripping [Attached files]
    const quoteParsed = extractInlineQuoteFromPrompt(parsed.text)
    expect(quoteParsed.text).toBe('Summarize both.')
    expect(quoteParsed.quote?.filePath).toBe('docs/日本語 file.csv')

    // Mixed image + file user message via convertRawAgentMessage
    const mixed = convertRawAgentMessage(
      {
        role: 'user',
        content: [
          { type: 'text', text: composed },
          { type: 'image', data: Buffer.from('png').toString('base64'), mimeType: 'image/png' }
        ],
        timestamp: 2000
      },
      'u-mixed',
      2000,
      { projectPath: projectDir, piframeHomeDir: piframeHome, checkDisk: true }
    )
    expect(mixed?.text).toBe('Summarize both.')
    expect(mixed?.quote?.filePath).toBe('docs/日本語 file.csv')
    expect(mixed?.attachments?.map((a) => a.kind)).toEqual(['file', 'file', 'image'])

    // After deleting staged file, checkDisk marks it missing; out-of-root paths are never probed and marked missing
    rmSync(stagedPath)
    const outsideFile = path.join(tmpDir, 'outside.txt')
    writeFileSync(outsideFile, 'secret')
    const afterCleanup = extractInlineAttachmentsFromPrompt(
      `[Attached files]\n- [attached] ${stagedPath}\n- [attached] ${outsideFile}`,
      'u2',
      { projectPath: projectDir, piframeHomeDir: piframeHome, checkDisk: true }
    )
    expect(afterCleanup.text).toBe('')
    expect(afterCleanup.attachments[0]).toMatchObject({ missing: true, size: 0 })
    expect(afterCleanup.attachments[1]).toMatchObject({ missing: true, size: 0 })

    // Fallback titles skip [Attached files] boilerplate
    expect(
      deriveFallbackTitleFromText(`[Attached files]\n- [attached] ${stagedPath}`)
    ).toBe('Q4 Report (final): v2.pdf')
    expect(
      deriveFallbackTitleFromText(
        `[Attached files]\n- [attached] ${stagedPath}\n- [project] docs/日本語 file.csv`
      )
    ).toBe('[Attached 2 files]')
    expect(deriveFallbackTitleFromText(`${prefix}\n\nAnalyze this report`)).toBe(
      'Analyze this report'
    )
  })

  it('strips [Attached files] headers when indexing messages and building search snippets', async () => {
    const stagedPath = '/Users/alice/.piframe/chat-attachments/sess-search/att1/budget.xlsx'
    const sessionFile = path.join(sessionsDir, 'sess-search-att.jsonl')
    const lines = [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: 'sess-search-att',
        timestamp: '2026-10-01T10:00:00.000Z',
        cwd: projectDir
      }),
      JSON.stringify({
        type: 'message',
        id: 'u1',
        parentId: null,
        timestamp: '2026-10-01T10:00:01.000Z',
        message: {
          role: 'user',
          content: `[Attached files]\n- [attached] ${stagedPath}\n\nReconcile quarterly revenue totals.`,
          timestamp: 1001
        }
      })
    ]
    writeFileSync(sessionFile, lines.join('\n') + '\n', 'utf8')

    const summary = summarizeSessionFile(sessionFile)!
    const searchIndex = new SessionSearchIndex()

    // Internal header boilerplate & disk path must NOT match search
    expect(await searchIndex.search('chat-attachments', [summary], projectDir)).toEqual([])
    expect(await searchIndex.search('[attached]', [summary], projectDir)).toEqual([])

    // Real user message matches and snippet excludes [Attached files] boilerplate
    const hits = await searchIndex.search('quarterly revenue', [summary], projectDir)
    expect(hits).toHaveLength(1)
    expect(hits[0]?.snippet).toContain('Reconcile quarterly revenue totals.')
    expect(hits[0]?.snippet).not.toContain('chat-attachments')
    expect(hits[0]?.snippet).not.toContain('[Attached files]')
  })

  it('parses historical [vault] attachment tags as source project while writing [project]', () => {
    const docPath = path.join(projectDir, 'docs', 'spec.md')
    mkdirSync(path.dirname(docPath), { recursive: true })
    writeFileSync(docPath, '# Spec\n')

    const serialized = formatAttachmentsPrefix([
      { source: 'project', path: 'docs/spec.md' }
    ])
    expect(serialized).toBe('[Attached files]\n- [project] docs/spec.md')

    const fromLegacy = extractInlineAttachmentsFromPrompt(
      '[Attached files]\n- [vault] docs/spec.md\n\nSummarize this.',
      'legacy-1',
      { projectPath: projectDir, checkDisk: true }
    )
    expect(fromLegacy.text).toBe('Summarize this.')
    expect(fromLegacy.attachments[0]).toMatchObject({
      kind: 'file',
      source: 'project',
      filePath: 'docs/spec.md',
      missing: false
    })

    const fromCurrent = extractInlineAttachmentsFromPrompt(`${serialized}\n\nCheck it.`, 'curr-1', {
      projectPath: projectDir,
      checkDisk: true
    })
    expect(fromCurrent.attachments[0]).toMatchObject({
      kind: 'file',
      source: 'project',
      filePath: 'docs/spec.md',
      missing: false
    })
  })
})
