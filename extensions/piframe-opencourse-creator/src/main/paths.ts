/**
 * Shared project storage paths and atomic JSON persistence:
 * - Pi-shared courses: `<project>/.pi/piframe-extension-data/piframe-opencourse/`
 * - Piframe-only generated viz-bridge: `<project>/.piframe/extension-data/piframe-opencourse/`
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
import { isInside } from '../core/safepath'
import { assertSafeSegment } from '../core/scaffold'

export function opencourseRoot(projectPath: string): string {
  return path.join(projectPath, OPENCOURSE_REL_ROOT)
}

export function opencoursePiframeRoot(projectPath: string): string {
  return path.join(projectPath, OPENCOURSE_PIFRAME_REL_ROOT)
}

export function ensureOpenCoursePiframeGitignore(projectPath: string): void {
  const dir = opencoursePiframeRoot(projectPath)
  mkdirSync(dir, { recursive: true })
  const gitignorePath = path.join(dir, '.gitignore')
  if (!existsSync(gitignorePath)) {
    writeFileSync(gitignorePath, 'viz-bridge.js\n', 'utf8')
  }
}

export function vizBridgeFilePath(projectPath: string): string {
  return path.join(opencoursePiframeRoot(projectPath), 'viz-bridge.js')
}

export function coursesRoot(projectPath: string): string {
  return path.join(opencourseRoot(projectPath), 'courses')
}

export function courseDir(projectPath: string, courseId: string): string {
  const safeId = assertSafeSegment(courseId, 'course ID')
  const target = path.join(coursesRoot(projectPath), safeId)
  if (!isInside(coursesRoot(projectPath), target)) {
    throw new Error(`Course path escapes project: ${courseId}`)
  }
  return target
}

export function courseDocumentPath(projectPath: string, courseId: string): string {
  return path.join(courseDir(projectPath, courseId), 'document.json')
}

export function coursePackageDir(projectPath: string, courseId: string): string {
  return path.join(courseDir(projectPath, courseId), 'package')
}

export function courseProgressPath(projectPath: string, courseId: string): string {
  return path.join(courseDir(projectPath, courseId), 'progress.json')
}

export function courseFlashcardsPath(projectPath: string, courseId: string): string {
  return path.join(courseDir(projectPath, courseId), 'flashcards.json')
}

export function courseExercisesDir(projectPath: string, courseId: string): string {
  return path.join(courseDir(projectPath, courseId), 'exercises')
}

export function courseExerciseDir(projectPath: string, courseId: string, blockId: string): string {
  const safeBlock = assertSafeSegment(blockId, 'exercise ID')
  return path.join(courseExercisesDir(projectPath, courseId), safeBlock)
}

export function courseProjectsDir(projectPath: string, courseId: string): string {
  return path.join(courseDir(projectPath, courseId), 'projects')
}

export function courseProjectDir(projectPath: string, courseId: string, moduleId: string): string {
  const safeMod = assertSafeSegment(moduleId, 'project module ID')
  return path.join(courseProjectsDir(projectPath, courseId), safeMod)
}

export function courseProjectStatePath(
  projectPath: string,
  courseId: string,
  moduleId: string
): string {
  const safeMod = assertSafeSegment(moduleId, 'project module ID')
  return path.join(courseProjectsDir(projectPath, courseId), `${safeMod}.state.json`)
}

export function toProjectAssetUrl(relPosixPath: string): string {
  const clean = relPosixPath.replace(/^\/+/, '')
  const encoded = clean
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return `piframe-asset://project/${encoded}`
}

export function coursePackageAssetUrl(courseId: string, relAssetPath: string): string {
  const safeId = assertSafeSegment(courseId, 'course ID')
  const clean = relAssetPath.replace(/^\.?\//, '')
  return toProjectAssetUrl(`${OPENCOURSE_REL_ROOT}/courses/${safeId}/package/${clean}`)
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
