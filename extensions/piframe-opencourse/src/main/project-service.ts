/**
 * Course project workspace scaffolding & external editor launching.
 * Zero database: project state lives in `<project>/.pi/piframe-extension-data/piframe-opencourse/courses/<id>/projects/`.
 */
import { spawn } from 'node:child_process'
import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import {
  OPENCOURSE_REL_ROOT,
  type InstalledEditor,
  type ProjectTarget,
  type ProjectWorkspace
} from '../shared/types'
import { findProject } from '../core/manifest'
import { planProjectStarterFiles } from '../core/scaffold'
import type { CourseService } from './course-service'
import {
  atomicWriteJson,
  courseProjectDir,
  courseProjectStatePath,
  readJsonFile
} from './paths'

interface EditorCandidate {
  id: string
  label: string
  appNames: string[]
  cliNames: string[]
}

const MAC_EDITORS: EditorCandidate[] = [
  { id: 'cursor', label: 'Cursor', appNames: ['Cursor'], cliNames: ['cursor'] },
  { id: 'vscode', label: 'Visual Studio Code', appNames: ['Visual Studio Code'], cliNames: ['code'] },
  { id: 'zed', label: 'Zed', appNames: ['Zed'], cliNames: ['zed'] },
  { id: 'sublime', label: 'Sublime Text', appNames: ['Sublime Text'], cliNames: ['subl'] }
]

interface ProjectStateFile {
  initialized: boolean
  seeded: string[]
}

function findInstalledEditors(): InstalledEditor[] {
  if (process.platform !== 'darwin') return []
  const found: InstalledEditor[] = []
  for (const candidate of MAC_EDITORS) {
    const installed = candidate.appNames.some(
      (app) =>
        existsSync(`/Applications/${app}.app`) ||
        existsSync(path.join(process.env['HOME'] ?? '', 'Applications', `${app}.app`))
    )
    if (installed) found.push({ id: candidate.id, label: candidate.label })
  }
  return found
}

export class ProjectService {
  private readonly projectPath: string
  private readonly courses: CourseService
  private preferredEditor: string | null = null

  constructor(projectPath: string, courses: CourseService) {
    this.projectPath = projectPath
    this.courses = courses
  }

  openProject(target: ProjectTarget, recreate = false): ProjectWorkspace {
    const course = this.courses.getFullCourse(target.courseId)
    if (!course) throw new Error('Course not found.')
    const mod = findProject(course, target.moduleId)
    if (!mod) throw new Error('Project module not found in this course.')

    const dir = courseProjectDir(this.projectPath, target.courseId, target.moduleId)
    const stateFile = courseProjectStatePath(this.projectPath, target.courseId, target.moduleId)
    const relDirectory = `${OPENCOURSE_REL_ROOT}/courses/${target.courseId}/projects/${target.moduleId}`

    const stored = readJsonFile<ProjectStateFile>(stateFile)
    let initialized = stored?.initialized === true
    let seeded = Array.isArray(stored?.seeded)
      ? stored.seeded.filter((s): s is string => typeof s === 'string')
      : []

    const editors = findInstalledEditors()
    if (initialized && !existsSync(dir) && !recreate) {
      return {
        directory: dir,
        relDirectory,
        missing: true,
        editors,
        preferredEditor: this.preferredEditor
      }
    }

    if (recreate && !existsSync(dir)) {
      initialized = false
      seeded = []
    }

    mkdirSync(dir, { recursive: true })
    if (lstatSync(dir).isSymbolicLink()) {
      throw new Error('Project location must not be a symlink.')
    }

    if (!initialized) {
      for (const file of planProjectStarterFiles(mod)) {
        if (seeded.includes(file.path)) continue
        const targetPath = path.join(dir, file.path)
        mkdirSync(path.dirname(targetPath), { recursive: true })
        try {
          const fd = openSync(
            targetPath,
            constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
            0o644
          )
          try {
            writeFileSync(fd, file.content, 'utf8')
          } finally {
            closeSync(fd)
          }
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
        }
        seeded.push(file.path)
        atomicWriteJson(stateFile, { initialized: false, seeded })
      }
      atomicWriteJson(stateFile, { initialized: true, seeded })
    }

    this.courses.touchProject(target.courseId, target.moduleId)
    return {
      directory: dir,
      relDirectory,
      missing: false,
      editors,
      preferredEditor: this.preferredEditor
    }
  }

  async openInEditor(target: ProjectTarget, editorId: string): Promise<void> {
    const ws = this.openProject(target)
    if (ws.missing) throw new Error('Recreate the project folder before opening it.')
    const candidate = MAC_EDITORS.find((e) => e.id === editorId)
    if (!candidate) throw new Error(`Unsupported editor: ${editorId}`)

    this.preferredEditor = editorId
    if (process.platform === 'darwin') {
      await new Promise<void>((resolve, reject) => {
        const child = spawn('open', ['-a', candidate.appNames[0]!, ws.directory], {
          stdio: 'ignore'
        })
        child.on('error', reject)
        child.on('close', (code) => {
          if (code === 0) resolve()
          else reject(new Error(`Could not open ${candidate.label} (exit ${code}).`))
        })
      })
      return
    }
    throw new Error('Opening external editors is currently supported on macOS.')
  }
}
