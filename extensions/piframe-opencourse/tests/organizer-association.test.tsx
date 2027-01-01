// @vitest-environment jsdom
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import activate from '../src/main/index'
import { AssociateTacticalMenu } from '../src/renderer/components/AssociateTacticalMenu'
import { OpenCourseApp } from '../src/renderer/OpenCourseApp'
import { createOpenCourseClient } from '../src/renderer/rpc-client'
import { CourseDetailView } from '../src/renderer/views/CourseDetailView'
import { DocumentOverviewView } from '../src/renderer/views/DocumentOverviewView'
import { DocumentsView } from '../src/renderer/views/DocumentsView'
import { LibraryView } from '../src/renderer/views/LibraryView'
import type {
  ExtensionServicesApi,
  PiframeMainContext,
  WorkspaceExtensionContext
} from '../src/shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, 0))
  })
}

function createFakeMainHost(projectPath: string) {
  const rpcHandlers = new Map<string, (params: unknown) => Promise<unknown> | unknown>()
  const services = new Map<string, Record<string, (params: unknown) => Promise<unknown> | unknown>>()
  const emitted: Array<{ event: string; payload?: unknown }> = []

  const servicesApi = {
    register: (name: string, handlers: Record<string, (params: unknown) => Promise<unknown> | unknown>) => {
      services.set(name, handlers)
      return () => {
        if (services.get(name) === handlers) services.delete(name)
      }
    },
    has: (name: string) => services.has(name),
    list: () => [...services.keys()].sort(),
    call: async <T = unknown>(name: string, method: string, params?: unknown) => {
      const svc = services.get(name)
      if (!svc || typeof svc[method] !== 'function') {
        throw new Error(`Missing service handler ${name}.${method}`)
      }
      return (await svc[method](params)) as T
    },
    onChanged: () => () => {}
  }

  const ctx: PiframeMainContext = {
    extensionId: 'piframe-opencourse',
    extensionDir: path.resolve(import.meta.dirname, '..'),
    projectPath,
    registerRpc: (method, handler) => {
      rpcHandlers.set(method, handler)
    },
    emit: (event, payload) => {
      emitted.push({ event, payload })
    },
    services: servicesApi
  }

  return { ctx, rpcHandlers, services, servicesApi, emitted }
}

interface FakeTactical {
  id: string
  title: string
  state: string
  strategicGoalId: string | null
  strategicGoalTitle: string | null
  private: boolean
  associations: Array<{
    id: string
    source: string
    kind: string
    name: string
    reference: string
    addedAt: string
  }>
}

function createFakeRendererServices(options: {
  available: boolean
  tacticals?: FakeTactical[]
}) {
  let available = options.available
  const tacticals: FakeTactical[] = structuredClone(options.tacticals ?? [])
  const listeners = new Set<(names: string[]) => void>()
  const call = vi.fn(async (name: string, method: string, params?: unknown) => {
    if (name !== 'organizer.associations') throw new Error(`Unexpected service ${name}`)
    if (method === 'listTargets') {
      return { tacticals: structuredClone(tacticals) }
    }
    if (method === 'addAssociation') {
      const p = params as {
        tacticalId: string
        source: string
        kind: string
        name: string
        reference: string
      }
      const target = tacticals.find((t) => t.id === p.tacticalId)
      if (!target) throw new Error('Tactical not found')
      const created = {
        id: `assoc-${target.associations.length + 1}`,
        source: p.source,
        kind: p.kind,
        name: p.name,
        reference: p.reference,
        addedAt: '2026-12-25T00:00:00.000Z'
      }
      target.associations.push(created)
      return created
    }
    if (method === 'removeAssociation') {
      const p = params as {
        tacticalId: string
        associationId?: string
        source?: string
        kind?: string
        reference?: string
      }
      const target = tacticals.find((t) => t.id === p.tacticalId)
      if (!target) return { removed: false }
      const before = target.associations.length
      target.associations = target.associations.filter((a) => {
        if (p.associationId && a.id === p.associationId) return false
        if (
          !p.associationId &&
          p.source === a.source &&
          p.kind === a.kind &&
          p.reference === a.reference
        ) {
          return false
        }
        return true
      })
      return { removed: target.associations.length < before }
    }
    throw new Error(`Unexpected method ${method}`)
  })

  const api: ExtensionServicesApi = {
    has: vi.fn(async (name: string) => available && name === 'organizer.associations'),
    list: vi.fn(async () => (available ? ['organizer.associations'] : [])),
    call: call as ExtensionServicesApi['call'],
    onChanged: (cb) => {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    }
  }

  const setAvailable = (next: boolean) => {
    available = next
    const snapshot = available ? ['organizer.associations'] : []
    for (const cb of listeners) cb(snapshot)
  }

  return { api, call, setAvailable, tacticals }
}

