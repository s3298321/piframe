import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getNotebookEnvConfigPath, NotebookEnvStore } from '../src/main/env-store'
import {
  childEnv,
  discoverPythonEnvironments,
  pythonProcessEnv,
  resolvePythonExecutableInput,
  validatePythonInterpreter
} from '../src/main/python-env'

function findSystemPython(): string | null {
  for (const candidate of ['/opt/homebrew/bin/python3', '/usr/bin/python3', 'python3']) {
    try {
      const out = execFileSync(candidate, ['-c', 'import sys; print(sys.executable)'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim()
      if (out) return out
    } catch {
      // Try next.
    }
  }
  return null
}

const SYSTEM_PYTHON = findSystemPython()

describe('existing Python environment discovery & validation (NO bundled Python)', () => {
  const tempDirs: string[] = []

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(path.join(tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('contains no bundled Python runtime or download scripts in extension package', () => {
    const extRoot = path.resolve(__dirname, '..')
    expect(existsSync(path.join(extRoot, 'python-runtime.lock.json'))).toBe(false)
    expect(existsSync(path.join(extRoot, 'src/main/bundled-python.ts'))).toBe(false)
    expect(existsSync(path.join(extRoot, 'scripts/prepare-python.mjs'))).toBe(false)
  })

  it('strips Electron/Node/npm/VSCode env variables in childEnv and pythonProcessEnv', () => {
    const clean = childEnv({
      base: {
        PATH: '/usr/bin',
        HOME: '/tmp/home',
        ELECTRON_RUN_AS_NODE: '1',
        NODE_OPTIONS: '--max-old-space-size=4096',
        npm_lifecycle_event: 'test',
        VSCODE_IPC_HOOK: '/tmp/ipc'
      },
      pathDirs: ['/opt/custom/bin']
    })
    expect(clean['ELECTRON_RUN_AS_NODE']).toBeUndefined()
    expect(clean['NODE_OPTIONS']).toBeUndefined()
    expect(clean['npm_lifecycle_event']).toBeUndefined()
    expect(clean['VSCODE_IPC_HOOK']).toBeUndefined()
    expect(clean['PATH']).toContain('/opt/custom/bin')

    const venvDir = makeTempDir('pnb-venv-env-')
    mkdirSync(path.join(venvDir, 'bin'), { recursive: true })
    const venvProcEnv = pythonProcessEnv({ venvDir, kind: 'venv' })
    expect(venvProcEnv['VIRTUAL_ENV']).toBe(venvDir)
    expect(venvProcEnv['PYTHONNOUSERSITE']).toBe('1')
    expect(venvProcEnv['MPLBACKEND']).toBe('Agg')
  })

  it('resolves direct executables and venv directories while preserving symlinks', () => {
    const root = makeTempDir('pnb-resolve-')
    const targetBin = path.join(root, 'real-python3')
    writeFileSync(targetBin, '#!/bin/sh\nexit 0\n')
    chmodSync(targetBin, 0o755)

    const venvDir = path.join(root, '.venv')
    mkdirSync(path.join(venvDir, 'bin'), { recursive: true })
    const venvLink = path.join(venvDir, 'bin', 'python3')
    symlinkSync(targetBin, venvLink)

    const resolvedFromDir = resolvePythonExecutableInput(venvDir)
    expect(resolvedFromDir.endsWith(path.join('.venv', 'bin', 'python3'))).toBe(true)
    expect(resolvedFromDir).not.toBe(targetBin)

    const emptyDir = path.join(root, 'not-a-venv')
    mkdirSync(emptyDir)
    expect(() => resolvePythonExecutableInput(emptyDir)).toThrow(
      /does not contain a Python executable/
    )
    expect(() => resolvePythonExecutableInput('   ')).toThrow(/must not be empty/)
    expect(() => resolvePythonExecutableInput('/tmp/py\0thon')).toThrow(/NUL/)
  })

  it('rejects missing, non-executable, broken, and Python 2 paths', async () => {
    const dir = makeTempDir('pnb-invalid-')

    const missing = await validatePythonInterpreter(path.join(dir, 'does-not-exist'))
    expect(missing.status).toBe('missing')

    const notExec = path.join(dir, 'plain.txt')
    writeFileSync(notExec, 'hello')
    const invalidNotExec = await validatePythonInterpreter(notExec)
    expect(invalidNotExec.status).toBe('invalid')
    expect(invalidNotExec.statusMessage).toMatch(/not an executable/i)

    const fakePy2 = path.join(dir, 'python2-mock')
    writeFileSync(
      fakePy2,
      '#!/bin/sh\necho \'{"version":"2.7.18","major":2,"minor":7,"executable":"/mock/py2","prefix":"/mock","basePrefix":"/mock","isVenv":false,"isConda":false}\'\n'
    )
    chmodSync(fakePy2, 0o755)
    const py2Result = await validatePythonInterpreter(fakePy2)
    expect(py2Result.status).toBe('invalid')
    expect(py2Result.statusMessage).toMatch(/Python 3 is required/i)

    const badJson = path.join(dir, 'not-python')
    writeFileSync(badJson, '#!/bin/sh\necho "not json at all"\n')
    chmodSync(badJson, 0o755)
    const badResult = await validatePythonInterpreter(badJson)
    expect(badResult.status).toBe('invalid')
  })

  it.skipIf(!SYSTEM_PYTHON)(
    'validates an existing Python 3 interpreter and discovers project venvs + custom paths',
    async () => {
      const validated = await validatePythonInterpreter(SYSTEM_PYTHON!)
      expect(validated.status).toBe('ready')
      expect(validated.pythonVersion).toMatch(/^3\.\d+\.\d+/)

      // Create a project with a simulated existing .venv directory (pyvenv.cfg + symlink to existing Python 3)
      const project = makeTempDir('pnb-project-discover-')
      const venvDir = path.join(project, '.venv')
      mkdirSync(path.join(venvDir, 'bin'), { recursive: true })
      writeFileSync(
        path.join(venvDir, 'pyvenv.cfg'),
        `home = ${path.dirname(SYSTEM_PYTHON!)}\ninclude-system-site-packages = false\n`
      )
      symlinkSync(SYSTEM_PYTHON!, path.join(venvDir, 'bin', 'python3'))

      const discovered = await discoverPythonEnvironments({
        projectPath: project,
        customEnvs: [{ pythonPath: SYSTEM_PYTHON!, label: 'My Custom Py' }],
        skipSystemScan: true
      })

      const projectVenv = discovered.find((e) => e.pythonPath.includes(path.join('.venv', 'bin', 'python3')))
      expect(projectVenv).toBeDefined()
      expect(projectVenv?.status).toBe('ready')
      expect(projectVenv?.isVenv).toBe(true)
      expect(projectVenv?.kind).toBe('venv')
      expect(projectVenv?.name).toContain('.venv')

      const customEntry = discovered.find((e) => e.isCustom && e.name === 'My Custom Py')
      expect(customEntry).toBeDefined()
      expect(customEntry?.status).toBe('ready')
    }
  )

  it('persists per-notebook and project-default selections atomically in <project>/.piframe/extension-settings/piframe-notebook.json with portable project-relative paths', () => {
    const project = makeTempDir('pnb-store-')
    const store = new NotebookEnvStore(project)

    expect(store.getNotebookPython('notes/a.ipynb')).toEqual({
      pythonPath: null,
      source: 'none'
    })

    // In-project interpreter is stored as a portable project-relative path and resolved on load
    const inProjectPy = path.join(project, '.venv', 'bin', 'python3')
    store.upsertCustomEnv(inProjectPy, 'Project Venv')
    store.setNotebookPython('notes/a.ipynb', inProjectPy)

    const diskPath = getNotebookEnvConfigPath(project)
    expect(diskPath).toBe(
      path.join(project, '.piframe', 'extension-settings', 'piframe-notebook.json')
    )
    expect(existsSync(diskPath)).toBe(true)
    const rawInProject = JSON.parse(readFileSync(diskPath, 'utf-8')) as {
      defaultPythonPath: string | null
      notebooks: Record<string, string>
      customEnvs: Array<{ pythonPath: string; label?: string }>
    }
    expect(rawInProject.defaultPythonPath).toBe('.venv/bin/python3')
    expect(rawInProject.notebooks['notes/a.ipynb']).toBe('.venv/bin/python3')
    expect(rawInProject.customEnvs[0]?.pythonPath).toBe('.venv/bin/python3')

    // Loading resolves relative path back to absolute inside project
    expect(store.getNotebookPython('notes/a.ipynb')).toEqual({
      pythonPath: path.resolve(inProjectPy),
      source: 'notebook'
    })

    // External interpreter stays absolute
    store.upsertCustomEnv('/custom/bin/python3', 'Custom Env')
    store.setNotebookPython('notes/a.ipynb', '/custom/bin/python3', true)

    const raw = JSON.parse(readFileSync(diskPath, 'utf-8')) as {
      defaultPythonPath: string | null
      notebooks: Record<string, string>
    }
    expect(raw.defaultPythonPath).toBe('/custom/bin/python3')
    expect(raw.notebooks['notes/a.ipynb']).toBe('/custom/bin/python3')

    // Another notebook falls back to project default
    expect(store.getNotebookPython('notes/b.ipynb')).toEqual({
      pythonPath: '/custom/bin/python3',
      source: 'project'
    })

    // Notebook-specific override
    store.setNotebookPython('notes/b.ipynb', '/other/bin/python3')
    expect(store.getNotebookPython('notes/b.ipynb')).toEqual({
      pythonPath: '/other/bin/python3',
      source: 'notebook'
    })

    // Removing custom env clears matching bindings
    expect(store.removeCustomEnv('/custom/bin/python3')).toBe(true)
    expect(store.getNotebookPython('notes/a.ipynb')).toEqual({
      pythonPath: null,
      source: 'none'
    })
    expect(store.getNotebookPython('notes/b.ipynb')).toEqual({
      pythonPath: '/other/bin/python3',
      source: 'notebook'
    })
  })
})
