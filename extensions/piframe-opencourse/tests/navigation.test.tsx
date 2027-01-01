// @vitest-environment jsdom
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type {
  ExtensionNavigationApi,
  HostNavigationResult,
  WorkspaceNavigationHandler
} from '@piframe/navigation'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const pdfGetDocumentMock = vi.fn()

vi.mock('pdfjs-dist', () => {
  class MockTextLayer {
    async render(): Promise<void> {}
    cancel(): void {}
  }
  return {
    getDocument: (...args: unknown[]) => pdfGetDocumentMock(...args),
    TextLayer: MockTextLayer
  }
})

vi.mock('../src/renderer/pdf/worker', () => ({
  createManagedPdfWorker: vi.fn(async () => null)
}))

import { createOpenCourseTools } from '../index'
import { OpenCourseApp } from '../src/renderer/OpenCourseApp'
import {
  EVENT_COURSES_CHANGED,
  EVENT_NAVIGATE,
  type WorkspaceExtensionContext
} from '../src/shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flush(ticks = 3): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await Promise.resolve()
      await new Promise((r) => setTimeout(r, 0))
    })
  }
}

function makeFakePdfProxy(numPages = 12) {
  return {
    numPages,
    getPage: vi.fn(async () => ({
      getViewport: ({ scale }: { scale: number }) => ({
        width: 612 * scale,
        height: 792 * scale,
        scale
      }),
      render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
      getTextContent: async () => ({ items: [] })
    }))
  }
}

