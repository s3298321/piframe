/**
 * Existing Python 3 environment discovery, validation, and child-process environment hygiene.
 *
 * STRICT POLICY: Never bundles, downloads, or provisions Python. Only discovers and validates
 * existing Python 3 interpreters already installed on the user's machine.
 */

import { execFile } from 'node:child_process'
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  readdirSync,
  realpathSync,
  statSync
} from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import type { PythonEnvKind, PythonEnvironment } from '../shared/types'

const STRIPPED_ENV_KEYS = new Set([
  'ELECTRON_RUN_AS_NODE',
  'ELECTRON_OVERRIDE_DIST_PATH',
  'ELECTRON_IS_DEV',
  'NODE_OPTIONS',
  'NODE_ENV'
])

const STRIPPED_ENV_PREFIXES = ['npm_', 'ELECTRON_NO_', 'VSCODE_']

const PROJECT_SKIP_DIRS = new Set([
  '.git',
  '.pi',
  '.piframe',
  'node_modules',
  'dist',
  'build',
  'out',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache'
])

const COMMON_VENV_DIR_NAMES = new Set(['.venv', 'venv', 'env', '.env'])

const PYTHON_BINARY_NAMES = [
  'python3',
  'python',
  'python3.14',
  'python3.13',
  'python3.12',
  'python3.11',
  'python3.10',
  'python3.9',
  'python3.8'
]

const PROBE_SCRIPT = [
  'import json, os, sys',
  'prefix = sys.prefix',
  'base_prefix = getattr(sys, "base_prefix", prefix)',
  'real_prefix = getattr(sys, "real_prefix", None)',
  'is_venv = (prefix != base_prefix) or (real_prefix is not None) or os.path.exists(os.path.join(prefix, "pyvenv.cfg"))',
  'is_conda = os.path.exists(os.path.join(prefix, "conda-meta"))',
  'print(json.dumps({',
  '  "version": ".".join(str(x) for x in sys.version_info[:3]),',
  '  "major": int(sys.version_info[0]),',
  '  "minor": int(sys.version_info[1]),',
  '  "executable": sys.executable,',
  '  "prefix": prefix,',
  '  "basePrefix": base_prefix,',
  '  "isVenv": bool(is_venv),',
  '  "isConda": bool(is_conda)',
  '}))'
].join('\n')

export interface ChildEnvOptions {
  base: Readonly<Record<string, string | undefined>>
  pathDirs?: string[]
  term?: string
  extra?: Record<string, string | null>
}

export interface DiscoverPythonOptions {
  projectPath?: string | null
  customEnvs?: Array<{ pythonPath: string; label?: string }>
  extraSearchDirs?: string[]
  /** Skip scanning PATH/Homebrew/conda/pyenv/system locations (useful in isolated tests). */
  skipSystemScan?: boolean
  env?: Readonly<Record<string, string | undefined>>
  homeDir?: string
}

export interface ValidatePythonOptions {
  kindHint?: PythonEnvKind
  labelHint?: string
  isCustom?: boolean
  projectPath?: string | null
  timeoutMs?: number
}

interface ProbePayload {
  version: string
  major: number
  minor: number
  executable: string
  prefix: string
  basePrefix: string
  isVenv: boolean
  isConda: boolean
}

