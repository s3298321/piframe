import type {
  Block,
  Course,
  CourseItemRef,
  CourseManifest,
  CourseSource,
  CourseView,
  LearnerLesson,
  Lesson,
  LessonRef,
  ProjectModule
} from '../shared/types'
import { learningManifest, UUID } from './course-document'

export type AssetResolver = (relPath: string) => string

export function referencedAssets(manifest: CourseManifest): string[] {
  const out: string[] = []
  if (manifest.cover_image) out.push(manifest.cover_image)
  for (const mod of manifest.modules) {
    if (mod.type === 'project') continue
    for (const lesson of mod.lessons) {
      for (const card of lesson.flashcards ?? []) if (card.image) out.push(card.image.src)
      for (const block of lesson.blocks) {
        if (block.type === 'image' || block.type === 'video' || block.type === 'visualization') {
          out.push(block.src)
        }
        if (block.type === 'video' && block.poster) out.push(block.poster)
      }
    }
  }
  return out
}

export function resolveBlockAssets(block: Block, resolve: AssetResolver): Block {
  switch (block.type) {
    case 'image':
      return { ...block, src: resolve(block.src) }
    case 'video':
      return {
        ...block,
        src: resolve(block.src),
        ...(block.poster ? { poster: resolve(block.poster) } : {})
      }
    case 'visualization':
      return { ...block, src: resolve(block.src) }
    default:
      return block
  }
}

export function flattenLessons(manifest: CourseManifest): LessonRef[] {
  const out: LessonRef[] = []
  for (const mod of manifest.modules) {
    if (mod.type === 'project') continue
    for (const lesson of mod.lessons) {
      out.push({
        moduleId: mod.slug,
        moduleTitle: mod.title,
        lessonId: lesson.slug,
        title: lesson.title,
        index: out.length
      })
    }
  }
  return out
}

export function flattenItems(manifest: CourseManifest): CourseItemRef[] {
  const items: CourseItemRef[] = []
  for (const mod of manifest.modules) {
    if (mod.type === 'project') {
      items.push({ kind: 'project', moduleId: mod.slug, title: mod.title, index: items.length })
    } else {
      for (const lesson of mod.lessons) {
        items.push({
          kind: 'lesson',
          moduleId: mod.slug,
          moduleTitle: mod.title,
          lessonId: lesson.slug,
          title: lesson.title,
          index: items.length
        })
      }
    }
  }
  return items
}

export function lessonKey(moduleId: string, lessonId: string): string {
  return UUID.test(lessonId) ? lessonId : `${moduleId}/${lessonId}`
}

export function declaresNotebook(course: Pick<CourseManifest, 'notebook' | 'modules'>): boolean {
  if (course.notebook) return true
  return course.modules.some(
    (mod) =>
      mod.type !== 'project' &&
      mod.lessons.some((lesson) => lesson.blocks.some((block) => block.type === 'python-cell'))
  )
}

export function buildCourse(
  rawManifest: CourseManifest,
  root: string,
  resolve: AssetResolver,
  courseId: string,
  revision = 1,
  notebookExistsOnDisk = false,
  source: CourseSource = 'imported'
): Course {
  const manifest = learningManifest(rawManifest)
  const flatLessons = flattenLessons(manifest)
  const quizIds: string[] = []
  const exerciseIds: string[] = []
  let totalMinutes = 0
  let hasPythonCell = false

  const modules = manifest.modules.map((mod) => {
    if (mod.type === 'project') {
      totalMinutes += mod.project.estimated_minutes ?? 0
      return mod
    }
    return {
      ...mod,
      lessons: mod.lessons.map((lesson) => {
        totalMinutes += lesson.estimated_minutes ?? 0
        for (const block of lesson.blocks) {
          if (block.type === 'quiz') quizIds.push(block.id)
          if (block.type === 'exercise') exerciseIds.push(block.id)
          if (block.type === 'python-cell') hasPythonCell = true
        }
        return {
          ...lesson,
          flashcards: lesson.flashcards?.map((card) => ({
            ...card,
            ...(card.image ? { image: { ...card.image, src: resolve(card.image.src) } } : {})
          })),
          blocks: lesson.blocks.map((b) => resolveBlockAssets(b, resolve))
        } satisfies Lesson
      })
    }
  })

  const hasNotebook = Boolean(manifest.notebook) || hasPythonCell || notebookExistsOnDisk
  const hasPythonContent = hasNotebook || exerciseIds.length > 0

  return {
    ...manifest,
    courseId,
    revision,
    source,
    modules,
    root,
    coverUrl: manifest.cover_image ? resolve(manifest.cover_image) : undefined,
    flatLessons,
    flatItems: flattenItems(manifest),
    totalMinutes,
    quizIds,
    exerciseIds,
    hasNotebook,
    hasPythonContent
  }
}

/** Strips quiz answers/explanations, exercise solutions/tests/expected_output, and flashcard answers. */
export function stripBlockForRenderer(block: Block): Block {
  if (block.type === 'quiz') {
    return {
      ...block,
      ...(block.options
        ? { options: block.options.map((opt) => ({ ...opt, correct: false })) }
        : {}),
      answers: undefined,
      explanation: undefined
    }
  }
  if (block.type === 'exercise') {
    return {
      ...block,
      solution: undefined,
      tests: undefined,
      expected_output: undefined
    }
  }
  return block
}

export function toCourseView(course: Course): CourseView {
  const { root: _root, modules, ...rest } = course
  return {
    ...rest,
    modules: modules.map((mod) => {
      if (mod.type === 'project') return mod
      return {
        ...mod,
        lessons: mod.lessons.map((lesson): LearnerLesson => ({
          ...lesson,
          blocks: lesson.blocks.map(stripBlockForRenderer),
          flashcards: lesson.flashcards?.map(({ answer: _ans, ...card }) => card)
        }))
      }
    })
  }
}

export function findLesson(
  course: CourseView | Course,
  moduleId: string,
  lessonId: string
): { module: CourseView['modules'][number]; lesson: LearnerLesson; ref: LessonRef } | undefined {
  const mod = course.modules.find(
    (m) =>
      m.type !== 'project' &&
      (UUID.test(lessonId) ? m.lessons.some((l) => l.slug === lessonId) : m.slug === moduleId)
  )
  if (!mod || mod.type === 'project') return undefined
  const lesson = mod.lessons.find((l) => l.slug === lessonId)
  const ref = course.flatLessons.find((r) => r.moduleId === mod.slug && r.lessonId === lessonId)
  if (!lesson || !ref) return undefined
  return { module: mod, lesson, ref }
}

export function findProject(course: CourseView | Course, moduleId: string): ProjectModule | undefined {
  for (const m of course.modules) {
    if (m.type === 'project' && m.slug === moduleId) return m
  }
  return undefined
}

export function itemSiblings(
  course: CourseView | Course,
  moduleId: string,
  lessonId?: string
): { prev?: CourseItemRef; next?: CourseItemRef } {
  const index = course.flatItems.findIndex(
    (i) =>
      i.moduleId === moduleId &&
      (i.kind === 'project' ? lessonId === undefined : i.lessonId === lessonId)
  )
  return index < 0 ? {} : { prev: course.flatItems[index - 1], next: course.flatItems[index + 1] }
}
