// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PROJECT_SETTINGS, type ProjectSettings, type ProjectState, type ProjectTreeNode } from '../../src/shared/types'
import { App } from '../../src/renderer/App'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flushReact(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

describe('Chat project file links in App', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      }
    )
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
    vi.unstubAllGlobals()
  })

  it('auto-switches from another workspace to the main workspace only for files in the project', async () => {
    let settings: ProjectSettings = {
      ...DEFAULT_PROJECT_SETTINGS,
      chatOpen: true,
      activeWorkspaceId: 'mail',
      activeFilePath: 'notes.md',
      expandedFolders: []
    }

    let currentTree: ProjectTreeNode[] = [
      {
        path: 'docs',
        name: 'docs',
        kind: 'folder',
        extension: '',
        mtimeMs: 1,
        children: [
          {
            path: 'docs/report.md',
            name: 'report.md',
            kind: 'file',
            extension: 'md',
            mtimeMs: 1
          }
        ]
      },
      {
        path: 'BNP-Form.pdf',
        name: 'BNP-Form.pdf',
        kind: 'file',
        extension: 'pdf',
        mtimeMs: 1
      },
      {
        path: 'notes.md',
        name: 'notes.md',
        kind: 'file',
        extension: 'md',
        mtimeMs: 1
      }
    ]

    const projectState: ProjectState = {
      project: { path: '/Users/dev/project', name: 'project', lastOpenedAt: 1000 },
      settings,
      tree: currentTree
    }

    const updateSettings = vi.fn(async (patch: Partial<ProjectSettings>) => {
      settings = { ...settings, ...patch }
      return settings
    })
    const getTree = vi.fn(async () => currentTree)
    const openExternal = vi.fn(async () => undefined)

    ;(window as unknown as { piframe: unknown }).piframe = {
      app: {
        getTheme: vi.fn(async () => ({
          theme: 'bond',
          effectiveAppearance: 'dark',
          reducedTransparency: false
        })),
        onThemeChanged: vi.fn(() => () => {}),
        getWindowContext: vi.fn(async () => ({
          windowId: 1,
          initialWorkspaceId: null,
          isSecondaryWindow: false
        })),
        windowReady: vi.fn(),
        openExternal
      },
      project: {
        getState: vi.fn(async () => projectState),
        getRecent: vi.fn(async () => []),
        getTree,
        updateSettings,
        onSettingsChanged: vi.fn(() => () => {}),
        watch: vi.fn(() => () => {}),
        getFileLayerStatus: vi.fn(async () => ({
          registered: false,
          extensionId: null,
          label: null,
          initialized: false,
          locked: false,
          promptEntryUrl: null,
          protectedFileCount: 0
        })),
        onFileLayerStatusChanged: vi.fn(() => () => {})
      },
      files: {
        stat: vi.fn(),
        readText: vi.fn(),
        readBytes: vi.fn(),
        writeText: vi.fn(),
        writeBytes: vi.fn(),
        getAssetUrl: vi.fn(),
        revealInFinder: vi.fn()
      },
      nav: {
        setActiveFile: vi.fn(async () => undefined),
        getHistory: vi.fn(async () => [])
      },
      extensions: {
        list: vi.fn(async () => [
          {
            id: 'ext-mail',
            name: 'Mail',
            version: '1.0.0',
            enabled: true,
            source: 'user',
            dir: '/ext/mail',
            fileHandlers: [],
            chatBlocks: [],
            workspaces: [
              {
                extensionId: 'ext-mail',
                id: 'mail',
                label: 'Mail',
                entryUrl: 'piframe-ext://ext-mail/ws.mjs'
              }
            ]
          }
        ]),
        callBackend: vi.fn(),
        onEvent: vi.fn(() => () => {}),
        settings: {
          getAll: vi.fn(async () => ({})),
          get: vi.fn(async () => undefined),
          set: vi.fn(async () => undefined),
          delete: vi.fn(async () => undefined),
          reset: vi.fn(async () => undefined),
          getSecretStatus: vi.fn(async () => ({ configured: false })),
          listSecrets: vi.fn(async () => []),
          setSecret: vi.fn(async () => ({ configured: true })),
          deleteSecret: vi.fn(async () => undefined),
          onChange: vi.fn(() => () => {})
        }
      },
      pi: {
        getEnvironment: vi.fn(async () => ({
          agentDir: '/tmp/.pi/agent',
          sdkVersion: '1.10.0',
          trust: { state: 'approved', detectedPaths: [] },
          loadedExtensionCount: 0,
          loadedSkillCount: 0,
          loadedPromptCount: 0,
          diagnostics: []
        })),
        listSessions: vi.fn(async () => [
          {
            id: 'sess-1',
            sessionFile: '/tmp/sess-1.jsonl',
            title: 'Email import',
            createdAt: 1000,
            updatedAt: 1000,
            lastUserMessageAt: 1000,
            messageCount: 1,
            provider: 'anthropic',
            modelId: 'claude-sonnet-4-5',
            thinkingLevel: 'medium',
            status: 'idle'
          }
        ]),
        getSessionMessages: vi.fn(async () => [
          {
            id: 'a1',
            role: 'assistant',
            text: [
              'Saved [BNP-Form.pdf](BNP-Form.pdf),',
              '[Nested](docs/report.md),',
              '[Fresh](fresh.pdf),',
              '[Folder](docs),',
              '[Missing](missing.pdf),',
              '[Outside](/etc/hosts),',
              'and [Web](https://example.com).'
            ].join(' '),
            timestamp: 1000
          }
        ]),
        getPendingExtensionDialog: vi.fn(async () => null),
        getPendingChatBlockRequest: vi.fn(async () => null),
        listModels: vi.fn(async () => [
          {
            provider: 'anthropic',
            id: 'claude-sonnet-4-5',
            name: 'Claude Sonnet 4.5',
            reasoning: true,
            input: ['text'],
            contextWindow: 200000,
            maxTokens: 8192,
            available: true
          }
        ]),
        listCommands: vi.fn(async () => []),
        getLiveState: vi.fn(async () => null),
        setViewedSession: vi.fn(async () => undefined),
        onEvent: vi.fn(() => () => {})
      },
      voice: { listProviders: vi.fn(async () => []) },
      dictation: { listProviders: vi.fn(async () => []) },
      terminal: {
        setVisibility: vi.fn(),
        onToggle: vi.fn(() => () => {})
      }
    }

    await act(async () => {
      root.render(<App />)
    })
    await flushReact()
    await flushReact()

    const filesRibbonBtn = (): HTMLButtonElement =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Files"]')!
    const mailRibbonBtn = (): HTMLButtonElement =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Mail"]')!

    // Starts in Mail workspace, not Files workspace.
    expect(mailRibbonBtn().getAttribute('aria-pressed')).toBe('true')
    expect(filesRibbonBtn().getAttribute('aria-pressed')).toBe('false')

    const clickChatLink = async (label: string): Promise<void> => {
      const anchor = Array.from(container.querySelectorAll<HTMLAnchorElement>('.chat-answer a')).find(
        (a) => a.textContent === label
      )
      expect(anchor, `expected link "${label}"`).toBeDefined()
      await act(async () => {
        anchor!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      })
      await flushReact()
    }

    // Non-file / missing / external links MUST NOT switch away from Mail workspace.
    await clickChatLink('Folder')
    await clickChatLink('Missing')
    await clickChatLink('Outside')
    expect(mailRibbonBtn().getAttribute('aria-pressed')).toBe('true')
    expect(filesRibbonBtn().getAttribute('aria-pressed')).toBe('false')
    expect(updateSettings).not.toHaveBeenCalled()

    await clickChatLink('Web')
    expect(openExternal).toHaveBeenCalledWith('https://example.com')
    expect(mailRibbonBtn().getAttribute('aria-pressed')).toBe('true')
    expect(updateSettings).not.toHaveBeenCalled()

    // Clicking a file in the project switches to the main Files workspace and opens it.
    await clickChatLink('BNP-Form.pdf')
    expect(filesRibbonBtn().getAttribute('aria-pressed')).toBe('true')
    expect(updateSettings).toHaveBeenCalledWith(
      {
        activeFilePath: 'BNP-Form.pdf',
        activeWorkspaceId: 'files'
      },
      undefined
    )

    // Switch back to Mail, then click a nested project file -> expands parent folder and opens it.
    await act(async () => {
      mailRibbonBtn().click()
    })
    await flushReact()
    expect(mailRibbonBtn().getAttribute('aria-pressed')).toBe('true')

    await clickChatLink('Nested')
    expect(filesRibbonBtn().getAttribute('aria-pressed')).toBe('true')
    expect(updateSettings).toHaveBeenLastCalledWith(
      {
        activeFilePath: 'docs/report.md',
        activeWorkspaceId: 'files',
        expandedFolders: ['docs']
      },
      undefined
    )

    // Switch back to Mail, add a brand-new file to disk (before watcher updates), and click it.
    await act(async () => {
      mailRibbonBtn().click()
    })
    await flushReact()
    currentTree = [
      ...currentTree,
      {
        path: 'fresh.pdf',
        name: 'fresh.pdf',
        kind: 'file',
        extension: 'pdf',
        mtimeMs: 2
      }
    ]

    await clickChatLink('Fresh')
    expect(filesRibbonBtn().getAttribute('aria-pressed')).toBe('true')
    expect(updateSettings).toHaveBeenLastCalledWith(
      {
        activeFilePath: 'fresh.pdf',
        activeWorkspaceId: 'files'
      },
      undefined
    )
  })
})
