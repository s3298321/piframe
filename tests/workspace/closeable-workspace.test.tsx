// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_PROJECT_SETTINGS,
  type ProjectSettings,
  type ProjectState,
  type ProjectTreeNode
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

function setupAppMocks(
  initialOverrides: Partial<ProjectSettings> = {},
  options?: { protectedPaths?: string[]; fileLayerLocked?: boolean }
) {
  let settings: ProjectSettings = {
    ...DEFAULT_PROJECT_SETTINGS,
    chatOpen: true,
    activeWorkspaceId: 'files',
    activeFilePath: 'notes/a.md',
    expandedFolders: ['notes'],
    ...initialOverrides
  }

  const protectedSet = new Set(options?.protectedPaths ?? [])
  const fileLayerLocked = Boolean(options?.fileLayerLocked)

  let currentTree: ProjectTreeNode[] = [
    {
      path: 'notes',
      name: 'notes',
      kind: 'folder',
      extension: '',
      children: [
        {
          path: 'notes/a.md',
          name: 'a.md',
          kind: 'file',
          extension: 'md',
          mtimeMs: 1,
          ...(protectedSet.has('notes/a.md') ? { protected: true } : {})
        },
        {
          path: 'notes/b.md',
          name: 'b.md',
          kind: 'file',
          extension: 'md',
          mtimeMs: 2,
          ...(protectedSet.has('notes/b.md') ? { protected: true } : {})
        }
      ]
    }
  ]

  const watchListeners = new Set<(event: { type: string; path?: string }) => void>()

  const updateSettings = vi.fn(async (patch: Partial<ProjectSettings>) => {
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

  const projectState: ProjectState = {
    project: { path: '/Users/dev/project', name: 'my-project', lastOpenedAt: 1000 },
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
    project: {
      getState: vi.fn(async () => projectState),
      getRecent: vi.fn(async () => []),
      getTree: vi.fn(async () => currentTree),
      updateSettings,
      onSettingsChanged: vi.fn(() => () => {}),
      watch: vi.fn((cb: (event: { type: string; path?: string }) => void) => {
        watchListeners.add(cb)
        return () => watchListeners.delete(cb)
      }),
      getFileLayerStatus: vi.fn(async () => ({
        registered: fileLayerLocked,
        extensionId: fileLayerLocked ? 'sample-layer' : null,
        label: fileLayerLocked ? 'Protected Files' : null,
        initialized: fileLayerLocked,
        locked: fileLayerLocked,
        promptEntryUrl: fileLayerLocked ? 'piframe-ext://sample-layer/prompt.mjs' : null,
        protectedFileCount: protectedSet.size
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
              extensionId: 'sample-workspace',
              id: 'organizer',
              label: 'Organizer',
              entryUrl: 'piframe-ext://sample-workspace/workspace.mjs'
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

  return {
    updateSettings,
    deleteFile,
    getSettings: () => settings,
    emitExternalDelete: (relPath: string) => {
      currentTree = currentTree.map((folder) =>
        folder.children
          ? { ...folder, children: folder.children.filter((c) => c.path !== relPath) }
          : folder
      )
      for (const listener of watchListeners) {
        listener({ type: 'file-removed', path: relPath })
      }
    }
  }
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

  it('does not mount the file handler extension while collapsing a locked file via header X button', async () => {
    setupAppMocks(
      { activeFilePath: 'notes/a.md', chatOpen: true },
      { protectedPaths: ['notes/a.md'], fileLayerLocked: true }
    )

    await act(async () => {
      root.render(<App />)
    })
    await flushReact()

    const center = container.querySelector<HTMLElement>('.piframe-center-column')!
    vi.spyOn(center, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 600,
      top: 0,
      bottom: 800,
      width: 600,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({})
    } as DOMRect)

    // Locked file initially renders the lock prompt, never the file handler
    expect(container.querySelector('[data-mock-mount="fileLayerPrompt"]')).toBeTruthy()
    expect(container.querySelector('[data-mock-mount="fileHandler"]')).toBeNull()

    const closeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Close file"]')!
    await act(async () => {
      closeBtn.click()
    })

    // During the 380ms collapse window, fileHandler must STILL not mount on the locked path
    expect(center.dataset.closing).toBe('true')
    expect(container.querySelector('[data-mock-mount="fileHandler"]')).toBeNull()
  })

  it('syncs local settings.chatOpen=true on external file deletion so chat stays open when reopening another file', async () => {
    const { emitExternalDelete } = setupAppMocks({
      activeFilePath: 'notes/a.md',
      chatOpen: false
    })

    await act(async () => {
      root.render(<App />)
    })
    await flushReact()

    expect(container.querySelector<HTMLElement>('.piframe-chat-host')?.dataset.open).toBe('false')

    // Simulate external deletion on disk while chat was hidden
    await act(async () => {
      emitExternalDelete('notes/a.md')
    })
    await flushReact()

    expect(container.querySelector<HTMLElement>('.piframe-chat-host')?.dataset.expanded).toBe('true')
    expect(container.querySelector<HTMLElement>('.piframe-chat-host')?.dataset.open).toBe('true')

    // Opening another file must keep chat open rather than reverting to stale settings.chatOpen=false
    const fileBtn = container.querySelector<HTMLButtonElement>(
      '[data-tree-path="notes/b.md"] button.writing-tree-label'
    )!
    await act(async () => {
      fileBtn.click()
    })
    await flushReact()

    expect(container.querySelector<HTMLElement>('.piframe-chat-host')?.dataset.expanded).toBe('false')
    expect(container.querySelector<HTMLElement>('.piframe-chat-host')?.dataset.open).toBe('true')
  })
})
