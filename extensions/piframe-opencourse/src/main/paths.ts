/**
 * Strict path helpers and atomic JSON persistence for `piframe-opencourse`:
 * - Pi-shared domain data: `<vault>/.pi/piframe-extension-data/piframe-opencourse/`
 * - Piframe-only generated viz-bridge: `<vault>/.piframe/extension-data/piframe-opencourse/`
 * - Piframe-only Python config (trust-gated): `<vault>/.piframe/extension-settings/piframe-opencourse.json`
 */
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import { OPENCOURSE_PIFRAME_REL_ROOT, OPENCOURSE_REL_ROOT } from '../shared/types'
import { assertSafeSegment } from '../core/scaffold'
import { isInside } from '../core/safepath'

export function opencourseRoot(vaultPath: string): string {
  return path.join(vaultPath, OPENCOURSE_REL_ROOT)
}

export function opencoursePiframeRoot(vaultPath: string): string {
  return path.join(vaultPath, OPENCOURSE_PIFRAME_REL_ROOT)
}

export function envConfigPath(vaultPath: string): string {
  return path.join(vaultPath, '.piframe', 'extension-settings', 'piframe-opencourse.json')
}

export function opencourseGitignorePath(vaultPath: string): string {
  return path.join(opencoursePiframeRoot(vaultPath), '.gitignore')
}

export function ensureOpenCourseGitignore(vaultPath: string): void {
  const dir = opencoursePiframeRoot(vaultPath)
  mkdirSync(dir, { recursive: true })
  const gitignorePath = opencourseGitignorePath(vaultPath)
  if (!existsSync(gitignorePath)) {
    writeFileSync(gitignorePath, 'viz-bridge.js\n', 'utf8')
  }
}

export function vizBridgeFilePath(vaultPath: string): string {
  return path.join(opencoursePiframeRoot(vaultPath), 'viz-bridge.js')
}

export function coursesRoot(vaultPath: string): string {
  return path.join(opencourseRoot(vaultPath), 'courses')
}

export function courseDir(vaultPath: string, courseId: string): string {
  const safeId = assertSafeSegment(courseId, 'course ID')
  const target = path.join(coursesRoot(vaultPath), safeId)
  if (!isInside(coursesRoot(vaultPath), target)) {
    throw new Error(`Course path escapes vault: ${courseId}`)
  }
  return target
}

export function courseDocumentPath(vaultPath: string, courseId: string): string {
  return path.join(courseDir(vaultPath, courseId), 'document.json')
}

export function coursePackageDir(vaultPath: string, courseId: string): string {
  return path.join(courseDir(vaultPath, courseId), 'package')
}

export function courseProgressPath(vaultPath: string, courseId: string): string {
  return path.join(courseDir(vaultPath, courseId), 'progress.json')
}

export function courseFlashcardsPath(vaultPath: string, courseId: string): string {
  return path.join(courseDir(vaultPath, courseId), 'flashcards.json')
}

export function courseNotebookDir(vaultPath: string, courseId: string): string {
  return path.join(courseDir(vaultPath, courseId), 'notebook')
}

export function courseNotebookDocPath(vaultPath: string, courseId: string): string {
  return path.join(courseNotebookDir(vaultPath, courseId), 'notebook.json')
}

export function courseExercisesDir(vaultPath: string, courseId: string): string {
  return path.join(courseDir(vaultPath, courseId), 'exercises')
}

export function courseExerciseDir(vaultPath: string, courseId: string, blockId: string): string {
  const safeBlock = assertSafeSegment(blockId, 'exercise ID')
  return path.join(courseExercisesDir(vaultPath, courseId), safeBlock)
}

export function courseProjectsDir(vaultPath: string, courseId: string): string {
  return path.join(courseDir(vaultPath, courseId), 'projects')
}

export function courseProjectDir(vaultPath: string, courseId: string, moduleId: string): string {
  const safeMod = assertSafeSegment(moduleId, 'project module ID')
  return path.join(courseProjectsDir(vaultPath, courseId), safeMod)
}

export function courseProjectStatePath(
  vaultPath: string,
  courseId: string,
  moduleId: string
): string {
  const safeMod = assertSafeSegment(moduleId, 'project module ID')
  return path.join(courseProjectsDir(vaultPath, courseId), `${safeMod}.state.json`)
}

export function documentsRoot(vaultPath: string): string {
  return path.join(opencourseRoot(vaultPath), 'documents')
}

export function documentDir(vaultPath: string, docId: string): string {
  const safeId = assertSafeSegment(docId, 'document ID')
  const target = path.join(documentsRoot(vaultPath), safeId)
  if (!isInside(documentsRoot(vaultPath), target)) {
    throw new Error(`Document path escapes vault: ${docId}`)
  }
  return target
}

export function documentPdfPath(vaultPath: string, docId: string): string {
  return path.join(documentDir(vaultPath, docId), 'document.pdf')
}

export function documentMetaPath(vaultPath: string, docId: string): string {
  return path.join(documentDir(vaultPath, docId), 'meta.json')
}

export function documentPagesPath(vaultPath: string, docId: string): string {
  return path.join(documentDir(vaultPath, docId), 'pages.json')
}

export function documentFlashcardsPath(vaultPath: string, docId: string): string {
  return path.join(documentDir(vaultPath, docId), 'flashcards.json')
}

export function toVaultAssetUrl(relPosixPath: string): string {
  const clean = relPosixPath.replace(/^\/+/, '')
  const encoded = clean
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return `piframe-asset://vault/${encoded}`
}

export function coursePackageAssetUrl(courseId: string, relAssetPath: string): string {
  const safeId = assertSafeSegment(courseId, 'course ID')
  const clean = relAssetPath.replace(/^\.?\//, '')
  return toVaultAssetUrl(`${OPENCOURSE_REL_ROOT}/courses/${safeId}/package/${clean}`)
}

export function documentPdfAssetUrl(docId: string): string {
  const safeId = assertSafeSegment(docId, 'document ID')
  return toVaultAssetUrl(`${OPENCOURSE_REL_ROOT}/documents/${safeId}/document.pdf`)
}

export function atomicWriteText(absPath: string, content: string): void {
  const dir = path.dirname(absPath)
  mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(dir, `.${path.basename(absPath)}.${randomUUID()}.tmp`)
  try {
    writeFileSync(tmpPath, content, { encoding: 'utf8', flag: 'wx' })
    renameSync(tmpPath, absPath)
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath)
    } catch {
      // Best-effort temp cleanup.
    }
    throw err
  }
}

export function atomicWriteJson(absPath: string, value: unknown): void {
  atomicWriteText(absPath, `${JSON.stringify(value, null, 2)}\n`)
}

export function readJsonFile<T>(absPath: string): T | null {
  if (!existsSync(absPath)) return null
  try {
    return JSON.parse(readFileSync(absPath, 'utf8')) as T
  } catch {
    return null
  }
}
