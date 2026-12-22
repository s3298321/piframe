// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_VAULT_SETTINGS,
  type PiEnvironmentInfo,
  type PiProviderInfo
} from '../../src/shared/types'
import SettingsModal from '../../src/renderer/settings/SettingsModal'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flushReact(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

describe('SettingsModal (Providers, Extensions, Appearance & About tabs)', () => {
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

  it('renders Providers, Extensions, and About tabs with Pi SDK & piframe info', async () => {
    const env: PiEnvironmentInfo = {
      agentDir: '/Users/dev/.pi/agent',
      sdkVersion: '1.10.0',
      trust: { state: 'approved', detectedPaths: ['.pi/settings.json'], source: 'pi-trust-store' },
      loadedExtensionCount: 1,
      loadedSkillCount: 2,
      loadedPromptCount: 1,
      diagnostics: []
    }
    const providers: PiProviderInfo[] = [
      {
        id: 'anthropic',
        name: 'Anthropic',
        configured: true,
        authSource: 'stored',
        usingOAuth: false,
        supportsOAuth: true,
        supportsApiKey: true,
        isSubscription: false,
        isCustom: false
      }
    ]
    let currentEnv: PiEnvironmentInfo = { ...env }
    const setVaultTrust = vi.fn(async (decision: 'approved' | 'denied' | null) => {
      currentEnv = {
        ...currentEnv,
        trust: {
          ...currentEnv.trust,
          state: decision === 'approved' ? 'approved' : decision === 'denied' ? 'denied' : 'pending'
        }
      }
      return currentEnv
    })
    const installPackage = vi.fn(async () => [])

    ;(window as unknown as { piframe: unknown }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => currentEnv),
        setVaultTrust,
        reloadResources: vi.fn(async () => currentEnv),
        listProviders: vi.fn(async () => providers),
        setApiKey: vi.fn(),
        logoutProvider: vi.fn(),
        startOAuthLogin: vi.fn(),
        submitOAuthCode: vi.fn(),
        cancelOAuthFlow: vi.fn(),
        onAuthFlowEvent: vi.fn(() => () => {}),
        listCustomProviders: vi.fn(async () => []),
        saveCustomProvider: vi.fn(),
        deleteCustomProvider: vi.fn(),
        discoverEndpointModels: vi.fn(async () => []),
        listPackages: vi.fn(async () => [
          {
            source: '../extensions/vault-ask',
            scope: 'project' as const,
            filtered: false,
            installedPath: '/Users/dev/extensions/vault-ask',
            resolvedPath: '/Users/dev/extensions/vault-ask',
            version: '0.2.0'
          },
          {
            source: 'npm:pi-md',
            scope: 'user' as const,
            filtered: false,
            installedPath: '/Users/dev/.pi/agent/npm/node_modules/pi-md',
            version: '1.0.0'
          }
        ]),
        installPackage,
        removePackage: vi.fn(async () => []),
        updatePackages: vi.fn(async () => []),
        onPackageProgress: vi.fn(() => () => {}),
        listCommands: vi.fn(async () => [])
      },
      extensions: {
        list: vi.fn(async () => [
          {
            id: 'vault-ask',
            name: 'vault-ask',
            description: 'Interactive questions tool for this vault',
            version: '0.2.0',
            scope: 'project',
            source: '../extensions/vault-ask',
            rootDir: '/Users/dev/extensions/vault-ask',
            hasPiExtension: true,
            hasPiframeManifest: true,
            hasBackend: false,
            fileHandlers: [],
            workspaces: [],
            chatBlocks: [],
            settingsTabs: []
          },
          {
            id: 'pi-md',
            name: 'pi-md',
            description: 'Enhanced Markdown viewer and editor',
            version: '1.0.0',
            scope: 'user',
            source: 'npm:pi-md',
            rootDir: '/Users/dev/.pi/agent/extensions/pi-md',
            hasPiExtension: true,
            hasPiframeManifest: true,
            hasBackend: false,
            fileHandlers: [
              {
                extensionId: 'pi-md',
                id: 'md',
                label: 'Markdown',
                extensions: ['.md'],
                entryUrl: 'piframe-ext://pi-md/ui.mjs?v=1'
              },
              {
                extensionId: 'pi-md',
                id: 'plain',
                label: 'Plain',
                extensions: [],
                extensionless: true,
                entryUrl: 'piframe-ext://pi-md/plain.mjs?v=1'
              }
            ],
            workspaces: [],
            chatBlocks: [],
            settingsTabs: []
          }
        ])
      },
      app: {
        openExternal: vi.fn(async () => undefined)
      }
    }

    const onUpdateSettings = vi.fn(async () => undefined)

    await act(async () => {
      root.render(
        <SettingsModal
          initialTab="providers"
          vaultPath="/vault"
          settings={DEFAULT_VAULT_SETTINGS}
          theme="bond"
          onThemeChange={vi.fn(async () => undefined)}
          onUpdateSettings={onUpdateSettings}
          onClose={vi.fn()}
        />
      )
    })
    await flushReact()

    expect(document.body.textContent).toContain('Anthropic')
    expect(document.body.textContent).toContain('/Users/dev/.pi/agent')
    // Anthropic supports both OAuth and API key -> rendered as 2 separate cards
    const anthropicCards = Array.from(document.body.querySelectorAll('.settings-card')).filter((c) =>
      c.textContent?.includes('Anthropic')
    )
    expect(anthropicCards).toHaveLength(2)
    expect(anthropicCards.some((c) => c.textContent?.includes('anthropic · OAuth'))).toBe(true)
    expect(anthropicCards.some((c) => c.textContent?.includes('anthropic · API Key'))).toBe(true)
    expect(document.body.textContent).not.toContain('Save key')

    // Open Custom Endpoints form -> toggle button becomes "Close" and save button says "Save"
    const addEndpointBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Add endpoint'
    ) as HTMLButtonElement
    await act(async () => {
      addEndpointBtn.click()
    })
    expect(addEndpointBtn.textContent?.trim()).toBe('Close')
    const customForm = document.body.querySelector('.settings-custom-form')
    expect(customForm).not.toBeNull()
    expect(customForm!.textContent).toContain('Save')
    expect(customForm!.textContent).not.toContain('Save Endpoint')

    // Switch to Extensions tab and verify Vault/Global scope switch, labels, paths & descriptions
    const extTab = Array.from(document.body.querySelectorAll('button.settings-modal-tab')).find(
      (b) => b.textContent?.trim() === 'Extensions'
    ) as HTMLButtonElement
    await act(async () => {
      extTab.click()
    })
    await flushReact()

    // Labels are "Packages (N)" and "Extensions (N)" (not Installed Packages / Discovered Extensions)
    expect(document.body.textContent).toContain('Packages (1)')
    expect(document.body.textContent).toContain('Extensions (1)')
    expect(document.body.textContent).not.toContain('Installed Packages')
    expect(document.body.textContent).not.toContain('Discovered Extensions')

    // Top scope switch defaults to "This Vault", no inline scope <select>
    expect(document.body.querySelector('select[aria-label="Install scope"]')).toBeNull()
    const scopeButtons = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('.settings-scope-switch button')
    )
    expect(scopeButtons.map((b) => b.textContent?.trim())).toEqual(['This Vault', 'Global'])
    const [vaultScopeBtn, globalScopeBtn] = scopeButtons
    expect(vaultScopeBtn.getAttribute('aria-pressed')).toBe('true')
    expect(globalScopeBtn.getAttribute('aria-pressed')).toBe('false')

    // Vault scope shows vault package with absolute path (not relative) & vault extension with description + path
    expect(document.body.textContent).toContain('/Users/dev/extensions/vault-ask')
    expect(document.body.textContent).not.toContain('../extensions/vault-ask')
    expect(document.body.textContent).toContain('vault-ask')
    expect(document.body.textContent).toContain('Interactive questions tool for this vault')
    // Global extension is hidden while in Vault scope
    expect(document.body.textContent).not.toContain('pi-md')

    // Thin green trust banner when approved -> click "Revoke trust" -> thin red banner -> click "Trust"
    let trustBanner = document.body.querySelector('.settings-trust-banner') as HTMLDivElement
    expect(trustBanner).not.toBeNull()
    expect(trustBanner.classList.contains('trusted')).toBe(true)
    expect(trustBanner.textContent).toContain('Vault is trusted')
    const revokeBtn = trustBanner.querySelector('button.settings-trust-banner-btn') as HTMLButtonElement
    expect(revokeBtn.textContent?.trim()).toBe('Revoke trust')

    await act(async () => {
      revokeBtn.click()
    })
    await flushReact()
    expect(setVaultTrust).toHaveBeenCalledWith('denied')

    trustBanner = document.body.querySelector('.settings-trust-banner') as HTMLDivElement
    expect(trustBanner.classList.contains('untrusted')).toBe(true)
    expect(trustBanner.textContent).toContain('Vault is not trusted')
    const trustBtn = trustBanner.querySelector('button.settings-trust-banner-btn') as HTMLButtonElement
    expect(trustBtn.textContent?.trim()).toBe('Trust')

    await act(async () => {
      trustBtn.click()
    })
    await flushReact()
    expect(setVaultTrust).toHaveBeenCalledWith('approved')
    trustBanner = document.body.querySelector('.settings-trust-banner') as HTMLDivElement
    expect(trustBanner.classList.contains('trusted')).toBe(true)
    expect(trustBanner.textContent).toContain('Vault is trusted')

    // Switch to Global scope -> shows global package, global extension description + path, hides vault trust banner
    await act(async () => {
      globalScopeBtn.click()
    })
    await flushReact()

    expect(globalScopeBtn.getAttribute('aria-pressed')).toBe('true')
    expect(document.body.querySelector('.settings-trust-banner')).toBeNull()
    expect(document.body.textContent).toContain('npm:pi-md')
    expect(document.body.textContent).toContain('/Users/dev/.pi/agent/npm/node_modules/pi-md')
    expect(document.body.textContent).toContain('pi-md')
    expect(document.body.textContent).toContain('Enhanced Markdown viewer and editor')
    expect(document.body.textContent).toContain('/Users/dev/.pi/agent/extensions/pi-md')
    expect(document.body.textContent).toContain('Files: .md')
    expect(document.body.textContent).toContain('Files: no extension')
    expect(document.body.textContent).not.toContain('vault-ask')

    // Installing while in Global scope calls installPackage with 'user'
    const installInput = document.body.querySelector(
      '.settings-install-block input[type="text"]'
    ) as HTMLInputElement
    const installForm = document.body.querySelector('.settings-install-block form') as HTMLFormElement
    const setInstallInput = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setInstallInput?.call(installInput, 'npm:global-tool')
      installInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      installForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushReact()
    expect(installPackage).toHaveBeenCalledWith('npm:global-tool', 'user')

    // Switch to Appearance tab and verify theme swatch cards and editable Text Size control
    const appearanceTab = Array.from(
      document.body.querySelectorAll('button.settings-modal-tab')
    ).find((b) => b.textContent?.trim() === 'Appearance') as HTMLButtonElement
    await act(async () => {
      appearanceTab.click()
    })
    await flushReact()

    expect(document.body.querySelectorAll('.theme-picker-grid .theme-option')).toHaveLength(3)
    expect(document.body.textContent).toContain('Text Size')
    expect(document.body.textContent).not.toContain('Current:')

    const sizeInput = document.body.querySelector(
      'input[aria-label="Text size percentage"]'
    ) as HTMLInputElement
    const plusBtn = document.body.querySelector(
      'button[aria-label="Increase text size"]'
    ) as HTMLButtonElement
    const minusBtn = document.body.querySelector(
      'button[aria-label="Decrease text size"]'
    ) as HTMLButtonElement
    expect(sizeInput.value).toBe('100%')

    await act(async () => {
      plusBtn.click()
    })
    expect(onUpdateSettings).toHaveBeenCalledWith({ textScale: 1.1 })
    expect(sizeInput.value).toBe('110%')

    await act(async () => {
      minusBtn.click()
    })
    expect(onUpdateSettings).toHaveBeenCalledWith({ textScale: 0.9 })
    expect(sizeInput.value).toBe('90%')

    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      valueSetter?.call(sizeInput, '135')
      sizeInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      sizeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(onUpdateSettings).toHaveBeenCalledWith({ textScale: 1.35 })
    expect(sizeInput.value).toBe('135%')

    const hiddenFilesSwitch = document.body.querySelector(
      'button[role="switch"][aria-label="Show hidden files"]'
    ) as HTMLButtonElement
    expect(hiddenFilesSwitch).not.toBeNull()
    expect(hiddenFilesSwitch.getAttribute('aria-checked')).toBe('false')
    await act(async () => {
      hiddenFilesSwitch.click()
    })
    expect(onUpdateSettings).toHaveBeenCalledWith({ showHiddenFiles: true })

    // Switch to About tab
    const aboutTab = Array.from(document.body.querySelectorAll('button.settings-modal-tab')).find(
      (b) => b.textContent?.trim() === 'About'
    ) as HTMLButtonElement
    await act(async () => {
      aboutTab.click()
    })
    await flushReact()

    expect(document.body.textContent).toContain('piframe')
    expect(document.body.textContent).toContain('v0.1.0')
    expect(document.body.textContent).toContain('1.10.0')
    expect(document.body.textContent).toContain('Loaded: 1 extension(s)')
  })

  it('shows extension install feedback floating under the install block, auto-dismisses success after 3s, and keeps errors', async () => {
    vi.useFakeTimers()
    try {
      const env: PiEnvironmentInfo = {
        agentDir: '/Users/dev/.pi/agent',
        sdkVersion: '1.10.0',
        trust: { state: 'approved', detectedPaths: [], source: 'pi-trust-store' },
        loadedExtensionCount: 0,
        loadedSkillCount: 0,
        loadedPromptCount: 0,
        diagnostics: []
      }
      const installPackage = vi
        .fn()
        .mockResolvedValueOnce([])
        .mockRejectedValueOnce(new Error('Package not found'))

      ;(window as unknown as { piframe: unknown }).piframe = {
        pi: {
          getEnvironment: vi.fn(async () => env),
          setVaultTrust: vi.fn(async () => env),
          reloadResources: vi.fn(async () => env),
          listProviders: vi.fn(async () => []),
          setApiKey: vi.fn(),
          logoutProvider: vi.fn(),
          startOAuthLogin: vi.fn(),
          submitOAuthCode: vi.fn(),
          cancelOAuthFlow: vi.fn(),
          onAuthFlowEvent: vi.fn(() => () => {}),
          listCustomProviders: vi.fn(async () => []),
          saveCustomProvider: vi.fn(),
          deleteCustomProvider: vi.fn(),
          discoverEndpointModels: vi.fn(async () => []),
          listPackages: vi.fn(async () => []),
          installPackage,
          removePackage: vi.fn(async () => []),
          updatePackages: vi.fn(async () => []),
          onPackageProgress: vi.fn(() => () => {}),
          listCommands: vi.fn(async () => [])
        },
        extensions: {
          list: vi.fn(async () => [])
        },
        app: {
          openExternal: vi.fn(async () => undefined)
        }
      }

      await act(async () => {
        root.render(
          <SettingsModal
            initialTab="extensions"
            vaultPath="/vault"
            settings={DEFAULT_VAULT_SETTINGS}
            theme="bond"
            onThemeChange={vi.fn(async () => undefined)}
            onUpdateSettings={vi.fn(async () => undefined)}
            onClose={vi.fn()}
          />
        )
      })
      await act(async () => {
        await Promise.resolve()
      })

      const installBlock = document.body.querySelector('.settings-install-block')!
      const input = installBlock.querySelector('input[type="text"]') as HTMLInputElement
      const form = installBlock.querySelector('form') as HTMLFormElement
      const setInputValue = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value'
      )?.set

      // 1. Success install -> renders under install block (not top notice) and leaves after 3s
      await act(async () => {
        setInputValue?.call(input, './extensions/piframe-notebook')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
        await Promise.resolve()
        await Promise.resolve()
      })

      expect(document.body.querySelector('.sidechat-dictation-notice')).toBeNull()
      let drawer = installBlock.querySelector('.settings-install-drawer')
      expect(drawer).not.toBeNull()
      expect(drawer!.classList.contains('visible')).toBe(true)
      expect(drawer!.querySelector('.settings-install-feedback.success')?.textContent).toContain(
        'Installed ./extensions/piframe-notebook (this vault).'
      )

      // Still visible at 2900ms
      await act(async () => {
        vi.advanceTimersByTime(2900)
      })
      expect(installBlock.querySelector('.settings-install-drawer.visible')).not.toBeNull()

      // Transitions to leaving at 3000ms, then removed after exit transition
      await act(async () => {
        vi.advanceTimersByTime(100)
      })
      expect(installBlock.querySelector('.settings-install-drawer.leaving')).not.toBeNull()

      await act(async () => {
        vi.advanceTimersByTime(260)
      })
      expect(installBlock.querySelector('.settings-install-drawer')).toBeNull()

      // 2. Failed install -> renders error under install block and does NOT expire
      await act(async () => {
        setInputValue?.call(input, 'npm:does-not-exist')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
        await Promise.resolve()
        await Promise.resolve()
      })

      expect(document.body.querySelector('.sidechat-error')).toBeNull()
      drawer = installBlock.querySelector('.settings-install-drawer')
      expect(drawer).not.toBeNull()
      expect(drawer!.classList.contains('visible')).toBe(true)
      expect(drawer!.querySelector('.settings-install-feedback.error')?.textContent).toContain(
        'Package not found'
      )

      // Still present well after 3 seconds
      await act(async () => {
        vi.advanceTimersByTime(15000)
      })
      expect(installBlock.querySelector('.settings-install-drawer.visible')).not.toBeNull()
      expect(installBlock.querySelector('.settings-install-feedback.error')?.textContent).toContain(
        'Package not found'
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('orders tabs as Providers, Appearance, Extensions, alphabetically sorted extension tabs, About, and mounts extension settings UIs without letting them touch built-in tabs', async () => {
    const env: PiEnvironmentInfo = {
      agentDir: '/Users/dev/.pi/agent',
      sdkVersion: '1.10.0',
      trust: { state: 'approved', detectedPaths: [], source: 'pi-trust-store' },
      loadedExtensionCount: 2,
      loadedSkillCount: 0,
      loadedPromptCount: 0,
      diagnostics: []
    }
    const setSetting = vi.fn(async () => undefined)
    const getAllSettings = vi.fn(async () => ({ apiHost: 'https://local.test' }))

    ;(window as unknown as { piframe: unknown }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => env),
        setVaultTrust: vi.fn(async () => env),
        reloadResources: vi.fn(async () => env),
        listProviders: vi.fn(async () => []),
        setApiKey: vi.fn(),
        logoutProvider: vi.fn(),
        startOAuthLogin: vi.fn(),
        submitOAuthCode: vi.fn(),
        cancelOAuthFlow: vi.fn(),
        onAuthFlowEvent: vi.fn(() => () => {}),
        listCustomProviders: vi.fn(async () => []),
        saveCustomProvider: vi.fn(),
        deleteCustomProvider: vi.fn(),
        discoverEndpointModels: vi.fn(async () => []),
        listPackages: vi.fn(async () => []),
        installPackage: vi.fn(async () => []),
        removePackage: vi.fn(async () => []),
        updatePackages: vi.fn(async () => []),
        onPackageProgress: vi.fn(() => () => {}),
        listCommands: vi.fn(async () => [])
      },
      extensions: {
        list: vi.fn(async () => [
          {
            id: 'zeta-ext',
            name: 'zeta-ext',
            scope: 'user',
            source: 'npm:zeta-ext',
            rootDir: '/ext/zeta',
            hasPiExtension: true,
            hasPiframeManifest: true,
            hasBackend: false,
            fileHandlers: [],
            workspaces: [],
            chatBlocks: [],
            settingsTabs: [
              {
                extensionId: 'zeta-ext',
                id: 'zebra',
                tabKey: 'ext:zeta-ext:zebra',
                label: 'Zebra Search',
                entryUrl: 'piframe-ext://zeta-ext/settings.mjs?v=1'
              },
              {
                // Defensively verify reserved built-in tab IDs cannot sneak into Settings nav
                extensionId: 'zeta-ext',
                id: 'providers',
                tabKey: 'ext:zeta-ext:providers',
                label: 'Fake Providers',
                entryUrl: 'piframe-ext://zeta-ext/fake.mjs?v=1'
              }
            ]
          },
          {
            id: 'alpha-ext',
            name: 'alpha-ext',
            scope: 'project',
            source: './alpha-ext',
            rootDir: '/vault/.pi/extensions/alpha-ext',
            hasPiExtension: true,
            hasPiframeManifest: true,
            hasBackend: false,
            fileHandlers: [],
            workspaces: [],
            chatBlocks: [],
            settingsTabs: [
              {
                extensionId: 'alpha-ext',
                id: 'analytics',
                tabKey: 'ext:alpha-ext:analytics',
                label: 'Alpha Analytics',
                iconUrl: 'piframe-ext://alpha-ext/icon.svg?v=1',
                entryUrl: 'piframe-ext://alpha-ext/settings.mjs?v=1'
              }
            ]
          }
        ]),
        callBackend: vi.fn(),
        onEvent: vi.fn(() => () => {}),
        settings: {
          getAll: getAllSettings,
          get: vi.fn(async () => undefined),
          set: setSetting,
          delete: vi.fn(async () => undefined),
          reset: vi.fn(async () => undefined),
          getSecretStatus: vi.fn(async (_ext: string, key: string) => ({
            key,
            configured: false,
            source: 'none' as const
          })),
          listSecrets: vi.fn(async () => []),
          setSecret: vi.fn(async (_ext: string, key: string) => ({
            key,
            configured: true,
            source: 'stored' as const,
            maskedPreview: '••••1234'
          })),
          deleteSecret: vi.fn(async () => undefined),
          onChange: vi.fn(() => () => {})
        }
      },
      app: {
        openExternal: vi.fn(async () => undefined)
      }
    }

    const loader = vi.fn(async (url: string) => ({
      default: (el: HTMLElement, rawCtx: unknown) => {
        const ctx = rawCtx as {
          kind: string
          extensionId: string
          tabId: string
          projectTrusted: boolean
          settings: { set: (k: string, v: unknown, s?: 'user' | 'project') => Promise<void> }
        }
        el.innerHTML = `<div class="custom-ext-settings">${ctx.kind}:${ctx.extensionId}:${ctx.tabId}:${url}:trusted=${ctx.projectTrusted}</div>`
        const btn = document.createElement('button')
        btn.textContent = 'Save Custom Setting'
        btn.onclick = () => void ctx.settings.set('enabled', true, 'project')
        el.appendChild(btn)
      }
    }))

    await act(async () => {
      root.render(
        <SettingsModal
          initialTab="providers"
          vaultPath="/vault"
          settings={DEFAULT_VAULT_SETTINGS}
          theme="bond"
          onThemeChange={vi.fn(async () => undefined)}
          onUpdateSettings={vi.fn(async () => undefined)}
          onClose={vi.fn()}
          moduleLoader={loader}
        />
      )
    })
    await flushReact()

    const tabLabels = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('button.settings-modal-tab')
    ).map((b) => b.textContent?.trim())

    // Exact requested order: Providers, Chat, Appearance, Extensions, alphabetically sorted extension tabs, About
    expect(tabLabels).toEqual([
      'Providers',
      'Chat',
      'Appearance',
      'Extensions',
      'Alpha Analytics',
      'Zebra Search',
      'About'
    ])

    // Click "Alpha Analytics" extension tab -> mounts its custom UI with settingsTab context
    const alphaTabBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('button.settings-modal-tab')
    ).find((b) => b.textContent?.trim() === 'Alpha Analytics')!

    await act(async () => {
      alphaTabBtn.click()
    })
    await flushReact()

    expect(document.body.querySelector('.custom-ext-settings')?.textContent).toContain(
      'settingsTab:alpha-ext:analytics:piframe-ext://alpha-ext/settings.mjs?v=1:trusted=true'
    )

    // Saving from inside the extension settings tab calls window.piframe.extensions.settings.set
    const saveBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent === 'Save Custom Setting'
    )!
    await act(async () => {
      saveBtn.click()
    })
    expect(setSetting).toHaveBeenCalledWith('alpha-ext', 'enabled', true, 'project')
  })

  it('requires a connected provider to enable thread title generation and lets users pick provider, model, and reasoning level', async () => {
    const env: PiEnvironmentInfo = {
      agentDir: '/Users/dev/.pi/agent',
      sdkVersion: '1.10.0',
      trust: { state: 'approved', detectedPaths: [], source: 'pi-trust-store' },
      loadedExtensionCount: 0,
      loadedSkillCount: 0,
      loadedPromptCount: 0,
      diagnostics: []
    }

    // 1. No connected providers -> switch is disabled and button jumps to Providers tab.
    ;(window as unknown as { piframe: unknown }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => env),
        setVaultTrust: vi.fn(async () => env),
        reloadResources: vi.fn(async () => env),
        listProviders: vi.fn(async () => [
          {
            id: 'anthropic',
            name: 'Anthropic',
            configured: false,
            authSource: 'none',
            usingOAuth: false,
            supportsOAuth: true,
            supportsApiKey: true,
            isSubscription: false,
            isCustom: false
          }
        ]),
        listModels: vi.fn(async () => [
          {
            provider: 'anthropic',
            id: 'claude-haiku-4-5',
            name: 'Claude Haiku 4.5',
            reasoning: true,
            supportedThinkingLevels: ['off', 'minimal', 'low', 'medium', 'high'],
            input: ['text'],
            contextWindow: 200000,
            maxTokens: 8192,
            available: false
          }
        ]),
        setApiKey: vi.fn(),
        logoutProvider: vi.fn(),
        startOAuthLogin: vi.fn(),
        submitOAuthCode: vi.fn(),
        cancelOAuthFlow: vi.fn(),
        onAuthFlowEvent: vi.fn(() => () => {}),
        listCustomProviders: vi.fn(async () => []),
        saveCustomProvider: vi.fn(),
        deleteCustomProvider: vi.fn(),
        discoverEndpointModels: vi.fn(async () => []),
        listPackages: vi.fn(async () => []),
        installPackage: vi.fn(async () => []),
        removePackage: vi.fn(async () => []),
        updatePackages: vi.fn(async () => []),
        onPackageProgress: vi.fn(() => () => {}),
        listCommands: vi.fn(async () => [])
      },
      extensions: { list: vi.fn(async () => []) },
      app: { openExternal: vi.fn(async () => undefined) }
    }

    const onUpdateSettings = vi.fn(async (_patch: Partial<typeof DEFAULT_VAULT_SETTINGS>) => undefined)
    await act(async () => {
      root.render(
        <SettingsModal
          initialTab="chat"
          vaultPath="/vault"
          settings={DEFAULT_VAULT_SETTINGS}
          theme="bond"
          onThemeChange={vi.fn(async () => undefined)}
          onUpdateSettings={onUpdateSettings}
          onClose={vi.fn()}
        />
      )
    })
    await flushReact()

    const disabledSwitch = document.body.querySelector(
      'button[role="switch"][aria-label="Automatic thread title generation"]'
    ) as HTMLButtonElement
    expect(disabledSwitch).not.toBeNull()
    expect(disabledSwitch.disabled).toBe(true)
    expect(disabledSwitch.getAttribute('aria-checked')).toBe('false')
    expect(document.body.textContent).toContain('Connect at least one provider')

    const configureBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Configure providers'
    ) as HTMLButtonElement
    await act(async () => {
      configureBtn.click()
    })
    expect(
      document.body.querySelector('button.settings-modal-tab[aria-selected="true"]')?.textContent?.trim()
    ).toBe('Providers')

    // 2. With connected providers -> enabling auto-selects provider, fast model, and reasoning level; changing selects persists updates.
    ;(window as unknown as { piframe: { pi: { listProviders: unknown; listModels: unknown } } }).piframe.pi.listProviders =
      vi.fn(async () => [
        {
          id: 'anthropic',
          name: 'Anthropic',
          configured: true,
          authSource: 'stored',
          usingOAuth: false,
          supportsOAuth: true,
          supportsApiKey: true,
          isSubscription: false,
          isCustom: false
        },
        {
          id: 'openai',
          name: 'OpenAI',
          configured: true,
          authSource: 'stored',
          usingOAuth: false,
          supportsOAuth: false,
          supportsApiKey: true,
          isSubscription: false,
          isCustom: false
        }
      ])
    ;(window as unknown as { piframe: { pi: { listModels: unknown } } }).piframe.pi.listModels =
      vi.fn(async () => [
        {
          provider: 'anthropic',
          id: 'claude-sonnet-4-5',
          name: 'Claude Sonnet 4.5',
          reasoning: true,
          supportedThinkingLevels: ['off', 'low', 'medium', 'high'],
          input: ['text'],
          contextWindow: 200000,
          maxTokens: 8192,
          available: true
        },
        {
          provider: 'anthropic',
          id: 'claude-haiku-4-5',
          name: 'Claude Haiku 4.5',
          reasoning: true,
          supportedThinkingLevels: ['off', 'low', 'medium'],
          input: ['text'],
          contextWindow: 200000,
          maxTokens: 8192,
          available: true
        },
        {
          provider: 'openai',
          id: 'gpt-4o-mini',
          name: 'GPT-4o mini',
          reasoning: false,
          supportedThinkingLevels: ['off'],
          input: ['text'],
          contextWindow: 128000,
          maxTokens: 16384,
          available: true
        }
      ])

    let currentSettings = { ...DEFAULT_VAULT_SETTINGS }
    const renderWithSettings = async (): Promise<void> => {
      await act(async () => {
        root.render(
          <SettingsModal
            key="connected"
            initialTab="chat"
            vaultPath="/vault"
            settings={currentSettings}
            theme="bond"
            onThemeChange={vi.fn(async () => undefined)}
            onUpdateSettings={async (patch) => {
              onUpdateSettings(patch)
              currentSettings = { ...currentSettings, ...patch }
            }}
            onClose={vi.fn()}
          />
        )
      })
      await flushReact()
    }

    await renderWithSettings()

    const titleSwitch = document.body.querySelector(
      'button[role="switch"][aria-label="Automatic thread title generation"]'
    ) as HTMLButtonElement
    expect(titleSwitch.disabled).toBe(false)
    expect(titleSwitch.getAttribute('aria-checked')).toBe('false')

    await act(async () => {
      titleSwitch.click()
    })
    expect(onUpdateSettings).toHaveBeenLastCalledWith({
      threadTitleGeneration: {
        enabled: true,
        provider: 'anthropic',
        modelId: 'claude-haiku-4-5',
        thinkingLevel: 'off'
      }
    })

    await renderWithSettings()

    const providerSelect = document.body.querySelector(
      'select[aria-label="Title generation provider"]'
    ) as HTMLSelectElement
    const modelSelect = document.body.querySelector(
      'select[aria-label="Title generation model"]'
    ) as HTMLSelectElement
    const reasoningSelect = document.body.querySelector(
      'select[aria-label="Title generation reasoning level"]'
    ) as HTMLSelectElement

    expect(providerSelect.value).toBe('anthropic')
    expect(modelSelect.value).toBe('claude-haiku-4-5')
    expect(reasoningSelect.value).toBe('off')

    // Change reasoning level to 'low'
    const selectSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    await act(async () => {
      selectSetter?.call(reasoningSelect, 'low')
      reasoningSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(onUpdateSettings).toHaveBeenLastCalledWith({
      threadTitleGeneration: {
        enabled: true,
        provider: 'anthropic',
        modelId: 'claude-haiku-4-5',
        thinkingLevel: 'low'
      }
    })

    await renderWithSettings()

    // Switch provider to OpenAI (non-reasoning gpt-4o-mini) -> model updates & reasoning clamps to 'off'
    const providerSelect2 = document.body.querySelector(
      'select[aria-label="Title generation provider"]'
    ) as HTMLSelectElement
    await act(async () => {
      selectSetter?.call(providerSelect2, 'openai')
      providerSelect2.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(onUpdateSettings).toHaveBeenLastCalledWith({
      threadTitleGeneration: {
        enabled: true,
        provider: 'openai',
        modelId: 'gpt-4o-mini',
        thinkingLevel: 'off'
      }
    })
  })
})
