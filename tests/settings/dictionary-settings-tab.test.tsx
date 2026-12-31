// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpellcheckAddWordResult, SpellcheckState } from '../../src/shared/types'
import DictionarySettingsTab from '../../src/renderer/settings/DictionarySettingsTab'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flushReact(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function setNativeInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('DictionarySettingsTab', () => {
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

  it('loads spellcheck state, toggles spellcheck, adds valid word, filters, removes word, and reflects live onChanged events', async () => {
    let state: SpellcheckState = { enabled: true, words: ['PostgreSQL'] }
    let onChangedCb: ((next: SpellcheckState) => void) | null = null

    const setEnabled = vi.fn(async (enabled: boolean) => {
      state = { ...state, enabled }
      return state
    })
    const addWord = vi.fn(async (raw: string): Promise<SpellcheckAddWordResult> => {
      const word = raw.trim()
      state = { ...state, words: [...state.words, word].sort((a, b) => a.localeCompare(b)) }
      return { ok: true, added: true, word, state }
    })
    const removeWord = vi.fn(async (word: string) => {
      state = { ...state, words: state.words.filter((w) => w !== word) }
      return state
    })

    ;(window as unknown as { piframe: unknown }).piframe = {
      spellcheck: {
        getState: vi.fn(async () => state),
        setEnabled,
        addWord,
        removeWord,
        onChanged: (cb: (next: SpellcheckState) => void) => {
          onChangedCb = cb
          return () => {
            onChangedCb = null
          }
        }
      }
    }

    await act(async () => {
      root.render(<DictionarySettingsTab />)
    })
    await flushReact()

    expect(host.textContent).toContain('Dictionary')
    expect(host.textContent).toContain('1 word')
    expect(host.textContent).toContain('PostgreSQL')

    // Toggle spellcheck switch
    const toggle = host.querySelector<HTMLButtonElement>('[role="switch"]')
    expect(toggle).not.toBeNull()
    expect(toggle?.getAttribute('aria-checked')).toBe('true')
    await act(async () => {
      toggle!.click()
    })
    await flushReact()
    expect(setEnabled).toHaveBeenCalledWith(false)
    expect(toggle?.getAttribute('aria-checked')).toBe('false')

    // Add a valid word
    const addInput = host.querySelector<HTMLInputElement>('input[placeholder="Add a word…"]')
    const form = addInput?.closest('form')
    expect(addInput).not.toBeNull()
    expect(form).not.toBeNull()
    await act(async () => {
      setNativeInputValue(addInput!, 'piframe')
    })
    await act(async () => {
      form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushReact()
    expect(addWord).toHaveBeenCalledWith('piframe')
    expect(addInput!.value).toBe('')
    expect(host.textContent).toContain('2 words')
    expect(host.textContent).toContain('piframe')

    // Filter words
    const filterInput = host.querySelector<HTMLInputElement>('input[placeholder="Filter words…"]')
    expect(filterInput).not.toBeNull()
    await act(async () => {
      setNativeInputValue(filterInput!, 'post')
    })
    expect(host.textContent).toContain('PostgreSQL')
    expect(host.textContent).not.toContain('Remove piframe')

    // Clear filter and remove PostgreSQL
    await act(async () => {
      setNativeInputValue(filterInput!, '')
    })
    const removeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Remove PostgreSQL"]')
    expect(removeBtn).not.toBeNull()
    await act(async () => {
      removeBtn!.click()
    })
    await flushReact()
    expect(removeWord).toHaveBeenCalledWith('PostgreSQL')
    expect(host.textContent).not.toContain('PostgreSQL')

    // Live broadcast update from another window or right-click
    await act(async () => {
      onChangedCb?.({ enabled: true, words: ['piframe', 'TypeScript'] })
    })
    expect(host.textContent).toContain('TypeScript')
    expect(host.textContent).toContain('2 words')
  })

  it('shows inline validation error for invalid words and duplicate feedback for existing words', async () => {
    const state: SpellcheckState = { enabled: true, words: ['piframe'] }
    ;(window as unknown as { piframe: unknown }).piframe = {
      spellcheck: {
        getState: vi.fn(async () => state),
        setEnabled: vi.fn(async () => state),
        addWord: vi.fn(async (raw: string): Promise<SpellcheckAddWordResult> => {
          if (raw.trim().includes(' ')) {
            return {
              ok: false,
              added: false,
              error: 'Enter a single word without spaces.',
              state
            }
          }
          return { ok: true, added: false, word: raw.trim(), state }
        }),
        removeWord: vi.fn(async () => state),
        onChanged: vi.fn(() => () => {})
      }
    }

    await act(async () => {
      root.render(<DictionarySettingsTab />)
    })
    await flushReact()

    const addInput = host.querySelector<HTMLInputElement>('input[placeholder="Add a word…"]')!
    const form = addInput.closest('form')!

    await act(async () => {
      setNativeInputValue(addInput, 'two words')
    })
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushReact()
    expect(host.textContent).toContain('Enter a single word without spaces.')

    await act(async () => {
      setNativeInputValue(addInput, 'piframe')
    })
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushReact()
    expect(host.textContent).toContain('“piframe” is already in your dictionary.')
  })

  it('renders cleanly when window.piframe.spellcheck is unavailable', async () => {
    await act(async () => {
      root.render(<DictionarySettingsTab />)
    })
    await flushReact()
    expect(host.textContent).toContain('Dictionary')
    expect(host.textContent).toContain('No custom words added yet')
  })

  it('does not let a slow initial getState() overwrite a newer onChanged broadcast', async () => {
    let resolveInitial!: (state: SpellcheckState) => void
    const initialPromise = new Promise<SpellcheckState>((resolve) => {
      resolveInitial = resolve
    })
    let onChangedCb: ((next: SpellcheckState) => void) | null = null

    ;(window as unknown as { piframe: unknown }).piframe = {
      spellcheck: {
        getState: vi.fn(() => initialPromise),
        setEnabled: vi.fn(async () => ({ enabled: true, words: [] })),
        addWord: vi.fn(),
        removeWord: vi.fn(),
        onChanged: (cb: (next: SpellcheckState) => void) => {
          onChangedCb = cb
          return () => {
            onChangedCb = null
          }
        }
      }
    }

    await act(async () => {
      root.render(<DictionarySettingsTab />)
    })

    // A live right-click add arrives BEFORE the initial getState() resolves
    await act(async () => {
      onChangedCb?.({ enabled: true, words: ['liveWord'] })
    })
    expect(host.textContent).toContain('liveWord')

    // Stale getState() resolves afterwards — must NOT overwrite liveWord
    await act(async () => {
      resolveInitial({ enabled: true, words: [] })
      await flushReact()
    })
    expect(host.textContent).toContain('liveWord')
  })
})
