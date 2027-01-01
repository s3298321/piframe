import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { authoringManifest, parseAuthoringManifest } from '../src/core/authoring-document'
import {
  courseNodes,
  CURRENT_SCHEMA_VERSION,
  currentFormat,
  emptyManifest,
  materializeDraft,
  newDraftRef,
  portableManifest,
  reconcileProgress,
  UUID,
  validateIdentities
} from '../src/core/course-document'
import {
  copyElement,
  deleteElement,
  insertLessonBlock,
  locateElement,
  moveLessonBlock,
  reorderElement
} from '../src/core/course-editor'
import { validateManifest } from '../src/core/schema'
import { compareVersions, DEFAULT_COURSE_VERSION, isVersion } from '../src/core/semver'
import { injectVizBridge } from '../src/core/vizbridge'
import type { CourseManifest, CourseProgress } from '../src/shared/types'

describe('piframe-opencourse-creator core logic', () => {
  it('validates strict three-part SemVer versions and compares them accurately', () => {
    expect(DEFAULT_COURSE_VERSION).toBe('0.1.0')
    expect(isVersion('0.1.0')).toBe(true)
    expect(isVersion('1.2.3')).toBe(true)
    expect(isVersion('1.0')).toBe(false)
    expect(isVersion('1.0.0-beta.1')).toBe(false)
    expect(isVersion('v1.0.0')).toBe(false)
    expect(compareVersions('0.1.0', '0.2.0')).toBeLessThan(0)
    expect(compareVersions('1.10.0', '1.2.0')).toBeGreaterThan(0)
    expect(compareVersions('2.0.0', '2.0.0')).toBe(0)
  })

  it('materializes draft refs into UUIDs, strips identities for export, and validates schema v1.9', () => {
    const modId = newDraftRef()
    const lessonId = newDraftRef()
    const draft: CourseManifest = {
      ...emptyManifest(),
      title: 'Intro to Calculus',
      slug: 'intro-calculus',
      version: '1.0.0',
      notebook: {},
      modules: [
        {
          nodeId: modId,
          slug: 'limits',
          title: 'Limits',
          lessons: [
            {
              nodeId: lessonId,
              slug: 'what-is-a-limit',
              title: 'What is a limit?',
              blocks: []
            }
          ]
        }
      ]
    }

    const withMd = insertLessonBlock(draft, lessonId, 'markdown', 0, newDraftRef)
    const withLatex = insertLessonBlock(withMd.manifest, lessonId, 'latex', 1, newDraftRef)
    const withPy = insertLessonBlock(withLatex.manifest, lessonId, 'python-cell', 2, newDraftRef)
    const lesson = withPy.manifest.modules[0]!.lessons![0]!
    if (lesson.blocks[0]?.type === 'markdown') {
      lesson.blocks[0].content = 'A limit describes the value a function approaches.'
    }
    if (lesson.blocks[2]?.type === 'python-cell') {
      lesson.blocks[2].content = 'print(1 + 1)'
    }

    expect(validateIdentities(withPy.manifest, null, true)).toEqual([])

    const { manifest: materialized, nodeRefMap } = materializeDraft(withPy.manifest, randomUUID)
    expect(UUID.test(nodeRefMap[modId]!)).toBe(true)
    expect(UUID.test(nodeRefMap[lessonId]!)).toBe(true)
    expect(validateIdentities(materialized, null, false)).toEqual([])

    const portable = currentFormat(portableManifest(materialized))
    expect(portable.schema_version).toBe(CURRENT_SCHEMA_VERSION)
    expect(validateManifest(portable)).toEqual([])
    expect((portable.modules[0] as { nodeId?: string }).nodeId).toBeUndefined()
  })

  it('supports editor mutations: reorder, move block, duplicate, delete, and authoring ref preservation', () => {
    const m1 = newDraftRef()
    const l1 = newDraftRef()
    let manifest: CourseManifest = {
      ...emptyManifest(),
      modules: [{ nodeId: m1, slug: 'm1', title: 'Module 1', lessons: [{ nodeId: l1, slug: 'l1', title: 'Lesson 1', blocks: [] }] }]
    }
    const b1 = insertLessonBlock(manifest, l1, 'markdown', 0, newDraftRef)
    const b2 = insertLessonBlock(b1.manifest, l1, 'latex', 1, newDraftRef)
    manifest = b2.manifest

    manifest = moveLessonBlock(manifest, l1, b2.id!, 0)
    expect(manifest.modules[0]!.lessons![0]!.blocks[0]!.type).toBe('latex')

    const dup = copyElement(manifest, b2.id!, newDraftRef)
    expect(dup.manifest.modules[0]!.lessons![0]!.blocks).toHaveLength(3)
    expect(dup.id).not.toBe(b2.id)

    manifest = reorderElement(dup.manifest, dup.id, 1)
    expect(locateElement(manifest, dup.id)?.index).toBe(2)

    const authored = authoringManifest(manifest)
    const reparsed = parseAuthoringManifest(authored, manifest)
    expect(courseNodes(reparsed).map((n) => n.id)).toEqual(courseNodes(manifest).map((n) => n.id))

    const deleted = deleteElement(manifest, dup.id)
    expect(locateElement(deleted, dup.id)).toBeUndefined()
  })

  it('reconciles learner progress when deleted lessons/exercises are saved', () => {
    const m1 = randomUUID()
    const l1 = randomUUID()
    const l2 = randomUUID()
    const before: CourseManifest = {
      ...emptyManifest(),
      modules: [
        {
          nodeId: m1,
          slug: 'm1',
          title: 'M1',
          lessons: [
            { nodeId: l1, slug: 'l1', title: 'L1', blocks: [] },
            { nodeId: l2, slug: 'l2', title: 'L2', blocks: [] }
          ]
        }
      ]
    }
    const after = deleteElement(before, l1)
    const progress: CourseProgress = {
      courseId: 'c1',
      completedLessons: [l1, l2],
      lastLesson: { moduleId: m1, lessonId: l1 },
      lastItem: { kind: 'lesson', moduleId: m1, lessonId: l1 },
      quizAttempts: {},
      exercises: {},
      projects: {}
    }
    const reconciled = reconcileProgress(progress, before, after)
    expect(reconciled.completedLessons).toEqual([l2])
    expect(reconciled.lastLesson).toBeUndefined()
    expect(reconciled.lastItem).toBeUndefined()
  })

  it('upgrades legacy piframe-asset://vault viz-bridge script src to project without duplicating tags', () => {
    const legacy =
      '<html><body><div>viz</div><style data-opencourse-bridge>::highlight(oc-ask-quote) { background: rgba(160, 160, 168, 0.32); }</style><script data-opencourse-bridge src="piframe-asset://vault/.piframe/extension-data/piframe-opencourse/viz-bridge.js"></script></body></html>'
    const upgraded = injectVizBridge(legacy)
    expect(upgraded).toContain(
      'src="piframe-asset://project/.piframe/extension-data/piframe-opencourse/viz-bridge.js"'
    )
    expect(upgraded).not.toContain('piframe-asset://vault/')
    expect(upgraded.match(/<script\b[^>]*data-opencourse-bridge\b/gi)).toHaveLength(1)
  })
})
