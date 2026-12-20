/**
 * Electron-free Python virtual environment provisioning, inspection, repair, and env hygiene.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { VenvHealthStatus, VenvProgressEvent } from '../../shared/types'

const STRIPPED_ENV_KEYS = new Set([
  'ELECTRON_RUN_AS_NODE',
  'ELECTRON_OVERRIDE_DIST_PATH',
  'ELECTRON_IS_DEV',
  'NODE_OPTIONS',
  'NODE_ENV'
])

const STRIPPED_ENV_PREFIXES = ['npm_', 'ELECTRON_NO_', 'VSCODE_']

export const VENV_STAMP_FILENAME = '.piframe-venv.json'

export interface ChildEnvOptions {
  base: Readonly<Record<string, string | undefined>>
  pathDirs?: string[]
  term?: string
  extra?: Record<string, string | null>
}

export interface VenvStamp {
  version: string
  base: string
  provisioned: boolean
}

export interface VenvInspectionResult {
  status: VenvHealthStatus
  pythonVersion: string
  statusMessage?: string
}

export interface CreateVenvOptions {
  bundledPythonPath: string
  expectedVersion?: string
  signal?: AbortSignal
  onProgress?: (event: VenvProgressEvent) => void
}

export interface CreateVenvResult {
  path: string
  name: string
  pythonVersion: string
}

export interface RepairVenvOptions {
  signal?: AbortSignal
  onProgress?: (event: VenvProgressEvent) => void
}

/** Prepends directories to PATH, preserving order and dropping duplicates and blanks. */
export function mergePath(dirs: string[], basePath: string): string {
  const seen = new Set<string>()
  const out: string[] = []
  for (const dir of [...dirs, ...basePath.split(':')]) {
    const trimmed = dir.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out.join(':')
}

/** Builds a clean child-process environment stripped of Electron, Node, npm, and VS Code variables. */
export function childEnv(options: ChildEnvOptions): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(options.base)) {
    if (value === undefined) continue
    if (STRIPPED_ENV_KEYS.has(key)) continue
    if (STRIPPED_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))) continue
    env[key] = value
  }

  env['PATH'] = mergePath(options.pathDirs ?? [], env['PATH'] ?? '')
  if (!env['LANG']) {
    env['LANG'] = 'en_US.UTF-8'
  }
  if (options.term) {
    env['TERM'] = options.term
  } else {
    delete env['TERM']
  }

  for (const [key, value] of Object.entries(options.extra ?? {})) {
    if (value === null) {
      delete env[key]
    } else {
      env[key] = value
    }
  }
  return env
}

/** Returns the `bin` directory inside a virtual environment. */
export function venvBinDir(venvDir: string): string {
  return join(venvDir, 'bin')
}

/** Returns the Python executable path inside a virtual environment. */
export function venvPython(venvDir: string): string {
  return join(venvDir, 'bin', 'python')
}

/** Builds a clean process environment configured for running code inside a Python virtual environment. */
export function notebookProcessEnv(venvDir: string): Record<string, string> {
  return childEnv({
    base: process.env,
    pathDirs: [venvBinDir(venvDir)],
    extra: {
      PYTHONHOME: null,
      PYTHONPATH: null,
      PYTHONNOUSERSITE: '1',
      VIRTUAL_ENV: venvDir,
      PYTHONUNBUFFERED: '1',
      PYTHONIOENCODING: 'utf-8',
      MPLBACKEND: 'Agg'
    }
  })
}

/** Validates a virtual environment folder name (single safe path segment). */
export function validateVenvName(name: string): string {
  const trimmed = name.trim()
  if (trimmed.length === 0) {
    throw new Error('Virtual environment name must not be empty.')
  }
  if (trimmed === '.' || trimmed === '..') {
    throw new Error(`Invalid virtual environment name: "${name}".`)
  }
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0')) {
    throw new Error('Virtual environment name must not contain path separators.')
  }
  return trimmed
}

function runPythonProbe(
  executable: string,
  args: string[],
  signal?: AbortSignal,
  timeout = 15_000
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      executable,
      args,
      {
        signal,
        timeout,
        env: childEnv({
          base: process.env,
          extra: {
            PYTHONHOME: null,
            PYTHONPATH: null,
            PYTHONNOUSERSITE: '1'
          }
        }),
        maxBuffer: 1024 * 1024
      },
      (error, stdout, stderr) => {
        if (error) {
          const message = String(stderr || error.message).trim()
          reject(new Error(message || 'Python probe failed.'))
          return
        }
        resolve(stdout.trim())
      }
    )
  })
}

