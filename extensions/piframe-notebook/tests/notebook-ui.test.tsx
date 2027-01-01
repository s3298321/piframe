// @vitest-environment jsdom
import { act } from 'react'
import { EditorView } from '@codemirror/view'
import { afterEach, describe, expect, it, vi } from 'vitest'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
import { serializeNotebook } from '../src/core/notebook'
import { mount } from '../src/renderer/notebook'
import {
  NOTEBOOK_EVENT_NAME,
  type FileHandlerContext,
  type FileWriteResult,
  type NotebookDocument,
  type NotebookEnvDiscoveryResult,
  type NotebookEnvSelection,
  type NotebookKernelStatus,
  type NotebookRunEvent,
  type PiframeExtensionEvent,
  type PythonEnvironment,
  type ThemeState
} from '../src/shared/types'

function sampleNotebookJson(): string {
  const doc: NotebookDocument = {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' }
    },
    cells: [
      {
        id: 'md-cell',
        cell_type: 'markdown',
        source: '# Intro\nHello **world**',
        execution_count: null,
        outputs: [],
        metadata: {}
      },
      {
        id: 'code-cell',
        cell_type: 'code',
        source: 'print("hi")\n2 + 2',
        execution_count: 1,
        outputs: [
          {
            output_type: 'stream',
            name: 'stdout',
            text: '\u001b[32mgreen line\u001b[0m\n'
          },
          {
            output_type: 'display_data',
            data: {
              'text/html': '<p>Safe</p><script>window.__xss=1</script><img src="x" onerror="alert(1)">'
            },
            metadata: {}
          }
        ],
        metadata: {}
      }
    ]
  }
  return serializeNotebook(doc)
}

interface MockContextOptions {
  initialContent?: string
  initialHash?: string
  environments?: PythonEnvironment[]
  selectedEnv?: PythonEnvironment | null
  writeResult?: FileWriteResult
}