describe('piframe-opencourse Pi tool: opencourse_navigate', () => {
  let projectDir: string
  const courseId = 'course-algo'
  const mod1Id = 'mod-sorting'
  const mod2Id = 'mod-graphs'
  const projectModId = 'mod-capstone'
  const uniqueLessonId = 'lesson-quicksort'
  const sharedLessonId = 'lesson-intro'
  const docId = 'doc-1'

  const getNavigateTool = () => {
    const tool = createOpenCourseTools().find((t) => t.name === 'opencourse_navigate')
    if (!tool) throw new Error('Tool opencourse_navigate not found')
    return tool
  }

  beforeEach(() => {
    projectDir = mkdtempSync(path.join(tmpdir(), 'piframe-oc-nav-tool-'))
    const coursePath = path.join(
      projectDir,
      '.pi/piframe-extension-data/piframe-opencourse/courses',
      courseId
    )
    const docPath = path.join(
      projectDir,
      '.pi/piframe-extension-data/piframe-opencourse/documents',
      docId
    )
    mkdirSync(coursePath, { recursive: true })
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
          modules: [
            {
              nodeId: mod1Id,
              slug: 'sorting',
              title: 'Sorting',
              lessons: [
                { nodeId: sharedLessonId, slug: 'intro', title: 'Sorting Intro', blocks: [] },
                { nodeId: uniqueLessonId, slug: 'quicksort', title: 'Quicksort', blocks: [] }
              ]
            },
            {
              nodeId: mod2Id,
              slug: 'graphs',
              title: 'Graphs',
              lessons: [
                { nodeId: sharedLessonId, slug: 'intro', title: 'Graphs Intro', blocks: [] }
              ]
            },
            {
              type: 'project',
              nodeId: projectModId,
              slug: 'capstone',
              title: 'Capstone Project',
              project: {
                definition: 'Build a graph search engine',
                requirements: [],
                deliverables: []
              }
            }
          ]
        }
      })
    )

    writeFileSync(
      path.join(docPath, 'meta.json'),
      JSON.stringify({
        id: docId,
        title: 'Distributed Systems Paper',
        pages: 12,
        indexedPages: 12,
        searchablePages: 12,
        status: 'ready',
        readPage: 1,
        sections: []
      })
    )
  })

  afterEach(() => {
    delete (globalThis as Record<string, unknown>).__PIFRAME__
    rmSync(projectDir, { recursive: true, force: true })
  })

  function installHostBridge(
    impl?: (request: unknown, options?: unknown) => Promise<HostNavigationResult>
  ) {
    const navigateWorkspace = vi.fn(
      impl ?? (async () => ({ ok: true, state: { ok: true } }))
    )
    ;(globalThis as Record<string, unknown>).__PIFRAME__ = {
      apiVersion: 2,
      getProjectPath: () => projectDir,
      navigation: {
        listWorkspaces: () => [],
        getActiveWorkspace: () => null,
        openFile: async () => ({ ok: true }),
        openWorkspace: async () => ({ ok: true }),
        navigateWorkspace
      }
    }
    return { navigateWorkspace }
  }

  it('returns host_unavailable error outside piframe desktop', async () => {
    const tool = getNavigateTool()
    const res = await tool.execute('tc-1', { view: 'library' }, undefined, undefined, {
      cwd: projectDir
    })
    expect(res.isError).toBe(true)
    expect((res.details as { reason?: string }).reason).toBe('host_unavailable')
    expect(res.content[0]!.text).toContain('piframe desktop')
  })

  it('validates required IDs and parameters for every view', async () => {
    const { navigateWorkspace } = installHostBridge()
    const tool = getNavigateTool()
    const ctx = { cwd: projectDir, ui: { piframe: { sessionId: 'sess-1' } } }

    const invalidCases: Array<Record<string, unknown>> = [
      { view: 'nonexistent' },
      { view: 'course' },
      { view: 'lesson', course_id: courseId },
      { view: 'lesson', lesson_id: uniqueLessonId },
      { view: 'notebook' },
      { view: 'project', course_id: courseId },
      { view: 'project', module_id: projectModId },
      { view: 'document_overview' },
      { view: 'document' },
      { view: 'document', document_id: docId, page: 0 },
      { view: 'document', document_id: docId, page: -2 },
      { view: 'document', document_id: docId, page: 2.5 },
      { view: 'review' },
      { view: 'review', target_kind: 'course' },
      { view: 'review', target_kind: 'document' },
      { view: 'review', target_kind: 'course', course_id: courseId, review_count: 12 }
    ]

    for (const params of invalidCases) {
      const res = await tool.execute('tc-invalid', params, undefined, undefined, ctx)
      expect(res.isError, `Expected error for ${JSON.stringify(params)}`).toBe(true)
    }
    expect(navigateWorkspace).not.toHaveBeenCalled()
  })

  it('validates entities on disk and auto-resolves unique module_id from lesson_id', async () => {
    const { navigateWorkspace } = installHostBridge()
    const tool = getNavigateTool()
    const ctx = { cwd: projectDir, ui: { piframe: { sessionId: 'sess-2' } } }

    // Non-existent entities on disk must fail before dispatch
    const missingCourse = await tool.execute(
      'tc-m1',
      { view: 'course', course_id: 'no-such-course' },
      undefined,
      undefined,
      ctx
    )
    expect(missingCourse.isError).toBe(true)

    const missingDoc = await tool.execute(
      'tc-m2',
      { view: 'document', document_id: 'no-such-doc' },
      undefined,
      undefined,
      ctx
    )
    expect(missingDoc.isError).toBe(true)

    const missingLesson = await tool.execute(
      'tc-m3',
      { view: 'lesson', course_id: courseId, lesson_id: 'no-such-lesson' },
      undefined,
      undefined,
      ctx
    )
    expect(missingLesson.isError).toBe(true)

    const wrongProjectMod = await tool.execute(
      'tc-m4',
      { view: 'project', course_id: courseId, module_id: mod1Id },
      undefined,
      undefined,
      ctx
    )
    expect(wrongProjectMod.isError).toBe(true)

    // Ambiguous lesson_id across multiple modules errors without module_id
    const ambiguous = await tool.execute(
      'tc-amb',
      { view: 'lesson', course_id: courseId, lesson_id: sharedLessonId },
      undefined,
      undefined,
      ctx
    )
    expect(ambiguous.isError).toBe(true)
    expect(navigateWorkspace).not.toHaveBeenCalled()

    // Unique lesson_id auto-resolves module_id!
    const autoResolved = await tool.execute(
      'tc-ok-auto',
      { view: 'lesson', course_id: courseId, lesson_id: uniqueLessonId },
      undefined,
      undefined,
      ctx
    )
    expect(autoResolved.isError).toBeFalsy()
    expect(navigateWorkspace).toHaveBeenCalledWith(
      {
        extensionId: 'piframe-opencourse',
        workspaceId: 'opencourse',
        action: 'navigate',
        payload: {
          view: 'lesson',
          course_id: courseId,
          module_id: mod1Id,
          lesson_id: uniqueLessonId
        }
      },
      { sessionId: 'sess-2' }
    )

    // Ambiguous lesson_id succeeds when module_id is explicitly provided
    const disambiguated = await tool.execute(
      'tc-ok-explicit',
      { view: 'lesson', course_id: courseId, module_id: mod2Id, lesson_id: sharedLessonId },
      undefined,
      undefined,
      ctx
    )
    expect(disambiguated.isError).toBeFalsy()
    expect(navigateWorkspace).toHaveBeenLastCalledWith(
      {
        extensionId: 'piframe-opencourse',
        workspaceId: 'opencourse',
        action: 'navigate',
        payload: {
          view: 'lesson',
          course_id: courseId,
          module_id: mod2Id,
          lesson_id: sharedLessonId
        }
      },
      { sessionId: 'sess-2' }
    )
  })

  it('dispatches validated payloads with sessionId across views and propagates renderer errors', async () => {
    const { navigateWorkspace } = installHostBridge(async (req) => {
      const r = req as { payload?: { view?: string; target_kind?: string } }
      if (r.payload?.view === 'review' && r.payload.target_kind === 'document') {
        return { ok: false, error: 'No flashcards due' }
      }
      if (r.payload?.view === 'review') {
        return { ok: true, state: { sessionId: 'rev-42', cardCount: 5 } }
      }
      return { ok: true, state: r.payload }
    })

    const tool = getNavigateTool()
    const ctx = { cwd: projectDir, ui: { piframe: { sessionId: 'sess-99' } } }

    const docRes = await tool.execute(
      'tc-doc',
      { view: 'document', document_id: docId, page: 7 },
      undefined,
      undefined,
      ctx
    )
    expect(docRes.isError).toBeFalsy()
    expect(navigateWorkspace).toHaveBeenLastCalledWith(
      {
        extensionId: 'piframe-opencourse',
        workspaceId: 'opencourse',
        action: 'navigate',
        payload: { view: 'document', document_id: docId, page: 7 }
      },
      { sessionId: 'sess-99' }
    )

    const projRes = await tool.execute(
      'tc-proj',
      { view: 'project', course_id: courseId, module_id: projectModId },
      undefined,
      undefined,
      ctx
    )
    expect(projRes.isError).toBeFalsy()
    expect(navigateWorkspace).toHaveBeenLastCalledWith(
      {
        extensionId: 'piframe-opencourse',
        workspaceId: 'opencourse',
        action: 'navigate',
        payload: { view: 'project', course_id: courseId, module_id: projectModId }
      },
      { sessionId: 'sess-99' }
    )

    const reviewOk = await tool.execute(
      'tc-rev-ok',
      { view: 'review', target_kind: 'course', course_id: courseId, review_count: 15 },
      undefined,
      undefined,
      ctx
    )
    expect(reviewOk.isError).toBeFalsy()
    expect(navigateWorkspace).toHaveBeenLastCalledWith(
      {
        extensionId: 'piframe-opencourse',
        workspaceId: 'opencourse',
        action: 'navigate',
        payload: {
          view: 'review',
          target_kind: 'course',
          course_id: courseId,
          review_count: 15
        }
      },
      { sessionId: 'sess-99' }
    )
    expect(reviewOk.details).toEqual({ sessionId: 'rev-42', cardCount: 5 })

    const reviewErr = await tool.execute(
      'tc-rev-err',
      { view: 'review', target_kind: 'document', document_id: docId },
      undefined,
      undefined,
      ctx
    )
    expect(reviewErr.isError).toBe(true)
    expect(reviewErr.content[0]!.text).toContain('No flashcards due')
  })
})

