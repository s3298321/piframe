// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { getIndentUnit, indentUnit } from '@codemirror/language'
import { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import piframeTextEditorExtension from '../index'
import { mount } from '../src/editor'
import { detectIndentUnit } from '../src/indent'
import { detectLanguage, formatLanguageLabel, getFileExtension } from '../src/languages'
import type { FileHandlerContext, FileWriteResult, ThemeState } from '../src/types'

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
  autoFocus?: boolean
  writeResult?: FileWriteResult | ((content: string, expectedHash?: string | null) => FileWriteResult)
}) {
  const filePath = options.filePath ?? 'src/example.ts'
  let diskContent = options.content ?? 'const answer = 42\n'
  let diskHash = options.hash ?? 'hash-v1'
  const size = options.size ?? diskContent.length

  const externalListeners = new Set<() => void>()
  const themeListeners = new Set<(theme: ThemeState) => void>()
  const scaleListeners = new Set<(scale: number) => void>()

  const stat = vi.fn(async () => ({
    path: filePath,
    name: filePath.split('/').pop() ?? filePath,
    extension: getFileExtension(filePath),
    size,
    mtimeMs: 1000,
    hash: diskHash
  }))

  const readText = vi.fn(async () => ({
    path: filePath,
    name: filePath.split('/').pop() ?? filePath,
    extension: getFileExtension(filePath),
    size: diskContent.length,
    mtimeMs: 1000,
    hash: diskHash,
    content: diskContent
  }))

  const readBytes = vi.fn(async () => ({
    path: filePath,
    name: filePath.split('/').pop() ?? filePath,
    extension: getFileExtension(filePath),
    size: diskContent.length,
    mtimeMs: 1000,
    hash: diskHash,
    bytes: new TextEncoder().encode(diskContent)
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

  const ctx: FileHandlerContext = {
    kind: 'fileHandler',
    extensionId: 'piframe-text-editor',
    vaultPath: '/vault',
    filePath,
    ...(options.autoFocus !== undefined ? { autoFocus: options.autoFocus } : {}),
    externalChangeVersion: 0,
    theme: DEFAULT_THEME,
    textScale: 1,
    files: { stat, readText, readBytes, writeText },
    chat: { askAbout },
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
    spies: { stat, readText, writeText, askAbout, onUpdateTextScale, onRevealInFinder },
    setDisk: (nextContent: string, nextHash: string) => {
      diskContent = nextContent
      diskHash = nextHash
    },
    triggerExternalChange: () => {
      for (const listener of externalListeners) listener()
    },
    triggerThemeChange: (theme: ThemeState) => {
      for (const listener of themeListeners) listener(theme)
    },
    triggerScaleChange: (scale: number) => {
      for (const listener of scaleListeners) listener(scale)
    }
  }
}

describe('piframe-text-editor helpers and Pi extension entry', () => {
  it('detects tabs and space indentation units', () => {
    expect(detectIndentUnit('fn main() {\n\treturn 1\n}\n')).toBe('\t')
    expect(detectIndentUnit('function a() {\n  return 1\n}\n')).toBe('  ')
    expect(detectIndentUnit('def foo():\n    return 1\n')).toBe('    ')
    expect(detectIndentUnit('plain line\nanother line\n')).toBeNull()
  })

  it('detects languages for extensions and exact filenames', () => {
    expect(detectLanguage('src/app.tsx')).toBe('tsx')
    expect(detectLanguage('scripts/build.py')).toBe('python')
    expect(detectLanguage('Dockerfile')).toBe('dockerfile')
    expect(detectLanguage('Makefile')).toBe('makefile')
    expect(detectLanguage('.gitignore')).toBe('plaintext')
    expect(detectLanguage('notes/scratch')).toBe('plaintext')
    expect(formatLanguageLabel('typescript')).toBe('TypeScript')
    expect(formatLanguageLabel('plaintext')).toBe('Plain Text')
  })

  it('registers a vanilla-Pi-compatible /text-editor command', () => {
    const commands = new Map<string, { description?: string; handler: (args: string, ctx: { ui?: { notify?: (m: string, t?: string) => void } }) => void }>()
    piframeTextEditorExtension({
      registerCommand: (name, opts) => {
        commands.set(name, opts)
      }
    })

    expect(commands.has('text-editor')).toBe(true)
    const notify = vi.fn()
    commands.get('text-editor')!.handler('', { ui: { notify } })
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('piframe-text-editor'), 'info')
  })
})

describe('piframe-text-editor mount lifecycle', () => {
  let container: HTMLDivElement

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    vi.useRealTimers()
    container.remove()
  })

  it('loads a text file into CodeMirror 6 and displays title, language chip, and Saved status', async () => {
    const { ctx, spies } = createMockContext({
      filePath: 'src/hello.py',
      content: 'def greet():\n    return "hi"\n'
    })

    const cleanup = mount(container, ctx)
    await flushMicrotasks()

    expect(spies.stat).toHaveBeenCalledWith('src/hello.py')
    expect(spies.readText).toHaveBeenCalledWith('src/hello.py')
    expect(container.querySelector('.pf-pane-title')?.textContent).toBe('hello.py')
    expect(container.querySelector('.pte-lang-chip')?.textContent).toBe('Python')
    expect(container.querySelector('.pf-pane-status')?.textContent).toBe('Saved')
    expect(container.querySelector('.cm-editor')).not.toBeNull()
    expect(container.querySelector('.cm-content')?.textContent).toContain('def greet():')

    cleanup()
    expect(container.querySelector('.pte-page')).toBeNull()
  })

  it('supports options menu actions (word wrap, reveal in finder) and text scale pill', async () => {
    const { ctx, spies } = createMockContext({
      filePath: 'notes.txt',
      content: 'hello world'
    })

    const cleanup = mount(container, ctx)
    await flushMicrotasks()

    // Open options menu and toggle word wrap (menu stays open and updates in-place)
    const menuTrigger = container.querySelector<HTMLButtonElement>('.workspace-menu-trigger')!
    menuTrigger.click()
    const firstMenuItems = Array.from(document.querySelectorAll<HTMLButtonElement>('.pf-menu-item'))
    const wrapBtn = firstMenuItems.find((b) => b.textContent?.includes('Word wrap'))!
    expect(wrapBtn.getAttribute('aria-checked')).toBe('false')
    expect(wrapBtn.classList.contains('pf-menu-item--no-check')).toBe(true)
    wrapBtn.click()

    // Menu remains open with updated checked state and On hint
    expect(document.querySelector('.pf-menu-panel')).not.toBeNull()
    expect(wrapBtn.getAttribute('aria-checked')).toBe('true')
    expect(wrapBtn.textContent).toContain('On')
    const revealBtn = firstMenuItems.find((b) => b.textContent?.includes('Reveal in Finder'))!
    revealBtn.click()
    expect(spies.onRevealInFinder).toHaveBeenCalledTimes(1)
    expect(container.querySelector('.reading-size-larger')).toBeNull()

    cleanup()
  })

  it('autosaves edits with expectedHash and resolves save conflicts via Keep my edits / Reload from disk', async () => {
    const { ctx, spies, setDisk, triggerExternalChange } = createMockContext({
      filePath: 'app.ts',
      content: 'const x = 1\n',
      hash: 'h1'
    })

    const cleanup = mount(container, ctx)
    await flushMicrotasks()

    const cmEl = container.querySelector<HTMLElement>('.cm-editor')!
    const view = EditorView.findFromDOM(cmEl)!
    expect(view).not.toBeNull()

    // 1. Clean external change -> silent reload
    setDisk('const x = 2\n', 'h2')
    triggerExternalChange()
    await flushMicrotasks()
    expect(view.state.doc.toString()).toBe('const x = 2\n')
    expect(container.querySelector<HTMLElement>('.pte-conflict-banner')?.hidden).toBe(true)

    // 2. Edit document and save immediately via Cmd+S (no redundant "Save now" menu item)
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'const x = 3\n' } })
    expect(container.querySelector('.pf-pane-status')?.textContent).toBe('Saving…')
    expect(
      Array.from(document.querySelectorAll<HTMLButtonElement>('.pf-menu-item')).some((b) =>
        b.textContent?.includes('Save now')
      )
    ).toBe(false)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true }))
    await flushMicrotasks()

    expect(spies.writeText).toHaveBeenCalledWith('app.ts', 'const x = 3\n', 'h2')
    expect(container.querySelector('.pf-pane-status')?.textContent).toBe('Saved')

    // 3. Make dirty edit while disk changes externally -> triggers conflict banner
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'const x = 4\n' } })
    setDisk('const x = 99\n', 'h-external')
    triggerExternalChange()
    await flushMicrotasks()

    expect(container.querySelector<HTMLElement>('.pte-conflict-banner')?.hidden).toBe(false)
    expect(view.state.doc.toString()).toBe('const x = 4\n')

    // 4. Reload from disk replaces local edits and clears conflict
    const reloadBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('Reload from disk')
    )!
    reloadBtn.click()
    await flushMicrotasks()

    expect(view.state.doc.toString()).toBe('const x = 99\n')
    expect(container.querySelector<HTMLElement>('.pte-conflict-banner')?.hidden).toBe(true)
    expect(container.querySelector('.pf-pane-status')?.textContent).toBe('Saved')

    // 5. Conflict during write -> Keep my edits forces overwrite with expectedHash = null
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'const x = 100\n' } })
    setDisk('const x = 200\n', 'h-disk-2')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true }))
    await flushMicrotasks()

    expect(container.querySelector<HTMLElement>('.pte-conflict-banner')?.hidden).toBe(false)
    const keepBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('Keep my edits')
    )!
    keepBtn.click()
    await flushMicrotasks()

    expect(spies.writeText).toHaveBeenLastCalledWith('app.ts', 'const x = 100\n', null)
    expect(container.querySelector<HTMLElement>('.pte-conflict-banner')?.hidden).toBe(true)
    expect(container.querySelector('.pf-pane-status')?.textContent).toBe('Saved')

    // 6. Unmount flushes pending dirty non-conflicted draft
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'const x = 101\n' } })
    cleanup()
    expect(spies.writeText).toHaveBeenLastCalledWith('app.ts', 'const x = 101\n', expect.any(String))
  })

  it('shows binary warning card for files containing NUL bytes and lets user force open as UTF-8', async () => {
    const { ctx } = createMockContext({
      filePath: 'weird.txt',
      content: 'abc\u0000def'
    })

    const cleanup = mount(container, ctx)
    await flushMicrotasks()

    expect(container.textContent).toContain('looks like a binary file')
    expect(container.querySelector<HTMLElement>('.writing-file-editor')?.style.display).toBe('none')

    const forceBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Open anyway as UTF-8')
    )!
    forceBtn.click()
    await flushMicrotasks()

    expect(container.querySelector<HTMLElement>('.writing-file-editor')?.style.display).toBe('')
    expect(container.querySelector('.cm-editor')).not.toBeNull()

    cleanup()
  })

  it('shows large-file warning card for files exceeding 5 MB before calling readText', async () => {
    const { ctx, spies } = createMockContext({
      filePath: 'huge.log',
      content: 'log line\n',
      size: 6 * 1024 * 1024
    })

    const cleanup = mount(container, ctx)
    await flushMicrotasks()

    expect(spies.readText).not.toHaveBeenCalled()
    expect(container.textContent).toContain('huge.log is large')

    const forceBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Open anyway as UTF-8')
    )!
    forceBtn.click()
    await flushMicrotasks()

    expect(spies.readText).toHaveBeenCalledTimes(1)
    expect(container.querySelector('.cm-content')?.textContent).toContain('log line')

    cleanup()
  })

  it('opens an extensionless file in Plain Text mode and defaults indentation to 4 spaces', async () => {
    const { ctx } = createMockContext({
      filePath: 'notes/scratch',
      content: 'quick note\n'
    })

    const cleanup = mount(container, ctx)
    await flushMicrotasks()

    expect(container.querySelector('.pf-pane-title')?.textContent).toBe('scratch')
    expect(container.querySelector('.pte-lang-chip')?.textContent).toBe('Plain Text')
    expect(container.querySelector('.cm-content')?.textContent).toContain('quick note')

    const cmEl = container.querySelector<HTMLElement>('.cm-editor')!
    const view = EditorView.findFromDOM(cmEl)!
    expect(getIndentUnit(view.state)).toBe(4)
    expect(view.state.facet(indentUnit)).toBe('    ')

    cleanup()
  })

  it('inserts indentation at the cursor when pressing Tab at the end or middle of a line', async () => {
    const { ctx } = createMockContext({
      filePath: 'notes/scratch.txt',
      content: 'hello world'
    })

    const cleanup = mount(container, ctx)
    await flushMicrotasks()

    const cmEl = container.querySelector<HTMLElement>('.cm-editor')!
    const view = EditorView.findFromDOM(cmEl)!

    // Cursor at end of line -> inserts 4 spaces at end, not beginning
    view.dispatch({ selection: { anchor: view.state.doc.length } })
    view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    )
    expect(view.state.doc.toString()).toBe('hello world    ')
    expect(view.state.selection.main.head).toBe('hello world    '.length)

    // Cursor in middle of line -> inserts 4 spaces at cursor
    view.dispatch({ selection: { anchor: 5 } })
    view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    )
    expect(view.state.doc.toString()).toBe('hello     world    ')
    expect(view.state.selection.main.head).toBe(9)

    cleanup()
  })

  it('inserts the detected indent unit at the cursor for tab-indented files and still indents multi-line selections', async () => {
    const { ctx } = createMockContext({
      filePath: 'src/main.go',
      content: 'func main() {\n\treturn\n}\n'
    })

    const cleanup = mount(container, ctx)
    await flushMicrotasks()

    const cmEl = container.querySelector<HTMLElement>('.cm-editor')!
    const view = EditorView.findFromDOM(cmEl)!

    // Cursor at end of line 1 ("func main() {") -> inserts a tab at cursor
    const line1End = view.state.doc.line(1).to
    view.dispatch({ selection: { anchor: line1End } })
    view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    )
    expect(view.state.doc.line(1).text).toBe('func main() {\t')

    // Multi-line selection -> Tab indents all selected lines, Shift-Tab outdents them
    const line1From = view.state.doc.line(1).from
    const line2To = view.state.doc.line(2).to
    view.dispatch({ selection: { anchor: line1From, head: line2To } })
    view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    )
    expect(view.state.doc.line(1).text).toBe('\tfunc main() {\t')
    expect(view.state.doc.line(2).text).toBe('\t\treturn')

    view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    )
    expect(view.state.doc.line(1).text).toBe('func main() {\t')
    expect(view.state.doc.line(2).text).toBe('\treturn')

    cleanup()
  })

  it('locks cursor: text on the editor surface and cursor: default on gutters to prevent macOS cursor flicker', async () => {
    const styleCss = readFileSync(resolve(import.meta.dirname, '../src/styles.css'), 'utf8')
    expect(styleCss).toMatch(/\.pte-page \.writing-file-editor \.cm-scroller\s*\{[^}]*cursor:\s*text;/)
    expect(styleCss).toMatch(/\.pte-page \.writing-file-editor \.cm-content\s*\{[^}]*cursor:\s*text;/)
    expect(styleCss).toMatch(/\.pte-page \.writing-file-editor \.cm-gutters\s*\{[^}]*cursor:\s*default;/)

    const { ctx } = createMockContext({
      filePath: 'notes.txt',
      content: 'hello world\n'
    })
    const cleanup = mount(container, ctx)
    await flushMicrotasks()

    const cmEl = container.querySelector<HTMLElement>('.cm-editor')!
    const scroller = cmEl.querySelector<HTMLElement>('.cm-scroller')!
    const content = cmEl.querySelector<HTMLElement>('.cm-content')!
    const gutters = cmEl.querySelector<HTMLElement>('.cm-gutters')!
    expect(getComputedStyle(scroller).cursor).toBe('text')
    expect(getComputedStyle(content).cursor).toBe('text')
    expect(getComputedStyle(gutters).cursor).toBe('default')

    cleanup()
  })

  it('focuses at the start of the file when ctx.autoFocus is true and does not steal focus otherwise', async () => {
    // 1. autoFocus: true on a newly created empty file focuses CodeMirror at position 0.
    const fresh = createMockContext({
      filePath: 'notes.txt',
      content: '',
      autoFocus: true
    })
    const cleanupFresh = mount(container, fresh.ctx)
    await flushMicrotasks()

    const freshView = EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!
    expect(document.activeElement).toBe(freshView.contentDOM)
    expect(freshView.state.selection.main.anchor).toBe(0)
    expect(freshView.state.selection.main.head).toBe(0)
    cleanupFresh()

    // 2. autoFocus omitted/false does not focus the editor.
    const existing = createMockContext({
      filePath: 'existing.txt',
      content: 'hello\n',
      autoFocus: false
    })
    const cleanupExisting = mount(container, existing.ctx)
    await flushMicrotasks()

    const existingView = EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!
    expect(document.activeElement).not.toBe(existingView.contentDOM)
    cleanupExisting()

    // 3. autoFocus: true does not steal focus if the user already focused another input.
    const externalInput = document.createElement('input')
    document.body.appendChild(externalInput)
    externalInput.focus()
    expect(document.activeElement).toBe(externalInput)

    const guarded = createMockContext({
      filePath: 'guarded.txt',
      content: '',
      autoFocus: true
    })
    const cleanupGuarded = mount(container, guarded.ctx)
    await flushMicrotasks()

    expect(document.activeElement).toBe(externalInput)
    cleanupGuarded()
    externalInput.remove()

    // 4. autoFocus: true does not focus when mounted inside an inert container.
    container.setAttribute('inert', '')
    const parked = createMockContext({
      filePath: 'parked.txt',
      content: '',
      autoFocus: true
    })
    const cleanupParked = mount(container, parked.ctx)
    await flushMicrotasks()

    const parkedView = EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!
    expect(document.activeElement).not.toBe(parkedView.contentDOM)
    cleanupParked()
    container.removeAttribute('inert')
  })
})
