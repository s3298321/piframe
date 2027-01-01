// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  PiframeFileHandlerContribution,
  PiframeWorkspaceContribution,
  ThemeState
} from '../../src/shared/types'
import LeftRibbon, { FILES_RIBBON_KEY } from '../../src/renderer/components/LeftRibbon'
import {
  buildOrderedRibbonItems,
  computeDragTargetIndex,
  computeSiblingShift,
  spliceVisibleRibbonOrder
} from '../../src/renderer/components/ribbon-order'
import OpenWithDialog from '../../src/renderer/components/OpenWithDialog'
import ProjectTrustDialog from '../../src/renderer/components/ProjectTrustDialog'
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
          projectPath="/project"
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
          projectPath="/project"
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
          projectPath="/project"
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
          projectPath="/project"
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
          projectPath="/project"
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

  it('forwards autoFocus flag to FileHandlerContext when opening a newly created file', async () => {
    const receivedAutoFocus: Array<boolean | undefined> = []
    const fileHandler: PiframeFileHandlerContribution = {
      extensionId: 'piframe-text-editor',
      id: 'text-editor',
      label: 'Text & Code Editor',
      extensions: ['.txt'],
      entryUrl: 'piframe-ext://piframe-text-editor/piframe/editor.mjs?v=1'
    }

    const loader: ExtensionModuleLoader = async () => ({
      default: (_el, rawCtx) => {
        const ctx = rawCtx as FileHandlerContext
        receivedAutoFocus.push(ctx.autoFocus)
      }
    })

    await act(async () => {
      root.render(
        <WorkspaceView
          projectPath="/project"
          activeFilePath="untitled.txt"
          autoFocus={true}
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

    await act(async () => {
      root.render(
        <WorkspaceView
          projectPath="/project"
          activeFilePath="existing.txt"
          autoFocus={false}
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

    expect(receivedAutoFocus).toEqual([true, false])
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
    expect(document.body.textContent).toContain('Always use for .csv files in this project')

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

  it('ProjectTrustDialog asks to trust a project on first open and handles Trust / Don\'t trust / Escape', () => {
    const onTrust = vi.fn()
    const onDecline = vi.fn()

    act(() => {
      root.render(
        <ProjectTrustDialog
          projectName="research-project"
          projectPath="/Users/dev/research-project"
          detectedPaths={['.pi/extensions']}
          onTrust={onTrust}
          onDecline={onDecline}
        />
      )
    })

    expect(document.body.textContent).toContain('Trust this project?')
    expect(document.body.textContent).toContain('research-project')
    expect(document.body.textContent).toContain('Existing Pi extensions')
    expect(document.body.textContent).toContain('accessed by the agent and by installed extensions')
    expect(document.body.textContent).toContain('.pi/extensions')

    const declineBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.includes("Don't trust")
    )!
    const trustBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.includes('Trust project')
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
          projectPath="/project"
          activeFilePath="secret.md"
          activeNodeLocked={true}
          fileLayerPrompt={{
            extensionId: 'sample-layer',
            label: 'Protected Files',
            entryUrl: 'piframe-ext://sample-layer/prompt.mjs?v=1'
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

describe('LeftRibbon ordering & drag-and-drop reordering', () => {
  let container: HTMLDivElement
  let root: Root

  const workspaces: PiframeWorkspaceContribution[] = [
    {
      extensionId: 'opencourse',
      id: 'courses',
      label: 'Courses',
      iconUrl: 'piframe-ext://opencourse/icon.svg',
      entryUrl: 'piframe-ext://opencourse/piframe/ws.mjs?v=1'
    },
    {
      extensionId: 'notes-ext',
      id: 'graph',
      label: 'Graph',
      entryUrl: 'piframe-ext://notes-ext/piframe/ws.mjs?v=1'
    }
  ]

  function dispatchPointer(
    target: EventTarget,
    type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
    init: { clientY?: number; clientX?: number; button?: number; ctrlKey?: boolean } = {}
  ): void {
    const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent
    target.dispatchEvent(
      new EventCtor(type, {
        bubbles: true,
        cancelable: true,
        clientX: init.clientX ?? 20,
        clientY: init.clientY ?? 0,
        button: init.button ?? 0,
        ctrlKey: init.ctrlKey ?? false
      })
    )
  }

  function mockSlotRects(rootEl: HTMLElement, pitch = 38, height = 32): HTMLElement[] {
    const items = Array.from(rootEl.querySelectorAll<HTMLElement>('.left-ribbon-item'))
    items.forEach((el, idx) => {
      el.getBoundingClientRect = () =>
        ({
          top: idx * pitch,
          bottom: idx * pitch + height,
          left: 6,
          right: 38,
          width: 32,
          height,
          x: 6,
          y: idx * pitch,
          toJSON: () => ({})
        }) as DOMRect
    })
    return items
  }

  beforeEach(() => {
    vi.useFakeTimers()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    vi.useRealTimers()
  })

  it('orders Files and extension workspaces from savedOrder, appends unlisted items (including omitted Files), and preserves hidden/uninstalled slots on splice', () => {
    expect(FILES_RIBBON_KEY).toBe('files')

    const defaultItems = buildOrderedRibbonItems(workspaces, [], [])
    expect(defaultItems.map((item) => item.key)).toEqual([
      'files',
      'opencourse:courses',
      'notes-ext:graph'
    ])

    // Manual config places Files last, lists an uninstalled key, and omits Graph -> Graph appends cleanly.
    const customItems = buildOrderedRibbonItems(
      workspaces,
      [],
      ['uninstalled:ws', 'opencourse:courses', 'files', 'opencourse:courses']
    )
    expect(customItems.map((item) => item.key)).toEqual([
      'opencourse:courses',
      'files',
      'notes-ext:graph'
    ])

    // Manual config omitting 'files' appends 'files' cleanly without duplicating or dropping it.
    const omittedFiles = buildOrderedRibbonItems(workspaces, [], ['notes-ext:graph'])
    expect(omittedFiles.map((item) => item.key)).toEqual([
      'notes-ext:graph',
      'files',
      'opencourse:courses'
    ])

    // Splice preserves hidden and uninstalled keys at their saved slots.
    const saved = ['opencourse:courses', 'uninstalled:ws', 'files', 'notes-ext:graph']
    const spliced = spliceVisibleRibbonOrder(
      saved,
      ['files', 'notes-ext:graph'],
      ['notes-ext:graph', 'files']
    )
    expect(spliced).toEqual(['opencourse:courses', 'uninstalled:ws', 'notes-ext:graph', 'files'])

    // Geometry helpers
    expect(computeDragTargetIndex(0, 76, 38, 3)).toBe(2)
    expect(computeDragTargetIndex(0, 999, 38, 3)).toBe(2)
    expect(computeDragTargetIndex(2, -999, 38, 3)).toBe(0)
    expect(computeSiblingShift(1, 0, 2, 38)).toBe(-38)
    expect(computeSiblingShift(2, 0, 2, 38)).toBe(-38)
    expect(computeSiblingShift(0, 2, 0, 38)).toBe(38)
    expect(computeSiblingShift(1, 2, 0, 38)).toBe(38)
    expect(computeSiblingShift(2, 0, 1, 38)).toBe(0)
  })

  it('reorders Files below extension icons via drag-and-drop with live sibling transforms, drop settle, and click suppression', () => {
    const onSelectWorkspace = vi.fn()
    const onReorderWorkspaces = vi.fn()

    act(() => {
      root.render(
        <LeftRibbon
          activeWorkspaceId="files"
          workspaces={workspaces}
          workspaceOrder={[]}
          onSelectWorkspace={onSelectWorkspace}
          onReorderWorkspaces={onReorderWorkspaces}
          onOpenSettings={vi.fn()}
        />
      )
    })

    const img = container.querySelector<HTMLImageElement>('img.left-ribbon-custom-icon')!
    expect(img.draggable).toBe(false)

    const items = mockSlotRects(container)
    expect(items.map((el) => el.dataset.ribbonKey)).toEqual([
      'files',
      'opencourse:courses',
      'notes-ext:graph'
    ])

    // Start dragging Files (index 0) down past both extension icons (+76px)
    act(() => {
      dispatchPointer(items[0]!, 'pointerdown', { clientY: 16, button: 0 })
    })
    act(() => {
      dispatchPointer(window, 'pointermove', { clientY: 16 + 76 })
    })

    // Dragged item lifts and follows pointer; both siblings shift up by -38px
    expect(items[0]!.classList.contains('is-dragging')).toBe(true)
    expect(items[0]!.style.transform).toContain('translateY(76px)')
    expect(items[1]!.classList.contains('is-shifting')).toBe(true)
    expect(items[1]!.style.transform).toBe('translateY(-38px)')
    expect(items[2]!.style.transform).toBe('translateY(-38px)')

    // Release -> settles smoothly, suppresses trailing click, then commits
    act(() => {
      dispatchPointer(window, 'pointerup', { clientY: 16 + 76 })
    })
    expect(items[0]!.classList.contains('is-settling')).toBe(true)

    // Trailing synthetic click right after drag must NOT switch workspaces
    const filesBtn = items[0]!.querySelector<HTMLButtonElement>('button')!
    act(() => {
      filesBtn.click()
    })
    expect(onSelectWorkspace).not.toHaveBeenCalled()

    // Commit fires after settle duration
    act(() => {
      vi.advanceTimersByTime(160)
    })
    expect(onReorderWorkspaces).toHaveBeenCalledTimes(1)
    expect(onReorderWorkspaces).toHaveBeenCalledWith([
      'opencourse:courses',
      'notes-ext:graph',
      'files'
    ])
  })

  it('reorders an extension icon above Files and respects saved workspaceOrder on render', () => {
    const onReorderWorkspaces = vi.fn()

    act(() => {
      root.render(
        <LeftRibbon
          activeWorkspaceId="files"
          workspaces={workspaces}
          workspaceOrder={['files', 'opencourse:courses', 'notes-ext:graph']}
          onSelectWorkspace={vi.fn()}
          onReorderWorkspaces={onReorderWorkspaces}
          onOpenSettings={vi.fn()}
        />
      )
    })

    const items = mockSlotRects(container)
    // Drag Graph (index 2) up above Files (-76px)
    act(() => {
      dispatchPointer(items[2]!, 'pointerdown', { clientY: 92, button: 0 })
      dispatchPointer(window, 'pointermove', { clientY: 92 - 76 })
    })
    expect(items[0]!.style.transform).toBe('translateY(38px)')
    expect(items[1]!.style.transform).toBe('translateY(38px)')

    act(() => {
      dispatchPointer(window, 'pointerup', { clientY: 92 - 76 })
      vi.advanceTimersByTime(160)
    })
    expect(onReorderWorkspaces).toHaveBeenCalledWith([
      'notes-ext:graph',
      'files',
      'opencourse:courses'
    ])

    // Re-rendering with new workspaceOrder places Graph first and Settings still in bottom group
    act(() => {
      root.render(
        <LeftRibbon
          activeWorkspaceId="files"
          workspaces={workspaces}
          workspaceOrder={['notes-ext:graph', 'files', 'opencourse:courses']}
          onSelectWorkspace={vi.fn()}
          onReorderWorkspaces={onReorderWorkspaces}
          onOpenSettings={vi.fn()}
        />
      )
    })
    const reorderedLabels = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.left-ribbon-group--sortable button')
    ).map((btn) => btn.getAttribute('aria-label'))
    expect(reorderedLabels).toEqual(['Graph', 'Files', 'Courses'])
    expect(
      container.querySelector('.left-ribbon-bottom button[aria-label="Settings"]')
    ).not.toBeNull()
  })

  it('treats sub-threshold (<5px) pointer movement as a normal click and ignores right-clicks', () => {
    const onSelectWorkspace = vi.fn()
    const onReorderWorkspaces = vi.fn()

    act(() => {
      root.render(
        <LeftRibbon
          activeWorkspaceId="files"
          workspaces={workspaces}
          onSelectWorkspace={onSelectWorkspace}
          onReorderWorkspaces={onReorderWorkspaces}
          onOpenSettings={vi.fn()}
        />
      )
    })

    const items = mockSlotRects(container)
    const coursesBtn = items[1]!.querySelector<HTMLButtonElement>('button')!

    // Sub-threshold jitter (3px)
    act(() => {
      dispatchPointer(items[1]!, 'pointerdown', { clientY: 50, button: 0 })
      dispatchPointer(window, 'pointermove', { clientY: 53 })
      dispatchPointer(window, 'pointerup', { clientY: 53 })
      coursesBtn.click()
    })
    expect(onReorderWorkspaces).not.toHaveBeenCalled()
    expect(onSelectWorkspace).toHaveBeenCalledWith('courses')

    // Right-click never enters drag mode
    act(() => {
      dispatchPointer(items[1]!, 'pointerdown', { clientY: 50, button: 2 })
      dispatchPointer(window, 'pointermove', { clientY: 130 })
    })
    expect(items[1]!.classList.contains('is-dragging')).toBe(false)
    act(() => {
      dispatchPointer(window, 'pointerup', { clientY: 130, button: 2 })
      vi.advanceTimersByTime(160)
    })
    expect(onReorderWorkspaces).not.toHaveBeenCalled()

    // macOS Ctrl+Click (button: 0, ctrlKey: true) never enters drag mode
    act(() => {
      dispatchPointer(items[1]!, 'pointerdown', { clientY: 50, button: 0, ctrlKey: true })
      dispatchPointer(window, 'pointermove', { clientY: 130 })
    })
    expect(items[1]!.classList.contains('is-dragging')).toBe(false)
    act(() => {
      dispatchPointer(window, 'pointerup', { clientY: 130, button: 0, ctrlKey: true })
      vi.advanceTimersByTime(160)
    })
    expect(onReorderWorkspaces).not.toHaveBeenCalled()
  })

  it('cancels drag on Escape (without switching workspace on delayed release), pointercancel, and window blur', () => {
    const onSelectWorkspace = vi.fn()
    const onReorderWorkspaces = vi.fn()

    act(() => {
      root.render(
        <LeftRibbon
          activeWorkspaceId="files"
          workspaces={workspaces}
          onSelectWorkspace={onSelectWorkspace}
          onReorderWorkspaces={onReorderWorkspaces}
          onOpenSettings={vi.fn()}
        />
      )
    })

    const items = mockSlotRects(container)

    // Cancel via Escape while pointer is still held down -> delayed release + click must NOT switch workspaces
    act(() => {
      dispatchPointer(items[1]!, 'pointerdown', { clientY: 50, button: 0 })
      dispatchPointer(window, 'pointermove', { clientY: 58 })
    })
    expect(items[1]!.classList.contains('is-dragging')).toBe(true)
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      vi.advanceTimersByTime(200)
    })
    expect(onReorderWorkspaces).not.toHaveBeenCalled()
    expect(items[1]!.style.transform).toBe('')
    // User now releases the mouse button after Escape -> synthetic click must be suppressed
    const coursesBtn = items[1]!.querySelector<HTMLButtonElement>('button')!
    act(() => {
      dispatchPointer(window, 'pointerup', { clientY: 58 })
      coursesBtn.click()
    })
    expect(onSelectWorkspace).not.toHaveBeenCalled()
    // Subsequent fresh click works normally
    act(() => {
      vi.advanceTimersByTime(10)
      coursesBtn.click()
    })
    expect(onSelectWorkspace).toHaveBeenCalledWith('courses')

    // Cancel via pointercancel
    act(() => {
      dispatchPointer(items[0]!, 'pointerdown', { clientY: 16, button: 0 })
      dispatchPointer(window, 'pointermove', { clientY: 16 + 76 })
      dispatchPointer(window, 'pointercancel', { clientY: 16 + 76 })
      vi.advanceTimersByTime(160)
    })
    expect(onReorderWorkspaces).not.toHaveBeenCalled()
    expect(items[0]!.classList.contains('is-dragging')).toBe(false)

    // Cancel via window blur (e.g., Cmd+Tab mid-drag)
    act(() => {
      dispatchPointer(items[0]!, 'pointerdown', { clientY: 16, button: 0 })
      dispatchPointer(window, 'pointermove', { clientY: 16 + 76 })
    })
    expect(items[0]!.classList.contains('is-dragging')).toBe(true)
    act(() => {
      window.dispatchEvent(new Event('blur'))
      vi.advanceTimersByTime(160)
    })
    expect(onReorderWorkspaces).not.toHaveBeenCalled()
    expect(items[0]!.classList.contains('is-dragging')).toBe(false)
  })

  it('clamps extreme drags within the top group (never overlapping Settings) and ignores single-item or Settings drags', () => {
    const onReorderWorkspaces = vi.fn()

    act(() => {
      root.render(
        <LeftRibbon
          activeWorkspaceId="files"
          workspaces={workspaces}
          onSelectWorkspace={vi.fn()}
          onReorderWorkspaces={onReorderWorkspaces}
          onOpenSettings={vi.fn()}
        />
      )
    })

    const items = mockSlotRects(container)

    // Extreme downward drag (+500px toward Settings) clamps to maxDeltaY = 76px
    act(() => {
      dispatchPointer(items[0]!, 'pointerdown', { clientY: 16, button: 0 })
      dispatchPointer(window, 'pointermove', { clientY: 516 })
    })
    expect(items[0]!.style.transform).toContain('translateY(76px)')

    // Extreme upward drag (-500px above top) clamps to minDeltaY = 0px
    act(() => {
      dispatchPointer(window, 'pointermove', { clientY: -484 })
    })
    expect(items[0]!.style.transform).toContain('translateY(0px)')

    act(() => {
      dispatchPointer(window, 'pointerup', { clientY: -484 })
      vi.advanceTimersByTime(160)
    })
    expect(onReorderWorkspaces).not.toHaveBeenCalled()

    // Dragging Settings button does nothing
    const settingsBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')!
    act(() => {
      dispatchPointer(settingsBtn, 'pointerdown', { clientY: 400, button: 0 })
      dispatchPointer(window, 'pointermove', { clientY: 20 })
      dispatchPointer(window, 'pointerup', { clientY: 20 })
      vi.advanceTimersByTime(160)
    })
    expect(onReorderWorkspaces).not.toHaveBeenCalled()

    // Single visible item (only Files) -> dragging is a no-op
    act(() => {
      root.render(
        <LeftRibbon
          activeWorkspaceId="files"
          workspaces={[]}
          onSelectWorkspace={vi.fn()}
          onReorderWorkspaces={onReorderWorkspaces}
          onOpenSettings={vi.fn()}
        />
      )
    })
    const singleItems = mockSlotRects(container)
    act(() => {
      dispatchPointer(singleItems[0]!, 'pointerdown', { clientY: 16, button: 0 })
      dispatchPointer(window, 'pointermove', { clientY: 100 })
      dispatchPointer(window, 'pointerup', { clientY: 100 })
      vi.advanceTimersByTime(160)
    })
    expect(singleItems[0]!.classList.contains('is-dragging')).toBe(false)
    expect(onReorderWorkspaces).not.toHaveBeenCalled()
  })

  it('handles rapid consecutive drag during drop-settle with optimistic parent re-render and cleans up on unmount mid-drag', () => {
    let currentOrder = ['files', 'opencourse:courses', 'notes-ext:graph']
    const renderWithOrder = (order: string[]): void => {
      currentOrder = order
      root.render(
        <LeftRibbon
          activeWorkspaceId="files"
          workspaces={workspaces}
          workspaceOrder={currentOrder}
          onSelectWorkspace={vi.fn()}
          onReorderWorkspaces={onReorderWorkspaces}
          onOpenSettings={vi.fn()}
        />
      )
    }
    const onReorderWorkspaces = vi.fn((nextOrder: string[]) => {
      renderWithOrder(nextOrder)
    })

    act(() => {
      renderWithOrder(currentOrder)
    })

    const items = mockSlotRects(container)
    const sortableGroup = container.querySelector<HTMLElement>('.left-ribbon-group--sortable')!

    // Drag 1: move Files (index 0) down to index 1, release (now settling for 140ms)
    act(() => {
      dispatchPointer(items[0]!, 'pointerdown', { clientY: 16, button: 0 })
      dispatchPointer(window, 'pointermove', { clientY: 16 + 38 })
    })
    expect(sortableGroup.classList.contains('is-reordering')).toBe(true)

    act(() => {
      dispatchPointer(window, 'pointerup', { clientY: 16 + 38 })
    })
    expect(items[0]!.classList.contains('is-settling')).toBe(true)
    // Settling must NOT block pointer events on the sortable group
    expect(sortableGroup.classList.contains('is-reordering')).toBe(false)

    // Immediately start Drag 2 on Graph (index 2) before settle finishes -> flushes Drag 1,
    // triggers parent optimistic re-render, and continues Drag 2 cleanly without cancellation.
    act(() => {
      dispatchPointer(items[2]!, 'pointerdown', { clientY: 92, button: 0 })
    })
    expect(onReorderWorkspaces).toHaveBeenCalledTimes(1)
    expect(onReorderWorkspaces).toHaveBeenCalledWith([
      'opencourse:courses',
      'files',
      'notes-ext:graph'
    ])

    // Drag Graph up 76px to top (index 0) and drop
    act(() => {
      dispatchPointer(window, 'pointermove', { clientY: 92 - 76 })
      dispatchPointer(window, 'pointerup', { clientY: 92 - 76 })
      vi.advanceTimersByTime(160)
    })
    expect(onReorderWorkspaces).toHaveBeenCalledTimes(2)
    expect(onReorderWorkspaces).toHaveBeenLastCalledWith([
      'notes-ext:graph',
      'opencourse:courses',
      'files'
    ])

    // Start Drag 3 and unmount mid-drag -> no stale timer commit or uncaught error
    const updatedItems = mockSlotRects(container)
    act(() => {
      dispatchPointer(updatedItems[0]!, 'pointerdown', { clientY: 16, button: 0 })
      dispatchPointer(window, 'pointermove', { clientY: 92 })
    })
    act(() => {
      root.unmount()
    })
    act(() => {
      dispatchPointer(window, 'pointerup', { clientY: 92 })
      vi.advanceTimersByTime(300)
    })
    expect(onReorderWorkspaces).toHaveBeenCalledTimes(2)
  })
})
