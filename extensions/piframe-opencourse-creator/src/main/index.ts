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
import { CreatorService } from './creator-service'

export interface OpenCourseCreatorHostBridge {
  vaultPath: string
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
  const vaultPath = ctx.vaultPath
  if (!vaultPath) {
    ctx.registerRpc('courses.list', () => [])
    return async () => {}
  }

  const specDir = path.join(ctx.extensionDir, 'resources', 'spec')

  const service = new CreatorService(vaultPath, specDir, {
    onCoursesChanged: () => ctx.emit(EVENT_COURSES_CHANGED),
    onDraftChanged: (courseId, course, nodeRefMap) =>
      ctx.emit(EVENT_DRAFT_CHANGED, { courseId, course, ...(nodeRefMap ? { nodeRefMap } : {}) }),
    onRunStateChanged: (courseId, editing) =>
      ctx.emit(EVENT_RUN_STATE_CHANGED, { courseId, editing }),
    onOpenCourse: (courseId) => ctx.emit(EVENT_OPEN_COURSE, { courseId })
  })

  const bridge: OpenCourseCreatorHostBridge = {
    vaultPath,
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

  // --- Created Courses List, Overview, Delete & Export ---
  ctx.registerRpc('courses.list', () => service.listCourses())
  ctx.registerRpc('courses.get', (params) => {
    const p = asRecord(params)
    return service.getCourseOverview(requireString(p, 'courseId'))
  })
  ctx.registerRpc('courses.create', (params) => {
    const p = asRecord(params)
    return service.createCourse(
      p.initial && typeof p.initial === 'object'
        ? (p.initial as Partial<CourseManifest>)
        : undefined
    )
  })
  ctx.registerRpc('courses.delete', async (params) => {
    const p = asRecord(params)
    await service.deleteCourse(requireString(p, 'courseId'))
    return { ok: true }
  })
  ctx.registerRpc('courses.exportZip', async (params) => {
    const p = asRecord(params)
    return service.exportCourseZip(
      requireString(p, 'courseId'),
      typeof p.destinationPath === 'string' ? p.destinationPath : undefined
    )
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
    return service.saveCourse(
      requireString(p, 'courseId'),
      Number(p.revision),
      Number(p.draftVersion),
      Boolean(p.confirmDeletion)
    )
  })
  ctx.registerRpc('editor.discard', (params) => {
    const p = asRecord(params)
    return service.discardDraft(requireString(p, 'courseId'))
  })
  ctx.registerRpc('editor.uploadAttachment', async (params) => {
    const p = asRecord(params)
    return service.uploadAttachmentWithDialog(
      requireString(p, 'courseId'),
      requireString(p, 'kind') as AttachmentKind,
      Boolean(p.folder)
    )
  })
  ctx.registerRpc('editor.uploadAttachmentBytes', async (params) => {
    const p = asRecord(params)
    const rawFiles = Array.isArray(p.files) ? p.files : []
    const files = rawFiles.map((entry) => {
      const rec = asRecord(entry)
      return {
        name: requireString(rec, 'name'),
        bytes: normalizeBytes(rec.bytes)
      }
    })
    return service.uploadAttachmentBytes(
      requireString(p, 'courseId'),
      requireString(p, 'kind') as AttachmentKind,
      files
    )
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
