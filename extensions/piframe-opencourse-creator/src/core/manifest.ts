import type {
  CourseItemRef,
  CourseManifest,
  CourseSource,
  CreatorCourseOverview,
  LessonRef
} from '../shared/types'

export type AssetResolver = (relPath: string) => string

export function referencedAssets(manifest: CourseManifest): string[] {
  const out: string[] = []
  if (manifest.cover_image) out.push(manifest.cover_image)
  for (const mod of manifest.modules) {
    if (mod.type === 'project') continue
    for (const lesson of mod.lessons) {
      for (const card of lesson.flashcards ?? []) if (card.image?.src) out.push(card.image.src)
      for (const block of lesson.blocks) {
        if (block.type === 'image' || block.type === 'video' || block.type === 'visualization') {
          if (block.src) out.push(block.src)
        }
        if (block.type === 'video' && block.poster) out.push(block.poster)
      }
    }
  }
  return out
}

export function flattenLessons(manifest: CourseManifest): LessonRef[] {
  const out: LessonRef[] = []
  for (const mod of manifest.modules) {
    if (mod.type === 'project') continue
    for (const lesson of mod.lessons) {
      out.push({
        moduleId: mod.nodeId ?? mod.slug,
        moduleTitle: mod.title,
        lessonId: lesson.nodeId ?? lesson.slug,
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
      items.push({
        kind: 'project',
        moduleId: mod.nodeId ?? mod.slug,
        title: mod.title,
        index: items.length
      })
    } else {
      for (const lesson of mod.lessons) {
        items.push({
          kind: 'lesson',
          moduleId: mod.nodeId ?? mod.slug,
          moduleTitle: mod.title,
          lessonId: lesson.nodeId ?? lesson.slug,
          title: lesson.title,
          index: items.length
        })
      }
    }
  }
  return items
}

export function buildCreatorOverview(
  manifest: CourseManifest,
  resolve: AssetResolver,
  courseId: string,
  revision: number,
  source: CourseSource,
  options?: { hasUnsavedDraft?: boolean; updatedAt?: string }
): CreatorCourseOverview {
  const flatLessons = flattenLessons(manifest)
  const flatItems = flattenItems(manifest)
  let totalMinutes = 0
  let flashcardCount = 0
  let hasPythonCell = false
  let hasExercise = false

  for (const mod of manifest.modules) {
    if (mod.type === 'project') {
      totalMinutes += mod.project.estimated_minutes ?? 0
    } else {
      for (const lesson of mod.lessons) {
        totalMinutes += lesson.estimated_minutes ?? 0
        flashcardCount += lesson.flashcards?.length ?? 0
        for (const block of lesson.blocks) {
          if (block.type === 'python-cell') hasPythonCell = true
          if (block.type === 'exercise') hasExercise = true
        }
      }
    }
  }

  const hasNotebook = Boolean(manifest.notebook) || hasPythonCell
  const hasPythonContent = hasNotebook || hasExercise

  return {
    ...manifest,
    courseId,
    revision,
    source,
    coverUrl: manifest.cover_image ? resolve(manifest.cover_image) : undefined,
    flatLessons,
    flatItems,
    totalMinutes,
    lessonCount: flatLessons.length,
    projectCount: flatItems.length - flatLessons.length,
    flashcardCount,
    hasNotebook,
    hasPythonContent,
    ...(options?.hasUnsavedDraft ? { hasUnsavedDraft: true } : {}),
    ...(options?.updatedAt ? { updatedAt: options.updatedAt } : {})
  }
}