function makeCourseList() {
  return [
    {
      courseId: 'course-123',
      slug: 'py-101',
      title: 'Python 101',
      lessonCount: 1,
      projectCount: 0,
      progressPercent: 0,
      progressStatus: 'not-started' as const,
      hasNotebook: false,
      hasPythonContent: false
    }
  ]
}

function makeCourseView(courseId = 'course-123') {
  return {
    courseId,
    revision: 1,
    schema_version: '1.9',
    slug: 'py-101',
    title: 'Python 101',
    source: 'imported' as const,
    hasNotebook: false,
    hasPythonContent: false,
    flatLessons: [{ moduleId: 'm1', moduleTitle: 'M1', lessonId: 'l1', title: 'L1', index: 0 }],
    flatItems: [
      { kind: 'lesson' as const, moduleId: 'm1', moduleTitle: 'M1', lessonId: 'l1', title: 'L1', index: 0 }
    ],
    totalMinutes: 10,
    quizIds: [],
    exerciseIds: [],
    modules: [{ slug: 'm1', title: 'M1', lessons: [{ slug: 'l1', title: 'L1', blocks: [] }] }]
  }
}

function makeDocumentList() {
  return [
    {
      id: 'doc-456',
      title: 'Systems Paper',
      description: '',
      tags: [],
      bytes: 1024 * 1024,
      fingerprint: 'fp',
      pages: 10,
      indexedPages: 10,
      searchablePages: 10,
      status: 'ready' as const,
      error: null,
      readPage: 0,
      createdAt: '2026-12-25T00:00:00.000Z'
    }
  ]
}

function makeDocumentView(id = 'doc-456') {
  return {
    ...makeDocumentList()[0]!,
    id,
    sections: [],
    lastPage: 1,
    pdfUrl: ''
  }
}

