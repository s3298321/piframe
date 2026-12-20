import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import lock from '../../python-runtime.lock.json'
import {
  BUNDLED_PYTHON_ID,
  BUNDLED_PYTHON_VERSION,
  bundledPythonDir,
  bundledPythonPath,
  configureBundledPython,
  configureBundledResources,
  getBundledPythonStatus,
  notebookWorkerPath,
  pythonResourcesDir,
  workerResourcesPath
} from '../../src/main/python/bundled-python'

describe('bundled-python', () => {
  const originalDir = bundledPythonDir()
  const originalWorker = notebookWorkerPath()
  const tempDirs: string[] = []

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'piframe-bundled-py-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    configureBundledPython(originalDir, originalWorker)
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('exposes lockfile version and identity', () => {
    expect(BUNDLED_PYTHON_VERSION).toBe(lock.version)
    expect(BUNDLED_PYTHON_ID).toContain(lock.version)
    expect(BUNDLED_PYTHON_ID).toContain(lock.sha256)
  })

  it('resolves dev vs packaged python and worker paths', () => {
    expect(pythonResourcesDir(false, '/app/root', '/pkg/Resources')).toBe(
      join('/app/root', 'resources', 'python')
    )
    expect(pythonResourcesDir(true, '/app/root', '/pkg/Resources')).toBe(
      join('/pkg/Resources', 'python')
    )
    expect(workerResourcesPath(false, '/app/root', '/pkg/Resources')).toBe(
      join('/app/root', 'resources', 'notebook', 'worker.py')
    )
    expect(workerResourcesPath(true, '/app/root', '/pkg/Resources')).toBe(
      join('/pkg/Resources', 'notebook', 'worker.py')
    )
  })

  it('updates configured paths via configureBundledResources', () => {
    configureBundledResources(true, '/app/root', '/pkg/Resources')
    expect(bundledPythonDir()).toBe(join('/pkg/Resources', 'python'))
    expect(bundledPythonPath()).toBe(join('/pkg/Resources', 'python', 'bin', 'python3'))
    expect(notebookWorkerPath()).toBe(join('/pkg/Resources', 'notebook', 'worker.py'))
  })

  it('reports unavailable when python3 binary is missing', () => {
    const dir = makeTempDir()
    const status = getBundledPythonStatus(dir)
    expect(status.available).toBe(false)
    expect(status.version).toBe(BUNDLED_PYTHON_VERSION)
    expect(status.error).toContain('prepare:python')
  })

  it('reports unavailable when stamp mismatches and available when valid', () => {
    const dir = makeTempDir()
    const binDir = join(dir, 'bin')
    mkdirSync(binDir, { recursive: true })
    const exe = join(binDir, 'python3')
    writeFileSync(exe, '#!/bin/sh\nexit 0\n')
    chmodSync(exe, 0o755)

    // Matching binary with no stamp is accepted (e.g. custom test runtime)
    expect(getBundledPythonStatus(dir).available).toBe(true)

    // Mismatched stamp fails
    writeFileSync(join(dir, '.piframe-runtime'), 'wrong-stamp')
    const bad = getBundledPythonStatus(dir)
    expect(bad.available).toBe(false)
    expect(bad.error).toContain('stamp mismatch')

    // Matching stamp succeeds
    writeFileSync(join(dir, '.piframe-runtime'), BUNDLED_PYTHON_ID)
    const ok = getBundledPythonStatus(dir)
    expect(ok.available).toBe(true)
    expect(ok.error).toBeUndefined()
  })
})
