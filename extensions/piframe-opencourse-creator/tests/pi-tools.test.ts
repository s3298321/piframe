import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import registerExtension, { createCourseCreatorTools } from '../index'
import { activate } from '../src/main/index'
import { CreatorService } from '../src/main/creator-service'
import { courseDocumentPath } from '../src/main/paths'
import { creatorActivityLogger } from '../src/shared/activity-log'

const SPEC_DIR = path.resolve(import.meta.dirname, '..', 'resources', 'spec')
const SKILLS_DIR = path.resolve(import.meta.dirname, '..', 'skills')

describe('piframe-opencourse-creator Pi tools and bundled skills', () => {
  let projectDir: string
  let service: CreatorService

  beforeEach(() => {
    projectDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-creator-tools-'))
    service = new CreatorService(projectDir, SPEC_DIR)
    ;(globalThis as Record<string, unknown>).__PIFRAME_OPENCOURSE_CREATOR__ = {
      projectPath: projectDir,
      runAuthoringTool: (name: string, args: unknown, sig?: AbortSignal) =>
        service.runAuthoringTool(name, args, sig)
    }
  })

  afterEach(() => {
    delete (globalThis as Record<string, unknown>).__PIFRAME_OPENCOURSE_CREATOR__
    service.dispose()
    rmSync(projectDir, { recursive: true, force: true })
  })

  it('registers all 18 course_creator_* tools and creates, builds, validates, and saves a course end-to-end', async () => {
    const registered: string[] = []
    registerExtension({
      registerTool: (t) => registered.push(t.name)
    })
    expect(registered).toContain('course_creator_get_active_context')
    expect(registered).toContain('course_creator_create_course')
    expect(registered).toContain('course_creator_add_element')
    expect(registered).toContain('course_creator_write_asset_bundle')
    expect(registered).toContain('course_creator_validate_course')
    expect(registered).toContain('course_creator_save_course')
    expect(registered).toContain('course_creator_log_search')
    expect(registered).toContain('course_creator_log_summary')

    const tools = new Map(createCourseCreatorTools().map((t) => [t.name, t]))
    const ctx = { cwd: projectDir }

    // 1. Read format sections
    const fmt = await tools.get('course_creator_get_format')!.execute('1', {}, undefined, undefined, ctx)
    expect(fmt.isError).toBeFalsy()
    expect((fmt.details as { sections: string[] }).sections.length).toBeGreaterThan(5)

    // 2. Create course
    const created = await tools
      .get('course_creator_create_course')!
      .execute(
        '2',
        { title: 'Python Foundations', version: '0.1.0', notebook: {} },
        undefined,
        undefined,
        ctx
      )
    expect(created.isError).toBeFalsy()
    const courseId = (created.details as { course_id: string }).course_id
    expect(courseId).toBeTruthy()

    // 3. Add module + lesson + python-cell + flashcard + SVG diagram
    const addMod = await tools.get('course_creator_add_element')!.execute(
      '3',
      {
        course_id: courseId,
        element: {
          slug: 'basics',
          title: 'Python Basics',
          lessons: [
            {
              slug: 'variables',
              title: 'Variables',
              blocks: [
                {
                  type: 'markdown',
                  slug: 'intro',
                  content: 'Variables bind names to values.'
                },
                {
                  type: 'python-cell',
                  slug: 'demo',
                  content: 'x = 42\nprint(x)'
                }
              ]
            }
          ]
        }
      },
      undefined,
      undefined,
      ctx
    )
    expect(addMod.isError).toBeFalsy()

    const listEls = await tools
      .get('course_creator_list_elements')!
      .execute('4', { course_id: courseId }, undefined, undefined, ctx)
    const lessonRef = (
      listEls.details as { elements: Array<{ ref: string; kind: string }> }
    ).elements.find((e) => e.kind === 'lesson')!.ref

    const addCard = await tools.get('course_creator_add_element')!.execute(
      '5',
      {
        course_id: courseId,
        parent_ref: lessonRef,
        collection: 'flashcards',
        element: {
          id: 'card-var',
          question: 'What does `x = 42` do in Python?',
          answer: 'It binds the name `x` to the integer object `42`.'
        }
      },
      undefined,
      undefined,
      ctx
    )
    expect(addCard.isError).toBeFalsy()

    const svgRes = await tools.get('course_creator_write_asset_bundle')!.execute(
      '6',
      {
        course_id: courseId,
        kind: 'image',
        entry: 'box.svg',
        files: [{ path: 'box.svg', content: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(svgRes.isError).toBeFalsy()
    const svgEntry = (svgRes.details as { entry: string }).entry

    await tools.get('course_creator_add_element')!.execute(
      '7',
      {
        course_id: courseId,
        parent_ref: lessonRef,
        element: { type: 'image', slug: 'diagram', src: svgEntry, alt: 'Variable binding diagram' }
      },
      undefined,
      undefined,
      ctx
    )

    // 4. Validate & Save directly to shared OpenCourse storage
    const validated = await tools
      .get('course_creator_validate_course')!
      .execute('8', { course_id: courseId }, undefined, undefined, ctx)
    expect((validated.details as { errors: string[] }).errors).toEqual([])

    const saved = await tools
      .get('course_creator_save_course')!
      .execute('9', { course_id: courseId }, undefined, undefined, ctx)
    expect(saved.isError).toBeFalsy()
    expect(existsSync(courseDocumentPath(projectDir, courseId))).toBe(true)

    const persisted = JSON.parse(readFileSync(courseDocumentPath(projectDir, courseId), 'utf8'))
    expect(persisted.source).toBe('created')
    expect(persisted.manifest.title).toBe('Python Foundations')
    expect(persisted.manifest.modules[0].lessons[0].flashcards).toHaveLength(1)

    // 5. SSRF protection rejects private/local image URLs
    const ssrf = await tools.get('course_creator_import_image')!.execute(
      '10',
      {
        course_id: courseId,
        image_url: 'https://127.0.0.1/secret.png',
        attribution: { source_url: 'https://example.com/page', license: 'CC0' }
      },
      undefined,
      undefined,
      ctx
    )
    expect(ssrf.isError).toBe(true)

    // 6. Agent authoring actions were recorded in the Course Creator activity log
    const logSummary = await tools
      .get('course_creator_log_summary')!
      .execute('11', {}, undefined, undefined, ctx)
    expect(logSummary.isError).toBeFalsy()
    const summaryDetails = logSummary.details as {
      totalEntries: number
      byActor: { user: number; agent: number }
      byAction: Record<string, number>
    }
    expect(summaryDetails.byActor.agent).toBeGreaterThanOrEqual(6)
    expect(summaryDetails.byActor.user).toBe(0)
    expect(summaryDetails.byAction.course_created).toBe(1)
    expect(summaryDetails.byAction.element_added).toBe(3)
    expect(summaryDetails.byAction.asset_written).toBe(1)
    expect(summaryDetails.byAction.course_saved).toBe(1)
  })

  it('distinguishes user UI actions from agent actions, skips draft autosave flushes, and searches/summarizes logs', async () => {
    delete (globalThis as Record<string, unknown>).__PIFRAME_OPENCOURSE_CREATOR__
    const rpcs = new Map<string, (params: unknown) => Promise<unknown> | unknown>()
    const dispose = activate({
      extensionId: 'piframe-opencourse-creator',
      extensionDir: path.resolve(import.meta.dirname, '..'),
      projectPath: projectDir,
      registerRpc: (method, handler) => rpcs.set(method, handler),
      emit: () => {}
    })

    const tools = new Map(createCourseCreatorTools().map((t) => [t.name, t]))
    const ctx = { cwd: projectDir }

    try {
      // User creates a course via UI RPC
      const created = (await rpcs.get('courses.create')!({
        initial: { title: 'User Authored Course', version: '0.1.0' }
      })) as { document: { courseId: string; revision: number }; draft: { draftVersion: number; manifest: Record<string, unknown> } }
      const courseId = created.document.courseId

      // User types (auto-flush editor.saveDraft) — must NOT spam the activity log
      const draftRes = (await rpcs.get('editor.saveDraft')!({
        courseId,
        manifest: { ...created.draft.manifest, description: 'Updated while typing' },
        baseRevision: created.document.revision,
        draftVersion: created.draft.draftVersion
      })) as { draftVersion: number }

      // Agent adds a module via Pi tool
      const addRes = await tools.get('course_creator_add_element')!.execute(
        'agent-add',
        {
          course_id: courseId,
          element: {
            slug: 'mod-1',
            title: 'Module One',
            lessons: [
              {
                slug: 'les-1',
                title: 'Lesson One',
                blocks: [{ type: 'markdown', slug: 'm1', content: 'Hello world.' }]
              }
            ]
          }
        },
        undefined,
        undefined,
        ctx
      )
      expect(addRes.isError).toBeFalsy()
      const afterAgent = (await rpcs.get('editor.get')!({ courseId })) as {
        document: { revision: number }
        draft: { draftVersion: number }
      }
      expect(draftRes.draftVersion).toBeGreaterThan(0)

      // User saves via UI RPC
      const saveRes = (await rpcs.get('editor.save')!({
        courseId,
        revision: afterAgent.document.revision,
        draftVersion: afterAgent.draft.draftVersion,
        confirmDeletion: false
      })) as { status: string }
      expect(saveRes.status).toBe('ok')

      // Verify search by actor
      const userSearch = await tools
        .get('course_creator_log_search')!
        .execute('log-u', { actor: 'user', compact: true }, undefined, undefined, ctx)
      const userDetails = userSearch.details as {
        totalMatched: number
        entries: Array<{ actor: string; action: string }>
      }
      expect(userDetails.totalMatched).toBe(2)
      expect(userDetails.entries.map((e) => e.action)).toEqual(['course_saved', 'course_created'])

      const agentSearch = await tools
        .get('course_creator_log_search')!
        .execute('log-a', { actor: 'agent' }, undefined, undefined, ctx)
      const agentDetails = agentSearch.details as {
        totalMatched: number
        entries: Array<{ actor: string; action: string }>
      }
      expect(agentDetails.totalMatched).toBe(1)
      expect(agentDetails.entries[0]?.action).toBe('element_added')

      // Verify summary
      const summary = await tools
        .get('course_creator_log_summary')!
        .execute('log-s', {}, undefined, undefined, ctx)
      const sumDetails = summary.details as {
        totalEntries: number
        byActor: { user: number; agent: number }
      }
      expect(sumDetails.totalEntries).toBe(3)
      expect(sumDetails.byActor).toEqual({ user: 2, agent: 1 })
      expect(existsSync(creatorActivityLogger.resolvePath(projectDir))).toBe(true)
    } finally {
      await dispose()
    }
  })

  it('pre-bundles dist/piframe/pi-extension.mjs with zero runtime deps and locates resources/spec', async () => {
    delete (globalThis as Record<string, unknown>).__PIFRAME_OPENCOURSE_CREATOR__
    const bundlePath = path.resolve(import.meta.dirname, '..', 'dist/piframe/pi-extension.mjs')
    expect(existsSync(bundlePath)).toBe(true)
    const bundleSrc = readFileSync(bundlePath, 'utf8')
    const bundleImports = [...bundleSrc.matchAll(/^\s*import\s+[^'"]+['"]([^'"]+)['"]/gm)].map(
      (m) => m[1]
    )
    expect(bundleImports.length).toBeGreaterThan(0)
    expect(bundleImports.every((spec) => spec.startsWith('node:'))).toBe(true)

    // Verify bundled entry can still resolve resources/spec from dist/piframe/pi-extension.mjs
    const bundledMod = (await import(pathToFileURL(bundlePath).href)) as {
      createCourseCreatorTools: typeof createCourseCreatorTools
    }
    const fmtTool = bundledMod
      .createCourseCreatorTools()
      .find((t) => t.name === 'course_creator_get_format')!
    const fmtRes = await fmtTool.execute('fmt', {}, undefined, undefined, { cwd: projectDir })
    expect(fmtRes.isError).toBeFalsy()
    expect((fmtRes.details as { sections: string[] }).sections.length).toBeGreaterThan(5)
  })

  it('returns activeView null in vanilla pi (no live bridge) and never reads or writes .piframe/ state', async () => {
    delete (globalThis as Record<string, unknown>).__PIFRAME_OPENCOURSE_CREATOR__
    // A live service view change must not be persisted to disk any more.
    service.setActiveView({ kind: 'library' })
    expect(existsSync(path.join(projectDir, '.piframe'))).toBe(false)

    // Simulate a stale file from an older piframe build: it must be ignored.
    const staleDir = path.join(projectDir, '.piframe', 'extension-data', 'piframe-opencourse-creator')
    mkdirSync(staleDir, { recursive: true })
    writeFileSync(
      path.join(staleDir, 'state.json'),
      JSON.stringify({ view: { kind: 'editor', courseId: 'stale-course' } })
    )

    const tools = new Map(createCourseCreatorTools().map((t) => [t.name, t]))
    const res = await tools
      .get('course_creator_get_active_context')!
      .execute('1', {}, undefined, undefined, { cwd: projectDir })
    expect(res.isError).toBeFalsy()
    expect((res.details as { activeView: unknown }).activeView).toBeNull()
    expect(res.content[0]!.text).not.toContain('stale-course')
  })

  it('ships valid SKILL.md files with required Agent Skills frontmatter', () => {
    for (const skillName of ['opencourse-authoring', 'opencourse-planning']) {
      const file = path.join(SKILLS_DIR, skillName, 'SKILL.md')
      expect(existsSync(file)).toBe(true)
      const content = readFileSync(file, 'utf8')
      expect(content).toMatch(/^---\nname: /m)
      expect(content).toMatch(/^description: .+/m)
    }
  })
})
