// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_VAULT_SETTINGS,
  type VaultSettings,
  type VaultState,
  type VaultTreeNode
} from '../../src/shared/types'
import type { FileHandlerContext } from '../../src/renderer/extensions/ExtensionHost'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../../src/renderer/extensions/ExtensionHost', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/extensions/ExtensionHost')>()
  return {
    ...actual,
    ExtensionMount: (props: { context: FileHandlerContext | { kind: string }; mountKey?: string }) => {
      return <div data-mock-mount={props.context.kind} data-mount-key={props.mountKey ?? ''} />
    }
  }
})

vi.mock('../../src/renderer/terminal/TerminalPanel', () => ({
  default: (props: { visible: boolean }) => (
    <div data-mock-terminal="" data-visible={String(props.visible)} />
  )
}))

import { App } from '../../src/renderer/App'

async function flushReact(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function setupAppMocks(initialOverrides: Partial<VaultSettings> = {}) {
  let settings: VaultSettings = {
    ...DEFAULT_VAULT_SETTINGS,
    chatOpen: true,
    activeWorkspaceId: 'files',
    activeFilePath: 'notes/a.md',
    expandedFolders: ['notes'],
    ...initialOverrides
  }

  let currentTree: VaultTreeNode[] = [
    {
      path: 'notes',
      name: 'notes',
      kind: 'folder',
      extension: '',
      children: [
        { path: 'notes/a.md', name: 'a.md', kind: 'file', extension: 'md', mtimeMs: 1 },
        { path: 'notes/b.md', name: 'b.md', kind: 'file', extension: 'md', mtimeMs: 2 }
      ]
    }
  ]

  const updateSettings = vi.fn(async (patch: Partial<VaultSettings>) => {
    settings = { ...settings, ...patch }
    return settings
  })

  const deleteFile = vi.fn(async (relPath: string) => {
    currentTree = currentTree.map((folder) =>
      folder.children
        ? { ...folder, children: folder.children.filter((c) => c.path !== relPath) }
        : folder
    )
  })

  const vaultState: VaultState = {
    vault: { path: '/Users/dev/vault', name: 'my-vault', lastOpenedAt: 1000 },
    settings,
    tree: currentTree
  }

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
      openExternal: vi.fn(async () => undefined)
    },
    vault: {
      getState: vi.fn(async () => vaultState),
      getRecent: vi.fn(async () => []),
      getTree: vi.fn(async () => currentTree),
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
      createFile: vi.fn(),
      createFolder: vi.fn(),
      rename: vi.fn(),
      delete: deleteFile,
      move: vi.fn(),
      revealInFinder: vi.fn()
    },
    nav: {
      setActiveFile: vi.fn(async () => undefined),
      setActiveWorkspace: vi.fn(async () => undefined),
      getHistory: vi.fn(async () => [])
    },
    extensions: {
      list: vi.fn(async () => [
        {
          id: 'piframe-markdown',
          name: 'Markdown',
          version: '1.0.0',
          sourcePath: '/ext/piframe-markdown',
          scope: 'global',
          origin: 'local',
          hasPiExtension: true,
          enabled: true,
          fileHandlers: [
            {
              extensionId: 'piframe-markdown',
              id: 'markdown',
              label: 'Markdown Editor',
              extensions: ['.md'],
              entryUrl: 'piframe-ext://piframe-markdown/editor.mjs'
            }
          ],
          workspaces: [
            {
              extensionId: 'piframe-organizer',
              id: 'organizer',
              label: 'Organizer',
              entryUrl: 'piframe-ext://piframe-organizer/workspace.mjs'
            }
          ],
          chatBlocks: [],
          settingsTabs: []
        }
      ]),
      onChanged: vi.fn(() => () => {}),
      callBackend: vi.fn(),
      onEvent: vi.fn(() => () => {}),
      settings: {
        getAll: vi.fn(async () => ({})),
        get: vi.fn(async () => undefined),
        set: vi.fn(async () => undefined),
        delete: vi.fn(async () => undefined),
        reset: vi.fn(async () => undefined),
        getSecretStatus: vi.fn(async () => ({ key: '', configured: false, source: 'none' })),
        listSecrets: vi.fn(async () => []),
        setSecret: vi.fn(async () => ({ key: '', configured: true, source: 'store' })),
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
      listProviders: vi.fn(async () => []),
      listModels: vi.fn(async () => []),
      listCommands: vi.fn(async () => []),
      getLiveState: vi.fn(async () => null),
      listSessions: vi.fn(async () => []),
      getSessionMessages: vi.fn(async () => []),
      onEvent: vi.fn(() => () => {})
    }
  }

  return { updateSettings, deleteFile, getSettings: () => settings }
}

