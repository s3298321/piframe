// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount as mountEditor } from '../src/renderer/editor'
import { mount as mountSettings } from '../src/renderer/settings'
import type {
  ExtensionSettingsApi,
  FileHandlerContext,
  SettingsTabExtensionContext,
  ThemeState
} from '../src/shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
}

function createMockSettings(initial: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(initial))
  const listeners = new Set<() => void>()

  const api: ExtensionSettingsApi = {
    getAll: vi.fn(async () => Object.fromEntries(data.entries())),
    get: vi.fn(async (key: string) => data.get(key)) as ExtensionSettingsApi['get'],
    set: vi.fn(async (key: string, value: unknown) => {
      data.set(key, value)
      for (const l of listeners) l()
    }),
    delete: vi.fn(async (key: string) => {
      data.delete(key)
      for (const l of listeners) l()
    }),
    reset: vi.fn(async () => {
      data.clear()
      for (const l of listeners) l()
    }),
    onChange: (handler) => {
      const wrapped = () => handler({ extensionId: 'piframe-markdown', scope: 'user' })
      listeners.add(wrapped)
      return () => {
        listeners.delete(wrapped)
      }
    }
  }
  return { api, data }
}

function createMockFileContext(
  initialContent: string,
  initialSettings: Record<string, unknown> = {},
  options: { autoFocus?: boolean } = {}
) {
  const fileStore = new Map<string, string>([['notes/demo.md', initialContent]])
  let diskHash = 'hash-1'
  let version = 1
  const writtenBytes = new Map<string, Uint8Array>()
  const deletedFiles: string[] = []
  const externalListeners = new Set<() => void>()
  const themeListeners = new Set<(theme: ThemeState) => void>()
  const scaleListeners = new Set<(scale: number) => void>()
  const settings = createMockSettings(initialSettings)

  const onUpdateTextScale = vi.fn()
  const onRevealInFinder = vi.fn()
  const onOpenSettings = vi.fn()
  const askAbout = vi.fn()

  const writeText = vi.fn(async (relPath: string, content: string, expectedHash?: string | null) => {
    if (relPath === 'notes/demo.md' && expectedHash && expectedHash !== diskHash) {
      return {
        status: 'conflict' as const,
        diskContent: fileStore.get('notes/demo.md') ?? '',
        diskHash,
        diskMtimeMs: Date.now()
      }
    }
    fileStore.set(relPath, content)
    if (relPath === 'notes/demo.md') {
      version += 1
      diskHash = `hash-${version}`
    }
    return { status: 'ok' as const, mtimeMs: Date.now(), hash: relPath === 'notes/demo.md' ? diskHash : `asset-${content.length}` }
  })

  const writeBytes = vi.fn(async (relPath: string, bytes: Uint8Array) => {
    writtenBytes.set(relPath, bytes)
    return { status: 'ok' as const, mtimeMs: Date.now(), hash: `bytes-${bytes.byteLength}` }
  })

  const deleteFile = vi.fn(async (relPath: string) => {
    deletedFiles.push(relPath)
    fileStore.delete(relPath)
  })

  let latestMenuItems: import('../src/shared/types').FileHandlerHeaderMenuItem[] = []
  const header = {
    actionsEl: document.createElement('div'),
    setBadge: vi.fn(),
    setStatus: vi.fn(),
    setMenuItems: vi.fn(
      (
        items:
          | import('../src/shared/types').FileHandlerHeaderMenuItem[]
          | (() => import('../src/shared/types').FileHandlerHeaderMenuItem[])
      ) => {
        latestMenuItems = typeof items === 'function' ? items() : items
      }
    ),
    getMenuItems: () => latestMenuItems
  }

  const ctx: FileHandlerContext = {
    kind: 'fileHandler',
    extensionId: 'piframe-markdown',
    projectPath: '/tmp/test-project',
    filePath: 'notes/demo.md',
    ...(options.autoFocus !== undefined ? { autoFocus: options.autoFocus } : {}),
    externalChangeVersion: 0,
    theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
    textScale: 1,
    files: {
      stat: vi.fn(async (relPath: string) => {
        const content = fileStore.get(relPath) ?? ''
        return {
          path: relPath,
          name: relPath.split('/').pop() ?? relPath,
          extension: relPath.split('.').pop() ?? '',
          size: content.length,
          mtimeMs: Date.now(),
          hash: relPath === 'notes/demo.md' ? diskHash : `asset-${content.length}`
        }
      }),
      readText: vi.fn(async (relPath: string) => {
        const content = fileStore.get(relPath)
        if (content === undefined) throw new Error(`Missing file: ${relPath}`)
        return {
          path: relPath,
          name: relPath.split('/').pop() ?? relPath,
          extension: relPath.split('.').pop() ?? '',
          size: content.length,
          mtimeMs: Date.now(),
          hash: relPath === 'notes/demo.md' ? diskHash : `asset-${content.length}`,
          content
        }
      }),
      readBytes: vi.fn(async () => {
        throw new Error('Not implemented')
      }),
      writeText,
      writeBytes,
      getAssetUrl: vi.fn(async (relPath: string) => `piframe-asset://project/${relPath}`),
      delete: deleteFile
    },
    settings: settings.api,
    header,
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
    header,
    fileStore,
    settings,
    writeText,
    writeBytes,
    writtenBytes,
    deleteFile,
    deletedFiles,
    onUpdateTextScale,
    onRevealInFinder,
    onOpenSettings,
    askAbout,
    setDisk: (nextContent: string) => {
      fileStore.set('notes/demo.md', nextContent)
      version += 1
      diskHash = `hash-${version}`
    },
    emitExternalChange: () => {
      for (const listener of externalListeners) listener()
    },
    emitScale: (scale: number) => {
      for (const listener of scaleListeners) listener(scale)
    }
  }
}

