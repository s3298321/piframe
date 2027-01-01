// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  copyTerminalSelection,
  createTerminalKeyEventHandler,
  type TerminalKeyHandlerTarget
} from '../../src/renderer/terminal/TerminalInstance'

function createMockTerminal(selectionText: string) {
  let currentSelection = selectionText
  const terminal = {
    hasSelection: () => currentSelection.length > 0,
    getSelection: () => currentSelection,
    clearSelection: vi.fn<() => void>(() => {
      currentSelection = ''
    }),
    clear: vi.fn<() => void>(),
    focus: vi.fn<() => void>()
  }
  const _check: TerminalKeyHandlerTarget = terminal
  void _check
  return terminal
}

describe('Terminal copy key handling and clipboard fallback', () => {
  const originalClipboard = navigator.clipboard
  const originalExecCommand = document.execCommand

  afterEach(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: originalClipboard
    })
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: originalExecCommand
    })
    vi.restoreAllMocks()
  })

  it('prevents default, copies selection, and clears selection on macOS Cmd+C', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    })

    const terminal = createMockTerminal('hello terminal')
    const handler = createTerminalKeyEventHandler(terminal, { isMac: true })
    const event = new KeyboardEvent('keydown', {
      key: 'c',
      metaKey: true,
      cancelable: true
    })

    const allowXterm = handler(event)

    expect(allowXterm).toBe(false)
    expect(event.defaultPrevented).toBe(true)
    expect(writeText).toHaveBeenCalledWith('hello terminal')
    expect(terminal.clearSelection).toHaveBeenCalledTimes(1)
  })

  it('falls back to document.execCommand("copy") and restores focus when navigator.clipboard.writeText rejects', async () => {
    const writeText = vi.fn(async () => {
      throw new DOMException('Write permission denied', 'NotAllowedError')
    })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    })

    let copiedText = ''
    const execCommand = vi.fn((cmd: string) => {
      if (cmd === 'copy') {
        const active = document.activeElement as HTMLTextAreaElement | null
        copiedText = active?.value ?? ''
        return true
      }
      return false
    })
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: execCommand
    })

    const restoreFocus = vi.fn()
    copyTerminalSelection('fallback selection', restoreFocus)

    await Promise.resolve()
    await Promise.resolve()

    expect(writeText).toHaveBeenCalledWith('fallback selection')
    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(copiedText).toBe('fallback selection')
    expect(restoreFocus).toHaveBeenCalledTimes(1)
  })

  it('does not prevent default or copy on macOS Cmd+C when nothing is selected', () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    })

    const terminal = createMockTerminal('')
    const handler = createTerminalKeyEventHandler(terminal, { isMac: true })
    const event = new KeyboardEvent('keydown', {
      key: 'c',
      metaKey: true,
      cancelable: true
    })

    expect(handler(event)).toBe(true)
    expect(event.defaultPrevented).toBe(false)
    expect(writeText).not.toHaveBeenCalled()
    expect(terminal.clearSelection).not.toHaveBeenCalled()
  })

  it('lets Ctrl+C pass through on macOS even when text is selected', () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    })

    const terminal = createMockTerminal('selected text')
    const handler = createTerminalKeyEventHandler(terminal, { isMac: true })
    const event = new KeyboardEvent('keydown', {
      key: 'c',
      ctrlKey: true,
      cancelable: true
    })

    expect(handler(event)).toBe(true)
    expect(event.defaultPrevented).toBe(false)
    expect(writeText).not.toHaveBeenCalled()
    expect(terminal.clearSelection).not.toHaveBeenCalled()
  })

  it('prevents default and copies selection on Linux/Windows Ctrl+Shift+C', () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    })

    const terminal = createMockTerminal('linux selection')
    const handler = createTerminalKeyEventHandler(terminal, { isMac: false })
    const event = new KeyboardEvent('keydown', {
      key: 'C',
      ctrlKey: true,
      shiftKey: true,
      cancelable: true
    })

    expect(handler(event)).toBe(false)
    expect(event.defaultPrevented).toBe(true)
    expect(writeText).toHaveBeenCalledWith('linux selection')
    expect(terminal.clearSelection).toHaveBeenCalledTimes(1)
  })

  it('ignores keyup events for Cmd+C', () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    })

    const terminal = createMockTerminal('still selected')
    const handler = createTerminalKeyEventHandler(terminal, { isMac: true })
    const event = new KeyboardEvent('keyup', {
      key: 'c',
      metaKey: true,
      cancelable: true
    })

    expect(handler(event)).toBe(true)
    expect(event.defaultPrevented).toBe(false)
    expect(writeText).not.toHaveBeenCalled()
    expect(terminal.clearSelection).not.toHaveBeenCalled()
  })
})