async function probeBundledInterpreter(
  bundledPythonPath: string,
  signal?: AbortSignal
): Promise<{ version: string; base: string }> {
  if (!existsSync(bundledPythonPath)) {
    throw new Error(
      `Bundled Python interpreter not found at ${bundledPythonPath}. Run "npm run prepare:python" first.`
    )
  }
  const raw = await runPythonProbe(
    bundledPythonPath,
    [
      '-I',
      '-B',
      '-c',
      'import sys, os, json, venv, ensurepip; print(json.dumps(["%d.%d.%d" % sys.version_info[:3], os.path.realpath(sys.prefix)]))'
    ],
    signal
  )
  const parsed = JSON.parse(raw) as [string, string]
  return { version: parsed[0], base: parsed[1] }
}

function readVenvStamp(venvDir: string): VenvStamp | null {
  const stampPath = join(venvDir, VENV_STAMP_FILENAME)
  if (!existsSync(stampPath)) {
    return null
  }
  try {
    const parsed = JSON.parse(readFileSync(stampPath, 'utf8')) as Partial<VenvStamp>
    if (typeof parsed.version === 'string' && typeof parsed.base === 'string') {
      return {
        version: parsed.version,
        base: parsed.base,
        provisioned: parsed.provisioned !== false
      }
    }
    return null
  } catch {
    return null
  }
}

function majorMinor(version: string): string {
  return version.split('.').slice(0, 2).join('.')
}

function acquirePidLock(lockPath: string): () => void {
  const createLock = (): void => {
    const fd = openSync(lockPath, 'wx')
    try {
      writeFileSync(fd, String(process.pid))
    } finally {
      closeSync(fd)
    }
  }

  try {
    createLock()
  } catch {
    let existingPid = 0
    try {
      existingPid = Number(readFileSync(lockPath, 'utf8').trim())
    } catch {
      existingPid = 0
    }
    if (existingPid > 0) {
      let alive = true
      try {
        process.kill(existingPid, 0)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ESRCH') {
          alive = false
        }
      }
      if (alive) {
        throw new Error('Another operation is already modifying this virtual environment. Retry shortly.')
      }
    }
    try {
      unlinkSync(lockPath)
    } catch {
      // Ignore race if lock was already removed.
    }
    createLock()
  }

  return () => {
    try {
      unlinkSync(lockPath)
    } catch {
      // Ignore already-removed lock.
    }
  }
}

function venvLockPath(targetPath: string): string {
  const digest = createHash('sha256').update(targetPath).digest('hex').slice(0, 24)
  return join(tmpdir(), `piframe-venv-${digest}.lock`)
}

/** Resolves the Python executable inside a venv (`bin/python` or `bin/python3`), including broken symlinks. */
export function resolveVenvExecutable(venvDir: string): string | null {
  const candidates = [venvPython(venvDir), join(venvBinDir(venvDir), 'python3')]
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate
    }
  }
  for (const candidate of candidates) {
    if (lstatSync(candidate, { throwIfNoEntry: false })) {
      return candidate
    }
  }
  return null
}

