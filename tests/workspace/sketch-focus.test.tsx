// @vitest-environment jsdom
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SketchColors, SketchData } from '@shared/types'
import { MarkdownEditor, type MarkdownEditorHandle } from '../../src/renderer/workspace/MarkdownEditor'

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

describe('MarkdownEditor inline sketch focus and autosave lifecycle', () => {
  let container: HTMLDivElement
  let root: Root
  let savedSketches: Map<string, SketchData>

  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    savedSketches = new Map()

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

  function installPiframeAssets(saveImpl: (relAssetPath: string, data: SketchData, colors: SketchColors) => Promise<string>): void {
    ;(window as unknown as { piframe: unknown }).piframe = {
      assets: {
        saveSketch: vi.fn(saveImpl),
        readSketch: vi.fn(async (relPath: string) => {
          const found = savedSketches.get(relPath)
          if (!found) throw new Error(`Missing sketch: ${relPath}`)
          return found
        }),
        saveImage: vi.fn()
      }
    }
  }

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

  it('keeps newly created sketch active and focused after Cmd+E, drawing a stroke, and autosave flush', async () => {
    installPiframeAssets(async (relPath, data) => {
      savedSketches.set(relPath, data)
      return relPath
    })

    const editorRef = createRef<MarkdownEditorHandle>()
    let latestDoc = '# Notes\n\nParagraph above\n'

    await act(async () => {
      root.render(
        <MarkdownEditor
          ref={editorRef}
          filePath="notes/test.md"
          initial={latestDoc}
          assetsDir=".assets"
          isInContext={false}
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

    // Simulate Cmd+E sketch insertion at cursor via keymap (below the heading).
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

    const canvasAfterCreateFlush = container.querySelector('.sketch-canvas') as HTMLElement | null
    expect(canvasAfterCreateFlush).toBe(canvas)
    expect(document.activeElement).toBe(canvas)

    // Draw a first brush line on the SVG drawing surface.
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

    // Autosave flushes after drawing a line: sketch must remain active, focused, and keep its mark & undo button enabled.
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

  it('preserves active sketch focus and history even when the backend remaps a sketch path on flush', async () => {
    let counter = 0
    installPiframeAssets(async (_relPath, data) => {
      counter += 1
      const remapped = `.assets/remapped-${counter}.sketch.svg`
      savedSketches.set(remapped, data)
      return remapped
    })

    const editorRef = createRef<MarkdownEditorHandle>()
    let latestDoc = '# Title\n\nLine two\n'

    await act(async () => {
      root.render(
        <MarkdownEditor
          ref={editorRef}
          filePath="page.md"
          initial={latestDoc}
          assetsDir=".assets"
          isInContext={false}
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

    await act(async () => {
      editorRef.current!.insertSketch()
    })
    await flushReact()

    const canvas = container.querySelector('.sketch-canvas') as HTMLElement | null
    expect(canvas).not.toBeNull()
    expect(document.activeElement).toBe(canvas)

    // Flush remaps the path to remapped-1.sketch.svg; targeted edit must NOT deactivate the sketch.
    await act(async () => {
      latestDoc = await editorRef.current!.flushSketches(latestDoc)
    })
    await flushReact()

    expect(latestDoc).toContain('.assets/remapped-1.sketch.svg')
    expect(container.querySelector('.sketch-canvas')).toBe(canvas)
    expect(document.activeElement).toBe(canvas)

    // Draw a stroke and flush again (remapped-2.sketch.svg).
    setupDrawingSurfaceBounds(canvas!)
    const svg = canvas!.querySelector('svg.sketch-drawing') as SVGSVGElement
    await act(async () => {
      dispatchPointer(svg, 'pointerdown', 10, 10)
      dispatchPointer(svg, 'pointermove', 50, 50)
      dispatchPointer(svg, 'pointerup', 90, 90)
    })
    await flushReact()

    await act(async () => {
      latestDoc = await editorRef.current!.flushSketches(latestDoc)
    })
    await flushReact()

    expect(latestDoc).toContain('.assets/remapped-2.sketch.svg')
    expect(container.querySelector('.sketch-canvas')).toBe(canvas)
    expect(document.activeElement).toBe(canvas)
    expect(canvas!.querySelectorAll('[data-mark]').length).toBe(1)
    const undoBtn = canvas!.querySelector('button[aria-label="Undo sketch edit"]') as HTMLButtonElement
    expect(undoBtn.disabled).toBe(false)
  })
})
