// @vitest-environment jsdom
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type {
  ExtensionNavigationApi,
  HostNavigationBridge,
  HostNavigationResult,
  WorkspaceNavigationHandler
} from '@piframe/navigation'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCourseCreatorTools } from '../index'
import { CreatorApp } from '../src/renderer/CreatorApp'
import { CreatorService } from '../src/main/creator-service'
import type {
  AuthoringCourse,
  CourseManifest,
  WorkspaceExtensionContext
} from '../src/shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SPEC_DIR = path.resolve(import.meta.dirname, '..', 'resources', 'spec')

const MOD_1_ID = '11111111-1111-4111-8111-111111111111'
const LESSON_1_ID = '22222222-2222-4222-8222-222222222222'
const BLOCK_1_ID = '33333333-3333-4333-8333-333333333333'
const MOD_2_ID = '44444444-4444-4444-8444-444444444444'
const LESSON_2_ID = '55555555-5555-4555-8555-555555555555'
const BLOCK_2_ID = '66666666-6666-4666-8666-666666666666'

async function flush(ticks = 3): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await Promise.resolve()
      await new Promise((r) => setTimeout(r, 0))
    })
  }
}

function makeManifest(courseId: string, title: string): CourseManifest {
  if (courseId === 'course-2') {
    return {
      schema_version: '1.9',
      slug: 'go-concurrency',
      title,
      version: '0.2.0',
      description: 'Goroutines and channels.',
      modules: [
        {
          nodeId: MOD_2_ID,
          slug: 'channels',
          title: 'Channels',
          lessons: [
            {
              nodeId: LESSON_2_ID,
              slug: 'buffered',
              title: 'Buffered Channels',
              blocks: [
                {
                  nodeId: BLOCK_2_ID,
                  slug: 'intro',
                  type: 'markdown',
                  content: 'Buffered channels hold values.'
                }
              ]
            }
          ]
        }
      ]
    }
  }
  return {
    schema_version: '1.9',
    slug: 'rust-basics',
    title,
    version: '0.3.0',
    description: 'Learn ownership and borrowing.',
    modules: [
      {
        nodeId: MOD_1_ID,
        slug: 'ownership',
        title: 'Ownership',
        lessons: [
          {
            nodeId: LESSON_1_ID,
            slug: 'moves',
            title: 'Move Semantics',
            blocks: [
              {
                nodeId: BLOCK_1_ID,
                slug: 'intro',
                type: 'markdown',
                content: 'Every value has a single owner.'
              }
            ]
          }
        ]
      }
    ]
  }
}

function makeAuthoringCourse(
  courseId: string,
  title: string,
  opts?: { dirty?: boolean; neverSaved?: boolean }
): AuthoringCourse {
  const manifest = makeManifest(courseId, title)
  return {
    document: {
      version: 1,
      courseId,
      revision: opts?.neverSaved ? 0 : 1,
      importedAt: '2026-12-27T00:00:00.000Z',
      source: 'created',
      attachments: [],
      manifest: opts?.neverSaved ? null : structuredClone(manifest)
    },
    draft: {
      courseId,
      baseRevision: opts?.neverSaved ? 0 : 1,
      draftVersion: opts?.dirty ? 1 : 0,
      dirty: Boolean(opts?.dirty),
      manifest
    }
  }
}

function setNativeInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('piframe-opencourse-creator Pi tool: course_creator_navigate', () => {
  let projectDir: string
  let service: CreatorService
  let navigateWorkspace: ReturnType<typeof vi.fn>

  const getNavigateTool = () => {
    const tool = createCourseCreatorTools().find((t) => t.name === 'course_creator_navigate')
    if (!tool) throw new Error('Tool course_creator_navigate not found')
    return tool
  }

  const installHostNavigation = () => {
    navigateWorkspace = vi.fn(async () => ({ ok: true, state: { ok: true } }))
    const bridge: HostNavigationBridge = {
      apiVersion: 2,
      getProjectPath: () => projectDir,
      navigation: {
        listWorkspaces: () => [],
        getActiveWorkspace: () => null,
        openFile: async () => ({ ok: true }),
        openWorkspace: async () => ({ ok: true }),
        navigateWorkspace: navigateWorkspace as NonNullable<
          HostNavigationBridge['navigation']
        >['navigateWorkspace']
      }
    }
    ;(globalThis as Record<string, unknown>).__PIFRAME__ = bridge
  }

  beforeEach(() => {
    projectDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-creator-nav-tool-'))
    service = new CreatorService(projectDir, SPEC_DIR)
    ;(globalThis as Record<string, unknown>).__PIFRAME_OPENCOURSE_CREATOR__ = {
      projectPath: projectDir,
      getActiveView: () => service.getActiveView(),
      runAuthoringTool: (name: string, args: unknown, sig?: AbortSignal) =>
        service.runAuthoringTool(name, args, sig)
    }
  })

  afterEach(() => {
    delete (globalThis as Record<string, unknown>).__PIFRAME__
    delete (globalThis as Record<string, unknown>).__PIFRAME_OPENCOURSE_CREATOR__
    service.dispose()
    rmSync(projectDir, { recursive: true, force: true })
  })

  it('returns clean host_unavailable error outside piframe desktop', async () => {
    const tool = getNavigateTool()
    const res = await tool.execute('1', { view: 'library' }, undefined, undefined, {
      cwd: projectDir
    })
    expect(res.isError).toBe(true)
    expect((res.details as { reason?: string }).reason).toBe('host_unavailable')
    expect(res.content[0]?.text).toMatch(/piframe/i)
  })

  it('navigates to library without requiring course_id and forwards sessionId', async () => {
    installHostNavigation()
    const tool = getNavigateTool()
    const res = await tool.execute(
      '2',
      { view: 'library' },
      undefined,
      undefined,
      { cwd: projectDir, ui: { piframe: { sessionId: 'sess-123' } } } as never
    )
    expect(res.isError).toBeFalsy()
    expect(navigateWorkspace).toHaveBeenCalledTimes(1)
    expect(navigateWorkspace).toHaveBeenCalledWith(
      {
        extensionId: 'piframe-opencourse-creator',
        workspaceId: 'opencourse-creator',
        action: 'navigate',
        payload: { view: 'library' }
      },
      { sessionId: 'sess-123' }
    )
  })

  it('resolves explicit course_id or defaults to active course for overview and editor, and rejects missing/unknown courses', async () => {
    installHostNavigation()
    const created = service.createCourse({ title: 'Rust Basics', version: '0.1.0' })
    const courseId = created.document.courseId
    await service.runAuthoringTool('course_creator_add_element', {
      course_id: courseId,
      element: {
        slug: 'mod-1',
        title: 'Module 1',
        lessons: [
          {
            slug: 'les-1',
            title: 'Lesson 1',
            blocks: [{ type: 'markdown', slug: 'intro', content: 'Hello' }]
          }
        ]
      }
    })
    const saveRes = await service.runAuthoringTool('course_creator_save_course', {
      course_id: courseId
    })
    expect(saveRes.ok).toBe(true)

    const els = await service.runAuthoringTool('course_creator_list_elements', {
      course_id: courseId
    })
    expect(els.ok).toBe(true)
    const modRef = (
      (els as { ok: true; result: { elements: Array<{ ref: string; kind: string }> } }).result
        .elements.find((e) => e.kind === 'module')!
    ).ref

    const tool = getNavigateTool()

    // No active course and no course_id -> error
    service.setActiveView({ kind: 'library' })
    const noCourse = await tool.execute('3', { view: 'overview' }, undefined, undefined, {
      cwd: projectDir
    })
    expect(noCourse.isError).toBe(true)
    expect(noCourse.content[0]?.text).toMatch(/course_id|active course/i)
    expect(navigateWorkspace).not.toHaveBeenCalled()

    // Non-existent course_id -> error
    const missing = await tool.execute(
      '4',
      { view: 'overview', course_id: 'nonexistent-course' },
      undefined,
      undefined,
      { cwd: projectDir }
    )
    expect(missing.isError).toBe(true)
    expect(missing.content[0]?.text).toMatch(/not found/i)
    expect(navigateWorkspace).not.toHaveBeenCalled()

    // Explicit course_id -> overview succeeds
    const overviewOk = await tool.execute(
      '5',
      { view: 'overview', course_id: courseId },
      undefined,
      undefined,
      { cwd: projectDir, ui: { piframe: { sessionId: 'sess-ov' } } } as never
    )
    expect(overviewOk.isError).toBeFalsy()
    expect(navigateWorkspace).toHaveBeenLastCalledWith(
      {
        extensionId: 'piframe-opencourse-creator',
        workspaceId: 'opencourse-creator',
        action: 'navigate',
        payload: { view: 'overview', course_id: courseId }
      },
      { sessionId: 'sess-ov' }
    )

    // Defaults to active course from bridge.getActiveView()
    service.setActiveView({ kind: 'overview', courseId })
    const defaultEditor = await tool.execute(
      '6',
      { view: 'editor', ref: modRef, mode: 'ai' },
      undefined,
      undefined,
      { cwd: projectDir, ui: { piframe: { sessionId: 'sess-ed' } } } as never
    )
    expect(defaultEditor.isError).toBeFalsy()
    expect(navigateWorkspace).toHaveBeenLastCalledWith(
      {
        extensionId: 'piframe-opencourse-creator',
        workspaceId: 'opencourse-creator',
        action: 'navigate',
        payload: { view: 'editor', course_id: courseId, ref: modRef, mode: 'ai' }
      },
      { sessionId: 'sess-ed' }
    )

    // ref: null passes through cleanly
    const nullRef = await tool.execute(
      '7',
      { view: 'editor', ref: null, mode: 'manual' },
      undefined,
      undefined,
      { cwd: projectDir }
    )
    expect(nullRef.isError).toBeFalsy()
    expect(navigateWorkspace).toHaveBeenLastCalledWith(
      {
        extensionId: 'piframe-opencourse-creator',
        workspaceId: 'opencourse-creator',
        action: 'navigate',
        payload: { view: 'editor', course_id: courseId, ref: null, mode: 'manual' }
      },
      undefined
    )
  })

  it('rejects invalid mode values and unknown refs pre-flight before dispatching to host', async () => {
    installHostNavigation()
    const created = service.createCourse({ title: 'Validation Course', version: '0.1.0' })
    const courseId = created.document.courseId
    const tool = getNavigateTool()

    const badMode = await tool.execute(
      '8',
      { view: 'editor', course_id: courseId, mode: 'autopilot' },
      undefined,
      undefined,
      { cwd: projectDir }
    )
    expect(badMode.isError).toBe(true)
    expect(badMode.content[0]?.text).toMatch(/mode/i)
    expect(navigateWorkspace).not.toHaveBeenCalled()

    const badRef = await tool.execute(
      '9',
      { view: 'editor', course_id: courseId, ref: 'unknown-ref-999' },
      undefined,
      undefined,
      { cwd: projectDir }
    )
    expect(badRef.isError).toBe(true)
    expect(badRef.content[0]?.text).toBe(
      `Element 'unknown-ref-999' was not found in course '${courseId}'.`
    )
    expect(navigateWorkspace).not.toHaveBeenCalled()
  })

  it('rejects overview navigation for unsaved_new courses and advises opening editor or saving first', async () => {
    installHostNavigation()
    const created = service.createCourse({ title: 'Unsaved Draft Course', version: '0.1.0' })
    const courseId = created.document.courseId
    const tool = getNavigateTool()

    const res = await tool.execute(
      'unsaved-ov',
      { view: 'overview', course_id: courseId },
      undefined,
      undefined,
      { cwd: projectDir }
    )
    expect(res.isError).toBe(true)
    expect(res.content[0]?.text).toMatch(/editor/i)
    expect(res.content[0]?.text).toMatch(/course_creator_save_course/)
    expect(navigateWorkspace).not.toHaveBeenCalled()
  })

  it('validates course and ref from disk fallback when live creator bridge is absent', async () => {
    delete (globalThis as Record<string, unknown>).__PIFRAME_OPENCOURSE_CREATOR__
    installHostNavigation()

    const courseId = 'disk-course-1'
    const dir = path.join(
      projectDir,
      '.pi/piframe-extension-data/piframe-opencourse/courses',
      courseId
    )
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      path.join(dir, 'document.json'),
      JSON.stringify({
        version: 1,
        courseId,
        revision: 1,
        importedAt: '2026-12-27T00:00:00.000Z',
        source: 'created',
        manifest: makeManifest('course-1', 'Disk Course')
      })
    )

    const tool = getNavigateTool()
    const bad = await tool.execute(
      '10',
      { view: 'editor', course_id: courseId, ref: 'missing-ref' },
      undefined,
      undefined,
      { cwd: projectDir }
    )
    expect(bad.isError).toBe(true)
    expect(bad.content[0]?.text).toBe(
      `Element 'missing-ref' was not found in course '${courseId}'.`
    )
    expect(navigateWorkspace).not.toHaveBeenCalled()

    const good = await tool.execute(
      '11',
      { view: 'editor', course_id: courseId, ref: LESSON_1_ID, mode: 'manual' },
      undefined,
      undefined,
      { cwd: projectDir }
    )
    expect(good.isError).toBeFalsy()
    expect(navigateWorkspace).toHaveBeenCalledTimes(1)
  })
})

