// @vitest-environment jsdom
import { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import piframeSvgExtension from '../index'
import { mount } from '../src/svg-viewer'
import type { FileHandlerContext, FileWriteResult, ThemeState } from '../src/types'

const SAMPLE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100">
  <rect width="200" height="100" fill="#4f46e5" />
</svg>
`

const UPDATED_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" viewBox="0 0 400 200">
  <circle cx="200" cy="100" r="80" fill="#10b981" />
</svg>
`

const DEFAULT_THEME: ThemeState = {
  theme: 'bond',
  effectiveAppearance: 'dark',
  reducedTransparency: false
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function createMockContext(options: {
  filePath?: string
  content?: string
  hash?: string
  size?: number
  writeResult?: FileWriteResult | ((content: string, expectedHash?: string | null) => FileWriteResult)
} = {}) {
  const filePath = options.filePath ?? 'assets/diagram.svg'
  let diskContent = options.content ?? SAMPLE_SVG
  let diskHash = options.hash ?? 'hash-v1'
  const size = options.size ?? diskContent.length

  const externalListeners = new Set<() => void>()
  const themeListeners = new Set<(theme: ThemeState) => void>()
  const scaleListeners = new Set<(scale: number) => void>()

  const stat = vi.fn(async () => ({
    path: filePath,
    name: filePath.split('/').pop() ?? filePath,
    extension: 'svg',
    size,
    mtimeMs: 1000,
    hash: diskHash
  }))

  const readText = vi.fn(async () => ({
    path: filePath,
    name: filePath.split('/').pop() ?? filePath,
    extension: 'svg',
    size: diskContent.length,
    mtimeMs: 1000,
    hash: diskHash,
    content: diskContent
  }))

  const writeText = vi.fn(async (_relPath: string, content: string, expectedHash?: string | null) => {
    if (options.writeResult) {
      return typeof options.writeResult === 'function'
        ? options.writeResult(content, expectedHash)
        : options.writeResult
    }
    if (expectedHash && expectedHash !== diskHash) {
      return {
        status: 'conflict' as const,
        diskContent,
        diskHash,
        diskMtimeMs: 2000
      }
    }
    diskContent = content
    diskHash = `hash-${content.length}-${Date.now()}`
    return {
      status: 'ok' as const,
      mtimeMs: 2000,
      hash: diskHash
    }
  })

  const askAbout = vi.fn()
  const onUpdateTextScale = vi.fn()
  const onRevealInFinder = vi.fn()
  const onOpenSettings = vi.fn()
  let menuSource:
    | import('../src/types').FileHandlerHeaderMenuItem[]
    | (() => import('../src/types').FileHandlerHeaderMenuItem[]) = []
  const header = {
    actionsEl: document.createElement('div'),
    setBadge: vi.fn(),
    setStatus: vi.fn(),
    setMenuItems: vi.fn(
      (
        items:
          | import('../src/types').FileHandlerHeaderMenuItem[]
          | (() => import('../src/types').FileHandlerHeaderMenuItem[])
      ) => {
        menuSource = items
      }
    ),
    getMenuItems: () => (typeof menuSource === 'function' ? menuSource() : menuSource)
  }

  const ctx: FileHandlerContext = {
    kind: 'fileHandler',
    extensionId: 'piframe-svg',
    projectPath: '/project',
    filePath,
    externalChangeVersion: 0,
    theme: DEFAULT_THEME,
    textScale: 1,
    files: {
      stat,
      readText,
      writeText
    },
    header,
    chat: {
      askAbout
    },
    onExternalChange: (handler) => {
      externalListeners.add(handler)
      return () => externalListeners.delete(handler)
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
    onRevealInFinder,
    onOpenSettings
  }

  return {
    ctx,
    header,
    stat,
    readText,
    writeText,
    askAbout,
    onUpdateTextScale,
    onRevealInFinder,
    setDiskContent: (next: string, nextHash: string) => {
      diskContent = next
      diskHash = nextHash
    },
    emitExternalChange: () => {
      for (const listener of externalListeners) listener()
    },
    emitThemeChange: (nextTheme: ThemeState) => {
      for (const listener of themeListeners) listener(nextTheme)
    }
  }
}

describe('piframe-svg viewer', () => {
  let container: HTMLDivElement
  let createdBlobUrls: string[]
  let revokedBlobUrls: string[]
  let originalCreateObjectURL: typeof URL.createObjectURL | undefined
  let originalRevokeObjectURL: typeof URL.revokeObjectURL | undefined

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    createdBlobUrls = []
    revokedBlobUrls = []

    originalCreateObjectURL = URL.createObjectURL
    originalRevokeObjectURL = URL.revokeObjectURL
    let counter = 0
    URL.createObjectURL = vi.fn(() => {
      const url = `blob:piframe-svg-test-${++counter}`
      createdBlobUrls.push(url)
      return url
    })
    URL.revokeObjectURL = vi.fn((url: string) => {
      revokedBlobUrls.push(url)
    })
  })

  afterEach(() => {
    container.remove()
    document.getElementById('piframe-svg-styles')?.remove()
    if (originalCreateObjectURL) {
      URL.createObjectURL = originalCreateObjectURL
    }
    if (originalRevokeObjectURL) {
      URL.revokeObjectURL = originalRevokeObjectURL
    }
    vi.useRealTimers()
  })

  it('opens in Rendered view by default and renders the SVG as an <img>', async () => {
    const mock = createMockContext()
    const cleanup = mount(container, mock.ctx)
    await flushMicrotasks()

    const root = container.querySelector('.piframe-svg-root') as HTMLElement
    expect(root).not.toBeNull()
    expect(root.dataset.viewMode).toBe('rendered')

    // Core owns FilePaneHeader — SVG extension mounts Rendered/Code switch into ctx.header.actionsEl
    expect(container.querySelector('.pf-pane-header')).toBeNull()
    expect(mock.header.setBadge).toHaveBeenCalledWith('SVG')
    expect(mock.header.getMenuItems().map((item) => item.label)).toEqual(['Word wrap'])

    const renderedTab = mock.header.actionsEl.querySelector(
      'button[data-mode="rendered"]'
    ) as HTMLButtonElement
    const codeTab = mock.header.actionsEl.querySelector(
      'button[data-mode="code"]'
    ) as HTMLButtonElement
    expect(renderedTab.getAttribute('role')).toBe('radio')
    expect(renderedTab.getAttribute('aria-checked')).toBe('true')
    expect(codeTab.getAttribute('aria-checked')).toBe('false')
    expect(mock.header.actionsEl.querySelector('.pf-segmented-thumb')).not.toBeNull()

    const renderedView = container.querySelector('.svg-rendered-view') as HTMLElement
    const codeView = container.querySelector('.svg-code-view') as HTMLElement
    expect(renderedView.style.display).toBe('flex')
    expect(codeView.style.display).toBe('none')

    // CodeMirror should not be mounted until the user opens Code view.
    expect(container.querySelector('.cm-editor')).toBeNull()

    const img = container.querySelector('.svg-preview-img') as HTMLImageElement
    expect(img).not.toBeNull()
    expect(img.src).toBe('blob:piframe-svg-test-1')
    expect(img.alt).toBe('diagram.svg')

    const dimensions = container.querySelector('.svg-dimensions') as HTMLElement
    expect(dimensions.textContent).toBe('200 × 100')

    cleanup()
    expect(revokedBlobUrls).toContain('blob:piframe-svg-test-1')
    expect(document.getElementById('piframe-svg-styles')).toBeNull()
  })

  it('switches between Rendered and Code views via header tabs and keyboard shortcut', async () => {
    const mock = createMockContext()
    const cleanup = mount(container, mock.ctx)
    await flushMicrotasks()

    const renderedTab = mock.header.actionsEl.querySelector(
      'button[data-mode="rendered"]'
    ) as HTMLButtonElement
    const codeTab = mock.header.actionsEl.querySelector(
      'button[data-mode="code"]'
    ) as HTMLButtonElement
    const renderedView = container.querySelector('.svg-rendered-view') as HTMLElement
    const codeView = container.querySelector('.svg-code-view') as HTMLElement

    // Switch to Code view via button
    codeTab.click()
    expect(codeTab.getAttribute('aria-checked')).toBe('true')
    expect(renderedTab.getAttribute('aria-checked')).toBe('false')
    expect(renderedView.style.display).toBe('none')
    expect(codeView.style.display).toBe('')

    const cmEditor = container.querySelector('.cm-editor')
    expect(cmEditor).not.toBeNull()
    const view = EditorView.findFromDOM(cmEditor as HTMLElement)
    expect(view?.state.doc.toString()).toBe(SAMPLE_SVG)

    // Switch back to Rendered view via Cmd+Shift+V
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'V', metaKey: true, shiftKey: true, cancelable: true })
    )
    expect(renderedTab.getAttribute('aria-checked')).toBe('true')
    expect(renderedView.style.display).toBe('flex')
    expect(codeView.style.display).toBe('none')

    // Toggle back to Code view via Cmd+Shift+V
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, shiftKey: true, cancelable: true })
    )
    expect(codeTab.getAttribute('aria-checked')).toBe('true')
    expect(codeView.style.display).toBe('')

    // Switch back to Rendered via ArrowLeft on radiogroup
    const modeSwitch = mock.header.actionsEl.querySelector('.svg-mode-switch') as HTMLElement
    modeSwitch.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', cancelable: true }))
    expect(renderedTab.getAttribute('aria-checked')).toBe('true')
    expect(renderedView.style.display).toBe('flex')

    cleanup()
    expect(mock.header.actionsEl.querySelector('.svg-mode-switch')).toBeNull()
  })

  it('reflects Code view edits immediately in Rendered view and autosaves', async () => {
    vi.useFakeTimers()
    const mock = createMockContext()
    const cleanup = mount(container, mock.ctx)
    await vi.runAllTimersAsync()

    const codeTab = mock.header.actionsEl.querySelector(
      'button[data-mode="code"]'
    ) as HTMLButtonElement
    const renderedTab = mock.header.actionsEl.querySelector(
      'button[data-mode="rendered"]'
    ) as HTMLButtonElement
    codeTab.click()

    const cmEditor = container.querySelector('.cm-editor') as HTMLElement
    const editorView = EditorView.findFromDOM(cmEditor)!
    editorView.dispatch({
      changes: { from: 0, to: editorView.state.doc.length, insert: UPDATED_SVG }
    })

    // Switch back to Rendered before autosave timer fires — preview should update immediately.
    renderedTab.click()

    const img = container.querySelector('.svg-preview-img') as HTMLImageElement
    expect(img.src).toBe('blob:piframe-svg-test-2')
    expect(revokedBlobUrls).toContain('blob:piframe-svg-test-1')
    expect(container.querySelector('.svg-dimensions')?.textContent).toBe('400 × 200')

    // Advance timers to trigger debounced autosave.
    await vi.advanceTimersByTimeAsync(600)
    expect(mock.writeText).toHaveBeenCalledTimes(1)
    expect(mock.writeText).toHaveBeenCalledWith('assets/diagram.svg', UPDATED_SVG, 'hash-v1')

    cleanup()
  })

  it('supports zoom controls, Fit, 100%, and canvas backdrop switching', async () => {
    const mock = createMockContext()
    const cleanup = mount(container, mock.ctx)
    await flushMicrotasks()

    const zoomValueBtn = container.querySelector('.svg-zoom-value') as HTMLButtonElement
    const zoomInBtn = container.querySelector('button[aria-label="Zoom in"]') as HTMLButtonElement
    const zoomOutBtn = container.querySelector('button[aria-label="Zoom out"]') as HTMLButtonElement
    const fitBtn = container.querySelector('button[aria-label="Fit to viewport"]') as HTMLButtonElement
    const actualBtn = container.querySelector('button[aria-label="Actual size"]') as HTMLButtonElement
    const img = container.querySelector('.svg-preview-img') as HTMLImageElement

    // Click 100% actual size
    actualBtn.click()
    expect(zoomValueBtn.textContent).toBe('100%')
    expect(actualBtn.classList.contains('is-active')).toBe(true)
    expect(fitBtn.classList.contains('is-active')).toBe(false)
    expect(img.style.width).toBe('200px')
    expect(img.style.height).toBe('100px')

    // Zoom in -> 125%
    zoomInBtn.click()
    expect(zoomValueBtn.textContent).toBe('125%')
    expect(img.style.width).toBe('250px')
    expect(img.style.height).toBe('125px')

    // Zoom out -> 100%
    zoomOutBtn.click()
    expect(zoomValueBtn.textContent).toBe('100%')

    // Edit zoom percentage manually -> 200%
    zoomValueBtn.click()
    const zoomInput = container.querySelector('.svg-zoom-input') as HTMLInputElement
    expect(zoomInput.style.display).toBe('')
    zoomInput.value = '200'
    zoomInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))
    expect(zoomValueBtn.textContent).toBe('200%')
    expect(img.style.width).toBe('400px')
    expect(img.style.height).toBe('200px')

    // Switch backdrops
    const frame = container.querySelector('.svg-canvas-frame') as HTMLElement
    expect(frame.dataset.backdrop).toBe('checkerboard')

    const lightBtn = container.querySelector('button[data-backdrop="light"]') as HTMLButtonElement
    const darkBtn = container.querySelector('button[data-backdrop="dark"]') as HTMLButtonElement
    lightBtn.click()
    expect(frame.dataset.backdrop).toBe('light')
    expect(lightBtn.getAttribute('aria-pressed')).toBe('true')

    darkBtn.click()
    expect(frame.dataset.backdrop).toBe('dark')
    expect(darkBtn.getAttribute('aria-pressed')).toBe('true')

    cleanup()
  })

  it('reloads clean documents on external changes and shows conflict banner when dirty', async () => {
    const mock = createMockContext()
    const cleanup = mount(container, mock.ctx)
    await flushMicrotasks()

    // Clean external change updates rendered preview automatically
    mock.setDiskContent(UPDATED_SVG, 'hash-v2')
    mock.emitExternalChange()
    await flushMicrotasks()

    expect(container.querySelector('.svg-dimensions')?.textContent).toBe('400 × 200')
    expect((container.querySelector('.svg-preview-img') as HTMLImageElement).src).toBe(
      'blob:piframe-svg-test-2'
    )

    // Make a dirty edit in Code view, then trigger an external change
    ;(mock.header.actionsEl.querySelector('button[data-mode="code"]') as HTMLButtonElement).click()
    const editorView = EditorView.findFromDOM(container.querySelector('.cm-editor') as HTMLElement)!
    editorView.dispatch({
      changes: { from: 0, to: editorView.state.doc.length, insert: SAMPLE_SVG }
    })

    mock.setDiskContent('<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"></svg>', 'hash-v3')
    mock.emitExternalChange()
    await flushMicrotasks()

    const conflictBanner = container.querySelector('.svg-conflict-banner') as HTMLElement
    expect(conflictBanner.style.display).not.toBe('none')

    // Reload from disk resolves conflict and updates doc
    const reloadBtn = Array.from(conflictBanner.querySelectorAll('button')).find(
      (b) => b.textContent === 'Reload from disk'
    ) as HTMLButtonElement
    reloadBtn.click()
    expect(conflictBanner.style.display).toBe('none')
    expect(editorView.state.doc.toString()).toContain('width="50"')

    cleanup()
  })

  it('shows friendly error card for invalid SVG markup with one-click Switch to Code', async () => {
    const mock = createMockContext({
      content: '<svg><unclosed></svg>'
    })
    const cleanup = mount(container, mock.ctx)
    await flushMicrotasks()

    const stateCard = container.querySelector('.pf-state-card') as HTMLElement
    expect(stateCard).not.toBeNull()
    expect(stateCard.textContent).toContain('Invalid SVG markup')

    const switchBtn = stateCard.querySelector('button') as HTMLButtonElement
    expect(switchBtn.textContent).toBe('Switch to Code')
    switchBtn.click()

    const root = container.querySelector('.piframe-svg-root') as HTMLElement
    expect(root.dataset.viewMode).toBe('code')
    expect(container.querySelector('.cm-editor')).not.toBeNull()

    cleanup()
  })

  it('shows empty state card for empty SVG files', async () => {
    const mock = createMockContext({ content: '   ' })
    const cleanup = mount(container, mock.ctx)
    await flushMicrotasks()

    const stateCard = container.querySelector('.pf-state-card') as HTMLElement
    expect(stateCard).not.toBeNull()
    expect(stateCard.textContent).toContain('empty')

    cleanup()
  })

  it('warns before opening very large SVG files', async () => {
    const mock = createMockContext({ size: 6 * 1024 * 1024 })
    const cleanup = mount(container, mock.ctx)
    await flushMicrotasks()

    expect(mock.readText).not.toHaveBeenCalled()
    const openBtn = container.querySelector('.pf-state-card button') as HTMLButtonElement
    expect(openBtn.textContent).toBe('Open anyway')

    openBtn.click()
    await flushMicrotasks()

    expect(mock.readText).toHaveBeenCalledTimes(1)
    expect((container.querySelector('.svg-preview-img') as HTMLImageElement).src).toBe(
      'blob:piframe-svg-test-1'
    )

    cleanup()
  })

  it('syncs theme changes and registers standard Pi /svg command', async () => {
    const mock = createMockContext()
    const cleanup = mount(container, mock.ctx)
    await flushMicrotasks()

    const root = container.querySelector('.piframe-svg-root') as HTMLElement
    expect(root.dataset.appearance).toBe('dark')

    mock.emitThemeChange({
      theme: 'panda',
      effectiveAppearance: 'light',
      reducedTransparency: false
    })
    expect(root.dataset.theme).toBe('panda')
    expect(root.dataset.appearance).toBe('light')

    cleanup()

    const commands: Array<{ name: string; handler: (args: string, ctx: { ui?: { notify?: (m: string, t?: 'info' | 'warning' | 'error') => void } }) => void }> = []
    piframeSvgExtension({
      registerCommand: (name, opts) => {
        commands.push({ name, handler: opts.handler })
      }
    })
    expect(commands).toHaveLength(1)
    expect(commands[0]!.name).toBe('svg')
    const notify = vi.fn()
    commands[0]!.handler('', { ui: { notify } })
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('piframe-svg'), 'info')
  })

  it('shows app-styled hover tooltips on toolbar buttons and removes them on leave and unmount', async () => {
    vi.useFakeTimers()
    const mock = createMockContext()
    const cleanup = mount(container, mock.ctx)
    await vi.runAllTimersAsync()

    const checkerBtn = container.querySelector('button[data-backdrop="checkerboard"]') as HTMLButtonElement
    const lightBtn = container.querySelector('button[data-backdrop="light"]') as HTMLButtonElement
    const darkBtn = container.querySelector('button[data-backdrop="dark"]') as HTMLButtonElement
    const copyBtn = container.querySelector('button[aria-label="Copy SVG code"]') as HTMLButtonElement

    // Hover checkerboard button
    checkerBtn.dispatchEvent(new Event('pointerenter'))
    await vi.advanceTimersByTimeAsync(160)
    const checkerBubble = document.body.querySelector('.pf-tooltip') as HTMLElement
    expect(checkerBubble).not.toBeNull()
    expect(checkerBubble.textContent).toBe('Checkerboard background (shows transparent areas)')

    // Hover light & dark & copy buttons
    lightBtn.dispatchEvent(new Event('pointerenter'))
    await vi.advanceTimersByTimeAsync(160)
    expect(document.body.querySelector('.pf-tooltip')?.textContent).toBe(
      'Light background (white canvas)'
    )

    darkBtn.dispatchEvent(new Event('pointerenter'))
    await vi.advanceTimersByTimeAsync(160)
    expect(document.body.querySelector('.pf-tooltip')?.textContent).toBe(
      'Dark background (dark canvas)'
    )

    copyBtn.dispatchEvent(new Event('pointerenter'))
    await vi.advanceTimersByTimeAsync(160)
    expect(document.body.querySelector('.pf-tooltip')?.textContent).toBe('Copy SVG source code')

    // Pointer leave hides tooltip
    copyBtn.dispatchEvent(new Event('pointerleave'))
    expect(document.body.querySelector('.pf-tooltip')).toBeNull()

    // Cleanup removes tooltip element from document.body
    cleanup()
    expect(document.body.querySelector('.pf-tooltip')).toBeNull()
  })
})
