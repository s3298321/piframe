import { randomUUID } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type {
  Course,
  CourseDocument,
  CourseManifest,
  CourseProgress,
  CourseSummary,
  CourseView,
  ExerciseBlock,
  ImportResult,
  QuizVerdict
} from '../shared/types'
import { DEFAULT_COURSE_VERSION, identifyManifest } from '../core/course-document'
import { findQuiz, grade } from '../core/grading'
import { LIMITS } from '../core/import'
import { buildCourse, referencedAssets, toCourseView } from '../core/manifest'
import {
  emptyProgress,
  normalizeProgress,
  recordExerciseRun,
  recordQuizAttempt,
  setExerciseDone as setExerciseDonePure,
  setProjectDone as setProjectDonePure,
  summarizeLibraryProgress,
  toggleLesson as toggleLessonPure,
  touchCourse as touchCoursePure,
  touchLesson as touchLessonPure,
  touchProject as touchProjectPure
} from '../core/progress'
import { resolveInside } from '../core/safepath'
import { validateManifest } from '../core/schema'
import { injectVizBridge, VIZ_BRIDGE_SCRIPT } from '../core/vizbridge'
import {
  atomicWriteJson,
  atomicWriteText,
  courseDir,
  courseDocumentPath,
  courseNotebookDocPath,
  coursePackageAssetUrl,
  coursePackageDir,
  courseProgressPath,
  coursesRoot,
  ensureOpenCourseGitignore,
  readJsonFile,
  vizBridgeFilePath
} from './paths'
import { extractArchiveBuffer, extractArchiveFile } from './unzip'

export interface CourseServiceCallbacks {
  onCoursesChanged?: () => void
  beforeRemoveCourse?: (courseId: string) => Promise<void>
}

export class CourseService {
  private readonly projectPath: string
  private readonly callbacks: CourseServiceCallbacks

  constructor(projectPath: string, callbacks?: CourseServiceCallbacks) {
    this.projectPath = projectPath
    this.callbacks = callbacks ?? {}
  }

  private ensureVizBridge(): void {
    try {
      ensureOpenCourseGitignore(this.projectPath)
      const target = vizBridgeFilePath(this.projectPath)
      if (!existsSync(target) || readFileSync(target, 'utf8') !== VIZ_BRIDGE_SCRIPT) {
        atomicWriteText(target, VIZ_BRIDGE_SCRIPT)
      }
    } catch {
      // Non-fatal; retried on import or open.
    }
  }

  private modulesHaveVisualizations(modules: ReadonlyArray<{ type?: string; lessons?: ReadonlyArray<{ blocks: ReadonlyArray<{ type: string }> }> }>): boolean {
    for (const mod of modules) {
      if (mod.type === 'project' || !mod.lessons) continue
      for (const lesson of mod.lessons) {
        if (lesson.blocks.some((block) => block.type === 'visualization')) {
          return true
        }
      }
    }
    return false
  }

  private injectVizBridgesInDir(pkgDir: string, manifest: CourseManifest): void {
    const vizPaths = new Set<string>()
    for (const mod of manifest.modules) {
      if (mod.type === 'project') continue
      for (const lesson of mod.lessons) {
        for (const block of lesson.blocks) {
          if (block.type === 'visualization') vizPaths.add(block.src)
        }
      }
    }
    if (vizPaths.size === 0) return
    this.ensureVizBridge()
    for (const rel of vizPaths) {
      const abs = resolveInside(pkgDir, rel)
      if (!abs) continue
      const ext = path.extname(abs).toLowerCase()
      if (ext !== '.html' && ext !== '.htm') continue
      try {
        const original = readFileSync(abs, 'utf8')
        const patched = injectVizBridge(original)
        if (patched !== original) {
          writeFileSync(abs, patched, 'utf8')
        }
      } catch {
        // Ignore unreadable viz html.
      }
    }
  }

  private loadDocument(courseId: string): CourseDocument | null {
    const doc = readJsonFile<CourseDocument>(courseDocumentPath(this.projectPath, courseId))
    if (!doc || !doc.manifest) return null
    return doc
  }

  private buildCourseFromDocument(courseId: string, doc: CourseDocument): Course {
    const pkgDir = coursePackageDir(this.projectPath, courseId)
    const nbExists = existsSync(courseNotebookDocPath(this.projectPath, courseId))
    const source = doc.source === 'created' ? 'created' : 'imported'
    return buildCourse(
      doc.manifest,
      pkgDir,
      (rel) => coursePackageAssetUrl(courseId, rel),
      doc.courseId,
      doc.revision,
      nbExists,
      source
    )
  }

  getFullCourse(courseId: string): Course | null {
    const doc = this.loadDocument(courseId)
    if (!doc) return null
    return this.buildCourseFromDocument(courseId, doc)
  }

