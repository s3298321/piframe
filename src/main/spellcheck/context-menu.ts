/**
 * Pure mapping from Electron `context-menu` event parameters to the renderer
 * `EditorContextMenuPayload` plus Main-process action dispatcher.
 */

import type { EditorContextMenuAction, EditorContextMenuPayload } from '../../shared/types'
import type { SpellcheckService } from './service'

export const MAX_DICTIONARY_SUGGESTIONS = 8

export interface ContextMenuParamsLike {
  x: number
  y: number
  isEditable: boolean
  misspelledWord: string
  dictionarySuggestions: string[]
  selectionText: string
  editFlags: {
    canCut: boolean
    canCopy: boolean
    canPaste: boolean
    canSelectAll: boolean
  }
}

export interface EditorContextWebContentsLike {
  isDestroyed(): boolean
  replaceMisspelling(text: string): void
  cut(): void
  copy(): void
  paste(): void
  selectAll(): void
}

export function buildEditorContextMenuPayload(
  params: ContextMenuParamsLike,
  options: { spellcheckEnabled: boolean; zoomFactor?: number }
): EditorContextMenuPayload | null {
  const safeZoom =
    typeof options.zoomFactor === 'number' &&
    Number.isFinite(options.zoomFactor) &&
    options.zoomFactor > 0
      ? options.zoomFactor
      : 1

  const misspelledWord = options.spellcheckEnabled ? params.misspelledWord.trim() : ''
  const dictionarySuggestions =
    misspelledWord.length > 0
      ? params.dictionarySuggestions
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
          .slice(0, MAX_DICTIONARY_SUGGESTIONS)
      : []

  const selectionText = params.selectionText ?? ''
  if (!params.isEditable && misspelledWord.length === 0 && selectionText.trim().length === 0) {
    return null
  }

  return {
    x: Math.round(params.x / safeZoom),
    y: Math.round(params.y / safeZoom),
    isEditable: Boolean(params.isEditable),
    misspelledWord,
    dictionarySuggestions,
    selectionText,
    editFlags: {
      canCut: Boolean(params.editFlags?.canCut),
      canCopy: Boolean(params.editFlags?.canCopy),
      canPaste: Boolean(params.editFlags?.canPaste),
      canSelectAll: Boolean(params.editFlags?.canSelectAll)
    }
  }
}

export function executeEditorContextMenuAction(
  webContents: EditorContextWebContentsLike,
  action: EditorContextMenuAction,
  spellcheckService: Pick<SpellcheckService, 'addWord'>
): void {
  if (webContents.isDestroyed()) return

  switch (action.type) {
    case 'replaceMisspelling':
      webContents.replaceMisspelling(action.suggestion)
      return
    case 'addWord':
      spellcheckService.addWord(action.word)
      return
    case 'cut':
      webContents.cut()
      return
    case 'copy':
      webContents.copy()
      return
    case 'paste':
      webContents.paste()
      return
    case 'selectAll':
      webContents.selectAll()
      return
  }
}