/** Prepends directories to PATH, preserving order and dropping duplicates and blanks. */
export function mergePath(dirs: string[], basePath: string): string {
  const seen = new Set<string>()
  const out: string[] = []
  for (const dir of [...dirs, ...basePath.split(path.delimiter)]) {
    const trimmed = dir.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out.join(path.delimiter)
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

/**
 * Builds a clean process environment for running the notebook kernel under an existing Python environment.
 */
export function pythonProcessEnv(options?: {
  venvDir?: string
  kind?: PythonEnvKind
  pythonPath?: string
}): Record<string, string> {
  const pathDirs: string[] = []
  const extra: Record<string, string | null> = {
    PYTHONHOME: null,
    PYTHONPATH: null,
    PYTHONUNBUFFERED: '1',
    PYTHONIOENCODING: 'utf-8',
    MPLBACKEND: 'Agg'
  }

  if (options?.venvDir) {
    const binDir = path.join(options.venvDir, process.platform === 'win32' ? 'Scripts' : 'bin')
    if (existsSync(binDir)) {
      pathDirs.push(binDir)
    }
    if (options.kind === 'conda') {
      extra['CONDA_PREFIX'] = options.venvDir
    } else {
      extra['VIRTUAL_ENV'] = options.venvDir
      extra['PYTHONNOUSERSITE'] = '1'
    }
  } else if (options?.pythonPath) {
    const binDir = path.dirname(options.pythonPath)
    if (binDir) {
      pathDirs.push(binDir)
    }
  }

  return childEnv({
    base: process.env,
    pathDirs,
    extra
  })
}

/**
 * Canonicalizes the parent directory while preserving the final executable filename/symlink.
 * Preserving symlinks on `bin/python` is essential because Python locates `pyvenv.cfg` relative to `argv[0]`.
 */
export function canonicalizePythonPathPreserveSymlink(rawPath: string): string {
  const expanded = expandHome(rawPath.trim())
  const abs = path.resolve(expanded)
  const dir = path.dirname(abs)
  const base = path.basename(abs)
  try {
    return path.join(realpathSync(dir), base)
  } catch {
    return abs
  }
}

function expandHome(raw: string, home = homedir()): string {
  if (raw === '~') return home
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    return path.join(home, raw.slice(2))
  }
  return raw
}

function findPythonInsideEnvDir(envDir: string): string | null {
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(envDir, 'Scripts', 'python.exe'),
          path.join(envDir, 'python.exe'),
          path.join(envDir, 'bin', 'python3'),
          path.join(envDir, 'bin', 'python')
        ]
      : [
          path.join(envDir, 'bin', 'python3'),
          path.join(envDir, 'bin', 'python')
        ]

  for (const candidate of candidates) {
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return canonicalizePythonPathPreserveSymlink(candidate)
      }
    } catch {
      // Try next candidate.
    }
  }
  return null
}

/**
 * Resolves a user-entered path (either a Python executable or a venv/conda directory)
 * to the target Python executable path, preserving symlinks for virtual environments.
 */
export function resolvePythonExecutableInput(rawInput: string, home = homedir()): string {
  const trimmed = rawInput.trim()
  if (trimmed.length === 0) {
    throw new Error('Python interpreter path must not be empty.')
  }
  if (trimmed.includes('\0')) {
    throw new Error('Python interpreter path must not contain NUL bytes.')
  }

  const expanded = expandHome(trimmed, home)
  const abs = path.resolve(expanded)

  try {
    if (existsSync(abs) && statSync(abs).isDirectory()) {
      const inside = findPythonInsideEnvDir(abs)
      if (inside) {
        return inside
      }
      throw new Error(
        `Directory "${abs}" does not contain a Python executable (expected bin/python3 or bin/python).`
      )
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('does not contain a Python executable')) {
      throw err
    }
  }

  return canonicalizePythonPathPreserveSymlink(abs)
}

function isExecutableFile(filePath: string): boolean {
  try {
    const st = statSync(filePath)
    if (!st.isFile()) return false
    if (process.platform !== 'win32') {
      accessSync(filePath, fsConstants.X_OK)
    }
    return true
  } catch {
    return false
  }
}

function probeInterpreter(pythonPath: string, timeoutMs = 8_000): Promise<ProbePayload> {
  return new Promise((resolve, reject) => {
    execFile(
      pythonPath,
      ['-c', PROBE_SCRIPT],
      {
        timeout: timeoutMs,
        maxBuffer: 256 * 1024,
        env: childEnv({
          base: process.env,
          extra: {
            PYTHONHOME: null,
            PYTHONPATH: null,
            PYTHONIOENCODING: 'utf-8'
          }
        })
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = stderr.trim() || error.message
          reject(new Error(`Failed to execute Python interpreter: ${detail}`))
          return
        }
        const trimmed = stdout.trim()
        const lastLine = trimmed.split('\n').at(-1) ?? ''
        try {
          const parsed = JSON.parse(lastLine) as Partial<ProbePayload>
          if (
            typeof parsed.version !== 'string' ||
            typeof parsed.major !== 'number' ||
            typeof parsed.minor !== 'number'
          ) {
            reject(new Error('Interpreter did not return valid Python version info.'))
            return
          }
          resolve({
            version: parsed.version,
            major: parsed.major,
            minor: parsed.minor,
            executable: typeof parsed.executable === 'string' ? parsed.executable : pythonPath,
            prefix: typeof parsed.prefix === 'string' ? parsed.prefix : '',
            basePrefix: typeof parsed.basePrefix === 'string' ? parsed.basePrefix : '',
            isVenv: Boolean(parsed.isVenv),
            isConda: Boolean(parsed.isConda)
          })
        } catch {
          reject(new Error('Interpreter output was not valid Python probe JSON.'))
        }
      }
    )
  })
}