describe('Closeable file workspace in App', () => {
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
    document.body.innerHTML = ''
    delete (window as unknown as { piframe?: unknown }).piframe
    vi.unstubAllGlobals()
  })

  it('respects activeFilePath=null on startup without auto-opening a file, disables ChatToggle, and keeps Terminal outside center column', async () => {
    setupAppMocks({ activeFilePath: null, chatOpen: true, terminalOpen: true })

    await act(async () => {
      root.render(<App />)
    })
    await flushReact()

    const center = container.querySelector<HTMLElement>('.piframe-center-column')!
    expect(center.dataset.collapsed).toBe('true')

    const chatHost = container.querySelector<HTMLElement>('.piframe-chat-host')!
    expect(chatHost.dataset.expanded).toBe('true')
    expect(chatHost.dataset.open).toBe('true')

    const aside = container.querySelector<HTMLElement>('aside.sidechat')!
    expect(aside.dataset.expanded).toBe('true')
    expect(container.querySelector('.sidechat-sessions')).toBeTruthy()
    expect(container.querySelector('.sidechat-back')).toBeNull()

    const chatToggle = container.querySelector<HTMLButtonElement>('button.chat-chip')!
    expect(chatToggle.disabled).toBe(true)

    // Terminal sits inside .piframe-main-stage outside the collapsed .piframe-center-column
    const terminal = container.querySelector<HTMLElement>('[data-mock-terminal]')!
    expect(terminal).toBeTruthy()
    expect(terminal.closest('.piframe-main-stage')).toBeTruthy()
    expect(terminal.closest('.piframe-center-column')).toBeNull()
  })

  it('closes active file via header X button (auto-opening hidden chat), then reopens on sidebar click', async () => {
    const { updateSettings } = setupAppMocks({ activeFilePath: 'notes/a.md', chatOpen: false })

    await act(async () => {
      root.render(<App />)
    })
    await flushReact()

    expect(container.querySelector<HTMLElement>('.piframe-center-column')?.dataset.collapsed).toBe('false')
    expect(container.querySelector<HTMLButtonElement>('button.chat-chip')?.disabled).toBe(false)

    // Click Close file (X) in core file header
    const closeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Close file"]')!
    expect(closeBtn).toBeTruthy()
    await act(async () => {
      closeBtn.click()
    })
    await flushReact()

    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ activeFilePath: null, chatOpen: true }),
      undefined
    )
    expect(container.querySelector<HTMLElement>('.piframe-center-column')?.dataset.collapsed).toBe('true')
    expect(container.querySelector<HTMLElement>('.piframe-chat-host')?.dataset.expanded).toBe('true')
    expect(container.querySelector<HTMLButtonElement>('button.chat-chip')?.disabled).toBe(true)

    // Reopen a file via sidebar click
    const fileBtn = container.querySelector<HTMLButtonElement>(
      '[data-tree-path="notes/b.md"] button.writing-tree-label'
    )!
    expect(fileBtn).toBeTruthy()
    await act(async () => {
      fileBtn.click()
    })
    await flushReact()

    expect(container.querySelector<HTMLElement>('.piframe-center-column')?.dataset.collapsed).toBe('false')
    expect(container.querySelector<HTMLElement>('.piframe-chat-host')?.dataset.expanded).toBe('false')
    expect(container.querySelector<HTMLButtonElement>('button.chat-chip')?.disabled).toBe(false)
    expect(container.querySelector('.pf-pane-title')?.textContent).toBe('b.md')
  })

  it('deletes the active file via header menu -> ConfirmDialog and transitions to no-file chat layout without auto-selecting another file', async () => {
    const { deleteFile } = setupAppMocks({ activeFilePath: 'notes/a.md', chatOpen: false })

    await act(async () => {
      root.render(<App />)
    })
    await flushReact()

    const menuTrigger = container.querySelector<HTMLButtonElement>('.workspace-menu-trigger')!
    await act(async () => {
      menuTrigger.click()
    })

    const deleteItem = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((el) => el.textContent?.includes('Delete'))!
    expect(deleteItem).toBeTruthy()
    await act(async () => {
      deleteItem.click()
    })

    // Confirm deletion in ConfirmDialog
    const confirmBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button, [role="dialog"] button')
    ).find((btn) => btn.textContent?.trim() === 'Delete')!
    expect(confirmBtn).toBeTruthy()
    await act(async () => {
      confirmBtn.click()
    })
    await flushReact()

    expect(deleteFile).toHaveBeenCalledWith('notes/a.md')
    expect(container.querySelector<HTMLElement>('.piframe-center-column')?.dataset.collapsed).toBe('true')
    expect(container.querySelector<HTMLElement>('.piframe-chat-host')?.dataset.expanded).toBe('true')
    expect(container.querySelector<HTMLButtonElement>('button.chat-chip')?.disabled).toBe(true)
  })

  it('re-enables ChatToggle and un-collapses center when switching to another ribbon workspace while no file is open', async () => {
    setupAppMocks({ activeFilePath: null, chatOpen: true })

    await act(async () => {
      root.render(<App />)
    })
    await flushReact()

    expect(container.querySelector<HTMLButtonElement>('button.chat-chip')?.disabled).toBe(true)
    expect(container.querySelector<HTMLElement>('.piframe-center-column')?.dataset.collapsed).toBe('true')

    // Switch to Organizer workspace
    const organizerBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Organizer"]'
    )!
    expect(organizerBtn).toBeTruthy()
    await act(async () => {
      organizerBtn.click()
    })
    await flushReact()

    expect(container.querySelector<HTMLElement>('.piframe-center-column')?.dataset.collapsed).toBe('false')
    expect(container.querySelector<HTMLElement>('.piframe-chat-host')?.dataset.expanded).toBe('false')
    expect(container.querySelector<HTMLButtonElement>('button.chat-chip')?.disabled).toBe(false)

    // Switch back to Files -> returns to expanded no-file layout
    const filesBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Files"]')!
    await act(async () => {
      filesBtn.click()
    })
    await flushReact()

    expect(container.querySelector<HTMLElement>('.piframe-center-column')?.dataset.collapsed).toBe('true')
    expect(container.querySelector<HTMLElement>('.piframe-chat-host')?.dataset.expanded).toBe('true')
    expect(container.querySelector<HTMLButtonElement>('button.chat-chip')?.disabled).toBe(true)
  })

  it('cancels collapse cleanly on rapid close -> reopen before transition finishes', async () => {
    setupAppMocks({ activeFilePath: 'notes/a.md', chatOpen: true })

    await act(async () => {
      root.render(<App />)
    })
    await flushReact()

    const closeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Close file"]')!
    const fileBtn = container.querySelector<HTMLButtonElement>(
      '[data-tree-path="notes/b.md"] button.writing-tree-label'
    )!

    await act(async () => {
      closeBtn.click()
      fileBtn.click()
    })
    await new Promise((resolve) => setTimeout(resolve, 450))
    await flushReact()

    expect(container.querySelector<HTMLElement>('.piframe-center-column')?.dataset.collapsed).toBe('false')
    expect(container.querySelector('.pf-pane-title')?.textContent).toBe('b.md')
  })
})
