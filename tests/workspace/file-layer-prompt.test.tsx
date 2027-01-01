// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_PROJECT_SETTINGS,
  type ProjectFileLayerStatus,
  type ProjectSettings,
  type ProjectState
} from '../../src/shared/types'
import type {
  FileLayerPromptContext,
  WorkspaceExtensionContext
} from '../../src/renderer/extensions/ExtensionHost'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const captured = {
  workspaceCtx: null as WorkspaceExtensionContext | null,
  promptCtx: null as FileLayerPromptContext | null,
  promptMountKey: null as string | null,
  onCreateFile: null as ((parentRelPath: string, name: string) => Promise<void>) | null
}

vi.mock('../../src/renderer/extensions/ExtensionHost', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/extensions/ExtensionHost')>()
  return {
    ...actual,
    ExtensionMount: (props: {
      context: WorkspaceExtensionContext | FileLayerPromptContext
      mountKey?: string
    }) => {
      if (props.context.kind === 'workspace') {
        captured.workspaceCtx = props.context
      } else if (props.context.kind === 'fileLayerPrompt') {
        captured.promptCtx = props.context
        captured.promptMountKey = props.mountKey ?? null
      }
      return <div data-mock-mount={props.context.kind} data-mount-key={props.mountKey ?? ''} />
    }
  }
})