  getCourseView(courseId: string): CourseView | null {
    const doc = this.loadDocument(courseId)
    if (!doc) return null
    const course = this.buildCourseFromDocument(courseId, doc)
    if (this.modulesHaveVisualizations(course.modules)) {
      this.ensureVizBridge()
      this.injectVizBridgesInDir(coursePackageDir(this.projectPath, courseId), doc.manifest)
    }
    return toCourseView(course)
  }

  listCourses(): CourseSummary[] {
    const root = coursesRoot(this.projectPath)
    if (!existsSync(root)) return []

    let entries
    try {
      entries = readdirSync(root, { withFileTypes: true })
    } catch {
      return []
    }

    const out: CourseSummary[] = []
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const courseId = entry.name
      try {
        const course = this.getFullCourse(courseId)
        if (!course) continue
        const view = toCourseView(course)
        const progress = this.getProgress(courseId)
        const libProg = summarizeLibraryProgress(view, progress)
        out.push({
          courseId: view.courseId,
          version: view.version,
          source: view.source,
          slug: view.slug,
          title: view.title,
          description: view.description,
          author: view.author,
          difficulty: view.difficulty,
          estimated_hours: view.estimated_hours,
          subject: view.subject,
          tags: view.tags,
          coverUrl: view.coverUrl,
          lessonCount: view.flatLessons.length,
          projectCount: view.flatItems.filter((i) => i.kind === 'project').length,
          progressPercent: libProg.progressPercent,
          progressStatus: libProg.progressStatus,
          lastOpenedAt: libProg.lastOpenedAt,
          hasNotebook: view.hasNotebook,
          hasPythonContent: view.hasPythonContent
        })
      } catch (err) {
        out.push({
          courseId,
          slug: courseId,
          title: courseId,
          lessonCount: 0,
          projectCount: 0,
          progressPercent: 0,
          progressStatus: 'not-started',
          hasNotebook: false,
          hasPythonContent: false,
          error: (err as Error).message
        })
      }
    }

