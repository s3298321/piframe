import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { bundledPythonPath } from '../../src/main/python/bundled-python'
import {
  childEnv,
  createVenv,
  inspectVenv,
  mergePath,
  notebookProcessEnv,
  repairVenv,
  validateVenvName,
  VENV_STAMP_FILENAME,
  venvBinDir,
  venvPython
} from '../../src/main/python/venv'
import type { VenvProgressEvent } from '../../src/shared/types'

function findTestPython(): string | null {
  const bundled = bundledPythonPath()
  if (existsSync(bundled)) {
    return bundled
  }
  for (const candidate of ['/opt/homebrew/bin/python3', '/usr/bin/python3', 'python3']) {
    try {
      const out = execFileSync(
        candidate,
        ['-c', 'import sys, venv, ensurepip; print(sys.executable)'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
      ).trim()
      if (out) return out
    } catch {
      // Try next candidate.
    }
  }
  return null
}

const TEST_PYTHON = findTestPython()

describe('venv utilities and provisioning', () => {
  const tempDirs: string[] = []

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'piframe-venv-test-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('merges PATH cleanly without duplicates or blanks', () => {
    expect(mergePath(['/venv/bin', '  ', '/usr/bin'], '/usr/bin:/bin::/venv/bin')).toBe(
      '/venv/bin:/usr/bin:/bin'
    )
  })

  it('strips Electron, Node, npm, and VSCode variables in childEnv', () => {
    const env = childEnv({
      base: {
        PATH: '/usr/bin',
        HOME: '/Users/dev',
        ELECTRON_RUN_AS_NODE: '1',
        ELECTRON_IS_DEV: '1',
        ELECTRON_NO_ATTACH_CONSOLE: '1',
        NODE_OPTIONS: '--max-old-space-size=4096',
        NODE_ENV: 'development',
        npm_lifecycle_event: 'dev',
        VSCODE_IPC_HOOK: '/tmp/hook',
        PYTHONHOME: '/bad/home',
        PYTHONPATH: '/bad/path'
      },
      pathDirs: ['/my/venv/bin'],
      extra: {
        PYTHONHOME: null,
        PYTHONPATH: null,
        CUSTOM_FLAG: 'yes'
      }
    })

    expect(env['HOME']).toBe('/Users/dev')
    expect(env['LANG']).toBe('en_US.UTF-8')
    expect(env['PATH']).toBe('/my/venv/bin:/usr/bin')
    expect(env['CUSTOM_FLAG']).toBe('yes')
    expect(env['ELECTRON_RUN_AS_NODE']).toBeUndefined()
    expect(env['ELECTRON_IS_DEV']).toBeUndefined()
    expect(env['ELECTRON_NO_ATTACH_CONSOLE']).toBeUndefined()
    expect(env['NODE_OPTIONS']).toBeUndefined()
    expect(env['NODE_ENV']).toBeUndefined()
    expect(env['npm_lifecycle_event']).toBeUndefined()
    expect(env['VSCODE_IPC_HOOK']).toBeUndefined()
    expect(env['PYTHONHOME']).toBeUndefined()
    expect(env['PYTHONPATH']).toBeUndefined()
  })

  it('builds isolated notebookProcessEnv', () => {
    const env = notebookProcessEnv('/tmp/demo-venv')
    expect(env['VIRTUAL_ENV']).toBe('/tmp/demo-venv')
    expect(env['PYTHONNOUSERSITE']).toBe('1')
    expect(env['PYTHONUNBUFFERED']).toBe('1')
    expect(env['PYTHONIOENCODING']).toBe('utf-8')
    expect(env['MPLBACKEND']).toBe('Agg')
    expect(env['PYTHONHOME']).toBeUndefined()
    expect(env['PYTHONPATH']).toBeUndefined()
    expect(env['PATH']?.startsWith('/tmp/demo-venv/bin')).toBe(true)
  })

  it('validates virtual environment folder names', () => {
    expect(validateVenvName('  .venv  ')).toBe('.venv')
    expect(validateVenvName('ml-env')).toBe('ml-env')
    expect(() => validateVenvName('')).toThrow()
    expect(() => validateVenvName('   ')).toThrow()
    expect(() => validateVenvName('.')).toThrow()
    expect(() => validateVenvName('..')).toThrow()
    expect(() => validateVenvName('foo/bar')).toThrow()
    expect(() => validateVenvName('foo\\bar')).toThrow()
  })

  it('inspects missing, invalid, and broken-symlink venv directories', async () => {
    const root = makeTempDir()

    const missing = await inspectVenv(join(root, 'does-not-exist'))
    expect(missing.status).toBe('missing')

    const emptyDir = join(root, 'not-a-venv')
    mkdirSync(emptyDir)
    const invalid = await inspectVenv(emptyDir)
    expect(invalid.status).toBe('invalid')

    const brokenStamped = join(root, 'moved-app-venv')
    mkdirSync(join(brokenStamped, 'bin'), { recursive: true })
    writeFileSync(join(brokenStamped, 'pyvenv.cfg'), 'home = /nonexistent/python/bin\n')
    writeFileSync(
      join(brokenStamped, VENV_STAMP_FILENAME),
      JSON.stringify({ version: '3.14.8', base: '/nonexistent/python', provisioned: true })
    )
    symlinkSync('/nonexistent/python/bin/python3', venvPython(brokenStamped))

    const needsRepair = await inspectVenv(brokenStamped)
    expect(needsRepair.status).toBe('needs-repair')
    expect(needsRepair.pythonVersion).toBe('3.14.8')
  })

  it.skipIf(!TEST_PYTHON)(
    'creates, inspects, detects broken symlink, and repairs a real venv preserving site-packages',
    async () => {
      const parent = makeTempDir()
      const progress: VenvProgressEvent[] = []
      let sawLockInParent = false

      const created = await createVenv(parent, '.venv', {
        bundledPythonPath: TEST_PYTHON!,
        onProgress: (event) => {
          if (existsSync(join(parent, '.venv.lock'))) {
            sawLockInParent = true
          }
          progress.push(event)
        }
      })

      expect(sawLockInParent).toBe(false)
      expect(existsSync(join(parent, '.venv.lock'))).toBe(false)

      expect(created.name).toBe('.venv')
      expect(created.pythonVersion).toMatch(/^\d+\.\d+\.\d+$/)
      expect(existsSync(venvPython(created.path))).toBe(true)
      expect(existsSync(join(created.path, VENV_STAMP_FILENAME))).toBe(true)
      expect(progress.map((p) => p.stage)).toEqual(['creating', 'verifying', 'ready'])

      // Refuses creating over non-empty directory.
      await expect(
        createVenv(parent, '.venv', { bundledPythonPath: TEST_PYTHON! })
      ).rejects.toThrow(/not empty/)

      // Inspect reports ready.
      const healthy = await inspectVenv(created.path, TEST_PYTHON!)
      expect(healthy.status).toBe('ready')
      expect(healthy.pythonVersion).toBe(created.pythonVersion)

      // Drop a marker file inside site-packages to verify repair preserves user packages.
      const siteDir = execFileSync(
        venvPython(created.path),
        ['-c', 'import sysconfig; print(sysconfig.get_path("purelib"))'],
        { encoding: 'utf8' }
      ).trim()
      const markerPath = join(siteDir, 'piframe_keep_me.py')
      writeFileSync(markerPath, 'VALUE = 42\n')

      // Simulate a moved app bundle by pointing bin/python symlink to a dead target.
      const pyLink = venvPython(created.path)
      if (lstatSync(pyLink, { throwIfNoEntry: false })) {
        unlinkSync(pyLink)
      }
      symlinkSync('/nonexistent/moved/app/python3', pyLink)
      const py3Link = join(venvBinDir(created.path), 'python3')
      if (lstatSync(py3Link, { throwIfNoEntry: false })) {
        unlinkSync(py3Link)
      }
      symlinkSync('/nonexistent/moved/app/python3', py3Link)

      const broken = await inspectVenv(created.path, TEST_PYTHON!)
      expect(broken.status).toBe('needs-repair')

      // Repair offline and verify both interpreter health and preserved site-packages.
      const repaired = await repairVenv(created.path, TEST_PYTHON!)
      expect(repaired.status).toBe('ready')
      expect(readFileSync(markerPath, 'utf8')).toBe('VALUE = 42\n')
    },
    60_000
  )
})
