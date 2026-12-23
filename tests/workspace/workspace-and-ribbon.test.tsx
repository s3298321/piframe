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
import OpenWithDialog from '../../src/renderer/components/OpenWithDialog'
import VaultTrustDialog from '../../src/renderer/components/VaultTrustDialog'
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

  it('does not flash unsupported state while extensions are still loading', () => {
    act(() => {
      root.render(
        <WorkspaceView
          vaultPath="/vault"
          activeFilePath="notes/readme.md"
          themeState={DEFAULT_THEME}
          fileHandler={null}
          extensionsLoading={true}
          externalChangeVersion={0}
          onAskAbout={vi.fn()}
          onRevealInFinder={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      )
    })

    expect(container.textContent).not.toContain("This file format can't be opened")
    expect(container.querySelector('main.workspace-pane')).not.toBeNull()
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

  it('notifies mounted fileHandler via onExternalChange without remounting on external disk updates', async () => {
    const mountCount = vi.fn()
    const onExternal = vi.fn()
    const fileHandler: PiframeFileHandlerContribution = {
      extensionId: 'piframe-text-editor',
      id: 'text-editor',
      label: 'Text & Code Editor',
      extensions: ['.ts'],
      entryUrl: 'piframe-ext://piframe-text-editor/piframe/editor.mjs?v=1'
    }

    const loader: ExtensionModuleLoader = async () => ({
      default: (el, rawCtx) => {
        const ctx = rawCtx as FileHandlerContext
        mountCount()
        el.textContent = ctx.filePath
        return ctx.onExternalChange(() => onExternal())
      }
    })

    await act(async () => {
      root.render(
        <WorkspaceView
          vaultPath="/vault"
          activeFilePath="src/app.ts"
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
    expect(mountCount).toHaveBeenCalledTimes(1)
    expect(onExternal).not.toHaveBeenCalled()

    await act(async () => {
      root.render(
        <WorkspaceView
          vaultPath="/vault"
          activeFilePath="src/app.ts"
          themeState={DEFAULT_THEME}
          fileHandler={fileHandler}
          externalChangeVersion={1}
          onAskAbout={vi.fn()}
          onRevealInFinder={vi.fn()}
          onOpenSettings={vi.fn()}
          moduleLoader={loader}
        />
      )
    })
    await flushReact()

    expect(mountCount).toHaveBeenCalledTimes(1)
    expect(onExternal).toHaveBeenCalledTimes(1)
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

  it('supports right-click Open in new window / Hide on workspaces, no menu on Settings, and Show all hidden on empty ribbon space', () => {
    const onOpenInNewWindow = vi.fn()
    const onHideWorkspace = vi.fn()
    const onShowAllHidden = vi.fn()
    const workspaces: PiframeWorkspaceContribution[] = [
      {
        extensionId: 'opencourse',
        id: 'courses',
        label: 'Courses',
        entryUrl: 'piframe-ext://opencourse/piframe/ws.mjs?v=1'
      },
      {
        extensionId: 'notes-ext',
        id: 'graph',
        label: 'Graph',
        entryUrl: 'piframe-ext://notes-ext/piframe/ws.mjs?v=1'
      }
    ]

    const renderRibbon = (hiddenWorkspaceKeys: string[] = []): void => {
      act(() => {
        root.render(
          <LeftRibbon
            activeWorkspaceId="files"
            workspaces={workspaces}
            hiddenWorkspaceKeys={hiddenWorkspaceKeys}
            onSelectWorkspace={vi.fn()}
            onOpenInNewWindow={onOpenInNewWindow}
            onHideWorkspace={onHideWorkspace}
            onShowAllHidden={onShowAllHidden}
            onOpenSettings={vi.fn()}
          />
        )
      })
    }

    renderRibbon([])

    // Right-click default "Files" -> enabled "Open in new window" + disabled "Hide"
    const filesBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Files"]')!
    act(() => {
      filesBtn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }))
    })
    let menuItems = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    expect(menuItems.map((el) => el.textContent?.trim())).toEqual(['Open in new window', 'Hide'])
    expect(menuItems[0]!.disabled).toBe(false)
    expect(menuItems[1]!.disabled).toBe(true)
    expect(menuItems[1]!.classList.contains('active')).toBe(false)
    act(() => {
      menuItems[1]!.click()
    })
    expect(onHideWorkspace).not.toHaveBeenCalled()
    act(() => {
      menuItems[0]!.click()
    })
    expect(onOpenInNewWindow).toHaveBeenCalledWith('files')

    // Right-click "Settings" -> opens no context menu (neither item menu nor empty-space menu)
    const settingsBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')!
    act(() => {
      settingsBtn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 400 }))
    })
    menuItems = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    expect(menuItems).toHaveLength(0)

    // Right-click empty ribbon space with nothing hidden -> "Show all hidden" disabled
    const nav = container.querySelector<HTMLElement>('nav.left-ribbon')!
    act(() => {
      nav.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 200 }))
    })
    menuItems = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    expect(menuItems.map((el) => el.textContent?.trim())).toEqual(['Show all hidden'])
    expect(menuItems[0]!.disabled).toBe(true)
    act(() => {
      menuItems[0]!.click()
    })
    expect(onShowAllHidden).not.toHaveBeenCalled()

    // Right-click an extension workspace -> enabled "Open in new window" + enabled "Hide"
    const coursesBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Courses"]')!
    act(() => {
      coursesBtn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 70 }))
    })
    menuItems = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    expect(menuItems.map((el) => el.textContent?.trim())).toEqual(['Open in new window', 'Hide'])
    expect(menuItems[0]!.disabled).toBe(false)
    expect(menuItems[1]!.disabled).toBe(false)
    act(() => {
      menuItems[0]!.click()
    })
    expect(onOpenInNewWindow).toHaveBeenCalledWith('courses')

    // Re-open context menu and click "Hide"
    act(() => {
      coursesBtn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 70 }))
    })
    menuItems = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    act(() => {
      menuItems[1]!.click()
    })
    expect(onHideWorkspace).toHaveBeenCalledWith('opencourse:courses')

    // Re-render with Courses hidden -> button is visually removed, Graph still shown
    renderRibbon(['opencourse:courses'])
    expect(container.querySelector('button[aria-label="Courses"]')).toBeNull()
    expect(container.querySelector('button[aria-label="Graph"]')).not.toBeNull()
    expect(container.querySelector('button[aria-label="Files"]')).not.toBeNull()
    expect(container.querySelector('button[aria-label="Settings"]')).not.toBeNull()

    // Right-click empty space now -> "Show all hidden" is enabled and restores all hidden items
    act(() => {
      nav.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 200 }))
    })
    menuItems = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    expect(menuItems.map((el) => el.textContent?.trim())).toEqual(['Show all hidden'])
    expect(menuItems[0]!.disabled).toBe(false)
    act(() => {
      menuItems[0]!.click()
    })
    expect(onShowAllHidden).toHaveBeenCalledTimes(1)
  })

  it('OpenWithDialog defaults "Always use" to checked and supports persistent and one-off opens', () => {
    const handlers: PiframeFileHandlerContribution[] = [
      {
        extensionId: 'csv-viewer',
        id: 'table',
        label: 'CSV Table Viewer',
        extensions: ['.csv'],
        entryUrl: 'piframe-ext://csv-viewer/table.mjs?v=1'
      },
      {
        extensionId: 'piframe-text-editor',
        id: 'text-editor',
        label: 'Text & Code Editor',
        extensions: ['.csv'],
        priority: 'fallback',
        entryUrl: 'piframe-ext://piframe-text-editor/editor.mjs?v=1'
      }
    ]

    const onConfirm = vi.fn()
    const onCancel = vi.fn()

    act(() => {
      root.render(
        <OpenWithDialog
          fileName="sales.csv"
          handlers={handlers}
          activeHandlerKey="csv-viewer:table"
          defaultHandlerKey="csv-viewer:table"
          overrideTargetLabel=".csv files"
          onConfirm={onConfirm}
          onCancel={onCancel}
        />
      )
    })

    const checkbox = document.body.querySelector<HTMLInputElement>(
      '.open-with-default-toggle input[type="checkbox"]'
    )!
    expect(checkbox).not.toBeNull()
    expect(checkbox.checked).toBe(true)
    expect(document.body.textContent).toContain('Always use for .csv files in this vault')

    const radios = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
    expect(radios).toHaveLength(2)
    expect(radios[0]!.getAttribute('aria-checked')).toBe('true')
    expect(radios[0]!.textContent).toContain('Default')

    // Select second handler and submit with default checkbox still checked -> setAsDefault = true
    act(() => {
      radios[1]!.click()
    })
    expect(radios[1]!.getAttribute('aria-checked')).toBe('true')

    const openBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === 'Open'
    )!
    act(() => {
      openBtn.click()
    })
    expect(onConfirm).toHaveBeenCalledWith('piframe-text-editor:text-editor', true)

    // Uncheck "Always use" and submit -> setAsDefault = false
    act(() => {
      checkbox.click()
    })
    expect(checkbox.checked).toBe(false)
    act(() => {
      openBtn.click()
    })
    expect(onConfirm).toHaveBeenLastCalledWith('piframe-text-editor:text-editor', false)

    // Escape cancels
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('VaultTrustDialog asks to trust a vault on first open and handles Trust / Don\'t trust / Escape', () => {
    const onTrust = vi.fn()
    const onDecline = vi.fn()

    act(() => {
      root.render(
        <VaultTrustDialog
          vaultName="research-vault"
          vaultPath="/Users/dev/research-vault"
          detectedPaths={['.pi/extensions']}
          onTrust={onTrust}
          onDecline={onDecline}
        />
      )
    })

    expect(document.body.textContent).toContain('Trust this vault?')
    expect(document.body.textContent).toContain('research-vault')
    expect(document.body.textContent).toContain('Existing Pi extensions')
    expect(document.body.textContent).toContain('accessed by the agent and by installed extensions')
    expect(document.body.textContent).toContain('.pi/extensions')

    const declineBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.includes("Don't trust")
    )!
    const trustBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.includes('Trust vault')
    )!
    expect(document.activeElement).toBe(declineBtn)

    act(() => {
      trustBtn.click()
    })
    expect(onTrust).toHaveBeenCalledTimes(1)

    act(() => {
      declineBtn.click()
    })
    expect(onDecline).toHaveBeenCalledTimes(1)

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onDecline).toHaveBeenCalledTimes(2)
  })

  it('mounts the file-layer unlock prompt instead of the file viewer when activeNodeLocked is true', async () => {
    const viewerMount = vi.fn()
    const promptMount = vi.fn((el: HTMLElement) => {
      el.textContent = 'Unlock Private Files Prompt'
    })
    const moduleLoader: ExtensionModuleLoader = async (url) => {
      if (url.includes('prompt.mjs')) return { default: promptMount as never }
      return { default: viewerMount as never }
    }

    const mdHandler: PiframeFileHandlerContribution = {
      extensionId: 'piframe-markdown',
      id: 'markdown-editor',
      label: 'Markdown',
      extensions: ['.md'],
      entryUrl: 'piframe-ext://piframe-markdown/editor.mjs?v=1'
    }

    act(() => {
      root.render(
        <WorkspaceView
          vaultPath="/vault"
          activeFilePath="secret.md"
          activeNodeLocked={true}
          fileLayerPrompt={{
            extensionId: 'piframe-private',
            label: 'Private Files',
            entryUrl: 'piframe-ext://piframe-private/prompt.mjs?v=1'
          }}
          themeState={DEFAULT_THEME}
          fileHandler={mdHandler}
          externalChangeVersion={0}
          onAskAbout={vi.fn()}
          onRevealInFinder={vi.fn()}
          onOpenSettings={vi.fn()}
          moduleLoader={moduleLoader}
        />
      )
    })

    await flushReact()
    expect(promptMount).toHaveBeenCalledTimes(1)
    expect(viewerMount).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Unlock Private Files Prompt')
  })
})
