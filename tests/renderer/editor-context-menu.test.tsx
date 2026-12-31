// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EditorContextMenuAction, EditorContextMenuPayload } from '../../src/shared/types'
import EditorContextMenu, {
  buildEditorContextMenuItems
} from '../../src/renderer/components/EditorContextMenu'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('EditorContextMenu', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    host.remove()
    delete (window as unknown as { piframe?: unknown }).piframe
    vi.restoreAllMocks()
  })

  it('renders without crashing when window.piframe.spellcheck is unavailable', () => {
    expect(() => {
      act(() => {
        root.render(<EditorContextMenu />)
      })
    }).not.toThrow()
    expect(document.body.querySelector('[role="menu"]')).toBeNull()
  })

  it('shows bold spelling suggestions, Add to dictionary, and editable actions, and dispatches actions', () => {
    let listener: ((payload: EditorContextMenuPayload) => void) | null = null
    const executeContextAction = vi.fn(async (_action: EditorContextMenuAction) => undefined)
    ;(window as unknown as { piframe: unknown }).piframe = {
      spellcheck: {
        onContextMenu: (handler: (payload: EditorContextMenuPayload) => void) => {
          listener = handler
          return () => {
            listener = null
          }
        },
        executeContextAction
      }
    }

    const textarea = document.createElement('textarea')
    document.body.appendChild(textarea)
    textarea.focus()

    act(() => {
      root.render(<EditorContextMenu />)
    })

    const payload: EditorContextMenuPayload = {
      x: 80,
      y: 90,
      isEditable: true,
      misspelledWord: 'teh',
      dictionarySuggestions: ['the', 'tea'],
      selectionText: '',
      editFlags: { canCut: false, canCopy: false, canPaste: true, canSelectAll: true }
    }

    act(() => {
      listener?.(payload)
    })

    const menuItems = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    expect(menuItems.map((el) => el.textContent?.trim())).toEqual([
      'the',
      'tea',
      'Add “teh” to dictionary',
      expect.stringContaining('Cut'),
      expect.stringContaining('Copy'),
      expect.stringContaining('Paste'),
      expect.stringContaining('Select All')
    ])
    expect(menuItems[0]?.className).toContain('editor-context-menu-suggestion')
    expect(menuItems[1]?.className).toContain('editor-context-menu-suggestion')
    expect(menuItems[3]?.disabled).toBe(true) // Cut
    expect(menuItems[4]?.disabled).toBe(true) // Copy
    expect(menuItems[5]?.disabled).toBe(false) // Paste
    expect(menuItems[6]?.disabled).toBe(false) // Select All
    // Focus preserved on textarea!
    expect(document.activeElement).toBe(textarea)

    act(() => {
      menuItems[0]!.click()
    })
    expect(executeContextAction).toHaveBeenCalledWith({
      type: 'replaceMisspelling',
      suggestion: 'the'
    })
    expect(document.body.querySelector('[role="menu"]')).toBeNull()

    // Re-open and click Add to dictionary
    act(() => {
      listener?.(payload)
    })
    const addBtn = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (btn) => btn.textContent?.includes('Add “teh” to dictionary')
    )
    expect(addBtn).toBeDefined()
    act(() => {
      addBtn!.click()
    })
    expect(executeContextAction).toHaveBeenLastCalledWith({
      type: 'addWord',
      word: 'teh'
    })

    textarea.remove()
  })

  it('shows disabled "No suggestions" when misspelledWord has empty dictionarySuggestions', () => {
    const items = buildEditorContextMenuItems(
      {
        x: 10,
        y: 10,
        isEditable: true,
        misspelledWord: 'xqzw',
        dictionarySuggestions: [],
        selectionText: '',
        editFlags: { canCut: false, canCopy: false, canPaste: true, canSelectAll: true }
      },
      { isMac: true, onAction: vi.fn() }
    )

    expect(items[0]?.label).toBe('No suggestions')
    expect(items[0]?.disabled).toBe(true)
    expect(items[1]?.label).toBe('Add “xqzw” to dictionary')
    expect(items[1]?.separatorBefore).toBe(true)
    expect(items[2]?.label).toBe('Cut')
    expect(items[2]?.hint).toBe('⌘X')
    expect(items[2]?.separatorBefore).toBe(true)
  })

  it('shows only Copy for non-editable text selections with platform shortcut hint', () => {
    const onAction = vi.fn()
    const items = buildEditorContextMenuItems(
      {
        x: 10,
        y: 10,
        isEditable: false,
        misspelledWord: '',
        dictionarySuggestions: [],
        selectionText: 'hello world',
        editFlags: { canCut: false, canCopy: true, canPaste: false, canSelectAll: false }
      },
      { isMac: false, onAction }
    )

    expect(items).toHaveLength(1)
    expect(items[0]?.label).toBe('Copy')
    expect(items[0]?.hint).toBe('Ctrl+C')
    expect(items[0]?.disabled).toBe(false)
    items[0]?.onSelect?.()
    expect(onAction).toHaveBeenCalledWith({ type: 'copy' })
  })
})