function createMockContext(opts: MockContextOptions = {}) {
  let currentContent = opts.initialContent ?? sampleNotebookJson()
  let currentHash = opts.initialHash ?? 'hash-1'
  const environments: PythonEnvironment[] = opts.environments ?? [
    {
      pythonPath: '/project/.venv/bin/python3',
      name: '.venv (Project)',
      pythonVersion: '3.11.6',
      kind: 'venv',
      status: 'ready',
      isVenv: true,
      venvDir: '/project/.venv'
    },
    {
      pythonPath: '/opt/homebrew/bin/python3',
      name: 'Homebrew Python',
      pythonVersion: '3.12.1',
      kind: 'homebrew',
      status: 'ready',
      isVenv: false
    }
  ]
  let selectedEnv: PythonEnvironment | null = opts.selectedEnv ?? null
  let kernelStatus: NotebookKernelStatus = {
    notebookPath: 'notes/demo.ipynb',
    pythonPath: selectedEnv?.pythonPath ?? null,
    state: 'stopped',
    executionCount: 0,
    runningCellId: null,
    queuedCellIds: []
  }

  const rpcEventListeners = new Set<(event: PiframeExtensionEvent) => void>()
  const externalChangeListeners = new Set<() => void>()
  const themeListeners = new Set<(theme: ThemeState) => void>()
  const scaleListeners = new Set<(scale: number) => void>()

  const emitNotebookEvent = (payload: NotebookRunEvent): void => {
    const extEvent: PiframeExtensionEvent = {
      extensionId: 'piframe-notebook',
      event: NOTEBOOK_EVENT_NAME,
      payload
    }
    for (const listener of rpcEventListeners) listener(extEvent)
  }

  const readText = vi.fn(async () => ({
    path: 'notes/demo.ipynb',
    name: 'demo.ipynb',
    extension: 'ipynb',
    size: currentContent.length,
    mtimeMs: Date.now(),
    hash: currentHash,
    content: currentContent
  }))

  const writeText = vi.fn(
    async (_relPath: string, content: string, _expectedHash?: string | null) => {
      if (opts.writeResult) {
        return opts.writeResult
      }
      currentContent = content
      currentHash = `hash-${Date.now()}`
      return { status: 'ok' as const, mtimeMs: Date.now(), hash: currentHash }
    }
  )

  const rpcCall = vi.fn(async (method: string, params?: unknown) => {
    const p = (params ?? {}) as Record<string, unknown>
    switch (method) {
      case 'env.discover':
        return {
          environments: [...environments],
          projectDefaultPath: selectedEnv?.pythonPath ?? null
        } satisfies NotebookEnvDiscoveryResult
      case 'env.getSelection':
        return {
          pythonPath: selectedEnv?.pythonPath ?? null,
          source: selectedEnv ? 'notebook' : 'none',
          environment: selectedEnv,
          projectDefaultPath: selectedEnv?.pythonPath ?? null
        } satisfies NotebookEnvSelection
      case 'env.select': {
        const pyPath = p.pythonPath as string | null
        selectedEnv = pyPath ? (environments.find((e) => e.pythonPath === pyPath) ?? null) : null
        kernelStatus = {
          ...kernelStatus,
          pythonPath: selectedEnv?.pythonPath ?? null,
          state: 'stopped'
        }
        return { environment: selectedEnv, status: kernelStatus }
      }
      case 'env.addCustom': {
        const pyPath = String(p.pythonPath ?? '')
        if (pyPath.includes('invalid')) {
          throw new Error('Python executable not found.')
        }
        const added: PythonEnvironment = {
          pythonPath: pyPath,
          name: 'Custom Py',
          pythonVersion: '3.11.9',
          kind: 'custom',
          status: 'ready',
          isVenv: false,
          isCustom: true
        }
        environments.unshift(added)
        return { environment: added }
      }
      case 'env.removeCustom':
        return { removed: true }
      case 'kernel.status':
        return kernelStatus
      case 'kernel.runCell': {
        kernelStatus = {
          ...kernelStatus,
          state: 'busy',
          runningCellId: String(p.cellId)
        }
        return kernelStatus
      }
      case 'kernel.interrupt':
      case 'kernel.restart':
      case 'kernel.shutdown':
        kernelStatus = { ...kernelStatus, state: 'stopped', runningCellId: null }
        return kernelStatus
      default:
        throw new Error(`Unexpected RPC: ${method}`)
    }
  })

  const askAbout = vi.fn()
  const onUpdateTextScale = vi.fn()
  const header = {
    actionsEl: document.createElement('div'),
    setBadge: vi.fn(),
    setStatus: vi.fn(),
    setMenuItems: vi.fn()
  }

  const ctx: FileHandlerContext = {
    kind: 'fileHandler',
    extensionId: 'piframe-notebook',
    projectPath: '/project',
    filePath: 'notes/demo.ipynb',
    externalChangeVersion: 0,
    theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
    textScale: 1,
    files: { readText, writeText },
    header,
    rpc: {
      call: rpcCall as FileHandlerContext['rpc']['call'],
      onEvent: (handler) => {
        rpcEventListeners.add(handler)
        return () => rpcEventListeners.delete(handler)
      }
    },
    chat: { askAbout },
    onExternalChange: (handler) => {
      externalChangeListeners.add(handler)
      return () => externalChangeListeners.delete(handler)
    },
    onThemeChange: (handler) => {
      themeListeners.add(handler)
      return () => themeListeners.delete(handler)
    },
    onTextScaleChange: (handler) => {
      scaleListeners.add(handler)
      return () => scaleListeners.delete(handler)
    },
    onUpdateTextScale,
    onOpenSettings: vi.fn()
  }

  return {
    ctx,
    readText,
    writeText,
    rpcCall,
    askAbout,
    onUpdateTextScale,
    emitNotebookEvent,
    setDiskContent: (next: string, nextHash: string) => {
      currentContent = next
      currentHash = nextHash
      for (const listener of externalChangeListeners) listener()
    },
    emitTheme: (theme: ThemeState) => {
      for (const listener of themeListeners) listener(theme)
    },
    emitScale: (scale: number) => {
      for (const listener of scaleListeners) listener(scale)
    }
  }
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
}

