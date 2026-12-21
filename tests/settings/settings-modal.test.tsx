// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_VAULT_SETTINGS, type PiLiveState, type PiStatusSnapshot } from '../../src/shared/types'
import SettingsModal from '../../src/renderer/settings/SettingsModal'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flushReact(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

describe('SettingsModal (Workspace & Pi tabs)', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    delete (window as unknown as { piframe?: unknown }).piframe
    vi.restoreAllMocks()
  })

  it('shows Workspace tab by default and Pi tab with install status and live RPC controls', async () => {
    const status: PiStatusSnapshot = {
      install: {
        installed: true,
        binaryPath: '/opt/homebrew/bin/pi',
        configuredPath: null,
        version: '1.10.0',
        source: 'common-path'
      },
      trust: { state: 'approved', detectedPaths: ['.pi/settings.json'], source: 'piframe' }
    }
    const liveState: PiLiveState = {
      sessionId: 'sess-1',
      sessionFile: '/vault/.piframe/sessions/sess-1.jsonl',
      model: {
        provider: 'anthropic',
        id: 'claude-sonnet-4-5',
        name: 'Claude Sonnet 4.5',
        reasoning: true,
        input: ['text', 'image'],
        contextWindow: 200000,
        maxTokens: 8192,
        available: true
      },
      thinkingLevel: 'medium',
      availableThinkingLevels: ['off', 'low', 'medium', 'high'],
      isStreaming: false,
      isCompacting: false,
      steeringMode: 'one-at-a-time',
      followUpMode: 'one-at-a-time',
      autoCompactionEnabled: true,
      pendingMessageCount: 0,
      stats: {
        userMessages: 2,
        assistantMessages: 2,
        toolCalls: 1,
        totalMessages: 5,
        tokens: { input: 1000, output: 200, cacheRead: 0, cacheWrite: 0, total: 1200 },
        cost: 0.0123,
        contextUsage: { tokens: 1200, contextWindow: 200000, percent: 1 }
      }
    }

    const setSteeringMode = vi.fn(async () => ({ ...liveState, steeringMode: 'all' as const }))
    const setVaultTrust = vi.fn(async () => ({
      ...status,
      trust: { ...status.trust, state: 'denied' as const }
    }))

    ;(window as unknown as { piframe: unknown }).piframe = {
      pi: {
        getStatus: vi.fn(async () => status),
        recheckInstall: vi.fn(async () => status),
        setBinaryPath: vi.fn(async () => status),
        pickBinaryPath: vi.fn(async () => null),
        setVaultTrust,
        getLiveState: vi.fn(async () => liveState),
        listModels: vi.fn(async () => [liveState.model]),
        listCommands: vi.fn(async () => [
          { name: 'review', description: 'Review diff', source: 'prompt', scope: 'project' }
        ]),
        setModel: vi.fn(),
        setThinkingLevel: vi.fn(),
        setSteeringMode,
        setFollowUpMode: vi.fn(async () => liveState),
        setAutoCompaction: vi.fn(async () => liveState),
        compact: vi.fn(async () => undefined)
      }
    }

    await act(async () => {
      root.render(
        <SettingsModal
          initialTab="workspace"
          vaultPath="/vault"
          settings={DEFAULT_VAULT_SETTINGS}
          theme="bond"
          activeSessionId="sess-1"
          onThemeChange={vi.fn(async () => undefined)}
          onUpdateSettings={vi.fn(async () => undefined)}
          onClose={vi.fn()}
        />
      )
    })

    expect(document.body.textContent).toContain('Workspace & Appearance')

    const piTabBtn = Array.from(document.body.querySelectorAll('button.settings-modal-tab')).find(
      (b) => b.textContent?.trim() === 'Pi'
    ) as HTMLButtonElement
    expect(piTabBtn).toBeDefined()
    expect(piTabBtn.getAttribute('aria-selected')).toBe('false')

    await act(async () => {
      piTabBtn.click()
    })
    await flushReact()
    expect(piTabBtn.getAttribute('aria-selected')).toBe('true')

    expect(document.body.textContent).toContain('Connected · v1.10.0')
    expect(document.body.textContent).toContain('/opt/homebrew/bin/pi')
    expect(document.body.textContent).toContain('/review (project)')

    const steeringSelect = document.body.querySelector(
      'select[aria-label="Steering mode"]'
    ) as HTMLSelectElement
    expect(steeringSelect.value).toBe('one-at-a-time')
    await act(async () => {
      steeringSelect.value = 'all'
      steeringSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flushReact()
    expect(setSteeringMode).toHaveBeenCalledWith('sess-1', 'all')
  })
})
