// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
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
      vaultPath: '/tmp/vault',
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

    expect(container.textContent).toContain('Python 101')

    // Switch to Documents tab
    const docsBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Documents'
    )!
    act(() => {
      docsBtn.click()
    })
    await flush()
    expect(container.textContent).toContain('No documents imported yet')

    // Switch back to Courses, open Python 101 -> open Python Notebook -> Run must be disabled without env!
    const coursesBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Courses'
    )!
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
      vaultPath: '/tmp/vault-state-persist',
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
    const lessonBodyBeforeSwitch = coursesHost.querySelector('.lesson-body')
    expect(lessonBodyBeforeSwitch).toBeTruthy()
    expect(coursesHost.textContent).toContain('Lesson body content')

    // Switch to Documents and open a document overview
    const docsBtn = container.querySelector<HTMLButtonElement>('[data-section="documents"][role="radio"]')!
    act(() => {
      docsBtn.click()
    })
    await flush()

    expect(coursesHost.getAttribute('data-active')).toBe('false')
    const docsHost = container.querySelector<HTMLElement>('.oc-space-host[data-section="documents"]')!
    expect(docsHost.getAttribute('data-active')).toBe('true')
    expect(docsHost.textContent).toContain('Distributed Systems Paper')

    const docCard = docsHost.querySelector<HTMLElement>('.document-card-open')!
    act(() => {
      docCard.click()
    })
    await flush()
    expect(docsHost.querySelector('.document-detail')).toBeTruthy()

    // Switch back to Courses — must land on the exact same mounted LessonView node!
    const coursesBtn = container.querySelector<HTMLButtonElement>('[data-section="courses"][role="radio"]')!
    act(() => {
      coursesBtn.click()
    })
    await flush()

    expect(coursesHost.getAttribute('data-active')).toBe('true')
    expect(docsHost.getAttribute('data-active')).toBe('false')
    expect(coursesHost.querySelector('.lesson-body')).toBe(lessonBodyBeforeSwitch)
    expect(container.querySelector('.crumbs')?.textContent).toContain('Course overview')

    // Switch back to Documents — must still be on the exact document overview!
    act(() => {
      docsBtn.click()
    })
    await flush()
    expect(docsHost.getAttribute('data-active')).toBe('true')
    expect(docsHost.querySelector('.document-detail')).toBeTruthy()

    // Unmount and remount (simulating app restart) — must restore both sections & active tab!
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
    expect(remountedCoursesHost.querySelector('.lesson-body')).toBeTruthy()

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
})
