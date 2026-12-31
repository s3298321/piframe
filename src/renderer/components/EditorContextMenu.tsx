import { useCallback, useEffect, useMemo, useState, type JSX } from 'react'
import type { EditorContextMenuAction, EditorContextMenuPayload } from '@shared/types'
import { ContextMenu, type MenuItem } from './Menu'

function detectMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false
  return /mac/i.test(navigator.platform || navigator.userAgent || '')
}

export interface BuildEditorContextMenuItemsOptions {
  isMac: boolean
  onAction: (action: EditorContextMenuAction) => void
}

export function buildEditorContextMenuItems(
  payload: EditorContextMenuPayload,
  options: BuildEditorContextMenuItemsOptions
): MenuItem[] {
  const { isMac, onAction } = options
  const mod = isMac ? '⌘' : 'Ctrl+'
  const items: MenuItem[] = []
  const hasMisspelling = payload.misspelledWord.length > 0

  if (hasMisspelling) {
    if (payload.dictionarySuggestions.length > 0) {
      for (let i = 0; i < payload.dictionarySuggestions.length; i += 1) {
        const suggestion = payload.dictionarySuggestions[i]!
        items.push({
          id: `suggestion-${i}-${suggestion}`,
          label: suggestion,
          className: 'editor-context-menu-suggestion',
          onSelect: () => onAction({ type: 'replaceMisspelling', suggestion })
        })
      }
    } else {
      items.push({
        id: 'no-suggestions',
        label: 'No suggestions',
        disabled: true
      })
    }

    items.push({
      id: 'add-to-dictionary',
      label: `Add “${payload.misspelledWord}” to dictionary`,
      separatorBefore: true,
      onSelect: () => onAction({ type: 'addWord', word: payload.misspelledWord })
    })
  }

  if (payload.isEditable) {
    items.push(
      {
        id: 'edit-cut',
        label: 'Cut',
        hint: `${mod}X`,
        disabled: !payload.editFlags.canCut,
        separatorBefore: hasMisspelling,
        onSelect: () => onAction({ type: 'cut' })
      },
      {
        id: 'edit-copy',
        label: 'Copy',
        hint: `${mod}C`,
        disabled: !payload.editFlags.canCopy,
        onSelect: () => onAction({ type: 'copy' })
      },
      {
        id: 'edit-paste',
        label: 'Paste',
        hint: `${mod}V`,
        disabled: !payload.editFlags.canPaste,
        onSelect: () => onAction({ type: 'paste' })
      },
      {
        id: 'edit-select-all',
        label: 'Select All',
        hint: `${mod}A`,
        disabled: !payload.editFlags.canSelectAll,
        separatorBefore: true,
        onSelect: () => onAction({ type: 'selectAll' })
      }
    )
  } else if (payload.selectionText.trim().length > 0) {
    items.push({
      id: 'edit-copy',
      label: 'Copy',
      hint: `${mod}C`,
      disabled: !payload.editFlags.canCopy,
      separatorBefore: hasMisspelling,
      onSelect: () => onAction({ type: 'copy' })
    })
  }

  return items
}

export default function EditorContextMenu(): JSX.Element | null {
  const [payload, setPayload] = useState<EditorContextMenuPayload | null>(null)
  const isMac = useMemo(() => detectMacPlatform(), [])

  useEffect(() => {
    const subscribe = window.piframe?.spellcheck?.onContextMenu
    if (typeof subscribe !== 'function') return undefined
    return subscribe((next) => {
      setPayload(next)
    })
  }, [])

  const close = useCallback((): void => {
    setPayload(null)
  }, [])

  const handleAction = useCallback((action: EditorContextMenuAction): void => {
    const exec = window.piframe?.spellcheck?.executeContextAction
    if (typeof exec === 'function') {
      void exec(action)
    }
  }, [])

  const items = useMemo<MenuItem[]>(() => {
    if (!payload) return []
    return buildEditorContextMenuItems(payload, { isMac, onAction: handleAction })
  }, [payload, isMac, handleAction])

  return (
    <ContextMenu
      preserveFocus
      point={payload && items.length > 0 ? { x: payload.x, y: payload.y } : null}
      items={items}
      onClose={close}
    />
  )
}
