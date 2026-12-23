/**
 * In-memory edit sessions and on-disk crash journal (`edit-session.json`).
 *
 * Manual edits and Pi authoring tools both operate on the same live EditSession
 * so previews stay synchronized and nothing overwrites a saved course until Save.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { Attachment, CourseDocument, CourseManifest } from '../shared/types'
import { atomicWriteJson } from './paths'

export const SESSION_JOURNAL = 'edit-session.json'
export const UPLOAD_PREFIX = /^assets\/(?:images|video|viz)\/[0-9a-f-]{36}$/

export interface EditJournal {
  /** A course that has never been saved: discarding or crashing removes its placeholder dir. */
  new: boolean
  /** Package-relative upload folder prefixes written during this session. */
  uploads: string[]
}

export interface EditSession {
  courseId: string
  document: CourseDocument
  baseRevision: number
  draftVersion: number
  manifest: CourseManifest
  baseline: string
  isNew: boolean
  uploads: Attachment[]
}

/** Sorted keys so editing a field and restoring it compares as unchanged. */
export function canonicalJSON(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    )
  })
}

export function isSessionDirty(session: EditSession): boolean {
  return session.uploads.length > 0 || canonicalJSON(session.manifest) !== session.baseline
}

export function readJournal(courseRoot: string): EditJournal | null {
  const filePath = path.join(courseRoot, SESSION_JOURNAL)
  if (!existsSync(filePath)) return null
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<EditJournal>
    return {
      new: raw.new === true,
      uploads: Array.isArray(raw.uploads)
        ? raw.uploads.filter((p): p is string => typeof p === 'string')
        : []
    }
  } catch {
    return { new: false, uploads: [] }
  }
}

export function writeJournal(courseRoot: string, session: EditSession): void {
  const prefixes = session.uploads
    .map((a) => a.files[0]?.split('/').slice(0, 3).join('/'))
    .filter((p): p is string => Boolean(p))
  atomicWriteJson(path.join(courseRoot, SESSION_JOURNAL), {
    new: session.isNew,
    uploads: [...new Set(prefixes)]
  } satisfies EditJournal)
}

export function removeJournal(courseRoot: string): void {
  rmSync(path.join(courseRoot, SESSION_JOURNAL), { force: true })
}
