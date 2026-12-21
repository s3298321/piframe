/**
 * ExtensionStage — mirrors enabled extension modules and their package roots into a
 * read-only staging directory OUTSIDE the vault (`/tmp/piframe-ext-stage/<vaultHash>-<gen>/`).
 *
 * Performance & Security:
 * - Uses a single APFS CoW directory clone (`cp -cR`) per package root instead of spawning
 *   `cp` per file, running asynchronously (`stageAsync`) so Electron's main thread never stalls.
 * - Caches the staged directory across sessions until `invalidate()` is called (on install,
 *   remove, update, toggle, or reload).
 * - Walks every staged directory to strip `.git` and any symlink whose target escapes its
 *   staged root (preventing symlink escapes into the real vault or host credential stores).
 */

import { execFile, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface ExtensionStageInput {
  id: string
  name: string
  entryPath: string
  /** Root directory containing the extension and any local files/node_modules. */
  rootDir: string
  /** Optional shared node_modules directory (e.g. `<vault>/.piframe/agent/npm/node_modules`) needed by npm packages. */
  sharedNodeModulesDir?: string
  source: 'vault' | 'package'
  packageSource?: string
}

export interface StagedExtensionEntry {
  id: string
  name: string
  originalPath: string
  stagedPath: string
  displayPath: string
  source: 'vault' | 'package'
  packageSource?: string
}

export interface StagedExtensionSet {
  stageBaseDir: string
  stageDir: string
  entries: StagedExtensionEntry[]
}

function isPathInside(rootReal: string, candidateReal: string): boolean {
  if (candidateReal === rootReal) return true
  const prefix = rootReal.endsWith(sep) ? rootReal : rootReal + sep
  return candidateReal.startsWith(prefix)
}

function cloneFileSync(srcAbs: string, dstAbs: string): void {
  mkdirSync(dirname(dstAbs), { recursive: true })
  if (existsSync(dstAbs)) {
    unlinkSync(dstAbs)
  }
  copyFileSync(srcAbs, dstAbs)
}

function cloneDirTreeSync(srcDir: string, dstDir: string): void {
  mkdirSync(dirname(dstDir), { recursive: true })
  if (existsSync(dstDir)) {
    rmSync(dstDir, { recursive: true, force: true })
  }
  if (process.platform === 'darwin') {
    const res = spawnSync('/bin/cp', ['-cR', srcDir, dstDir], { stdio: 'ignore' })
    if (res.status === 0) return
  }
  cpSync(srcDir, dstDir, { recursive: true, verbatimSymlinks: true })
}

async function cloneDirTreeAsync(srcDir: string, dstDir: string): Promise<void> {
  mkdirSync(dirname(dstDir), { recursive: true })
  if (existsSync(dstDir)) {
    rmSync(dstDir, { recursive: true, force: true })
  }
  if (process.platform === 'darwin') {
    try {
      await execFileAsync('/bin/cp', ['-cR', srcDir, dstDir])
      return
    } catch {
      // Fall back to Node cpSync if APFS clone is unavailable (e.g., cross-volume)
    }
  }
  cpSync(srcDir, dstDir, { recursive: true, verbatimSymlinks: true })
}

/**
 * Sanitizes an already-cloned directory in place:
 * - Removes `.git` directories.
 * - Rewrites internal symlinks to stay within `rootDstReal`, and deletes any symlink
 *   whose target escapes `rootSrcReal` / `rootDstReal` (e.g., pointing to excluded vault files).
 */
function sanitizeStagedTree(
  currentDir: string,
  rootSrcReal: string,
  rootDstReal: string
): void {
  let entries: string[]
  try {
    entries = readdirSync(currentDir)
  } catch {
    return
  }

  for (const name of entries) {
    const childAbs = join(currentDir, name)
    let lst
    try {
      lst = lstatSync(childAbs)
    } catch {
      continue
    }

    if (lst.isSymbolicLink()) {
      let targetReal: string
      try {
        targetReal = realpathSync(childAbs)
      } catch {
        // Broken symlink — remove
        try {
          unlinkSync(childAbs)
        } catch {
          // ignore
        }
        continue
      }

      if (isPathInside(rootDstReal, targetReal)) {
        // Already resolves safely inside the staged tree
        continue
      }

      if (isPathInside(rootSrcReal, targetReal)) {
        // Rewrite absolute symlink that still pointed into source root -> staged root
        const relInside = relative(rootSrcReal, targetReal)
        const newTarget = join(rootDstReal, relInside)
        try {
          unlinkSync(childAbs)
          symlinkSync(newTarget, childAbs)
        } catch {
          // ignore
        }
        continue
      }

      // Symlink escapes both staged and source roots (e.g., points to real vault or ~/.ssh) — strip!
      try {
        unlinkSync(childAbs)
      } catch {
        // ignore
      }
      continue
    }

    if (lst.isDirectory()) {
      if (name === '.git') {
        try {
          rmSync(childAbs, { recursive: true, force: true })
        } catch {
          // ignore
        }
        continue
      }
      sanitizeStagedTree(childAbs, rootSrcReal, rootDstReal)
    }
  }
}

function computeInputsFingerprint(inputs: ExtensionStageInput[]): string {
  const hash = createHash('sha256')
  for (const input of inputs) {
    hash.update(`${input.id}|${input.entryPath}|${input.rootDir}|${input.sharedNodeModulesDir ?? ''}\n`)
  }
  return hash.digest('hex')
}

export class ExtensionStage {
  private readonly vaultHash: string
  private readonly stageBaseDir: string
  private generation = 0
  private currentStageDir: string | null = null
  private cachedFingerprint: string | null = null
  private cachedSet: StagedExtensionSet | null = null
  private inflightStage: Promise<StagedExtensionSet> | null = null

  constructor(vaultPath: string) {
    this.vaultHash = createHash('sha256').update(vaultPath).digest('hex').slice(0, 12)
    this.stageBaseDir = join(tmpdir(), 'piframe-ext-stage')
    mkdirSync(this.stageBaseDir, { recursive: true, mode: 0o700 })
  }

  getStageBaseDir(): string {
    return this.stageBaseDir
  }

  /**
   * Invalidate cached staged output (call when packages/plugins are installed, removed,
   * updated, toggled, or reloaded).
   */
  invalidate(): void {
    this.cachedFingerprint = null
    this.cachedSet = null
  }

  /**
   * Asynchronous cached staging for Electron main process (never blocks UI thread).
   */
  async stageAsync(inputs: ExtensionStageInput[]): Promise<StagedExtensionSet> {
    const fingerprint = computeInputsFingerprint(inputs)
    if (
      this.cachedSet &&
      this.cachedFingerprint === fingerprint &&
      existsSync(this.cachedSet.stageDir)
    ) {
      return this.cachedSet
    }
    if (this.inflightStage) {
      return this.inflightStage
    }
    const run = this.performStageAsync(inputs, fingerprint).finally(() => {
      if (this.inflightStage === run) this.inflightStage = null
    })
    this.inflightStage = run
    return run
  }

  /**
   * Synchronous staging (used by unit tests).
   */
  stage(inputs: ExtensionStageInput[]): StagedExtensionSet {
    const fingerprint = computeInputsFingerprint(inputs)
    if (
      this.cachedSet &&
      this.cachedFingerprint === fingerprint &&
      existsSync(this.cachedSet.stageDir)
    ) {
      return this.cachedSet
    }

    const previousDir = this.currentStageDir
    const stageDir = this.allocateStageDir()
    const stagedRootBySrc = new Map<string, string>()

    for (const input of inputs) {
      if (!input.sharedNodeModulesDir || !existsSync(input.sharedNodeModulesDir)) continue
      const npmParentReal = realpathSync(dirname(input.sharedNodeModulesDir))
      if (stagedRootBySrc.has(npmParentReal)) continue
      const dstNpmRoot = join(stageDir, 'npm')
      cloneDirTreeSync(npmParentReal, dstNpmRoot)
      const dstNpmReal = realpathSync(dstNpmRoot)
      sanitizeStagedTree(dstNpmReal, npmParentReal, dstNpmReal)
      stagedRootBySrc.set(npmParentReal, dstNpmReal)
    }

    const entries = this.mapEntriesSync(inputs, stageDir, stagedRootBySrc)
    const result: StagedExtensionSet = {
      stageBaseDir: this.stageBaseDir,
      stageDir,
      entries
    }
    this.cachedFingerprint = fingerprint
    this.cachedSet = result
    if (previousDir && previousDir !== stageDir) {
      this.removeDirBestEffort(previousDir)
    }
    return result
  }

  private async performStageAsync(
    inputs: ExtensionStageInput[],
    fingerprint: string
  ): Promise<StagedExtensionSet> {
    const previousDir = this.currentStageDir
    const stageDir = this.allocateStageDir()
    const stagedRootBySrc = new Map<string, string>()

    for (const input of inputs) {
      if (!input.sharedNodeModulesDir || !existsSync(input.sharedNodeModulesDir)) continue
      const npmParentReal = realpathSync(dirname(input.sharedNodeModulesDir))
      if (stagedRootBySrc.has(npmParentReal)) continue
      const dstNpmRoot = join(stageDir, 'npm')
      await cloneDirTreeAsync(npmParentReal, dstNpmRoot)
      const dstNpmReal = realpathSync(dstNpmRoot)
      sanitizeStagedTree(dstNpmReal, npmParentReal, dstNpmReal)
      stagedRootBySrc.set(npmParentReal, dstNpmReal)
    }

    const entries: StagedExtensionEntry[] = []
    let rootIndex = 0
    for (const input of inputs) {
      if (!existsSync(input.entryPath)) continue
      let entryReal: string
      try {
        entryReal = realpathSync(input.entryPath)
      } catch {
        continue
      }

      let stagedPath = this.findInStagedRoots(entryReal, stagedRootBySrc)
      if (!stagedPath) {
        const entryStat = lstatSync(entryReal)
        if (entryStat.isFile() && resolve(input.rootDir) === dirname(entryReal)) {
          const fileDir = join(stageDir, 'single', `ext-${++rootIndex}`)
          mkdirSync(fileDir, { recursive: true })
          const dstFile = join(fileDir, basename(entryReal))
          cloneFileSync(entryReal, dstFile)
          stagedPath = realpathSync(dstFile)
        } else {
          let rootReal: string
          try {
            rootReal = realpathSync(input.rootDir)
          } catch {
            continue
          }
          if (!isPathInside(rootReal, entryReal)) continue
          let dstRootReal = stagedRootBySrc.get(rootReal)
          if (!dstRootReal) {
            const safeName = basename(rootReal).replace(/[^a-zA-Z0-9._-]/g, '_') || `pkg-${++rootIndex}`
            const dstRoot = join(stageDir, 'pkg', `${++rootIndex}-${safeName}`)
            await cloneDirTreeAsync(rootReal, dstRoot)
            dstRootReal = realpathSync(dstRoot)
            sanitizeStagedTree(dstRootReal, rootReal, dstRootReal)
            stagedRootBySrc.set(rootReal, dstRootReal)
          }
          const rel = relative(rootReal, entryReal)
          if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue
          const candidate = join(dstRootReal, rel)
          if (existsSync(candidate)) stagedPath = candidate
        }
      }

      if (!stagedPath) continue
      entries.push(this.buildEntry(input, stagedPath))
    }

    const result: StagedExtensionSet = {
      stageBaseDir: this.stageBaseDir,
      stageDir,
      entries
    }
    this.cachedFingerprint = fingerprint
    this.cachedSet = result
    if (previousDir && previousDir !== stageDir) {
      this.removeDirBestEffort(previousDir)
    }
    return result
  }

  private mapEntriesSync(
    inputs: ExtensionStageInput[],
    stageDir: string,
    stagedRootBySrc: Map<string, string>
  ): StagedExtensionEntry[] {
    const entries: StagedExtensionEntry[] = []
    let rootIndex = 0
    for (const input of inputs) {
      if (!existsSync(input.entryPath)) continue
      let entryReal: string
      try {
        entryReal = realpathSync(input.entryPath)
      } catch {
        continue
      }

      let stagedPath = this.findInStagedRoots(entryReal, stagedRootBySrc)
      if (!stagedPath) {
        const entryStat = lstatSync(entryReal)
        if (entryStat.isFile() && resolve(input.rootDir) === dirname(entryReal)) {
          const fileDir = join(stageDir, 'single', `ext-${++rootIndex}`)
          mkdirSync(fileDir, { recursive: true })
          const dstFile = join(fileDir, basename(entryReal))
          cloneFileSync(entryReal, dstFile)
          stagedPath = realpathSync(dstFile)
        } else {
          let rootReal: string
          try {
            rootReal = realpathSync(input.rootDir)
          } catch {
            continue
          }
          if (!isPathInside(rootReal, entryReal)) continue
          let dstRootReal = stagedRootBySrc.get(rootReal)
          if (!dstRootReal) {
            const safeName = basename(rootReal).replace(/[^a-zA-Z0-9._-]/g, '_') || `pkg-${++rootIndex}`
            const dstRoot = join(stageDir, 'pkg', `${++rootIndex}-${safeName}`)
            cloneDirTreeSync(rootReal, dstRoot)
            dstRootReal = realpathSync(dstRoot)
            sanitizeStagedTree(dstRootReal, rootReal, dstRootReal)
            stagedRootBySrc.set(rootReal, dstRootReal)
          }
          const rel = relative(rootReal, entryReal)
          if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue
          const candidate = join(dstRootReal, rel)
          if (existsSync(candidate)) stagedPath = candidate
        }
      }

      if (!stagedPath) continue
      entries.push(this.buildEntry(input, stagedPath))
    }
    return entries
  }

  private findInStagedRoots(
    entryReal: string,
    stagedRootBySrc: Map<string, string>
  ): string | null {
    for (const [srcRootReal, dstRootReal] of stagedRootBySrc) {
      if (isPathInside(srcRootReal, entryReal)) {
        const rel = relative(srcRootReal, entryReal)
        const candidate = join(dstRootReal, rel)
        if (existsSync(candidate)) return candidate
      }
    }
    return null
  }

  private buildEntry(input: ExtensionStageInput, stagedPath: string): StagedExtensionEntry {
    const displayPath =
      input.source === 'package' && input.packageSource
        ? `${input.packageSource}/${basename(input.entryPath)}`
        : `.piframe/plugins/${input.name}`
    return {
      id: input.id,
      name: input.name,
      originalPath: input.entryPath,
      stagedPath,
      displayPath,
      source: input.source,
      packageSource: input.packageSource
    }
  }

  private allocateStageDir(): string {
    this.generation += 1
    const logicalStageDir = join(
      this.stageBaseDir,
      `${this.vaultHash}-${process.pid}-${this.generation}`
    )
    mkdirSync(logicalStageDir, { recursive: true, mode: 0o700 })
    const stageDir = realpathSync(logicalStageDir)
    this.currentStageDir = stageDir
    return stageDir
  }

  dispose(): void {
    this.invalidate()
    if (this.currentStageDir) {
      this.removeDirBestEffort(this.currentStageDir)
      this.currentStageDir = null
    }
  }

  private removeDirBestEffort(dir: string): void {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore cleanup error
    }
  }
}
