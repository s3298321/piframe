// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorView } from '@codemirror/view'
import type {
  BundledPythonStatus,
  ChatQuote,
  NotebookKernelStatus,
  NotebookRunEvent,
  VenvProgressEvent,
  VenvRecord
} from '@shared/types'
import { createCell, parseNotebook, serializeNotebook } from '../../src/core/notebook'
import { formatUserPromptWithQuote } from '../../src/main/pi/service'
import { NotebookView } from '../../src/renderer/notebook/NotebookView'
import { quoteLabelText } from '../../src/renderer/sidechat/SideChatPanel'
import type { FloatingAskOffer } from '../../src/renderer/workspace/AskOfferButton'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flushReact(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

interface MockPiframeEnv {
  venvs: VenvRecord[]
  boundVenvPath: string | null
  bundledStatus: BundledPythonStatus
  kernelStatus: NotebookKernelStatus
  emitNotebookEvent: (event: NotebookRunEvent) => void
  emitVenvProgress: (event: VenvProgressEvent) => void
  mocks: {
    list: ReturnType<typeof vi.fn>
    pickLocation: ReturnType<typeof vi.fn>
    create: ReturnType<typeof vi.fn>
    registerExisting: ReturnType<typeof vi.fn>
    repair: ReturnType<typeof vi.fn>
    remove: ReturnType<typeof vi.fn>
    bundledStatus: ReturnType<typeof vi.fn>
    getVenv: ReturnType<typeof vi.fn>
    setVenv: ReturnType<typeof vi.fn>
    getStatus: ReturnType<typeof vi.fn>
    runCell: ReturnType<typeof vi.fn>
    interrupt: ReturnType<typeof vi.fn>
    restart: ReturnType<typeof vi.fn>
    stop: ReturnType<typeof vi.fn>
  }
}

function createMockPiframe(options?: {
  venvs?: VenvRecord[]
  boundVenvPath?: string | null
  notebookPath?: string
}): MockPiframeEnv {
  const notebookPath = options?.notebookPath ?? 'notebooks/analysis.ipynb'
  const notebookListeners = new Set<(event: NotebookRunEvent) => void>()
  const progressListeners = new Set<(event: VenvProgressEvent) => void>()

  const env: MockPiframeEnv = {
    venvs: options?.venvs ? [...options.venvs] : [],
    boundVenvPath: options?.boundVenvPath ?? null,
    bundledStatus: {
      available: true,
      version: '3.14.8',
      pythonPath: '/Applications/piframe.app/Contents/Resources/python/bin/python3'
    },
    kernelStatus: {
      notebookPath,
      venvPath: options?.boundVenvPath ?? null,
      state: 'stopped',
      executionCount: 0,
      runningCellId: null,
      queuedCellIds: []
    },
    emitNotebookEvent: (event: NotebookRunEvent): void => {
      for (const listener of notebookListeners) listener(event)
    },
    emitVenvProgress: (event: VenvProgressEvent): void => {
      for (const listener of progressListeners) listener(event)
    },
    mocks: {
      list: vi.fn(),
      pickLocation: vi.fn(),
      create: vi.fn(),
      registerExisting: vi.fn(),
      repair: vi.fn(),
      remove: vi.fn(),
      bundledStatus: vi.fn(),
      getVenv: vi.fn(),
      setVenv: vi.fn(),
      getStatus: vi.fn(),
      runCell: vi.fn(),
      interrupt: vi.fn(),
      restart: vi.fn(),
      stop: vi.fn()
    }
  }

  env.mocks.list.mockImplementation(async () => [...env.venvs])
  env.mocks.bundledStatus.mockImplementation(async () => env.bundledStatus)
  env.mocks.getVenv.mockImplementation(async () => {
    if (!env.boundVenvPath) return null
    return env.venvs.find((item) => item.path === env.boundVenvPath) ?? null
  })
  env.mocks.setVenv.mockImplementation(async (_nbPath: string, venvPath: string | null) => {
    env.boundVenvPath = venvPath
    env.kernelStatus = {
      ...env.kernelStatus,
      venvPath,
      state: venvPath ? 'idle' : 'stopped'
    }
    return env.kernelStatus
  })
  env.mocks.getStatus.mockImplementation(async () => env.kernelStatus)
  env.mocks.runCell.mockImplementation(async ({ cellId }: { cellId: string }) => {
    env.kernelStatus = {
      ...env.kernelStatus,
      state: 'busy',
      runningCellId: cellId
    }
    return env.kernelStatus
  })
  env.mocks.interrupt.mockImplementation(async () => {
    env.kernelStatus = {
      ...env.kernelStatus,
      state: 'idle',
      runningCellId: null,
      queuedCellIds: []
    }
    return env.kernelStatus
  })
  env.mocks.restart.mockImplementation(async () => {
    env.kernelStatus = {
      ...env.kernelStatus,
      state: 'idle',
      executionCount: 0,
      runningCellId: null,
      queuedCellIds: []
    }
    return env.kernelStatus
  })
  env.mocks.stop.mockImplementation(async () => {
    env.kernelStatus = {
      ...env.kernelStatus,
      state: 'stopped',
      runningCellId: null,
      queuedCellIds: []
    }
    return env.kernelStatus
  })
  env.mocks.repair.mockImplementation(async (venvPath: string) => {
    const found = env.venvs.find((item) => item.path === venvPath)
    const repaired: VenvRecord = found
      ? { ...found, status: 'ready', statusMessage: undefined }
      : {
          path: venvPath,
          name: 'repaired',
          pythonVersion: '3.14.8',
          createdAt: Date.now(),
          lastUsedAt: Date.now(),
          status: 'ready'
        }
    env.venvs = env.venvs.map((item) => (item.path === venvPath ? repaired : item))
    return repaired
  })
  env.mocks.remove.mockImplementation(async (venvPath: string) => {
    env.venvs = env.venvs.filter((item) => item.path !== venvPath)
    if (env.boundVenvPath === venvPath) {
      env.boundVenvPath = null
      env.kernelStatus = { ...env.kernelStatus, venvPath: null, state: 'stopped' }
    }
  })

  ;(window as unknown as { piframe: unknown }).piframe = {
    venvs: {
      list: env.mocks.list,
      pickLocation: env.mocks.pickLocation,
      create: env.mocks.create,
      registerExisting: env.mocks.registerExisting,
      repair: env.mocks.repair,
      remove: env.mocks.remove,
      bundledStatus: env.mocks.bundledStatus,
      onProgress: (handler: (event: VenvProgressEvent) => void): (() => void) => {
        progressListeners.add(handler)
        return () => progressListeners.delete(handler)
      }
    },
    notebook: {
      getVenv: env.mocks.getVenv,
      setVenv: env.mocks.setVenv,
      getStatus: env.mocks.getStatus,
      runCell: env.mocks.runCell,
      interrupt: env.mocks.interrupt,
      restart: env.mocks.restart,
      stop: env.mocks.stop,
      onEvent: (handler: (event: NotebookRunEvent) => void): (() => void) => {
        notebookListeners.add(handler)
        return () => notebookListeners.delete(handler)
      }
    }
  }

  return env
}

function makeSampleNotebookJson(): string {
  return serializeNotebook({
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {},
    cells: [
      createCell('code', 'print("hello")', 'cell-code-1'),
      createCell('markdown', '# Heading\n\nInline math $x^2 + 1$', 'cell-md-1')
    ]
  })
}

function findButtonByText(root: ParentNode, text: string): HTMLButtonElement | null {
  const buttons = Array.from(root.querySelectorAll('button'))
  return (
    buttons.find((button) => button.textContent?.trim().includes(text)) ?? null
  )
}

describe('NotebookView UI & Venv gate', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)

    if (typeof ResizeObserver === 'undefined') {
      vi.stubGlobal(
        'ResizeObserver',
        class {
          observe(): void {}
          disconnect(): void {}
        }
      )
    }
    if (!Range.prototype.getClientRects) {
      Range.prototype.getClientRects = () => ({ length: 0, item: () => null } as unknown as DOMRectList)
    }
    if (!Range.prototype.getBoundingClientRect) {
      Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0)
    }
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('blocks cell execution when no venv is bound and prompts the venv selection/creation flow', async () => {
    const env = createMockPiframe({ venvs: [], boundVenvPath: null })
    const onChange = vi.fn()

    await act(async () => {
      root.render(
        <NotebookView
          vaultPath="/Users/test/vault"
          filePath="notebooks/analysis.ipynb"
          initialContent={makeSampleNotebookJson()}
          textScale={1}
          isInContext
          onOffer={vi.fn()}
          onChange={onChange}
          onSave={vi.fn()}
        />
      )
    })
    await flushReact()

    expect(container.querySelector('.nb-venv-pill')?.textContent).toContain('Select Environment')
    expect(container.querySelector('.nb-venv-popover')).toBeNull()

    // Try clicking per-cell Run button without a venv bound.
    const runBtn = container.querySelector('button[aria-label="Run cell"]') as HTMLButtonElement
    expect(runBtn).not.toBeNull()
    await act(async () => {
      runBtn.click()
    })
    await flushReact()

    expect(env.mocks.runCell).not.toHaveBeenCalled()
    expect(container.querySelector('.nb-venv-popover-alert')?.textContent).toContain(
      'Select an existing Python virtual environment'
    )
    expect(container.querySelector('.nb-venv-popover')).not.toBeNull()

    // Try Shift+Enter inside CodeMirror editor without a venv bound.
    const cmContent = container.querySelector('[data-cell-id="cell-code-1"] .cm-content') as HTMLElement
    expect(cmContent).not.toBeNull()
    await act(async () => {
      cmContent.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          shiftKey: true,
          bubbles: true,
          cancelable: true
        })
      )
    })
    await flushReact()
    expect(env.mocks.runCell).not.toHaveBeenCalled()

    // Try Run All button without a venv bound.
    const runAllBtn = findButtonByText(container, 'Run All')
    expect(runAllBtn).not.toBeNull()
    await act(async () => {
      runAllBtn!.click()
    })
    await flushReact()
    expect(env.mocks.runCell).not.toHaveBeenCalled()
  })

  it('lists vault-DB venvs with status badges, supports repair/remove/locate, and binds selected venv', async () => {
    const readyVenv: VenvRecord = {
      path: '/Users/test/vault/.venv',
      name: '.venv',
      pythonVersion: '3.14.8',
      createdAt: 1000,
      lastUsedAt: 2000,
      status: 'ready'
    }
    const repairVenv: VenvRecord = {
      path: '/Users/test/vault/.venv-old',
      name: '.venv-old',
      pythonVersion: '3.14.8',
      createdAt: 900,
      lastUsedAt: 1500,
      status: 'needs-repair',
      statusMessage: 'Base Python moved.'
    }
    const missingVenv: VenvRecord = {
      path: '/Users/test/other/.venv-gone',
      name: '.venv-gone',
      pythonVersion: '3.12.0',
      createdAt: 800,
      lastUsedAt: 1000,
      status: 'missing'
    }

    const env = createMockPiframe({
      venvs: [readyVenv, repairVenv, missingVenv],
      boundVenvPath: null
    })

    await act(async () => {
      root.render(
        <NotebookView
          vaultPath="/Users/test/vault"
          filePath="notebooks/analysis.ipynb"
          initialContent={makeSampleNotebookJson()}
          textScale={1}
          isInContext
          onOffer={vi.fn()}
          onChange={vi.fn()}
          onSave={vi.fn()}
        />
      )
    })
    await flushReact()

    const pillBtn = container.querySelector('.nb-venv-pill') as HTMLButtonElement
    expect(pillBtn).not.toBeNull()
    await act(async () => {
      pillBtn.click()
    })
    await flushReact()

    const popover = container.querySelector('.nb-venv-popover')!
    expect(popover).not.toBeNull()
    expect(popover.querySelector('.nb-venv-popover-alert')).toBeNull()
    expect(popover.textContent).toContain('.venv')
    expect(popover.textContent).toContain('.venv-old')
    expect(popover.textContent).toContain('.venv-gone')
    expect(popover.textContent).toContain('ready')
    expect(popover.textContent).toContain('needs-repair')
    expect(popover.textContent).toContain('missing')

    // Repair the needs-repair venv.
    const repairBtn = findButtonByText(popover, 'Repair')
    expect(repairBtn).not.toBeNull()
    await act(async () => {
      repairBtn!.click()
    })
    await flushReact()
    expect(env.mocks.repair).toHaveBeenCalledWith('/Users/test/vault/.venv-old')

    // Remove the missing venv from list.
    const removeBtn = popover.querySelector(
      'button[aria-label="Remove .venv-gone from list"]'
    ) as HTMLButtonElement
    expect(removeBtn).not.toBeNull()
    await act(async () => {
      removeBtn.click()
    })
    await flushReact()
    expect(env.mocks.remove).toHaveBeenCalledWith('/Users/test/other/.venv-gone')

    // Select the ready venv to bind it to this notebook.
    const readyRowBtn = popover.querySelector(
      '[data-venv-path="/Users/test/vault/.venv"] .nb-venv-item-select'
    ) as HTMLButtonElement
    expect(readyRowBtn).not.toBeNull()
    await act(async () => {
      readyRowBtn.click()
    })
    await flushReact()

    expect(env.mocks.setVenv).toHaveBeenCalledWith('notebooks/analysis.ipynb', '/Users/test/vault/.venv')
    expect(container.querySelector('.nb-venv-popover')).toBeNull()
    expect(container.querySelector('.nb-venv-pill')?.textContent).toContain('.venv')
    expect(container.querySelector('.nb-venv-pill')?.textContent).toContain('3.14.8')
  })

  it('opens Create Venv modal, picks Finder location, creates venv, and auto-binds it', async () => {
    const env = createMockPiframe({ venvs: [], boundVenvPath: null })
    env.mocks.pickLocation.mockResolvedValue('/Users/test/custom-envs')
    env.mocks.create.mockImplementation(async ({ parentDir, name }: { parentDir: string; name: string }) => {
      env.emitVenvProgress({
        targetPath: `${parentDir}/${name}`,
        stage: 'creating',
        message: 'Creating Python environment…'
      })
      const created: VenvRecord = {
        path: `${parentDir}/${name}`,
        name,
        pythonVersion: '3.14.8',
        createdAt: Date.now(),
        lastUsedAt: Date.now(),
        status: 'ready'
      }
      env.venvs = [created]
      return created
    })

    await act(async () => {
      root.render(
        <NotebookView
          vaultPath="/Users/test/vault"
          filePath="notebooks/analysis.ipynb"
          initialContent={makeSampleNotebookJson()}
          textScale={1}
          isInContext
          onOffer={vi.fn()}
          onChange={vi.fn()}
          onSave={vi.fn()}
        />
      )
    })
    await flushReact()

    await act(async () => {
      (container.querySelector('.nb-venv-pill') as HTMLButtonElement).click()
    })
    await flushReact()

    const createBtn = findButtonByText(container.querySelector('.nb-venv-popover')!, 'New venv')
    expect(createBtn).not.toBeNull()
    await act(async () => {
      createBtn!.click()
    })
    await flushReact()

    // Modal renders into document.body via portal with vaultPath + .venv preview.
    const dialog = document.body.querySelector('.nb-dialog') as HTMLElement | null
    expect(dialog).not.toBeNull()
    expect(dialog!.querySelector('[data-testid="create-venv-preview"]')?.textContent).toBe(
      '/Users/test/vault/.venv'
    )

    // Pick location in Finder defaulting to vault root.
    const finderBtn = findButtonByText(dialog!, 'Choose in Finder…')
    expect(finderBtn).not.toBeNull()
    await act(async () => {
      finderBtn!.click()
    })
    await flushReact()

    expect(env.mocks.pickLocation).toHaveBeenCalledWith('/Users/test/vault')
    expect(dialog!.querySelector('[data-testid="create-venv-preview"]')?.textContent).toBe(
      '/Users/test/custom-envs/.venv'
    )

    // Change environment folder name via React input setter.
    const nameInput = dialog!.querySelector('#nb-venv-name') as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(nameInput, 'ml-env')
      nameInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flushReact()
    expect(dialog!.querySelector('[data-testid="create-venv-preview"]')?.textContent).toBe(
      '/Users/test/custom-envs/ml-env'
    )

    // Submit creation form.
    const form = dialog!.querySelector('form')!
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushReact()

    expect(env.mocks.create).toHaveBeenCalledWith({
      parentDir: '/Users/test/custom-envs',
      name: 'ml-env'
    })
    expect(env.mocks.setVenv).toHaveBeenCalledWith(
      'notebooks/analysis.ipynb',
      '/Users/test/custom-envs/ml-env'
    )
    expect(document.body.querySelector('.nb-dialog')).toBeNull()
    expect(container.querySelector('.nb-venv-pill')?.textContent).toContain('ml-env')
  })

  it('executes cells and renders streaming stdout, stderr, sanitized HTML, PNG images, and error tracebacks', async () => {
    const readyVenv: VenvRecord = {
      path: '/Users/test/vault/.venv',
      name: '.venv',
      pythonVersion: '3.14.8',
      createdAt: 1000,
      lastUsedAt: 2000,
      status: 'ready'
    }
    const env = createMockPiframe({
      venvs: [readyVenv],
      boundVenvPath: readyVenv.path
    })
    let latestSerialized = ''

    await act(async () => {
      root.render(
        <NotebookView
          vaultPath="/Users/test/vault"
          filePath="notebooks/analysis.ipynb"
          initialContent={makeSampleNotebookJson()}
          textScale={1}
          isInContext
          onOffer={vi.fn()}
          onChange={(next) => {
            latestSerialized = next
          }}
          onSave={vi.fn()}
        />
      )
    })
    await flushReact()

    const runBtn = container.querySelector('button[aria-label="Run cell"]') as HTMLButtonElement
    await act(async () => {
      runBtn.click()
    })
    await flushReact()

    expect(env.mocks.runCell).toHaveBeenCalledWith({
      notebookPath: 'notebooks/analysis.ipynb',
      cellId: 'cell-code-1',
      code: 'print("hello")'
    })

    // Stream execution lifecycle events from kernel.
    const busyStatus: NotebookKernelStatus = {
      notebookPath: 'notebooks/analysis.ipynb',
      venvPath: readyVenv.path,
      state: 'busy',
      executionCount: 1,
      runningCellId: 'cell-code-1',
      queuedCellIds: []
    }
    const idleStatus: NotebookKernelStatus = {
      ...busyStatus,
      state: 'idle',
      runningCellId: null
    }

    await act(async () => {
      env.emitNotebookEvent({
        kind: 'cell-started',
        notebookPath: 'notebooks/analysis.ipynb',
        cellId: 'cell-code-1',
        executionCount: 1,
        status: busyStatus
      })
    })
    await flushReact()

    // While running, gutter shows [*] and Interrupt button is visible.
    expect(container.querySelector('[data-testid="cell-execution-count"]')?.textContent).toBe('[*]')
    expect(findButtonByText(container, 'Interrupt')).not.toBeNull()

    await act(async () => {
      env.emitNotebookEvent({
        kind: 'cell-output',
        notebookPath: 'notebooks/analysis.ipynb',
        cellId: 'cell-code-1',
        output: {
          output_type: 'stream',
          name: 'stdout',
          text: '\u001b[32mhello\u001b[0m '
        }
      })
      env.emitNotebookEvent({
        kind: 'cell-output',
        notebookPath: 'notebooks/analysis.ipynb',
        cellId: 'cell-code-1',
        output: {
          output_type: 'stream',
          name: 'stdout',
          text: 'world\n'
        }
      })
      env.emitNotebookEvent({
        kind: 'cell-output',
        notebookPath: 'notebooks/analysis.ipynb',
        cellId: 'cell-code-1',
        output: {
          output_type: 'stream',
          name: 'stderr',
          text: 'DeprecationWarning: old api\n'
        }
      })
      env.emitNotebookEvent({
        kind: 'cell-output',
        notebookPath: 'notebooks/analysis.ipynb',
        cellId: 'cell-code-1',
        output: {
          output_type: 'execute_result',
          execution_count: 1,
          data: {
            'text/html': '<table><tr><th>A</th></tr><tr><td>42</td></tr></table><script>window.__xss=1</script>',
            'text/plain': '   A\n0 42'
          },
          metadata: {}
        }
      })
      env.emitNotebookEvent({
        kind: 'cell-output',
        notebookPath: 'notebooks/analysis.ipynb',
        cellId: 'cell-code-1',
        output: {
          output_type: 'display_data',
          data: {
            'image/png': 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
          },
          metadata: {}
        }
      })
      env.emitNotebookEvent({
        kind: 'cell-output',
        notebookPath: 'notebooks/analysis.ipynb',
        cellId: 'cell-code-1',
        output: {
          output_type: 'error',
          ename: 'ZeroDivisionError',
          evalue: 'division by zero',
          traceback: ['\u001b[31mTraceback (most recent call last):\u001b[0m', '  File "<cell>", line 1']
        }
      })
      env.emitNotebookEvent({
        kind: 'cell-done',
        notebookPath: 'notebooks/analysis.ipynb',
        cellId: 'cell-code-1',
        executionCount: 1,
        ok: false,
        status: idleStatus
      })
    })
    await flushReact()

    expect(container.querySelector('[data-testid="cell-execution-count"]')?.textContent).toBe('[1]')

    // Coalesced ANSI stdout
    const stdoutEl = container.querySelector('.nb-out-stdout')
    expect(stdoutEl?.textContent).toBe('hello world\n')
    expect(stdoutEl?.querySelector('.ansi-fg-green')?.textContent).toBe('hello')

    // Distinct stderr
    const stderrEl = container.querySelector('.nb-out-stderr')
    expect(stderrEl?.textContent).toContain('DeprecationWarning')

    // Rich HTML sanitized (table preserved, script stripped)
    const htmlEl = container.querySelector('.nb-out-html')
    expect(htmlEl?.querySelector('table td')?.textContent).toBe('42')
    expect(htmlEl?.querySelector('script')).toBeNull()

    // Base64 PNG image
    const imgEl = container.querySelector('.nb-out-image') as HTMLImageElement | null
    expect(imgEl).not.toBeNull()
    expect(imgEl!.src).toContain('data:image/png;base64,iVBORw0KGgo')

    // Styled error traceback with ANSI coloring
    const errEl = container.querySelector('.nb-out-error')
    expect(errEl?.textContent).toContain('ZeroDivisionError: division by zero')
    expect(errEl?.querySelector('.ansi-fg-red')?.textContent).toContain('Traceback')

    // Serialized back via onChange
    expect(latestSerialized.length).toBeGreaterThan(0)
    const parsed = parseNotebook(latestSerialized)
    expect(parsed.cells[0]?.execution_count).toBe(1)
    expect(parsed.cells[0]?.outputs.length).toBe(5)
  })

  it('renders and edits markdown cells, adds/reorders/deletes cells, and serializes changes via onChange', async () => {
    const readyVenv: VenvRecord = {
      path: '/Users/test/vault/.venv',
      name: '.venv',
      pythonVersion: '3.14.8',
      createdAt: 1000,
      lastUsedAt: 2000,
      status: 'ready'
    }
    createMockPiframe({
      venvs: [readyVenv],
      boundVenvPath: readyVenv.path
    })

    let latestSerialized = makeSampleNotebookJson()

    await act(async () => {
      root.render(
        <NotebookView
          vaultPath="/Users/test/vault"
          filePath="notebooks/analysis.ipynb"
          initialContent={latestSerialized}
          textScale={1}
          isInContext
          onOffer={vi.fn()}
          onChange={(next) => {
            latestSerialized = next
          }}
          onSave={vi.fn()}
        />
      )
    })
    await flushReact()

    // Code cell shows its `py` badge to the right of the execution count.
    const codeHeaderStart = container.querySelector('[data-cell-id="cell-code-1"] .nb-cell-header-start')!
    expect(Array.from(codeHeaderStart.children).map((el) => el.className)).toEqual([
      'nb-cell-run-btn',
      'nb-cell-count',
      'nb-cell-type-badge'
    ])
    expect(codeHeaderStart.querySelector('.nb-cell-type-badge')?.textContent).toBe('py')

    // Markdown cell starts in rendered preview mode with KaTeX MathML, edit action, and no run button or `md` badge.
    const mdPreview = container.querySelector('[data-cell-id="cell-md-1"] [data-testid="markdown-preview"]')
    expect(mdPreview).not.toBeNull()
    expect(mdPreview!.querySelector('h1')?.textContent).toBe('Heading')
    expect(mdPreview!.querySelector('math')).not.toBeNull()
    expect(container.querySelector('[data-cell-id="cell-md-1"] .nb-cell-run-btn')).toBeNull()
    expect(container.querySelector('[data-cell-id="cell-md-1"] .nb-cell-type-badge')).toBeNull()
    expect(
      container.querySelector('[data-cell-id="cell-md-1"] .nb-cell-actions button[aria-label="Edit markdown"]')
    ).not.toBeNull()

    // Double-click switches markdown cell to CodeMirror editor.
    await act(async () => {
      mdPreview!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    await flushReact()

    const mdEditor = container.querySelector('[data-cell-id="cell-md-1"] .cm-content')
    expect(mdEditor).not.toBeNull()

    // In editing mode, the run button appears to the left of the `md` badge and the edit/check action is hidden.
    const mdHeaderStart = container.querySelector('[data-cell-id="cell-md-1"] .nb-cell-header-start')!
    expect(Array.from(mdHeaderStart.children).map((el) => el.className)).toEqual([
      'nb-cell-run-btn',
      'nb-cell-type-badge'
    ])
    expect(mdHeaderStart.querySelector('.nb-cell-type-badge')?.textContent).toBe('md')
    expect(
      container.querySelector('[data-cell-id="cell-md-1"] .nb-cell-actions button[aria-label="Edit markdown"]')
    ).toBeNull()
    expect(
      container.querySelector('[data-cell-id="cell-md-1"] .nb-cell-actions button[aria-label="Render markdown"]')
    ).toBeNull()

    // The header's run button returns to the rendered preview.
    const renderBtn = container.querySelector(
      '[data-cell-id="cell-md-1"] .nb-cell-header-start button.nb-cell-run-btn[aria-label="Render markdown"]'
    ) as HTMLButtonElement
    expect(renderBtn).not.toBeNull()
    await act(async () => {
      renderBtn.click()
    })
    await flushReact()
    expect(container.querySelector('[data-cell-id="cell-md-1"] [data-testid="markdown-preview"]')).not.toBeNull()
    expect(container.querySelector('[data-cell-id="cell-md-1"] .nb-cell-run-btn')).toBeNull()
    expect(container.querySelector('[data-cell-id="cell-md-1"] .nb-cell-type-badge')).toBeNull()

    // Move markdown cell up (now index 0).
    const moveUpBtn = container.querySelector(
      '[data-cell-id="cell-md-1"] button[aria-label="Move cell up"]'
    ) as HTMLButtonElement
    await act(async () => {
      moveUpBtn.click()
    })
    await flushReact()

    let parsed = parseNotebook(latestSerialized)
    expect(parsed.cells.map((cell) => cell.id)).toEqual(['cell-md-1', 'cell-code-1'])

    // The toolbar add button inserts after the selected cell (the moved markdown cell).
    const addCodeBtn = findButtonByText(container.querySelector('.nb-toolbar')!, 'Code')
    expect(addCodeBtn).not.toBeNull()
    await act(async () => {
      addCodeBtn!.click()
    })
    await flushReact()

    parsed = parseNotebook(latestSerialized)
    expect(parsed.cells.length).toBe(3)
    expect(parsed.cells[0]?.id).toBe('cell-md-1')
    expect(parsed.cells[1]?.cell_type).toBe('code')
    expect(parsed.cells[2]?.id).toBe('cell-code-1')

    // The add buttons below the cells always append, whichever cell is selected.
    const addMarkdownBtn = findButtonByText(container.querySelector('.nb-bottom-actions')!, 'Add Markdown Cell')
    await act(async () => {
      container.querySelector<HTMLElement>('[data-cell-id="cell-md-1"]')!.click()
      addMarkdownBtn!.click()
    })
    await flushReact()

    parsed = parseNotebook(latestSerialized)
    expect(parsed.cells.length).toBe(4)
    expect(parsed.cells[3]?.cell_type).toBe('markdown')
    expect(parsed.cells[2]?.id).toBe('cell-code-1')

    // Delete the original code cell.
    const deleteBtn = container.querySelector(
      '[data-cell-id="cell-code-1"] button[aria-label="Delete cell"]'
    ) as HTMLButtonElement
    await act(async () => {
      deleteBtn.click()
    })
    await flushReact()

    parsed = parseNotebook(latestSerialized)
    expect(parsed.cells.length).toBe(3)
    expect(parsed.cells.some((cell) => cell.id === 'cell-code-1')).toBe(false)
  })

  it('locates an existing venv via Finder, registers it, and binds it automatically', async () => {
    const env = createMockPiframe({ venvs: [], boundVenvPath: null })
    const located: VenvRecord = {
      path: '/Users/test/existing/.venv',
      name: '.venv',
      pythonVersion: '3.14.8',
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
      status: 'ready'
    }
    env.mocks.pickLocation.mockResolvedValue(located.path)
    env.mocks.registerExisting.mockImplementation(async () => {
      env.venvs = [located]
      return located
    })

    await act(async () => {
      root.render(
        <NotebookView
          vaultPath="/Users/test/vault"
          filePath="notebooks/analysis.ipynb"
          initialContent={makeSampleNotebookJson()}
          textScale={1}
          isInContext
          onOffer={vi.fn()}
          onChange={vi.fn()}
          onSave={vi.fn()}
        />
      )
    })
    await flushReact()

    await act(async () => {
      (container.querySelector('.nb-venv-pill') as HTMLButtonElement).click()
    })
    await flushReact()

    const locateBtn = findButtonByText(container.querySelector('.nb-venv-popover')!, 'Add venv')
    expect(locateBtn).not.toBeNull()
    await act(async () => {
      locateBtn!.click()
    })
    await flushReact()

    expect(env.mocks.pickLocation).toHaveBeenCalledWith('/Users/test/vault')
    expect(env.mocks.registerExisting).toHaveBeenCalledWith('/Users/test/existing/.venv')
    expect(env.mocks.setVenv).toHaveBeenCalledWith('notebooks/analysis.ipynb', '/Users/test/existing/.venv')
    expect(container.querySelector('.nb-venv-popover')).toBeNull()
    expect(container.querySelector('.nb-venv-pill')?.textContent).toContain('.venv')
  })

  it('supports Shift+Enter run-and-append at bottom, Interrupt while busy, and SVG/LaTeX/JSON MIME outputs', async () => {
    const readyVenv: VenvRecord = {
      path: '/Users/test/vault/.venv',
      name: '.venv',
      pythonVersion: '3.14.8',
      createdAt: 1000,
      lastUsedAt: 2000,
      status: 'ready'
    }
    const env = createMockPiframe({
      venvs: [readyVenv],
      boundVenvPath: readyVenv.path
    })

    const singleCodeNb = serializeNotebook({
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {},
      cells: [createCell('code', 'x = 1', 'only-code')]
    })
    let latestSerialized = singleCodeNb

    await act(async () => {
      root.render(
        <NotebookView
          vaultPath="/Users/test/vault"
          filePath="notebooks/analysis.ipynb"
          initialContent={singleCodeNb}
          textScale={1}
          isInContext
          onOffer={vi.fn()}
          onChange={(next) => {
            latestSerialized = next
          }}
          onSave={vi.fn()}
        />
      )
    })
    await flushReact()

    // Shift+Enter on the last cell runs it and appends a new code cell below.
    const cmContent = container.querySelector('[data-cell-id="only-code"] .cm-content') as HTMLElement
    await act(async () => {
      cmContent.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          shiftKey: true,
          bubbles: true,
          cancelable: true
        })
      )
    })
    await flushReact()

    expect(env.mocks.runCell).toHaveBeenCalledWith({
      notebookPath: 'notebooks/analysis.ipynb',
      cellId: 'only-code',
      code: 'x = 1'
    })
    expect(parseNotebook(latestSerialized).cells.length).toBe(2)

    // Clicking Interrupt while busy calls interrupt IPC.
    const interruptBtn = findButtonByText(container, 'Interrupt')
    expect(interruptBtn).not.toBeNull()
    await act(async () => {
      interruptBtn!.click()
    })
    await flushReact()
    expect(env.mocks.interrupt).toHaveBeenCalledWith('notebooks/analysis.ipynb')

    // Emit SVG (with script to strip), LaTeX, and JSON MIME outputs.
    await act(async () => {
      env.emitNotebookEvent({
        kind: 'cell-output',
        notebookPath: 'notebooks/analysis.ipynb',
        cellId: 'only-code',
        output: {
          output_type: 'display_data',
          data: {
            'image/svg+xml': '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/><script>alert(1)</script></svg>'
          },
          metadata: {}
        }
      })
      env.emitNotebookEvent({
        kind: 'cell-output',
        notebookPath: 'notebooks/analysis.ipynb',
        cellId: 'only-code',
        output: {
          output_type: 'execute_result',
          execution_count: 1,
          data: {
            'text/latex': '$$E = mc^2$$'
          },
          metadata: {}
        }
      })
      env.emitNotebookEvent({
        kind: 'cell-output',
        notebookPath: 'notebooks/analysis.ipynb',
        cellId: 'only-code',
        output: {
          output_type: 'execute_result',
          execution_count: 1,
          data: {
            'application/json': { ok: true, count: 3 }
          },
          metadata: {}
        }
      })
    })
    await flushReact()

    expect(container.querySelector('.nb-out-svg svg circle')).not.toBeNull()
    expect(container.querySelector('.nb-out-svg script')).toBeNull()
    expect(container.querySelector('.nb-out-latex math')).not.toBeNull()
    expect(container.querySelector('.nb-out-json')?.textContent).toContain('"count": 3')
  })

  it('strips javascript: URIs with // or # while preserving valid data:image/png in text/html outputs', async () => {
    const readyVenv: VenvRecord = {
      path: '/Users/test/vault/.venv',
      name: '.venv',
      pythonVersion: '3.14.8',
      createdAt: 1000,
      lastUsedAt: 2000,
      status: 'ready'
    }
    const env = createMockPiframe({
      venvs: [readyVenv],
      boundVenvPath: readyVenv.path
    })

    await act(async () => {
      root.render(
        <NotebookView
          vaultPath="/Users/test/vault"
          filePath="notebooks/analysis.ipynb"
          initialContent={makeSampleNotebookJson()}
          textScale={1}
          isInContext
          onOffer={vi.fn()}
          onChange={vi.fn()}
          onSave={vi.fn()}
        />
      )
    })
    await flushReact()

    await act(async () => {
      env.emitNotebookEvent({
        kind: 'cell-output',
        notebookPath: 'notebooks/analysis.ipynb',
        cellId: 'cell-code-1',
        output: {
          output_type: 'display_data',
          data: {
            'text/html':
              '<a id="xss1" href="javascript:alert(1)//">bad1</a>' +
              '<a id="xss2" href="javascript:alert(1)#x">bad2</a>' +
              '<a id="oklink" href="https://example.com">good</a>' +
              '<img id="inlinepng" src="data:image/png;base64,iVBORw0KGgo=" alt="ok" />'
          },
          metadata: {}
        }
      })
    })
    await flushReact()

    const htmlEl = container.querySelector('.nb-out-html')!
    expect(htmlEl.querySelector('#xss1')?.getAttribute('href')).toBeNull()
    expect(htmlEl.querySelector('#xss2')?.getAttribute('href')).toBeNull()
    expect(htmlEl.querySelector('#oklink')?.getAttribute('href')).toBe('https://example.com')
    expect(htmlEl.querySelector('#inlinepng')?.getAttribute('src')).toBe(
      'data:image/png;base64,iVBORw0KGgo='
    )
  })

  it('aborts Run All if Cell 1 errors immediately, preserves EditorView on reorder, refreshes stale venv on run failure, and ignores executionCount 0', async () => {
    const readyVenv: VenvRecord = {
      path: '/Users/test/vault/.venv',
      name: '.venv',
      pythonVersion: '3.14.8',
      createdAt: 1000,
      lastUsedAt: 2000,
      status: 'ready'
    }
    const env = createMockPiframe({
      venvs: [readyVenv],
      boundVenvPath: readyVenv.path
    })

    const twoCodeNb = serializeNotebook({
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {},
      cells: [
        createCell('code', '1 / 0', 'code-a'),
        createCell('code', 'print("should not run")', 'code-b')
      ]
    })

    await act(async () => {
      root.render(
        <NotebookView
          vaultPath="/Users/test/vault"
          filePath="notebooks/analysis.ipynb"
          initialContent={twoCodeNb}
          textScale={1}
          isInContext
          onOffer={vi.fn()}
          onChange={vi.fn()}
          onSave={vi.fn()}
        />
      )
    })
    await flushReact()

    // Preserves EditorView DOM instance (and aria-label updates via Compartment) when reordering cells.
    const editorDomBefore = container.querySelector('[data-cell-id="code-b"] .cm-editor')
    const moveUpBtn = container.querySelector(
      '[data-cell-id="code-b"] button[aria-label="Move cell up"]'
    ) as HTMLButtonElement
    await act(async () => {
      moveUpBtn.click()
    })
    await flushReact()

    const editorDomAfter = container.querySelector('[data-cell-id="code-b"] .cm-editor')
    expect(editorDomAfter).toBe(editorDomBefore)
    expect(
      container.querySelector('[data-cell-id="code-b"] .cm-content')?.getAttribute('aria-label')
    ).toBe('Python code cell 1')

    // Move back so code-a is first again.
    const moveDownBtn = container.querySelector(
      '[data-cell-id="code-b"] button[aria-label="Move cell down"]'
    ) as HTMLButtonElement
    await act(async () => {
      moveDownBtn.click()
    })
    await flushReact()

    // Simulate Cell 1 erroring synchronously during runCell (before Cell 2 is queued).
    env.mocks.runCell.mockImplementationOnce(async ({ cellId }: { cellId: string }) => {
      const idleStatus: NotebookKernelStatus = {
        ...env.kernelStatus,
        state: 'idle',
        runningCellId: null
      }
      env.emitNotebookEvent({
        kind: 'cell-done',
        notebookPath: 'notebooks/analysis.ipynb',
        cellId,
        executionCount: 0,
        ok: false,
        error: 'Kernel failed to start',
        status: idleStatus
      })
      return idleStatus
    })

    const runAllBtn = findButtonByText(container, 'Run All')!
    await act(async () => {
      runAllBtn.click()
    })
    await flushReact()

    // Run All must stop after code-a and NOT invoke code-b.
    expect(env.mocks.runCell).toHaveBeenCalledTimes(1)
    expect(env.mocks.runCell).toHaveBeenCalledWith({
      notebookPath: 'notebooks/analysis.ipynb',
      cellId: 'code-a',
      code: '1 / 0'
    })
    // executionCount 0 must not overwrite [ ] with [0].
    expect(
      container.querySelector('[data-cell-id="code-a"] [data-testid="cell-execution-count"]')?.textContent
    ).toBe('[ ]')

    // Simulate bound venv externally deleted on disk -> runCell rejects -> UI refreshes venv status & opens gate.
    env.venvs = [{ ...readyVenv, status: 'missing', statusMessage: 'Directory removed.' }]
    env.mocks.runCell.mockRejectedValueOnce(new Error('Bound virtual environment is missing.'))

    const runBtn = container.querySelector(
      '[data-cell-id="code-a"] button[aria-label="Run cell"]'
    ) as HTMLButtonElement
    await act(async () => {
      runBtn.click()
    })
    await flushReact()

    expect(container.querySelector('.nb-venv-popover')).not.toBeNull()
    expect(container.querySelector('.nb-venv-popover-alert')?.textContent).toContain('missing')
  })

  it('offers "Ask about this" for text selected in a rendered Markdown cell, with the cell number', async () => {
    createMockPiframe({ venvs: [], boundVenvPath: null })
    const onOffer = vi.fn()
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 200, 80, 20))

    await act(async () => {
      root.render(
        <NotebookView
          vaultPath="/Users/test/vault"
          filePath="notebooks/analysis.ipynb"
          initialContent={makeSampleNotebookJson()}
          textScale={1}
          isInContext={false}
          onOffer={onOffer}
          onChange={vi.fn()}
          onSave={vi.fn()}
        />
      )
    })
    await flushReact()

    const heading = container.querySelector('[data-cell-id="cell-md-1"] [data-testid="markdown-preview"] h1')!
    expect(heading).not.toBeNull()
    const range = document.createRange()
    range.selectNodeContents(heading)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    onOffer.mockClear()
    await act(async () => {
      heading.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })

    expect(onOffer).toHaveBeenLastCalledWith(
      expect.objectContaining({
        quote: {
          text: 'Heading',
          source: 'editor',
          filePath: 'notebooks/analysis.ipynb',
          isPrivateFile: true,
          cell: { number: 2, part: 'source' }
        },
        x: 140,
        y: 200
      })
    )

    // A click outside any rendered Markdown cell clears the offer.
    window.getSelection()!.removeAllRanges()
    await act(async () => {
      container.querySelector('.nb-toolbar')!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    expect(onOffer).toHaveBeenLastCalledWith(null)
  })

  it('offers "Ask about this" for text selected in a code cell editor, with cell and line numbers', async () => {
    createMockPiframe({ venvs: [], boundVenvPath: null })
    const onOffer = vi.fn()

    await act(async () => {
      root.render(
        <NotebookView
          vaultPath="/Users/test/vault"
          filePath="notebooks/analysis.ipynb"
          initialContent={makeSampleNotebookJson()}
          textScale={1}
          isInContext
          onOffer={onOffer}
          onChange={vi.fn()}
          onSave={vi.fn()}
        />
      )
    })
    await flushReact()

    const content = container.querySelector('[data-cell-id="cell-code-1"] .cm-content') as HTMLElement
    const editor = EditorView.findFromDOM(content)!
    expect(editor).not.toBeNull()
    vi.spyOn(editor, 'coordsAtPos').mockReturnValue({ left: 40, right: 60, top: 300, bottom: 316 })
    await act(async () => {
      editor.dispatch({ selection: { anchor: 0, head: 5 } })
      content.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
    })

    expect(onOffer).toHaveBeenLastCalledWith(
      expect.objectContaining({
        quote: {
          text: 'print',
          source: 'code',
          filePath: 'notebooks/analysis.ipynb',
          isPrivateFile: false,
          cell: { number: 1, part: 'source' },
          lineStart: 1,
          lineEnd: 1
        },
        x: 50,
        y: 300
      })
    )

    // Attaching the quote collapses the editor selection.
    const offer = onOffer.mock.lastCall![0] as FloatingAskOffer
    offer.onAttach!()
    expect(editor.state.selection.main.empty).toBe(true)
  })

  it('offers "Ask about this" for text selected in a cell output, marked as that cell\'s output', async () => {
    createMockPiframe({ venvs: [], boundVenvPath: null })
    const onOffer = vi.fn()
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 200, 80, 20))
    const code = createCell('code', 'print("hello")', 'cell-code-1')
    code.outputs = [{ output_type: 'stream', name: 'stdout', text: 'hello world\n' }]

    await act(async () => {
      root.render(
        <NotebookView
          vaultPath="/Users/test/vault"
          filePath="notebooks/analysis.ipynb"
          initialContent={serializeNotebook({ nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [code] })}
          textScale={1}
          isInContext
          onOffer={onOffer}
          onChange={vi.fn()}
          onSave={vi.fn()}
        />
      )
    })
    await flushReact()

    const stream = container.querySelector('[data-cell-id="cell-code-1"] .nb-outputs .nb-out-stream')!
    expect(stream).not.toBeNull()
    const range = document.createRange()
    range.selectNodeContents(stream)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    await act(async () => {
      stream.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })

    expect(onOffer).toHaveBeenLastCalledWith(
      expect.objectContaining({
        quote: {
          text: 'hello world',
          source: 'code',
          filePath: 'notebooks/analysis.ipynb',
          isPrivateFile: false,
          cell: { number: 1, part: 'output' }
        }
      })
    )
  })

  it('labels and formats notebook quotes with the cell number', () => {
    const quote: ChatQuote = {
      text: 'print',
      source: 'code',
      filePath: 'notebooks/analysis.ipynb',
      isPrivateFile: false,
      cell: { number: 3, part: 'source' },
      lineStart: 2,
      lineEnd: 4
    }
    expect(quoteLabelText(quote)).toBe('analysis.ipynb · Cell 3, lines 2-4')
    expect(quoteLabelText({ ...quote, lineStart: undefined, lineEnd: undefined })).toBe('analysis.ipynb · Cell 3')
    expect(quoteLabelText({ ...quote, isPrivateFile: true })).toBe('Selected passage from private file · Cell 3')
    expect(formatUserPromptWithQuote('Explain', quote, () => true)).toContain(
      '[Selected excerpt from file: notebooks/analysis.ipynb, cell 3, lines 2-4]'
    )

    const outputQuote: ChatQuote = { ...quote, cell: { number: 3, part: 'output' }, lineStart: undefined, lineEnd: undefined }
    expect(quoteLabelText(outputQuote)).toBe('analysis.ipynb · Cell 3 · Output')
    expect(quoteLabelText({ ...outputQuote, isPrivateFile: true })).toBe(
      'Selected passage from private file · Cell 3 · Output'
    )
    expect(formatUserPromptWithQuote('Explain', outputQuote, () => true)).toContain(
      '[Selected excerpt from file: notebooks/analysis.ipynb, cell 3 output]'
    )
  })
})