describe('piframe-opencourse optional Organizer integration', () => {
  let container: HTMLDivElement
  let projectDir: string

  beforeEach(() => {
    window.localStorage.clear()
    container = document.createElement('div')
    document.body.appendChild(container)
    projectDir = mkdtempSync(path.join(tmpdir(), 'piframe-oc-org-'))
  })

  afterEach(() => {
    container.remove()
    document.body.innerHTML = ''
    rmSync(projectDir, { recursive: true, force: true })
  })

  it('renders zero association UI when organizer.associations service is not available', async () => {
    const fakeSvc = createFakeRendererServices({ available: false })
    const rpcCall = vi.fn(async (method: string) => {
      switch (method) {
        case 'courses.list':
          return makeCourseList()
        case 'documents.list':
          return makeDocumentList()
        default:
          return null
      }
    })
    const client = createOpenCourseClient({ call: rpcCall as WorkspaceExtensionContext['rpc']['call'], onEvent: () => () => {} })
    const root = createRoot(container)

    act(() => {
      root.render(
        <div>
          <AssociateTacticalMenu
            services={undefined}
            kind="course"
            reference="course-123"
            name="Python 101"
          />
          <LibraryView
            client={client}
            navigate={vi.fn()}
            onSelectTab={vi.fn()}
            services={fakeSvc.api}
          />
          <DocumentsView
            client={client}
            navigate={vi.fn()}
            onSelectTab={vi.fn()}
            services={fakeSvc.api}
          />
        </div>
      )
    })
    await flush()

    expect(container.querySelector('[data-associate-menu]')).toBeNull()
    expect(container.textContent).not.toContain('Associate to tactical goal')
    expect(container.textContent).not.toContain('Associate')
    expect(fakeSvc.call).not.toHaveBeenCalled()

    act(() => {
      root.unmount()
    })
  })

  it('updates visibility dynamically when organizer.associations appears or disappears via onChanged', async () => {
    const fakeSvc = createFakeRendererServices({
      available: false,
      tacticals: [
        {
          id: 'tac-1',
          title: 'Finish course',
          state: 'requires_action',
          strategicGoalId: null,
          strategicGoalTitle: null,
          private: false,
          associations: []
        }
      ]
    })
    const root = createRoot(container)

    act(() => {
      root.render(
        <AssociateTacticalMenu
          services={fakeSvc.api}
          kind="course"
          reference="course-123"
          name="Python 101"
          variant="button"
        />
      )
    })
    await flush()
    expect(container.querySelector('[data-associate-menu]')).toBeNull()

    act(() => {
      fakeSvc.setAvailable(true)
    })
    await flush()
    expect(container.querySelector('[data-associate-menu]')).not.toBeNull()

    act(() => {
      fakeSvc.setAvailable(false)
    })
    await flush()
    expect(container.querySelector('[data-associate-menu]')).toBeNull()

    act(() => {
      root.unmount()
    })
  })

  it('defers listTargets() until the menu is opened and ignores a stale initial has() after onChanged()', async () => {
    const courses = [
      ...makeCourseList(),
      {
        courseId: 'course-456',
        slug: 'rust-101',
        title: 'Rust 101',
        lessonCount: 1,
        projectCount: 0,
        progressPercent: 0,
        progressStatus: 'not-started' as const,
        hasNotebook: false,
        hasPythonContent: false
      }
    ]
    const fakeSvc = createFakeRendererServices({
      available: true,
      tacticals: [
        {
          id: 'tac-1',
          title: 'Finish courses',
          state: 'requires_action',
          strategicGoalId: null,
          strategicGoalTitle: null,
          private: false,
          associations: []
        }
      ]
    })
    const rpcCall = vi.fn(async (method: string) => {
      if (method === 'courses.list') return courses
      return null
    })
    const client = createOpenCourseClient({
      call: rpcCall as WorkspaceExtensionContext['rpc']['call'],
      onEvent: () => () => {}
    })
    const root = createRoot(container)

    // Mounting LibraryView with multiple courses must make ZERO listTargets calls
    act(() => {
      root.render(
        <LibraryView
          client={client}
          navigate={vi.fn()}
          onSelectTab={vi.fn()}
          services={fakeSvc.api}
        />
      )
    })
    await flush()

    const triggers = container.querySelectorAll<HTMLButtonElement>('.course-card .pf-menu-trigger')
    expect(triggers).toHaveLength(2)
    expect(fakeSvc.call).not.toHaveBeenCalled()

    // Opening one menu triggers listTargets once
    act(() => {
      triggers[0]!.click()
    })
    await flush()
    expect(fakeSvc.call).toHaveBeenCalledTimes(1)
    expect(fakeSvc.call).toHaveBeenCalledWith('organizer.associations', 'listTargets')

    // Closing an open menu by clicking the trigger again must not trigger an extra listTargets call
    act(() => {
      triggers[0]!.click()
    })
    await flush()
    expect(
      fakeSvc.call.mock.calls.filter(
        (c) => c[0] === 'organizer.associations' && c[1] === 'listTargets'
      )
    ).toHaveLength(1)

    // Re-opening fetches fresh targets and supports toggling
    act(() => {
      triggers[0]!.click()
    })
    await flush()
    expect(
      fakeSvc.call.mock.calls.filter(
        (c) => c[0] === 'organizer.associations' && c[1] === 'listTargets'
      )
    ).toHaveLength(2)

    const parentItem = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
      (btn) => btn.textContent?.includes('Associate to tactical goal')
    )!
    act(() => {
      parentItem.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    await flush()
    const subItem = document.body.querySelector<HTMLButtonElement>(
      '.pf-menu-panel--submenu [role^="menuitem"]'
    )!
    act(() => {
      subItem.click()
    })
    await flush()
    expect(fakeSvc.call).toHaveBeenCalledWith('organizer.associations', 'addAssociation', {
      tacticalId: 'tac-1',
      source: 'piframe-opencourse',
      kind: 'course',
      name: 'Python 101',
      reference: '.pi/piframe-extension-data/piframe-opencourse/courses/course-123'
    })

    // Stale initial has() resolving after onChanged() must NOT overwrite the newer availability state
    let resolveHas!: (value: boolean) => void
    const listeners = new Set<(names: string[]) => void>()
    const racedServices: ExtensionServicesApi = {
      has: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            resolveHas = resolve
          })
      ),
      list: vi.fn(async () => []),
      call: vi.fn(async () => ({ tacticals: [] })) as ExtensionServicesApi['call'],
      onChanged: (cb) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      }
    }

    act(() => {
      root.render(
        <AssociateTacticalMenu
          services={racedServices}
          kind="course"
          reference="course-123"
          name="Python 101"
        />
      )
    })
    act(() => {
      for (const cb of listeners) cb(['organizer.associations'])
    })
    await flush()
    expect(container.querySelector('[data-associate-menu]')).not.toBeNull()

    // Late-resolving has() returning false must be ignored
    await act(async () => {
      resolveHas(false)
      await Promise.resolve()
    })
    expect(container.querySelector('[data-associate-menu]')).not.toBeNull()
    expect(racedServices.call).not.toHaveBeenCalled()

    act(() => {
      root.unmount()
    })
  })

  it('lists tacticals in cascading menu and toggles course and document associations without navigating cards', async () => {
    const fakeSvc = createFakeRendererServices({
      available: true,
      tacticals: [
        {
          id: 'tac-1',
          title: 'Complete Python fundamentals',
          state: 'requires_action',
          strategicGoalId: 'goal-1',
          strategicGoalTitle: 'Master CS',
          private: false,
          associations: [
            {
              id: 'assoc-existing',
              source: 'piframe-opencourse',
              kind: 'course',
              name: 'Python 101',
              reference: 'course-123',
              addedAt: '2026-12-20T00:00:00.000Z'
            }
          ]
        },
        {
          id: 'tac-2',
          title: 'Read reference materials',
          state: 'done',
          strategicGoalId: null,
          strategicGoalTitle: null,
          private: false,
          associations: []
        }
      ]
    })

    const navigate = vi.fn()
    const rpcCall = vi.fn(async (method: string) => {
      switch (method) {
        case 'courses.list':
          return makeCourseList()
        case 'courses.get':
          return makeCourseView('course-123')
        case 'progress.get':
        case 'progress.touchCourse':
          return {
            courseId: 'course-123',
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
        case 'documents.list':
          return makeDocumentList()
        case 'documents.get':
          return makeDocumentView('doc-456')
        default:
          return null
      }
    })
    const client = createOpenCourseClient({ call: rpcCall as WorkspaceExtensionContext['rpc']['call'], onEvent: () => () => {} })
    const root = createRoot(container)

    // 1. Course card in LibraryView: click trigger -> hover "Associate to tactical goal" -> click unassociated tactical
    act(() => {
      root.render(
        <LibraryView
          client={client}
          navigate={navigate}
          onSelectTab={vi.fn()}
          services={fakeSvc.api}
        />
      )
    })
    await flush()

    const courseCardTrigger = container.querySelector<HTMLButtonElement>('.course-card .pf-menu-trigger')!
    expect(courseCardTrigger).toBeTruthy()
    act(() => {
      courseCardTrigger.click()
    })
    await flush()
    expect(navigate).not.toHaveBeenCalled()

    const parentItem = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
      (btn) => btn.textContent?.includes('Associate to tactical goal')
    )!
    expect(parentItem).toBeTruthy()
    act(() => {
      parentItem.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      parentItem.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
    })
    await flush()

    const menuItems = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('.pf-menu-panel--submenu [role^="menuitem"]')
    )
    expect(menuItems).toHaveLength(2)
    expect(menuItems[0]?.textContent).toContain('Complete Python fundamentals (Master CS)')
    expect(menuItems[0]?.getAttribute('aria-checked')).toBe('true')
    expect(menuItems[1]?.textContent).toContain('Read reference materials')
    expect(menuItems[1]?.getAttribute('aria-checked')).toBe('false')

    act(() => {
      menuItems[1]!.click()
    })
    await flush()

    expect(navigate).not.toHaveBeenCalled()
    expect(fakeSvc.call).toHaveBeenCalledWith('organizer.associations', 'addAssociation', {
      tacticalId: 'tac-2',
      source: 'piframe-opencourse',
      kind: 'course',
      name: 'Python 101',
      reference: '.pi/piframe-extension-data/piframe-opencourse/courses/course-123'
    })

    // 2. CourseDetailView: top button says "Associate to tactical goal" and opens flat checklist directly
    act(() => {
      root.render(
        <CourseDetailView
          courseId="course-123"
          client={client}
          envSelection={null}
          onOpenEnvPicker={vi.fn()}
          navigate={navigate}
          services={fakeSvc.api}
        />
      )
    })
    await flush()

    const detailTrigger = container.querySelector<HTMLButtonElement>('.course-server-actions .pf-menu-trigger')!
    expect(detailTrigger).toBeTruthy()
    expect(detailTrigger.textContent).toContain('Associate to tactical goal')
    act(() => {
      detailTrigger.click()
    })
    await flush()
    expect(document.body.querySelector('.pf-menu-panel--submenu')).toBeNull()
    const detailItems = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('.pf-menu-panel [role^="menuitem"]')
    )
    expect(detailItems).toHaveLength(2)
    expect(detailItems[0]?.getAttribute('aria-checked')).toBe('true')
    act(() => {
      detailItems[0]!.click()
    })
    await flush()

    expect(fakeSvc.call).toHaveBeenCalledWith('organizer.associations', 'removeAssociation', {
      tacticalId: 'tac-1',
      associationId: 'assoc-existing',
      source: 'piframe-opencourse',
      kind: 'course',
      reference: '.pi/piframe-extension-data/piframe-opencourse/courses/course-123'
    })

    // 3. DocumentsView card: associate document without navigating
    navigate.mockClear()
    act(() => {
      root.render(
        <DocumentsView
          client={client}
          navigate={navigate}
          onSelectTab={vi.fn()}
          services={fakeSvc.api}
        />
      )
    })
    await flush()

    // Ensure menu trigger is NOT nested inside <button class="document-card-open">
    expect(container.querySelector('.document-card-open .pf-menu-trigger')).toBeNull()
    const docCardTrigger = container.querySelector<HTMLButtonElement>('.document-card .pf-menu-trigger')!
    expect(docCardTrigger).toBeTruthy()
    act(() => {
      docCardTrigger.click()
    })
    await flush()
    expect(navigate).not.toHaveBeenCalled()
    const docParent = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
      (btn) => btn.textContent?.includes('Associate to tactical goal')
    )!
    act(() => {
      docParent.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    await flush()
    const docSubItems = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('.pf-menu-panel--submenu [role^="menuitem"]')
    )
    act(() => {
      docSubItems[0]!.click()
    })
    await flush()
    expect(navigate).not.toHaveBeenCalled()
    expect(fakeSvc.call).toHaveBeenCalledWith('organizer.associations', 'addAssociation', {
      tacticalId: 'tac-1',
      source: 'piframe-opencourse',
      kind: 'document',
      name: 'Systems Paper',
      reference: '.pi/piframe-extension-data/piframe-opencourse/documents/doc-456'
    })

    // 4. DocumentOverviewView renders "Associate to tactical goal" button
    act(() => {
      root.render(
        <DocumentOverviewView
          documentId="doc-456"
          client={client}
          navigate={navigate}
          services={fakeSvc.api}
        />
      )
    })
    await flush()
    const docDetailTrigger = container.querySelector<HTMLButtonElement>(
      '.course-server-actions [data-associate-menu] .pf-menu-trigger'
    )
    expect(docDetailTrigger?.textContent).toContain('Associate to tactical goal')

    act(() => {
      root.unmount()
    })
  })

  it('queues navigation target in opener service and navigates on OpenCourseApp cold-start mount and live event', async () => {
    const host = createFakeMainHost(projectDir)
    const dispose = activate(host.ctx)

    try {
      expect(host.services.has('organizer.opener.piframe-opencourse')).toBe(true)

      // Invalid calls return { handled: false } without emitting or storing pending target
      const badKind = await host.servicesApi.call('organizer.opener.piframe-opencourse', 'open', {
        kind: 'unknown',
        reference: 'x'
      })
      expect(badKind).toEqual(expect.objectContaining({ handled: false }))
      const emptyRef = await host.servicesApi.call('organizer.opener.piframe-opencourse', 'open', {
        kind: 'course',
        reference: '   '
      })
      expect(emptyRef).toEqual(expect.objectContaining({ handled: false }))
      expect(host.emitted).toHaveLength(0)

      // Cold-start open for course BEFORE OpenCourseApp mounts
      const openResult = await host.servicesApi.call(
        'organizer.opener.piframe-opencourse',
        'open',
        { kind: 'course', reference: 'course-123' }
      )
      expect(openResult).toEqual({
        workspace: { extensionId: 'piframe-opencourse', workspaceId: 'opencourse' }
      })
      expect(host.emitted).toEqual([
        { event: 'opencourse.navigate', payload: { kind: 'course', courseId: 'course-123' } }
      ])

      const eventListeners = new Set<
        (event: { extensionId: string; event: string; payload?: unknown }) => void
      >()
      const fakeSvc = createFakeRendererServices({ available: false })
      const rpcCall = vi.fn(async (method: string, params?: unknown) => {
        if (method === 'opencourse.consumePendingNavigation') {
          return host.rpcHandlers.get(method)?.(params) ?? null
        }
        switch (method) {
          case 'context.setActiveView':
            return { ok: true }
          case 'courses.list':
            return makeCourseList()
          case 'courses.get':
            return makeCourseView((params as { courseId: string }).courseId)
          case 'progress.get':
          case 'progress.touchCourse':
            return {
              courseId: 'course-123',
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
            return { enabled: false, envReady: false, envPath: null, kernel: 'stopped' }
          case 'documents.list':
            return makeDocumentList()
          case 'documents.get':
            return makeDocumentView((params as { id: string }).id)
          default:
            return null
        }
      })

      const wsCtx: WorkspaceExtensionContext = {
        kind: 'workspace',
        extensionId: 'piframe-opencourse',
        workspaceId: 'opencourse',
        projectPath: projectDir,
        theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
        textScale: 1,
        rpc: {
          call: rpcCall as WorkspaceExtensionContext['rpc']['call'],
          onEvent: (handler) => {
            eventListeners.add(handler)
            return () => eventListeners.delete(handler)
          }
        },
        settings: {
          getAll: async () => ({}),
          get: async () => undefined,
          set: async () => {},
          delete: async () => {},
          reset: async () => {}
        },
        services: fakeSvc.api,
        chat: { askAbout: vi.fn(), openChat: vi.fn() },
        onSelectFile: vi.fn(),
        onOpenSettings: vi.fn()
      }

      const root = createRoot(container)
      act(() => {
        root.render(<OpenCourseApp ctx={wsCtx} />)
      })
      await flush()

      // Must land directly in CourseDetailView for 'course-123'
      const coursesHost = container.querySelector<HTMLElement>(
        '.oc-space-host[data-section="courses"]'
      )!
      expect(coursesHost.getAttribute('data-active')).toBe('true')
      expect(coursesHost.querySelector('.detail h1')?.textContent).toBe('Python 101')

      // Pending navigation must be cleared after consumption
      expect(await host.rpcHandlers.get('opencourse.consumePendingNavigation')?.(undefined)).toBeNull()

      // Live open for document via path reference on organizer.provider.piframe-opencourse
      expect(host.services.has('organizer.provider.piframe-opencourse')).toBe(true)
      const described = await host.servicesApi.call('organizer.provider.piframe-opencourse', 'describe')
      expect(described).toEqual({ label: 'OpenCourse' })
      const repertoire = await host.servicesApi.call(
        'organizer.provider.piframe-opencourse',
        'listAssociations'
      )
      expect(Array.isArray(repertoire)).toBe(true)

      host.emitted.length = 0
      const docOpenResult = await host.servicesApi.call(
        'organizer.provider.piframe-opencourse',
        'open',
        {
          kind: 'document',
          reference: '.pi/piframe-extension-data/piframe-opencourse/documents/doc-456'
        }
      )
      expect(docOpenResult).toEqual({
        workspace: { extensionId: 'piframe-opencourse', workspaceId: 'opencourse' }
      })
      for (const evt of host.emitted) {
        act(() => {
          for (const listener of eventListeners) {
            listener({ extensionId: 'piframe-opencourse', event: evt.event, payload: evt.payload })
          }
        })
      }
      await flush()

      const docsHost = container.querySelector<HTMLElement>(
        '.oc-space-host[data-section="documents"]'
      )!
      expect(docsHost.getAttribute('data-active')).toBe('true')
      expect(docsHost.querySelector('.document-detail h1')?.textContent).toBe('Systems Paper')
      // Live event handler also consumes pending navigation so remount won't replay it
      expect(await host.rpcHandlers.get('opencourse.consumePendingNavigation')?.(undefined)).toBeNull()

      act(() => {
        root.unmount()
      })
    } finally {
      await dispose()
      expect(host.services.has('organizer.provider.piframe-opencourse')).toBe(false)
      expect(host.services.has('organizer.opener.piframe-opencourse')).toBe(false)
    }
  })
})