function isInsideDir(rootDir: string, candidate: string): boolean {
  try {
    const realRoot = realpathSync(rootDir)
    const rel = path.relative(realRoot, candidate)
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
  } catch {
    const rel = path.relative(path.resolve(rootDir), path.resolve(candidate))
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
  }
}

function inferEnvKindAndName(
  pythonPath: string,
  probe: ProbePayload | null,
  options?: ValidatePythonOptions
): { kind: PythonEnvKind; name: string; isVenv: boolean; venvDir?: string } {
  const lower = pythonPath.toLowerCase()
  const parentDir = path.dirname(pythonPath)
  const parentName = path.basename(parentDir).toLowerCase()
  const envRoot =
    parentName === 'bin' || parentName === 'scripts' ? path.dirname(parentDir) : undefined

  const isConda =
    Boolean(probe?.isConda) ||
    lower.includes('/conda/') ||
    lower.includes('miniconda') ||
    lower.includes('anaconda') ||
    lower.includes('miniforge') ||
    lower.includes('mambaforge') ||
    lower.includes('micromamba')

  const isPyenv = lower.includes('/.pyenv/') || lower.includes('\\.pyenv\\')
  const isVenv = Boolean(probe?.isVenv) || Boolean(envRoot && existsSync(path.join(envRoot, 'pyvenv.cfg')))
  const isHomebrew =
    pythonPath.startsWith('/opt/homebrew/') ||
    pythonPath.startsWith('/usr/local/Cellar/') ||
    pythonPath.startsWith('/usr/local/opt/') ||
    lower.includes('/homebrew/')

  let kind: PythonEnvKind
  if (options?.kindHint) {
    kind = options.kindHint
  } else if (isConda) {
    kind = 'conda'
  } else if (isVenv) {
    kind = 'venv'
  } else if (isPyenv) {
    kind = 'pyenv'
  } else if (isHomebrew) {
    kind = 'homebrew'
  } else if (options?.isCustom) {
    kind = 'custom'
  } else {
    kind = 'system'
  }

  const venvDir = isConda
    ? (probe?.prefix || envRoot)
    : isVenv
      ? (envRoot || probe?.prefix || undefined)
      : undefined

  if (options?.labelHint && options.labelHint.trim().length > 0) {
    return { kind, name: options.labelHint.trim(), isVenv: isVenv || isConda, venvDir }
  }

  if (kind === 'venv' && venvDir) {
    const dirName = path.basename(venvDir)
    if (options?.projectPath && isInsideDir(options.projectPath, venvDir)) {
      const rel = path.relative(realpathSync(options.projectPath), venvDir).split(path.sep).join('/')
      return {
        kind,
        name: rel && rel !== dirName ? `${rel} (Project)` : `${dirName} (Project)`,
        isVenv: true,
        venvDir
      }
    }
    return { kind, name: dirName || 'venv', isVenv: true, venvDir }
  }

  if (kind === 'conda' && venvDir) {
    const dirName = path.basename(venvDir)
    const isBase =
      dirName.toLowerCase().includes('conda') ||
      dirName.toLowerCase().includes('forge') ||
      dirName.toLowerCase().includes('mamba') ||
      dirName === 'base'
    return {
      kind,
      name: isBase ? 'conda: base' : `conda: ${dirName}`,
      isVenv: true,
      venvDir
    }
  }

  if (kind === 'pyenv') {
    const verMatch = pythonPath.match(/\.pyenv\/versions\/([^/\\]+)/)
    const label = verMatch ? `pyenv: ${verMatch[1]}` : 'pyenv Python'
    return { kind, name: label, isVenv: isVenv, venvDir }
  }

  if (kind === 'homebrew') {
    return { kind, name: 'Homebrew Python', isVenv: false }
  }

  if (kind === 'system') {
    if (pythonPath.startsWith('/usr/bin/')) {
      return { kind, name: 'System Python', isVenv: false }
    }
    return { kind, name: path.basename(pythonPath) || 'Python 3', isVenv: false }
  }

  return {
    kind,
    name: venvDir ? path.basename(venvDir) : path.basename(pythonPath) || 'Custom Python',
    isVenv: isVenv || isConda,
    venvDir
  }
}

