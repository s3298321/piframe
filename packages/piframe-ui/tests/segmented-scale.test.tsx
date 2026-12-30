// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { SegmentedControl } from '../src/react/Navigation'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement | null = null

afterEach(() => {
  if (container) {
    container.remove()
    container = null
  }
})

describe('SegmentedControl scale-invariant thumb measurement', () => {
  it('computes unscaled local thumb width and x when mounted inside a scaled popup animation', () => {
    container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    // Simulate a popup opening at scale(0.42): offsetWidth is unscaled (240px),
    // while getBoundingClientRect() returns visually scaled dimensions (0.42x).
    const origGetRect = HTMLElement.prototype.getBoundingClientRect
    const origOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
    const scale = 0.42

    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get() {
        if (this.classList?.contains('pf-segmented')) return 240
        if (this.classList?.contains('pf-segmented-option')) return 80
        return 0
      }
    })
    HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.classList?.contains('pf-segmented')) {
        return {
          left: 100,
          right: 100 + 240 * scale,
          top: 0,
          bottom: 30 * scale,
          width: 240 * scale,
          height: 30 * scale,
          x: 100,
          y: 0,
          toJSON: () => ({})
        } as DOMRect
      }
      if (this.classList?.contains('pf-segmented-option')) {
        // First option sits at local left = 2px (paddingLeft) -> visually 2 * scale from root.left
        const idx = Array.from(this.parentElement?.querySelectorAll('.pf-segmented-option') ?? []).indexOf(this)
        const localLeft = 2 + idx * 80
        return {
          left: 100 + localLeft * scale,
          right: 100 + (localLeft + 80) * scale,
          top: 0,
          bottom: 26 * scale,
          width: 80 * scale,
          height: 26 * scale,
          x: 100 + localLeft * scale,
          y: 0,
          toJSON: () => ({})
        } as DOMRect
      }
      return origGetRect.call(this)
    }

    try {
      act(() => {
        root.render(
          <SegmentedControl
            ariaLabel="Import section"
            value="csv"
            onChange={() => {}}
            options={[
              { value: 'csv', label: 'Bank CSV' },
              { value: 'folder', label: 'Migrate Folder' },
              { value: 'manifest', label: 'Manifest' }
            ]}
          />
        )
      })

      const seg = container.querySelector('.pf-segmented') as HTMLDivElement
      expect(seg).not.toBeNull()
      // Unscaled thumb width must be 80px (NOT 80 * 0.42 = 33.6px!)
      expect(Number.parseFloat(seg.style.getPropertyValue('--pf-seg-width'))).toBeCloseTo(80, 1)
      expect(Number.parseFloat(seg.style.getPropertyValue('--pf-seg-x'))).toBeCloseTo(0, 1)
    } finally {
      act(() => root.unmount())
      HTMLElement.prototype.getBoundingClientRect = origGetRect
      if (origOffsetWidth) {
        Object.defineProperty(HTMLElement.prototype, 'offsetWidth', origOffsetWidth)
      } else {
        delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth
      }
    }
  })
})
