/**
 * Materialized APFS CoW Shadow Workspace + macOS Seatbelt (`sandbox-exec`) confinement.
 *
 * Ensures terminal/bash commands and ripgrep/grep run strictly as if excluded files
 * and folders do not exist:
 *   1. Only explicitly allowlisted files/folders are materialized into a shadow root
 *      (via APFS `cp -c` CoW clone on macOS, falling back to regular copy).
 *   2. macOS Seatbelt denies all file-read* and file-write* on the real vault path
 *      and sensitive host directories while allowing the shadow root.
 *   3. Post-command sync applies allowed mutations back to the real vault cleanly.
 */

import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { normalizeVaultRelPath, type VaultAccessPort } from './types'

export interface ShadowExecOptions {
  onData?: (chunk: Buffer) => void
  signal?: AbortSignal
  timeout?: number
  env?: NodeJS.ProcessEnv
}

export interface ShadowExecResult {
  exitCode: number | null
  changedPaths: string[]
}

interface BaselineEntry {
  hash: string
  mtimeMs: number
  size: number
}

const SENSITIVE_ENV_PATTERNS = [
  /API_KEY$/i,
  /SECRET/i,
  /TOKEN$/i,
  /^AWS_/i,
  /^AZURE_/i,
  /^GOOGLE_APPLICATION_CREDENTIALS$/i,
  /^ANTHROPIC_/i,
  /^OPENAI_/i,
  /^GEMINI_/i,
  /^OPENROUTER_/i,
  /^PI_AUTH/i
]

const VIRTUAL_WORKSPACE_LABEL = '/workspace'

function hashBuffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

function hashFile(filePath: string): string {
  return hashBuffer(readFileSync(filePath))
}

function escapeSchemeString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function isPathInside(rootReal: string, candidateReal: string): boolean {
  if (candidateReal === rootReal) return true
  const prefix = rootReal.endsWith(sep) ? rootReal : rootReal + sep
  return candidateReal.startsWith(prefix)
}

function toPosixRel(rootDir: string, absPath: string): string {
  return relative(rootDir, absPath).split(sep).join('/')
}

function cloneOrCopyFile(srcAbs: string, dstAbs: string): void {
  mkdirSync(dirname(dstAbs), { recursive: true })
  if (existsSync(dstAbs)) {
    unlinkSync(dstAbs)
  }
  if (process.platform === 'darwin') {
    const res = spawnSync('/bin/cp', ['-c', srcAbs, dstAbs], { stdio: 'ignore' })
    if (res.status === 0) return
  }
  copyFileSync(srcAbs, dstAbs)
}

function atomicWriteFile(dstAbs: string, content: Buffer): void {
  mkdirSync(dirname(dstAbs), { recursive: true })
  const tmpFile = `${dstAbs}.${process.pid}.${randomUUID().slice(0, 8)}.piframe.tmp`
  writeFileSync(tmpFile, content)
  try {
    // renameSync atomically replaces dstAbs on POSIX
    const res = spawnSync('/bin/mv', ['-f', tmpFile, dstAbs], { stdio: 'ignore' })
    if (res.status !== 0) {
      copyFileSync(tmpFile, dstAbs)
      unlinkSync(tmpFile)
    }
  } catch (err) {
    if (existsSync(tmpFile)) {
      try {
        unlinkSync(tmpFile)
      } catch {
        // ignore cleanup error
      }
    }
    throw err
  }
}

function sanitizeEnv(extraEnv?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...process.env, ...(extraEnv ?? {}) }
  const clean: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(merged)) {
    if (value === undefined) continue
    if (SENSITIVE_ENV_PATTERNS.some((pattern) => pattern.test(key))) continue
    clean[key] = value
  }
  clean.PWD = VIRTUAL_WORKSPACE_LABEL
  return clean
}

