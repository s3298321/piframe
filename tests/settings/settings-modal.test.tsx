// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_PROJECT_SETTINGS,
  type PiEnvironmentInfo,
  type PiProviderInfo,
  type PiframeExtensionDescriptor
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
    const setProjectTrust = vi.fn(async (decision: 'approved' | 'denied' | null) => {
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
        setProjectTrust,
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
            source: '../extensions/project-ask',
            scope: 'project' as const,
            filtered: false,
            installedPath: '/Users/dev/extensions/project-ask',
            resolvedPath: '/Users/dev/extensions/project-ask',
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
            id: 'project-ask',
            name: 'project-ask',
            description: 'Interactive questions tool for this project',
            version: '0.2.0',
            scope: 'project',
            source: '../extensions/project-ask',
            rootDir: '/Users/dev/extensions/project-ask',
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
        openExternal: vi.fn(async () => undefined),
        getRuntimeInfo: vi.fn(async () => ({
          appVersion: '0.1.0',
          electronVersion: '45.8.2',
          chromeVersion: '146.0.7680.172',
          nodeVersion: '22.22.0',
          platform: 'darwin',
          arch: 'arm64',
          license: 'MIT',
          repositoryUrl: 'https://github.com/s3298321/piframe'
        }))
      }
    }

    const onUpdateSettings = vi.fn(async () => undefined)

    await act(async () => {
      root.render(
        <SettingsModal
          initialTab="providers"
          projectPath="/project"
          settings={DEFAULT_PROJECT_SETTINGS}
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

    // Switch to Extensions tab and verify Project/Global scope switch, labels, paths & descriptions
    const extTab = Array.from(document.body.querySelectorAll('button.settings-modal-tab')).find(
      (b) => b.textContent?.trim() === 'Extensions'
    ) as HTMLButtonElement
    await act(async () => {
      extTab.click()
    })
    await flushReact()

    // Labels are "Installed Packages (N)" and "Extensions (N)"
    expect(document.body.textContent).toContain('Installed Packages (1)')
    expect(document.body.textContent).toContain('Extensions (1)')
    expect(document.body.textContent).not.toContain('Discovered Extensions')

    // Top scope switch defaults to "This Project", no inline scope <select>
    expect(document.body.querySelector('select[aria-label="Install scope"]')).toBeNull()
    const scopeButtons = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('.pf-settings-scope-switch button')
    )
    expect(scopeButtons.map((b) => b.textContent?.trim())).toEqual(['This Project', 'Global'])
    const [projectScopeBtn, globalScopeBtn] = scopeButtons
    expect(projectScopeBtn.getAttribute('aria-pressed')).toBe('true')
    expect(globalScopeBtn.getAttribute('aria-pressed')).toBe('false')

    // Project scope shows project package with absolute path (not relative) & project extension with description + path
    expect(document.body.textContent).toContain('/Users/dev/extensions/project-ask')
    expect(document.body.textContent).not.toContain('../extensions/project-ask')
    expect(document.body.textContent).toContain('project-ask')
    expect(document.body.textContent).toContain('Interactive questions tool for this project')
    // Global extension is hidden while in Project scope
    expect(document.body.textContent).not.toContain('pi-md')

    // Thin green trust banner when approved -> click "Revoke trust" -> thin red banner -> click "Trust"
    let trustBanner = document.body.querySelector('.settings-trust-banner') as HTMLDivElement
    expect(trustBanner).not.toBeNull()
    expect(trustBanner.classList.contains('trusted')).toBe(true)
    expect(trustBanner.textContent).toContain('Project is trusted')
    const revokeBtn = trustBanner.querySelector('button.settings-trust-banner-btn') as HTMLButtonElement
    expect(revokeBtn.textContent?.trim()).toBe('Revoke trust')

    await act(async () => {
      revokeBtn.click()
    })
    await flushReact()
    expect(setProjectTrust).toHaveBeenCalledWith('denied')

    trustBanner = document.body.querySelector('.settings-trust-banner') as HTMLDivElement
    expect(trustBanner.classList.contains('untrusted')).toBe(true)
    expect(trustBanner.textContent).toContain('Project is not trusted')
    const trustBtn = trustBanner.querySelector('button.settings-trust-banner-btn') as HTMLButtonElement
    expect(trustBtn.textContent?.trim()).toBe('Trust')

    await act(async () => {
      trustBtn.click()
    })
    await flushReact()
    expect(setProjectTrust).toHaveBeenCalledWith('approved')
    trustBanner = document.body.querySelector('.settings-trust-banner') as HTMLDivElement
    expect(trustBanner.classList.contains('trusted')).toBe(true)
    expect(trustBanner.textContent).toContain('Project is trusted')

    // Switch to Global scope -> shows global package, global extension description + path, hides project trust banner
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
    expect(document.body.textContent).not.toContain('project-ask')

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
    expect(onUpdateSettings).toHaveBeenCalledWith({ textScale: 1.1 }, 'global')
    expect(sizeInput.value).toBe('110%')

    await act(async () => {
      minusBtn.click()
    })
    expect(onUpdateSettings).toHaveBeenCalledWith({ textScale: 0.9 }, 'global')
    expect(sizeInput.value).toBe('90%')

    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      valueSetter?.call(sizeInput, '135')
      sizeInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      sizeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(onUpdateSettings).toHaveBeenCalledWith({ textScale: 1.35 }, 'global')
    expect(sizeInput.value).toBe('135%')

    const hiddenFilesSwitch = document.body.querySelector(
      'button[role="switch"][aria-label="Show hidden files"]'
    ) as HTMLButtonElement
    expect(hiddenFilesSwitch).not.toBeNull()
    expect(hiddenFilesSwitch.getAttribute('aria-checked')).toBe('false')
    await act(async () => {
      hiddenFilesSwitch.click()
    })
    expect(onUpdateSettings).toHaveBeenCalledWith({ showHiddenFiles: true }, 'global')

    // Switch to About tab
    const aboutTab = Array.from(document.body.querySelectorAll('button.settings-modal-tab')).find(
      (b) => b.textContent?.trim() === 'About'
    ) as HTMLButtonElement
    await act(async () => {
      aboutTab.click()
    })
    await flushReact()

    expect(document.body.textContent).toContain('piframe')
    expect(document.body.textContent).toContain('0.1.0')
    expect(document.body.textContent).toContain('1.10.0')
    expect(document.body.textContent).toContain('45.8.2')
    expect(document.body.textContent).toContain('146.0.7680.172')
    expect(document.body.textContent).toContain('22.22.0')
    expect(document.body.textContent).toContain('macOS')
    expect(document.body.textContent).toContain('arm64')
    expect(document.body.textContent).toContain('MIT')
    expect(document.body.textContent).toContain('github.com/s3298321/piframe')
    expect(document.body.textContent).toContain('1 extension')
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
      const onPackageProgress = vi.fn(() => () => {})

      ;(window as unknown as { piframe: unknown }).piframe = {
        pi: {
          getEnvironment: vi.fn(async () => env),
          setProjectTrust: vi.fn(async () => env),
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
          onPackageProgress,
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
            projectPath="/project"
            settings={DEFAULT_PROJECT_SETTINGS}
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

      expect(onPackageProgress).not.toHaveBeenCalled()

      const installBlock = document.body.querySelector('.settings-install-block')!
      const installCard = installBlock.querySelector('.settings-install-section')!
      const input = installBlock.querySelector('input[type="text"]') as HTMLInputElement
      const form = installBlock.querySelector('form') as HTMLFormElement
      const setInputValue = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value'
      )?.set

      // 1. Success install -> renders a single feedback card under install block (not top notice or inline progress) and leaves after 3s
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
      expect(installCard.querySelector('p.meta')).toBeNull()
      expect(installBlock.querySelectorAll('.settings-install-feedback')).toHaveLength(1)
      let drawer = installBlock.querySelector('.settings-install-drawer')
      expect(drawer).not.toBeNull()
      expect(drawer!.classList.contains('visible')).toBe(true)
      expect(drawer!.querySelector('.settings-install-feedback.success')?.textContent).toContain(
        'Installed ./extensions/piframe-notebook (this project).'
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

      // 2. Failed install -> renders single error card under install block and does NOT expire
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
      expect(installCard.querySelector('p.meta')).toBeNull()
      expect(installBlock.querySelectorAll('.settings-install-feedback')).toHaveLength(1)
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
        setProjectTrust: vi.fn(async () => env),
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
            rootDir: '/project/.pi/extensions/alpha-ext',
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
        openExternal: vi.fn(async () => undefined),
        getRuntimeInfo: vi.fn(async () => ({
          appVersion: '0.1.0',
          electronVersion: '45.8.2',
          chromeVersion: '146.0.7680.172',
          nodeVersion: '22.22.0',
          platform: 'darwin',
          arch: 'arm64',
          license: 'MIT',
          repositoryUrl: 'https://github.com/s3298321/piframe'
        }))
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
          projectPath="/project"
          settings={DEFAULT_PROJECT_SETTINGS}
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

    // Exact requested order: Providers, Chat, Appearance, Dictionary, Extensions, built-in extension tabs (MCP, Codemode), alphabetically sorted custom extension tabs, Updates, About
    expect(tabLabels).toEqual([
      'Providers',
      'Chat',
      'Appearance',
      'Dictionary',
      'Extensions',
      'MCP',
      'Codemode',
      'Alpha Analytics',
      'Zebra Search',
      'Updates',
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
        setProjectTrust: vi.fn(async () => env),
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

    const onUpdateSettings = vi.fn(async (_patch: Partial<typeof DEFAULT_PROJECT_SETTINGS>) => undefined)
    await act(async () => {
      root.render(
        <SettingsModal
          initialTab="chat"
          projectPath="/project"
          settings={DEFAULT_PROJECT_SETTINGS}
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

    let currentSettings = { ...DEFAULT_PROJECT_SETTINGS }
    const renderWithSettings = async (): Promise<void> => {
      await act(async () => {
        root.render(
          <SettingsModal
            key="connected"
            initialTab="chat"
            projectPath="/project"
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

  it('shows a Configure providers callout for Voice Mode until a provider is configured and lists only configured providers', async () => {
    const makeProviders = (openaiAvailable: boolean, googleAvailable: boolean) => [
      {
        id: 'openai',
        name: 'OpenAI',
        transport: 'webrtc-sdp' as const,
        available: openaiAvailable,
        defaultModel: 'gpt-live-1.2',
        defaultVoice: 'marin',
        models: [
          { id: 'gpt-live-1.2', name: 'GPT Live 1.2' },
          { id: 'gpt-live-1.1', name: 'GPT Live 1.1' }
        ],
        voices: [
          { id: 'marin', name: 'Marin' },
          { id: 'cedar', name: 'Cedar' }
        ]
      },
      {
        id: 'google',
        name: 'Google',
        transport: 'websocket' as const,
        available: googleAvailable,
        defaultModel: 'gemini-live-duplex-1',
        defaultVoice: 'Aoede',
        models: [
          { id: 'gemini-live-duplex-1', name: 'Gemini Live Duplex 1' },
          { id: 'gemini-live-1', name: 'Gemini Live 1' }
        ],
        voices: [
          { id: 'Aoede', name: 'Aoede' },
          { id: 'Puck', name: 'Puck' }
        ]
      }
    ]

    let currentVoiceProviders = makeProviders(false, false)

    ;(window as unknown as { piframe: unknown }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => ({
          agentDir: '/tmp/.pi/agent',
          sdkVersion: '1.11.0',
          trust: { state: 'not_needed', detectedPaths: [] },
          loadedExtensionCount: 0,
          loadedSkillCount: 0,
          loadedPromptCount: 0,
          diagnostics: []
        })),
        listProviders: vi.fn(async () => []),
        listModels: vi.fn(async () => []),
        listCustomProviders: vi.fn(async () => []),
        listPackages: vi.fn(async () => []),
        listCommands: vi.fn(async () => []),
        onAuthFlowEvent: vi.fn(() => () => {}),
        onPackageProgress: vi.fn(() => () => {})
      },
      voice: {
        listProviders: vi.fn(async () => currentVoiceProviders)
      },
      extensions: {
        list: vi.fn(async () => [])
      },
      app: {
        openExternal: vi.fn(async () => undefined),
        getRuntimeInfo: vi.fn(async () => ({
          appVersion: '0.1.0',
          electronVersion: '45.8.2',
          chromeVersion: '146.0.7680.172',
          nodeVersion: '22.22.0',
          platform: 'darwin',
          arch: 'arm64',
          license: 'MIT',
          repositoryUrl: 'https://github.com/s3298321/piframe'
        }))
      }
    }

    let currentSettings = { ...DEFAULT_PROJECT_SETTINGS }
    const onUpdateSettings = vi.fn(async (patch: Partial<typeof DEFAULT_PROJECT_SETTINGS>) => {
      currentSettings = { ...currentSettings, ...patch }
    })

    const renderModal = async (key: string): Promise<void> => {
      await act(async () => {
        root.render(
          <SettingsModal
            key={key}
            initialTab="chat"
            projectPath="/project"
            settings={currentSettings}
            theme="bond"
            onThemeChange={vi.fn(async () => undefined)}
            onUpdateSettings={onUpdateSettings}
            onClose={vi.fn()}
          />
        )
      })
      await flushReact()
    }

    // 1. Neither provider configured -> shows Configure providers callout instead of empty dropdowns
    await renderModal('none-configured')

    const voiceCard = document.body.querySelector('.settings-voice-section') as HTMLElement
    expect(voiceCard).not.toBeNull()
    expect(voiceCard.textContent).toContain('OpenAI GPT-Live')
    expect(voiceCard.textContent).toContain('Google Gemini Live')

    const voiceCallout = voiceCard.querySelector('.settings-title-gen-callout') as HTMLElement | null
    expect(voiceCallout).not.toBeNull()
    expect(voiceCallout?.getAttribute('role')).toBe('status')
    expect(voiceCallout?.textContent).toContain(
      'Configure an API key for a voice-capable provider to enable voice mode.'
    )
    expect(voiceCard.querySelector('select[aria-label="Voice mode provider"]')).toBeNull()
    expect(voiceCard.querySelector('select[aria-label="Voice mode model"]')).toBeNull()
    expect(voiceCard.querySelector('select[aria-label="Voice mode persona"]')).toBeNull()

    const configureBtn = Array.from(voiceCallout!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Configure providers'
    ) as HTMLButtonElement | undefined
    expect(configureBtn).toBeDefined()
    await act(async () => {
      configureBtn!.click()
    })
    expect(
      document.body
        .querySelector('button.settings-modal-tab[aria-selected="true"]')
        ?.textContent?.trim()
    ).toBe('Providers')

    // 2. Only OpenAI configured -> hides callout and only OpenAI appears in Provider dropdown
    currentVoiceProviders = makeProviders(true, false)
    await renderModal('openai-only')

    const voiceCard2 = document.body.querySelector('.settings-voice-section') as HTMLElement
    expect(voiceCard2.querySelector('.settings-title-gen-callout')).toBeNull()
    let providerSelect = voiceCard2.querySelector(
      'select[aria-label="Voice mode provider"]'
    ) as HTMLSelectElement
    let modelSelect = voiceCard2.querySelector(
      'select[aria-label="Voice mode model"]'
    ) as HTMLSelectElement
    let voiceSelect = voiceCard2.querySelector(
      'select[aria-label="Voice mode persona"]'
    ) as HTMLSelectElement

    expect(Array.from(providerSelect.options).map((o) => o.value)).toEqual(['openai'])
    expect(providerSelect.value).toBe('openai')
    expect(modelSelect.value).toBe('gpt-live-1.2')
    expect(voiceSelect.value).toBe('marin')

    // 3. Both configured -> switching to Google updates provider, model, and voice defaults
    currentVoiceProviders = makeProviders(true, true)
    await renderModal('both-configured')

    const voiceCard3 = document.body.querySelector('.settings-voice-section') as HTMLElement
    providerSelect = voiceCard3.querySelector(
      'select[aria-label="Voice mode provider"]'
    ) as HTMLSelectElement
    expect(Array.from(providerSelect.options).map((o) => o.value)).toEqual(['openai', 'google'])

    const selectSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    await act(async () => {
      selectSetter?.call(providerSelect, 'google')
      providerSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(onUpdateSettings).toHaveBeenLastCalledWith(
      {
        voiceProvider: 'google',
        voiceModel: 'gemini-live-duplex-1',
        voiceId: 'Aoede'
      },
      'global'
    )
  })

  it('prefills configured API key inputs with dots and renders x Remove instead of Sign out', async () => {
    const env: PiEnvironmentInfo = {
      agentDir: '/Users/dev/.pi/agent',
      sdkVersion: '1.10.0',
      trust: { state: 'approved', detectedPaths: [], source: 'pi-trust-store' },
      loadedExtensionCount: 0,
      loadedSkillCount: 0,
      loadedPromptCount: 0,
      diagnostics: []
    }

    let providers: PiProviderInfo[] = [
      {
        id: 'openai',
        name: 'OpenAI',
        configured: true,
        authSource: 'stored',
        usingOAuth: false,
        supportsOAuth: true,
        supportsApiKey: true,
        isSubscription: false,
        isCustom: false
      },
      {
        id: 'anthropic',
        name: 'Anthropic',
        configured: true,
        authSource: 'stored',
        usingOAuth: true,
        supportsOAuth: true,
        supportsApiKey: true,
        isSubscription: true,
        isCustom: false
      }
    ]

    const setApiKey = vi.fn(async (providerId: string) => {
      providers = providers.map((p) =>
        p.id === providerId ? { ...p, configured: true, authSource: 'stored', usingOAuth: false } : p
      )
    })
    const logoutProvider = vi.fn(async (providerId: string) => {
      providers = providers.map((p) =>
        p.id === providerId ? { ...p, configured: false, authSource: 'none', usingOAuth: false } : p
      )
    })

    ;(window as unknown as { piframe: unknown }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => env),
        setProjectTrust: vi.fn(async () => env),
        reloadResources: vi.fn(async () => env),
        listProviders: vi.fn(async () => providers),
        setApiKey,
        logoutProvider,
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
        list: vi.fn(async () => [])
      },
      app: {
        openExternal: vi.fn(async () => undefined),
        getRuntimeInfo: vi.fn(async () => ({
          appVersion: '0.1.0',
          electronVersion: '45.8.2',
          chromeVersion: '146.0.7680.172',
          nodeVersion: '22.22.0',
          platform: 'darwin',
          arch: 'arm64',
          license: 'MIT',
          repositoryUrl: 'https://github.com/s3298321/piframe'
        }))
      }
    }

    await act(async () => {
      root.render(
        <SettingsModal
          initialTab="providers"
          projectPath="/project"
          settings={DEFAULT_PROJECT_SETTINGS}
          theme="bond"
          onThemeChange={vi.fn(async () => undefined)}
          onUpdateSettings={vi.fn(async () => undefined)}
          onClose={vi.fn()}
        />
      )
    })
    await flushReact()

    const findCard = (subtitle: string): HTMLElement => {
      const card = Array.from(document.body.querySelectorAll<HTMLElement>('.settings-card')).find(
        (c) => c.textContent?.includes(subtitle)
      )
      expect(card).toBeDefined()
      return card!
    }

    // 1. OpenAI API Key card (configured via stored API key)
    const openaiApiCard = findCard('openai · API Key')
    const openaiInput = openaiApiCard.querySelector('input[type="password"]') as HTMLInputElement
    const openaiSaveBtn = openaiApiCard.querySelector('button[type="submit"]') as HTMLButtonElement
    const openaiForm = openaiApiCard.querySelector('form') as HTMLFormElement
    const openaiRemoveBtn = Array.from(openaiApiCard.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Remove'
    ) as HTMLButtonElement

    expect(openaiInput.value).toBe('•'.repeat(24))
    expect(openaiSaveBtn.disabled).toBe(true)
    expect(openaiApiCard.textContent).not.toContain('Sign out')
    expect(openaiRemoveBtn).toBeDefined()
    expect(openaiRemoveBtn.querySelector('svg path')?.getAttribute('d')).toBe(
      'm6 6 12 12M6 18 18 6'
    )

    // Submitting without typing a new key does not overwrite the stored key with dots
    await act(async () => {
      openaiForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(setApiKey).not.toHaveBeenCalled()

    // 2. OAuth-configured Anthropic still shows Sign out on OAuth card, and empty input on API Key card
    const anthropicOAuthCard = findCard('anthropic · OAuth')
    expect(anthropicOAuthCard.textContent).toContain('Sign out')
    expect(anthropicOAuthCard.textContent).not.toContain('Remove')

    const anthropicApiCard = findCard('anthropic · API Key')
    const anthropicApiInput = anthropicApiCard.querySelector(
      'input[type="password"]'
    ) as HTMLInputElement
    expect(anthropicApiInput.value).toBe('')

    // 3. Focusing clears the masked dots; blurring while empty restores them
    await act(async () => {
      openaiInput.focus()
    })
    expect(openaiInput.value).toBe('')

    await act(async () => {
      openaiInput.blur()
    })
    expect(openaiInput.value).toBe('•'.repeat(24))

    // 4. Focusing, typing a replacement key, and saving calls setApiKey and restores masked dots
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      openaiInput.focus()
    })
    await act(async () => {
      valueSetter?.call(openaiInput, 'sk-new-secret-key')
      openaiInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(openaiSaveBtn.disabled).toBe(false)

    await act(async () => {
      openaiForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushReact()

    expect(setApiKey).toHaveBeenCalledWith('openai', 'sk-new-secret-key')
    expect(openaiInput.value).toBe('•'.repeat(24))
    expect(openaiSaveBtn.disabled).toBe(true)

    // 5. Clicking Remove logs out the provider and clears the prefilled dots
    const removeBtnNow = Array.from(findCard('openai · API Key').querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Remove'
    ) as HTMLButtonElement
    await act(async () => {
      removeBtnNow.click()
    })
    await flushReact()

    expect(logoutProvider).toHaveBeenCalledWith('openai')
    const unconfiguredOpenaiCard = findCard('openai · API Key')
    const unconfiguredInput = unconfiguredOpenaiCard.querySelector(
      'input[type="password"]'
    ) as HTMLInputElement
    expect(unconfiguredInput.value).toBe('')
    expect(unconfiguredOpenaiCard.textContent).toContain('Not configured')
    expect(unconfiguredOpenaiCard.textContent).not.toContain('Remove')
  })

  it('renders the Dictation card in the Chat tab and persists provider/model selection', async () => {
    const onUpdateSettings = vi.fn(async () => undefined)
    ;(window as unknown as { piframe: unknown }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => ({
          agentDir: '/tmp/.pi/agent',
          sdkVersion: '1.11.0',
          trust: { state: 'not_needed', detectedPaths: [] },
          loadedExtensionCount: 0,
          loadedSkillCount: 0,
          loadedPromptCount: 0,
          diagnostics: []
        })),
        listProviders: vi.fn(async () => []),
        listModels: vi.fn(async () => []),
        listCustomProviders: vi.fn(async () => []),
        listPackages: vi.fn(async () => []),
        listCommands: vi.fn(async () => []),
        onAuthFlowEvent: vi.fn(() => () => {})
      },
      extensions: {
        list: vi.fn(async () => [])
      },
      voice: {
        listProviders: vi.fn(async () => [])
      },
      dictation: {
        listProviders: vi.fn(async () => [
          {
            id: 'openai',
            name: 'OpenAI',
            transport: 'webrtc-sdp',
            available: true,
            defaultModel: 'gpt-live-transcribe',
            models: [
              { id: 'gpt-live-transcribe', name: 'GPT Live Transcribe', transport: 'webrtc-sdp' },
              { id: 'gpt-4o-transcribe', name: 'GPT-4o Transcribe', transport: 'webrtc-sdp' }
            ]
          },
          {
            id: 'groq',
            name: 'Groq',
            transport: 'batch-audio',
            available: true,
            defaultModel: 'whisper-large-v3-turbo',
            models: [
              {
                id: 'whisper-large-v3-turbo',
                name: 'Whisper Large v3 Turbo',
                transport: 'batch-audio'
              },
              { id: 'whisper-large-v3', name: 'Whisper Large v3', transport: 'batch-audio' }
            ]
          }
        ])
      },
      app: {
        openExternal: vi.fn(async () => undefined),
        getRuntimeInfo: vi.fn(async () => ({
          appVersion: '0.1.0',
          electronVersion: '45.8.2',
          chromeVersion: '146.0.7680.172',
          nodeVersion: '22.22.0',
          platform: 'darwin',
          arch: 'arm64',
          license: 'MIT',
          repositoryUrl: 'https://github.com/s3298321/piframe'
        }))
      }
    }

    await act(async () => {
      root.render(
        <SettingsModal
          initialTab="chat"
          projectPath="/tmp/project"
          settings={{ ...DEFAULT_PROJECT_SETTINGS }}
          theme="bond"
          onThemeChange={async () => undefined}
          onUpdateSettings={onUpdateSettings}
          onClose={() => undefined}
        />
      )
    })
    await flushReact()

    const providerSelect = document.body.querySelector(
      'select[aria-label="Dictation provider"]'
    ) as HTMLSelectElement | null
    const modelSelect = document.body.querySelector(
      'select[aria-label="Dictation model"]'
    ) as HTMLSelectElement | null

    expect(providerSelect).not.toBeNull()
    expect(modelSelect).not.toBeNull()
    expect(providerSelect?.value).toBe('openai')
    expect(modelSelect?.value).toBe('gpt-live-transcribe')

    const selectSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    await act(async () => {
      selectSetter?.call(providerSelect, 'groq')
      providerSelect?.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(onUpdateSettings).toHaveBeenCalledWith(
      {
        dictationProvider: 'groq',
        dictationModel: 'whisper-large-v3-turbo'
      },
      'global'
    )
  })

  it('separates providers into Connected and Available sections and keeps unconfigured split modes in order', async () => {
    const env: PiEnvironmentInfo = {
      agentDir: '/Users/dev/.pi/agent',
      sdkVersion: '1.11.0',
      trust: { state: 'approved', detectedPaths: [], source: 'pi-trust-store' },
      loadedExtensionCount: 0,
      loadedSkillCount: 0,
      loadedPromptCount: 0,
      diagnostics: []
    }
    const providers: PiProviderInfo[] = [
      {
        id: 'amazon-bedrock',
        name: 'Amazon Bedrock',
        configured: false,
        authSource: 'none',
        usingOAuth: false,
        supportsOAuth: false,
        supportsApiKey: true,
        isSubscription: false,
        isCustom: false
      },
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
      },
      {
        id: 'openai',
        name: 'OpenAI',
        configured: true,
        authSource: 'stored',
        usingOAuth: false,
        supportsOAuth: true,
        supportsApiKey: true,
        isSubscription: false,
        isCustom: false
      },
      {
        id: 'openai-codex',
        name: 'OpenAI Codex',
        configured: true,
        authSource: 'stored',
        usingOAuth: true,
        supportsOAuth: true,
        supportsApiKey: false,
        isSubscription: true,
        isCustom: false
      }
    ]

    ;(window as unknown as { piframe: unknown }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => env),
        setProjectTrust: vi.fn(async () => env),
        reloadResources: vi.fn(async () => env),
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
        listPackages: vi.fn(async () => []),
        installPackage: vi.fn(async () => []),
        removePackage: vi.fn(async () => []),
        updatePackages: vi.fn(async () => []),
        onPackageProgress: vi.fn(() => () => {}),
        listCommands: vi.fn(async () => [])
      },
      extensions: {
        list: vi.fn(async () => [])
      },
      app: {
        openExternal: vi.fn(async () => undefined),
        getRuntimeInfo: vi.fn(async () => ({
          appVersion: '0.1.0',
          electronVersion: '45.8.2',
          chromeVersion: '146.0.7680.172',
          nodeVersion: '22.22.0',
          platform: 'darwin',
          arch: 'arm64',
          license: 'MIT',
          repositoryUrl: 'https://github.com/s3298321/piframe'
        }))
      }
    }

    await act(async () => {
      root.render(
        <SettingsModal
          initialTab="providers"
          projectPath="/project"
          settings={DEFAULT_PROJECT_SETTINGS}
          theme="bond"
          onThemeChange={vi.fn(async () => undefined)}
          onUpdateSettings={vi.fn(async () => undefined)}
          onClose={vi.fn()}
        />
      )
    })
    await flushReact()

    const connectedSection = document.body.querySelector<HTMLElement>(
      '[data-provider-section="connected"]'
    )
    const availableSection = document.body.querySelector<HTMLElement>(
      '[data-provider-section="available"]'
    )
    expect(connectedSection).not.toBeNull()
    expect(availableSection).not.toBeNull()

    expect(connectedSection!.querySelector('strong')?.textContent).toBe('Connected (2)')
    expect(availableSection!.querySelector('strong')?.textContent).toBe('Available (4)')

    const cardSubtitles = (section: HTMLElement): string[] =>
      Array.from(section.querySelectorAll('.settings-card')).map(
        (card) => card.querySelector('.meta')?.textContent?.trim() ?? ''
      )

    expect(cardSubtitles(connectedSection!)).toEqual(['openai · API Key', 'openai-codex'])
    expect(cardSubtitles(availableSection!)).toEqual([
      'amazon-bedrock',
      'anthropic · OAuth',
      'anthropic · API Key',
      'openai · OAuth'
    ])

    // Filtering hides empty sections and shows empty state when nothing matches
    const searchInput = document.body.querySelector('input.settings-search') as HTMLInputElement
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      valueSetter?.call(searchInput, 'bedrock')
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
    })

    expect(document.body.querySelector('[data-provider-section="connected"]')).toBeNull()
    expect(
      document.body
        .querySelector('[data-provider-section="available"] strong')
        ?.textContent
    ).toBe('Available (1)')

    await act(async () => {
      valueSetter?.call(searchInput, 'nonexistent-provider')
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
    })

    expect(document.body.querySelector('[data-provider-section="connected"]')).toBeNull()
    expect(document.body.querySelector('[data-provider-section="available"]')).toBeNull()
    expect(document.body.textContent).toContain('No providers match')
  })

  it('shows built-in extensions in both Project and Global Extensions sub-tabs on a clean project, keeps MCP static until Check is clicked, and supports Project/Global Codemode settings', async () => {
    const env: PiEnvironmentInfo = {
      agentDir: '/Users/dev/.pi/agent',
      sdkVersion: '1.11.0',
      trust: { state: 'approved', detectedPaths: [], source: 'pi-trust-store' },
      loadedExtensionCount: 0,
      loadedSkillCount: 0,
      loadedPromptCount: 0,
      diagnostics: []
    }

    const builtins = [
      {
        id: 'mcp' as const,
        name: 'MCP',
        description: 'Connects MCP servers',
        globalEnabled: true,
        projectOverride: 'inherit' as const,
        effectiveEnabled: true,
        settingsTabId: 'mcp' as const
      },
      {
        id: 'codemode' as const,
        name: 'Codemode',
        description: 'Sandboxed JS tool scripting',
        globalEnabled: true,
        projectOverride: 'inherit' as const,
        effectiveEnabled: true,
        settingsTabId: 'codemode' as const
      },
      {
        id: 'tool-search' as const,
        name: 'Tool Search',
        description: 'Deferred tool loading',
        globalEnabled: true,
        projectOverride: 'inherit' as const,
        effectiveEnabled: true
      }
    ]

    const probeMcpServers = vi.fn(async () => ({
      globalConfigPath: '/Users/dev/.pi/agent/mcp.json',
      projectConfigPath: '/Users/dev/project/.pi/mcp.json',
      hasProject: true,
      projectTrusted: true,
      builtinMcpEnabled: true,
      autoEnableCodemode: { effective: true },
      servers: [
        {
          name: 'docs',
          scope: 'global' as const,
          source: '/Users/dev/.pi/agent/mcp.json',
          enabled: true,
          exposure: 'codemode' as const,
          transportSummary: 'npx docs-mcp',
          config: { transport: 'stdio' as const, command: 'npx', args: ['docs-mcp'] },
          connectionState: 'connected' as const,
          tools: [
            {
              name: 'search',
              description: 'Search docs',
              effectiveExposure: 'codemode' as const,
              overridden: false
            }
          ],
          hasResources: false,
          usesOAuth: false,
          hasStoredOAuthCredentials: false
        }
      ],
      errors: []
    }))

    const getMcpState = vi.fn(async () => ({
      globalConfigPath: '/Users/dev/.pi/agent/mcp.json',
      projectConfigPath: '/Users/dev/project/.pi/mcp.json',
      hasProject: true,
      projectTrusted: true,
      builtinMcpEnabled: true,
      autoEnableCodemode: { effective: true },
      servers: [
        {
          name: 'docs',
          scope: 'global' as const,
          source: '/Users/dev/.pi/agent/mcp.json',
          enabled: true,
          exposure: 'codemode' as const,
          transportSummary: 'npx docs-mcp',
          config: { transport: 'stdio' as const, command: 'npx', args: ['docs-mcp'] },
          connectionState: 'idle' as const,
          tools: [],
          hasResources: false,
          usesOAuth: false,
          hasStoredOAuthCredentials: false
        }
      ],
      errors: []
    }))

    const setBuiltinExtensionState = vi.fn(async () => builtins)
    const updateCodemodeSettings = vi.fn(async () => ({
      hasProject: true,
      projectTrusted: true,
      global: { defaultActiveCodemode: null, defaultActiveToolSearch: null },
      project: { mode: 'only' as const, defaultActiveCodemode: null, defaultActiveToolSearch: null },
      effective: {
        mode: 'only' as const,
        inlineBudget: 0,
        defaultActiveCodemode: false,
        defaultActiveToolSearch: false,
        defaultToolsConfigured: ['read', 'bash', 'edit', 'write']
      }
    }))

    ;(window as unknown as { piframe: unknown }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => env),
        setProjectTrust: vi.fn(async () => env),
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
        listBuiltinExtensions: vi.fn(async () => builtins),
        setBuiltinExtensionState,
        setExtensionEnabled: vi.fn(async () => []),
        getCodemodeSettings: vi.fn(async () => ({
          hasProject: true,
          projectTrusted: true,
          global: { defaultActiveCodemode: null, defaultActiveToolSearch: null },
          project: { defaultActiveCodemode: null, defaultActiveToolSearch: null },
          effective: {
            mode: 'on' as const,
            inlineBudget: 0,
            defaultActiveCodemode: false,
            defaultActiveToolSearch: false,
            defaultToolsConfigured: ['read', 'bash', 'edit', 'write']
          }
        })),
        updateCodemodeSettings,
        getMcpState,
        probeMcpServers,
        closeMcpProbes: vi.fn(async () => undefined),
        saveMcpServer: vi.fn(),
        removeMcpServer: vi.fn(),
        updateMcpServerPatch: vi.fn(),
        setMcpAutoEnableCodemode: vi.fn(),
        startMcpOAuthLogin: vi.fn(),
        submitMcpOAuthRedirect: vi.fn(),
        cancelMcpOAuthLogin: vi.fn(),
        logoutMcpServer: vi.fn(),
        onMcpAuthFlowEvent: vi.fn(() => () => {}),
        listCommands: vi.fn(async () => [])
      },
      extensions: {
        list: vi.fn(async () => [])
      }
    }

    await act(async () => {
      root.render(
        <SettingsModal
          initialTab="extensions"
          projectPath="/Users/dev/project"
          settings={DEFAULT_PROJECT_SETTINGS}
          theme="bond"
          onThemeChange={vi.fn(async () => undefined)}
          onUpdateSettings={vi.fn(async () => undefined)}
          onClose={vi.fn()}
        />
      )
    })
    await flushReact()

    // Clean project: 0 Installed Packages, but 3 Built-in Extensions listed in This Project sub-tab
    expect(document.body.textContent).toContain('Installed Packages (0)')
    expect(document.body.textContent).toContain('Extensions (3)')
    expect(document.body.textContent).toContain('Built-in')
    expect(document.body.textContent).toContain('builtin:mcp')
    expect(document.body.textContent).toContain('builtin:codemode')
    expect(document.body.textContent).toContain('builtin:tool-search')

    // Switch Extensions to Global sub-tab -> built-ins also appear with global switch
    const globalBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('.pf-settings-scope-switch button')
    ).find((b) => b.textContent?.trim() === 'Global')!
    await act(async () => {
      globalBtn.click()
    })
    await flushReact()
    expect(document.body.textContent).toContain('Extensions (3)')
    const mcpSwitch = document.body.querySelector(
      'button[role="switch"][aria-label="Disable built-in extension MCP"]'
    ) as HTMLButtonElement
    expect(mcpSwitch).not.toBeNull()
    await act(async () => {
      mcpSwitch.click()
    })
    await flushReact()
    expect(setBuiltinExtensionState).toHaveBeenCalledWith('mcp', 'user', 'disabled')

    // Switch to MCP tab -> loads static state ONLY, never probes until user clicks Check
    const mcpTab = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('button.settings-modal-tab')
    ).find((b) => b.textContent?.trim() === 'MCP')!
    await act(async () => {
      mcpTab.click()
    })
    await flushReact()
    expect(getMcpState).toHaveBeenCalled()
    expect(probeMcpServers).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Not checked')

    // MCP tab has This Project / Global sub-tabs
    const mcpScopes = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('.pf-settings-scope-switch button')
    ).map((b) => b.textContent?.trim())
    expect(mcpScopes).toEqual(['This Project', 'Global'])

    // Clicking Check triggers on-demand probe
    const checkBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === 'Check'
    )!
    await act(async () => {
      checkBtn.click()
    })
    await flushReact()
    expect(probeMcpServers).toHaveBeenCalledWith('docs')
    expect(document.body.textContent).toContain('Connected · 1 tool')

    // Switch to Codemode tab -> has This Project / Global sub-tabs and updates codemode.mode
    const codemodeTab = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('button.settings-modal-tab')
    ).find((b) => b.textContent?.trim() === 'Codemode')!
    await act(async () => {
      codemodeTab.click()
    })
    await flushReact()
    const codemodeScopes = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('.pf-settings-scope-switch button')
    ).map((b) => b.textContent?.trim())
    expect(codemodeScopes).toEqual(['This Project', 'Global'])

    const modeSelect = document.body.querySelector(
      'select[aria-label="Codemode mode"]'
    ) as HTMLSelectElement
    expect(modeSelect).not.toBeNull()
    const selectSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    await act(async () => {
      selectSetter?.call(modeSelect, 'only')
      modeSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flushReact()
    expect(updateCodemodeSettings).toHaveBeenCalledWith('project', { mode: 'only' })
  })

  it('lists discovered Pi skills in Settings → Extensions and toggles them via setSkillEnabled', async () => {
    const env = {
      agentDir: '/Users/dev/.pi/agent',
      sdkVersion: '1.11.0',
      trust: { state: 'approved' as const, detectedPaths: [] },
      loadedExtensionCount: 0,
      loadedSkillCount: 1,
      loadedPromptCount: 0,
      diagnostics: []
    }

    const skillEntry = {
      id: 'user:/Users/dev/.pi/agent/skills/opencourse-authoring/SKILL.md',
      name: 'opencourse-authoring',
      description: 'Pedagogical guidance for creating OpenCourse courses.',
      filePath: '/Users/dev/.pi/agent/skills/opencourse-authoring/SKILL.md',
      baseDir: '/Users/dev/.pi/agent/skills/opencourse-authoring',
      scope: 'user' as const,
      origin: 'package' as const,
      packageSource: 'piframe-opencourse-creator',
      enabled: true,
      disableModelInvocation: false
    }

    const setSkillEnabled = vi.fn(async () => [{ ...skillEntry, enabled: false }])

    ;(window as unknown as { piframe: unknown }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => env),
        setProjectTrust: vi.fn(async () => env),
        reloadResources: vi.fn(async () => env),
        listProviders: vi.fn(async () => []),
        listModels: vi.fn(async () => []),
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
        listBuiltinExtensions: vi.fn(async () => []),
        setBuiltinExtensionState: vi.fn(async () => []),
        setExtensionEnabled: vi.fn(async () => []),
        listSkills: vi.fn(async () => [skillEntry]),
        setSkillEnabled,
        listCommands: vi.fn(async () => [])
      },
      extensions: {
        list: vi.fn(async () => []),
        onChanged: vi.fn(() => () => {}),
        callBackend: vi.fn(),
        onEvent: vi.fn(() => () => {})
      }
    }

    await act(async () => {
      root.render(
        <SettingsModal
          initialTab="extensions"
          projectPath={null}
          settings={null}
          theme="bond"
          onThemeChange={async () => {}}
          onUpdateSettings={async () => {}}
          onClose={() => {}}
        />
      )
    })
    await flushReact()

    expect(document.body.textContent).toContain('Skills (1)')
    expect(document.body.textContent).toContain('opencourse-authoring')
    expect(document.body.textContent).toContain('Package: piframe-opencourse-creator')

    const toggle = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Disable skill opencourse-authoring"]'
    )
    expect(toggle).not.toBeNull()
    await act(async () => {
      toggle!.click()
    })
    await flushReact()
    expect(setSkillEnabled).toHaveBeenCalledWith(skillEntry.filePath, 'user', false)
  })

  it('switches between Global and This Project scopes, aligns the header switch, shows override indicator, resets overrides, and disables switch without a project (D1–D4)', async () => {
    let resolvedState = {
      settings: {
        ...DEFAULT_PROJECT_SETTINGS,
        theme: 'panda' as 'bond' | 'panda',
        showHiddenFiles: true
      },
      globalSettings: {
        theme: 'bond' as const,
        textScale: 1,
        showHiddenFiles: false,
        hiddenRibbonWorkspaces: [] as string[],
        ribbonWorkspaceOrder: [] as string[],
        fileHandlerOverrides: {} as Record<string, string>,
        threadTitleGeneration: { ...DEFAULT_PROJECT_SETTINGS.threadTitleGeneration },
        voiceProvider: null,
        voiceModel: null,
        voiceId: null,
        dictationProvider: null,
        dictationModel: null
      },
      overriddenKeys: ['theme', 'showHiddenFiles'] as Array<'theme' | 'showHiddenFiles'>
    }

    let notifySettings!: () => void
    const getScopedSettings = vi.fn(async () => resolvedState)
    const resetProjectSettingOverride = vi.fn(async (keys: string | string[]) => {
      const list = Array.isArray(keys) ? keys : [keys]
      resolvedState = {
        ...resolvedState,
        settings: {
          ...resolvedState.settings,
          ...(list.includes('showHiddenFiles') ? { showHiddenFiles: false } : {}),
          ...(list.includes('theme') ? { theme: 'bond' } : {})
        },
        overriddenKeys: resolvedState.overriddenKeys.filter((k) => !list.includes(k))
      }
      return resolvedState
    })

    ;(window as unknown as { piframe: unknown }).piframe = {
      project: {
        getScopedSettings,
        onSettingsChanged: (notify: () => void) => {
          notifySettings = notify
          return () => {}
        },
        resetProjectSettingOverride
      },
      pi: {
        getEnvironment: vi.fn(async () => null),
        setProjectTrust: vi.fn(),
        reloadResources: vi.fn(),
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
        list: vi.fn(async () => []),
        onChanged: vi.fn(() => () => {}),
        callBackend: vi.fn(),
        onEvent: vi.fn(() => () => {})
      }
    }

    const onUpdateSettings = vi.fn(async () => undefined)
    const onThemeChange = vi.fn(async () => undefined)

    await act(async () => {
      root.render(
        <SettingsModal
          initialTab="appearance"
          projectPath="/project"
          settings={resolvedState.settings}
          theme={resolvedState.settings.theme}
          onThemeChange={onThemeChange}
          onUpdateSettings={onUpdateSettings}
          onClose={() => {}}
        />
      )
    })
    await flushReact()

    // Starts in Global scope (~/.piframe/settings.json); override badges hidden in global view
    expect(document.body.textContent).toContain('~/.piframe/settings.json')
    expect(document.body.querySelector('.settings-override-badge')).toBeNull()

    // Toggle Show hidden files in Global scope -> passes scope='global'
    const hiddenSwitchGlobal = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Show hidden files"]'
    )!
    await act(async () => {
      hiddenSwitchGlobal.click()
    })
    await flushReact()
    expect(onUpdateSettings).toHaveBeenCalledWith({ showHiddenFiles: true }, 'global')

    // Switch to "This Project" scope inside the shared SettingsHeader -> shows .piframe/settings.json, Overridden badges, and Reset to global
    const appearanceHeader = document.body.querySelector('.settings-modal-content > .pf-settings-header')!
    expect(appearanceHeader).not.toBeNull()
    expect(appearanceHeader.querySelector('h3')?.textContent).toBe('Appearance')
    const scopeGroup = appearanceHeader.querySelector('[role="group"][aria-label="Settings scope"]')!
    expect(scopeGroup).not.toBeNull()
    const scopeLabels = Array.from(scopeGroup.querySelectorAll('button')).map((b) =>
      b.textContent?.trim()
    )
    expect(scopeLabels).toEqual(['This Project', 'Global'])
    const projectScopeBtn = Array.from(scopeGroup.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('This Project')
    )!
    await act(async () => {
      projectScopeBtn.click()
    })
    await flushReact()

    expect(document.body.textContent).toContain('.piframe/settings.json')
    expect(document.body.querySelectorAll('.settings-override-badge').length).toBeGreaterThanOrEqual(
      2
    )

    const original = resolvedState
    resolvedState = { ...original, overriddenKeys: [] }
    await act(async () => notifySettings())
    expect(document.body.querySelector('.settings-override-badge')).toBeNull()
    resolvedState = original
    await act(async () => notifySettings())
    expect(document.body.querySelector('.settings-override-badge')).not.toBeNull()

    // Clicking a theme option in project scope passes scope='project'
    const bondThemeBtn = Array.from(document.body.querySelectorAll('.theme-option')).find((b) =>
      b.textContent?.includes('Bond')
    ) as HTMLButtonElement
    await act(async () => {
      bondThemeBtn.click()
    })
    await flushReact()
    expect(onThemeChange).toHaveBeenCalledWith('bond', 'project')

    // Resetting "show hidden files" override calls resetProjectSettingOverride and clears its badge
    const resetBtn = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Reset show hidden files to global"]'
    )!
    expect(resetBtn).not.toBeNull()
    await act(async () => {
      resetBtn.click()
    })
    await flushReact()
    expect(resetProjectSettingOverride).toHaveBeenCalledWith(['showHiddenFiles'])
    expect(
      document.body.querySelector('button[aria-label="Reset show hidden files to global"]')
    ).toBeNull()

    // When no project is open (projectPath=null), the scope switch buttons are disabled
    await act(async () => {
      root.render(
        <SettingsModal
          initialTab="appearance"
          projectPath={null}
          settings={DEFAULT_PROJECT_SETTINGS}
          theme="bond"
          onThemeChange={onThemeChange}
          onUpdateSettings={onUpdateSettings}
          onClose={() => {}}
        />
      )
    })
    await flushReact()

    const disabledGroup = document.body.querySelector(
      '[role="group"][aria-label="Settings scope"]'
    )!
    const buttons = Array.from(disabledGroup.querySelectorAll('button'))
    expect(buttons.length).toBe(2)
    expect(buttons.every((b) => b.disabled)).toBe(true)
  })

  it('places a dedicated Updates tab immediately before About, toggles opt-in checks, and shows dynamic app version in About', async () => {
    const env: PiEnvironmentInfo = {
      agentDir: '/Users/dev/.pi/agent',
      sdkVersion: '1.11.0',
      trust: { state: 'approved', detectedPaths: [], source: 'pi-trust-store' },
      loadedExtensionCount: 0,
      loadedSkillCount: 0,
      loadedPromptCount: 0,
      diagnostics: []
    }
    let updateListener: ((info: any) => void) | null = null
    let currentInfo = {
      status: { state: 'idle' as const },
      automatic: false,
      currentVersion: '0.4.2',
      checkedAt: null as number | null,
      downloadUrl: 'https://github.com/s3298321/piframe/releases'
    }
    const setUpdateAutomatic = vi.fn(async (automatic: boolean) => {
      currentInfo = { ...currentInfo, automatic }
      updateListener?.(currentInfo)
      return currentInfo
    })
    const checkUpdate = vi.fn(async () => {
      currentInfo = {
        ...currentInfo,
        checkedAt: Date.now(),
        status: {
          state: 'available',
          version: '0.5.0',
          size: 130_000_000,
          notesUrl: 'https://github.com/s3298321/piframe/releases/tag/v0.5.0',
          installable: true
        } as any
      }
      updateListener?.(currentInfo)
      return currentInfo
    })
    const installUpdate = vi.fn(async () => currentInfo)

    ;(window as unknown as { piframe: unknown }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => env),
        setProjectTrust: vi.fn(async () => env),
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
        list: vi.fn(async () => []),
        callBackend: vi.fn(async () => ({})),
        settings: {
          getAll: vi.fn(async () => ({})),
          get: vi.fn(async () => undefined),
          set: vi.fn(async () => undefined),
          delete: vi.fn(async () => undefined),
          reset: vi.fn(async () => undefined),
          getSecretStatus: vi.fn(async () => ({ key: '', configured: false, source: 'none' })),
          listSecrets: vi.fn(async () => []),
          setSecret: vi.fn(async () => ({ key: '', configured: true, source: 'file' })),
          deleteSecret: vi.fn(async () => undefined),
          onChange: vi.fn(() => () => {})
        }
      },
      app: {
        openExternal: vi.fn(async () => undefined),
        getUpdate: vi.fn(async () => currentInfo),
        checkUpdate,
        setUpdateAutomatic,
        installUpdate,
        onUpdateChanged: vi.fn((cb: (info: any) => void) => {
          updateListener = cb
          return () => {
            updateListener = null
          }
        })
      },
      voice: { listProviders: vi.fn(async () => []) },
      dictation: { listProviders: vi.fn(async () => []) }
    }

    await act(async () => {
      root.render(
        <SettingsModal
          initialTab="updates"
          projectPath="/project"
          settings={DEFAULT_PROJECT_SETTINGS}
          theme="bond"
          onThemeChange={async () => {}}
          onUpdateSettings={async () => {}}
          onClose={() => {}}
        />
      )
    })
    await flushReact()

    const tabLabels = Array.from(document.body.querySelectorAll('button.settings-modal-tab')).map(
      (b) => b.textContent?.trim()
    )
    expect(tabLabels.slice(-2)).toEqual(['Updates', 'About'])
    expect(document.body.textContent).toContain('0.4.2')

    const autoSwitch = document.body.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Check for updates automatically"]'
    )!
    expect(autoSwitch).not.toBeNull()
    expect(autoSwitch.getAttribute('aria-checked')).toBe('false')
    await act(async () => {
      autoSwitch.click()
    })
    await flushReact()
    expect(setUpdateAutomatic).toHaveBeenCalledWith(true)

    const checkBtn = document.body.querySelector<HTMLButtonElement>('button.settings-update-check')!
    expect(checkBtn).not.toBeNull()
    await act(async () => {
      checkBtn.click()
    })
    await flushReact()
    expect(checkUpdate).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain('piframe 0.5.0 is available')

    const installBtn = document.body.querySelector<HTMLButtonElement>(
      'button.settings-update-install'
    )!
    expect(installBtn).not.toBeNull()
    await act(async () => {
      installBtn.click()
    })
    expect(installUpdate).toHaveBeenCalledTimes(1)

    // Switch to About tab and verify real currentVersion (not hardcoded 0.1.0)
    const aboutTab = Array.from(document.body.querySelectorAll('button.settings-modal-tab')).find(
      (b) => b.textContent?.trim() === 'About'
    ) as HTMLButtonElement
    await act(async () => {
      aboutTab.click()
    })
    await flushReact()
    expect(document.body.textContent).toContain('0.4.2')
  })

  it('expands OAuth sign-in inline inside the matching provider card and preserves prompts emitted before startOAuthLogin resolves', async () => {
    let authHandler: ((event: any) => void) | null = null
    const startOAuthLogin = vi.fn(async () => {
      // Simulate real Main-process race where the first prompt event arrives before the invoke reply resolves
      authHandler?.({
        type: 'prompt',
        flowId: 'flow-codex-1',
        providerId: 'openai-codex',
        promptId: 'p1',
        message: 'Select OpenAI Codex login method:',
        options: [
          { id: 'browser', label: 'Browser login (default)' },
          { id: 'device', label: 'Device code login (headless)' }
        ]
      })
      return { flowId: 'flow-codex-1' }
    })
    const submitOAuthCode = vi.fn(async () => undefined)
    const cancelOAuthFlow = vi.fn(async () => undefined)

    ;(window as unknown as { piframe: unknown }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => ({
          agentDir: '/Users/dev/.pi/agent',
          sdkVersion: '1.11.0',
          trust: { state: 'approved', detectedPaths: [], source: 'pi-trust-store' },
          loadedExtensionCount: 0,
          loadedSkillCount: 0,
          loadedPromptCount: 0,
          diagnostics: []
        })),
        listProviders: vi.fn(async () => [
          {
            id: 'openai-codex',
            name: 'OpenAI Codex',
            configured: false,
            usingOAuth: false,
            supportsOAuth: true,
            supportsApiKey: false,
            authSource: 'none'
          }
        ]),
        listCustomProviders: vi.fn(async () => []),
        listPackages: vi.fn(async () => []),
        listCommands: vi.fn(async () => []),
        setApiKey: vi.fn(),
        logoutProvider: vi.fn(),
        startOAuthLogin,
        submitOAuthCode,
        cancelOAuthFlow,
        onAuthFlowEvent: vi.fn((cb: (event: any) => void) => {
          authHandler = cb
          return () => {
            authHandler = null
          }
        }),
        discoverCustomEndpointModels: vi.fn(),
        saveCustomProvider: vi.fn(),
        deleteCustomProvider: vi.fn(),
        installPackage: vi.fn(),
        removePackage: vi.fn(),
        updatePackages: vi.fn(),
        reloadResources: vi.fn(),
        setProjectTrust: vi.fn()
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
          projectPath="/tmp/project"
          theme="bond"
          settings={null}
          onThemeChange={vi.fn(async () => undefined)}
          onUpdateSettings={vi.fn(async () => undefined)}
          onClose={vi.fn()}
        />
      )
    })
    await flushReact()

    const codexCard = Array.from(document.body.querySelectorAll<HTMLElement>('.settings-card')).find(
      (c) => c.textContent?.includes('OpenAI Codex')
    )!
    expect(codexCard).toBeDefined()

    const signInBtn = Array.from(codexCard.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Sign in with OAuth')
    ) as HTMLButtonElement
    await act(async () => {
      signInBtn.click()
    })
    await flushReact()

    expect(startOAuthLogin).toHaveBeenCalledWith('openai-codex')

    // Still only 1 card (expanded inline inside OpenAI Codex, NOT a separate card on top)
    const cards = Array.from(document.body.querySelectorAll<HTMLElement>('.settings-card'))
    expect(cards).toHaveLength(1)
    expect(cards[0].classList.contains('settings-card-oauth-active')).toBe(true)
    expect(cards[0].querySelector('.settings-oauth-flow')).not.toBeNull()
    expect(cards[0].querySelector('.settings-oauth-options')).not.toBeNull()
    expect(cards[0].textContent).not.toContain('Starting sign-in…')

    const optionButtons = Array.from(
      cards[0].querySelectorAll<HTMLButtonElement>('.settings-oauth-options button')
    )
    expect(optionButtons.map((b) => b.textContent?.trim())).toEqual([
      'Browser login (default)',
      'Device code login (headless)'
    ])
    // Compact inline buttons (not full-width block buttons)
    expect(optionButtons.every((b) => !b.classList.contains('pf-btn--block'))).toBe(true)

    await act(async () => {
      optionButtons[0].click()
    })
    await flushReact()
    expect(submitOAuthCode).toHaveBeenCalledWith('flow-codex-1', 'p1', 'browser')

    const cancelBtn = Array.from(cards[0].querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Cancel'
    ) as HTMLButtonElement
    await act(async () => {
      cancelBtn.click()
    })
    await flushReact()
    expect(cancelOAuthFlow).toHaveBeenCalledWith('flow-codex-1')
    expect(document.body.querySelector('.settings-oauth-flow')).toBeNull()
  })

  it('keeps initialTab on an extension settings tab while extensions load asynchronously', async () => {
    const extListPromise = new Promise<PiframeExtensionDescriptor[]>((resolve) => {
      setTimeout(() => {
        resolve([
          {
            id: 'demo-ext',
            name: 'Demo Extension',
            scope: 'user',
            source: '/tmp/demo-ext',
            rootDir: '/tmp/demo-ext',
            hasPiExtension: false,
            hasPiframeManifest: true,
            hasBackend: false,
            enabled: true,
            fileHandlers: [],
            workspaces: [],
            chatBlocks: [],
            titleBarItems: [],
            settingsTabs: [
              {
                extensionId: 'demo-ext',
                id: 'demo-tab',
                tabKey: 'ext:demo-ext:demo-tab',
                label: 'Demo Tab',
                entryUrl: 'piframe-ext://demo-ext/settings.mjs'
              }
            ]
          }
        ])
      }, 20)
    })

    ;(window as unknown as { piframe: Record<string, unknown> }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => ({
          agentDir: '/tmp/pi',
          projectPath: '/tmp/project',
          trust: { state: 'approved', projectDir: '/tmp/project/.pi', reason: 'trusted' }
        })),
        listProviders: vi.fn(async () => []),
        listModels: vi.fn(async () => []),
        listVoiceProviders: vi.fn(async () => []),
        listDictationProviders: vi.fn(async () => []),
        listCustomProviders: vi.fn(async () => []),
        listPackages: vi.fn(async () => []),
        listBuiltinExtensions: vi.fn(async () => []),
        listSkills: vi.fn(async () => []),
        listCommands: vi.fn(async () => []),
        onAuthFlowEvent: vi.fn(() => () => {}),
        onPackageProgress: vi.fn(() => () => {})
      },
      extensions: {
        list: vi.fn(() => extListPromise),
        settingsGetAll: vi.fn(async () => ({})),
        settingsGet: vi.fn(async () => undefined),
        settingsSet: vi.fn(async () => undefined),
        settingsDelete: vi.fn(async () => undefined),
        settingsReset: vi.fn(async () => undefined),
        onSettingsChanged: vi.fn(() => () => {})
      },
      app: {
        openExternal: vi.fn(async () => undefined)
      }
    }

    const mockModuleLoader = vi.fn(async () => ({
      default: (container: HTMLElement) => {
        const el = document.createElement('div')
        el.textContent = 'Demo Extension Settings Loaded'
        container.appendChild(el)
        return () => el.remove()
      }
    }))

    await act(async () => {
      root.render(
        <SettingsModal
          initialTab="ext:demo-ext:demo-tab"
          projectPath="/tmp/project"
          theme="bond"
          settings={DEFAULT_PROJECT_SETTINGS}
          onThemeChange={vi.fn(async () => undefined)}
          onUpdateSettings={vi.fn(async () => undefined)}
          onClose={vi.fn()}
          moduleLoader={mockModuleLoader}
        />
      )
    })

    // Wait for async extensions.list() to resolve
    await act(async () => {
      await extListPromise
      await flushReact()
    })
    await flushReact()

    const activeTabBtn = document.body.querySelector('button.settings-modal-tab[aria-selected="true"]')
    expect(activeTabBtn?.textContent?.trim()).toBe('Demo Tab')
    expect(document.body.textContent).toContain('Demo Extension Settings Loaded')
  })

  it('displays global Chat Attachments stats in Settings -> Chat (even when project overrides are blocked) and confirms before Clean up all', async () => {
    const getAllAttachmentStats = vi.fn(async () => ({
      fileCount: 4,
      totalBytes: 3 * 1024 * 1024,
      sessionCount: 2
    }))
    const cleanupAllAttachments = vi.fn(async () => ({
      removedFiles: 4,
      freedBytes: 3 * 1024 * 1024,
      removedSessions: 2
    }))

    ;(window as unknown as { piframe: Record<string, unknown> }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => ({
          agentDir: '/tmp/pi',
          sdkVersion: '1.11.0',
          trust: { state: 'denied', detectedPaths: ['.pi/settings.json'] },
          loadedExtensionCount: 0,
          loadedSkillCount: 0,
          loadedPromptCount: 0,
          diagnostics: []
        })),
        listProviders: vi.fn(async () => []),
        listModels: vi.fn(async () => []),
        listCustomProviders: vi.fn(async () => []),
        listPackages: vi.fn(async () => []),
        listBuiltinExtensions: vi.fn(async () => []),
        listSkills: vi.fn(async () => []),
        listCommands: vi.fn(async () => []),
        getAllAttachmentStats,
        cleanupAllAttachments,
        onEvent: vi.fn(() => () => {}),
        onAuthFlowEvent: vi.fn(() => () => {}),
        onPackageProgress: vi.fn(() => () => {})
      },
      project: {
        getScopedSettings: vi.fn(async () => ({
          settings: DEFAULT_PROJECT_SETTINGS,
          globalSettings: DEFAULT_PROJECT_SETTINGS,
          overriddenKeys: [],
          providerOverridesAllowed: false
        }))
      },
      voice: { listProviders: vi.fn(async () => []) },
      dictation: { listProviders: vi.fn(async () => []) },
      extensions: { list: vi.fn(async () => []) },
      app: { openExternal: vi.fn(async () => undefined) }
    }

    const onClose = vi.fn()
    await act(async () => {
      root.render(
        <SettingsModal
          initialTab="chat"
          projectPath="/tmp/project"
          theme="bond"
          settings={DEFAULT_PROJECT_SETTINGS}
          onThemeChange={vi.fn(async () => undefined)}
          onUpdateSettings={vi.fn(async () => undefined)}
          onClose={onClose}
        />
      )
    })
    await flushReact()

    expect(getAllAttachmentStats).toHaveBeenCalled()
    expect(document.body.textContent).toContain('Chat Attachments')
    expect(document.body.textContent).toContain('4 files across 2 sessions')

    const cleanAllBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.trim() === 'Clean up all'
    )!
    expect(cleanAllBtn).toBeDefined()
    expect(cleanAllBtn.disabled).toBe(false)

    // Clicking opens ConfirmDialog; Escape closes ONLY ConfirmDialog, NOT SettingsModal
    await act(async () => {
      cleanAllBtn.click()
    })
    await flushReact()
    expect(document.body.querySelector('[role="alertdialog"], [role="dialog"]')).not.toBeNull()
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    await flushReact()
    expect(onClose).not.toHaveBeenCalled()
    expect(cleanupAllAttachments).not.toHaveBeenCalled()

    // Clicking opens ConfirmDialog; Cancel does not delete
    await act(async () => {
      cleanAllBtn.click()
    })
    await flushReact()
    const cancelBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.trim() === 'Cancel'
    )!
    expect(cancelBtn).toBeDefined()
    await act(async () => {
      cancelBtn.click()
    })
    expect(cleanupAllAttachments).not.toHaveBeenCalled()

    // Confirming cleans up all attachments and updates display
    await act(async () => {
      cleanAllBtn.click()
    })
    await flushReact()
    const confirmBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button, [role="dialog"] button')
    ).find((btn) => btn.textContent?.trim() === 'Clean up all' && btn !== cleanAllBtn)!
    expect(confirmBtn).toBeDefined()
    await act(async () => {
      confirmBtn.click()
    })
    await flushReact()

    expect(cleanupAllAttachments).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain('No stored chat attachments')
    expect(cleanAllBtn.disabled).toBe(true)
  })

  it('lists Dictionary immediately after Appearance with no project scope switch and renders DictionarySettingsTab', async () => {
    ;(window as unknown as { piframe: Record<string, unknown> }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => ({
          agentDir: '/tmp/pi',
          sdkVersion: '1.11.0',
          trust: { state: 'approved', detectedPaths: [], source: 'pi-trust-store' },
          loadedExtensionCount: 0,
          loadedSkillCount: 0,
          loadedPromptCount: 0,
          diagnostics: []
        })),
        listProviders: vi.fn(async () => []),
        listModels: vi.fn(async () => []),
        listCustomProviders: vi.fn(async () => []),
        listPackages: vi.fn(async () => []),
        listBuiltinExtensions: vi.fn(async () => []),
        listSkills: vi.fn(async () => []),
        listCommands: vi.fn(async () => []),
        onAuthFlowEvent: vi.fn(() => () => {}),
        onPackageProgress: vi.fn(() => () => {})
      },
      extensions: {
        list: vi.fn(async () => [])
      },
      spellcheck: {
        getState: vi.fn(async () => ({ enabled: true, words: ['piframe'] })),
        setEnabled: vi.fn(async (enabled: boolean) => ({ enabled, words: ['piframe'] })),
        addWord: vi.fn(async (word: string) => ({
          ok: true,
          added: true,
          word,
          state: { enabled: true, words: ['piframe', word] }
        })),
        removeWord: vi.fn(async () => ({ enabled: true, words: [] })),
        onChanged: vi.fn(() => () => {})
      },
      app: {
        openExternal: vi.fn(async () => undefined)
      }
    }

    await act(async () => {
      root.render(
        <SettingsModal
          projectPath="/tmp/project"
          theme="bond"
          settings={DEFAULT_PROJECT_SETTINGS}
          onThemeChange={vi.fn(async () => undefined)}
          onUpdateSettings={vi.fn(async () => undefined)}
          onClose={vi.fn()}
        />
      )
    })
    await flushReact()

    const tabs = [...document.body.querySelectorAll<HTMLButtonElement>('button.settings-modal-tab')]
    const labels = tabs.map((btn) => btn.textContent?.trim())
    const appearanceIdx = labels.indexOf('Appearance')
    const dictionaryIdx = labels.indexOf('Dictionary')
    expect(appearanceIdx).toBeGreaterThanOrEqual(0)
    expect(dictionaryIdx).toBe(appearanceIdx + 1)

    await act(async () => {
      tabs[dictionaryIdx]!.click()
    })
    await flushReact()

    expect(document.body.querySelector('[aria-label="Settings scope"]')).toBeNull()
    expect(document.body.textContent).toContain('Custom Dictionary')
    expect(document.body.textContent).toContain('piframe')
  })
})