vi.mock('../../src/renderer/sidebar/FileTreeSidebar', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/sidebar/FileTreeSidebar')>()
  return {
    ...actual,
    default: (props: {
      onCreateFile: (parentRelPath: string, name: string) => Promise<void>
    }) => {
      captured.onCreateFile = props.onCreateFile
      return <div data-mock-sidebar="" />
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

describe('File-layer prompt coordination in App', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    captured.workspaceCtx = null
    captured.promptCtx = null
    captured.promptMountKey = null
    captured.onCreateFile = null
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

  function installMockPiframe() {
    let settings: ProjectSettings = {
      ...DEFAULT_PROJECT_SETTINGS,
      chatOpen: false,
      activeWorkspaceId: 'organizer',
      activeFilePath: null,
      expandedFolders: []
    }
    const status: ProjectFileLayerStatus = {
      registered: true,
      extensionId: 'sample-layer',
      label: 'Protected Files',
      initialized: true,
      locked: true,
      promptEntryUrl: 'piframe-ext://sample-layer/prompt.mjs',
      protectedFileCount: 1
    }
    const projectState: ProjectState = {
      project: { path: '/Users/dev/project', name: 'project', lastOpenedAt: 1000 },
      settings,
      tree: []
    }

    const createFile = vi
      .fn<(parentRelPath: string, name: string, initialContent?: string) => Promise<{
        path: string
        name: string
        kind: 'file'
        extension: string
      }>>()
      .mockRejectedValueOnce(new Error('PIFRAME_FILE_LAYER_LOCKED: Project is locked'))
      .mockResolvedValueOnce({
        path: 'secret.md',
        name: 'secret.md',
        kind: 'file',
        extension: '.md'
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
        getTree: vi.fn(async () => []),
        updateSettings: vi.fn(async (patch: Partial<ProjectSettings>) => {
          settings = { ...settings, ...patch }
          return settings
        }),
        onSettingsChanged: vi.fn(() => () => {}),
        watch: vi.fn(() => () => {}),
        getFileLayerStatus: vi.fn(async () => ({ ...status })),
        onFileLayerStatusChanged: vi.fn(() => () => {})
      },
      files: {
        createFile,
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
            id: 'sample-workspace',
            name: 'Organizer',
            version: '1.0.0',
            enabled: true,
            source: 'user',
            dir: '/ext/organizer',
            fileHandlers: [],
            chatBlocks: [],
            workspaces: [
              {
                extensionId: 'sample-workspace',
                id: 'organizer',
                label: 'Organizer',
                entryUrl: 'piframe-ext://sample-workspace/ws.mjs'
              }
            ]
          }
        ]),
        callBackend: vi.fn(),
        onEvent: vi.fn(() => () => {}),
        listServices: vi.fn(async () => []),
        onServicesChanged: vi.fn(() => () => {}),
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
        listSessions: vi.fn(async () => []),
        getSessionMessages: vi.fn(async () => []),
        getPendingExtensionDialog: vi.fn(async () => null),
        getPendingChatBlockRequest: vi.fn(async () => null),
        listModels: vi.fn(async () => []),
        onEvent: vi.fn(() => () => {}),
        onStateChanged: vi.fn(() => () => {})
      }
    }

    return { createFile }
  }

  it('cancels a pending requestAuth() promise when another caller replaces the prompt, and ignores stale callbacks', async () => {
    const { createFile } = installMockPiframe()

    act(() => {
      root.render(<App />)
    })
    await flushReact()

    expect(captured.workspaceCtx).not.toBeNull()
    expect(captured.onCreateFile).not.toBeNull()

    // 1. Organizer requests auth -> modal opens with prompt #1
    let authResult1: boolean | undefined
    const authPromise1 = captured.workspaceCtx!.fileLayer.requestAuth({
      mode: 'unlock',
      reason: 'Organizer unlock'
    }).then((res) => {
      authResult1 = res
      return res
    })
    await flushReact()

    const prompt1 = captured.promptCtx
    const mountKey1 = captured.promptMountKey
    expect(prompt1).not.toBeNull()
    expect(prompt1?.reason).toBe('Organizer unlock')
    expect(authResult1).toBeUndefined()

    // 2. handleCreateFile hits locked error and replaces the prompt before requestAuth() resolves
    await act(async () => {
      await captured.onCreateFile!('', 'secret.md')
    })
    await flushReact()

    // Original requestAuth() promise MUST settle cleanly to false instead of hanging
    expect(await authPromise1).toBe(false)
    expect(authResult1).toBe(false)
    expect(captured.promptCtx?.targetPath).toBe('secret.md')
    expect(captured.promptMountKey).not.toBe(mountKey1)

    // 3. Stale prompt #1 callbacks must be ignored and must not clear prompt #2
    const prompt2 = captured.promptCtx!
    act(() => {
      prompt1!.onComplete()
      prompt1!.onCancel?.()
    })
    await flushReact()
    expect(document.body.querySelector('.file-layer-prompt-dialog')).not.toBeNull()

    // 4. Completing prompt #2 closes the modal and retries createFile
    act(() => {
      prompt2.onComplete()
    })
    await flushReact()
    expect(createFile).toHaveBeenCalledTimes(2)
    expect(document.body.querySelector('.file-layer-prompt-dialog')).toBeNull()

    // 5. Two sequential requestAuth() calls with identical mode/targetPath get distinct mountKeys
    let firstRes: boolean | undefined
    let secondRes: boolean | undefined
    let p1!: Promise<boolean>
    let p2!: Promise<boolean>
    act(() => {
      p1 = captured.workspaceCtx!.fileLayer
        .requestAuth({ mode: 'unlock', reason: 'First' })
        .then((res) => {
          firstRes = res
          return res
        })
    })
    await flushReact()
    const firstKey = captured.promptMountKey
    const firstPrompt = captured.promptCtx!

    act(() => {
      p2 = captured.workspaceCtx!.fileLayer
        .requestAuth({ mode: 'unlock', reason: 'Second' })
        .then((res) => {
          secondRes = res
          return res
        })
    })
    await flushReact()
    expect(await p1).toBe(false)
    expect(firstRes).toBe(false)
    expect(captured.promptMountKey).not.toBe(firstKey)
    expect(secondRes).toBeUndefined()

    act(() => {
      firstPrompt.onComplete()
    })
    await flushReact()
    expect(secondRes).toBeUndefined()

    act(() => {
      captured.promptCtx!.onComplete()
    })
    await flushReact()
    expect(await p2).toBe(true)
    expect(secondRes).toBe(true)
  })
})