/**
 * Validates an existing Python executable path (or venv directory) without creating or downloading anything.
 */
export async function validatePythonInterpreter(
  rawPath: string,
  options?: ValidatePythonOptions
): Promise<PythonEnvironment> {
  let pythonPath: string
  try {
    pythonPath = resolvePythonExecutableInput(rawPath)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      pythonPath: rawPath.trim(),
      name: options?.labelHint?.trim() || path.basename(rawPath.trim()) || 'Python',
      pythonVersion: '',
      kind: options?.kindHint ?? (options?.isCustom ? 'custom' : 'system'),
      status: 'invalid',
      statusMessage: message,
      isVenv: false,
      ...(options?.isCustom ? { isCustom: true } : {})
    }
  }

  if (!existsSync(pythonPath)) {
    const meta = inferEnvKindAndName(pythonPath, null, options)
    return {
      pythonPath,
      name: meta.name,
      pythonVersion: '',
      kind: meta.kind,
      status: 'missing',
      statusMessage: `Python executable not found at "${pythonPath}".`,
      isVenv: meta.isVenv,
      ...(meta.venvDir ? { venvDir: meta.venvDir } : {}),
      ...(options?.isCustom ? { isCustom: true } : {})
    }
  }

  if (!isExecutableFile(pythonPath)) {
    const meta = inferEnvKindAndName(pythonPath, null, options)
    return {
      pythonPath,
      name: meta.name,
      pythonVersion: '',
      kind: meta.kind,
      status: 'invalid',
      statusMessage: `"${pythonPath}" is not an executable file.`,
      isVenv: meta.isVenv,
      ...(meta.venvDir ? { venvDir: meta.venvDir } : {}),
      ...(options?.isCustom ? { isCustom: true } : {})
    }
  }

  try {
    const probe = await probeInterpreter(pythonPath, options?.timeoutMs)
    const meta = inferEnvKindAndName(pythonPath, probe, options)
    if (probe.major < 3) {
      return {
        pythonPath,
        name: meta.name,
        pythonVersion: probe.version,
        kind: meta.kind,
        status: 'invalid',
        statusMessage: `Python 3 is required for notebooks (found Python ${probe.version}).`,
        isVenv: meta.isVenv,
        ...(meta.venvDir ? { venvDir: meta.venvDir } : {}),
        ...(options?.isCustom ? { isCustom: true } : {})
      }
    }

    return {
      pythonPath,
      name: meta.name,
      pythonVersion: probe.version,
      kind: meta.kind,
      status: 'ready',
      isVenv: meta.isVenv,
      ...(meta.venvDir ? { venvDir: meta.venvDir } : {}),
      ...(options?.isCustom ? { isCustom: true } : {})
    }
  } catch (error) {
    const meta = inferEnvKindAndName(pythonPath, null, options)
    const message = error instanceof Error ? error.message : String(error)
    return {
      pythonPath,
      name: meta.name,
      pythonVersion: '',
      kind: meta.kind,
      status: 'invalid',
      statusMessage: message,
      isVenv: meta.isVenv,
      ...(meta.venvDir ? { venvDir: meta.venvDir } : {}),
      ...(options?.isCustom ? { isCustom: true } : {})
    }
  }
}

interface CandidateSpec {
  pythonPath: string
  kindHint?: PythonEnvKind
  labelHint?: string
  isCustom?: boolean
  priority: number
}

