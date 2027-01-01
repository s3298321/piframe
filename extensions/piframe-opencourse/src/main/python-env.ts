/**
 * Existing Python 3 environment discovery, validation, and child-process hygiene.
 *
 * STRICT POLICY: Never bundles, downloads, or provisions Python. Only discovers
 * and validates existing Python 3 interpreters already installed on the machine.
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
  '.git', '.pi', '.piframe', 'node_modules', 'dist', 'build', 'out',
  '__pycache__', '.mypy_cache', '.pytest_cache', '.ruff_cache'
])
const COMMON_VENV_DIR_NAMES = new Set(['.venv', 'venv', 'env', '.env'])
const PYTHON_BINARY_NAMES = [
  'python3', 'python', 'python3.14', 'python3.13', 'python3.12',
  'python3.11', 'python3.10', 'python3.9', 'python3.8'
]

const PROBE_SCRIPT = [
  'import json, os, sys',
  'prefix = sys.prefix',
  'base_prefix = getattr(sys, "base_prefix", prefix)',
  'real_prefix = getattr(sys, "real_prefix", None)',
  'is_venv = (prefix != base_prefix) or (real_prefix is not None) or os.path.exists(os.path.join(prefix, "pyvenv.cfg"))',
  'is_conda = os.path.exists(os.path.join(prefix, "conda-meta"))',
  'print(json.dumps({"version": ".".join(str(x) for x in sys.version_info[:3]), "major": int(sys.version_info[0]), "minor": int(sys.version_info[1]), "executable": sys.executable, "prefix": prefix, "basePrefix": base_prefix, "isVenv": bool(is_venv), "isConda": bool(is_conda)}))'
].join('\n')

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

export function childEnv(options: {
  base: Readonly<Record<string, string | undefined>>
  pathDirs?: string[]
  extra?: Record<string, string | null>
}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(options.base)) {
    if (value === undefined) continue
    if (STRIPPED_ENV_KEYS.has(key)) continue
    if (STRIPPED_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))) continue
    env[key] = value
  }
  env['PATH'] = mergePath(options.pathDirs ?? [], env['PATH'] ?? '')
  if (!env['LANG']) env['LANG'] = 'en_US.UTF-8'
  delete env['TERM']
  for (const [key, value] of Object.entries(options.extra ?? {})) {
    if (value === null) delete env[key]
    else env[key] = value
  }
  return env
}

export function pythonProcessEnv(options?: {
  venvDir?: string
  kind?: PythonEnvKind
  pythonPath?: string
  extra?: Record<string, string | null>
}): Record<string, string> {
  const pathDirs: string[] = []
  const extra: Record<string, string | null> = {
    PYTHONHOME: null,
    PYTHONPATH: null,
    PYTHONUNBUFFERED: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONIOENCODING: 'utf-8',
    MPLBACKEND: 'Agg',
    ...(options?.extra ?? {})
  }

  if (options?.venvDir) {
    const binDir = path.join(options.venvDir, process.platform === 'win32' ? 'Scripts' : 'bin')
    if (existsSync(binDir)) pathDirs.push(binDir)
    if (options.kind === 'conda') {
      extra['CONDA_PREFIX'] = options.venvDir
    } else {
      extra['VIRTUAL_ENV'] = options.venvDir
      extra['PYTHONNOUSERSITE'] = '1'
    }
  } else if (options?.pythonPath) {
    const binDir = path.dirname(options.pythonPath)
    if (binDir) pathDirs.push(binDir)
  }

  return childEnv({ base: process.env, pathDirs, extra })
}

function expandHome(raw: string, home = homedir()): string {
  if (raw === '~') return home
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return path.join(home, raw.slice(2))
  return raw
}

export function canonicalizePythonPathPreserveSymlink(rawPath: string): string {
  const abs = path.resolve(expandHome(rawPath.trim()))
  const dir = path.dirname(abs)
  const base = path.basename(abs)
  try {
    return path.join(realpathSync(dir), base)
  } catch {
    return abs
  }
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
      : [path.join(envDir, 'bin', 'python3'), path.join(envDir, 'bin', 'python')]

  for (const candidate of candidates) {
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return canonicalizePythonPathPreserveSymlink(candidate)
      }
    } catch {
      // continue
    }
  }
  return null
}

export function resolvePythonExecutableInput(rawInput: string, home = homedir()): string {
  const trimmed = rawInput.trim()
  if (!trimmed) throw new Error('Python interpreter path must not be empty.')
  if (trimmed.includes('\0')) throw new Error('Python interpreter path must not contain NUL bytes.')
  const abs = path.resolve(expandHome(trimmed, home))
  try {
    if (existsSync(abs) && statSync(abs).isDirectory()) {
      const inside = findPythonInsideEnvDir(abs)
      if (inside) return inside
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
    if (process.platform !== 'win32') accessSync(filePath, fsConstants.X_OK)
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
          extra: { PYTHONHOME: null, PYTHONPATH: null, PYTHONIOENCODING: 'utf-8' }
        })
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`Failed to execute Python interpreter: ${stderr.trim() || error.message}`))
          return
        }
        const lastLine = stdout.trim().split('\n').at(-1) ?? ''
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

export interface ValidatePythonOptions {
  kindHint?: PythonEnvKind
  labelHint?: string
  isCustom?: boolean
  projectPath?: string | null
  timeoutMs?: number
}

function inferMeta(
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
  const isVenv =
    Boolean(probe?.isVenv) || Boolean(envRoot && existsSync(path.join(envRoot, 'pyvenv.cfg')))
  const isHomebrew =
    pythonPath.startsWith('/opt/homebrew/') ||
    pythonPath.startsWith('/usr/local/Cellar/') ||
    pythonPath.startsWith('/usr/local/opt/') ||
    lower.includes('/homebrew/')

  const kind: PythonEnvKind =
    options?.kindHint ??
    (isConda
      ? 'conda'
      : isVenv
        ? 'venv'
        : isPyenv
          ? 'pyenv'
          : isHomebrew
            ? 'homebrew'
            : options?.isCustom
              ? 'custom'
              : 'system')

  const venvDir = isConda
    ? probe?.prefix || envRoot
    : isVenv
      ? envRoot || probe?.prefix || undefined
      : undefined

  if (options?.labelHint?.trim()) {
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
    return { kind, name: isBase ? 'conda: base' : `conda: ${dirName}`, isVenv: true, venvDir }
  }
  if (kind === 'pyenv') {
    const verMatch = pythonPath.match(/\.pyenv\/versions\/([^/\\]+)/)
    return { kind, name: verMatch ? `pyenv: ${verMatch[1]}` : 'pyenv Python', isVenv, venvDir }
  }
  if (kind === 'homebrew') return { kind, name: 'Homebrew Python', isVenv: false }
  if (kind === 'system') {
    return {
      kind,
      name: pythonPath.startsWith('/usr/bin/') ? 'System Python' : path.basename(pythonPath) || 'Python 3',
      isVenv: false
    }
  }
  return {
    kind,
    name: venvDir ? path.basename(venvDir) : path.basename(pythonPath) || 'Custom Python',
    isVenv: isVenv || isConda,
    venvDir
  }
}

export async function validatePythonInterpreter(
  rawPath: string,
  options?: ValidatePythonOptions
): Promise<PythonEnvironment> {
  let pythonPath: string
  try {
    pythonPath = resolvePythonExecutableInput(rawPath)
  } catch (error) {
    return {
      pythonPath: rawPath.trim(),
      name: options?.labelHint?.trim() || path.basename(rawPath.trim()) || 'Python',
      pythonVersion: '',
      kind: options?.kindHint ?? (options?.isCustom ? 'custom' : 'system'),
      status: 'invalid',
      statusMessage: error instanceof Error ? error.message : String(error),
      isVenv: false,
      ...(options?.isCustom ? { isCustom: true } : {})
    }
  }

  if (!existsSync(pythonPath)) {
    const meta = inferMeta(pythonPath, null, options)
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
    const meta = inferMeta(pythonPath, null, options)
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
    const meta = inferMeta(pythonPath, probe, options)
    if (probe.major < 3) {
      return {
        pythonPath,
        name: meta.name,
        pythonVersion: probe.version,
        kind: meta.kind,
        status: 'invalid',
        statusMessage: `Python 3 is required (found Python ${probe.version}).`,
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
    const meta = inferMeta(pythonPath, null, options)
    return {
      pythonPath,
      name: meta.name,
      pythonVersion: '',
      kind: meta.kind,
      status: 'invalid',
      statusMessage: error instanceof Error ? error.message : String(error),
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
      if (!entry.isDirectory() || PROJECT_SKIP_DIRS.has(entry.name)) continue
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
      if (!entry.name.startsWith('.') && depth < 2) walk(full, depth + 1)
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
    const py = findPythonInsideEnvDir(path.join(parentDir, entry.name))
    if (py) addCandidate({ pythonPath: py, kindHint, priority })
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

export async function discoverPythonEnvironments(options?: {
  projectPath?: string | null
  customEnvs?: Array<{ pythonPath: string; label?: string }>
  skipSystemScan?: boolean
  env?: Readonly<Record<string, string | undefined>>
  homeDir?: string
}): Promise<PythonEnvironment[]> {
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

  for (const custom of options?.customEnvs ?? []) {
    try {
      addCandidate({
        pythonPath: resolvePythonExecutableInput(custom.pythonPath, home),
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

  if (options?.projectPath) scanProjectForVenvs(options.projectPath, addCandidate)

  if (!options?.skipSystemScan) {
    if (envVars['VIRTUAL_ENV']) {
      const py = findPythonInsideEnvDir(envVars['VIRTUAL_ENV'])
      if (py) addCandidate({ pythonPath: py, kindHint: 'venv', priority: 20 })
    }
    if (envVars['CONDA_PREFIX']) {
      const py = findPythonInsideEnvDir(envVars['CONDA_PREFIX'])
      if (py) addCandidate({ pythonPath: py, kindHint: 'conda', priority: 21 })
    }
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
    scanSubdirEnvs(path.join(home, '.pyenv', 'versions'), 'pyenv', 35, addCandidate)
    scanSubdirEnvs(path.join(home, '.virtualenvs'), 'venv', 38, addCandidate)
    scanSubdirEnvs(path.join(home, '.local', 'share', 'virtualenvs'), 'venv', 39, addCandidate)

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

  const ordered = [...candidatesByPath.values()].sort((a, b) => a.priority - b.priority)
  const results: PythonEnvironment[] = []
  const concurrency = 6
  let idx = 0
  const workers = Array.from({ length: Math.min(concurrency, ordered.length) }, async () => {
    while (idx < ordered.length) {
      const current = ordered[idx++]!
      const validated = await validatePythonInterpreter(current.pythonPath, {
        kindHint: current.kindHint,
        labelHint: current.labelHint,
        isCustom: current.isCustom,
        projectPath: options?.projectPath
      })
      if (validated.status === 'ready' || current.isCustom) {
        results.push(validated)
      }
    }
  })
  await Promise.all(workers)

  // Deduplicate by resolved executable for non-venv system/homebrew aliases while preserving distinct venvs.
  const seenResolved = new Set<string>()
  const deduped: PythonEnvironment[] = []
  for (const env of results) {
    let key = env.pythonPath
    if (!env.isVenv && !env.isCustom && env.status === 'ready') {
      try {
        key = realpathSync(env.pythonPath)
      } catch {
        key = env.pythonPath
      }
    }
    if (seenResolved.has(key)) continue
    seenResolved.add(key)
    deduped.push(env)
  }

  const orderRank = (env: PythonEnvironment): number => {
    const spec = candidatesByPath.get(env.pythonPath)
    return spec?.priority ?? 99
  }
  deduped.sort((a, b) => orderRank(a) - orderRank(b) || a.name.localeCompare(b.name))
  return deduped
}
