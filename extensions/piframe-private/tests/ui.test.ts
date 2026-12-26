// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import mountPrompt from '../src/renderer/prompt'
import mountSettings from '../src/renderer/settings'
import type {
  FileLayerPromptContext,
  PrivateActionRpcResult,
  PrivateRpcStatus,
  SettingsTabExtensionContext
} from '../src/shared/types'

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('piframe-private renderer UI', () => {
  let host: HTMLDivElement

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(() => {
    host.remove()
  })

  it('detects modal vs workspace container and cleans up injected styles on unmount in prompt.ts', async () => {
    const call = vi.fn(async (): Promise<PrivateActionRpcResult> => ({ ok: true }))
    const onComplete = vi.fn()
    const theme = {
      theme: 'bond' as const,
      effectiveAppearance: 'dark' as const,
      reducedTransparency: false
    }
    const baseCtx: FileLayerPromptContext = {
      kind: 'fileLayerPrompt',
      extensionId: 'piframe-private',
      vaultPath: '/vault',
      mode: 'setup',
      theme,
      rpc: { call: call as FileLayerPromptContext['rpc']['call'] },
      onComplete
    }

    // 1. Workspace mount (not inside modal)
    const wsContainer = document.createElement('div')
    wsContainer.className = 'file-layer-prompt-workspace'
    host.appendChild(wsContainer)
    const cleanupWs = mountPrompt(wsContainer, baseCtx)

    expect(document.getElementById('piframe-private-prompt-style')).not.toBeNull()
    const wsCard = wsContainer.querySelector('.pf-priv-card')!
    expect(wsCard.classList.contains('pf-priv-card--modal')).toBe(false)
    expect(wsContainer.querySelectorAll('.pf-password')).toHaveLength(2)
    expect(wsContainer.querySelector('.pf-banner--warn')).not.toBeNull()

    // 2. Concurrent modal mount inside .pf-dialog--flush
    const modal = document.createElement('div')
    modal.className = 'pf-dialog pf-dialog--flush'
    const modalContainer = document.createElement('div')
    modal.appendChild(modalContainer)
    host.appendChild(modal)

    const cleanupModal = mountPrompt(modalContainer, {
      ...baseCtx,
      mode: 'unlock',
      targetPath: 'notes/secret.md',
      onCancel: vi.fn()
    })

    expect(document.querySelectorAll('#piframe-private-prompt-style')).toHaveLength(1)
    expect(modalContainer.querySelector('.pf-priv-card')?.classList.contains('pf-priv-card--modal')).toBe(
      true
    )

    // Unmount first -> style still present while second is mounted
    cleanupWs()
    expect(document.getElementById('piframe-private-prompt-style')).not.toBeNull()

    // Submit empty password -> shows error banner
    modalContainer.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    expect(modalContainer.querySelector('.pf-banner--err')?.textContent).toContain('enter a password')

    // Submit valid password -> calls private.unlock and onComplete
    const pwInput = modalContainer.querySelector<HTMLInputElement>('.pf-password input')!
    pwInput.value = 'secret123'
    modalContainer.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushMicrotasks()
    expect(call).toHaveBeenCalledWith('private.unlock', { password: 'secret123' })
    expect(onComplete).toHaveBeenCalledTimes(1)

    // Unmount second -> style element cleanly removed
    cleanupModal()
    expect(document.getElementById('piframe-private-prompt-style')).toBeNull()
  })

  it('renders native @piframe/ui settings layout and cleans up styles on unmount in settings.ts', async () => {
    const status: PrivateRpcStatus = {
      vaultPath: '/vault',
      initialized: true,
      locked: false,
      protectedFileCount: 3,
      algorithmSummary: 'ML-KEM-1024 + AES-256-GCM'
    }
    const call = vi.fn(async (method: string) => {
      if (method === 'private.getStatus') return status
      if (method === 'private.lock') return { ok: true, status: { ...status, locked: true } }
      return { ok: true, status }
    })

    const ctx: SettingsTabExtensionContext = {
      kind: 'settingsTab',
      extensionId: 'piframe-private',
      tabId: 'private-files',
      tabKey: 'ext:piframe-private:private-files',
      vaultPath: '/vault',
      projectTrusted: true,
      theme: {
        theme: 'bond',
        effectiveAppearance: 'dark',
        reducedTransparency: false
      },
      rpc: { call: call as SettingsTabExtensionContext['rpc']['call'] },
      onClose: vi.fn()
    }

    const cleanup = mountSettings(host, ctx)
    expect(document.getElementById('piframe-private-settings-style')).not.toBeNull()
    expect(host.querySelector('.pf-loading')).not.toBeNull()

    await flushMicrotasks()

    expect(host.querySelector('.pf-settings-stack')).not.toBeNull()
    expect(host.querySelector('.pf-settings-header')).not.toBeNull()
    expect(host.querySelectorAll('.pf-settings-section').length).toBeGreaterThanOrEqual(2)
    expect(host.querySelector('.pf-badge--ok')?.textContent).toBe('Unlocked')
    expect(host.querySelectorAll('.pf-password')).toHaveLength(3)

    // Click Lock -> transitions to Locked badge (.pf-badge--warn) and shows Unlock card
    const lockBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button.pf-btn')).find(
      (b) => b.textContent?.includes('Lock Private Files Now')
    )!
    lockBtn.click()
    await flushMicrotasks()

    expect(host.querySelector('.pf-badge--warn')?.textContent).toBe('Locked')
    expect(host.textContent).toContain('Unlock Vault')

    cleanup()
    expect(document.getElementById('piframe-private-settings-style')).toBeNull()
  })
})
