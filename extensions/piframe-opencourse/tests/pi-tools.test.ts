import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOpenCourseTools, PROPOSE_FLASHCARDS_REQUEST_TYPE } from '../index'
import { activate } from '../src/main/index'
import { opencourseActivityLogger } from '../src/shared/activity-log'

describe('piframe-opencourse Pi extension tools (spoiler-free reading + flashcard proposals)', () => {
  let projectDir: string
  const courseId = '11111111-1111-4111-8111-111111111111'
  const modId = '22222222-2222-4222-8222-222222222222'
  const lessonId = '33333333-3333-4333-8333-333333333333'
  const docId = '44444444-4444-4444-8444-444444444444'

  const getTool = (name: string) => {
    const tool = createOpenCourseTools().find((t) => t.name === name)
    if (!tool) throw new Error(`Tool ${name} not found`)
    return tool
  }

  beforeEach(() => {
    projectDir = mkdtempSync(path.join(tmpdir(), 'piframe-oc-tools-'))
    const coursePath = path.join(projectDir, '.pi/piframe-extension-data/piframe-opencourse/courses', courseId)
    const docPath = path.join(projectDir, '.pi/piframe-extension-data/piframe-opencourse/documents', docId)
    mkdirSync(path.join(coursePath, 'notebook'), { recursive: true })
    mkdirSync(docPath, { recursive: true })

    writeFileSync(
      path.join(coursePath, 'document.json'),
      JSON.stringify({
        version: 1,
        courseId,
        revision: 1,
        manifest: {
          schema_version: '1.9',
          slug: 'algorithms',
          title: 'Algorithms 101',
          subject: 'CS',
          modules: [
            {
              nodeId: modId,
              slug: 'sorting',
              title: 'Sorting',
              lessons: [
                {
                  nodeId: lessonId,
                  slug: 'quicksort',
                  title: 'Quicksort',
                  blocks: [
                    { type: 'markdown', slug: 'm1', content: 'Quicksort partitions around a pivot.' },
                    {
                      type: 'quiz',
                      slug: 'q1',
                      id: 'q-qs',
                      kind: 'single',
                      question: 'Average complexity of quicksort?',
                      options: [
                        { id: 'a', text: 'O(n log n)', correct: true },
                        { id: 'b', text: 'O(n^2)', correct: false }
                      ],
                      explanation: 'SPOILER_EXPLANATION_TEXT'
                    },
                    {
                      type: 'exercise',
                      slug: 'e1',
                      id: 'e-qs',
                      title: 'Implement partition',
                      prompt: 'Write Lomuto partition',
                      starter_code: 'def partition(a): pass',
                      solution: 'SPOILER_SOLUTION_CODE',
                      tests: 'SPOILER_TESTS_CODE',
                      expected_output: 'SPOILER_EXPECTED_OUT',
                      verification_instructions: 'Pass pytest'
                    }
                  ]
                }
              ]
            }
          ]
        }
      })
    )

    writeFileSync(
      path.join(coursePath, 'notebook/notebook.json'),
      JSON.stringify({
        version: 1,
        revision: 2,
        cells: [
          {
            id: 'c1',
            content: 'print("pivot")',
            execution: {
              status: 'complete',
              code: 'print("pivot")',
              outputs: [{ output_type: 'stream', name: 'stdout', text: 'pivot\n' }]
            }
          }
        ]
      })
    )

    writeFileSync(
      path.join(docPath, 'meta.json'),
      JSON.stringify({
        id: docId,
        title: 'Consensus Paper',
        pages: 2,
        indexedPages: 2,
        searchablePages: 2,
        status: 'ready',
        readPage: 1,
        sections: [{ id: 's1', title: 'Abstract', page: 1, depth: 0 }]
      })
    )
    writeFileSync(
      path.join(docPath, 'pages.json'),
      JSON.stringify({
        version: 1,
        pages: { '1': 'Paxos and Raft achieve consensus.', '2': 'Leader election details.' }
      })
    )
  })

  afterEach(() => {
    delete (globalThis as Record<string, unknown>).__PIFRAME_OPENCOURSE__
    rmSync(projectDir, { recursive: true, force: true })
  })

  it('returns activeView null in vanilla pi (no live piframe hook) and never reads .piframe/ state', async () => {
    // Simulate a stale file left behind by an older piframe build: it must be ignored.
    const staleDir = path.join(projectDir, '.piframe/extension-data/piframe-opencourse')
    mkdirSync(staleDir, { recursive: true })
    writeFileSync(
      path.join(staleDir, 'state.json'),
      JSON.stringify({ view: { kind: 'lesson', courseId, moduleId: modId, lessonId } })
    )

    const res = await getTool('opencourse_get_active_context').execute(
      't0',
      {},
      undefined,
      undefined,
      { cwd: projectDir }
    )
    const details = res.details as { activeView: unknown; courses: unknown[] }
    expect(details.activeView).toBeNull()
    expect(details.courses).toHaveLength(1)
    expect(res.content[0]!.text).not.toContain('Quicksort partitions around a pivot')
  })

  it('reads active context, course sections, search, notebook, and PDF pages without ever leaking quiz/exercise spoilers', async () => {
    const ctx = { cwd: projectDir }
    ;(globalThis as Record<string, unknown>).__PIFRAME_OPENCOURSE__ = {
      projectPath: projectDir,
      getActiveView: () => ({ kind: 'lesson', courseId, moduleId: modId, lessonId })
    }

    const activeRes = await getTool('opencourse_get_active_context').execute('t1', {}, undefined, undefined, ctx)
    const activeText = activeRes.content[0]!.text
    expect(activeText).toContain('Quicksort partitions around a pivot')
    expect(activeText).not.toContain('SPOILER_EXPLANATION_TEXT')
    expect(activeText).not.toContain('SPOILER_SOLUTION_CODE')
    expect(activeText).not.toContain('SPOILER_TESTS_CODE')
    expect(activeText).not.toContain('SPOILER_EXPECTED_OUT')

    const sectionsRes = await getTool('opencourse_list_course_sections').execute(
      't2',
      { course_id: courseId },
      undefined,
      undefined,
      ctx
    )
    expect(sectionsRes.content[0]!.text).toContain('Sorting / Quicksort')

    const searchRes = await getTool('opencourse_search_course').execute(
      't3',
      { course_id: courseId, query: 'SPOILER_SOLUTION_CODE' },
      undefined,
      undefined,
      ctx
    )
    expect((searchRes.details as { hits: unknown[] }).hits).toHaveLength(0)

    const readRes = await getTool('opencourse_read_course_section').execute(
      't4',
      { course_id: courseId, module_id: modId, lesson_id: lessonId },
      undefined,
      undefined,
      ctx
    )
    expect(readRes.content[0]!.text).toContain('Lomuto partition')
    expect(readRes.content[0]!.text).not.toContain('SPOILER_SOLUTION_CODE')

    const nbRes = await getTool('opencourse_read_notebook').execute(
      't5',
      { course_id: courseId, cursor: 0 },
      undefined,
      undefined,
      ctx
    )
    expect(nbRes.content[0]!.text).toContain('print(\\"pivot\\")')

    const docSearch = await getTool('opencourse_search_document').execute(
      't6',
      { document_id: docId, query: 'Raft consensus' },
      undefined,
      undefined,
      ctx
    )
    expect((docSearch.details as { hits: Array<{ page: number }> }).hits[0]?.page).toBe(1)

    const docRead = await getTool('opencourse_read_document_pages').execute(
      't7',
      { document_id: docId, start_page: 2, count: 1 },
      undefined,
      undefined,
      ctx
    )
    expect(docRead.content[0]!.text).toContain('Leader election details')
  })

  it('proposes flashcards via piframe requestChatBlock and saves only approved cards to flashcards.json', async () => {
    const requestChatBlock = vi.fn(async (opts: { requestType: string; payload?: unknown }) => {
      expect(opts.requestType).toBe(PROPOSE_FLASHCARDS_REQUEST_TYPE)
      const [first, second] = (opts.payload as { cards: Array<{ id: string }> }).cards
      return {
        value: {
          decisions: {
            [first!.id]: 'save',
            [second!.id]: 'dismiss'
          }
        }
      } as never
    })

    const res = await getTool('propose_flashcards').execute(
      'call-fc',
      {
        target_kind: 'course',
        target_id: courseId,
        cards: [
          { question: 'What is a pivot?', answer: 'The element used to partition the array.' },
          { question: 'Skip me', answer: 'Dismissed' }
        ]
      },
      undefined,
      undefined,
      { cwd: projectDir, ui: { piframe: { requestChatBlock } } }
    )

    expect(requestChatBlock).toHaveBeenCalledTimes(1)
    expect(res.content[0]!.text).toContain('Saved 1 of 2')

    const saved = JSON.parse(
      readFileSync(path.join(projectDir, '.pi/piframe-extension-data/piframe-opencourse/courses', courseId, 'flashcards.json'), 'utf8')
    ) as { personal: Array<{ question: string }> }
    expect(saved.personal).toHaveLength(1)
    expect(saved.personal[0]?.question).toBe('What is a pivot?')

    // Verify agent activity log entries were recorded for the proposal and saved flashcard
    const logEntries = opencourseActivityLogger.read(projectDir)
    expect(logEntries.some((e) => e.actor === 'agent' && e.action === 'flashcards_proposed')).toBe(true)
    expect(logEntries.some((e) => e.actor === 'agent' && e.action === 'flashcard_created')).toBe(true)
  })

  it('records user UI actions without spoilers and exposes opencourse_log_search & opencourse_log_summary', async () => {
    const rpcs = new Map<string, (params: unknown) => Promise<unknown> | unknown>()
    const dispose = activate({
      extensionId: 'piframe-opencourse',
      extensionDir: path.resolve(import.meta.dirname, '..'),
      projectPath: projectDir,
      registerRpc: (method, handler) => rpcs.set(method, handler),
      emit: () => {}
    })

    try {
      await rpcs.get('progress.toggleLesson')!({ courseId, moduleId: modId, lessonId })
      await rpcs.get('quiz.submit')!({ courseId, blockId: 'q-qs', answers: ['a'] })
      await rpcs.get('exercise.setDone')!({ courseId, blockId: 'e-qs', done: true })
      await rpcs.get('personalCards.create')!({
        target: { kind: 'course', id: courseId },
        question: 'Time complexity of partition?',
        answer: 'O(n)'
      })
    } finally {
      await dispose()
    }

    // Also add an agent flashcard proposal so both actors appear in the log
    const requestChatBlock = vi.fn(async (opts: { payload?: unknown }) => {
      const [first] = (opts.payload as { cards: Array<{ id: string }> }).cards
      return { value: { decisions: { [first!.id]: 'save' } } } as never
    })
    await getTool('propose_flashcards').execute(
      'call-fc-2',
      {
        target_kind: 'course',
        target_id: courseId,
        cards: [{ question: 'Best pivot choice?', answer: 'Median-of-three' }]
      },
      undefined,
      undefined,
      { cwd: projectDir, ui: { piframe: { requestChatBlock } } }
    )

    // Ensure no spoiler content leaked into the activity log file
    const rawLog = readFileSync(opencourseActivityLogger.resolvePath(projectDir), 'utf8')
    expect(rawLog).not.toContain('SPOILER_EXPLANATION_TEXT')
    expect(rawLog).not.toContain('SPOILER_SOLUTION_CODE')
    expect(rawLog).not.toContain('SPOILER_TESTS_CODE')

    // Search all entries via Pi tool
    const searchAll = await getTool('opencourse_log_search').execute(
      'log-1',
      { compact: true },
      undefined,
      undefined,
      { cwd: projectDir }
    )
    expect(searchAll.isError).toBeFalsy()
    const allDetails = searchAll.details as {
      totalMatched: number
      entries: Array<{ actor: string; action: string; entityType: string }>
    }
    expect(allDetails.totalMatched).toBe(6)

    // Filter by actor === 'agent'
    const searchAgent = await getTool('opencourse_log_search').execute(
      'log-2',
      { actor: 'agent' },
      undefined,
      undefined,
      { cwd: projectDir }
    )
    const agentDetails = searchAgent.details as {
      totalMatched: number
      entries: Array<{ actor: string; action: string }>
    }
    expect(agentDetails.totalMatched).toBe(2)
    expect(agentDetails.entries.every((e) => e.actor === 'agent')).toBe(true)

    // Summarize activity
    const summaryRes = await getTool('opencourse_log_summary').execute(
      'log-3',
      {},
      undefined,
      undefined,
      { cwd: projectDir }
    )
    expect(summaryRes.isError).toBeFalsy()
    const sum = summaryRes.details as {
      totalEntries: number
      byActor: { user: number; agent: number }
      byAction: Record<string, number>
    }
    expect(sum.totalEntries).toBe(6)
    expect(sum.byActor).toEqual({ user: 4, agent: 2 })
    expect(sum.byAction.lesson_completed).toBe(1)
    expect(sum.byAction.quiz_submitted).toBe(1)
    expect(sum.byAction.exercise_completed).toBe(1)
    expect(sum.byAction.flashcard_created).toBe(2)
    expect(sum.byAction.flashcards_proposed).toBe(1)
  })

  it('pre-bundles dist/piframe/pi-extension.mjs with strictly zero runtime npm dependencies', () => {
    const bundlePath = path.resolve(import.meta.dirname, '..', 'dist/piframe/pi-extension.mjs')
    expect(existsSync(bundlePath)).toBe(true)
    const bundleSrc = readFileSync(bundlePath, 'utf8')
    const bundleImports = [...bundleSrc.matchAll(/^\s*import\s+[^'"]+['"]([^'"]+)['"]/gm)].map(
      (m) => m[1]
    )
    expect(bundleImports.length).toBeGreaterThan(0)
    expect(bundleImports.every((spec) => spec.startsWith('node:'))).toBe(true)
  })
})
