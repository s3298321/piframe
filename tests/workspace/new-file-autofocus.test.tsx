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

const capturedMounts: Array<{ filePath: string; autoFocus: boolean | undefined }> = []

vi.mock('../../src/renderer/extensions/ExtensionHost', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/extensions/ExtensionHost')>()
  return {
    ...actual,
    ExtensionMount: (props: { context: FileHandlerContext | { kind: string }; mountKey?: string }) => {
      if (props.context.kind === 'fileHandler') {
        const ctx = props.context as FileHandlerContext
        capturedMounts.push({ filePath: ctx.filePath, autoFocus: ctx.autoFocus })
      }
      return <div data-mock-mount={props.context.kind} data-mount-key={props.mountKey ?? ''} />
    }
  }
})

import { App } from '../../src/renderer/App'

async function flushReact(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

describe('New file creation auto-focus coordination in App', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    capturedMounts.length = 0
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

  it('passes autoFocus=true when opening a newly created file via Enter and autoFocus=false when switching away and back', async () => {
    let settings: ProjectSettings = {
      ...DEFAULT_PROJECT_SETTINGS,
      chatOpen: false,
      activeWorkspaceId: 'files',
      activeFilePath: 'existing.md',
      expandedFolders: []
    }

    let currentTree: ProjectTreeNode[] = [
      {
        path: 'existing.md',
        name: 'existing.md',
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

    const createFile = vi.fn(async (parentRelPath: string, name: string) => {
      const relPath = parentRelPath ? `${parentRelPath}/${name}` : name
      const node: ProjectTreeNode = {
        path: relPath,
        name,
        kind: 'file',
        extension: name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '',
        mtimeMs: 2
      }
      currentTree = [...currentTree, node]
      return node
    })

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
        updateSettings: vi.fn(async (patch: Partial<ProjectSettings>) => {
          settings = { ...settings, ...patch }
          return settings
        }),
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
        createFile,
        createFolder: vi.fn(),
        rename: vi.fn(),
        delete: vi.fn(),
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
            workspaces: [],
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
        listSessions: vi.fn(async () => []),
        getSessionMessages: vi.fn(async () => []),
        onEvent: vi.fn(() => () => {})
      }
    }

    await act(async () => {
      root.render(<App />)
    })
    await flushReact()

    // Initial existing file does NOT request autoFocus.
    expect(capturedMounts.at(-1)).toEqual({ filePath: 'existing.md', autoFocus: false })

    // Right-click sidebar -> "New file", type name, press Enter.
    const sidebar = container.querySelector<HTMLElement>('aside.writing-sidebar')
    expect(sidebar).not.toBeNull()
    act(() => {
      sidebar!.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 120 })
      )
    })
    const newFileItem = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
      (el) => el.textContent?.includes('New file')
    )
    expect(newFileItem).toBeDefined()
    act(() => {
      newFileItem!.click()
    })

    const draftInput = container.querySelector<HTMLInputElement>('input[aria-label="New file name"]')
    expect(draftInput).not.toBeNull()

    const nativeValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      nativeValueSetter.call(draftInput, 'fresh-note.md')
      draftInput!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      draftInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    await flushReact()

    expect(createFile).toHaveBeenCalledWith('', 'fresh-note.md', '')
    expect(capturedMounts.at(-1)).toEqual({ filePath: 'fresh-note.md', autoFocus: true })

    // Selecting an existing file clears autoFocus.
    const existingBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.writing-tree-row button')).find(
      (el) => el.textContent?.includes('existing.md')
    )
    expect(existingBtn).toBeDefined()
    await act(async () => {
      existingBtn!.click()
    })
    await flushReact()
    expect(capturedMounts.at(-1)).toEqual({ filePath: 'existing.md', autoFocus: false })

    // Switching back to the previously created file must NOT autoFocus again.
    const freshBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.writing-tree-row button')).find(
      (el) => el.textContent?.includes('fresh-note.md')
    )
    expect(freshBtn).toBeDefined()
    await act(async () => {
      freshBtn!.click()
    })
    await flushReact()
    expect(capturedMounts.at(-1)).toEqual({ filePath: 'fresh-note.md', autoFocus: false })
  })
})