export function generateSeatbeltProfile(realVaultPath: string, shadowRoot: string): string {
  const vaultPaths = new Set<string>([resolve(realVaultPath)])
  try {
    vaultPaths.add(realpathSync(realVaultPath))
  } catch {
    // Vault path may not exist in synthetic tests
  }

  const shadowPaths = new Set<string>([resolve(shadowRoot)])
  try {
    shadowPaths.add(realpathSync(shadowRoot))
  } catch {
    // Shadow root may not exist yet
  }

  const home = homedir()
  const homeReal = (() => {
    try {
      return realpathSync(home)
    } catch {
      return home
    }
  })()

  const deniedSubpaths = new Set<string>()
  for (const vp of vaultPaths) {
    deniedSubpaths.add(vp)
    deniedSubpaths.add(join(vp, '.piframe'))
  }
  for (const base of [home, homeReal]) {
    deniedSubpaths.add(join(base, '.ssh'))
    deniedSubpaths.add(join(base, '.aws'))
    deniedSubpaths.add(join(base, '.gnupg'))
    deniedSubpaths.add(join(base, '.kube'))
    deniedSubpaths.add(join(base, '.pi', 'agent', 'auth.json'))
    deniedSubpaths.add(join(base, 'Library', 'Keychains'))
  }

  const lines: string[] = [
    '(version 1)',
    '(allow default)',
    ';; Deny all access to the real vault and sensitive host credential stores'
  ]

  for (const denied of deniedSubpaths) {
    const escaped = escapeSchemeString(denied)
    lines.push(`(deny file-read* file-write* (subpath "${escaped}"))`)
  }

  lines.push(';; Explicitly allow the materialized shadow workspace (last matching rule wins)')
  for (const allowed of shadowPaths) {
    const escaped = escapeSchemeString(allowed)
    lines.push(`(allow file-read* file-write* (subpath "${escaped}"))`)
  }

  return lines.join('\n') + '\n'
}

export class ShadowWorkspace {
  private readonly vault: VaultAccessPort
  private readonly id: string
  private readonly shadowBaseDir: string
  private readonly shadowRootLogical: string
  private shadowRootReal: string
  private profilePath: string
  private baseline = new Map<string, BaselineEntry>()
  private disposed = false

  constructor(vault: VaultAccessPort, sessionId = randomUUID().slice(0, 12)) {
    this.vault = vault
    this.id = sessionId
    const vaultPath = vault.getVaultPath() ?? 'no-vault'
    const vaultHash = createHash('sha256').update(vaultPath).digest('hex').slice(0, 12)
    this.shadowBaseDir = join(tmpdir(), 'piframe-shadow')
    mkdirSync(this.shadowBaseDir, { recursive: true, mode: 0o700 })

    this.shadowRootLogical = join(this.shadowBaseDir, `${vaultHash}-${this.id}`)
    mkdirSync(this.shadowRootLogical, { recursive: true, mode: 0o700 })
    this.shadowRootReal = realpathSync(this.shadowRootLogical)
    this.profilePath = join(this.shadowBaseDir, `${vaultHash}-${this.id}.sb`)
  }

  getShadowRoot(): string {
    return this.shadowRootReal
  }

