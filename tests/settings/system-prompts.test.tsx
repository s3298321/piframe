// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_CHAT_SYSTEM_PROMPT,
  DEFAULT_SYSTEM_PROMPTS,
  DEFAULT_TITLE_SYSTEM_PROMPT,
  DEFAULT_VOICE_SYSTEM_PROMPT
} from '../../src/shared/prompts'
import { DEFAULT_VAULT_SETTINGS, type VaultSettings } from '../../src/shared/types'
import SettingsModal from '../../src/renderer/settings/SettingsModal'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function setTextareaValue(textarea: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  setter?.call(textarea, value)
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
  textarea.dispatchEvent(new Event('change', { bubbles: true }))
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('SettingsModal System Prompts UI', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    ;(window as unknown as { piframe: unknown }).piframe = {
      pi: {
        listProviders: vi.fn(async () => []),
        listModels: vi.fn(async () => []),
        onEvent: vi.fn(() => () => {})
      },
      voice: {
        listProviders: vi.fn(async () => [])
      },
      plugins: {
        list: vi.fn(async () => []),
        reload: vi.fn(async () => [])
      }
    }
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    document.body.innerHTML = ''
    delete (window as unknown as { piframe?: unknown }).piframe
  })

  it('renders opencourse-style disclosures, validates, restores default, discards, and saves prompts', async () => {
    let settings: VaultSettings = {
      ...DEFAULT_VAULT_SETTINGS,
      systemPrompts: { ...DEFAULT_SYSTEM_PROMPTS }
    }
    const onUpdateSettings = vi.fn(async (patch: Partial<VaultSettings>) => {
      settings = { ...settings, ...patch }
      renderModal()
    })

    const renderModal = (): void => {
      root.render(
        <SettingsModal
          initialTab="prompts"
          vaultPath="/tmp/vault"
          settings={settings}
          theme="bond"
          onThemeChange={async () => {}}
          onUpdateSettings={onUpdateSettings}
          onProvidersChanged={() => {}}
          onClose={() => {}}
        />
      )
    }

    await act(async () => {
      renderModal()
    })
    await flush()

    const toggles = Array.from(
      document.querySelectorAll<HTMLButtonElement>('.settings-disclosure-toggle')
    )
    expect(toggles.map((btn) => btn.textContent?.trim())).toEqual([
      'Chat instructions',
      'Voice mode instructions',
      'Tab title generation'
    ])
    // First disclosure expanded by default, others collapsed (matches opencourse).
    expect(toggles[0]?.getAttribute('aria-expanded')).toBe('true')
    expect(toggles[1]?.getAttribute('aria-expanded')).toBe('false')
    expect(toggles[2]?.getAttribute('aria-expanded')).toBe('false')

    // Expand voice disclosure.
    await act(async () => {
      toggles[1]?.click()
    })
    expect(toggles[1]?.getAttribute('aria-expanded')).toBe('true')

    const chatArea = document.querySelector<HTMLTextAreaElement>('textarea[data-system-prompt="chat"]')!
    const voiceArea = document.querySelector<HTMLTextAreaElement>('textarea[data-system-prompt="voice"]')!
    const titleArea = document.querySelector<HTMLTextAreaElement>('textarea[data-system-prompt="title"]')!
    expect(chatArea.value).toBe(DEFAULT_CHAT_SYSTEM_PROMPT)
    expect(voiceArea.value).toBe(DEFAULT_VOICE_SYSTEM_PROMPT)
    expect(titleArea.value).toBe(DEFAULT_TITLE_SYSTEM_PROMPT)

    const saveBtn = document.querySelector<HTMLButtonElement>('.settings-save-prompts')!
    expect(saveBtn.disabled).toBe(true)

    // Blank prompt shows validation error and keeps Save disabled.
    await act(async () => {
      setTextareaValue(chatArea, '   ')
    })
    expect(saveBtn.disabled).toBe(true)
    expect(document.body.textContent).toContain('Each prompt needs text. Use Restore default to reset a prompt.')

    // Restore default resets chat prompt back to DEFAULT_CHAT_SYSTEM_PROMPT.
    const restoreButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).filter(
      (btn) => btn.textContent?.trim() === 'Restore default'
    )
    await act(async () => {
      restoreButtons[0]?.click()
    })
    expect(chatArea.value).toBe(DEFAULT_CHAT_SYSTEM_PROMPT)
    expect(saveBtn.disabled).toBe(true)

    // Edit voice prompt and discard changes.
    await act(async () => {
      setTextareaValue(voiceArea, 'Temporary voice edit')
    })
    expect(saveBtn.disabled).toBe(false)
    const discardBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.trim() === 'Discard changes'
    )!
    await act(async () => {
      discardBtn.click()
    })
    expect(voiceArea.value).toBe(DEFAULT_VOICE_SYSTEM_PROMPT)
    expect(saveBtn.disabled).toBe(true)

    // Edit chat & title prompts and save.
    await act(async () => {
      setTextareaValue(chatArea, '  Custom chat prompt  ')
      setTextareaValue(titleArea, 'Custom title prompt')
    })
    await act(async () => {
      saveBtn.click()
    })
    await flush()

    expect(onUpdateSettings).toHaveBeenCalledWith({
      systemPrompts: {
        chat: 'Custom chat prompt',
        voice: DEFAULT_VOICE_SYSTEM_PROMPT,
        title: 'Custom title prompt'
      }
    })
    expect(chatArea.value).toBe('Custom chat prompt')
    expect(saveBtn.disabled).toBe(true)
    expect(document.querySelector('[role="status"]')?.textContent).toBe('System prompts saved.')
  })

  it('shows empty-state card when no vault is open', async () => {
    await act(async () => {
      root.render(
        <SettingsModal
          initialTab="prompts"
          vaultPath={null}
          settings={null}
          theme="bond"
          onThemeChange={async () => {}}
          onUpdateSettings={async () => {}}
          onProvidersChanged={() => {}}
          onClose={() => {}}
        />
      )
    })
    await flush()

    expect(document.body.textContent).toContain('Open a vault to configure system prompts.')
  })
})