describe('piframe-opencourse-creator renderer: CreatorApp navigation & dirty-draft guard', () => {
  let container: HTMLDivElement
  let root: Root | null = null
  let navHandler: WorkspaceNavigationHandler | null = null
  let discardCalls: string[] = []
  let openChat: ReturnType<typeof vi.fn<() => void>>

  const dispatchNav = async (payload: Record<string, unknown>): Promise<HostNavigationResult> => {
    expect(navHandler).not.toBeNull()
    let result: HostNavigationResult = { ok: false, error: 'not run' }
    await act(async () => {
      const res = await navHandler!({ action: 'navigate', payload })
      result = res ?? { ok: true }
    })
    await flush()
    return result
  }

  const mountCreatorApp = async (courses: Record<string, AuthoringCourse>) => {
    navHandler = null
    discardCalls = []
    openChat = vi.fn<() => void>()

    const rpcCall = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case 'context.setActiveView':
          return { ok: true }
        case 'courses.list':
          return Object.values(courses).map((c) => ({
            courseId: c.document.courseId,
            slug: c.draft.manifest.slug,
            title: c.draft.manifest.title,
            version: c.draft.manifest.version,
            source: 'created',
            description: c.draft.manifest.description,
            lessonCount: 1,
            projectCount: 0,
            hasNotebook: false
          }))
        case 'courses.get': {
          const cid = String(params?.courseId ?? '')
          const c = courses[cid]
          if (!c) return null
          const mod = c.draft.manifest.modules[0]!
          const lesson = mod.type === 'project' ? null : mod.lessons[0]!
          return {
            ...c.draft.manifest,
            courseId: cid,
            revision: c.document.revision,
            source: 'created',
            flatLessons: lesson
              ? [
                  {
                    moduleId: mod.nodeId!,
                    moduleTitle: mod.title,
                    lessonId: lesson.nodeId!,
                    title: lesson.title,
                    index: 0
                  }
                ]
              : [],
            flatItems: lesson
              ? [
                  {
                    kind: 'lesson',
                    moduleId: mod.nodeId!,
                    moduleTitle: mod.title,
                    lessonId: lesson.nodeId!,
                    title: lesson.title,
                    index: 0
                  }
                ]
              : [],
            totalMinutes: 15,
            lessonCount: 1,
            projectCount: 0,
            flashcardCount: 0,
            hasNotebook: false,
            hasPythonContent: false
          }
        }
        case 'editor.open':
        case 'editor.get': {
          const cid = String(params?.courseId ?? '')
          return structuredClone(courses[cid]!)
        }
        case 'editor.saveDraft': {
          const cid = String(params?.courseId ?? '')
          const nextDraftVersion = Number(params?.draftVersion ?? 0) + 1
          if (courses[cid]) {
            courses[cid]!.draft.manifest = structuredClone(params?.manifest as CourseManifest)
            courses[cid]!.draft.draftVersion = nextDraftVersion
            courses[cid]!.draft.dirty = true
          }
          return { draftVersion: nextDraftVersion, dirty: true }
        }
        case 'editor.discard': {
          const cid = String(params?.courseId ?? '')
          discardCalls.push(cid)
          return { removed: false }
        }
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
      extensionId: 'piframe-opencourse-creator',
      workspaceId: 'opencourse-creator',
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
      chat: {
        askAbout: vi.fn(),
        openChat
      },
      navigation,
      onSelectFile: vi.fn(),
      onOpenSettings: vi.fn()
    }

    root = createRoot(container)
    act(() => {
      root!.render(<CreatorApp ctx={ctx} />)
    })
    await flush()
  }

  beforeEach(() => {
    window.localStorage.clear()
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    if (root) {
      act(() => {
        root!.unmount()
      })
      root = null
    }
    container.remove()
  })

  it('cleanly navigates library -> overview -> editor with initialSelected, expanded parent, and initialMode', async () => {
    // Pre-seed collapsed parent module & manual mode in localStorage to verify cold-open overrides
    window.localStorage.setItem(
      'piframe-creator:/tmp/project:course-1:editor',
      JSON.stringify({ mode: 'manual', selected: MOD_1_ID, collapsed: [MOD_1_ID] })
    )

    await mountCreatorApp({
      'course-1': makeAuthoringCourse('course-1', 'Rust Basics')
    })

    // Starts on library
    expect(container.querySelector('input[aria-label="Search created courses"]')).not.toBeNull()

    // Navigate to overview
    const ovRes = await dispatchNav({ view: 'overview', course_id: 'course-1' })
    expect(ovRes.ok).toBe(true)
    expect(container.textContent).toContain('Edit course')
    expect(container.textContent).toContain('Rust Basics')

    // Navigate to editor with specific lesson ref + AI mode
    const edRes = await dispatchNav({
      view: 'editor',
      course_id: 'course-1',
      ref: LESSON_1_ID,
      mode: 'ai'
    })
    expect(edRes.ok).toBe(true)
    expect(container.querySelector('.course-editor.ai-mode')).not.toBeNull()
    expect(container.querySelector<HTMLElement>('.author-form')?.hidden).toBe(true)
    expect(
      container.querySelector<HTMLElement>('[data-authoring-preview-key]')?.dataset
        .authoringPreviewKey
    ).toBe(LESSON_1_ID)
    // Parent module should be expanded so the selected lesson is visible in the outline
    expect(container.querySelector('.author-outline')?.textContent).toContain('Move Semantics')
  })

  it('honors ref: null on cold open even when localStorage has a previously selected element', async () => {
    window.localStorage.setItem(
      'piframe-creator:/tmp/project:course-1:editor',
      JSON.stringify({ mode: 'manual', selected: LESSON_1_ID, collapsed: [] })
    )

    await mountCreatorApp({
      'course-1': makeAuthoringCourse('course-1', 'Rust Basics')
    })

    const res = await dispatchNav({
      view: 'editor',
      course_id: 'course-1',
      ref: null,
      mode: 'manual'
    })
    expect(res.ok).toBe(true)
    expect(
      container.querySelector<HTMLElement>('[data-authoring-preview-key]')?.dataset
        .authoringPreviewKey
    ).toBe('overview')
  })

  it('normalizes a cold-open block ref to its parent lesson, expands parent module, and activates the block element', async () => {
    window.localStorage.setItem(
      'piframe-creator:/tmp/project:course-1:editor',
      JSON.stringify({ mode: 'manual', selected: null, collapsed: [MOD_1_ID] })
    )

    await mountCreatorApp({
      'course-1': makeAuthoringCourse('course-1', 'Rust Basics')
    })

    const res = await dispatchNav({
      view: 'editor',
      course_id: 'course-1',
      ref: BLOCK_1_ID,
      mode: 'manual'
    })
    expect(res.ok).toBe(true)
    // Parent module is expanded and parent lesson is highlighted in the outline
    const outline = container.querySelector('.author-outline')
    expect(outline?.textContent).toContain('Move Semantics')
    expect(outline?.querySelector('.outline-row.selected[aria-pressed="true"]')?.textContent).toContain(
      'Move Semantics'
    )
    // Lesson workspace mounts with the target block present
    expect(container.querySelector(`[data-element-id="${BLOCK_1_ID}"]`)).not.toBeNull()
    expect(
      container.querySelector<HTMLElement>('[data-authoring-preview-key]')?.dataset
        .authoringPreviewKey
    ).toBe(LESSON_1_ID)
  })

  it('blocks navigating away from a dirty course without opening ConfirmDialog and leaves edits untouched', async () => {
    await mountCreatorApp({
      'course-1': makeAuthoringCourse('course-1', 'Rust Basics'),
      'course-2': makeAuthoringCourse('course-2', 'Go Concurrency')
    })

    // Open course-1 in manual editor
    const openRes = await dispatchNav({
      view: 'editor',
      course_id: 'course-1',
      mode: 'manual'
    })
    expect(openRes.ok).toBe(true)

    // Make a live edit so editorDirty.unsaved === true
    const versionInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Course version"]'
    )!
    expect(versionInput).not.toBeNull()
    act(() => {
      setNativeInputValue(versionInput, '0.4.0')
    })
    await flush()
    expect(container.querySelector('.author-save-state')?.textContent).toBe('Unsaved changes')

    // 1. Attempt to navigate to library -> rejected, no ConfirmDialog, still on editor with 0.4.0
    const toLib = await dispatchNav({ view: 'library' })
    expect(toLib.ok).toBe(false)
    expect(toLib.error).toMatch(/unsaved changes/i)
    expect(container.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull()
    expect(discardCalls).toEqual([])
    expect(
      container.querySelector<HTMLInputElement>('input[aria-label="Course version"]')?.value
    ).toBe('0.4.0')

    // 2. Attempt to navigate to overview of the same course -> rejected, no ConfirmDialog
    const toOverview = await dispatchNav({ view: 'overview', course_id: 'course-1' })
    expect(toOverview.ok).toBe(false)
    expect(toOverview.error).toMatch(/unsaved changes/i)
    expect(container.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull()
    expect(discardCalls).toEqual([])
    expect(
      container.querySelector<HTMLInputElement>('input[aria-label="Course version"]')?.value
    ).toBe('0.4.0')

    // 3. Attempt to navigate to a different course in editor -> rejected, no ConfirmDialog
    const toOtherCourse = await dispatchNav({ view: 'editor', course_id: 'course-2' })
    expect(toOtherCourse.ok).toBe(false)
    expect(toOtherCourse.error).toMatch(/unsaved changes/i)
    expect(container.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull()
    expect(discardCalls).toEqual([])
    expect(
      container.querySelector<HTMLInputElement>('input[aria-label="Course version"]')?.value
    ).toBe('0.4.0')
  })

  it('blocks navigating away from a never-saved course without opening ConfirmDialog', async () => {
    await mountCreatorApp({
      'course-new': makeAuthoringCourse('course-new', 'Brand New Course', { neverSaved: true })
    })

    const openRes = await dispatchNav({ view: 'editor', course_id: 'course-new' })
    expect(openRes.ok).toBe(true)
    expect(container.querySelector('.author-save-state')?.textContent).toBe('Not saved yet')

    const toLib = await dispatchNav({ view: 'library' })
    expect(toLib.ok).toBe(false)
    expect(toLib.error).toMatch(/unsaved changes/i)
    expect(container.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull()
    expect(discardCalls).toEqual([])
    expect(container.querySelector('.course-editor')).not.toBeNull()
  })

  it('allows same-course dirty navigation (updating ref and mode live without losing edits) and rejects unknown refs', async () => {
    // Collapse MOD_1_ID initially so we verify live selectElement expands collapsed parent
    window.localStorage.setItem(
      'piframe-creator:/tmp/project:course-1:editor',
      JSON.stringify({ mode: 'manual', selected: null, collapsed: [MOD_1_ID] })
    )

    await mountCreatorApp({
      'course-1': makeAuthoringCourse('course-1', 'Rust Basics')
    })

    await dispatchNav({ view: 'editor', course_id: 'course-1', mode: 'manual' })

    // Dirty the draft by changing version to 0.9.0
    const versionInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Course version"]'
    )!
    act(() => {
      setNativeInputValue(versionInput, '0.9.0')
    })
    await flush()
    expect(container.querySelector('.author-save-state')?.textContent).toBe('Unsaved changes')

    // Unknown ref while already in editor -> clean error, stays in manual mode, preserves edits
    const badRefRes = await dispatchNav({
      view: 'editor',
      course_id: 'course-1',
      ref: 'does-not-exist',
      mode: 'ai'
    })
    expect(badRefRes.ok).toBe(false)
    expect(badRefRes.error).toBe("Element 'does-not-exist' was not found in course 'course-1'.")
    expect(container.querySelector('.course-editor.ai-mode')).toBeNull()
    expect(
      container.querySelector<HTMLInputElement>('input[aria-label="Course version"]')?.value
    ).toBe('0.9.0')

    // Same-course navigation to MOD_1_ID + mode: 'ai' succeeds without losing edits
    const sameModRes = await dispatchNav({
      view: 'editor',
      course_id: 'course-1',
      ref: MOD_1_ID,
      mode: 'ai'
    })
    expect(sameModRes.ok).toBe(true)
    expect(container.querySelector('.course-editor.ai-mode')).not.toBeNull()
    expect(openChat).toHaveBeenCalledTimes(1)
    expect(
      container.querySelector<HTMLElement>('[data-authoring-preview-key]')?.dataset
        .authoringPreviewKey
    ).toBe(MOD_1_ID)
    expect(container.querySelector('.author-save-state')?.textContent).toBe('Unsaved changes')

    // Same-course navigation to a nested block inside collapsed module expands parent & selects its lesson
    const sameBlockRes = await dispatchNav({
      view: 'editor',
      course_id: 'course-1',
      ref: BLOCK_1_ID,
      mode: 'manual'
    })
    expect(sameBlockRes.ok).toBe(true)
    expect(container.querySelector('.course-editor.ai-mode')).toBeNull()
    expect(
      container.querySelector<HTMLElement>('[data-authoring-preview-key]')?.dataset
        .authoringPreviewKey
    ).toBe(LESSON_1_ID)
    expect(container.querySelector('.author-outline')?.textContent).toContain('Move Semantics')

    // Return to course overview inside the same dirty editor (ref: null) and verify 0.9.0 edit is intact!
    const backToOverviewRef = await dispatchNav({
      view: 'editor',
      course_id: 'course-1',
      ref: null
    })
    expect(backToOverviewRef.ok).toBe(true)
    expect(
      container.querySelector<HTMLInputElement>('input[aria-label="Course version"]')?.value
    ).toBe('0.9.0')
    expect(container.querySelector('.author-save-state')?.textContent).toBe('Unsaved changes')
    expect(discardCalls).toEqual([])
  })
})