  /**
   * Reconcile the shadow directory so it contains ONLY currently allowlisted vault files
   * and allowlisted folders. Never copies symlinks escaping ContextScope, never includes .piframe/.
   */
  syncFromVault(): void {
    if (this.disposed) throw new Error('ShadowWorkspace has been disposed')
    mkdirSync(this.shadowRootReal, { recursive: true, mode: 0o700 })

    const vaultPath = this.vault.getVaultPath()
    if (!vaultPath || !existsSync(vaultPath)) {
      this.clearShadowContents()
      this.baseline.clear()
      return
    }

    const vaultReal = realpathSync(vaultPath)
    const scope = this.vault.getContextScope()
    const explicitGitAllowed = scope.entries.some(
      (entry) => entry.path === '.git' || entry.path.startsWith('.git/')
    )

    const expectedFiles = new Map<string, string>() // relPath -> real source abs path
    for (const rawRel of scope.resolvedFiles) {
      const rel = normalizeVaultRelPath(rawRel)
      if (!rel) continue
      if (rel === '.piframe' || rel.startsWith('.piframe/')) continue
      if (!explicitGitAllowed && (rel === '.git' || rel.startsWith('.git/'))) continue
      if (!this.vault.isPathInContext(rel)) continue

      const candidateAbs = resolve(vaultReal, rel)
      if (!existsSync(candidateAbs)) continue

      try {
        const lstat = lstatSync(candidateAbs)
        if (lstat.isSymbolicLink()) {
          const targetReal = realpathSync(candidateAbs)
          if (!isPathInside(vaultReal, targetReal)) continue
          const targetRel = toPosixRel(vaultReal, targetReal)
          if (!this.vault.isPathInContext(targetRel)) continue
          const targetStat = statSync(targetReal)
          if (!targetStat.isFile()) continue
          expectedFiles.set(rel, targetReal)
          continue
        }
        if (!lstat.isFile()) continue
        const candidateReal = realpathSync(candidateAbs)
        if (!isPathInside(vaultReal, candidateReal)) continue
        expectedFiles.set(rel, candidateReal)
      } catch {
        continue
      }
    }

    const expectedDirs = new Set<string>()
    for (const entry of scope.entries) {
      const rel = normalizeVaultRelPath(entry.path)
      if (!rel) continue
      if (rel === '.piframe' || rel.startsWith('.piframe/')) continue
      if (!explicitGitAllowed && (rel === '.git' || rel.startsWith('.git/'))) continue
      if (entry.kind === 'folder') {
        this.addDirAndAncestors(expectedDirs, rel)
      } else {
        const parent = dirname(rel)
        if (parent && parent !== '.') this.addDirAndAncestors(expectedDirs, parent)
      }
    }
    for (const rel of expectedFiles.keys()) {
      const parent = dirname(rel)
      if (parent && parent !== '.') this.addDirAndAncestors(expectedDirs, parent)
    }

    // Remove anything in shadowRoot that is no longer expected
    this.pruneUnexpected(this.shadowRootReal, '', expectedFiles, expectedDirs)

    // Ensure expected directories exist
    for (const dirRel of expectedDirs) {
      mkdirSync(join(this.shadowRootReal, dirRel), { recursive: true })
    }

    // Materialize/update expected files and build baseline
    const nextBaseline = new Map<string, BaselineEntry>()
    for (const [rel, srcReal] of expectedFiles) {
      const dstAbs = join(this.shadowRootReal, rel)
      const srcHash = hashFile(srcReal)
      const srcStat = statSync(srcReal)
      let needsCopy = true
      if (existsSync(dstAbs)) {
        try {
          const dstLstat = lstatSync(dstAbs)
          if (dstLstat.isFile() && !dstLstat.isSymbolicLink() && hashFile(dstAbs) === srcHash) {
            needsCopy = false
          }
        } catch {
          needsCopy = true
        }
      }
      if (needsCopy) {
        cloneOrCopyFile(srcReal, dstAbs)
      }
      const dstStat = statSync(dstAbs)
      nextBaseline.set(rel, {
        hash: srcHash,
        mtimeMs: dstStat.mtimeMs,
        size: srcStat.size
      })
    }

    this.baseline = nextBaseline
  }

  /**
   * Diff shadowRoot against baseline and apply allowed mutations back to the real vault.
   */
  syncBackToVault(): string[] {
    if (this.disposed) return []
    const vaultPath = this.vault.getVaultPath()
    if (!vaultPath || !existsSync(vaultPath)) return []
    const vaultReal = realpathSync(vaultPath)

    const currentShadowFiles = new Map<string, string>() // relPath -> abs path in shadow
    this.collectShadowFiles(this.shadowRootReal, '', currentShadowFiles)

    const changedPaths: string[] = []

    // 1. Handle modified and newly created files in shadow
    for (const [rel, shadowAbs] of currentShadowFiles) {
      if (rel === '.piframe' || rel.startsWith('.piframe/')) {
        rmSync(shadowAbs, { force: true })
        continue
      }

      const content = readFileSync(shadowAbs)
      const newHash = hashBuffer(content)
      const prev = this.baseline.get(rel)

      if (prev) {
        if (newHash !== prev.hash && this.vault.isPathInContext(rel)) {
          const targetAbs = resolve(vaultReal, rel)
          if (isPathInside(vaultReal, targetAbs)) {
            atomicWriteFile(targetAbs, content)
            changedPaths.push(rel)
            this.baseline.set(rel, {
              hash: newHash,
              mtimeMs: statSync(shadowAbs).mtimeMs,
              size: content.length
            })
          }
        }
      } else {
        // Newly created file: permit ONLY inside explicitly allowlisted folders
        if (this.vault.canCreateFileAt(rel)) {
          const targetAbs = resolve(vaultReal, rel)
          if (isPathInside(vaultReal, targetAbs)) {
            atomicWriteFile(targetAbs, content)
            changedPaths.push(rel)
            this.baseline.set(rel, {
              hash: newHash,
              mtimeMs: statSync(shadowAbs).mtimeMs,
              size: content.length
            })
          }
        } else {
          // Discard disallowed creation from shadow so it does not linger
          rmSync(shadowAbs, { force: true })
        }
      }
    }

    // 2. Handle deletions of previously materialized allowlisted files
    for (const rel of [...this.baseline.keys()]) {
      if (!currentShadowFiles.has(rel) && this.vault.isPathInContext(rel)) {
        const targetAbs = resolve(vaultReal, rel)
        if (isPathInside(vaultReal, targetAbs) && existsSync(targetAbs)) {
          rmSync(targetAbs, { force: true })
          changedPaths.push(rel)
        }
        this.baseline.delete(rel)
      }
    }

    if (changedPaths.length > 0) {
      this.vault.onFilesModifiedByAi(changedPaths)
    }

    return changedPaths
  }

