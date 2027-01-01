// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiframeFileHandlerContribution, ThemeState } from '../../src/shared/types'
import type {
  ExtensionModuleLoader,
  FileHandlerContext
} from '../../src/renderer/extensions/ExtensionHost'
import { WorkspaceView } from '../../src/renderer/workspace/WorkspaceView'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const THEME: ThemeState = {
  theme: 'bond',
  effectiveAppearance: 'dark',
  reducedTransparency: false
}

const SVG_HANDLER: PiframeFileHandlerContribution = {
  id: 'svg-viewer',
  extensionId: 'piframe-svg',
  label: 'SVG Viewer',
  extensions: ['.svg'],
  entryUrl: 'piframe-ext://piframe-svg/dist/piframe/svg-viewer.mjs'
}

const NOTE_HANDLER: PiframeFileHandlerContribution = {
  id: 'markdown',
  extensionId: 'piframe-markdown',
  label: 'Markdown Editor',
  extensions: ['.md'],
  entryUrl: 'piframe-ext://piframe-markdown/dist/piframe/markdown.mjs'
}

async function flushReact(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

describe('WorkspaceView core-owned FilePaneHeader & ctx.header', () => {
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
    document.body.innerHTML = ''
  })

  it('renders filename, core File options tooltip, Reveal in Finder, separator, Delete, and Close button', async () => {
    const onRevealInFinder = vi.fn()
    const onDeleteFile = vi.fn()
    const onCloseFile = vi.fn()
    const onWordWrap = vi.fn()

    const moduleLoader: ExtensionModuleLoader = async () => ({
      default: (mountEl, rawCtx) => {
        const ctx = rawCtx as FileHandlerContext
        mountEl.textContent = 'note body'
        ctx.header.setMenuItems([
          {
            id: 'word-wrap',
            label: 'Word wrap',
            onSelect: onWordWrap
          }
        ])
      }
    })

    act(() => {
      root.render(
        <WorkspaceView
          projectPath="/project"
          activeFilePath="folder/note.md"
          themeState={THEME}
          fileHandler={NOTE_HANDLER}
          externalChangeVersion={0}
          onAskAbout={vi.fn()}
          onRevealInFinder={onRevealInFinder}
          onDeleteFile={onDeleteFile}
          onCloseFile={onCloseFile}
          onOpenSettings={vi.fn()}
          moduleLoader={moduleLoader}
        />
      )
    })
    await flushReact()

    const header = container.querySelector<HTMLElement>('.pf-pane-header')!
    expect(header).toBeTruthy()
    const title = header.querySelector<HTMLElement>('.pf-pane-title')!
    expect(title.textContent).toBe('note.md')
    expect(title.getAttribute('title')).toBe('folder/note.md')

    const menuTrigger = header.querySelector<HTMLButtonElement>('.workspace-menu-trigger')!
    const closeBtn = header.querySelector<HTMLButtonElement>('button[aria-label="Close file"]')!
    expect(menuTrigger).toBeTruthy()
    expect(closeBtn).toBeTruthy()
    expect(menuTrigger.closest('.pf-tooltip-trigger')).toBeTruthy()
    expect(
      Boolean(menuTrigger.compareDocumentPosition(closeBtn) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true)

    // Open menu and verify order: Word wrap | Reveal in Finder | Delete (always last with separator)
    act(() => {
      menuTrigger.click()
    })

    const menu = document.body.querySelector<HTMLElement>('[role="menu"]')!
    expect(menu).toBeTruthy()
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    const labels = items.map((item) => item.querySelector('.pf-menu-item-label')?.textContent)
    expect(labels).toEqual(['Word wrap', 'Reveal in Finder', 'Delete'])

    // Delete is preceded by a separator and marked danger
    const deleteItem = items[2]!
    expect(deleteItem.classList.contains('danger')).toBe(true)
    expect(deleteItem.previousElementSibling?.getAttribute('role')).toBe('separator')

    // Click Reveal in Finder
    act(() => {
      items[1]!.click()
    })
    expect(onRevealInFinder).toHaveBeenCalledWith('folder/note.md')

    // Reopen and click Delete
    act(() => {
      menuTrigger.click()
    })
    const deleteBtn2 = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((el) => el.textContent?.includes('Delete'))!
    act(() => {
      deleteBtn2.click()
    })
    expect(onDeleteFile).toHaveBeenCalledWith('folder/note.md')

    // Click Close file
    act(() => {
      closeBtn.click()
    })
    expect(onCloseFile).toHaveBeenCalledTimes(1)
  })

  it('mounts extension custom elements into actionsEl left of menu trigger alongside badge and status', async () => {
    const moduleLoader: ExtensionModuleLoader = async () => ({
      default: (mountEl, rawCtx) => {
        const ctx = rawCtx as FileHandlerContext
        mountEl.textContent = 'svg canvas'
        ctx.header.setBadge('SVG')
        ctx.header.setStatus('Saving…', 'dirty')
        const switcher = document.createElement('button')
        switcher.type = 'button'
        switcher.className = 'svg-mode-switch'
        switcher.textContent = 'Rendered'
        ctx.header.actionsEl.appendChild(switcher)
        return () => {
          switcher.remove()
        }
      }
    })

    act(() => {
      root.render(
        <WorkspaceView
          projectPath="/project"
          activeFilePath="art/diagram.svg"
          themeState={THEME}
          fileHandler={SVG_HANDLER}
          externalChangeVersion={0}
          onAskAbout={vi.fn()}
          onRevealInFinder={vi.fn()}
          onDeleteFile={vi.fn()}
          onCloseFile={vi.fn()}
          onOpenSettings={vi.fn()}
          moduleLoader={moduleLoader}
        />
      )
    })
    await flushReact()

    const header = container.querySelector<HTMLElement>('.pf-pane-header')!
    expect(header.querySelector('.pf-badge')?.textContent).toBe('SVG')
    const status = header.querySelector<HTMLElement>('.pf-pane-status')!
    expect(status.textContent).toBe('Saving…')
    expect(status.classList.contains('pf-pane-status--dirty')).toBe(true)

    const switcher = header.querySelector<HTMLButtonElement>('.pf-pane-ext-actions .svg-mode-switch')!
    const menuTrigger = header.querySelector<HTMLButtonElement>('.workspace-menu-trigger')!
    expect(switcher).toBeTruthy()
    expect(
      Boolean(switcher.compareDocumentPosition(menuTrigger) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true)
  })

  it('refreshes lazy menu getters on closeOnSelect=false toggles and on reopen', async () => {
    let wordWrap = true
    const moduleLoader: ExtensionModuleLoader = async () => ({
      default: (_mountEl, rawCtx) => {
        const ctx = rawCtx as FileHandlerContext
        ctx.header.setMenuItems(() => [
          {
            id: 'word-wrap',
            label: 'Word wrap',
            hint: wordWrap ? 'On' : 'Off',
            checked: wordWrap,
            checkType: 'checkbox',
            hideCheck: true,
            closeOnSelect: false,
            onSelect: () => {
              wordWrap = !wordWrap
            }
          }
        ])
      }
    })

    act(() => {
      root.render(
        <WorkspaceView
          projectPath="/project"
          activeFilePath="code.ts"
          themeState={THEME}
          fileHandler={NOTE_HANDLER}
          externalChangeVersion={0}
          onAskAbout={vi.fn()}
          onRevealInFinder={vi.fn()}
          onDeleteFile={vi.fn()}
          onCloseFile={vi.fn()}
          onOpenSettings={vi.fn()}
          moduleLoader={moduleLoader}
        />
      )
    })
    await flushReact()

    const menuTrigger = container.querySelector<HTMLButtonElement>('.workspace-menu-trigger')!
    act(() => {
      menuTrigger.click()
    })

    let wrapItem = document.body.querySelector<HTMLButtonElement>('[role="menuitemcheckbox"]')!
    expect(wrapItem.querySelector('.pf-menu-item-hint')?.textContent).toBe('On')

    // Click toggle: menu stays open and hint updates live to Off
    act(() => {
      wrapItem.click()
    })
    wrapItem = document.body.querySelector<HTMLButtonElement>('[role="menuitemcheckbox"]')!
    expect(wrapItem).toBeTruthy()
    expect(wrapItem.querySelector('.pf-menu-item-hint')?.textContent).toBe('Off')

    // Close menu, mutate closure state externally, reopen -> fresh value
    act(() => {
      menuTrigger.click()
    })
    wordWrap = true
    act(() => {
      menuTrigger.click()
    })
    wrapItem = document.body.querySelector<HTMLButtonElement>('[role="menuitemcheckbox"]')!
    expect(wrapItem.querySelector('.pf-menu-item-hint')?.textContent).toBe('On')
  })

  it('synchronously resets badge, status, custom controls, and menu items when switching files', async () => {
    const moduleLoader: ExtensionModuleLoader = async () => ({
      default: (_mountEl, rawCtx) => {
        const ctx = rawCtx as FileHandlerContext
        ctx.header.setBadge('SVG')
        ctx.header.setStatus('Saving…', 'dirty')
        const btn = document.createElement('button')
        btn.className = 'custom-svg-btn'
        ctx.header.actionsEl.appendChild(btn)
        ctx.header.setMenuItems([{ id: 'wrap', label: 'Word wrap', onSelect: vi.fn() }])
      }
    })

    act(() => {
      root.render(
        <WorkspaceView
          projectPath="/project"
          activeFilePath="diagram.svg"
          themeState={THEME}
          fileHandler={SVG_HANDLER}
          externalChangeVersion={0}
          onAskAbout={vi.fn()}
          onRevealInFinder={vi.fn()}
          onDeleteFile={vi.fn()}
          onCloseFile={vi.fn()}
          onOpenSettings={vi.fn()}
          moduleLoader={moduleLoader}
        />
      )
    })
    await flushReact()
    expect(container.querySelector('.pf-badge')?.textContent).toBe('SVG')
    expect(container.querySelector('.custom-svg-btn')).toBeTruthy()

    // Switch to unsupported file
    act(() => {
      root.render(
        <WorkspaceView
          projectPath="/project"
          activeFilePath="archive.bin"
          themeState={THEME}
          fileHandler={null}
          externalChangeVersion={0}
          onAskAbout={vi.fn()}
          onRevealInFinder={vi.fn()}
          onDeleteFile={vi.fn()}
          onCloseFile={vi.fn()}
          onOpenSettings={vi.fn()}
          moduleLoader={moduleLoader}
        />
      )
    })

    // Synchronously cleared without lingering stale UI
    const header = container.querySelector<HTMLElement>('.pf-pane-header')!
    expect(header.querySelector('.pf-pane-title')?.textContent).toBe('archive.bin')
    expect(header.querySelector('.pf-badge')).toBeNull()
    expect(header.querySelector('.pf-pane-status')).toBeNull()
    expect(header.querySelector('.custom-svg-btn')).toBeNull()

    const menuTrigger = header.querySelector<HTMLButtonElement>('.workspace-menu-trigger')!
    act(() => {
      menuTrigger.click()
    })
    const labels = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).map((el) => el.querySelector('.pf-menu-item-label')?.textContent)
    expect(labels).toEqual(['Reveal in Finder', 'Delete'])
  })

  it('renders core header with Delete and Close on locked files', async () => {
    const onCloseFile = vi.fn()
    const onDeleteFile = vi.fn()

    act(() => {
      root.render(
        <WorkspaceView
          projectPath="/project"
          activeFilePath="secret.md"
          activeNodeLocked={true}
          themeState={THEME}
          fileHandler={NOTE_HANDLER}
          externalChangeVersion={0}
          onAskAbout={vi.fn()}
          onRevealInFinder={vi.fn()}
          onDeleteFile={onDeleteFile}
          onCloseFile={onCloseFile}
          onOpenSettings={vi.fn()}
        />
      )
    })
    await flushReact()

    const header = container.querySelector<HTMLElement>('.pf-pane-header')!
    expect(header).toBeTruthy()
    expect(header.querySelector('.pf-pane-title')?.textContent).toBe('secret.md')
    expect(header.querySelector('button[aria-label="Close file"]')).toBeTruthy()

    act(() => {
      header.querySelector<HTMLButtonElement>('.workspace-menu-trigger')!.click()
    })
    const labels = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).map((el) => el.querySelector('.pf-menu-item-label')?.textContent)
    expect(labels).toEqual(['Reveal in Finder', 'Delete'])
  })

  it('ignores late async ctx.header calls from an unmounted previous file', async () => {
    let staleHeader: FileHandlerContext['header'] | null = null
    const moduleLoader: ExtensionModuleLoader = async (entryUrl) => ({
      default: (_mountEl, rawCtx) => {
        const ctx = rawCtx as FileHandlerContext
        if (entryUrl === SVG_HANDLER.entryUrl) {
          staleHeader = ctx.header
          ctx.header.setBadge('SVG')
          ctx.header.setStatus('Loading…', 'muted')
        } else {
          ctx.header.setBadge('MD')
          ctx.header.setStatus('Saved', 'muted')
          ctx.header.setMenuItems([{ id: 'line-numbers', label: 'Line numbers', onSelect: vi.fn() }])
        }
      }
    })

    act(() => {
      root.render(
        <WorkspaceView
          projectPath="/project"
          activeFilePath="art/diagram.svg"
          themeState={THEME}
          fileHandler={SVG_HANDLER}
          externalChangeVersion={0}
          onAskAbout={vi.fn()}
          onRevealInFinder={vi.fn()}
          onDeleteFile={vi.fn()}
          onCloseFile={vi.fn()}
          onOpenSettings={vi.fn()}
          moduleLoader={moduleLoader}
        />
      )
    })
    await flushReact()
    expect(staleHeader).not.toBeNull()

    // Switch to file B
    act(() => {
      root.render(
        <WorkspaceView
          projectPath="/project"
          activeFilePath="notes/doc.md"
          themeState={THEME}
          fileHandler={NOTE_HANDLER}
          externalChangeVersion={0}
          onAskAbout={vi.fn()}
          onRevealInFinder={vi.fn()}
          onDeleteFile={vi.fn()}
          onCloseFile={vi.fn()}
          onOpenSettings={vi.fn()}
          moduleLoader={moduleLoader}
        />
      )
    })
    await flushReact()

    // Fire late async callbacks from outgoing file A -> must NOT wipe file B's header state
    act(() => {
      staleHeader!.setBadge('SVG')
      staleHeader!.setStatus('Not saved', 'err')
      staleHeader!.setMenuItems([{ id: 'stale', label: 'Stale item', onSelect: vi.fn() }])
    })

    const header = container.querySelector<HTMLElement>('.pf-pane-header')!
    expect(header.querySelector('.pf-badge')?.textContent).toBe('MD')
    expect(header.querySelector('.pf-pane-status')?.textContent).toBe('Saved')

    act(() => {
      header.querySelector<HTMLButtonElement>('.workspace-menu-trigger')!.click()
    })
    const labels = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).map((el) => el.querySelector('.pf-menu-item-label')?.textContent)
    expect(labels).toEqual(['Line numbers', 'Reveal in Finder', 'Delete'])
  })
})
