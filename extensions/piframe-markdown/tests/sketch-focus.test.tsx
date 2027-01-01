// @vitest-environment jsdom
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExtensionFilesApi } from '../src/shared/types'
import { MarkdownEditor, type MarkdownEditorHandle } from '../src/renderer/MarkdownEditor'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flushReact(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function dispatchPointer(
  target: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup',
  clientX: number,
  clientY: number,
  pointerId = 1
): void {
  const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent
  const event = new EventCtor(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX,
    clientY
  })
  Object.defineProperty(event, 'pointerId', { value: pointerId })
  target.dispatchEvent(event)
}

function createMemoryFiles(): { files: ExtensionFilesApi; store: Map<string, string>; deleted: string[] } {
  const store = new Map<string, string>()
  const deleted: string[] = []
  const files: ExtensionFilesApi = {
    stat: vi.fn(async (relPath: string) => {
      const content = store.get(relPath) ?? ''
      return {
        path: relPath,
        name: relPath.split('/').pop() ?? relPath,
        extension: relPath.split('.').pop() ?? '',
        size: content.length,
        mtimeMs: Date.now(),
        hash: `hash-${content.length}`
      }
    }),
    readText: vi.fn(async (relPath: string) => {
      const content = store.get(relPath)
      if (content === undefined) throw new Error(`Missing file: ${relPath}`)
      return {
        path: relPath,
        name: relPath.split('/').pop() ?? relPath,
        extension: relPath.split('.').pop() ?? '',
        size: content.length,
        mtimeMs: Date.now(),
        hash: `hash-${content.length}`,
        content
      }
    }),
    readBytes: vi.fn(async () => {
      throw new Error('Not implemented')
    }),
    writeText: vi.fn(async (relPath: string, content: string) => {
      store.set(relPath, content)
      return { status: 'ok' as const, mtimeMs: Date.now(), hash: `hash-${content.length}` }
    }),
    writeBytes: vi.fn(async (_relPath: string, bytes: Uint8Array) => ({
      status: 'ok' as const,
      mtimeMs: Date.now(),
      hash: `bytes-${bytes.byteLength}`
    })),
    getAssetUrl: vi.fn(async (relPath: string) => `piframe-asset://project/${relPath}`),
    delete: vi.fn(async (relPath: string) => {
      deleted.push(relPath)
      store.delete(relPath)
    })
  }
  return { files, store, deleted }
}

