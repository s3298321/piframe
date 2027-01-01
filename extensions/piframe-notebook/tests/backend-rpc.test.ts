import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import activate from '../src/main/index'
import {
  NOTEBOOK_EVENT_NAME,
  type BackendRpcHandler,
  type NotebookEnvSelection,
  type NotebookKernelStatus,
  type NotebookRunEvent,
  type PiframeMainContext
} from '../src/shared/types'

function findTestPython(): string | null {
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

const TEST_PYTHON = findTestPython()
const EXTENSION_DIR = path.resolve(__dirname, '..')

function createHarness(
  projectPath: string | null,
  options?: { settings?: PiframeMainContext['settings'] }
) {
  const handlers = new Map<string, BackendRpcHandler>()
  const events: Array<{ event: string; payload?: unknown }> = []

  const ctx: PiframeMainContext = {
    extensionId: 'piframe-notebook',
    extensionDir: EXTENSION_DIR,
    projectPath,
    registerRpc: (method, handler) => {
      handlers.set(method, handler)
    },
    emit: (event, payload) => {
      events.push({ event, payload })
    },
    ...(options?.settings ? { settings: options.settings } : {})
  }

  const dispose = activate(ctx)

  const call = async <T = unknown>(method: string, params?: unknown): Promise<T> => {
    const fn = handlers.get(method)
    if (!fn) throw new Error(`RPC method not registered: ${method}`)
    return (await fn(params)) as T
  }

  return { call, events, dispose, handlers }
}

describe('piframe-notebook backend RPC (src/main/index.ts)', () => {
  const tempDirs: string[] = []
  const disposers: Array<() => Promise<void>> = []
  let prevAgentDir: string | undefined

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(path.join(tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  beforeEach(() => {
    prevAgentDir = process.env.PI_CODING_AGENT_DIR
    process.env.PI_CODING_AGENT_DIR = makeTempDir('pnb-agent-')
  })

  afterEach(async () => {
    await Promise.allSettled(disposers.splice(0).map((d) => d()))
    if (prevAgentDir === undefined) {
      delete process.env.PI_CODING_AGENT_DIR
    } else {
      process.env.PI_CODING_AGENT_DIR = prevAgentDir
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('activates cleanly with projectPath === null without throwing', async () => {
    const { call, dispose, handlers } = createHarness(null)
    disposers.push(dispose)

    expect(handlers.has('env.discover')).toBe(true)
    expect(handlers.has('env.validate')).toBe(true)
    expect(handlers.has('env.select')).toBe(true)
    expect(handlers.has('kernel.runCell')).toBe(true)

    await expect(call('kernel.status', { relPath: 'demo.ipynb' })).rejects.toThrow(
      /No active project/
    )
  })

  it('strictly validates relPath inside projectPath (rejects traversal, absolute, .pi, .piframe, escaping symlinks)', async () => {
    const project = makeTempDir('pnb-rpc-sec-')
    const outside = makeTempDir('pnb-rpc-outside-')
    const secretFile = path.join(outside, 'secret.ipynb')
    writeFileSync(secretFile, '{}')
    symlinkSync(secretFile, path.join(project, 'escape.ipynb'))

    const { call, dispose } = createHarness(project)
    disposers.push(dispose)

    await expect(call('kernel.status', { relPath: '../escape.ipynb' })).rejects.toThrow(
      /traversal/i
    )
    await expect(call('kernel.status', { relPath: '/etc/passwd' })).rejects.toThrow(/Absolute/)
    await expect(call('kernel.status', { relPath: '.pi/settings.json' })).rejects.toThrow(
      /\.pi/
    )
    await expect(call('kernel.status', { relPath: '.piframe/state.json' })).rejects.toThrow(
      /\.piframe/
    )
    await expect(call('kernel.status', { relPath: 'a\0b.ipynb' })).rejects.toThrow(/NUL/)
    await expect(call('kernel.status', { relPath: 'escape.ipynb' })).rejects.toThrow(
      /Symlink escapes/
    )
  })

  it.skipIf(!TEST_PYTHON)(
    'requires selecting an existing Python interpreter, runs cells, streams events, restarts, and disposes kernels',
    async () => {
      const project = makeTempDir('pnb-rpc-run-')
      mkdirSync(path.join(project, 'notes'), { recursive: true })
      const relPath = 'notes/demo.ipynb'
      writeFileSync(path.join(project, relPath), '{"nbformat":4,"nbformat_minor":5,"metadata":{},"cells":[]}')

      const { call, events, dispose } = createHarness(project)
      disposers.push(dispose)

      // Initially no environment is selected
      const initialSel = await call<NotebookEnvSelection>('env.getSelection', { relPath })
      expect(initialSel.pythonPath).toBeNull()
      expect(initialSel.source).toBe('none')

      // Running a cell before selecting an environment fails clearly
      await expect(
        call('kernel.runCell', { relPath, cellId: 'c1', code: '1 + 1' })
      ).rejects.toThrow(/No Python environment is selected/i)

      // Validate and select existing Python 3 interpreter
      const validated = await call<{ environment: { status: string; pythonPath: string } }>(
        'env.addCustom',
        { pythonPath: TEST_PYTHON!, label: 'Test Py3' }
      )
      expect(validated.environment.status).toBe('ready')

      const selected = await call<{
        environment: { status: string; pythonPath: string }
        status: NotebookKernelStatus
      }>('env.select', {
        relPath,
        pythonPath: validated.environment.pythonPath
      })
      expect(selected.environment.status).toBe('ready')

      // Run a cell and wait for cell-done event
      await call<NotebookKernelStatus>('kernel.runCell', {
        relPath,
        cellId: 'c1',
        code: 'val = 21\nprint("hello-rpc")\nval * 2'
      })

      const waitForDone = async (cellId: string): Promise<NotebookRunEvent> => {
        const deadline = Date.now() + 10_000
        while (Date.now() < deadline) {
          const found = events
            .filter((e) => e.event === NOTEBOOK_EVENT_NAME)
            .map((e) => e.payload as NotebookRunEvent)
            .find((e) => e.kind === 'cell-done' && e.cellId === cellId)
          if (found) return found
          await new Promise((r) => setTimeout(r, 25))
        }
        throw new Error(`Timed out waiting for cell-done for ${cellId}`)
      }

      const done1 = await waitForDone('c1')
      expect(done1.kind === 'cell-done' && done1.ok).toBe(true)

      const outputs1 = events
        .filter((e) => e.event === NOTEBOOK_EVENT_NAME)
        .map((e) => e.payload as NotebookRunEvent)
        .filter((e) => e.kind === 'cell-output' && e.cellId === 'c1')
      expect(
        outputs1.some(
          (e) =>
            e.kind === 'cell-output' &&
            e.output.output_type === 'stream' &&
            e.output.text.includes('hello-rpc')
        )
      ).toBe(true)
      expect(
        outputs1.some(
          (e) =>
            e.kind === 'cell-output' &&
            e.output.output_type === 'execute_result' &&
            e.output.data['text/plain'] === '42'
        )
      ).toBe(true)

      // Restart resets execution count & namespace
      const restarted = await call<NotebookKernelStatus>('kernel.restart', { relPath })
      expect(restarted.state).toBe('idle')
      expect(restarted.executionCount).toBe(0)

      // Shutdown stops kernel
      const shut = await call<NotebookKernelStatus>('kernel.shutdown', { relPath })
      expect(shut.state).toBe('stopped')

      // Dispose cleans up cleanly
      await dispose()
    },
    20_000
  )

  it.skipIf(!TEST_PYTHON)(
    'enforces project trust via ctx.settings when reading and persisting project Python selection',
    async () => {
      const project = makeTempDir('pnb-rpc-trust-')
      const relPath = 'demo.ipynb'
      writeFileSync(path.join(project, relPath), '{"cells":[],"metadata":{},"nbformat":4,"nbformat_minor":5}\n')

      let trusted = false
      const backing: Record<string, unknown> = {}
      const mockSettings: NonNullable<PiframeMainContext['settings']> = {
        getAll: (scope) => (scope === 'project' && !trusted ? {} : { ...backing }),
        get: (key, scope) => (scope === 'project' && !trusted ? undefined : backing[key]),
        set: (key, value, scope) => {
          if (scope === 'project' && !trusted) {
            throw new Error('Cannot save project-local extension settings: the current project is not trusted.')
          }
          backing[key] = value
        },
        delete: (key, scope) => {
          if (scope === 'project' && !trusted) {
            throw new Error('Cannot save project-local extension settings: the current project is not trusted.')
          }
          delete backing[key]
        },
        reset: (scope) => {
          if (scope === 'project' && !trusted) {
            throw new Error('Cannot save project-local extension settings: the current project is not trusted.')
          }
          for (const k of Object.keys(backing)) delete backing[k]
        }
      }

      const { call, dispose } = createHarness(project, { settings: mockSettings })
      try {
        await expect(
          call('env.select', { relPath, pythonPath: TEST_PYTHON! })
        ).rejects.toThrow(/not trusted/i)
        await expect(
          call('env.addCustom', { pythonPath: TEST_PYTHON!, label: 'Local Py' })
        ).rejects.toThrow(/not trusted/i)

        // Trust project -> saving succeeds and persists via ctx.settings
        trusted = true
        const selected = await call<{ environment: { pythonPath: string } | null }>('env.select', {
          relPath,
          pythonPath: TEST_PYTHON!
        })
        const selTrusted = await call<{ pythonPath: string | null; source: string }>('env.getSelection', {
          relPath
        })
        expect(selTrusted.source).toBe('notebook')
        expect(selTrusted.pythonPath).toBe(selected.environment?.pythonPath)

        // Revoking trust hides project Python selection again
        trusted = false
        const selUntrusted = await call<{ pythonPath: string | null; source: string }>(
          'env.getSelection',
          { relPath }
        )
        expect(selUntrusted.source).toBe('none')
        expect(selUntrusted.pythonPath).toBeNull()
      } finally {
        await dispose()
      }
    }
  )
})