  /**
   * Rewrite any leaked shadow root or real vault paths in command output.
   */
  scrubOutput(text: string): string {
    let scrubbed = text
    const vaultPath = this.vault.getVaultPath()
    const replacements: Array<[string, string]> = [
      [this.shadowRootReal, VIRTUAL_WORKSPACE_LABEL],
      [this.shadowRootLogical, VIRTUAL_WORKSPACE_LABEL]
    ]
    if (vaultPath) {
      replacements.push([resolve(vaultPath), VIRTUAL_WORKSPACE_LABEL])
      try {
        replacements.push([realpathSync(vaultPath), VIRTUAL_WORKSPACE_LABEL])
      } catch {
        // ignore
      }
    }
    // Longest paths first to avoid partial replacement
    replacements.sort((a, b) => b[0].length - a[0].length)
    for (const [needle, replacement] of replacements) {
      if (needle && scrubbed.includes(needle)) {
        scrubbed = scrubbed.split(needle).join(replacement)
      }
    }
    return scrubbed
  }

  /**
   * Execute a shell command confined to the shadow workspace.
   */
  async execSandboxed(command: string, opts: ShadowExecOptions = {}): Promise<ShadowExecResult> {
    if (this.disposed) throw new Error('ShadowWorkspace has been disposed')
    const vaultPath = this.vault.getVaultPath()
    if (!vaultPath) {
      throw new Error('No vault is currently open')
    }

    this.syncFromVault()

    const env = sanitizeEnv(opts.env)
    let spawnBin = '/bin/bash'
    let spawnArgs = ['-c', command]

    if (process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec')) {
      const profile = generateSeatbeltProfile(vaultPath, this.shadowRootReal)
      writeFileSync(this.profilePath, profile, { encoding: 'utf-8', mode: 0o600 })
      spawnBin = '/usr/bin/sandbox-exec'
      spawnArgs = ['-f', this.profilePath, '/bin/bash', '-c', command]
    }

    let exitCode: number | null = null
    let changedPaths: string[] = []
    try {
      exitCode = await new Promise<number | null>((resolvePromise, rejectPromise) => {
        if (opts.signal?.aborted) {
          rejectPromise(new Error('aborted'))
          return
        }

        const child = spawn(spawnBin, spawnArgs, {
          cwd: this.shadowRootReal,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: true
        })

        let timedOut = false
        let aborted = false
        let timer: NodeJS.Timeout | undefined

        const killTree = (): void => {
          if (child.pid !== undefined) {
            try {
              process.kill(-child.pid, 'SIGKILL')
            } catch {
              try {
                child.kill('SIGKILL')
              } catch {
                // ignore
              }
            }
          }
        }

        const onAbort = (): void => {
          aborted = true
          killTree()
        }

        if (opts.signal) {
          opts.signal.addEventListener('abort', onAbort, { once: true })
        }

        if (opts.timeout && opts.timeout > 0) {
          timer = setTimeout(() => {
            timedOut = true
            killTree()
          }, opts.timeout * 1000)
        }

        const emitChunk = (chunk: Buffer): void => {
          if (!opts.onData) return
          const cleaned = this.scrubOutput(chunk.toString('utf-8'))
          opts.onData(Buffer.from(cleaned, 'utf-8'))
        }

        child.stdout?.on('data', emitChunk)
        child.stderr?.on('data', emitChunk)

        child.on('error', (err) => {
          if (timer) clearTimeout(timer)
          opts.signal?.removeEventListener('abort', onAbort)
          rejectPromise(err)
        })

        child.on('close', (code, signalName) => {
          if (timer) clearTimeout(timer)
          opts.signal?.removeEventListener('abort', onAbort)
          if (aborted) {
            rejectPromise(new Error('aborted'))
            return
          }
          if (timedOut) {
            rejectPromise(new Error(`timeout:${opts.timeout}`))
            return
          }
          if (code !== null) {
            resolvePromise(code)
          } else if (signalName) {
            resolvePromise(128)
          } else {
            resolvePromise(null)
          }
        })
      })
    } finally {
      changedPaths = this.syncBackToVault()
    }

    return { exitCode, changedPaths }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.baseline.clear()
    try {
      rmSync(this.shadowRootReal, { recursive: true, force: true })
    } catch {
      // ignore cleanup error
    }
    try {
      if (existsSync(this.profilePath)) unlinkSync(this.profilePath)
    } catch {
      // ignore cleanup error
    }
  }