describe('piframe-notebook renderer UI (mount)', () => {
  const cleanups: Array<() => void> = []

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
      act(() => cleanup())
    }
    document.body.innerHTML = ''
  })

  it('loads notebook, renders sanitized outputs, and gates execution until existing Python env is selected', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const mock = createMockContext()

    await act(async () => {
      cleanups.push(mount(container, mock.ctx))
    })
    await flushUi()

    // Core owns the filename header; extension renders markdown preview, ANSI stdout, and sanitized HTML without scripts/onerror
    expect(container.querySelector('.pf-pane-header')).toBeNull()
    expect(container.querySelector('[data-testid="markdown-preview"]')?.textContent).toContain(
      'Intro'
    )
    expect(container.querySelector('.ansi-fg-green')?.textContent).toBe('green line')
    const htmlOut = container.querySelector('.nb-out-html')
    expect(htmlOut?.innerHTML).toContain('<p>Safe</p>')
    expect(htmlOut?.innerHTML).not.toContain('<script')
    expect(htmlOut?.innerHTML).not.toContain('onerror')

    // No warning banner is shown above cells — environment is selected solely via the toolbar pill
    expect(container.querySelector('[data-testid="env-prompt-banner"]')).toBeNull()
    expect(container.querySelector('.nb-venv-pill')?.textContent).toContain(
      'Select Python Environment'
    )
    // Must NEVER show bundled Python or create venv controls
    expect(container.textContent).not.toMatch(/Bundled Py|New venv/i)

    // Run cell and Run All buttons are disabled (grayed out) until a Python environment is selected
    const runBtn = container.querySelector('button[aria-label="Run cell"]') as HTMLButtonElement
    const runAllBtn = Array.from(container.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === 'Run All'
    ) as HTMLButtonElement
    expect(runBtn.disabled).toBe(true)
    expect(runAllBtn.disabled).toBe(true)

    await act(async () => {
      runBtn.click()
      runAllBtn.click()
    })
    await flushUi()
    expect(mock.rpcCall).not.toHaveBeenCalledWith('kernel.runCell', expect.anything())

    // Open the environment picker pill and select an existing discovered environment
    const envPill = container.querySelector('.nb-venv-pill') as HTMLButtonElement
    await act(async () => {
      envPill.click()
    })
    await flushUi()

    const envBtn = container.querySelector(
      '[data-python-path="/project/.venv/bin/python3"] .nb-venv-item-select'
    ) as HTMLButtonElement
    await act(async () => {
      envBtn.click()
    })
    await flushUi()

    expect(mock.rpcCall).toHaveBeenCalledWith('env.select', {
      relPath: 'notes/demo.ipynb',
      pythonPath: '/project/.venv/bin/python3'
    })
    expect(container.querySelector('.nb-venv-pill')?.textContent).toContain('.venv')
    expect(runBtn.disabled).toBe(false)
    expect(runAllBtn.disabled).toBe(false)

    // Now clicking Run cell invokes kernel.runCell and streams output events into the cell
    await act(async () => {
      runBtn.click()
    })
    await flushUi()

    expect(mock.rpcCall).toHaveBeenCalledWith('kernel.runCell', {
      relPath: 'notes/demo.ipynb',
      cellId: 'code-cell',
      code: 'print("hi")\n2 + 2'
    })

    const idleStatus: NotebookKernelStatus = {
      notebookPath: 'notes/demo.ipynb',
      pythonPath: '/project/.venv/bin/python3',
      state: 'idle',
      executionCount: 2,
      runningCellId: null,
      queuedCellIds: []
    }

    await act(async () => {
      mock.emitNotebookEvent({
        kind: 'cell-started',
        notebookPath: 'notes/demo.ipynb',
        cellId: 'code-cell',
        executionCount: 2,
        status: { ...idleStatus, state: 'busy', runningCellId: 'code-cell' }
      })
      mock.emitNotebookEvent({
        kind: 'cell-output',
        notebookPath: 'notes/demo.ipynb',
        cellId: 'code-cell',
        output: {
          output_type: 'execute_result',
          execution_count: 2,
          data: { 'text/plain': '4' },
          metadata: {}
        }
      })
      mock.emitNotebookEvent({
        kind: 'cell-done',
        notebookPath: 'notes/demo.ipynb',
        cellId: 'code-cell',
        executionCount: 2,
        ok: true,
        status: idleStatus
      })
    })
    await flushUi()

    expect(container.querySelector('[data-testid="cell-execution-count"]')?.textContent).toBe('[2]')
    expect(container.querySelector('.nb-out-plain')?.textContent).toBe('4')
  })

  it('supports adding a custom existing Python path and displays validation errors', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const mock = createMockContext()

    await act(async () => {
      cleanups.push(mount(container, mock.ctx))
    })
    await flushUi()

    const pill = container.querySelector('.nb-venv-pill') as HTMLButtonElement
    await act(async () => {
      pill.click()
    })
    await flushUi()

    const input = container.querySelector('#pnb-custom-python-path') as HTMLInputElement
    const form = container.querySelector('.nb-custom-env-form') as HTMLFormElement

    // Invalid path shows inline error
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(input, '/invalid/python3')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(container.querySelector('.nb-custom-env-error')?.textContent).toContain(
      'Python executable not found'
    )

    // Valid custom path calls env.addCustom and env.select
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(input, '/usr/local/bin/python3.11')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(mock.rpcCall).toHaveBeenCalledWith('env.addCustom', {
      pythonPath: '/usr/local/bin/python3.11'
    })
    expect(mock.rpcCall).toHaveBeenCalledWith('env.select', {
      relPath: 'notes/demo.ipynb',
      pythonPath: '/usr/local/bin/python3.11'
    })
    expect(container.querySelector('.nb-venv-pill-name')?.textContent).toBe('Custom Py')
  })

  it('handles cell add/delete, external reload when clean, conflict banner, and textScale sync', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const mock = createMockContext()

    await act(async () => {
      cleanups.push(mount(container, mock.ctx))
    })
    await flushUi()

    // External change when clean reloads notebook transparently
    const updatedDoc: NotebookDocument = {
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {},
      cells: [
        {
          id: 'ext-md',
          cell_type: 'markdown',
          source: 'Updated from disk!',
          execution_count: null,
          outputs: [],
          metadata: {}
        }
      ]
    }
    await act(async () => {
      mock.setDiskContent(serializeNotebook(updatedDoc), 'hash-disk-2')
    })
    await flushUi()
    expect(container.textContent).toContain('Updated from disk!')

    // Host textScale update updates CSS variable
    await act(async () => {
      mock.emitScale(1.25)
    })
    await flushUi()
    const page = container.querySelector('.pnb-page') as HTMLElement
    expect(page.style.getPropertyValue('--reading-scale')).toBe('1.25')

    // Adding a cell triggers dirty draft & conflict banner on writeText conflict
    mock.writeText.mockResolvedValueOnce({
      status: 'conflict',
      diskContent: serializeNotebook(updatedDoc),
      diskHash: 'hash-disk-3',
      diskMtimeMs: Date.now()
    })

    const addCodeBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Add Code Cell'
    ) as HTMLButtonElement
    await act(async () => {
      addCodeBtn.click()
    })
    // Trigger manual save via Cmd+S
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true }))
    })
    await flushUi()

    expect(container.querySelector('.writing-conflict-banner')).not.toBeNull()
    expect(container.querySelector('.writing-conflict-banner')?.textContent).toContain(
      'External change detected'
    )
  })

  it('supports Ask about this in Python code cells even when releasing mouse outside the editor or when one endpoint is unmeasured', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const mock = createMockContext()

    await act(async () => {
      cleanups.push(mount(container, mock.ctx))
    })
    await flushUi()

    const cmEl = container.querySelector<HTMLElement>('[data-cell-id="code-cell"] .cm-editor')!
    expect(cmEl).toBeTruthy()
    const view = EditorView.findFromDOM(cmEl)!
    expect(view).toBeTruthy()

    // Simulate one endpoint scrolled out of view (coordsAtPos returns null for start, valid rect for end)
    vi.spyOn(view, 'coordsAtPos').mockImplementation((pos) =>
      pos === 0 ? null : { left: 160, right: 170, top: 180, bottom: 200 }
    )

    // Select first line including trailing newline — trimmed range should report line 1 only
    await act(async () => {
      view.dispatch({ selection: { anchor: 0, head: 12 } })
      view.contentDOM.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 25))
    })

    // Releasing mouse on outer canvas while selection is inside CodeMirror must keep the pill open
    const sel = window.getSelection()
    const lineNode = view.contentDOM.querySelector('.cm-line')?.firstChild ?? view.contentDOM
    if (sel) {
      const r = document.createRange()
      r.selectNodeContents(lineNode)
      sel.removeAllRanges()
      sel.addRange(r)
    }
    await act(async () => {
      container.querySelector('.nb-canvas')!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })

    const askBtn = container.querySelector<HTMLButtonElement>('button.ask-about')
    expect(askBtn).toBeTruthy()

    await act(async () => {
      askBtn!.click()
    })

    expect(mock.askAbout).toHaveBeenCalledWith({
      text: 'print("hi")',
      source: 'code',
      filePath: 'notes/demo.ipynb',
      lineStart: 1,
      lineEnd: 1,
      meta: { cellNumber: 2, part: 'source' }
    })
    expect(view.state.selection.main.empty).toBe(true)
    expect(container.querySelector('button.ask-about')).toBeNull()
  })

  it('delegates header chrome to ctx.header without rendering its own FilePaneHeader', async () => {
    const mock = createMockContext()
    const container = document.createElement('div')
    document.body.appendChild(container)
    let cleanup: (() => void) | undefined
    await act(async () => {
      cleanup = mount(container, mock.ctx)
    })
    await flushUi()

    expect(container.querySelector('.pf-pane-header')).toBeNull()
    expect(mock.ctx.header?.setStatus).toHaveBeenCalled()
    expect(mock.ctx.header?.setMenuItems).toHaveBeenCalledWith([])

    await act(async () => {
      cleanup?.()
    })
    container.remove()
  })

  it('enables spellcheck on Markdown cells while keeping Python code cells opted out', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const mock = createMockContext()

    await act(async () => {
      cleanups.push(mount(container, mock.ctx))
    })
    await flushUi()

    const codeContent = container.querySelector<HTMLElement>(
      '[data-cell-id="code-cell"] .cm-content'
    )
    expect(codeContent?.getAttribute('spellcheck')).toBe('false')

    // Enter editing mode on the markdown cell
    const editMdBtn = container.querySelector<HTMLButtonElement>(
      '[data-cell-id="md-cell"] button[aria-label="Edit markdown"]'
    )
    expect(editMdBtn).not.toBeNull()
    await act(async () => {
      editMdBtn!.click()
    })
    await flushUi()

    const mdContent = container.querySelector<HTMLElement>('[data-cell-id="md-cell"] .cm-content')
    expect(mdContent?.getAttribute('spellcheck')).toBe('true')
  })
})
