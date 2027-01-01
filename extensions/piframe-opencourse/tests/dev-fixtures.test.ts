import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { visitNodes } from '../src/core/course-document'
import { validateManifest } from '../src/core/schema'
import { CourseService } from '../src/main/course-service'
import { DocumentService } from '../src/main/document-service'
import { ReviewService } from '../src/main/review-service'
import type { CourseDocument } from '../src/shared/types'

const FIXTURE_PROJECT = path.resolve(import.meta.dirname, '../dev-fixtures/project')

const tempDirs: string[] = []
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('piframe-opencourse dev-fixtures', () => {
  it('provides a schema-valid course with progress, review flashcards, and visualization asset', () => {
    expect(existsSync(FIXTURE_PROJECT)).toBe(true)
    const project = mkdtempSync(path.join(tmpdir(), 'piframe-oc-fix-'))
    tempDirs.push(project)
    cpSync(FIXTURE_PROJECT, project, { recursive: true })

    const courseId = '10000001-0000-4000-8000-000000000001'
    const docPath = path.join(
      project,
      `.pi/piframe-extension-data/piframe-opencourse/courses/${courseId}/document.json`
    )
    const doc = JSON.parse(readFileSync(docPath, 'utf8')) as CourseDocument
    const portable = structuredClone(doc.manifest)
    visitNodes(portable, (node) => {
      delete node.nodeId
    })
    expect(validateManifest(portable)).toEqual([])

    const courseService = new CourseService(project)
    const courses = courseService.listCourses()
    expect(courses.some((c) => c.courseId === courseId && c.slug === 'intro-local')).toBe(
      true
    )

    const full = courseService.getFullCourse(courseId)
    expect(full).not.toBeNull()
    expect(full!.modules).toHaveLength(2)
    expect(full!.quizIds.length).toBeGreaterThanOrEqual(2)
    expect(full!.exerciseIds.length).toBeGreaterThanOrEqual(1)
    expect(full!.hasPythonContent).toBe(true)

    const allBlocks = full!.modules.flatMap((m) =>
      m.type === 'project' ? [] : m.lessons.flatMap((l) => l.blocks)
    )
    expect(allBlocks.some((b) => b.type === 'latex')).toBe(true)
    expect(allBlocks.some((b) => b.type === 'visualization')).toBe(true)
    expect(allBlocks.some((b) => b.type === 'python-cell')).toBe(true)
    expect(allBlocks.some((b) => b.type === 'exercise')).toBe(true)

    const progress = courseService.getProgress(courseId)
    expect(progress.completedLessons.length).toBeGreaterThanOrEqual(1)

    const docService = new DocumentService({
      projectPath: project,
      workerScriptPath: path.resolve(import.meta.dirname, '../dist/piframe/document-worker.mjs')
    })
    const reviewService = new ReviewService({
      projectPath: project,
      courses: courseService,
      documents: docService
    })
    const summary = reviewService.getSummary({ kind: 'course', id: courseId })
    expect(summary.defaultCount).toBeGreaterThanOrEqual(2)
    expect(summary.personalCount).toBeGreaterThanOrEqual(1)
    expect(summary.eligible).toBeGreaterThanOrEqual(2)
  })
})
