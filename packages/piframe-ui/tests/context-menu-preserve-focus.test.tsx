import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ContextMenu, type MenuItem } from '../src/react/index'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let cleanupFns: Array<() => void> = []

afterEach(() => {
  while (cleanupFns.length) {
    cleanupFns.pop()!()
  }
})

function setupHarness(items: MenuItem[], onClose: () => void, preserveFocus = true) {
  const host = document.createElement('div')
  const textarea = document.createElement('textarea')
  textarea.value = 'teh quick brown fox'
  host.appendChild(textarea)
  document.body.appendChild(host)
  textarea.focus()

  const blurSpy = vi.fn()
  textarea.addEventListener('blur', blurSpy)

  const menuHost = document.createElement('div')
  document.body.appendChild(menuHost)
  const root = createRoot(menuHost)

  const renderMenu = (point: { x: number; y: number } | null) => {
    act(() => {
      root.render(
        <ContextMenu
          preserveFocus={preserveFocus}
          point={point}
          items={items}
          onClose={onClose}
        />
      )
    })
  }

  cleanupFns.push(() => {
    act(() => root.unmount())
    menuHost.remove()
    host.remove()
  })

  return { textarea, blurSpy, renderMenu }
}

describe('ContextMenu preserveFocus mode', () => {
  it('does not steal focus from a focused textarea on open or item click', () => {
    const onSelect = vi.fn()
    const onClose = vi.fn()
    const { textarea, blurSpy, renderMenu } = setupHarness(
      [
        { id: 'sug-1', label: 'the', onSelect },
        { id: 'copy', label: 'Copy', onSelect: vi.fn() }
      ],
      onClose,
      true
    )

    renderMenu({ x: 24, y: 24 })

    expect(document.activeElement).toBe(textarea)
    expect(blurSpy).not.toHaveBeenCalled()

    const item = document.body.querySelector<HTMLButtonElement>('[role="menuitem"]')
    expect(item).not.toBeNull()

    const mousedownEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    act(() => {
      item!.dispatchEvent(mousedownEvent)
    })
    expect(mousedownEvent.defaultPrevented).toBe(true)

    act(() => {
      item!.click()
    })

    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(blurSpy).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(textarea)
  })

  it('supports ArrowDown, Enter, and Escape via capture-phase keydown without moving focus', () => {
    const onSelectFirst = vi.fn()
    const onSelectSecond = vi.fn()
    const onClose = vi.fn()
    const { textarea, blurSpy, renderMenu } = setupHarness(
      [
        { id: 'disabled', label: 'No suggestions', disabled: true },
        { id: 'add', label: 'Add to dictionary', onSelect: onSelectFirst },
        { id: 'copy', label: 'Copy', onSelect: onSelectSecond }
      ],
      onClose,
      true
    )

    renderMenu({ x: 24, y: 24 })
    expect(document.activeElement).toBe(textarea)

    const downEvent = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      bubbles: true,
      cancelable: true
    })
    act(() => {
      textarea.dispatchEvent(downEvent)
    })
    expect(downEvent.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(textarea)

    const enterEvent = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true
    })
    act(() => {
      textarea.dispatchEvent(enterEvent)
    })
    expect(enterEvent.defaultPrevented).toBe(true)
    expect(onSelectFirst).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(blurSpy).not.toHaveBeenCalled()

    // Escape closes the menu
    onClose.mockClear()
    renderMenu({ x: 40, y: 40 })
    const escEvent = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true
    })
    act(() => {
      textarea.dispatchEvent(escEvent)
    })
    expect(escEvent.defaultPrevented).toBe(true)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes on printable key press without preventing typing and closes on window blur', () => {
    const onClose = vi.fn()
    const { textarea, renderMenu } = setupHarness(
      [{ id: 'copy', label: 'Copy', onSelect: vi.fn() }],
      onClose,
      true
    )

    renderMenu({ x: 24, y: 24 })
    const charEvent = new KeyboardEvent('keydown', {
      key: 'a',
      bubbles: true,
      cancelable: true
    })
    act(() => {
      textarea.dispatchEvent(charEvent)
    })
    expect(charEvent.defaultPrevented).toBe(false)
    expect(onClose).toHaveBeenCalledTimes(1)

    onClose.mockClear()
    renderMenu({ x: 30, y: 30 })
    act(() => {
      window.dispatchEvent(new Event('blur'))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes without blocking default on Tab, Backspace, Delete, ArrowLeft, ArrowRight, unhighlighted Enter, and IME composition', () => {
    const onClose = vi.fn()
    const { textarea, renderMenu } = setupHarness(
      [{ id: 'copy', label: 'Copy', onSelect: vi.fn() }],
      onClose,
      true
    )

    for (const key of ['Tab', 'Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'Enter']) {
      onClose.mockClear()
      renderMenu({ x: 24, y: 24 })
      const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      act(() => {
        textarea.dispatchEvent(ev)
      })
      expect(ev.defaultPrevented, `key ${key} should not be prevented`).toBe(false)
      expect(onClose, `key ${key} should close menu`).toHaveBeenCalledTimes(1)
    }

    // IME composition keydown
    onClose.mockClear()
    renderMenu({ x: 24, y: 24 })
    const imeEvent = new KeyboardEvent('keydown', {
      key: 'Process',
      isComposing: true,
      bubbles: true,
      cancelable: true
    })
    act(() => {
      textarea.dispatchEvent(imeEvent)
    })
    expect(imeEvent.defaultPrevented).toBe(false)
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