describe('OpenCourseApp workspace navigation + live PDF page jump + review launch', () => {
  let container: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    window.localStorage.clear()
    pdfGetDocumentMock.mockReset()
    pdfGetDocumentMock.mockImplementation(() => ({
      promise: Promise.resolve(makeFakePdfProxy(12)),
      destroy: vi.fn(async () => {})
    }))
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount()
      })
      root = null
    }
    container.remove()
  })

  function setupApp(options?: {
    startReviewImpl?: (params: unknown) => Promise<unknown> | unknown
    getCourseTitle?: () => string
    getProjectTitle?: () => string
  }) {
    let navHandler: WorkspaceNavigationHandler | null = null
    const eventListeners: Array<(evt: { extensionId: string; event: string; payload?: unknown }) => void> =
      []
    const activeViews: unknown[] = []
    const setPageCalls: Array<{ id: string; page: number }> = []
    const startReviewCalls: unknown[] = []

    const rpcCall = vi.fn(async (method: string, params?: unknown) => {
      switch (method) {
        case 'context.setActiveView':
          activeViews.push(params)
          return { ok: true }
        case 'opencourse.consumePendingNavigation':
          return null
        case 'courses.list':
          return [
            {
              courseId: 'c1',
              slug: 'py-101',
              title: 'Python 101',
              lessonCount: 1,
              projectCount: 1,
              progressPercent: 0,
              progressStatus: 'not-started',
              hasNotebook: true,
              hasPythonContent: true
            }
          ]
        case 'courses.get':
          return {
            courseId: 'c1',
            revision: 1,
            schema_version: '1.9',
            slug: 'py-101',
            title: options?.getCourseTitle ? options.getCourseTitle() : 'Python 101',
            source: 'imported',
            hasNotebook: true,
            hasPythonContent: true,
            flatLessons: [
              { moduleId: 'm1', moduleTitle: 'Basics', lessonId: 'l1', title: 'Intro Lesson', index: 0 }
            ],
            flatItems: [
              {
                kind: 'lesson',
                moduleId: 'm1',
                moduleTitle: 'Basics',
                lessonId: 'l1',
                title: 'Intro Lesson',
                index: 0
              },
              { kind: 'project', moduleId: 'p1', title: 'CLI Project', index: 1 }
            ],
            totalMinutes: 25,
            quizIds: [],
            exerciseIds: [],
            modules: [
              {
                slug: 'm1',
                nodeId: 'm1',
                title: 'Basics',
                lessons: [
                  {
                    slug: 'l1',
                    nodeId: 'l1',
                    title: 'Intro Lesson',
                    blocks: [{ type: 'markdown', slug: 'b1', content: 'Welcome to Python 101.' }]
                  }
                ]
              },
              {
                type: 'project',
                slug: 'p1',
                nodeId: 'p1',
                title: options?.getProjectTitle ? options.getProjectTitle() : 'CLI Project',
                project: {
                  definition: 'Build a CLI tool',
                  requirements: [],
                  deliverables: []
                }
              }
            ]
          }
        case 'progress.get':
        case 'progress.touchCourse':
        case 'progress.touchLesson':
          return {
            courseId: 'c1',
            completedLessons: [],
            quizAttempts: {},
            exercises: {},
            projects: {}
          }
        case 'notebook.get':
          return { version: 1, revision: 1, cells: [{ id: 'cell-1', content: 'print(42)' }] }
        case 'notebook.status':
          return { enabled: true, envReady: false, envPath: null, kernel: 'stopped' }
        case 'project.open':
          return {
            directory: '/tmp/oc-project/subdir',
            relDirectory: 'project',
            missing: false,
            editors: [],
            preferredEditor: null
          }
        case 'env.getSelection':
          return { pythonPath: null, source: 'none', environment: null }
        case 'documents.list':
          return [
            {
              id: 'doc-1',
              title: 'Systems Paper',
              description: 'Overview text',
              tags: [],
              bytes: 1024,
              fingerprint: 'fp-1',
              pages: 12,
              indexedPages: 12,
              searchablePages: 12,
              status: 'ready',
              error: null,
              readPage: 1,
              createdAt: '2026-12-27T00:00:00.000Z'
            }
          ]
        case 'documents.get':
          return {
            id: 'doc-1',
            title: 'Systems Paper',
            description: 'Overview text',
            tags: [],
            bytes: 1024,
            fingerprint: 'fp-1',
            pages: 12,
            indexedPages: 12,
            searchablePages: 12,
            status: 'ready',
            error: null,
            readPage: 1,
            createdAt: '2026-12-27T00:00:00.000Z',
            sections: [],
            lastPage: 1,
            pdfUrl: 'piframe-ext://piframe-opencourse/doc-1.pdf'
          }
        case 'documents.setPage': {
          const p = params as { id: string; page: number }
          setPageCalls.push(p)
          return { ok: true }
        }
        case 'review.getSummary':
          return {
            defaultCount: 2,
            personalCount: 1,
            total: 3,
            eligible: 3,
            due: 3,
            new: 0,
            practiced: 0,
            estimatedRecall: null,
            nextDue: null
          }
        case 'review.start':
          startReviewCalls.push(params)
          if (options?.startReviewImpl) return options.startReviewImpl(params)
          return {
            id: 'rev-session-1',
            target: (params as { target: { kind: 'course' | 'document'; id: string } }).target,
            title: 'Python 101',
            courseId: 'c1',
            courseTitle: 'Python 101',
            total: 3,
            reviewed: 0,
            ratings: { again: 0, hard: 0, good: 0, easy: 0 },
            card: {
              id: 'card-1',
              question: 'What is a closure?',
              source: 'personal',
              early: false
            },
            summary: {
              defaultCount: 2,
              personalCount: 1,
              total: 3,
              eligible: 3,
              due: 3,
              new: 0,
              practiced: 0,
              estimatedRecall: null,
              nextDue: null
            }
          }
        case 'review.end':
          return { ok: true }
        default:
          return null
      }
    })

    const navigation: ExtensionNavigationApi = {
      onNavigate: (handler) => {
        navHandler = handler
        return () => {
          if (navHandler === handler) navHandler = null
        }
      }
    }

    const ctx: WorkspaceExtensionContext = {
      kind: 'workspace',
      extensionId: 'piframe-opencourse',
      workspaceId: 'opencourse',
      projectPath: '/tmp/oc-nav-project',
      theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
      textScale: 1,
      rpc: {
        call: rpcCall as WorkspaceExtensionContext['rpc']['call'],
        onEvent: (fn) => {
          eventListeners.push(fn)
          return () => {
            const idx = eventListeners.indexOf(fn)
            if (idx >= 0) eventListeners.splice(idx, 1)
          }
        }
      },
      settings: {
        getAll: async () => ({}),
        get: async () => undefined,
        set: async () => {},
        delete: async () => {},
        reset: async () => {}
      },
      navigation,
      chat: { askAbout: vi.fn(), openChat: vi.fn() },
      onSelectFile: vi.fn(),
      onOpenSettings: vi.fn()
    }

    root = createRoot(container)
    act(() => {
      root!.render(<OpenCourseApp ctx={ctx} />)
    })

    const dispatchNavigate = async (payload: Record<string, unknown>) => {
      if (!navHandler) throw new Error('Workspace navigation handler was not registered')
      let result!: HostNavigationResult | void
      await act(async () => {
        result = await navHandler!({ action: 'navigate', payload })
      })
      await flush()
      return result as HostNavigationResult
    }

    const emitEvent = (event: string, payload?: unknown) => {
      act(() => {
        for (const fn of eventListeners) {
          fn({ extensionId: 'piframe-opencourse', event, payload })
        }
      })
    }

    return {
      dispatchNavigate,
      emitEvent,
      activeViews,
      setPageCalls,
      startReviewCalls,
      rpcCall
    }
  }

  it('navigates across library, course, lesson, notebook, project, documents, document_overview, and document', async () => {
    const { dispatchNavigate, activeViews } = setupApp()
    await flush()

    expect((await dispatchNavigate({ view: 'course', course_id: 'c1' })).ok).toBe(true)
    expect(container.textContent).toContain('Python 101')
    expect(activeViews.at(-1)).toEqual({ kind: 'course', courseId: 'c1' })

    expect(
      (await dispatchNavigate({ view: 'lesson', course_id: 'c1', module_id: 'm1', lesson_id: 'l1' })).ok
    ).toBe(true)
    expect(container.textContent).toContain('Intro Lesson')
    expect(activeViews.at(-1)).toMatchObject({
      kind: 'lesson',
      courseId: 'c1',
      moduleId: 'm1',
      lessonId: 'l1'
    })

    expect((await dispatchNavigate({ view: 'notebook', course_id: 'c1' })).ok).toBe(true)
    expect(activeViews.at(-1)).toEqual({ kind: 'notebook', courseId: 'c1' })

    expect((await dispatchNavigate({ view: 'project', course_id: 'c1', module_id: 'p1' })).ok).toBe(
      true
    )
    expect(container.textContent).toContain('CLI Project')
    expect(activeViews.at(-1)).toEqual({ kind: 'project', courseId: 'c1', moduleId: 'p1' })

    expect((await dispatchNavigate({ view: 'library' })).ok).toBe(true)
    expect(activeViews.at(-1)).toEqual({ kind: 'library' })

    expect((await dispatchNavigate({ view: 'documents' })).ok).toBe(true)
    expect(activeViews.at(-1)).toEqual({ kind: 'documents' })

    expect((await dispatchNavigate({ view: 'document_overview', document_id: 'doc-1' })).ok).toBe(
      true
    )
    expect(container.textContent).toContain('Systems Paper')
    expect(activeViews.at(-1)).toEqual({ kind: 'documentOverview', documentId: 'doc-1' })

    expect((await dispatchNavigate({ view: 'document', document_id: 'doc-1', page: 3 })).ok).toBe(
      true
    )
    expect(container.querySelector('.document-reader')).not.toBeNull()
    expect(activeViews.at(-1)).toEqual({ kind: 'document', documentId: 'doc-1', page: 3 })
  })

  it('jumps to a new page on an already-open PDF without remounting or reloading (Review Focus #4)', async () => {
    const { dispatchNavigate, activeViews, setPageCalls, rpcCall } = setupApp()
    await flush()

    const countGetDocumentCalls = () =>
      rpcCall.mock.calls.filter(([method]) => method === 'documents.get').length

    // Open doc-1 on page 2
    const firstRes = await dispatchNavigate({ view: 'document', document_id: 'doc-1', page: 2 })
    expect(firstRes.ok).toBe(true)
    await flush()

    const pageInput = container.querySelector<HTMLInputElement>('#document-page')!
    const scrollContainer = container.querySelector<HTMLDivElement>('.pdf-scroll')!
    expect(pageInput).toBeTruthy()
    expect(pageInput.value).toBe('2')
    expect(pdfGetDocumentMock).toHaveBeenCalledTimes(1)
    expect(countGetDocumentCalls()).toBe(1)
    const scrollTopAtPage2 = scrollContainer.scrollTop
    expect(scrollTopAtPage2).toBeGreaterThan(0)

    // Jump to page 7 while doc-1 is ALREADY open
    const secondRes = await dispatchNavigate({ view: 'document', document_id: 'doc-1', page: 7 })
    expect(secondRes.ok).toBe(true)
    expect(secondRes.state).toMatchObject({ view: 'document', document_id: 'doc-1', page: 7 })
    await flush()

    // Still the same PDF instance (no reload) and no redundant client.getDocument RPC
    expect(pdfGetDocumentMock).toHaveBeenCalledTimes(1)
    expect(countGetDocumentCalls()).toBe(1)
    expect(pageInput.value).toBe('7')
    expect(scrollContainer.scrollTop).toBeGreaterThan(scrollTopAtPage2)
    expect(setPageCalls).toContainEqual({ id: 'doc-1', page: 7 })
    expect(activeViews.at(-1)).toEqual({ kind: 'document', documentId: 'doc-1', page: 7 })

    // Navigate to page 6 manually, then jump back to page 7 again (tests seq increment)
    const prevBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Previous page"]')!
    act(() => {
      prevBtn.click()
    })
    await flush()
    expect(pageInput.value).toBe('6')

    const thirdRes = await dispatchNavigate({ view: 'document', document_id: 'doc-1', page: 7 })
    expect(thirdRes.ok).toBe(true)
    await flush()
    expect(pageInput.value).toBe('7')
    expect(countGetDocumentCalls()).toBe(1)
  })

  it('launches ReviewView when cards are due and returns sessionId + cardCount (Review Focus #4)', async () => {
    const { dispatchNavigate, startReviewCalls } = setupApp()
    await flush()

    const res = await dispatchNavigate({
      view: 'review',
      target_kind: 'course',
      course_id: 'c1',
      review_count: 15
    })

    expect(res.ok).toBe(true)
    expect(res.state).toMatchObject({
      sessionId: 'rev-session-1',
      cardCount: 3
    })
    expect(startReviewCalls).toEqual([{ target: { kind: 'course', id: 'c1' }, count: 15 }])
    expect(container.querySelector('.review-screen')).not.toBeNull()
    expect(container.textContent).toContain('What is a closure?')
  })

  it('rejects review launch with 0 cards without entering ReviewView (Review Focus #4)', async () => {
    const { dispatchNavigate, activeViews } = setupApp({
      startReviewImpl: () => ({
        id: 'rev-empty',
        target: { kind: 'course', id: 'c1' },
        title: 'Python 101',
        courseId: 'c1',
        courseTitle: 'Python 101',
        total: 0,
        reviewed: 0,
        ratings: { again: 0, hard: 0, good: 0, easy: 0 },
        card: null,
        summary: {
          defaultCount: 0,
          personalCount: 0,
          total: 0,
          eligible: 0,
          due: 0,
          new: 0,
          practiced: 0,
          estimatedRecall: null,
          nextDue: null
        }
      })
    })
    await flush()

    const res = await dispatchNavigate({
      view: 'review',
      target_kind: 'course',
      course_id: 'c1'
    })

    expect(res.ok).toBe(false)
    expect(res.error).toBeTruthy()
    expect(container.querySelector('.review-screen')).toBeNull()
    expect(activeViews.at(-1)).toEqual({ kind: 'library' })
  })

  it('rejects review launch when startReview throws "No flashcards due" without entering ReviewView (Review Focus #4)', async () => {
    const { dispatchNavigate, activeViews } = setupApp({
      startReviewImpl: () => {
        throw new Error('No flashcards due')
      }
    })
    await flush()

    const res = await dispatchNavigate({
      view: 'review',
      target_kind: 'document',
      document_id: 'doc-1'
    })

    expect(res.ok).toBe(false)
    expect(res.error).toBe('No flashcards due')
    expect(container.querySelector('.review-screen')).toBeNull()
    expect(activeViews.at(-1)).toEqual({ kind: 'library' })
  })

  it('preserves existing Organizer association opener events alongside workspace navigation', async () => {
    const { emitEvent, activeViews } = setupApp()
    await flush()

    emitEvent(EVENT_NAVIGATE, { kind: 'documentOverview', documentId: 'doc-1' })
    await flush()
    expect(activeViews.at(-1)).toEqual({ kind: 'documentOverview', documentId: 'doc-1' })
  })

  it('refreshes NotebookView and ProjectView live when coursesChanged fires', async () => {
    let courseTitle = 'Python 101'
    let projectTitle = 'CLI Project'
    const { dispatchNavigate, emitEvent } = setupApp({
      getCourseTitle: () => courseTitle,
      getProjectTitle: () => projectTitle
    })
    await flush()

    // Open NotebookView and verify live update on coursesChanged
    expect((await dispatchNavigate({ view: 'notebook', course_id: 'c1' })).ok).toBe(true)
    await flush()
    expect(container.textContent).toContain('Python 101')

    courseTitle = 'Python 101 (Revised)'
    act(() => {
      emitEvent(EVENT_COURSES_CHANGED)
    })
    await flush()
    expect(container.textContent).toContain('Python 101 (Revised)')

    // Open ProjectView and verify live update on coursesChanged
    expect(
      (await dispatchNavigate({ view: 'project', course_id: 'c1', module_id: 'p1' })).ok
    ).toBe(true)
    await flush()
    expect(container.textContent).toContain('CLI Project')

    projectTitle = 'CLI Project v2'
    act(() => {
      emitEvent(EVENT_COURSES_CHANGED)
    })
    await flush()
    expect(container.textContent).toContain('CLI Project v2')
  })
})