    out.sort((a, b) => {
      const ta = a.lastOpenedAt ? Date.parse(a.lastOpenedAt) : 0
      const tb = b.lastOpenedAt ? Date.parse(b.lastOpenedAt) : 0
      if (ta !== tb) return tb - ta
      return a.title.localeCompare(b.title)
    })
    return out
  }

  private adoptStagedCourse(stagingDir: string): ImportResult {
    const manifestPath = path.join(stagingDir, 'course.json')
    if (!existsSync(manifestPath)) {
      return { status: 'invalid', message: 'The archive does not contain a course.json manifest.' }
    }
    let rawManifest: unknown
    try {
      rawManifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    } catch (err) {
      return { status: 'invalid', message: `course.json is not valid JSON: ${(err as Error).message}` }
    }

    const errors = validateManifest(rawManifest)
    if (errors.length > 0) {
      return { status: 'invalid', message: errors.join('\n') }
    }

    const manifest = rawManifest as CourseManifest
    for (const rel of referencedAssets(manifest)) {
      if (!resolveInside(stagingDir, rel)) {
        return { status: 'invalid', message: `Missing or invalid referenced asset: ${rel}` }
      }
    }

    const courseId = randomUUID()
    const identified: CourseManifest = {
      ...identifyManifest(manifest, () => randomUUID()),
      version: manifest.version ?? DEFAULT_COURSE_VERSION
    }

    const targetDir = courseDir(this.projectPath, courseId)
    const pkgDir = coursePackageDir(this.projectPath, courseId)
    mkdirSync(targetDir, { recursive: true })

    try {
      try {
        renameSync(stagingDir, pkgDir)
      } catch {
        cpSync(stagingDir, pkgDir, { recursive: true })
      }
      rmSync(path.join(pkgDir, 'course.json'), { force: true })
      this.injectVizBridgesInDir(pkgDir, identified)

      const doc: CourseDocument = {
        version: 1,
        courseId,
        revision: 1,
        manifest: identified,
        importedAt: new Date().toISOString(),
        source: 'imported'
      }
      atomicWriteJson(courseDocumentPath(this.projectPath, courseId), doc)
      atomicWriteJson(courseProgressPath(this.projectPath, courseId), emptyProgress(courseId))
      this.callbacks.onCoursesChanged?.()
      return { status: 'ok', courseId, title: identified.title }
    } catch (err) {
      rmSync(targetDir, { recursive: true, force: true })
      return { status: 'rejected', message: `Failed to save course: ${(err as Error).message}` }
    }
  }

  async importCourseBytes(bytes: Uint8Array): Promise<ImportResult> {
    const staging = mkdtempSync(path.join(tmpdir(), 'piframe-oc-import-'))
    try {
      const { error } = await extractArchiveBuffer(bytes, staging)
      if (error) return { status: 'rejected', message: error }
      return this.adoptStagedCourse(staging)
    } catch (err) {
      return { status: 'rejected', message: (err as Error).message }
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
  }

  async importCourseFile(zipPath: string): Promise<ImportResult> {
    let size: number
    try {
      size = statSync(zipPath).size
    } catch {
      return { status: 'rejected', message: 'That file could not be read.' }
    }
    if (size > LIMITS.archiveBytes) {
      return {
        status: 'rejected',
        message: `The archive is larger than ${LIMITS.archiveBytes / 1024 / 1024} MB.`
      }
    }
    const staging = mkdtempSync(path.join(tmpdir(), 'piframe-oc-import-'))
    try {
      const { error } = await extractArchiveFile(zipPath, staging)
      if (error) return { status: 'rejected', message: error }
      return this.adoptStagedCourse(staging)
    } catch (err) {
      return { status: 'rejected', message: (err as Error).message }
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
  }

  async removeCourse(courseId: string): Promise<void> {
    const target = courseDir(this.projectPath, courseId)
    if (!existsSync(courseDocumentPath(this.projectPath, courseId))) {
      throw new Error(`Course not found: ${courseId}`)
    }
    await this.callbacks.beforeRemoveCourse?.(courseId)
    rmSync(target, { recursive: true, force: true })
    this.callbacks.onCoursesChanged?.()
  }

  // --- Progress, Quizzes, Exercises ---

  getProgress(courseId: string): CourseProgress {
    const raw = readJsonFile<unknown>(courseProgressPath(this.projectPath, courseId))
    return normalizeProgress(courseId, raw)
  }

  saveProgress(progress: CourseProgress): CourseProgress {
    atomicWriteJson(courseProgressPath(this.projectPath, progress.courseId), progress)
    this.callbacks.onCoursesChanged?.()
    return progress
  }

  touchCourse(courseId: string): CourseProgress {
    return this.saveProgress(touchCoursePure(this.getProgress(courseId)))
  }

  touchLesson(courseId: string, moduleId: string, lessonId: string): CourseProgress {
    return this.saveProgress(touchLessonPure(this.getProgress(courseId), moduleId, lessonId))
  }

  toggleLesson(courseId: string, moduleId: string, lessonId: string): CourseProgress {
    return this.saveProgress(toggleLessonPure(this.getProgress(courseId), moduleId, lessonId))
  }

  touchProject(courseId: string, moduleId: string): CourseProgress {
    return this.saveProgress(touchProjectPure(this.getProgress(courseId), moduleId))
  }

  setProjectDone(courseId: string, moduleId: string, done: boolean): CourseProgress {
    return this.saveProgress(setProjectDonePure(this.getProgress(courseId), moduleId, done))
  }

  setExerciseDone(courseId: string, blockId: string, done: boolean): CourseProgress {
    return this.saveProgress(setExerciseDonePure(this.getProgress(courseId), blockId, done))
  }

  recordExerciseRunResult(courseId: string, blockId: string, passed: boolean): CourseProgress {
    return this.saveProgress(recordExerciseRun(this.getProgress(courseId), blockId, passed))
  }

  submitQuiz(courseId: string, blockId: string, submitted: string[]): QuizVerdict {
    const course = this.getFullCourse(courseId)
    if (!course) throw new Error('Course not found.')
    const allBlocks = course.modules.flatMap((m) =>
      m.type === 'project' ? [] : m.lessons.flatMap((l) => l.blocks)
    )
    const quiz = findQuiz(allBlocks, blockId)
    if (!quiz) throw new Error('Quiz not found in course.')

    const result = grade(quiz, submitted)
    const progress = this.saveProgress(
      recordQuizAttempt(this.getProgress(courseId), blockId, {
        submitted,
        isCorrect: result.isCorrect,
        at: new Date().toISOString()
      })
    )
    return {
      ...result,
      ...(quiz.explanation ? { explanation: quiz.explanation } : {}),
      progress
    }
  }

  findExercise(
    courseId: string,
    blockId: string
  ): { course: Course; lessonTitle: string; exercise: ExerciseBlock } {
    const course = this.getFullCourse(courseId)
    if (!course) throw new Error('Course not found.')
    for (const mod of course.modules) {
      if (mod.type === 'project') continue
      for (const lesson of mod.lessons) {
        const block = lesson.blocks.find((b) => b.type === 'exercise' && b.id === blockId)
        if (block && block.type === 'exercise') {
          return { course, lessonTitle: lesson.title, exercise: block }
        }
      }
    }
    throw new Error('Exercise not found in course.')
  }

  getExerciseSolution(courseId: string, blockId: string): string | null {
    const { exercise } = this.findExercise(courseId, blockId)
    return exercise.solution ?? null
  }
}