describe('MarkdownEditor inline sketch focus and autosave lifecycle', () => {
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

    if (!Element.prototype.setPointerCapture) {
      Element.prototype.setPointerCapture = () => {}
    }
    if (!Element.prototype.hasPointerCapture) {
      Element.prototype.hasPointerCapture = () => false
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

  function setupDrawingSurfaceBounds(canvas: Element): void {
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
  }

  it('keeps newly created sketch active and focused after Cmd+E, drawing strokes, and autosave flush', async () => {
    const { files, store } = createMemoryFiles()
    const editorRef = createRef<MarkdownEditorHandle>()
    let latestDoc = '# Notes\n\nParagraph above\n'

    await act(async () => {
      root.render(
        <MarkdownEditor
          ref={editorRef}
          filePath="notes/test.md"
          initial={latestDoc}
          assetsDir=".assets"
          files={files}
          onChange={(next) => {
            latestDoc = next
          }}
          onOffer={() => {}}
          onError={() => {}}
          onSave={() => {}}
        />
      )
    })
    await flushReact()

    const cmContent = container.querySelector('.cm-content') as HTMLElement
    expect(cmContent).not.toBeNull()
    cmContent.focus()

    await act(async () => {
      cmContent.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'e',
          code: 'KeyE',
          metaKey: navigator.platform.includes('Mac'),
          ctrlKey: !navigator.platform.includes('Mac'),
          bubbles: true,
          cancelable: true
        })
      )
    })
    await flushReact()

    const canvas = container.querySelector('.sketch-canvas') as HTMLElement | null
    expect(canvas).not.toBeNull()
    expect(document.activeElement).toBe(canvas)

    // Autosave flushes the newly created blank sketch: must stay active and focused.
    await act(async () => {
      latestDoc = await editorRef.current!.flushSketches(latestDoc)
    })
    await flushReact()

    expect(store.size).toBe(1)
    const savedSvg = [...store.values()][0]!
    expect(savedSvg).toContain('<metadata id="piframe-sketch">')
    expect(container.querySelector('.sketch-canvas')).toBe(canvas)
    expect(document.activeElement).toBe(canvas)

    // Draw a first brush stroke on the SVG drawing surface.
    setupDrawingSurfaceBounds(canvas!)
    const svg = canvas!.querySelector('svg.sketch-drawing') as SVGSVGElement | null
    expect(svg).not.toBeNull()

    await act(async () => {
      dispatchPointer(svg!, 'pointerdown', 20, 20)
      dispatchPointer(svg!, 'pointermove', 80, 60)
      dispatchPointer(svg!, 'pointerup', 120, 90)
    })
    await flushReact()

    expect(container.querySelector('.sketch-canvas')).toBe(canvas)
    expect(document.activeElement).toBe(canvas)
    expect(canvas!.querySelectorAll('[data-mark]').length).toBe(1)

    // Autosave flushes after drawing a stroke: sketch must remain active, focused, with Undo enabled.
    await act(async () => {
      latestDoc = await editorRef.current!.flushSketches(latestDoc)
    })
    await flushReact()

    expect(container.querySelector('.sketch-canvas')).toBe(canvas)
    expect(document.activeElement).toBe(canvas)
    expect(canvas!.querySelectorAll('[data-mark]').length).toBe(1)
    const undoBtn = canvas!.querySelector('button[aria-label="Undo sketch edit"]') as HTMLButtonElement
    expect(undoBtn.disabled).toBe(false)

    // Draw a second stroke right away without clicking to re-focus.
    await act(async () => {
      dispatchPointer(svg!, 'pointerdown', 150, 40)
      dispatchPointer(svg!, 'pointermove', 200, 100)
      dispatchPointer(svg!, 'pointerup', 240, 140)
    })
    await flushReact()

    expect(container.querySelector('.sketch-canvas')).toBe(canvas)
    expect(document.activeElement).toBe(canvas)
    expect(canvas!.querySelectorAll('[data-mark]').length).toBe(2)

    // Clicking outside the sketch dismisses it back to preview mode.
    await act(async () => {
      dispatchPointer(document.body, 'pointerdown', 0, 0)
    })
    await flushReact()

    expect(container.querySelector('.sketch-canvas')).toBeNull()
    expect(container.querySelector('.sketch-preview')).not.toBeNull()
  })

  it('caps rollbacks at 3 and deletes evicted older versions and abandoned forward redo versions', async () => {
    const { files, store } = createMemoryFiles()
    const editorRef = createRef<MarkdownEditorHandle>()
    let latestDoc = '# Notes\n\n'

    await act(async () => {
      root.render(
        <MarkdownEditor
          ref={editorRef}
          filePath="notes/test.md"
          initial={latestDoc}
          assetsDir=".assets"
          files={files}
          onChange={(next) => {
            latestDoc = next
          }}
          onOffer={() => {}}
          onError={() => {}}
          onSave={() => {}}
        />
      )
    })
    await flushReact()

    // Insert sketch (v0) and flush to disk
    await act(async () => {
      editorRef.current!.insertSketch()
    })
    await flushReact()
    await act(async () => {
      latestDoc = await editorRef.current!.flushSketches(latestDoc)
    })
    const v0Path = [...store.keys()][0]!
    expect(store.size).toBe(1)

    const canvas = container.querySelector('.sketch-canvas') as HTMLElement
    setupDrawingSurfaceBounds(canvas)
    const svg = canvas.querySelector('svg.sketch-drawing') as SVGSVGElement

    const drawStrokeAndFlush = async (y: number): Promise<void> => {
      await act(async () => {
        dispatchPointer(svg, 'pointerdown', 20, y)
        dispatchPointer(svg, 'pointermove', 120, y)
        dispatchPointer(svg, 'pointerup', 180, y)
      })
      await flushReact()
      await act(async () => {
        latestDoc = await editorRef.current!.flushSketches(latestDoc)
      })
      await flushReact()
    }

    // Strokes 1, 2, 3 -> v1, v2, v3 (undo has [v0, v1, v2] = 3 rollbacks, all 4 files on disk)
    await drawStrokeAndFlush(30)
    await drawStrokeAndFlush(60)
    await drawStrokeAndFlush(90)
    expect(store.size).toBe(4)
    expect(store.has(v0Path)).toBe(true)

    // Stroke 4 -> v4: undo capped at 3 ([v1, v2, v3]), so v0 is evicted and deleted immediately
    await drawStrokeAndFlush(120)
    expect(store.has(v0Path)).toBe(false)
    expect(store.size).toBe(4) // v1, v2, v3 + active v4

    // Roll back twice (v4 -> v3 -> v2)
    const undoBtn = () => canvas.querySelector('button[aria-label="Undo sketch edit"]') as HTMLButtonElement
    const redoBtn = () => canvas.querySelector('button[aria-label="Redo sketch edit"]') as HTMLButtonElement

    await act(async () => {
      undoBtn().click()
    })
    await flushReact()
    await act(async () => {
      undoBtn().click()
    })
    await flushReact()
    expect(canvas.querySelectorAll('[data-mark]').length).toBe(2)
    expect(redoBtn().disabled).toBe(false)
    expect(store.size).toBe(4) // v3 and v4 still exist while redo is available

    // Make a new edit from v2 -> v5: forward edits v3 & v4 must be deleted immediately
    const beforeNewEditKeys = new Set(store.keys())
    await drawStrokeAndFlush(160)
    expect(redoBtn().disabled).toBe(true)
    expect(canvas.querySelectorAll('[data-mark]').length).toBe(3)
    // Only v1, v2 (2 rollbacks) + active v5 should remain on disk
    expect(store.size).toBe(3)
    const deletedForward = [...beforeNewEditKeys].filter((k) => !store.has(k))
    expect(deletedForward).toHaveLength(2)

    // Can still roll back at most 2 steps (v5 -> v2 -> v1), then undo is disabled
    await act(async () => {
      undoBtn().click()
    })
    await flushReact()
    await act(async () => {
      undoBtn().click()
    })
    await flushReact()
    expect(undoBtn().disabled).toBe(true)
  })
})
