import { describe, expect, it, vi } from 'vitest'
import {
  MAX_DICTIONARY_SUGGESTIONS,
  buildEditorContextMenuPayload,
  executeEditorContextMenuAction,
  type EditorContextWebContentsLike
} from '../../src/main/spellcheck'

function makeParams(overrides: Partial<Parameters<typeof buildEditorContextMenuPayload>[0]> = {}) {
  return {
    x: 120,
    y: 240,
    isEditable: false,
    misspelledWord: '',
    dictionarySuggestions: [] as string[],
    selectionText: '',
    editFlags: {
      canCut: false,
      canCopy: false,
      canPaste: false,
      canSelectAll: false
    },
    ...overrides
  }
}

describe('buildEditorContextMenuPayload', () => {
  it('returns null for non-editable target with no misspelling and empty or whitespace selection', () => {
    expect(buildEditorContextMenuPayload(makeParams(), { spellcheckEnabled: true })).toBeNull()
    expect(
      buildEditorContextMenuPayload(makeParams({ selectionText: '   \n\t  ' }), {
        spellcheckEnabled: true
      })
    ).toBeNull()
  })

  it('returns Copy-eligible payload for read-only text selection', () => {
    const payload = buildEditorContextMenuPayload(
      makeParams({
        selectionText: 'selected prose',
        editFlags: { canCut: false, canCopy: true, canPaste: false, canSelectAll: false }
      }),
      { spellcheckEnabled: true }
    )
    expect(payload).toEqual({
      x: 120,
      y: 240,
      isEditable: false,
      misspelledWord: '',
      dictionarySuggestions: [],
      selectionText: 'selected prose',
      editFlags: { canCut: false, canCopy: true, canPaste: false, canSelectAll: false }
    })
  })

  it('returns editable misspelled payload capped at 8 non-empty suggestions', () => {
    const payload = buildEditorContextMenuPayload(
      makeParams({
        isEditable: true,
        misspelledWord: '  teh  ',
        dictionarySuggestions: [
          'the',
          '',
          '   ',
          'tea',
          'ten',
          'meh',
          'tech',
          'tie',
          'toe',
          'ton',
          'extra-nine',
          'extra-ten'
        ],
        editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true }
      }),
      { spellcheckEnabled: true }
    )
    expect(MAX_DICTIONARY_SUGGESTIONS).toBe(8)
    expect(payload?.misspelledWord).toBe('teh')
    expect(payload?.dictionarySuggestions).toEqual([
      'the',
      'tea',
      'ten',
      'meh',
      'tech',
      'tie',
      'toe',
      'ton'
    ])
  })

  it('suppresses misspelledWord and suggestions when spellcheckEnabled is false', () => {
    const payload = buildEditorContextMenuPayload(
      makeParams({
        isEditable: true,
        misspelledWord: 'teh',
        dictionarySuggestions: ['the', 'tea'],
        editFlags: { canCut: false, canCopy: false, canPaste: true, canSelectAll: true }
      }),
      { spellcheckEnabled: false }
    )
    expect(payload).not.toBeNull()
    expect(payload?.misspelledWord).toBe('')
    expect(payload?.dictionarySuggestions).toEqual([])
    expect(payload?.isEditable).toBe(true)
  })

  it('scales DIP coordinates by zoomFactor and guards against non-positive or non-finite zoomFactor', () => {
    const scaled = buildEditorContextMenuPayload(
      makeParams({ x: 240, y: 120, isEditable: true }),
      { spellcheckEnabled: true, zoomFactor: 1.5 }
    )
    expect(scaled?.x).toBe(160)
    expect(scaled?.y).toBe(80)

    const zeroZoom = buildEditorContextMenuPayload(
      makeParams({ x: 240, y: 120, isEditable: true }),
      { spellcheckEnabled: true, zoomFactor: 0 }
    )
    expect(zeroZoom?.x).toBe(240)
    expect(zeroZoom?.y).toBe(120)

    const nanZoom = buildEditorContextMenuPayload(
      makeParams({ x: 240, y: 120, isEditable: true }),
      { spellcheckEnabled: true, zoomFactor: Number.NaN }
    )
    expect(nanZoom?.x).toBe(240)
    expect(nanZoom?.y).toBe(120)
  })
})

describe('executeEditorContextMenuAction', () => {
  function createMockWebContents(destroyed = false): EditorContextWebContentsLike {
    return {
      isDestroyed: vi.fn(() => destroyed),
      replaceMisspelling: vi.fn(),
      cut: vi.fn(),
      copy: vi.fn(),
      paste: vi.fn(),
      selectAll: vi.fn()
    }
  }

  it('dispatches replaceMisspelling, cut, copy, paste, and selectAll to webContents', () => {
    const wc = createMockWebContents(false)
    const service = { addWord: vi.fn() }

    executeEditorContextMenuAction(wc, { type: 'replaceMisspelling', suggestion: 'the' }, service)
    executeEditorContextMenuAction(wc, { type: 'cut' }, service)
    executeEditorContextMenuAction(wc, { type: 'copy' }, service)
    executeEditorContextMenuAction(wc, { type: 'paste' }, service)
    executeEditorContextMenuAction(wc, { type: 'selectAll' }, service)

    expect(wc.replaceMisspelling).toHaveBeenCalledWith('the')
    expect(wc.cut).toHaveBeenCalledTimes(1)
    expect(wc.copy).toHaveBeenCalledTimes(1)
    expect(wc.paste).toHaveBeenCalledTimes(1)
    expect(wc.selectAll).toHaveBeenCalledTimes(1)
    expect(service.addWord).not.toHaveBeenCalled()
  })

  it('calls spellcheckService.addWord WITHOUT calling webContents.replaceMisspelling', () => {
    const wc = createMockWebContents(false)
    const service = { addWord: vi.fn() }

    executeEditorContextMenuAction(wc, { type: 'addWord', word: 'piframe' }, service)

    expect(service.addWord).toHaveBeenCalledWith('piframe')
    expect(wc.replaceMisspelling).not.toHaveBeenCalled()
  })

  it('is a safe no-op when webContents.isDestroyed() is true', () => {
    const wc = createMockWebContents(true)
    const service = { addWord: vi.fn() }

    executeEditorContextMenuAction(wc, { type: 'replaceMisspelling', suggestion: 'the' }, service)
    executeEditorContextMenuAction(wc, { type: 'addWord', word: 'piframe' }, service)
    executeEditorContextMenuAction(wc, { type: 'copy' }, service)

    expect(wc.replaceMisspelling).not.toHaveBeenCalled()
    expect(wc.copy).not.toHaveBeenCalled()
    expect(service.addWord).not.toHaveBeenCalled()
  })
})