describe('piframe-markdown extension mount & settings tab', () => {
  let container: HTMLDivElement

  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)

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

  afterEach(() => {
    container.remove()
    document.getElementById('piframe-markdown-styles')?.remove()
    document.getElementById('piframe-markdown-settings-styles')?.remove()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('renders live-preview headings, math, tables, task checkboxes, frontmatter, and cleans up styles', async () => {
    const sampleDoc = [
      '---',
      'title: Physics',
      'author: Ada',
      '---',
      '',
      '# Wave Equation',
      '',
      'Inline math $E = mc^2$ and **bold** text.',
      '',
      '- [ ] Pending task',
      '',
      '| A | B |',
      '| - | - |',
      '| 1 | 2 |',
      '',
      '![Diagram](../.assets/pic.png)',
      '',
      '$$' ,
      'a^2 + b^2 = c^2',
      '$$'
    ].join('\n')

    const mock = createMockFileContext(sampleDoc)
    let cleanup: (() => void) | undefined

    await act(async () => {
      cleanup = mountEditor(container, mock.ctx)
    })
    await flushUi()

    // Style injected and does NOT override host reading-size pill
    const styleEl = document.getElementById('piframe-markdown-styles')
    expect(styleEl).not.toBeNull()
    expect(styleEl!.textContent).not.toContain('.reading-size')

    // Outer page keeps wide layout so header stays corner-anchored; inner editor defaults to thin
    const page = container.querySelector('.pmd-page') as HTMLElement
    const editor = container.querySelector('.writing-editor') as HTMLElement
    expect(page.dataset.layout).toBe('wide')
    expect(editor.dataset.layout).toBe('thin')

    // Live-preview widgets rendered alongside YAML frontmatter
    expect(container.querySelector('.writing-heading.writing-h1')).not.toBeNull()
    expect(container.querySelector('.writing-bold')).not.toBeNull()
    expect(container.querySelector('.writing-math-inline math')).not.toBeNull()
    expect(container.querySelector('.writing-math-block math')).not.toBeNull()
    expect(container.querySelector('.writing-preview table')).not.toBeNull()
    expect(container.querySelector('.writing-image img')?.getAttribute('src')).toBe(
      'piframe-asset://project/.assets/pic.png'
    )

    // Task checkbox toggles [ ] -> [x] and renders uniform custom SVG box (not Unicode glyphs)
    const checkbox = container.querySelector('.writing-task-checkbox') as HTMLButtonElement | null
    expect(checkbox).not.toBeNull()
    expect(checkbox!.getAttribute('aria-pressed')).toBe('false')
    expect(checkbox!.textContent).toBe('')
    expect(checkbox!.querySelector('svg.writing-task-checkbox-mark')).toBeNull()
    await act(async () => {
      checkbox!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    const checkedBox = container.querySelector('.writing-task-checkbox') as HTMLButtonElement | null
    expect(checkedBox?.getAttribute('aria-pressed')).toBe('true')
    expect(checkedBox?.classList.contains('checked')).toBe(true)
    expect(checkedBox?.querySelector('svg.writing-task-checkbox-mark')).not.toBeNull()

    // Core owns FilePaneHeader — markdown extension must not render .pf-pane-header or Reveal in Finder
    expect(container.querySelector('.pf-pane-header')).toBeNull()
    const initialMenuItems = mock.header.getMenuItems()
    const initialMenuLabels = initialMenuItems.map((item) => item.label)
    expect(initialMenuLabels).toEqual(['Line numbers', 'Wide text', 'Insert sketch'])
    expect(initialMenuLabels.some((label) => label.includes('Reveal in Finder'))).toBe(false)

    const wideItem = initialMenuItems.find((item) => item.id === 'wide-text')!
    expect(wideItem.hideCheck).toBe(true)
    expect(wideItem.closeOnSelect).toBe(false)
    await act(async () => {
      wideItem.onSelect()
    })
    const lineNumItem = mock.header.getMenuItems().find((item) => item.id === 'line-numbers')!
    await act(async () => {
      lineNumItem.onSelect()
    })
    await flushUi()

    expect(editor.dataset.layout).toBe('wide')
    expect(page.dataset.layout).toBe('wide')
    expect(container.querySelector('.cm-lineNumbers')).not.toBeNull()
    expect(mock.settings.data.get('textLayout')).toBe('wide')
    expect(mock.settings.data.get('showLineNumbers')).toBe(true)
    expect(container.querySelector('.reading-size-larger')).toBeNull()

    // Cleanup removes style element
    await act(async () => {
      cleanup?.()
    })
    expect(document.getElementById('piframe-markdown-styles')).toBeNull()
  })

  it('reloads silently on external change when clean and prompts on conflict when dirty', async () => {
    const mock = createMockFileContext('# Initial\n\n- [ ] Task\n')
    let cleanup: (() => void) | undefined

    await act(async () => {
      cleanup = mountEditor(container, mock.ctx)
    })
    await flushUi()

    // External update while clean reloads editor silently
    mock.setDisk('# Updated externally\n\n- [ ] Task\n')
    await act(async () => {
      mock.emitExternalChange()
    })
    await flushUi()
    expect(container.querySelector('.cm-content')?.textContent).toContain('Updated externally')
    expect(container.querySelector('.writing-conflict-banner')).toBeNull()

    // Make a local edit via checkbox toggle, then simulate external disk edit
    const checkbox = container.querySelector('.writing-task-checkbox') as HTMLButtonElement
    await act(async () => {
      checkbox.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    mock.setDisk('# Conflicting disk version\n')
    await act(async () => {
      mock.emitExternalChange()
    })
    await flushUi()

    expect(container.querySelector('.writing-conflict-banner')).not.toBeNull()

    // Click Reload from disk
    const reloadBtn = Array.from(container.querySelectorAll('.writing-conflict-actions button')).find((b) =>
      b.textContent?.includes('Reload from disk')
    ) as HTMLButtonElement
    await act(async () => {
      reloadBtn.click()
    })
    await flushUi()

    expect(container.querySelector('.writing-conflict-banner')).toBeNull()
    expect(container.querySelector('.cm-content')?.textContent).toContain('Conflicting disk version')

    await act(async () => {
      cleanup?.()
    })
  })

  it('mounts the Markdown Settings tab and persists updated settings', async () => {
    const settings = createMockSettings()
    const ctx: SettingsTabExtensionContext = {
      kind: 'settingsTab',
      extensionId: 'piframe-markdown',
      tabId: 'markdown',
      tabKey: 'ext:piframe-markdown:markdown',
      projectPath: '/tmp/test-project',
      projectTrusted: true,
      theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
      settings: settings.api,
      onThemeChange: () => () => {},
      onOpenSettings: () => {},
      onClose: () => {}
    }

    let cleanup: (() => void) | undefined
    await act(async () => {
      cleanup = mountSettings(container, ctx)
    })
    await flushUi()

    const projectBtn = Array.from(container.querySelectorAll('.pf-settings-scope-switch button')).find((b) =>
      b.textContent?.includes('This Project')
    ) as HTMLButtonElement
    expect(projectBtn.getAttribute('aria-pressed')).toBe('true')

    const assetsInput = container.querySelector('input[aria-label="Assets folder path"]') as HTMLInputElement
    expect(assetsInput.value).toBe('.assets')

    const layoutSelect = container.querySelector('select[aria-label="Text layout"]') as HTMLSelectElement
    const lineNumSwitch = container.querySelector('button[aria-label="Show line numbers"]') as HTMLButtonElement
    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Save settings')
    ) as HTMLButtonElement

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(assetsInput, 'media')
      assetsInput.dispatchEvent(new Event('input', { bubbles: true }))
      layoutSelect.value = 'wide'
      layoutSelect.dispatchEvent(new Event('change', { bubbles: true }))
      lineNumSwitch.click()
    })
    await flushUi()

    await act(async () => {
      saveBtn.click()
    })
    await flushUi()

    expect(settings.data.get('assetsDir')).toBe('media')
    expect(settings.data.get('textLayout')).toBe('wide')
    expect(settings.data.get('showLineNumbers')).toBe(true)

    await act(async () => {
      cleanup?.()
    })
    expect(document.getElementById('piframe-markdown-settings-styles')).toBeNull()
  })

  it('deletes all previous sketch versions on unmount, leaving only the single active SVG', async () => {
    if (!Element.prototype.setPointerCapture) {
      Element.prototype.setPointerCapture = () => {}
    }
    if (!Element.prototype.hasPointerCapture) {
      Element.prototype.hasPointerCapture = () => false
    }

    const mock = createMockFileContext('# Sketch Note\n\n')
    let cleanup: (() => void) | undefined

    await act(async () => {
      cleanup = mountEditor(container, mock.ctx)
    })
    await flushUi()

    // Insert sketch via core header menu item
    const insertSketchBtn = mock.header.getMenuItems().find((item) => item.id === 'insert-sketch')!
    expect(insertSketchBtn).toBeDefined()
    await act(async () => {
      insertSketchBtn.onSelect()
    })
    await flushUi()

    // Trigger Cmd+S to persist v0
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true }))
    })
    await flushUi()

    const canvas = container.querySelector('.sketch-canvas') as HTMLElement
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 450,
      bottom: 300,
      width: 450,
      height: 300,
      toJSON: () => ({})
    } as DOMRect)
    const svg = canvas.querySelector('svg.sketch-drawing') as SVGSVGElement

    const dispatchPtr = (type: string, x: number, y: number): void => {
      const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent
      const event = new EventCtor(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })
      Object.defineProperty(event, 'pointerId', { value: 1 })
      svg.dispatchEvent(event)
    }

    // Draw two strokes, saving after each so 3 SVG versions exist on disk (v0, v1, v2)
    for (const y of [40, 100]) {
      await act(async () => {
        dispatchPtr('pointerdown', 20, y)
        dispatchPtr('pointermove', 120, y)
        dispatchPtr('pointerup', 200, y)
      })
      await flushUi()
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true }))
      })
      await flushUi()
    }

    const sketchFilesBeforeClose = [...mock.fileStore.keys()].filter((k) => k.endsWith('.sketch.svg'))
    expect(sketchFilesBeforeClose).toHaveLength(3)

    // Switch away from the markdown file (unmount)
    await act(async () => {
      cleanup?.()
    })
    await flushUi()

    // Only the single active sketch SVG should remain on disk, matching the saved markdown
    const sketchFilesAfterClose = [...mock.fileStore.keys()].filter((k) => k.endsWith('.sketch.svg'))
    expect(sketchFilesAfterClose).toHaveLength(1)
    expect(mock.fileStore.get('notes/demo.md')).toContain(sketchFilesAfterClose[0]!.split('/').pop()!)
  })

  it('keeps line numbers visible for rendered markdown blocks and sizes display math to its line span', async () => {
    const doc = [
      'Intro line',
      '',
      '$$',
      '\\int_{-\\infty}^{\\infty} e^{-x^2} dx = \\sqrt{\\pi}',
      '$$',
      '',
      '$$E = mc^2$$',
      '',
      '| A | B |',
      '| - | - |',
      '| 1 | 2 |',
      '',
      '---',
      '',
      'After blocks'
    ].join('\n')

    const mock = createMockFileContext(doc, { showLineNumbers: true })
    let cleanup: (() => void) | undefined

    await act(async () => {
      cleanup = mountEditor(container, mock.ctx)
    })
    await flushUi()

    const mathBlocks = Array.from(container.querySelectorAll('.writing-math-block')) as HTMLElement[]
    expect(mathBlocks).toHaveLength(2)
    expect(mathBlocks[0]!.style.getPropertyValue('--math-lines')).toBe('3')
    expect(mathBlocks[1]!.style.getPropertyValue('--math-lines')).toBe('1')

    const tableBlock = container.querySelector('.writing-preview-block') as HTMLElement | null
    expect(tableBlock).not.toBeNull()
    expect(tableBlock!.style.getPropertyValue('--block-lines')).toBe('3')

    // Every line 1..15 is represented in the line-number gutter (none disappear beside rendered blocks)
    const gutter = container.querySelector('.cm-lineNumbers') as HTMLElement | null
    expect(gutter).not.toBeNull()
    const visibleNumbers = Array.from(gutter!.querySelectorAll('.cm-gutterElement'))
      .filter((el) => (el as HTMLElement).style.visibility !== 'hidden')
      .flatMap((el) => {
        const blockNums = Array.from(el.querySelectorAll('.writing-block-line-number'))
        return blockNums.length > 0
          ? blockNums.map((n) => n.textContent?.trim() ?? '')
          : [el.textContent?.trim() ?? '']
      })
      .filter(Boolean)

    expect(visibleNumbers).toEqual(Array.from({ length: 15 }, (_, i) => String(i + 1)))

    // Block widgets must not carry outer vertical margins that CodeMirror cannot measure
    const styleCss = readFileSync(resolve(import.meta.dirname, '../src/renderer/styles.css'), 'utf8')
    expect(styleCss).toMatch(/\.writing-math-block\s*\{[^}]*margin:\s*0;/)
    expect(styleCss).toMatch(/\.writing-preview-block\s*\{[^}]*margin:\s*0;/)
    expect(styleCss).toMatch(/\.writing-frontmatter-block\s*\{[^}]*margin:\s*0;/)
    // Base font size matches piframe-text-editor (14px) and rendered tables match body/inline-code sizing
    expect(styleCss).toMatch(/\.writing-editor \.cm-editor\s*\{[^}]*font-size:\s*calc\(14px \* var\(--reading-scale, 1\)\);/)
    expect(styleCss).toMatch(/\.writing-heading-line-number\s*\{[^}]*font-size:\s*calc\(14px \* var\(--reading-scale, 1\)\);/)
    expect(styleCss).toMatch(/\.writing-preview code\s*\{[^}]*font-family:\s*var\(--font-mono\);[^}]*font-size:\s*0\.9em;/)

    await act(async () => {
      cleanup?.()
    })
  })

  it('keeps the starting line number visible beside collapsed frontmatter', async () => {
    const doc = ['---', 'title: Notes', 'author: Ada', '---', '', 'Body line'].join('\n')
    const mock = createMockFileContext(doc, { showLineNumbers: true })
    let cleanup: (() => void) | undefined

    await act(async () => {
      cleanup = mountEditor(container, mock.ctx)
    })
    await flushUi()

    // Move selection onto the body line so frontmatter collapses into its preview widget
    const content = container.querySelector('.cm-content') as HTMLElement
    const cmView = EditorView.findFromDOM(content)
    expect(cmView).not.toBeNull()
    await act(async () => {
      cmView!.dispatch({ selection: { anchor: cmView!.state.doc.length } })
    })
    await flushUi()

    expect(container.querySelector('.writing-frontmatter-block .writing-frontmatter')).not.toBeNull()
    const gutter = container.querySelector('.cm-lineNumbers') as HTMLElement
    const numbers = Array.from(gutter.querySelectorAll('.cm-gutterElement'))
      .filter((el) => (el as HTMLElement).style.visibility !== 'hidden')
      .map((el) => el.textContent?.trim())
      .filter(Boolean)
    expect(numbers).toEqual(['1', '5', '6'])

    await act(async () => {
      cleanup?.()
    })
  })

  it('syntax-highlights fenced code blocks across languages and keeps nested markdown raw', async () => {
    const doc = [
      '## Sample Code',
      '',
      '```ts',
      'export interface DevEnvironment {',
      '  readonly devRoot: string',
      '  readonly created: boolean',
      '}',
      'export function describeEnv(env: DevEnvironment): string {',
      '  return `${env.created ? "Scaffolded" : "Reused"}`',
      '}',
      '```',
      '',
      '```python',
      '# comment',
      'def greet(name: str) -> str:',
      '    return "hi"',
      '```',
      '',
      '```json',
      '{"enabled": true, "count": 42}',
      '```',
      '',
      '```md',
      '# Heading inside code',
      '| A | B |',
      '| - | - |',
      '| 1 | 2 |',
      '```'
    ].join('\n')

    const mock = createMockFileContext(doc)
    let cleanup: (() => void) | undefined

    await act(async () => {
      cleanup = mountEditor(container, mock.ctx)
    })
    await flushUi()

    const codeLines = Array.from(container.querySelectorAll('.writing-code-line'))
    expect(codeLines.length).toBeGreaterThan(10)

    const tokenTexts = (selector: string): string[] =>
      Array.from(container.querySelectorAll(`.writing-code-line ${selector}`)).map(
        (el) => el.textContent ?? ''
      )

    // TypeScript tokens
    expect(tokenTexts('.pmd-tok-keyword')).toEqual(
      expect.arrayContaining(['export', 'interface', 'function', 'return', 'def'])
    )
    expect(tokenTexts('.pmd-tok-type')).toEqual(
      expect.arrayContaining(['DevEnvironment', 'string', 'boolean'])
    )
    expect(tokenTexts('.pmd-tok-fn')).toEqual(
      expect.arrayContaining(['describeEnv', 'greet'])
    )
    expect(tokenTexts('.pmd-tok-string')).toEqual(expect.arrayContaining(['"hi"']))

    // Python comment & JSON property/number/bool tokens
    expect(tokenTexts('.pmd-tok-comment')).toEqual(expect.arrayContaining(['# comment']))
    expect(tokenTexts('.pmd-tok-property')).toEqual(
      expect.arrayContaining(['"enabled"', '"count"'])
    )
    expect(tokenTexts('.pmd-tok-number')).toEqual(expect.arrayContaining(['true', '42']))

    // Fence info labels styled distinctly
    const codeInfos = Array.from(container.querySelectorAll('.writing-code-info')).map(
      (el) => el.textContent
    )
    expect(codeInfos).toEqual(['ts', 'python', 'json', 'md'])

    // Nested markdown inside ```md must NOT be collapsed into a live-preview table widget or lose its '#'
    expect(container.querySelector('.writing-preview table')).toBeNull()
    expect(container.textContent).toContain('# Heading inside code')

    // Scoped Bond (dark) and Panda (light) syntax color rules exist in styles.css
    const styleCss = readFileSync(resolve(import.meta.dirname, '../src/renderer/styles.css'), 'utf8')
    expect(styleCss).toMatch(/\.pmd-page\s*\{[^}]*--pmd-syn-keyword:\s*#ff7b72;/)
    expect(styleCss).toMatch(
      /:root\[data-appearance='light'\]\s+\.pmd-page[\s\S]*?--pmd-syn-keyword:\s*#cf222e;/
    )
    expect(styleCss).toMatch(/\.pmd-page \.writing-code-line \.pmd-tok-keyword\s*\{/)

    await act(async () => {
      cleanup?.()
    })
  })

  it('locks cursor: text on the editor surface and cursor: default on gutters to prevent macOS cursor flicker', () => {
    const styleCss = readFileSync(resolve(import.meta.dirname, '../src/renderer/styles.css'), 'utf8')
    expect(styleCss).toMatch(/\.pmd-page \.writing-editor \.cm-scroller\s*\{[^}]*cursor:\s*text;/)
    expect(styleCss).toMatch(/\.pmd-page \.writing-editor \.cm-content\s*\{[^}]*cursor:\s*text;/)
    expect(styleCss).toMatch(/\.pmd-page \.writing-editor \.cm-gutters\s*\{[^}]*cursor:\s*default;/)
    expect(styleCss).toMatch(/\.pmd-page \.sketch-tools\s*\{[^}]*cursor:\s*default;/)
  })

  it('focuses at the start of the file when ctx.autoFocus is true and does not steal focus otherwise', async () => {
    // 1. autoFocus: true on a newly created empty markdown file focuses CodeMirror at position 0.
    const fresh = createMockFileContext('', {}, { autoFocus: true })
    let cleanupFresh: (() => void) | undefined
    await act(async () => {
      cleanupFresh = mountEditor(container, fresh.ctx)
    })
    await flushUi()

    const freshView = EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!
    expect(document.activeElement).toBe(freshView.contentDOM)
    expect(freshView.state.selection.main.anchor).toBe(0)
    expect(freshView.state.selection.main.head).toBe(0)
    await act(async () => {
      cleanupFresh?.()
    })

    // 2. autoFocus: false does not focus the editor.
    const existing = createMockFileContext('# Existing\n', {}, { autoFocus: false })
    let cleanupExisting: (() => void) | undefined
    await act(async () => {
      cleanupExisting = mountEditor(container, existing.ctx)
    })
    await flushUi()

    const existingView = EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!
    expect(document.activeElement).not.toBe(existingView.contentDOM)
    await act(async () => {
      cleanupExisting?.()
    })

    // 3. autoFocus: true does not steal focus if another input is already focused.
    const externalInput = document.createElement('input')
    document.body.appendChild(externalInput)
    externalInput.focus()
    expect(document.activeElement).toBe(externalInput)

    const guarded = createMockFileContext('', {}, { autoFocus: true })
    let cleanupGuarded: (() => void) | undefined
    await act(async () => {
      cleanupGuarded = mountEditor(container, guarded.ctx)
    })
    await flushUi()

    expect(document.activeElement).toBe(externalInput)
    await act(async () => {
      cleanupGuarded?.()
    })
    externalInput.remove()

    // 4. autoFocus: true does not focus when mounted inside an inert container.
    container.setAttribute('inert', '')
    const parked = createMockFileContext('', {}, { autoFocus: true })
    let cleanupParked: (() => void) | undefined
    await act(async () => {
      cleanupParked = mountEditor(container, parked.ctx)
    })
    await flushUi()

    const parkedView = EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!
    expect(document.activeElement).not.toBe(parkedView.contentDOM)
    await act(async () => {
      cleanupParked?.()
    })
    container.removeAttribute('inert')
  })
})