  private addDirAndAncestors(target: Set<string>, dirRel: string): void {
    let cur = dirRel
    while (cur && cur !== '.') {
      target.add(cur)
      const parent = dirname(cur)
      if (parent === cur) break
      cur = parent
    }
  }

  private clearShadowContents(): void {
    if (!existsSync(this.shadowRootReal)) return
    for (const name of readdirSync(this.shadowRootReal)) {
      rmSync(join(this.shadowRootReal, name), { recursive: true, force: true })
    }
  }

  private pruneUnexpected(
    absDir: string,
    relDir: string,
    expectedFiles: Map<string, string>,
    expectedDirs: Set<string>
  ): void {
    if (!existsSync(absDir)) return
    for (const entry of readdirSync(absDir)) {
      const absChild = join(absDir, entry)
      const relChild = relDir ? `${relDir}/${entry}` : entry
      let stat
      try {
        stat = lstatSync(absChild)
      } catch {
        continue
      }
      if (stat.isSymbolicLink()) {
        unlinkSync(absChild)
        continue
      }
      if (stat.isDirectory()) {
        if (!expectedDirs.has(relChild)) {
          rmSync(absChild, { recursive: true, force: true })
        } else {
          this.pruneUnexpected(absChild, relChild, expectedFiles, expectedDirs)
        }
      } else if (!expectedFiles.has(relChild)) {
        unlinkSync(absChild)
      }
    }
  }

  private collectShadowFiles(absDir: string, relDir: string, out: Map<string, string>): void {
    if (!existsSync(absDir)) return
    for (const entry of readdirSync(absDir)) {
      const absChild = join(absDir, entry)
      const relChild = relDir ? `${relDir}/${entry}` : entry
      let stat
      try {
        stat = lstatSync(absChild)
      } catch {
        continue
      }
      // Never follow or sync back symlinks created inside shadow
      if (stat.isSymbolicLink()) {
        unlinkSync(absChild)
        continue
      }
      if (stat.isDirectory()) {
        this.collectShadowFiles(absChild, relChild, out)
      } else if (stat.isFile()) {
        const realChild = realpathSync(absChild)
        if (isPathInside(this.shadowRootReal, realChild)) {
          out.set(relChild, realChild)
        }
      }
    }
  }
}

/**
 * Resolve a user/model-supplied path against a root directory without escaping.
 */
export function resolveToRootRelPath(inputPath: string, rootDir: string): string | null {
  if (!inputPath || inputPath === '.') return ''
  if (inputPath.includes('\0')) return null

  const rootResolved = resolve(rootDir)
  let rootReal = rootResolved
  try {
    rootReal = realpathSync(rootResolved)
  } catch {
    // ignore
  }

  const candidate = isAbsolute(inputPath)
    ? resolve(inputPath)
    : resolve(rootResolved, inputPath)

  // Check against both logical and real root
  const relLogical = relative(rootResolved, candidate)
  if (!relLogical.startsWith('..') && !isAbsolute(relLogical)) {
    return normalizeVaultRelPath(relLogical.split(sep).join('/'))
  }
  const relReal = relative(rootReal, candidate)
  if (!relReal.startsWith('..') && !isAbsolute(relReal)) {
    return normalizeVaultRelPath(relReal.split(sep).join('/'))
  }
  return null
}