function scanProjectForVenvs(projectPath: string, addCandidate: (spec: CandidateSpec) => void): void {
  if (!existsSync(projectPath)) return
  let realProject: string
  try {
    realProject = realpathSync(projectPath)
  } catch {
    return
  }

  const walk = (dir: string, depth: number): void => {
    if (depth > 2) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (PROJECT_SKIP_DIRS.has(entry.name)) continue
      const full = path.join(dir, entry.name)
      const looksLikeVenv =
        COMMON_VENV_DIR_NAMES.has(entry.name) ||
        existsSync(path.join(full, 'pyvenv.cfg')) ||
        existsSync(path.join(full, 'conda-meta'))

      if (looksLikeVenv) {
        const py = findPythonInsideEnvDir(full)
        if (py) {
          addCandidate({
            pythonPath: py,
            kindHint: existsSync(path.join(full, 'conda-meta')) ? 'conda' : 'venv',
            priority: 10 + depth
          })
          continue
        }
      }

      if (!entry.name.startsWith('.') && depth < 2) {
        walk(full, depth + 1)
      }
    }
  }

  walk(realProject, 0)
}

function scanSubdirEnvs(
  parentDir: string,
  kindHint: PythonEnvKind,
  priority: number,
  addCandidate: (spec: CandidateSpec) => void
): void {
  if (!existsSync(parentDir)) return
  let entries
  try {
    entries = readdirSync(parentDir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const envDir = path.join(parentDir, entry.name)
    const py = findPythonInsideEnvDir(envDir)
    if (py) {
      addCandidate({ pythonPath: py, kindHint, priority })
    }
  }
}

function scanBinDir(
  binDir: string,
  priority: number,
  addCandidate: (spec: CandidateSpec) => void,
  kindHint?: PythonEnvKind
): void {
  if (!existsSync(binDir)) return
  for (const name of PYTHON_BINARY_NAMES) {
    const candidate = path.join(binDir, name)
    if (isExecutableFile(candidate)) {
      addCandidate({
        pythonPath: canonicalizePythonPathPreserveSymlink(candidate),
        kindHint,
        priority: name === 'python3' ? priority : name === 'python' ? priority + 1 : priority + 2
      })
    }
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIndex = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex++
      results[idx] = await fn(items[idx]!)
    }
  })
  await Promise.all(workers)
  return results
}

/**
 * Discovers and validates existing Python 3 environments on the user's machine.
 * Never downloads or creates Python environments.
 */
