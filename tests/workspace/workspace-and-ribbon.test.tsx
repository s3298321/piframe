// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  PiframeFileHandlerContribution,
  PiframeWorkspaceContribution,
  ThemeState
} from '../../src/shared/types'
import LeftRibbon from '../../src/renderer/components/LeftRibbon'
import type {
  ExtensionModuleLoader,
  FileHandlerContext
} from '../../src/renderer/extensions/ExtensionHost'
import { WorkspaceView } from '../../src/renderer/workspace/WorkspaceView'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flushReact(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

const DEFAULT_THEME: ThemeState = {
  theme: 'bond',
  effectiveAppearance: 'dark',
  reducedTransparency: false
}

describe('WorkspaceView & LeftRibbon (zero built-in file viewers + extension mounts)', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    ;(window as unknown as { piframe: unknown }).piframe = {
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
        delete: vi.fn(),
        move: vi.fn()
      },
      extensions: {
        callBackend: vi.fn(),
        onEvent: vi.fn(() => () => {})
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

  it('shows "This file format can\'t be opened" when no extension handles the file', () => {
    const onOpenSettings = vi.fn()
    act(() => {
      root.render(
        <WorkspaceView
          vaultPath="/vault"
          activeFilePath="notes/readme.md"
          themeState={DEFAULT_THEME}
          fileHandler={null}
          externalChangeVersion={0}
          onAskAbout={vi.fn()}
          onRevealInFinder={vi.fn()}
          onOpenSettings={onOpenSettings}
        />
      )
    })

    expect(container.textContent).toContain("This file format can't be opened")
    expect(container.textContent).toContain('readme.md')

    const manageBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Manage Extensions')
    )
    expect(manageBtn).toBeDefined()
    act(() => {
      manageBtn!.click()
    })
    expect(onOpenSettings).toHaveBeenCalledWith('extensions')
  })

  it('mounts a fixture fileHandler ESM module directly into WorkspaceView and cleans up on unmount', async () => {
    const cleanup = vi.fn()
    const fileHandler: PiframeFileHandlerContribution = {
      extensionId: 'pi-md',
      id: 'markdown',
      label: 'Markdown Viewer',
      extensions: ['.md'],
      entryUrl: 'piframe-ext://pi-md/piframe/view.mjs?v=1'
    }

    const loader: ExtensionModuleLoader = async () => ({
      default: (el, rawCtx) => {
        const ctx = rawCtx as FileHandlerContext
        el.innerHTML = `<article data-ext-file="${ctx.filePath}">Rendered ${ctx.filePath}</article>`
        return cleanup
      }
    })

    await act(async () => {
      root.render(
        <WorkspaceView
          vaultPath="/vault"
          activeFilePath="notes/readme.md"
          themeState={DEFAULT_THEME}
          fileHandler={fileHandler}
          externalChangeVersion={0}
          onAskAbout={vi.fn()}
          onRevealInFinder={vi.fn()}
          onOpenSettings={vi.fn()}
          moduleLoader={loader}
        />
      )
    })
    await flushReact()

    expect(container.querySelector('[data-ext-file="notes/readme.md"]')?.textContent).toBe(
      'Rendered notes/readme.md'
    )

    act(() => {
      root.unmount()
    })
    expect(cleanup).toHaveBeenCalledTimes(1)
  })

  it('renders default Files button and extension workspaces in LeftRibbon', () => {
    const onSelectWorkspace = vi.fn()
    const workspaces: PiframeWorkspaceContribution[] = [
      {
        extensionId: 'opencourse',
        id: 'courses',
        label: 'Courses',
        entryUrl: 'piframe-ext://opencourse/piframe/ws.mjs?v=1'
      }
    ]

    act(() => {
      root.render(
        <LeftRibbon
          activeWorkspaceId="files"
          workspaces={workspaces}
          onSelectWorkspace={onSelectWorkspace}
          onOpenSettings={vi.fn()}
        />
      )
    })

    const filesBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Files"]')
    const coursesBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Courses"]')
    expect(filesBtn?.getAttribute('aria-pressed')).toBe('true')
    expect(coursesBtn?.getAttribute('aria-pressed')).toBe('false')

    act(() => {
      coursesBtn!.click()
    })
    expect(onSelectWorkspace).toHaveBeenCalledWith('courses')
  })
})
