// @vitest-environment jsdom
import { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '../src/html-viewer'
import type {
  FileHandlerContext,
  FileHandlerHeaderMenuItem,
  FileStatResult,
  FileTextResult,
  FileWriteResult,
  ThemeState,
  ProjectWatchEvent
} from '../src/types'

const SAMPLE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Demo</title>
    <link rel="stylesheet" href="./styles.css" />
  </head>
  <body>
    <h1>Hello Project</h1>
    <p>Project-isolated HTML preview.</p>
  </body>
</html>
`

const UPDATED_HTML = `<!doctype html>
<html lang="en">
  <body>
    <h1>Updated Title</h1>
  </body>
</html>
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

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const headerCleanups: HTMLElement[] = []

function createMockContext(
  options: {
    filePath?: string
    content?: string
    hash?: string
    size?: number
    autoFocus?: boolean
    assetUrl?: string
    statImpl?: (relPath: string) => Promise<FileStatResult>
    readTextImpl?: (relPath: string) => Promise<FileTextResult>
    getAssetUrlImpl?: (relPath: string) => Promise<string>
    writeTextImpl?: (
      relPath: string,
      content: string,
      expectedHash?: string | null
    ) => Promise<FileWriteResult>
  } = {}
) {
  const filePath = options.filePath ?? 'site/index.html'
  let diskContent = options.content ?? SAMPLE_HTML
  let diskHash = options.hash ?? 'hash-v1'
  const size = options.size ?? diskContent.length
  const baseAssetUrl = options.assetUrl ?? `piframe-asset://project/${filePath}`

  const externalListeners = new Set<() => void>()
  const projectListeners = new Set<(event: ProjectWatchEvent) => void>()
  const themeListeners = new Set<(theme: ThemeState) => void>()
  const scaleListeners = new Set<(scale: number) => void>()

  const stat = vi.fn(
    options.statImpl ??
      (async (relPath: string) => ({
        path: relPath,
        name: relPath.split('/').pop() ?? relPath,
        extension: 'html',
        size,
        mtimeMs: 1000,
        hash: diskHash
      }))
  )

  const readText = vi.fn(
    options.readTextImpl ??
      (async (relPath: string) => ({
        path: relPath,
        name: relPath.split('/').pop() ?? relPath,
        extension: 'html',
        size: diskContent.length,
        mtimeMs: 1000,
        hash: diskHash,
        content: diskContent
      }))
  )

  const getAssetUrl = vi.fn(options.getAssetUrlImpl ?? (async () => baseAssetUrl))

  const writeText = vi.fn(
    options.writeTextImpl ??
      (async (_relPath: string, content: string, expectedHash?: string | null) => {
        if (expectedHash && expectedHash !== diskHash) {
          return {
            status: 'conflict' as const,
            diskContent,
            diskHash,
            diskMtimeMs: 2000
          }
        }
        diskContent = content
        diskHash = `hash-${content.length}-${diskHash.length}`
        return {
          status: 'ok' as const,
          mtimeMs: 2000,
          hash: diskHash
        }
      })
  )

  const askAbout = vi.fn()
  const onUpdateTextScale = vi.fn()
  const onRevealInFinder = vi.fn()
  const onOpenSettings = vi.fn()

  let menuSource: FileHandlerHeaderMenuItem[] | (() => FileHandlerHeaderMenuItem[]) = []
  const headerActionsEl = document.createElement('div')
  document.body.appendChild(headerActionsEl)
  headerCleanups.push(headerActionsEl)
  const header = {
    actionsEl: headerActionsEl,
    setBadge: vi.fn(),
    setStatus: vi.fn(),
    setMenuItems: vi.fn(
      (items: FileHandlerHeaderMenuItem[] | (() => FileHandlerHeaderMenuItem[])) => {
        menuSource = items
      }
    ),
    getMenuItems: () => (typeof menuSource === 'function' ? menuSource() : menuSource)
  }

  const ctx: FileHandlerContext = {
    kind: 'fileHandler',
    extensionId: 'piframe-html',
    projectPath: '/project',
    filePath,
    autoFocus: options.autoFocus,
    externalChangeVersion: 0,
    theme: DEFAULT_THEME,
    textScale: 1,
    files: {
      stat,
      readText,
      writeText,
      getAssetUrl
    },
    header,
    chat: {
      askAbout
    },
    onExternalChange: (handler) => {
      externalListeners.add(handler)
      return () => externalListeners.delete(handler)
    },
    onProjectChange: (handler) => {
      projectListeners.add(handler)
      return () => projectListeners.delete(handler)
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
    getAssetUrl,
    askAbout,
    setDiskContent: (next: string, nextHash: string) => {
      diskContent = next
      diskHash = nextHash
    },
    emitExternalChange: () => {
      for (const listener of externalListeners) listener()
    },
    emitProjectChange: (event: ProjectWatchEvent) => {
      for (const listener of projectListeners) listener(event)
    },
    emitThemeChange: (nextTheme: ThemeState) => {
      for (const listener of themeListeners) listener(nextTheme)
    }
  }
}

describe('piframe-html viewer', () => {
  let container: HTMLDivElement

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  const activeCleanups: Array<() => void> = []
  const mountTracked = (target: HTMLElement, ctx: FileHandlerContext): (() => void) => {
    const cleanup = mount(target, ctx)
    let called = false
    const wrapped = () => {
      if (called) return
      called = true
      cleanup()
    }
    activeCleanups.push(wrapped)
    return wrapped
  }

  afterEach(() => {
    for (const cleanup of activeCleanups.splice(0)) cleanup()
    container.remove()
    headerCleanups.forEach((el) => el.remove())
    headerCleanups.length = 0
    document.getElementById('piframe-html-styles')?.remove()
    document.body.querySelectorAll('.pf-tooltip').forEach((el) => el.remove())
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('1. opens in Rendered mode by default with strict sandbox attributes, badge, reload button, and mode control', async () => {
    vi.useFakeTimers()
    const mock = createMockContext()
    const cleanup = mountTracked(container, mock.ctx)
    await vi.runAllTimersAsync()

    const root = container.querySelector('.piframe-html-root') as HTMLElement
    expect(root).not.toBeNull()
    expect(root.dataset.viewMode).toBe('rendered')
    expect(mock.header.setBadge).toHaveBeenCalledWith('HTML')

    const iframe = container.querySelector('iframe.piframe-html-frame') as HTMLIFrameElement
    expect(iframe).not.toBeNull()
    expect(iframe.src).toBe('piframe-asset://project/site/index.html?v=1')
    expect(iframe.getAttribute('sandbox')).toBe(
      'allow-scripts allow-same-origin allow-forms allow-modals'
    )
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-popups')
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-top-navigation')
    expect(iframe.getAttribute('referrerpolicy')).toBe('same-origin')

    const reloadBtn = mock.header.actionsEl.querySelector(
      'button[aria-label="Reload page"]'
    ) as HTMLButtonElement
    expect(reloadBtn).not.toBeNull()
    expect(reloadBtn.style.display).not.toBe('none')

    reloadBtn.dispatchEvent(new Event('pointerenter'))
    await vi.advanceTimersByTimeAsync(160)
    const tooltip = document.body.querySelector('.pf-tooltip') as HTMLElement
    expect(tooltip).not.toBeNull()
    expect(tooltip.textContent).toBe('Reload page')
    expect(tooltip.textContent).not.toContain('⌘R')

    const renderedTab = mock.header.actionsEl.querySelector(
      'button[data-mode="rendered"]'
    ) as HTMLButtonElement
    const codeTab = mock.header.actionsEl.querySelector(
      'button[data-mode="code"]'
    ) as HTMLButtonElement
    expect(renderedTab.getAttribute('aria-checked')).toBe('true')
    expect(codeTab.getAttribute('aria-checked')).toBe('false')
    expect(mock.header.getMenuItems().map((item) => item.label)).toEqual([
      'Reload page',
      'Word wrap'
    ])

    cleanup()
    expect(document.getElementById('piframe-html-styles')).toBeNull()
    expect(document.body.querySelector('.pf-tooltip')).toBeNull()
    expect(mock.header.actionsEl.childElementCount).toBe(0)
  })

  it('2. increments iframe ?v= on Reload click and hides Reload button in Code view', async () => {
    const mock = createMockContext()
    const cleanup = mountTracked(container, mock.ctx)
    await flushMicrotasks()

    const iframe = container.querySelector('iframe.piframe-html-frame') as HTMLIFrameElement
    const reloadBtn = mock.header.actionsEl.querySelector(
      'button[aria-label="Reload page"]'
    ) as HTMLButtonElement
    const codeTab = mock.header.actionsEl.querySelector(
      'button[data-mode="code"]'
    ) as HTMLButtonElement
    const renderedTab = mock.header.actionsEl.querySelector(
      'button[data-mode="rendered"]'
    ) as HTMLButtonElement

    expect(iframe.src).toBe('piframe-asset://project/site/index.html?v=1')
    reloadBtn.click()
    expect(iframe.src).toBe('piframe-asset://project/site/index.html?v=2')

    codeTab.click()
    await flushMicrotasks()
    expect(reloadBtn.style.display).toBe('none')
    expect(mock.header.getMenuItems().map((item) => item.label)).toEqual(['Word wrap'])

    renderedTab.click()
    await flushMicrotasks()
    expect(reloadBtn.style.display).not.toBe('none')
    expect(mock.header.getMenuItems().map((item) => item.label)).toEqual([
      'Reload page',
      'Word wrap'
    ])

    cleanup()
  })

  it('3. starts in Code view with CodeMirror mounted when autoFocus is true', async () => {
    const mock = createMockContext({ autoFocus: true })
    const cleanup = mountTracked(container, mock.ctx)
    await flushMicrotasks()

    const root = container.querySelector('.piframe-html-root') as HTMLElement
    expect(root.dataset.viewMode).toBe('code')

    const cmEditor = container.querySelector('.cm-editor') as HTMLElement
    expect(cmEditor).not.toBeNull()
    expect(EditorView.findFromDOM(cmEditor)?.state.doc.toString()).toBe(SAMPLE_HTML)

    const reloadBtn = mock.header.actionsEl.querySelector(
      'button[aria-label="Reload page"]'
    ) as HTMLButtonElement
    expect(reloadBtn.style.display).toBe('none')

    cleanup()
  })

  it('4. renders empty HTML StateCard with Edit HTML button that switches to Code view', async () => {
    const mock = createMockContext({ content: '   \n', autoFocus: false })
    const cleanup = mountTracked(container, mock.ctx)
    await flushMicrotasks()

    const card = container.querySelector('.pf-state-card') as HTMLElement
    expect(card).not.toBeNull()
    expect(card.textContent).toContain('Empty HTML file')

    const editBtn = Array.from(card.querySelectorAll('button')).find(
      (btn) => btn.textContent === 'Edit HTML'
    ) as HTMLButtonElement
    expect(editBtn).not.toBeNull()

    editBtn.click()
    await flushMicrotasks()

    const root = container.querySelector('.piframe-html-root') as HTMLElement
    expect(root.dataset.viewMode).toBe('code')
    expect(container.querySelector('.cm-editor')).not.toBeNull()

    cleanup()
  })

  it('5. loads large (> 5 MiB) HTML in Rendered view immediately and warns before Code view', async () => {
    const mock = createMockContext({ size: 6 * 1024 * 1024 })
    const cleanup = mountTracked(container, mock.ctx)
    await flushMicrotasks()

    const iframe = container.querySelector('iframe.piframe-html-frame') as HTMLIFrameElement
    expect(iframe).not.toBeNull()
    expect(iframe.src).toBe('piframe-asset://project/site/index.html?v=1')
    expect(mock.readText).not.toHaveBeenCalled()

    const codeTab = mock.header.actionsEl.querySelector(
      'button[data-mode="code"]'
    ) as HTMLButtonElement
    codeTab.click()
    await flushMicrotasks()

    const card = container.querySelector('.pf-state-card') as HTMLElement
    expect(card).not.toBeNull()
    expect(card.textContent).toContain('6.0 MB')
    const openAnywayBtn = Array.from(card.querySelectorAll('button')).find(
      (btn) => btn.textContent === 'Open in Code anyway'
    ) as HTMLButtonElement
    const backBtn = Array.from(card.querySelectorAll('button')).find(
      (btn) => btn.textContent === 'Back to Rendered'
    ) as HTMLButtonElement
    expect(openAnywayBtn).not.toBeNull()
    expect(backBtn).not.toBeNull()
    expect(container.querySelector('.cm-editor')).toBeNull()

    backBtn.click()
    await flushMicrotasks()
    expect((container.querySelector('.piframe-html-root') as HTMLElement).dataset.viewMode).toBe(
      'rendered'
    )

    codeTab.click()
    await flushMicrotasks()
    ;(
      Array.from(container.querySelectorAll('.pf-state-card button')).find(
        (btn) => btn.textContent === 'Open in Code anyway'
      ) as HTMLButtonElement
    ).click()
    await flushMicrotasks()

    expect(mock.readText).toHaveBeenCalledTimes(1)
    expect(container.querySelector('.cm-editor')).not.toBeNull()

    cleanup()
  })

  it('6. flushes edits via writeText before reloading iframe.src on Code -> Rendered switch', async () => {
    const events: string[] = []
    const writeDeferred = createDeferred<FileWriteResult>()
    const mock = createMockContext({
      writeTextImpl: async (_relPath, content, expectedHash) => {
        events.push(`writeText:${expectedHash}:${content.length}`)
        return writeDeferred.promise
      }
    })
    const cleanup = mountTracked(container, mock.ctx)
    await flushMicrotasks()

    const iframe = container.querySelector('iframe.piframe-html-frame') as HTMLIFrameElement
    expect(iframe.src).toBe('piframe-asset://project/site/index.html?v=1')

    const codeTab = mock.header.actionsEl.querySelector(
      'button[data-mode="code"]'
    ) as HTMLButtonElement
    const renderedTab = mock.header.actionsEl.querySelector(
      'button[data-mode="rendered"]'
    ) as HTMLButtonElement

    codeTab.click()
    await flushMicrotasks()

    const editorView = EditorView.findFromDOM(container.querySelector('.cm-editor') as HTMLElement)!
    editorView.dispatch({
      changes: { from: 0, to: editorView.state.doc.length, insert: UPDATED_HTML }
    })

    renderedTab.click()
    await flushMicrotasks()

    expect(mock.writeText).toHaveBeenCalledTimes(1)
    expect(mock.writeText).toHaveBeenCalledWith('site/index.html', UPDATED_HTML, 'hash-v1')
    expect(events).toEqual([`writeText:hash-v1:${UPDATED_HTML.length}`])
    expect(iframe.src).toBe('piframe-asset://project/site/index.html?v=1')

    writeDeferred.resolve({ status: 'ok', mtimeMs: 2000, hash: 'hash-v2' })
    await flushMicrotasks()

    expect(iframe.src).toBe('piframe-asset://project/site/index.html?v=2')
    expect((container.querySelector('.piframe-html-root') as HTMLElement).dataset.viewMode).toBe(
      'rendered'
    )

    cleanup()
  })

  it('7. protects edits on conflict and save error during Code -> Rendered switch and resolves conflict buttons cleanly', async () => {
    const mode: { kind: 'conflict' | 'throw' | 'ok' } = { kind: 'conflict' }
    const mock = createMockContext({
      writeTextImpl: async (_relPath, content, expectedHash) => {
        if (mode.kind === 'conflict' && expectedHash !== null) {
          return {
            status: 'conflict',
            diskContent: UPDATED_HTML,
            diskHash: 'hash-disk',
            diskMtimeMs: 2500
          }
        }
        if (mode.kind === 'throw') {
          throw new Error('Disk full')
        }
        return {
          status: 'ok',
          mtimeMs: 3000,
          hash: `hash-ok-${content.length}`
        }
      }
    })
    const cleanup = mountTracked(container, mock.ctx)
    await flushMicrotasks()

    const iframe = container.querySelector('iframe.piframe-html-frame') as HTMLIFrameElement
    const codeTab = mock.header.actionsEl.querySelector(
      'button[data-mode="code"]'
    ) as HTMLButtonElement
    const renderedTab = mock.header.actionsEl.querySelector(
      'button[data-mode="rendered"]'
    ) as HTMLButtonElement
    const root = container.querySelector('.piframe-html-root') as HTMLElement

    codeTab.click()
    await flushMicrotasks()

    const editorView = EditorView.findFromDOM(container.querySelector('.cm-editor') as HTMLElement)!
    const localEdit = '<html><body><p>Local draft</p></body></html>\n'
    editorView.dispatch({
      changes: { from: 0, to: editorView.state.doc.length, insert: localEdit }
    })

    // Conflict during switch: banner shown, stays in Code view, iframe NOT reloaded, disk NOT overwritten
    renderedTab.click()
    await flushMicrotasks()

    expect(mock.writeText).toHaveBeenCalledTimes(1)
    expect(mock.writeText).toHaveBeenCalledWith('site/index.html', localEdit, 'hash-v1')
    expect(root.dataset.viewMode).toBe('code')
    expect(iframe.src).toBe('piframe-asset://project/site/index.html?v=1')
    expect(codeTab.getAttribute('aria-checked')).toBe('true')

    const conflictBanner = container.querySelector('.html-conflict-banner') as HTMLElement
    expect(conflictBanner.style.display).not.toBe('none')

    // Resolve with Reload from disk
    const reloadFromDiskBtn = Array.from(conflictBanner.querySelectorAll('button')).find(
      (b) => b.textContent === 'Reload from disk'
    ) as HTMLButtonElement
    reloadFromDiskBtn.click()
    expect(conflictBanner.style.display).toBe('none')
    expect(editorView.state.doc.toString()).toBe(UPDATED_HTML)

    // Edit again and trigger conflict -> resolve with Keep my edits (explicit overwrite)
    editorView.dispatch({
      changes: { from: 0, to: editorView.state.doc.length, insert: localEdit }
    })
    renderedTab.click()
    await flushMicrotasks()
    expect(conflictBanner.style.display).not.toBe('none')

    mode.kind = 'ok'
    const keepEditsBtn = Array.from(conflictBanner.querySelectorAll('button')).find(
      (b) => b.textContent === 'Keep my edits'
    ) as HTMLButtonElement
    keepEditsBtn.click()
    await flushMicrotasks()

    expect(conflictBanner.style.display).toBe('none')
    expect(mock.writeText).toHaveBeenLastCalledWith('site/index.html', localEdit, null)

    // Edit again and simulate thrown save error during Code -> Rendered switch
    mode.kind = 'throw'
    const secondEdit = '<html><body><p>Second draft</p></body></html>\n'
    editorView.dispatch({
      changes: { from: 0, to: editorView.state.doc.length, insert: secondEdit }
    })
    renderedTab.click()
    await flushMicrotasks()

    expect(root.dataset.viewMode).toBe('code')
    expect(iframe.src).toBe('piframe-asset://project/site/index.html?v=1')
    const errorBanner = container.querySelector('.html-error-banner') as HTMLElement
    expect(errorBanner.style.display).not.toBe('none')
    expect(errorBanner.textContent).toContain('Disk full')

    cleanup()
  })

  it('8. reloads iframe on clean external HTML change and shows conflict banner when dirty in Code view', async () => {
    const mock = createMockContext()
    const cleanup = mountTracked(container, mock.ctx)
    await flushMicrotasks()

    const iframe = container.querySelector('iframe.piframe-html-frame') as HTMLIFrameElement
    expect(iframe.src).toBe('piframe-asset://project/site/index.html?v=1')

    mock.setDiskContent(UPDATED_HTML, 'hash-v2')
    mock.emitExternalChange()
    await flushMicrotasks()

    expect(iframe.src).toBe('piframe-asset://project/site/index.html?v=2')

    const codeTab = mock.header.actionsEl.querySelector(
      'button[data-mode="code"]'
    ) as HTMLButtonElement
    codeTab.click()
    await flushMicrotasks()

    const editorView = EditorView.findFromDOM(container.querySelector('.cm-editor') as HTMLElement)!
    const localDraft = '<html><body>Unsaved</body></html>\n'
    editorView.dispatch({
      changes: { from: 0, to: editorView.state.doc.length, insert: localDraft }
    })

    mock.setDiskContent('<html><body>External</body></html>\n', 'hash-v3')
    mock.emitExternalChange()
    await flushMicrotasks()

    const conflictBanner = container.querySelector('.html-conflict-banner') as HTMLElement
    expect(conflictBanner.style.display).not.toBe('none')
    expect(editorView.state.doc.toString()).toBe(localDraft)

    cleanup()
  })

  it('9. debounces sibling asset live reloads (250ms) and ignores unrelated, self, .pi, and [inert] events', async () => {
    vi.useFakeTimers()
    const mock = createMockContext()
    const cleanup = mountTracked(container, mock.ctx)
    await vi.runAllTimersAsync()

    const iframe = container.querySelector('iframe.piframe-html-frame') as HTMLIFrameElement
    expect(iframe.src).toBe('piframe-asset://project/site/index.html?v=1')

    // Ignored paths
    mock.emitProjectChange({ type: 'file-changed', path: 'site/index.html' })
    mock.emitProjectChange({ type: 'file-changed', path: 'site-other/styles.css' })
    mock.emitProjectChange({ type: 'file-changed', path: '.pi/settings.json' })
    await vi.advanceTimersByTimeAsync(400)
    expect(iframe.src).toBe('piframe-asset://project/site/index.html?v=1')

    // Ignored when parked inside [inert]
    container.setAttribute('inert', '')
    mock.emitProjectChange({ type: 'file-changed', path: 'site/styles.css' })
    await vi.advanceTimersByTimeAsync(400)
    expect(iframe.src).toBe('piframe-asset://project/site/index.html?v=1')
    container.removeAttribute('inert')

    // Debounced reload for sibling CSS change
    mock.emitProjectChange({ type: 'file-changed', path: 'site/styles.css' })
    await vi.advanceTimersByTimeAsync(150)
    expect(iframe.src).toBe('piframe-asset://project/site/index.html?v=1')
    mock.emitProjectChange({ type: 'file-changed', path: 'site/app.js' })
    await vi.advanceTimersByTimeAsync(150)
    expect(iframe.src).toBe('piframe-asset://project/site/index.html?v=1')
    await vi.advanceTimersByTimeAsync(110)
    expect(iframe.src).toBe('piframe-asset://project/site/index.html?v=2')

    cleanup()
  })

  it('10. toggles Rendered <-> Code on Cmd/Ctrl+Shift+V when active, bails out under [inert], and ignores Cmd/Ctrl+R', async () => {
    const mock = createMockContext()
    const cleanup = mountTracked(container, mock.ctx)
    await flushMicrotasks()

    const root = container.querySelector('.piframe-html-root') as HTMLElement
    const iframe = container.querySelector('iframe.piframe-html-frame') as HTMLIFrameElement
    expect(root.dataset.viewMode).toBe('rendered')

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'V', metaKey: true, shiftKey: true, cancelable: true })
    )
    await flushMicrotasks()
    expect(root.dataset.viewMode).toBe('code')

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, shiftKey: true, cancelable: true })
    )
    await flushMicrotasks()
    expect(root.dataset.viewMode).toBe('rendered')

    // Bail out when parked inside [inert]
    container.setAttribute('inert', '')
    const inertEvent = new KeyboardEvent('keydown', {
      key: 'V',
      metaKey: true,
      shiftKey: true,
      cancelable: true
    })
    window.dispatchEvent(inertEvent)
    await flushMicrotasks()
    expect(inertEvent.defaultPrevented).toBe(false)
    expect(root.dataset.viewMode).toBe('rendered')
    container.removeAttribute('inert')

    // Cmd/Ctrl+R must NOT be intercepted or reload iframe
    const reloadEvent = new KeyboardEvent('keydown', {
      key: 'r',
      metaKey: true,
      cancelable: true
    })
    window.dispatchEvent(reloadEvent)
    await flushMicrotasks()
    expect(reloadEvent.defaultPrevented).toBe(false)
    expect(iframe.src).toBe('piframe-asset://project/site/index.html?v=1')

    cleanup()
  })

  it('11. surfaces floating Ask about this pill in Code view and passes quote.meta label & context', async () => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0)
      return 1
    })
    vi.spyOn(EditorView.prototype, 'coordsAtPos').mockImplementation(() => ({
      left: 120,
      right: 260,
      top: 180,
      bottom: 200
    }))
    const mock = createMockContext({ autoFocus: true })
    const cleanup = mountTracked(container, mock.ctx)
    await flushMicrotasks()

    const cmEditor = container.querySelector('.cm-editor') as HTMLElement
    const editorView = EditorView.findFromDOM(cmEditor)!
    editorView.dispatch({ selection: { anchor: 0, head: 15 } })
    cmEditor.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    await flushMicrotasks()

    const askPill = container.querySelector('.pf-ask-about') as HTMLButtonElement
    expect(askPill).not.toBeNull()
    expect(askPill.hidden).toBe(false)

    askPill.click()
    expect(mock.askAbout).toHaveBeenCalledTimes(1)
    const quote = mock.askAbout.mock.calls[0]![0]
    expect(quote.text).toBe('<!doctype html>')
    expect(quote.filePath).toBe('site/index.html')
    expect(quote.meta?.label).toBe('index.html:1')
    expect(typeof quote.meta?.context).toBe('string')
    expect(String(quote.meta?.context)).toContain('site/index.html')

    cleanup()
  })

  it('12. cleans up cleanly if unmounted while stat, readText, and getAssetUrl are pending', async () => {
    const statDeferred = createDeferred<FileStatResult>()
    const readDeferred = createDeferred<FileTextResult>()
    const assetDeferred = createDeferred<string>()

    const mock = createMockContext({
      statImpl: () => statDeferred.promise,
      readTextImpl: () => readDeferred.promise,
      getAssetUrlImpl: () => assetDeferred.promise
    })

    const cleanup = mountTracked(container, mock.ctx)
    expect(document.getElementById('piframe-html-styles')).not.toBeNull()

    cleanup()
    expect(document.getElementById('piframe-html-styles')).toBeNull()
    expect(container.childElementCount).toBe(0)

    statDeferred.resolve({
      path: 'site/index.html',
      name: 'index.html',
      extension: 'html',
      size: SAMPLE_HTML.length,
      mtimeMs: 1000,
      hash: 'hash-v1'
    })
    assetDeferred.resolve('piframe-asset://project/site/index.html')
    readDeferred.resolve({
      path: 'site/index.html',
      name: 'index.html',
      extension: 'html',
      size: SAMPLE_HTML.length,
      mtimeMs: 1000,
      hash: 'hash-v1',
      content: SAMPLE_HTML
    })

    await flushMicrotasks()

    expect(container.childElementCount).toBe(0)
    expect(document.getElementById('piframe-html-styles')).toBeNull()
    expect(mock.header.actionsEl.childElementCount).toBe(0)
    expect(mock.header.setStatus).not.toHaveBeenCalled()
  })

  it('13. cancels pending autosave and sets status to Not saved on dirty external conflict', async () => {
    vi.useFakeTimers()
    const mock = createMockContext({ autoFocus: true })
    const cleanup = mountTracked(container, mock.ctx)
    await vi.runAllTimersAsync()

    const editorView = EditorView.findFromDOM(container.querySelector('.cm-editor') as HTMLElement)!
    const localDraft = '<html><body>Local unsaved</body></html>\n'
    editorView.dispatch({
      changes: { from: 0, to: editorView.state.doc.length, insert: localDraft }
    })

    expect(mock.header.setStatus).toHaveBeenLastCalledWith('Saving…', 'dirty')

    mock.setDiskContent('<html><body>Disk external</body></html>\n', 'hash-disk-new')
    mock.emitExternalChange()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    const conflictBanner = container.querySelector('.html-conflict-banner') as HTMLElement
    expect(conflictBanner.style.display).not.toBe('none')
    expect(mock.header.setStatus).toHaveBeenLastCalledWith('Not saved', 'err')

    // Advancing past the 500ms autosave delay must NOT fire writeText or revert status
    await vi.advanceTimersByTimeAsync(1000)
    expect(mock.writeText).not.toHaveBeenCalled()
    expect(mock.header.setStatus).toHaveBeenLastCalledWith('Not saved', 'err')

    cleanup()
  })

  it('14. chains unmount save after an in-flight autosave using the updated hash so edits are not dropped', async () => {
    vi.useFakeTimers()
    const firstWriteDeferred = createDeferred<FileWriteResult>()
    const mock = createMockContext({
      autoFocus: true,
      writeTextImpl: async (_relPath, _content, expectedHash) => {
        if (expectedHash === 'hash-v1') {
          return firstWriteDeferred.promise
        }
        return {
          status: 'ok',
          mtimeMs: 3000,
          hash: 'hash-v3'
        }
      }
    })
    const cleanup = mountTracked(container, mock.ctx)
    await vi.runAllTimersAsync()

    const editorView = EditorView.findFromDOM(container.querySelector('.cm-editor') as HTMLElement)!
    const v1 = '<html><body>v1</body></html>\n'
    const v2 = '<html><body>v2</body></html>\n'

    editorView.dispatch({
      changes: { from: 0, to: editorView.state.doc.length, insert: v1 }
    })
    // Trigger autosave for v1 (remains pending)
    await vi.advanceTimersByTimeAsync(500)
    expect(mock.writeText).toHaveBeenCalledTimes(1)
    expect(mock.writeText).toHaveBeenCalledWith('site/index.html', v1, 'hash-v1')

    // Edit v2 while v1 write is still in flight, then unmount before v1 resolves
    editorView.dispatch({
      changes: { from: 0, to: editorView.state.doc.length, insert: v2 }
    })
    cleanup()

    // Still only 1 writeText in flight (no stale-hash concurrent write)
    expect(mock.writeText).toHaveBeenCalledTimes(1)

    // Once v1 resolves with hash-v2, chained final save fires with (path, v2, 'hash-v2')
    firstWriteDeferred.resolve({ status: 'ok', mtimeMs: 2000, hash: 'hash-v2' })
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    expect(mock.writeText).toHaveBeenCalledTimes(2)
    expect(mock.writeText).toHaveBeenNthCalledWith(2, 'site/index.html', v2, 'hash-v2')
  })
})
