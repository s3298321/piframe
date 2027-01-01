import type { Screen } from './routes'

export type CoursesScreen = Extract<
  Screen,
  { name: 'library' | 'course' | 'lesson' | 'notebook' | 'project' }
>

export type DocumentsScreen = Extract<
  Screen,
  { name: 'documents' | 'documentOverview' | 'document' }
>

export interface PersistedNavState {
  activeSection: 'courses' | 'documents'
  coursesScreen: CoursesScreen
  documentsScreen: DocumentsScreen
}

const DEFAULT_NAV_STATE: PersistedNavState = {
  activeSection: 'courses',
  coursesScreen: { name: 'library' },
  documentsScreen: { name: 'documents' }
}

function navKey(projectPath: string): string {
  return `piframe-opencourse:nav:${projectPath}`
}

function viewKey(projectPath: string, routeKey: string): string {
  return `piframe-opencourse:view:${projectPath}:${routeKey}`
}

export function isCoursesScreen(screen: Screen): screen is CoursesScreen {
  return (
    screen.name === 'library' ||
    screen.name === 'course' ||
    screen.name === 'lesson' ||
    screen.name === 'notebook' ||
    screen.name === 'project'
  )
}

export function isDocumentsScreen(screen: Screen): screen is DocumentsScreen {
  return (
    screen.name === 'documents' ||
    screen.name === 'documentOverview' ||
    screen.name === 'document'
  )
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function parseCoursesScreen(raw: unknown): CoursesScreen {
  if (!raw || typeof raw !== 'object') return { name: 'library' }
  const obj = raw as Record<string, unknown>
  switch (obj.name) {
    case 'library':
      return { name: 'library' }
    case 'course':
      return isNonEmptyString(obj.courseId) ? { name: 'course', courseId: obj.courseId } : { name: 'library' }
    case 'lesson':
      return isNonEmptyString(obj.courseId) &&
        isNonEmptyString(obj.moduleId) &&
        isNonEmptyString(obj.lessonId)
        ? {
            name: 'lesson',
            courseId: obj.courseId,
            moduleId: obj.moduleId,
            lessonId: obj.lessonId
          }
        : { name: 'library' }
    case 'notebook':
      return isNonEmptyString(obj.courseId) ? { name: 'notebook', courseId: obj.courseId } : { name: 'library' }
    case 'project':
      return isNonEmptyString(obj.courseId) && isNonEmptyString(obj.moduleId)
        ? { name: 'project', courseId: obj.courseId, moduleId: obj.moduleId }
        : { name: 'library' }
    default:
      return { name: 'library' }
  }
}

function parseDocumentsScreen(raw: unknown): DocumentsScreen {
  if (!raw || typeof raw !== 'object') return { name: 'documents' }
  const obj = raw as Record<string, unknown>
  switch (obj.name) {
    case 'documents':
      return { name: 'documents' }
    case 'documentOverview':
      return isNonEmptyString(obj.documentId)
        ? { name: 'documentOverview', documentId: obj.documentId }
        : { name: 'documents' }
    case 'document':
      return isNonEmptyString(obj.documentId)
        ? { name: 'document', documentId: obj.documentId }
        : { name: 'documents' }
    default:
      return { name: 'documents' }
  }
}

export function loadNavState(projectPath: string): PersistedNavState {
  if (!projectPath || typeof window === 'undefined') return DEFAULT_NAV_STATE
  try {
    const raw = window.localStorage.getItem(navKey(projectPath))
    if (!raw) return DEFAULT_NAV_STATE
    const parsed = JSON.parse(raw) as Record<string, unknown>
    return {
      activeSection: parsed.activeSection === 'documents' ? 'documents' : 'courses',
      coursesScreen: parseCoursesScreen(parsed.coursesScreen),
      documentsScreen: parseDocumentsScreen(parsed.documentsScreen)
    }
  } catch {
    return DEFAULT_NAV_STATE
  }
}

export function saveNavState(projectPath: string, state: PersistedNavState): void {
  if (!projectPath || typeof window === 'undefined') return
  try {
    const sanitizedDocs: DocumentsScreen =
      state.documentsScreen.name === 'document'
        ? { name: 'document', documentId: state.documentsScreen.documentId }
        : state.documentsScreen
    window.localStorage.setItem(
      navKey(projectPath),
      JSON.stringify({
        activeSection: state.activeSection,
        coursesScreen: state.coursesScreen,
        documentsScreen: sanitizedDocs
      })
    )
  } catch {
    // Storage quota or sandbox restriction; non-fatal.
  }
}

export function loadViewState<T extends Record<string, unknown>>(
  projectPath: string | undefined,
  routeKey: string
): Partial<T> {
  if (!projectPath || typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(viewKey(projectPath, routeKey))
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Partial<T>) : {}
  } catch {
    return {}
  }
}

export function saveViewState<T extends Record<string, unknown>>(
  projectPath: string | undefined,
  routeKey: string,
  patch: Partial<T>
): void {
  if (!projectPath || typeof window === 'undefined') return
  try {
    const key = viewKey(projectPath, routeKey)
    const existing = loadViewState<T>(projectPath, routeKey)
    window.localStorage.setItem(key, JSON.stringify({ ...existing, ...patch }))
  } catch {
    // Non-fatal.
  }
}

export function sameScreen(a: Screen, b: Screen): boolean {
  if (a.name !== b.name) return false
  switch (a.name) {
    case 'library':
    case 'documents':
      return true
    case 'course':
    case 'notebook':
      return b.name === a.name && a.courseId === b.courseId
    case 'lesson':
      return (
        b.name === 'lesson' &&
        a.courseId === b.courseId &&
        a.moduleId === b.moduleId &&
        a.lessonId === b.lessonId
      )
    case 'project':
      return b.name === 'project' && a.courseId === b.courseId && a.moduleId === b.moduleId
    case 'documentOverview':
      return b.name === 'documentOverview' && a.documentId === b.documentId
    case 'document':
      return (
        b.name === 'document' &&
        a.documentId === b.documentId &&
        a.initialPage === b.initialPage
      )
    case 'review':
      return b.name === 'review' && a.session === b.session
  }
}

export function isElementActive(el: Element | null): boolean {
  if (!el || !el.isConnected) return false
  return !el.closest(
    '[inert], [aria-hidden="true"], .oc-space-host[data-active="false"], .piframe-space-host[data-active="false"]'
  )
}
