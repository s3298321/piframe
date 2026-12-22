// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThemeState, VaultInfo, VaultState } from '../../src/shared/types'
import { App } from '../../src/renderer/App'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const DEFAULT_THEME: ThemeState = {
  theme: 'bond',
  effectiveAppearance: 'dark',
  reducedTransparency: false
}

const RECENT_VAULTS: VaultInfo[] = [
  {
    name: 'research-notes',
    path: '/Users/tester/vaults/research-notes',
    lastOpenedAt: 1700000000000
  }
]

async function flushReact(ms = 0): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

describe('Welcome window vault selection loader', () => {
  let container: HTMLDivElement
  let root: Root
  let openVaultMock: ReturnType<typeof vi.fn<(vaultPath: string) => Promise<VaultState>>>
  let pickFolderMock: ReturnType<typeof vi.fn<() => Promise<string | null>>>

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    openVaultMock = vi.fn<(vaultPath: string) => Promise<VaultState>>()
    pickFolderMock = vi.fn<() => Promise<string | null>>()
    ;(window as unknown as { piframe: unknown }).piframe = {
      app: {
        getTheme: vi.fn(async () => DEFAULT_THEME),
        setTheme: vi.fn(async () => DEFAULT_THEME),
        onThemeChanged: vi.fn(() => () => {}),
        windowReady: vi.fn()
      },
      vault: {
        getState: vi.fn(async () => null),
        getRecent: vi.fn(async () => RECENT_VAULTS),
        removeRecent: vi.fn(async () => []),
        pickFolder: pickFolderMock,
        open: openVaultMock
      },
      extensions: {
        list: vi.fn(async () => [])
      }
    }
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    delete (window as unknown as { piframe?: unknown }).piframe
  })

  it('shows a loader in the welcome window immediately when a recent vault is clicked', async () => {
    let resolveOpen!: (state: VaultState) => void
    openVaultMock.mockImplementation(
      () =>
        new Promise<VaultState>((resolve) => {
          resolveOpen = resolve
        })
    )

    act(() => {
      root.render(<App />)
    })
    await flushReact()

    const row = container.querySelector<HTMLButtonElement>('.welcome-recent-row')
    expect(row).not.toBeNull()

    await act(async () => {
      row!.click()
      await Promise.resolve()
    })

    // Loader appears immediately before vault.open resolves.
    expect(container.querySelector('.welcome-loading')).not.toBeNull()
    expect(container.querySelector('.welcome-loader-spinner')).not.toBeNull()
    expect(container.textContent).toContain('Opening research-notes…')

    // After the paint yield, vault.open is invoked with the selected vault path.
    await flushReact(60)
    expect(openVaultMock).toHaveBeenCalledTimes(1)
    expect(openVaultMock).toHaveBeenCalledWith('/Users/tester/vaults/research-notes')

    // Loader stays visible while vault.open is in flight.
    expect(container.querySelector('.welcome-loading')).not.toBeNull()

    // Keep the pending promise clean on teardown.
    void resolveOpen
  })

  it('returns to the welcome screen with an error banner if opening the vault fails', async () => {
    openVaultMock.mockRejectedValue(new Error('Vault directory does not exist'))

    act(() => {
      root.render(<App />)
    })
    await flushReact()

    const row = container.querySelector<HTMLButtonElement>('.welcome-recent-row')
    expect(row).not.toBeNull()

    await act(async () => {
      row!.click()
      await Promise.resolve()
    })

    expect(container.querySelector('.welcome-loading')).not.toBeNull()

    await flushReact(80)

    expect(container.querySelector('.welcome-loading')).toBeNull()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Vault directory does not exist'
    )
    expect(container.querySelector('.welcome-recent-row')).not.toBeNull()
  })

  it('shows the loader after selecting a folder via Open Vault Folder', async () => {
    pickFolderMock.mockResolvedValue('/Users/tester/vaults/fresh-vault')
    openVaultMock.mockImplementation(() => new Promise<VaultState>(() => {}))

    act(() => {
      root.render(<App />)
    })
    await flushReact()

    const openBtn = container.querySelector<HTMLButtonElement>('.welcome-primary')
    expect(openBtn).not.toBeNull()

    await act(async () => {
      openBtn!.click()
      await Promise.resolve()
    })
    await flushReact(60)

    expect(pickFolderMock).toHaveBeenCalledTimes(1)
    expect(openVaultMock).toHaveBeenCalledWith('/Users/tester/vaults/fresh-vault')
    expect(container.querySelector('.welcome-loading')).not.toBeNull()
    expect(container.textContent).toContain('Opening fresh-vault…')
  })
})
