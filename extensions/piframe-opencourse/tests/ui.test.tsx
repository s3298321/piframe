// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import mountChatBlock from '../src/chat-block/flashcard-block'
import mountWorkspace from '../src/renderer/workspace'
import type { ChatBlockContext, WorkspaceExtensionContext } from '../src/shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, 0))
  })
}

describe('piframe-opencourse UI & ChatBlock components', () => {
  let container: HTMLDivElement

  beforeEach(() => {
    window.localStorage.clear()
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    container.remove()
  })

  it('mounts OpenCourse workspace, switches between Courses and Documents, and enforces Python env gate on Notebook', async () => {
    const rpcCall = vi.fn(async (method: string) => {
      switch (method) {
        case 'context.setActiveView':
          return { ok: true }
        case 'courses.list':
          return [
            {
              courseId: 'c1',
              slug: 'py-101',
              title: 'Python 101',
              lessonCount: 1,
              projectCount: 0,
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
            title: 'Python 101',
            hasNotebook: true,
            hasPythonContent: true,
            flatLessons: [{ moduleId: 'm1', moduleTitle: 'M1', lessonId: 'l1', title: 'L1', index: 0 }],
            flatItems: [{ kind: 'lesson', moduleId: 'm1', moduleTitle: 'M1', lessonId: 'l1', title: 'L1', index: 0 }],
            totalMinutes: 10,
            quizIds: [],
            exerciseIds: [],
            modules: [
              {
                slug: 'm1',
                title: 'M1',
                lessons: [{ slug: 'l1', title: 'L1', blocks: [] }]
              }
            ]
          }
        case 'progress.get':
        case 'progress.touchCourse':
          return {
            courseId: 'c1',
            completedLessons: [],
            quizAttempts: {},
            exercises: {},
            projects: {}
          }
        case 'review.getSummary':
          return {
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
        case 'env.getSelection':
          return { pythonPath: null, source: 'none', environment: null }
        case 'notebook.get':
          return { version: 1, revision: 1, cells: [{ id: 'cell-1', content: 'print(1)' }] }
        case 'notebook.status':
          return { enabled: true, envReady: false, envPath: null, kernel: 'stopped' }
        case 'documents.list':
          return []
        default:
          return null
      }
    })

    const ctx: WorkspaceExtensionContext = {
      kind: 'workspace',
      extensionId: 'piframe-opencourse',
      workspaceId: 'opencourse',
      projectPath: '/tmp/project',
      theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
      textScale: 1,
      rpc: {
        call: rpcCall as WorkspaceExtensionContext['rpc']['call'],
        onEvent: () => () => {}
      },
      settings: {
        getAll: async () => ({}),
        get: async () => undefined,
        set: async () => {},
        delete: async () => {},
        reset: async () => {}
      },
      chat: { askAbout: vi.fn(), openChat: vi.fn() },
      onSelectFile: vi.fn(),
      onOpenSettings: vi.fn()
    }

    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, ctx)
    })
    await flush()

    expect(container.querySelector('.library-head h1')).toBeNull()
    expect(container.textContent).not.toContain('Your content')
    expect(container.textContent).toContain('Python 101')
    expect(container.querySelector('.oc-topbar [role="radiogroup"]')).toBeNull()

    // Old text import buttons are removed; circular + button floats on the right of the list
    const coursesHost = container.querySelector<HTMLElement>('.oc-space-host[data-section="courses"]')!
    expect(coursesHost.querySelector('.library-head .actions')).toBeNull()
    const courseAddBtn = coursesHost.querySelector<HTMLButtonElement>('.course-library-list .library-add-button')!
    expect(courseAddBtn).toBeTruthy()
    expect(courseAddBtn.getAttribute('aria-label')).toBe('Import course')
    const courseInput = coursesHost.querySelector<HTMLInputElement>('input[type="file"][accept=".zip,application/zip"]')!
    const courseInputClick = vi.spyOn(courseInput, 'click')
    act(() => {
      courseAddBtn.click()
    })
    expect(courseInputClick).toHaveBeenCalledTimes(1)

    // Switch to Documents tab via the Your content tabs
    const docsBtn = Array.from(coursesHost.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (b) => b.textContent?.startsWith('Documents')
    )!
    expect(docsBtn).toBeTruthy()
    expect(docsBtn.textContent).toContain('0')
    act(() => {
      docsBtn.click()
    })
    await flush()
    const docsHost = container.querySelector<HTMLElement>('.oc-space-host[data-section="documents"]')!
    expect(docsHost.querySelector('.library-head h1')).toBeNull()
    expect(docsHost.textContent).toContain('No documents imported yet')
    expect(docsHost.querySelector('.library-head .actions')).toBeNull()
    const docAddBtn = docsHost.querySelector<HTMLButtonElement>('.documents-library-list .library-add-button')!
    expect(docAddBtn).toBeTruthy()
    expect(docAddBtn.getAttribute('aria-label')).toBe('Import document')
    const docInput = docsHost.querySelector<HTMLInputElement>('input[type="file"][accept=".pdf,application/pdf"]')!
    const docInputClick = vi.spyOn(docInput, 'click')
    act(() => {
      docAddBtn.click()
    })
    expect(docInputClick).toHaveBeenCalledTimes(1)

    // Switch back to Courses, open Python 101 -> open Python Notebook -> Run must be disabled without env!
    const coursesBtn = Array.from(docsHost.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (b) => b.textContent?.startsWith('Courses')
    )!
    expect(coursesBtn).toBeTruthy()
    expect(coursesBtn.textContent).toContain('1')
    act(() => {
      coursesBtn.click()
    })
    await flush()

    const courseCard = container.querySelector<HTMLElement>('.course-card')!
    act(() => {
      courseCard.click()
    })
    await flush()
    expect(container.textContent).toContain('Python notebook')

    const nbBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Python notebook'
    )!
    act(() => {
      nbBtn.click()
    })
    await flush()

    const runBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Run cell"]')!
    expect(runBtn).toBeTruthy()
    expect(runBtn.disabled).toBe(true)

    const runAllBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.includes('Run All')
    )!
    expect(runAllBtn.disabled).toBe(true)

    act(() => {
      unmount()
    })
  })

  it('preserves exact Courses and Documents screens across section switches and workspace remounts', async () => {
    const rpcCall = vi.fn(async (method: string) => {
      switch (method) {
        case 'context.setActiveView':
          return { ok: true }
        case 'courses.list':
          return [
            {
              courseId: 'c1',
              slug: 'py-101',
              title: 'Python 101',
              lessonCount: 1,
              projectCount: 0,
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
            title: 'Python 101',
            hasNotebook: true,
            hasPythonContent: true,
            flatLessons: [{ moduleId: 'm1', moduleTitle: 'M1', lessonId: 'l1', title: 'Intro Lesson', index: 0 }],
            flatItems: [{ kind: 'lesson', moduleId: 'm1', moduleTitle: 'M1', lessonId: 'l1', title: 'Intro Lesson', index: 0 }],
            totalMinutes: 10,
            quizIds: [],
            exerciseIds: [],
            modules: [
              {
                slug: 'm1',
                title: 'M1',
                lessons: [{ slug: 'l1', title: 'Intro Lesson', blocks: [{ type: 'markdown', content: 'Lesson body content' }] }]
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
        case 'review.getSummary':
          return {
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
        case 'env.getSelection':
          return { pythonPath: null, source: 'none', environment: null }
        case 'notebook.status':
          return { enabled: true, envReady: false, envPath: null, kernel: 'stopped' }
        case 'documents.list':
          return [
            {
              id: 'd1',
              title: 'Distributed Systems Paper',
              fileName: 'ds.pdf',
              bytes: 1024 * 1024,
              pages: 24,
              readPage: 6,
              lastPage: 6,
              status: 'ready',
              indexedPages: 24,
              searchablePages: 24,
              addedAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z'
            }
          ]
        case 'documents.get':
          return {
            id: 'd1',
            title: 'Distributed Systems Paper',
            fileName: 'ds.pdf',
            bytes: 1024 * 1024,
            pages: 24,
            readPage: 6,
            lastPage: 6,
            status: 'ready',
            indexedPages: 24,
            searchablePages: 24,
            addedAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            sections: [],
            pdfUrl: ''
          }
        default:
          return null
      }
    })

    const makeCtx = (): WorkspaceExtensionContext => ({
      kind: 'workspace',
      extensionId: 'piframe-opencourse',
      workspaceId: 'opencourse',
      projectPath: '/tmp/project-state-persist',
      theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
      textScale: 1,
      rpc: {
        call: rpcCall as WorkspaceExtensionContext['rpc']['call'],
        onEvent: () => () => {}
      },
      settings: {
        getAll: async () => ({}),
        get: async () => undefined,
        set: async () => {},
        delete: async () => {},
        reset: async () => {}
      },
      chat: { askAbout: vi.fn(), openChat: vi.fn() },
      onSelectFile: vi.fn(),
      onOpenSettings: vi.fn()
    })

    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, makeCtx())
    })
    await flush()

    // Navigate deep into a lesson inside Courses
    act(() => {
      container.querySelector<HTMLElement>('.course-card')!.click()
    })
    await flush()

    const lessonLink = container.querySelector<HTMLElement>('.lesson-row[data-lesson-id="l1"]')!
    act(() => {
      lessonLink.click()
    })
    await flush()

    const coursesHost = container.querySelector<HTMLElement>('.oc-space-host[data-section="courses"]')!
    expect(coursesHost.querySelector('.lesson-body')).toBeTruthy()
    expect(coursesHost.textContent).toContain('Lesson body content')
    expect(container.querySelector('.crumbs')?.textContent).toContain('Course overview')

    // Unmount and remount while on lesson — must restore the lesson screen!
    act(() => {
      unmount()
    })
    act(() => {
      unmount = mountWorkspace(container, makeCtx())
    })
    await flush()

    const remountedCoursesHost1 = container.querySelector<HTMLElement>('.oc-space-host[data-section="courses"]')!
    expect(remountedCoursesHost1.getAttribute('data-active')).toBe('true')
    expect(remountedCoursesHost1.querySelector('.lesson-body')).toBeTruthy()

    // Navigate back to Your content (Course overview -> All courses) and switch to Documents tab
    act(() => {
      container.querySelector<HTMLElement>('.crumbs a')!.click()
    })
    await flush()
    expect(container.querySelector('.crumbs')?.textContent).toContain('All courses')

    act(() => {
      container.querySelector<HTMLElement>('.crumbs a')!.click()
    })
    await flush()

    const docsTab = Array.from(
      remountedCoursesHost1.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    ).find((b) => b.textContent?.startsWith('Documents'))!
    act(() => {
      docsTab.click()
    })
    await flush()

    expect(remountedCoursesHost1.getAttribute('data-active')).toBe('false')
    const docsHost = container.querySelector<HTMLElement>('.oc-space-host[data-section="documents"]')!
    expect(docsHost.getAttribute('data-active')).toBe('true')
    expect(docsHost.textContent).toContain('Distributed Systems Paper')

    const docCard = docsHost.querySelector<HTMLElement>('.document-card-open')!
    act(() => {
      docCard.click()
    })
    await flush()
    expect(docsHost.querySelector('.document-detail')).toBeTruthy()
    expect(container.querySelector('.crumbs')?.textContent).toContain('Documents')

    // Unmount and remount (simulating app restart) — must restore Documents active section & overview!
    act(() => {
      unmount()
    })
    act(() => {
      unmount = mountWorkspace(container, makeCtx())
    })
    await flush()

    const remountedDocsHost = container.querySelector<HTMLElement>('.oc-space-host[data-section="documents"]')!
    const remountedCoursesHost = container.querySelector<HTMLElement>('.oc-space-host[data-section="courses"]')!
    expect(remountedDocsHost.getAttribute('data-active')).toBe('true')
    expect(remountedDocsHost.querySelector('.document-detail')).toBeTruthy()
    expect(remountedCoursesHost.getAttribute('data-active')).toBe('false')

    act(() => {
      unmount()
    })
  })

  it('renders pending flashcard proposal chat block and submits per-card Save/Dismiss decisions', async () => {
    const respond = vi.fn(async () => true)
    const ctx: ChatBlockContext = {
      kind: 'chatBlock',
      extensionId: 'piframe-opencourse',
      mode: 'pending',
      sessionId: 's1',
      request: {
        requestId: 'req-1',
        sessionId: 's1',
        requestType: 'opencourse.propose_flashcards',
        payload: {
          target: { kind: 'course', id: 'c1' },
          targetTitle: 'Algorithms 101',
          cards: [
            { id: 'k1', question: 'Q1', answer: 'A1' },
            { id: 'k2', question: 'Q2', answer: 'A2' }
          ]
        }
      },
      rpc: { call: vi.fn(), onEvent: () => () => {} },
      settings: {
        getAll: async () => ({}),
        get: async () => undefined,
        set: async () => {},
        delete: async () => {},
        reset: async () => {}
      },
      respond
    }

    let unmount!: () => void
    act(() => {
      unmount = mountChatBlock(container, ctx)
    })
    await flush()

    expect(container.textContent).toContain('Algorithms 101')

    // Dismiss the second card, then confirm
    const dismissButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).filter(
      (b) => b.textContent?.trim() === 'Dismiss'
    )
    expect(dismissButtons).toHaveLength(2)
    act(() => {
      dismissButtons[1]!.click()
    })
    await flush()

    const confirmBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.includes('Confirm (1 saved)')
    )!
    expect(confirmBtn).toBeDefined()
    act(() => {
      confirmBtn.click()
    })
    await flush()

    expect(respond).toHaveBeenCalledWith({ decisions: { k1: 'save', k2: 'dismiss' } })

    act(() => {
      unmount()
    })
  })

  it('supports Ask about this in OpenCourse Python notebooks, lesson Python code cells, and exercise workbench editors', async () => {
    const rpcCall = vi.fn(async (method: string) => {
      switch (method) {
        case 'context.setActiveView':
          return { ok: true }
        case 'courses.list':
          return [
            {
              courseId: 'c1',
              slug: 'py-101',
              title: 'Python 101',
              lessonCount: 1,
              projectCount: 0,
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
            title: 'Python 101',
            hasNotebook: true,
            hasPythonContent: true,
            flatLessons: [{ moduleId: 'm1', moduleTitle: 'M1', lessonId: 'l1', title: 'Intro Lesson', index: 0 }],
            flatItems: [{ kind: 'lesson', moduleId: 'm1', moduleTitle: 'M1', lessonId: 'l1', title: 'Intro Lesson', index: 0 }],
            totalMinutes: 10,
            quizIds: [],
            exerciseIds: ['ex1'],
            modules: [
              {
                slug: 'm1',
                title: 'M1',
                lessons: [
                  {
                    slug: 'l1',
                    title: 'Intro Lesson',
                    blocks: [
                      {
                        type: 'python-cell',
                        slug: 'py1',
                        nodeId: 'py1',
                        content: 'def greet():\n    return "hello"'
                      },
                      {
                        type: 'exercise',
                        id: 'ex1',
                        title: 'Add Numbers',
                        prompt: 'Return a + b.',
                        starter_code: 'def add(a, b):\n    return a + b\n',
                        verification_instructions: 'Run checks'
                      }
                    ]
                  }
                ]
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
        case 'review.getSummary':
          return {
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
        case 'env.getSelection':
          return { pythonPath: null, source: 'none', environment: null }
        case 'notebook.get':
          return {
            version: 1,
            revision: 1,
            cells: [{ id: 'cell-1', content: 'x = 42\nprint(x)' }]
          }
        case 'notebook.status':
          return { enabled: true, envReady: false, envPath: null, kernel: 'stopped' }
        case 'exercise.open':
          return {
            languageLabel: 'Python',
            learnerFile: 'solution.py',
            content: 'def add(a, b):\n    return a + b\n',
            mtimeMs: 1000,
            canRun: true
          }
        case 'documents.list':
          return []
        default:
          return null
      }
    })

    const askAbout = vi.fn()
    const ctx: WorkspaceExtensionContext = {
      kind: 'workspace',
      extensionId: 'piframe-opencourse',
      workspaceId: 'opencourse',
      projectPath: '/tmp/project-ask-python',
      theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
      textScale: 1,
      rpc: {
        call: rpcCall as WorkspaceExtensionContext['rpc']['call'],
        onEvent: () => () => {}
      },
      settings: {
        getAll: async () => ({}),
        get: async () => undefined,
        set: async () => {},
        delete: async () => {},
        reset: async () => {}
      },
      chat: { askAbout, openChat: vi.fn() },
      onSelectFile: vi.fn(),
      onOpenSettings: vi.fn()
    }

    const selectCodeInEditor = async (
      cmEl: HTMLElement,
      from: number,
      to: number
    ): Promise<EditorView> => {
      const view = EditorView.findFromDOM(cmEl)!
      expect(view).toBeTruthy()
      vi.spyOn(view, 'coordsAtPos').mockImplementation((pos) => ({
        left: 100 + pos * 4,
        right: 108 + pos * 4,
        top: 140,
        bottom: 160
      }))
      await act(async () => {
        view.dispatch({ selection: { anchor: from, head: to } })
        view.contentDOM.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 25))
      })
      return view
    }

    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, ctx)
    })
    await flush()

    // 1. Open course -> Python notebook -> select text in code cell -> click Ask about this
    act(() => {
      container.querySelector<HTMLElement>('.course-card')!.click()
    })
    await flush()

    const nbBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Python notebook'
    )!
    act(() => {
      nbBtn.click()
    })
    await flush()

    const nbCm = container.querySelector<HTMLElement>('[data-cell-id="cell-1"] .cm-editor')!
    expect(nbCm).toBeTruthy()
    const nbView = await selectCodeInEditor(nbCm, 7, 15)

    // Releasing mouse outside the editor while DOM selection stays inside CodeMirror must keep the pill visible
    const domSel = window.getSelection()
    const cmTextNode = nbView.contentDOM.querySelector('.cm-line')?.firstChild ?? nbView.contentDOM
    if (domSel) {
      const r = document.createRange()
      r.selectNodeContents(cmTextNode)
      domSel.removeAllRanges()
      domSel.addRange(r)
    }
    await act(async () => {
      container.querySelector('.nb-canvas')!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    const nbAskBtn = container.querySelector<HTMLButtonElement>('button.ask-about')
    expect(nbAskBtn).toBeTruthy()

    await act(async () => {
      nbAskBtn!.click()
    })
    expect(askAbout).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: 'print(x)',
        source: 'extension',
        lineStart: 2,
        lineEnd: 2,
        meta: expect.objectContaining({
          courseId: 'c1',
          cellNumber: 1,
          part: 'source',
          label: 'Python 101 — Python notebook (cell 1)'
        })
      })
    )
    expect(nbView.state.selection.main.empty).toBe(true)

    // 2. Navigate to lesson -> select text in inline Python code cell -> click Ask about this
    const lessonLink = container.querySelector<HTMLElement>('.sidebar-nav .nav-item, [data-lesson-id="l1"]')
      ?? Array.from(container.querySelectorAll<HTMLElement>('button, a')).find((el) =>
        el.textContent?.includes('Intro Lesson')
      )!
    act(() => {
      lessonLink.click()
    })
    await flush()

    const lessonCm = container.querySelector<HTMLElement>('.python-cell .cm-editor')!
    expect(lessonCm).toBeTruthy()
    const lessonView = await selectCodeInEditor(lessonCm, 17, 31)

    const lessonAskBtn = container.querySelector<HTMLButtonElement>('button.ask-about')
    expect(lessonAskBtn).toBeTruthy()
    await act(async () => {
      lessonAskBtn!.click()
    })
    expect(askAbout).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: 'return "hello"',
        source: 'extension',
        lineStart: 2,
        lineEnd: 2,
        meta: expect.objectContaining({
          courseId: 'c1',
          moduleId: 'm1',
          lessonId: 'l1',
          label: 'Python 101 — Intro Lesson'
        })
      })
    )
    expect(lessonView.state.selection.main.empty).toBe(true)

    // 3. Open exercise workbench -> select text in exercise Python editor -> click Ask about this
    const openEditorBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.includes('Open editor')
    )!
    act(() => {
      openEditorBtn.click()
    })
    await flush()

    const workbenchCm = container.querySelector<HTMLElement>('.workbench-editor .cm-editor')!
    expect(workbenchCm).toBeTruthy()
    const workbenchView = await selectCodeInEditor(workbenchCm, 19, 31)

    const wbAskBtn = container.querySelector<HTMLButtonElement>('button.ask-about')
    expect(wbAskBtn).toBeTruthy()
    await act(async () => {
      wbAskBtn!.click()
    })
    expect(askAbout).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: 'return a + b',
        source: 'extension',
        lineStart: 2,
        lineEnd: 2,
        meta: expect.objectContaining({
          courseId: 'c1',
          exerciseBlockId: 'ex1',
          label: 'Python 101 — Intro Lesson (Add Numbers)'
        })
      })
    )
    expect(workbenchView.state.selection.main.empty).toBe(true)

    act(() => {
      unmount()
    })
  })

  it('displays Created vs Imported badges on library cards and overview with no edit button', async () => {
    const rpcCall = vi.fn(async (method: string) => {
      switch (method) {
        case 'context.setActiveView':
          return { ok: true }
        case 'courses.list':
          return [
            {
              courseId: 'c-created',
              slug: 'authored-course',
              title: 'Authored Course',
              version: '0.1.0',
              source: 'created',
              lessonCount: 1,
              projectCount: 0,
              progressPercent: 0,
              progressStatus: 'not-started',
              hasNotebook: false,
              hasPythonContent: false
            },
            {
              courseId: 'c-imported',
              slug: 'zip-course',
              title: 'ZIP Course',
              version: '1.0.0',
              source: 'imported',
              lessonCount: 1,
              projectCount: 0,
              progressPercent: 0,
              progressStatus: 'not-started',
              hasNotebook: false,
              hasPythonContent: false
            }
          ]
        case 'courses.get':
          return {
            courseId: 'c-created',
            revision: 1,
            source: 'created',
            schema_version: '1.9',
            slug: 'authored-course',
            title: 'Authored Course',
            version: '0.1.0',
            hasNotebook: false,
            hasPythonContent: false,
            flatLessons: [{ moduleId: 'm1', moduleTitle: 'M1', lessonId: 'l1', title: 'L1', index: 0 }],
            flatItems: [{ kind: 'lesson', moduleId: 'm1', moduleTitle: 'M1', lessonId: 'l1', title: 'L1', index: 0 }],
            totalMinutes: 10,
            quizIds: [],
            exerciseIds: [],
            modules: [{ slug: 'm1', title: 'M1', lessons: [{ slug: 'l1', title: 'L1', blocks: [] }] }]
          }
        case 'progress.get':
        case 'progress.touchCourse':
          return {
            courseId: 'c-created',
            completedLessons: [],
            quizAttempts: {},
            exercises: {},
            projects: {}
          }
        case 'review.getSummary':
          return {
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
        case 'env.getSelection':
          return { pythonPath: null, source: 'none', environment: null }
        case 'documents.list':
          return []
        default:
          return null
      }
    })

    const ctx: WorkspaceExtensionContext = {
      kind: 'workspace',
      extensionId: 'piframe-opencourse',
      workspaceId: 'opencourse',
      projectPath: '/tmp/project',
      theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
      textScale: 1,
      rpc: {
        call: rpcCall as WorkspaceExtensionContext['rpc']['call'],
        onEvent: () => () => {}
      },
      settings: {
        getAll: async () => ({}),
        get: async () => undefined,
        set: async () => {},
        delete: async () => {},
        reset: async () => {}
      },
      chat: { askAbout: vi.fn(), openChat: vi.fn() },
      onSelectFile: vi.fn(),
      onOpenSettings: vi.fn()
    }

    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, ctx)
    })
    await flush()

    expect(container.textContent).toContain('Created')
    expect(container.textContent).toContain('Imported')

    const createdCard = Array.from(container.querySelectorAll<HTMLElement>('.course-card')).find(
      (c) => c.textContent?.includes('Authored Course')
    )!
    act(() => {
      createdCard.click()
    })
    await flush()

    expect(container.textContent).toContain('Created')
    expect(container.textContent).not.toContain('Edit course')

    act(() => {
      unmount()
    })
  })
})
