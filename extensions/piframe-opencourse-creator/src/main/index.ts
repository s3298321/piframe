/**
 * `piframe.main` backend entry for `piframe-opencourse-creator`.
 *
 * Registers RPC handlers for the Course Creator workspace and exposes the
 * `globalThis.__PIFRAME_OPENCOURSE_CREATOR__` bridge so Pi tools in `index.ts`
 * edit the live in-memory session with real-time preview updates.
 */
import path from 'node:path'
import {
  EVENT_COURSES_CHANGED,
  EVENT_DRAFT_CHANGED,
  EVENT_OPEN_COURSE,
  EVENT_RUN_STATE_CHANGED,
  type ActiveCreatorView,
  type AttachmentKind,
  type CourseManifest,
  type PiframeMainContext
} from '../shared/types'
import { logCreatorActivity } from '../shared/activity-log'
import { CreatorService } from './creator-service'

export interface OpenCourseCreatorHostBridge {
  projectPath: string
  getActiveView?: () => ActiveCreatorView
  runAuthoringTool: (
    toolName: string,
    rawArgs: unknown,
    signal?: AbortSignal
  ) => Promise<{ ok: true; result: unknown } | { ok: false; error: string }>
}

declare global {
  // eslint-disable-next-line no-var
  var __PIFRAME_OPENCOURSE_CREATOR__: OpenCourseCreatorHostBridge | undefined
}

function asRecord(params: unknown): Record<string, unknown> {
  if (typeof params === 'object' && params !== null && !Array.isArray(params)) {
    return params as Record<string, unknown>
  }
  return {}
}

function requireString(obj: Record<string, unknown>, field: string): string {
  const val = obj[field]
  if (typeof val !== 'string' || !val.trim()) {
    throw new Error(`Missing or invalid '${field}' parameter.`)
  }
  return val
}

function normalizeBytes(input: unknown): Uint8Array {
  if (input instanceof Uint8Array) return input
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  if (ArrayBuffer.isView(input)) {
    const view = input as ArrayBufferView
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
  }
  if (Array.isArray(input)) return Uint8Array.from(input as number[])
  throw new Error('Expected Uint8Array or ArrayBuffer payload.')
}

