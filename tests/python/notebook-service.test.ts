import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { bundledPythonPath, notebookWorkerPath } from '../../src/main/python/bundled-python'
import { NotebookService } from '../../src/main/python/notebook-service'
import { createVenv, venvPython } from '../../src/main/python/venv'
import { VaultManager } from '../../src/main/vault'
import type { NotebookRunEvent } from '../../src/shared/types'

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

function waitForEvent(
  events: NotebookRunEvent[],
  predicate: (event: NotebookRunEvent) => boolean,
  timeoutMs = 15_000
): Promise<NotebookRunEvent> {
  const existing = events.find(predicate)
  if (existing) {
    return Promise.resolve(existing)
  }
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const timer = setInterval(() => {
      const match = events.find(predicate)
      if (match) {
        clearInterval(timer)
        resolve(match)
        return
      }
      if (Date.now() - started > timeoutMs) {
        clearInterval(timer)
        reject(new Error('Timed out waiting for NotebookRunEvent'))
      }
    }, 20)
  })
}

describe.skipIf(!TEST_PYTHON)('NotebookService', () => {
  let sharedDir = ''
  let venvA = ''
  let venvB = ''
  const activeServices: NotebookService[] = []
  const activeManagers: VaultManager[] = []
  const tempVaults: string[] = []

  beforeAll(async () => {
    sharedDir = mkdtempSync(join(tmpdir(), 'piframe-nb-svc-venvs-'))
    const a = await createVenv(sharedDir, 'venv-a', { bundledPythonPath: TEST_PYTHON! })
    const b = await createVenv(sharedDir, 'venv-b', { bundledPythonPath: TEST_PYTHON! })
    venvA = a.path
    venvB = b.path
  }, 90_000)

  afterAll(() => {
    if (sharedDir) {
      rmSync(sharedDir, { recursive: true, force: true })
    }
  })

  afterEach(async () => {
    await Promise.allSettled(activeServices.splice(0).map((s) => s.disposeAll()))
    for (const vm of activeManagers.splice(0)) {
      vm.close()
    }
    for (const dir of tempVaults.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function createHarness(): Promise<{
    vaultDir: string
    vm: VaultManager
    service: NotebookService
    events: NotebookRunEvent[]
  }> {
    const vaultDir = mkdtempSync(join(tmpdir(), 'piframe-nb-vault-'))
    const userDataDir = mkdtempSync(join(tmpdir(), 'piframe-nb-userdata-'))
    tempVaults.push(vaultDir, userDataDir)
    const vm = new VaultManager({ userDataDir })
    vm.open(vaultDir)
    await vm.createFile('', 'analysis.ipynb')
    activeManagers.push(vm)

    const events: NotebookRunEvent[] = []
    const service = new NotebookService({
      vault: vm,
      onNotebookEvent: (event) => events.push(event),
      getBundledPythonPath: () => TEST_PYTHON!,
      getWorkerPath: () => notebookWorkerPath()
    })
    activeServices.push(service)
    return { vaultDir, vm, service, events }
  }

  it('enforces the strict venv gate before allowing cell execution', async () => {
    const { service } = await createHarness()

    await expect(
      service.runCell({
        notebookPath: 'analysis.ipynb',
        cellId: 'c1',
        code: '1 + 1'
      })
    ).rejects.toThrow(/No Python virtual environment is selected/)
  })

  it('registers venvs, binds notebook, executes queued cells sequentially, and aborts queue on error', async () => {
    const { service, events } = await createHarness()

    const rec = await service.registerExistingVenv(venvA, 'Env A')
    expect(rec.status).toBe('ready')
    expect(rec.name).toBe('Env A')

    const listed = await service.listVenvs()
    expect(listed.length).toBe(1)
    expect(listed[0]?.path).toBe(venvA)

    const boundStatus = await service.setNotebookVenv('analysis.ipynb', venvA)
    expect(boundStatus.venvPath).toBe(venvA)
    expect(boundStatus.state).toBe('stopped')

    // Queue 2 successful cells sequentially.
    await service.runCell({ notebookPath: 'analysis.ipynb', cellId: 'c1', code: 'val = 21' })
    await service.runCell({ notebookPath: 'analysis.ipynb', cellId: 'c2', code: 'val * 2' })

    const c2Done = await waitForEvent(
      events,
      (e) => e.kind === 'cell-done' && e.cellId === 'c2'
    )
    expect(c2Done.kind === 'cell-done' && c2Done.ok).toBe(true)

    const c2Output = events.find(
      (e) =>
        e.kind === 'cell-output' &&
        e.cellId === 'c2' &&
        e.output.output_type === 'execute_result'
    )
    expect(c2Output).toBeDefined()
    if (c2Output?.kind === 'cell-output' && c2Output.output.output_type === 'execute_result') {
      expect(c2Output.output.data['text/plain']).toBe('42')
    }

    // Queue an erroring cell followed by a second cell; verify second cell is aborted.
    await service.runCell({
      notebookPath: 'analysis.ipynb',
      cellId: 'c3-err',
      code: 'import time\ntime.sleep(0.05)\nraise RuntimeError("boom")'
    })
    await service.runCell({
      notebookPath: 'analysis.ipynb',
      cellId: 'c4-skipped',
      code: 'print("should not run")'
    })

    const c3Done = await waitForEvent(
      events,
      (e) => e.kind === 'cell-done' && e.cellId === 'c3-err'
    )
    expect(c3Done.kind === 'cell-done' && c3Done.ok).toBe(false)

    // Brief yield to confirm c4-skipped never started.
    await new Promise((r) => setTimeout(r, 150))
    expect(events.some((e) => e.kind === 'cell-started' && e.cellId === 'c4-skipped')).toBe(false)
  }, 30_000)

  it('restarts/stops kernel when switching notebook venv', async () => {
    const { service, events } = await createHarness()

    await service.registerExistingVenv(venvA, 'Env A')
    await service.registerExistingVenv(venvB, 'Env B')
    await service.setNotebookVenv('analysis.ipynb', venvA)

    await service.runCell({ notebookPath: 'analysis.ipynb', cellId: 'c1', code: 'secret = 999' })
    await waitForEvent(events, (e) => e.kind === 'cell-done' && e.cellId === 'c1')

    // Switch to Env B -> old kernel stops, executionCount resets to 0.
    const switched = await service.setNotebookVenv('analysis.ipynb', venvB)
    expect(switched.venvPath).toBe(venvB)
    expect(switched.state).toBe('stopped')
    expect(switched.executionCount).toBe(0)

    // New kernel in Env B should not have `secret` from Env A.
    await service.runCell({
      notebookPath: 'analysis.ipynb',
      cellId: 'c2',
      code: '"secret" in globals()'
    })
    const c2Done = await waitForEvent(
      events,
      (e) => e.kind === 'cell-done' && e.cellId === 'c2'
    )
    expect(c2Done.kind === 'cell-done' && c2Done.ok).toBe(true)
    expect(c2Done.kind === 'cell-done' && c2Done.executionCount).toBe(1)

    const c2Out = events.find(
      (e) =>
        e.kind === 'cell-output' &&
        e.cellId === 'c2' &&
        e.output.output_type === 'execute_result'
    )
    expect(
      c2Out?.kind === 'cell-output' && c2Out.output.output_type === 'execute_result'
        ? c2Out.output.data['text/plain']
        : ''
    ).toBe('False')
  }, 30_000)

  it('supports restart, stop, removeVenv, and rejects missing bound venv', async () => {
    const { service, events } = await createHarness()

    const tempParent = mkdtempSync(join(tmpdir(), 'piframe-nb-tempvenv-'))
    tempVaults.push(tempParent)
    const created = await service.createVenv(tempParent, 'ephemeral')
    await service.setNotebookVenv('analysis.ipynb', created.path)

    // Run a cell, then restart -> executionCount resets and state is cleared.
    await service.runCell({ notebookPath: 'analysis.ipynb', cellId: 'r1', code: 'z = 7' })
    await waitForEvent(events, (e) => e.kind === 'cell-done' && e.cellId === 'r1')

    const restarted = await service.restart('analysis.ipynb')
    expect(restarted.state).toBe('idle')
    expect(restarted.executionCount).toBe(0)

    const stopped = await service.stop('analysis.ipynb')
    expect(stopped.state).toBe('stopped')

    // Delete the venv directory on disk -> runCell must reject via strict venv gate.
    rmSync(created.path, { recursive: true, force: true })
    await expect(
      service.runCell({ notebookPath: 'analysis.ipynb', cellId: 'r2', code: '1 + 1' })
    ).rejects.toThrow(/no longer exists/)

    // Removing the venv unregisters it and clears binding.
    await service.removeVenv(created.path)
    expect(await service.getNotebookVenv('analysis.ipynb')).toBeNull()
    expect(await service.listVenvs()).toEqual([])
  }, 45_000)

  it('runs cells in a bin/python3-only venv and stops sessions by folder/file prefix', async () => {
    const { vm, service, events } = await createHarness()
    vm.createFolder('', 'subdir')
    await vm.createFile('subdir', 'nested.ipynb')

    // Create a venv and remove bin/python so only bin/python3 remains.
    const tempParent = mkdtempSync(join(tmpdir(), 'piframe-nb-py3only-'))
    tempVaults.push(tempParent)
    const created = await createVenv(tempParent, 'py3only', { bundledPythonPath: TEST_PYTHON! })
    unlinkSync(venvPython(created.path))
    expect(existsSync(venvPython(created.path))).toBe(false)

    const registered = await service.registerExistingVenv(created.path, 'Py3 Only')
    expect(registered.status).toBe('ready')
    await service.setNotebookVenv('subdir/nested.ipynb', created.path)

    await service.runCell({ notebookPath: 'subdir/nested.ipynb', cellId: 'p1', code: '3 * 9' })
    const done = await waitForEvent(events, (e) => e.kind === 'cell-done' && e.cellId === 'p1')
    expect(done.kind === 'cell-done' && done.ok).toBe(true)
    expect(service.getStatus('subdir/nested.ipynb').state).toBe('idle')

    // Stop sessions by parent folder prefix (e.g. on folder rename/move/delete).
    await service.stopSessionsForPrefix('subdir')
    expect(service.getStatus('subdir/nested.ipynb').state).toBe('stopped')
    expect(service.getStatus('subdir/nested.ipynb').executionCount).toBe(0)
  }, 45_000)
})
