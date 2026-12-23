/**
 * Portable `.zip` archive exporter and optional Electron native dialog loader.
 */
import { execFile } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { LIMITS } from '../core/import'
import { referencedAssets } from '../core/manifest'
import { resolveInside } from '../core/safepath'
import { validateManifest } from '../core/schema'
import { currentFormat, portableManifest } from '../core/course-document'
import type { CourseDocument, ExportZipResult } from '../shared/types'
import { atomicWriteJson } from './paths'

const executeFile = promisify(execFile)

export interface ElectronDialogLike {
  showOpenDialog?: (
    winOrOpts: unknown,
    maybeOpts?: unknown
  ) => Promise<{ canceled: boolean; filePaths: string[] }>
  showSaveDialog?: (
    winOrOpts: unknown,
    maybeOpts?: unknown
  ) => Promise<{ canceled: boolean; filePath?: string }>
}

export interface ElectronModuleLike {
  dialog?: ElectronDialogLike
  BrowserWindow?: { getFocusedWindow?: () => unknown }
}

export async function loadElectronModule(): Promise<ElectronModuleLike | null> {
  try {
    const req = (globalThis as { require?: NodeRequire }).require
    if (typeof req === 'function') {
      const mod = req('electron') as ElectronModuleLike | string
      if (mod && typeof mod === 'object') return mod
    }
  } catch {
    // Not in Electron CJS context.
  }
  try {
    const specifier = 'electron'
    const mod = (await import(/* @vite-ignore */ specifier)) as ElectronModuleLike & {
      default?: ElectronModuleLike
    }
    if (mod && typeof mod === 'object') {
      return 'dialog' in mod ? mod : (mod.default ?? null)
    }
  } catch {
    // Running outside Electron (e.g. Vitest or vanilla Node).
  }
  return null
}

async function createZipFromDir(sourceDir: string, archivePath: string): Promise<void> {
  if (process.platform === 'darwin' && existsSync('/usr/bin/ditto')) {
    await executeFile('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--noextattr', sourceDir, archivePath])
    return
  }
  await executeFile('zip', ['-r', '-q', archivePath, '.'], { cwd: sourceDir })
}

export async function buildPortableCourseArchiveBytes(options: {
  document: CourseDocument
  packageDir: string
  enumeratePackageFiles: (root: string) => string[]
}): Promise<{ bytes: Uint8Array; filename: string }> {
  const { document, packageDir, enumeratePackageFiles } = options
  if (!document.manifest) {
    throw new Error('Save a valid course before exporting it.')
  }
  const packed = currentFormat(portableManifest(document.manifest))
  const errors = validateManifest(packed)
  if (errors.length > 0) throw new Error(errors.join('; '))

  const staging = mkdtempSync(path.join(tmpdir(), 'piframe-creator-export-'))
  const archive = path.join(staging, 'course.zip')
  try {
    const packageRoot = path.join(staging, 'package')
    mkdirSync(packageRoot, { recursive: true })
    const committed = new Set(referencedAssets(document.manifest))
    const uncommitted = new Set(
      (document.attachments ?? [])
        .filter((a) => a.managed && !a.files.some((f) => committed.has(f)))
        .flatMap((a) => a.files)
    )

    if (existsSync(packageDir)) {
      for (const file of enumeratePackageFiles(packageDir)) {
        if (file === 'course.json' || uncommitted.has(file)) continue
        const from = resolveInside(packageDir, file)
        if (!from) throw new Error('Invalid package asset.')
        const dest = path.join(packageRoot, file)
        mkdirSync(path.dirname(dest), { recursive: true })
        cpSync(from, dest)
      }
    }

    atomicWriteJson(path.join(packageRoot, 'course.json'), packed)
    for (const file of referencedAssets(packed)) {
      if (!resolveInside(packageRoot, file)) {
        throw new Error(`Missing attachment: ${file}`)
      }
    }

    await createZipFromDir(packageRoot, archive)
    if (statSync(archive).size > LIMITS.archiveBytes) {
      throw new Error('The exported course exceeds the import size limit.')
    }
    const bytes = new Uint8Array(readFileSync(archive))
    return { bytes, filename: `${packed.slug || 'course'}.zip` }
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

export async function exportPortableCourseZip(options: {
  document: CourseDocument
  packageDir: string
  enumeratePackageFiles: (root: string) => string[]
  destinationPath?: string
}): Promise<ExportZipResult> {
  const { bytes, filename } = await buildPortableCourseArchiveBytes(options)
  if (options.destinationPath) {
    const { writeFileSync } = await import('node:fs')
    mkdirSync(path.dirname(options.destinationPath), { recursive: true })
    writeFileSync(options.destinationPath, bytes)
    return { saved: options.destinationPath, filename }
  }

  const electronMod = await loadElectronModule()
  const showSaveDialog = electronMod?.dialog?.showSaveDialog
  if (typeof showSaveDialog === 'function') {
    const focused = electronMod?.BrowserWindow?.getFocusedWindow?.()
    const dialogOpts = {
      title: 'Export course',
      defaultPath: filename,
      filters: [{ name: 'Course archive', extensions: ['zip'] }]
    }
    const picked = focused
      ? await showSaveDialog(focused, dialogOpts)
      : await showSaveDialog(dialogOpts)
    if (picked.canceled || !picked.filePath) {
      return { saved: null, filename }
    }
    const { writeFileSync } = await import('node:fs')
    writeFileSync(picked.filePath, bytes)
    return { saved: picked.filePath, filename }
  }

  return { saved: null, filename, bytes }
}
