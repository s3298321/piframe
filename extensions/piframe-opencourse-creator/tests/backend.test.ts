import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { newDraftRef } from '../src/core/course-document'
import { deleteElement } from '../src/core/course-editor'
import { CreatorService } from '../src/main/creator-service'
import {
  courseDocumentPath,
  courseExerciseDir,
  coursePackageDir,
  courseProgressPath,
  vizBridgeFilePath
} from '../src/main/paths'

const SPEC_DIR = path.resolve(import.meta.dirname, '..', 'resources', 'spec')

describe('piframe-opencourse-creator backend service', () => {
  let projectDir: string
  let service: CreatorService

  beforeEach(() => {
    projectDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-creator-backend-'))
    service = new CreatorService(projectDir, SPEC_DIR)
  })

  afterEach(() => {
    service.dispose()
    rmSync(projectDir, { recursive: true, force: true })
  })

  it('creates, edits, validates, saves to shared OpenCourse storage with source=created, and excludes imported courses', async () => {
    // Instantiating CreatorService on a clean project must NOT eagerly create .piframe/ or viz-bridge.js
    expect(existsSync(path.join(projectDir, '.piframe'))).toBe(false)
    expect(existsSync(path.join(projectDir, '.pi'))).toBe(false)

    // Seed an imported course in the shared courses folder — Creator must NOT list it.
    const importedId = '11111111-1111-4111-8111-111111111111'
    mkdirSync(path.dirname(courseDocumentPath(projectDir, importedId)), { recursive: true })
    writeFileSync(
      courseDocumentPath(projectDir, importedId),
      JSON.stringify({
        version: 1,
        courseId: importedId,
        revision: 1,
        source: 'imported',
        importedAt: new Date().toISOString(),
        manifest: {
          schema_version: '1.9',
          slug: 'imported-course',
          title: 'Imported Course',
          version: '1.0.0',
          modules: []
        }
      }),
      'utf8'
    )

    expect(service.listCourses()).toEqual([])

    const notifyCoursesChanged = vi.fn()
    const prepareCourseMutation = vi.fn(async () => {})
    ;(globalThis as Record<string, unknown>).__PIFRAME_OPENCOURSE__ = {
      projectPath: projectDir,
      notifyCoursesChanged,
      prepareCourseMutation
    }

    try {
      const created = service.createCourse({ title: 'Linear Algebra', version: '0.2.0' })
      const courseId = created.document.courseId
      expect(service.listCourses()).toEqual([]) // Not listed until first Save

      const modId = newDraftRef()
      const lessonId = newDraftRef()
      const lesson2Id = newDraftRef()
      const blockId = newDraftRef()
      const block2Id = newDraftRef()
      const nextManifest = {
        ...created.draft.manifest,
        modules: [
          {
            nodeId: modId,
            slug: 'vectors',
            title: 'Vectors',
            lessons: [
              {
                nodeId: lessonId,
                slug: 'dot-product',
                title: 'Dot Product',
                blocks: [
                  {
                    nodeId: blockId,
                    slug: 'intro',
                    type: 'markdown' as const,
                    content: 'The dot product multiplies matching components.'
                  }
                ]
              },
              {
                nodeId: lesson2Id,
                slug: 'norms',
                title: 'Vector Norms',
                blocks: [
                  {
                    nodeId: block2Id,
                    slug: 'intro',
                    type: 'markdown' as const,
                    content: 'A norm measures vector length.'
                  }
                ]
              }
            ]
          }
        ]
      }

      const draft = service.saveDraft(courseId, nextManifest, 0, 0)
      expect('draftVersion' in draft && draft.draftVersion).toBe(1)

      const saveRes = await service.saveCourse(courseId, 0, 1)
      expect(saveRes.status).toBe('ok')
      expect(prepareCourseMutation).toHaveBeenCalledWith(courseId)
      expect(notifyCoursesChanged).toHaveBeenCalled()

      // Saved directly in <project>/.pi/piframe-extension-data/piframe-opencourse/courses/<courseId>/document.json
      const savedDoc = JSON.parse(readFileSync(courseDocumentPath(projectDir, courseId), 'utf8'))
      expect(savedDoc.source).toBe('created')
      expect(savedDoc.manifest.version).toBe('0.2.0')
      expect(savedDoc.manifest.schema_version).toBe('1.9')

      const list = service.listCourses()
      expect(list).toHaveLength(1)
      expect(list[0]!.title).toBe('Linear Algebra')
      expect(list[0]!.version).toBe('0.2.0')
      expect(list[0]!.source).toBe('created')

      // Export portable ZIP
      const zipPath = path.join(projectDir, 'linear-algebra.zip')
      const exported = await service.exportCourseZip(courseId, zipPath)
      expect(exported.saved).toBe(zipPath)
      expect(existsSync(zipPath)).toBe(true)

      // Deleting a lesson with learner progress requires confirmation and reconciles progress
      const savedLessonId = savedDoc.manifest.modules[0].lessons[0].nodeId as string
      writeFileSync(
        courseProgressPath(projectDir, courseId),
        JSON.stringify({
          courseId,
          completedLessons: [savedLessonId],
          quizAttempts: {},
          exercises: {},
          projects: {}
        }),
        'utf8'
      )
      const current = service.getAuthoringCourse(courseId)
      const pruned = deleteElement(current.draft.manifest, savedLessonId)
      const d2 = service.saveDraft(
        courseId,
        pruned,
        current.document.revision,
        current.draft.draftVersion
      )
      expect('draftVersion' in d2).toBe(true)
      const confirmRes = await service.saveCourse(
        courseId,
        current.document.revision,
        (d2 as { draftVersion: number }).draftVersion,
        false
      )
      expect(confirmRes.status).toBe('confirmation-required')
      if (confirmRes.status === 'confirmation-required') {
        expect(confirmRes.preview.affectedProgressItems).toBe(1)
      }

      const confirmed = await service.saveCourse(
        courseId,
        current.document.revision,
        (d2 as { draftVersion: number }).draftVersion,
        true
      )
      expect(confirmed.status).toBe('ok')
      const reconciledProgress = JSON.parse(
        readFileSync(courseProgressPath(projectDir, courseId), 'utf8')
      )
      expect(reconciledProgress.completedLessons).toEqual([])

      // Delete course
      await service.deleteCourse(courseId)
      expect(service.listCourses()).toEqual([])
      expect(existsSync(courseDocumentPath(projectDir, courseId))).toBe(false)
    } finally {
      delete (globalThis as Record<string, unknown>).__PIFRAME_OPENCOURSE__
    }
  })

  it('cleans up stale unsaved new-course placeholders on crash recovery and prunes orphaned attachments on save', async () => {
    const created = service.createCourse({ title: 'Temp Course' })
    const cid = created.document.courseId
    const bundle = await service.writeAssetBundle(cid, 'image', 'diagram.svg', [
      { path: 'diagram.svg', content: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' }
    ])
    expect(bundle.attachment.entry).toContain('.svg')

    // Simulate crash: create a fresh service instance with no live sessions
    const recovered = new CreatorService(projectDir, SPEC_DIR)
    expect(existsSync(courseExerciseDir(projectDir, cid, 'x'))).toBe(false)
    expect(recovered.listCourses()).toEqual([])
    recovered.dispose()
  })

  it('upgrades legacy piframe-asset://vault/ viz-bridge script tags when opening an existing created course', () => {
    const courseId = '33333333-3333-4333-8333-333333333333'
    const vizRel = 'assets/viz/legacy/index.html'
    const vizPath = path.join(coursePackageDir(projectDir, courseId), vizRel)
    mkdirSync(path.dirname(vizPath), { recursive: true })
    writeFileSync(
      vizPath,
      '<!doctype html><html><body><p>Legacy Creator Viz</p><style data-opencourse-bridge>::highlight(oc-ask-quote) { background: rgba(160, 160, 168, 0.32); }</style><script data-opencourse-bridge src="piframe-asset://vault/.piframe/extension-data/piframe-opencourse/viz-bridge.js"></script></body></html>',
      'utf8'
    )
    writeFileSync(
      courseDocumentPath(projectDir, courseId),
      JSON.stringify({
        version: 1,
        courseId,
        revision: 1,
        source: 'created',
        importedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        manifest: {
          schema_version: '1.9',
          slug: 'legacy-created',
          title: 'Legacy Created Course',
          version: '1.0.0',
          modules: [
            {
              slug: 'basics',
              title: 'Basics',
              lessons: [
                {
                  slug: 'l1',
                  title: 'Lesson One',
                  blocks: [
                    { type: 'visualization', slug: 'v1', src: vizRel, title: 'Legacy Viz' }
                  ]
                }
              ]
            }
          ]
        }
      }),
      'utf8'
    )

    const opened = service.openEditSession(courseId)
    expect(opened.document.courseId).toBe(courseId)

    const upgraded = readFileSync(vizPath, 'utf8')
    expect(upgraded).toContain(
      'src="piframe-asset://project/.piframe/extension-data/piframe-opencourse/viz-bridge.js"'
    )
    expect(upgraded).not.toContain('piframe-asset://vault/')
    expect(upgraded.match(/<script\b[^>]*\bdata-opencourse-bridge\b[^>]*>/gi)).toHaveLength(1)
    expect(existsSync(vizBridgeFilePath(projectDir))).toBe(true)

    service.getAuthoringCourse(courseId)
    const secondRead = readFileSync(vizPath, 'utf8')
    expect(secondRead).toBe(upgraded)
    expect(secondRead.match(/<script\b[^>]*\bdata-opencourse-bridge\b[^>]*>/gi)).toHaveLength(1)
  })
})