export async function discoverPythonEnvironments(
  options?: DiscoverPythonOptions
): Promise<PythonEnvironment[]> {
  const envVars = options?.env ?? process.env
  const home = options?.homeDir ?? homedir()
  const candidatesByPath = new Map<string, CandidateSpec>()

  const addCandidate = (spec: CandidateSpec): void => {
    const existing = candidatesByPath.get(spec.pythonPath)
    if (!existing) {
      candidatesByPath.set(spec.pythonPath, spec)
      return
    }
    if (spec.isCustom) {
      existing.isCustom = true
      if (spec.labelHint) existing.labelHint = spec.labelHint
    }
    if (spec.priority < existing.priority) {
      existing.priority = spec.priority
      if (spec.kindHint) existing.kindHint = spec.kindHint
    }
  }

  // 1. User-saved custom environments
  for (const custom of options?.customEnvs ?? []) {
    try {
      const resolved = resolvePythonExecutableInput(custom.pythonPath, home)
      addCandidate({
        pythonPath: resolved,
        labelHint: custom.label,
        isCustom: true,
        priority: 5
      })
    } catch {
      addCandidate({
        pythonPath: custom.pythonPath.trim(),
        labelHint: custom.label,
        isCustom: true,
        kindHint: 'custom',
        priority: 5
      })
    }
  }

  // 2. Project-local virtual environments
  if (options?.projectPath) {
    scanProjectForVenvs(options.projectPath, addCandidate)
  }

  // 3. Extra search directories (useful for tests or caller-provided hints)
  for (const dir of options?.extraSearchDirs ?? []) {
    scanBinDir(dir, 15, addCandidate)
  }

  if (!options?.skipSystemScan) {
    // 4. Active shell VIRTUAL_ENV / CONDA_PREFIX
    if (envVars['VIRTUAL_ENV']) {
      const py = findPythonInsideEnvDir(envVars['VIRTUAL_ENV'])
      if (py) addCandidate({ pythonPath: py, kindHint: 'venv', priority: 20 })
    }
    if (envVars['CONDA_PREFIX']) {
      const py = findPythonInsideEnvDir(envVars['CONDA_PREFIX'])
      if (py) addCandidate({ pythonPath: py, kindHint: 'conda', priority: 21 })
    }

    // 5. Conda / Miniconda / Anaconda / Miniforge / Mambaforge / Micromamba
    const condaRoots = [
      path.join(home, 'miniconda3'),
      path.join(home, 'anaconda3'),
      path.join(home, 'miniforge3'),
      path.join(home, 'mambaforge'),
      path.join(home, 'micromamba'),
      '/opt/homebrew/Caskroom/miniconda/base',
      '/opt/homebrew/Caskroom/miniforge/base',
      '/opt/anaconda3',
      '/opt/miniconda3'
    ]
    for (const root of condaRoots) {
      if (!existsSync(root)) continue
      const basePy = findPythonInsideEnvDir(root)
      if (basePy) addCandidate({ pythonPath: basePy, kindHint: 'conda', priority: 30 })
      scanSubdirEnvs(path.join(root, 'envs'), 'conda', 31, addCandidate)
    }
    scanSubdirEnvs(path.join(home, '.conda', 'envs'), 'conda', 31, addCandidate)

    // 6. Pyenv versions
    scanSubdirEnvs(path.join(home, '.pyenv', 'versions'), 'pyenv', 35, addCandidate)

    // 7. Common virtualenv directories (virtualenvwrapper, poetry)
    scanSubdirEnvs(path.join(home, '.virtualenvs'), 'venv', 38, addCandidate)
    scanSubdirEnvs(path.join(home, '.local', 'share', 'virtualenvs'), 'venv', 39, addCandidate)

    // 8. Homebrew & system directories + PATH
    const standardDirs = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']
    const pathDirs = (envVars['PATH'] ?? '')
      .split(path.delimiter)
      .map((d) => d.trim())
      .filter(Boolean)

    const seenDirs = new Set<string>()
    for (const dir of [...standardDirs, ...pathDirs]) {
      const resolvedDir = path.resolve(dir)
      if (seenDirs.has(resolvedDir)) continue
      seenDirs.add(resolvedDir)
      const isBrew = resolvedDir.startsWith('/opt/homebrew')
      const isSys = resolvedDir === '/usr/bin'
      scanBinDir(
        resolvedDir,
        isBrew ? 45 : isSys ? 60 : 50,
        addCandidate,
        isBrew ? 'homebrew' : isSys ? 'system' : undefined
      )
    }
  }

  const orderedSpecs = [...candidatesByPath.values()].sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority
    return a.pythonPath.localeCompare(b.pythonPath)
  })

  const probed = await mapWithConcurrency(orderedSpecs, 6, async (spec) => ({
    spec,
    env: await validatePythonInterpreter(spec.pythonPath, {
      kindHint: spec.kindHint,
      labelHint: spec.labelHint,
      isCustom: spec.isCustom,
      projectPath: options?.projectPath
    })
  }))

  // Deduplicate identical non-venv interpreters pointing to the same real binary (e.g. python3 & python3.11)
  // while NEVER collapsing a venv into a base system interpreter.
  const deduped: PythonEnvironment[] = []
  const seenNonVenvRealBins = new Set<string>()
  const seenPaths = new Set<string>()

  for (const { spec, env } of probed) {
    // Drop non-custom invalid/missing entries from automatic scan noise.
    if (!spec.isCustom && env.status !== 'ready') {
      continue
    }
    if (seenPaths.has(env.pythonPath)) continue
    seenPaths.add(env.pythonPath)

    if (!env.isVenv && !spec.isCustom && env.status === 'ready') {
      let realBin = env.pythonPath
      try {
        realBin = realpathSync(env.pythonPath)
      } catch {
        // Keep path as-is.
      }
      if (seenNonVenvRealBins.has(realBin)) {
        continue
      }
      seenNonVenvRealBins.add(realBin)
    }

    deduped.push(env)
  }

  return deduped
}