export function activate(ctx: PiframeMainContext): () => Promise<void> {
  const projectPath = ctx.projectPath
  if (!projectPath) {
    ctx.registerRpc('courses.list', () => [])
    return async () => {}
  }

  const specDir = path.join(ctx.extensionDir, 'resources', 'spec')

  const service = new CreatorService(projectPath, specDir, {
    onCoursesChanged: () => ctx.emit(EVENT_COURSES_CHANGED),
    onDraftChanged: (courseId, course, nodeRefMap) =>
      ctx.emit(EVENT_DRAFT_CHANGED, { courseId, course, ...(nodeRefMap ? { nodeRefMap } : {}) }),
    onRunStateChanged: (courseId, editing) =>
      ctx.emit(EVENT_RUN_STATE_CHANGED, { courseId, editing }),
    onOpenCourse: (courseId) => ctx.emit(EVENT_OPEN_COURSE, { courseId })
  })

  const bridge: OpenCourseCreatorHostBridge = {
    projectPath,
    getActiveView: () => service.getActiveView(),
    runAuthoringTool: (toolName, rawArgs, signal) =>
      service.runAuthoringTool(toolName, rawArgs, signal)
  }
  globalThis.__PIFRAME_OPENCOURSE_CREATOR__ = bridge

  // --- Context / Pi Awareness ---
  ctx.registerRpc('context.setActiveView', (params) => {
    const view = params as ActiveCreatorView
    if (view && typeof view === 'object' && typeof view.kind === 'string') {
      service.setActiveView(view)
    }
    return { ok: true }
  })

  const courseTitle = (courseId: string): string => {
    try {
      const authoring = service.getAuthoringCourse(courseId)
      if (authoring.draft.manifest.title) return authoring.draft.manifest.title
    } catch {
      // fall through
    }
    return service.getCourseOverview(courseId)?.title ?? courseId
  }

  // --- Created Courses List, Overview, Delete & Export ---
  ctx.registerRpc('courses.list', () => service.listCourses())
  ctx.registerRpc('courses.get', (params) => {
    const p = asRecord(params)
    return service.getCourseOverview(requireString(p, 'courseId'))
  })
  ctx.registerRpc('courses.create', (params) => {
    const p = asRecord(params)
    const created = service.createCourse(
      p.initial && typeof p.initial === 'object'
        ? (p.initial as Partial<CourseManifest>)
        : undefined
    )
    logCreatorActivity(projectPath, {
      actor: 'user',
      action: 'course_created',
      entityType: 'course',
      entityId: created.document.courseId,
      entityTitle: created.draft.manifest.title,
      summary: `Created course "${created.draft.manifest.title}"`,
      details: {
        slug: created.draft.manifest.slug,
        version: created.draft.manifest.version
      }
    })
    return created
  })
  ctx.registerRpc('courses.delete', async (params) => {
    const p = asRecord(params)
    const courseId = requireString(p, 'courseId')
    const title = courseTitle(courseId)
    await service.deleteCourse(courseId)
    logCreatorActivity(projectPath, {
      actor: 'user',
      action: 'course_deleted',
      entityType: 'course',
      entityId: courseId,
      entityTitle: title,
      summary: `Deleted course "${title}"`
    })
    return { ok: true }
  })
  ctx.registerRpc('courses.exportZip', async (params) => {
    const p = asRecord(params)
    const courseId = requireString(p, 'courseId')
    const title = courseTitle(courseId)
    const res = await service.exportCourseZip(
      courseId,
      typeof p.destinationPath === 'string' ? p.destinationPath : undefined
    )
    if (res.saved || res.bytes) {
      logCreatorActivity(projectPath, {
        actor: 'user',
        action: 'course_exported',
        entityType: 'course',
        entityId: courseId,
        entityTitle: title,
        summary: `Exported course "${title}" to ZIP${res.filename ? ` (${res.filename})` : ''}`,
        details: {
          ...(res.filename ? { filename: res.filename } : {}),
          ...(res.saved ? { savedPath: res.saved } : {})
        }
      })
    }
    return res
  })

  // --- Course Editor Sessions, Drafts, Saving & Attachments ---
  ctx.registerRpc('editor.open', (params) => {
    const p = asRecord(params)
    return service.openEditSession(requireString(p, 'courseId'))
  })
  ctx.registerRpc('editor.get', (params) => {
    const p = asRecord(params)
    return service.getAuthoringCourse(requireString(p, 'courseId'))
  })
  ctx.registerRpc('editor.saveDraft', (params) => {
    const p = asRecord(params)
    return service.saveDraft(
      requireString(p, 'courseId'),
      p.manifest as CourseManifest,
      Number(p.baseRevision),
      Number(p.draftVersion)
    )
  })
  ctx.registerRpc('editor.previewSave', (params) => {
    const p = asRecord(params)
    return service.previewCourseSave(requireString(p, 'courseId'))
  })
  ctx.registerRpc('editor.save', async (params) => {
    const p = asRecord(params)
    const courseId = requireString(p, 'courseId')
    const confirmDeletion = Boolean(p.confirmDeletion)
    const res = await service.saveCourse(
      courseId,
      Number(p.revision),
      Number(p.draftVersion),
      confirmDeletion
    )
    if (res.status === 'ok') {
      const overview = service.getCourseOverview(courseId)
      const title = overview?.title ?? courseTitle(courseId)
      logCreatorActivity(projectPath, {
        actor: 'user',
        action: 'course_saved',
        entityType: 'course',
        entityId: courseId,
        entityTitle: title,
        summary: `Saved course "${title}" (rev ${res.revision}${overview?.version ? `, v${overview.version}` : ''})`,
        details: {
          revision: res.revision,
          ...(overview?.version ? { version: overview.version } : {}),
          ...(confirmDeletion ? { confirmDeletion: true } : {})
        }
      })
    }
    return res
  })
  ctx.registerRpc('editor.discard', (params) => {
    const p = asRecord(params)
    const courseId = requireString(p, 'courseId')
    const title = courseTitle(courseId)
    const res = service.discardDraft(courseId)
    logCreatorActivity(projectPath, {
      actor: 'user',
      action: 'draft_discarded',
      entityType: 'course',
      entityId: courseId,
      entityTitle: title,
      summary: res.removed
        ? `Discarded unsaved new course "${title}"`
        : `Discarded unsaved draft changes for "${title}"`,
      details: { removedUnsavedCourse: res.removed }
    })
    return res
  })
  ctx.registerRpc('editor.uploadAttachment', async (params) => {
    const p = asRecord(params)
    const courseId = requireString(p, 'courseId')
    const kind = requireString(p, 'kind') as AttachmentKind
    const res = await service.uploadAttachmentWithDialog(courseId, kind, Boolean(p.folder))
    if (res) {
      logCreatorActivity(projectPath, {
        actor: 'user',
        action: 'asset_uploaded',
        entityType: 'asset',
        entityId: res.attachment.id,
        entityTitle: res.attachment.entry,
        summary: `Uploaded ${kind} asset "${res.attachment.entry}" to "${courseTitle(courseId)}"`,
        details: { courseId, kind, fileCount: res.attachment.files.length }
      })
    }
    return res
  })
  ctx.registerRpc('editor.uploadAttachmentBytes', async (params) => {
    const p = asRecord(params)
    const courseId = requireString(p, 'courseId')
    const kind = requireString(p, 'kind') as AttachmentKind
    const rawFiles = Array.isArray(p.files) ? p.files : []
    const files = rawFiles.map((entry) => {
      const rec = asRecord(entry)
      return {
        name: requireString(rec, 'name'),
        bytes: normalizeBytes(rec.bytes)
      }
    })
    const res = await service.uploadAttachmentBytes(courseId, kind, files)
    logCreatorActivity(projectPath, {
      actor: 'user',
      action: 'asset_uploaded',
      entityType: 'asset',
      entityId: res.attachment.id,
      entityTitle: res.attachment.entry,
      summary: `Uploaded ${kind} asset "${res.attachment.entry}" to "${courseTitle(courseId)}"`,
      details: { courseId, kind, fileCount: res.attachment.files.length }
    })
    return res
  })
  ctx.registerRpc('editor.resolveAsset', (params) => {
    const p = asRecord(params)
    return service.resolveAssetUrl(requireString(p, 'courseId'), requireString(p, 'path'))
  })

  return async () => {
    if (globalThis.__PIFRAME_OPENCOURSE_CREATOR__ === bridge) {
      globalThis.__PIFRAME_OPENCOURSE_CREATOR__ = undefined
    }
    service.dispose()
  }
}

export default activate
