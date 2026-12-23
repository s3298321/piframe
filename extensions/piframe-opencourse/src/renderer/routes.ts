import type { CourseItemRef, ReviewSession, ReviewTarget } from '../shared/types'

export type Screen =
  | { name: 'library' }
  | { name: 'course'; courseId: string }
  | { name: 'lesson'; courseId: string; moduleId: string; lessonId: string }
  | { name: 'notebook'; courseId: string }
  | { name: 'project'; courseId: string; moduleId: string }
  | { name: 'documents' }
  | { name: 'documentOverview'; documentId: string }
  | { name: 'document'; documentId: string; initialPage?: number }
  | { name: 'review'; session: ReviewSession; from: Screen }

export function itemRoute(courseId: string, item: CourseItemRef): Screen {
  return item.kind === 'project'
    ? { name: 'project', courseId, moduleId: item.moduleId }
    : { name: 'lesson', courseId, moduleId: item.moduleId, lessonId: item.lessonId }
}

export function sectionOf(screen: Screen): 'courses' | 'documents' {
  switch (screen.name) {
    case 'documents':
    case 'documentOverview':
    case 'document':
      return 'documents'
    case 'review':
      return screen.session.target.kind === 'document' ? 'documents' : 'courses'
    default:
      return 'courses'
  }
}

export function targetBackScreen(target: ReviewTarget): Screen {
  return target.kind === 'document'
    ? { name: 'documentOverview', documentId: target.id }
    : { name: 'course', courseId: target.id }
}
