import type { Course, CourseProgress } from '../../shared/types'
import { lessonKey } from '../manifest'
import { lessonContextText, projectContextText } from './context'

export interface CourseSectionEntry {
  moduleId: string
  lessonId: string | null
  kind: 'lesson' | 'project'
  title: string
  completed: boolean
  blockCount?: number
  estimatedMinutes?: number
}

export interface CourseSectionRecord extends CourseSectionEntry {
  text: () => string
}

export function buildCourseSections(
  course: Course,
  progress?: CourseProgress | null
): CourseSectionRecord[] {
  const completedLessons = new Set(progress?.completedLessons ?? [])
  return course.modules.flatMap<CourseSectionRecord>((mod) =>
    mod.type === 'project'
      ? [
          {
            moduleId: mod.slug,
            lessonId: null,
            kind: 'project',
            title: mod.title,
            completed: Boolean(progress?.projects?.[mod.slug]?.completedAt),
            estimatedMinutes: mod.project.estimated_minutes,
            text: () => projectContextText(course.title, mod)
          }
        ]
      : mod.lessons.map((lesson) => ({
          moduleId: mod.slug,
          lessonId: lesson.slug,
          kind: 'lesson',
          title: `${mod.title} / ${lesson.title}`,
          completed: completedLessons.has(lessonKey(mod.slug, lesson.slug)),
          blockCount: lesson.blocks.length,
          estimatedMinutes: lesson.estimated_minutes,
          text: () =>
            lessonContextText(course.title, mod.title, lesson, course.subject, Number.MAX_SAFE_INTEGER)
        }))
  )
}

export function listCourseSections(
  course: Course,
  progress: CourseProgress | null,
  cursor = 0,
  limit = 30
): { sections: CourseSectionEntry[]; total: number; nextCursor: number | null } {
  const all = buildCourseSections(course, progress)
  const slice = all.slice(cursor, cursor + limit).map(({ text: _text, ...entry }) => entry)
  return {
    sections: slice,
    total: all.length,
    nextCursor: cursor + slice.length < all.length ? cursor + slice.length : null
  }
}

export function searchCourseSections(
  course: Course,
  progress: CourseProgress | null,
  query: string,
  cursor = 0,
  limit = 8
): {
  hits: Array<{ moduleId: string; lessonId: string | null; title: string; excerpt: string }>
  nextCursor: number | null
} {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return { hits: [], nextCursor: null }
  const all = buildCourseSections(course, progress)
  const matches = all.flatMap((section) => {
    const text = section.text()
    const lower = text.toLocaleLowerCase()
    if (!words.every((w) => lower.includes(w))) return []
    const idx = lower.indexOf(words[0]!)
    const start = Math.max(0, idx - 160)
    return [{ section, excerpt: text.slice(start, start + 600) }]
  })
  const hits = matches.slice(cursor, cursor + limit).map(({ section, excerpt }) => ({
    moduleId: section.moduleId,
    lessonId: section.lessonId,
    title: section.title,
    excerpt
  }))
  return {
    hits,
    nextCursor: cursor + hits.length < matches.length ? cursor + hits.length : null
  }
}

export function readCourseSectionChunk(
  course: Course,
  progress: CourseProgress | null,
  moduleId: string,
  lessonId: string | null,
  offset = 0,
  chunkSize = 7_000
): { title: string; text: string; nextOffset: number | null } {
  const all = buildCourseSections(course, progress)
  const section = all.find(
    (item) => item.moduleId === moduleId && item.lessonId === (lessonId ?? null)
  )
  if (!section) {
    throw new Error('That section is not in this course.')
  }
  const full = section.text()
  const safeOffset = Math.max(0, Math.floor(offset))
  const text = full.slice(safeOffset, safeOffset + chunkSize)
  return {
    title: section.title,
    text,
    nextOffset: safeOffset + text.length < full.length ? safeOffset + text.length : null
  }
}
