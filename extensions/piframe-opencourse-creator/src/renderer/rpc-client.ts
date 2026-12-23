import {
  EVENT_COURSES_CHANGED,
  EVENT_DRAFT_CHANGED,
  EVENT_OPEN_COURSE,
  EVENT_RUN_STATE_CHANGED,
  type ActiveCreatorView,
  type AttachmentKind,
  type AttachmentUpload,
  type AuthoringCourse,
  type CourseDraft,
  type CourseManifest,
  type CreatorCourseOverview,
  type CreatorCourseSummary,
  type ExportZipResult,
  type ExtensionRpcApi,
  type SaveCourseResult,
  type SavePreview
} from '../shared/types'

export interface CreatorClient {
  listCourses: () => Promise<CreatorCourseSummary[]>
  getCourse: (courseId: string) => Promise<CreatorCourseOverview | null>
  createCourse: (initial?: Partial<CourseManifest>) => Promise<AuthoringCourse>
  deleteCourse: (courseId: string) => Promise<void>
  exportCourseZip: (courseId: string) => Promise<ExportZipResult>

  openEditSession: (courseId: string) => Promise<AuthoringCourse>
  getAuthoringCourse: (courseId: string) => Promise<AuthoringCourse>
  saveDraft: (
    courseId: string,
    manifest: CourseManifest,
    baseRevision: number,
    expectedDraftVersion: number
  ) => Promise<CourseDraft | { status: 'conflict' }>
  previewSave: (courseId: string) => Promise<SavePreview>
  saveCourse: (
    courseId: string,
    revision: number,
    draftVersion: number,
    confirmDeletion?: boolean
  ) => Promise<SaveCourseResult>
  discardDraft: (courseId: string) => Promise<{ removed: boolean }>
  uploadAttachment: (
    courseId: string,
    kind: AttachmentKind,
    folder?: boolean
  ) => Promise<AttachmentUpload | null>
  uploadAttachmentBytes: (
    courseId: string,
    kind: AttachmentKind,
    files: Array<{ name: string; bytes: Uint8Array }>
  ) => Promise<AttachmentUpload>
  resolveAsset: (courseId: string, relPath: string) => Promise<string>

  setActiveView: (view: ActiveCreatorView) => Promise<void>

  onCoursesChanged: (handler: () => void) => () => void
  onDraftChanged: (
    handler: (
      courseId: string,
      course: AuthoringCourse,
      nodeRefMap?: Record<string, string>
    ) => void
  ) => () => void
  onRunStateChanged: (handler: (courseId: string, editing: boolean) => void) => () => void
  onOpenCourse: (handler: (courseId: string) => void) => () => void
}

export function createCreatorClient(rpc: ExtensionRpcApi): CreatorClient {
  return {
    listCourses: () => rpc.call<CreatorCourseSummary[]>('courses.list'),
    getCourse: (courseId) => rpc.call<CreatorCourseOverview | null>('courses.get', { courseId }),
    createCourse: (initial) => rpc.call<AuthoringCourse>('courses.create', { initial }),
    deleteCourse: async (courseId) => {
      await rpc.call('courses.delete', { courseId })
    },
    exportCourseZip: (courseId) => rpc.call<ExportZipResult>('courses.exportZip', { courseId }),

    openEditSession: (courseId) => rpc.call<AuthoringCourse>('editor.open', { courseId }),
    getAuthoringCourse: (courseId) => rpc.call<AuthoringCourse>('editor.get', { courseId }),
    saveDraft: (courseId, manifest, baseRevision, expectedDraftVersion) =>
      rpc.call<CourseDraft | { status: 'conflict' }>('editor.saveDraft', {
        courseId,
        manifest,
        baseRevision,
        draftVersion: expectedDraftVersion
      }),
    previewSave: (courseId) => rpc.call<SavePreview>('editor.previewSave', { courseId }),
    saveCourse: (courseId, revision, draftVersion, confirmDeletion = false) =>
      rpc.call<SaveCourseResult>('editor.save', {
        courseId,
        revision,
        draftVersion,
        confirmDeletion
      }),
    discardDraft: (courseId) => rpc.call<{ removed: boolean }>('editor.discard', { courseId }),
    uploadAttachment: (courseId, kind, folder = false) =>
      rpc.call<AttachmentUpload | null>('editor.uploadAttachment', { courseId, kind, folder }),
    uploadAttachmentBytes: (courseId, kind, files) =>
      rpc.call<AttachmentUpload>('editor.uploadAttachmentBytes', { courseId, kind, files }),
    resolveAsset: (courseId, relPath) =>
      rpc.call<string>('editor.resolveAsset', { courseId, path: relPath }),

    setActiveView: async (view) => {
      await rpc.call('context.setActiveView', view)
    },

    onCoursesChanged: (handler) =>
      rpc.onEvent((e) => {
        if (e.event === EVENT_COURSES_CHANGED) handler()
      }),
    onDraftChanged: (handler) =>
      rpc.onEvent((e) => {
        if (e.event === EVENT_DRAFT_CHANGED && e.payload && typeof e.payload === 'object') {
          const p = e.payload as {
            courseId: string
            course: AuthoringCourse
            nodeRefMap?: Record<string, string>
          }
          if (p.courseId && p.course) handler(p.courseId, p.course, p.nodeRefMap)
        }
      }),
    onRunStateChanged: (handler) =>
      rpc.onEvent((e) => {
        if (e.event === EVENT_RUN_STATE_CHANGED && e.payload && typeof e.payload === 'object') {
          const p = e.payload as { courseId: string; editing: boolean }
          if (p.courseId) handler(p.courseId, Boolean(p.editing))
        }
      }),
    onOpenCourse: (handler) =>
      rpc.onEvent((e) => {
        if (e.event === EVENT_OPEN_COURSE && e.payload && typeof e.payload === 'object') {
          const p = e.payload as { courseId: string }
          if (p.courseId) handler(p.courseId)
        }
      })
  }
}