/** Inspects a Python virtual environment directory for health, version, and repairability. */
export async function inspectVenv(
  venvDir: string,
  bundledPythonPath?: string
): Promise<VenvInspectionResult> {
  if (!existsSync(venvDir)) {
    return {
      status: 'missing',
      pythonVersion: '',
      statusMessage: 'Virtual environment directory does not exist.'
    }
  }

  try {
    if (!statSync(venvDir).isDirectory()) {
      return {
        status: 'invalid',
        pythonVersion: '',
        statusMessage: 'Path is not a directory.'
      }
    }
  } catch {
    return {
      status: 'missing',
      pythonVersion: '',
      statusMessage: 'Virtual environment directory cannot be accessed.'
    }
  }

  const pyvenvCfg = join(venvDir, 'pyvenv.cfg')
  const stamp = readVenvStamp(venvDir)
  if (!existsSync(pyvenvCfg)) {
    return {
      status: 'invalid',
      pythonVersion: stamp?.version ?? '',
      statusMessage: 'Directory is not a Python virtual environment (missing pyvenv.cfg).'
    }
  }

  const exePath = resolveVenvExecutable(venvDir)
  if (!exePath) {
    if (stamp) {
      return {
        status: 'needs-repair',
        pythonVersion: stamp.version,
        statusMessage: 'Virtual environment interpreter link is missing. Repair to restore it.'
      }
    }
    return {
      status: 'invalid',
      pythonVersion: '',
      statusMessage: 'Virtual environment is missing bin/python.'
    }
  }

  // Detect a broken interpreter symlink (e.g. after moving the app bundle).
  if (!existsSync(exePath)) {
    if (stamp) {
      return {
        status: 'needs-repair',
        pythonVersion: stamp.version,
        statusMessage: 'Bundled Python symlink is broken (app may have moved). Repair to relink.'
      }
    }
    return {
      status: 'invalid',
      pythonVersion: '',
      statusMessage: 'Python interpreter symlink in this virtual environment is broken.'
    }
  }

  let bundledBase: string | null = null
  let bundledVersion: string | null = null
  if (bundledPythonPath && existsSync(bundledPythonPath)) {
    try {
      const info = await probeBundledInterpreter(bundledPythonPath)
      bundledBase = info.base
      bundledVersion = info.version
    } catch {
      // Bundled python unavailable; continue inspecting existing venv on its own.
    }
  }

  try {
    const raw = await runPythonProbe(exePath, [
      '-c',
      'import sys, os, json, pip; print(json.dumps(["%d.%d.%d" % sys.version_info[:3], os.path.realpath(sys.base_prefix), sys.prefix != sys.base_prefix, os.path.realpath(sys.prefix)]))'
    ])
    const [pythonVersion, realBasePrefix, isVenv, realPrefix] = JSON.parse(raw) as [
      string,
      string,
      boolean,
      string
    ]
    const expectedPrefix = realpathSync(venvDir)

    if (!isVenv || realPrefix !== expectedPrefix) {
      if (stamp) {
        return {
          status: 'needs-repair',
          pythonVersion,
          statusMessage: 'Virtual environment prefix does not match its directory. Repair to relink.'
        }
      }
      return {
        status: 'invalid',
        pythonVersion,
        statusMessage: 'Interpreter is not isolated to this virtual environment.'
      }
    }

    if (
      stamp &&
      bundledBase !== null &&
      bundledVersion !== null &&
      majorMinor(pythonVersion) === majorMinor(bundledVersion) &&
      realBasePrefix !== bundledBase
    ) {
      return {
        status: 'needs-repair',
        pythonVersion,
        statusMessage: 'Virtual environment still points to a previous app location. Repair to relink.'
      }
    }

    return {
      status: 'ready',
      pythonVersion
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (stamp) {
      return {
        status: 'needs-repair',
        pythonVersion: stamp.version,
        statusMessage: `Virtual environment probe failed: ${message}`
      }
    }
    return {
      status: 'invalid',
      pythonVersion: '',
      statusMessage: `Virtual environment failed health check: ${message}`
    }
  }
}

/** Creates a new virtual environment using ONLY the bundled Python interpreter. */
export async function createVenv(
  parentDir: string,
  name: string,
  options: CreateVenvOptions
): Promise<CreateVenvResult> {
  const validName = validateVenvName(name)
  if (!existsSync(parentDir) || !statSync(parentDir).isDirectory()) {
    throw new Error(`Parent directory does not exist: ${parentDir}`)
  }

  const resolvedParent = realpathSync(parentDir)
  const targetPath = join(resolvedParent, validName)

  if (existsSync(targetPath)) {
    const st = lstatSync(targetPath)
    if (!st.isDirectory()) {
      throw new Error(`Target path already exists and is not a directory: ${targetPath}`)
    }
    if (readdirSync(targetPath).length > 0) {
      throw new Error(`Target directory already exists and is not empty: ${targetPath}`)
    }
  }

  const emitProgress = (stage: VenvProgressEvent['stage'], message: string): void => {
    options.onProgress?.({ targetPath, stage, message })
  }

  mkdirSync(dirname(targetPath), { recursive: true })
  const releaseLock = acquirePidLock(venvLockPath(targetPath))

  try {
    emitProgress('creating', `Creating virtual environment "${validName}"...`)
    const bundled = await probeBundledInterpreter(options.bundledPythonPath, options.signal)
    if (options.expectedVersion && bundled.version !== options.expectedVersion) {
      throw new Error(
        `Bundled Python version mismatch: expected ${options.expectedVersion}, found ${bundled.version}.`
      )
    }

    options.signal?.throwIfAborted()
    await runPythonProbe(options.bundledPythonPath, ['-m', 'venv', targetPath], options.signal, 180_000)

    const stamp: VenvStamp = {
      version: bundled.version,
      base: bundled.base,
      provisioned: true
    }
    writeFileSync(join(targetPath, VENV_STAMP_FILENAME), `${JSON.stringify(stamp, null, 2)}\n`)

    emitProgress('verifying', 'Verifying Python interpreter and pip...')
    const health = await inspectVenv(targetPath, options.bundledPythonPath)
    if (health.status !== 'ready') {
      throw new Error(health.statusMessage ?? 'Created virtual environment failed verification.')
    }

    emitProgress('ready', `Python ${health.pythonVersion} environment is ready.`)
    return {
      path: targetPath,
      name: validName,
      pythonVersion: health.pythonVersion
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    emitProgress('error', message)
    throw error
  } finally {
    releaseLock()
  }
}

/** Repairs a bundled-Python virtual environment offline while preserving installed site-packages. */
export async function repairVenv(
  venvDir: string,
  bundledPythonPath: string,
  options?: RepairVenvOptions
): Promise<VenvInspectionResult> {
  if (!existsSync(venvDir) || !statSync(venvDir).isDirectory()) {
    throw new Error(`Virtual environment directory does not exist: ${venvDir}`)
  }

  const resolvedVenv = realpathSync(venvDir)
  const pyvenvCfg = join(resolvedVenv, 'pyvenv.cfg')
  const stamp = readVenvStamp(resolvedVenv)
  if (!existsSync(pyvenvCfg) && !stamp) {
    throw new Error('Directory is not a Python virtual environment and cannot be repaired.')
  }

  const emitProgress = (stage: VenvProgressEvent['stage'], message: string): void => {
    options?.onProgress?.({ targetPath: resolvedVenv, stage, message })
  }

  const releaseLock = acquirePidLock(venvLockPath(resolvedVenv))
  try {
    emitProgress('creating', 'Relinking virtual environment to bundled Python...')
    const bundled = await probeBundledInterpreter(bundledPythonPath, options?.signal)
    if (stamp && majorMinor(stamp.version) !== majorMinor(bundled.version)) {
      throw new Error(
        `Cannot repair Python ${stamp.version} environment with bundled Python ${bundled.version}. Create a new virtual environment instead.`
      )
    }

    // `venv --upgrade` leaves existing interpreter symlinks untouched. Unlink only
    // app-owned python symlinks so a moved app cannot retain stale targets.
    const mm = majorMinor(bundled.version)
    for (const linkName of ['python', 'python3', `python${mm}`]) {
      const linkPath = join(venvBinDir(resolvedVenv), linkName)
      if (lstatSync(linkPath, { throwIfNoEntry: false })?.isSymbolicLink()) {
        unlinkSync(linkPath)
      }
    }

    // Offline upgrade: no --clear and no --upgrade-deps, preserving site-packages.
    await runPythonProbe(
      bundledPythonPath,
      ['-m', 'venv', '--upgrade', resolvedVenv],
      options?.signal,
      180_000
    )

    const updatedStamp: VenvStamp = {
      version: bundled.version,
      base: bundled.base,
      provisioned: true
    }
    writeFileSync(
      join(resolvedVenv, VENV_STAMP_FILENAME),
      `${JSON.stringify(updatedStamp, null, 2)}\n`
    )

    emitProgress('verifying', 'Verifying repaired virtual environment...')
    const health = await inspectVenv(resolvedVenv, bundledPythonPath)
    if (health.status !== 'ready') {
      throw new Error(health.statusMessage ?? 'Repaired virtual environment failed verification.')
    }

    emitProgress('ready', `Repaired Python ${health.pythonVersion} environment.`)
    return health
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    emitProgress('error', message)
    throw error
  } finally {
    releaseLock()
  }
}
