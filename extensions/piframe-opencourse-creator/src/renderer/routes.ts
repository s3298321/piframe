export type CreatorScreen =
  | { name: 'library' }
  | { name: 'overview'; courseId: string }
  | {
      name: 'editor'
      courseId: string
      initialSelected?: string | null
      initialMode?: 'manual' | 'ai'
      from?: 'library' | 'overview'
    }

export function sameScreen(a: CreatorScreen, b: CreatorScreen): boolean {
  if (a.name !== b.name) return false
  if (a.name === 'library') return true
  if (a.name === 'overview' && b.name === 'overview') return a.courseId === b.courseId
  if (a.name === 'editor' && b.name === 'editor') {
    return a.courseId === b.courseId && (a.from ?? 'overview') === (b.from ?? 'overview')
  }
  return false
}
