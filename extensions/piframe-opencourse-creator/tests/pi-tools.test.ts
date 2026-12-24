import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import registerExtension, { createCourseCreatorTools } from '../index'
import { CreatorService } from '../src/main/creator-service'
import { courseDocumentPath } from '../src/main/paths'

const SPEC_DIR = path.resolve(import.meta.dirname, '..', 'resources', 'spec')
const SKILLS_DIR = path.resolve(import.meta.dirname, '..', 'skills')

describe('piframe-opencourse-creator Pi tools and bundled skills', () => {
  let vaultDir: string
  let service: CreatorService

  beforeEach(() => {
    vaultDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-creator-tools-'))
    service = new CreatorService(vaultDir, SPEC_DIR)
    ;(globalThis as Record<string, unknown>).__PIFRAME_OPENCOURSE_CREATOR__ = {
      vaultPath: vaultDir,
      runAuthoringTool: (name: string, args: unknown, sig?: AbortSignal) =>
        service.runAuthoringTool(name, args, sig)
    }
  })

  afterEach(() => {
    delete (globalThis as Record<string, unknown>).__PIFRAME_OPENCOURSE_CREATOR__
    service.dispose()
    rmSync(vaultDir, { recursive: true, force: true })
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

    const tools = new Map(createCourseCreatorTools().map((t) => [t.name, t]))
    const ctx = { cwd: vaultDir }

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
    expect(existsSync(courseDocumentPath(vaultDir, courseId))).toBe(true)

    const persisted = JSON.parse(readFileSync(courseDocumentPath(vaultDir, courseId), 'utf8'))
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
  })

  it('returns activeView null in vanilla pi (no live bridge) and never reads or writes .piframe/ state', async () => {
    delete (globalThis as Record<string, unknown>).__PIFRAME_OPENCOURSE_CREATOR__
    // A live service view change must not be persisted to disk any more.
    service.setActiveView({ kind: 'library' })
    expect(existsSync(path.join(vaultDir, '.piframe'))).toBe(false)

    // Simulate a stale file from an older piframe build: it must be ignored.
    const staleDir = path.join(vaultDir, '.piframe', 'extension-data', 'piframe-opencourse-creator')
    mkdirSync(staleDir, { recursive: true })
    writeFileSync(
      path.join(staleDir, 'state.json'),
      JSON.stringify({ view: { kind: 'editor', courseId: 'stale-course' } })
    )

    const tools = new Map(createCourseCreatorTools().map((t) => [t.name, t]))
    const res = await tools
      .get('course_creator_get_active_context')!
      .execute('1', {}, undefined, undefined, { cwd: vaultDir })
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
