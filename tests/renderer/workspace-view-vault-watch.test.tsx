// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  PiframeFileHandlerContribution,
  ThemeState,
  VaultWatchEvent
} from '../../src/shared/types'
import type {
  ExtensionModuleLoader,
  FileHandlerContext
} from '../../src/renderer/extensions/ExtensionHost'
import { WorkspaceView } from '../../src/renderer/workspace/WorkspaceView'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const DARK_THEME: ThemeState = {
  theme: 'bond',
  effectiveAppearance: 'dark',
  reducedTransparency: false
}

const LIGHT_THEME: ThemeState = {
  theme: 'panda',
  effectiveAppearance: 'light',
  reducedTransparency: false
}

const HANDLER: PiframeFileHandlerContribution = {
  id: 'custom-viewer',
  extensionId: 'piframe-custom',
  label: 'Custom Viewer',
  extensions: ['.html'],
  entryUrl: 'piframe-ext://piframe-custom/dist/piframe/viewer.mjs'
}

async function flushReact(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

describe('WorkspaceView FileHandlerContext.onVaultChange', () => {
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
    delete (window as unknown as { piframe?: unknown }).piframe
  })

  function installWatchMock(): {
    watch: ReturnType<typeof vi.fn>
    emit: (event: VaultWatchEvent) => void
    listenerCount: () => number
    unsubCalls: () => number
  } {
    const listeners = new Set<(event: VaultWatchEvent) => void>()
    let unsubCount = 0
    const watch = vi.fn((handler: (event: VaultWatchEvent) => void) => {
      listeners.add(handler)
      return () => {
        unsubCount += 1
        listeners.delete(handler)
      }
    })
    ;(window as unknown as { piframe: unknown }).piframe = {
      vault: { watch }
    }
    return {
      watch,
      emit: (event: VaultWatchEvent) => {
        for (const listener of [...listeners]) {
          listener(event)
        }
      },
      listenerCount: () => listeners.size,
      unsubCalls: () => unsubCount
    }
  }

  it('exposes ctx.onVaultChange, delivers VaultWatchEvent payloads, and unsubscribes cleanly on unsub()', async () => {
    const mock = installWatchMock()
    const captured = { ctx: null as FileHandlerContext | null }

    const moduleLoader: ExtensionModuleLoader = async () => ({
      default: (_mountEl, rawCtx) => {
        captured.ctx = rawCtx as FileHandlerContext
      }
    })

    act(() => {
      root.render(
        <WorkspaceView
          vaultPath="/vault"
          activeFilePath="site/index.html"
          themeState={DARK_THEME}
          fileHandler={HANDLER}
          externalChangeVersion={0}
          onAskAbout={vi.fn()}
          onRevealInFinder={vi.fn()}
          onOpenSettings={vi.fn()}
          moduleLoader={moduleLoader}
        />
      )
    })
    await flushReact()

    expect(captured.ctx).not.toBeNull()
    expect(typeof captured.ctx!.onVaultChange).toBe('function')

    const received: VaultWatchEvent[] = []
    const unsub = captured.ctx!.onVaultChange!((event) => {
      received.push(event)
    })

    expect(mock.watch).toHaveBeenCalledTimes(1)
    expect(mock.listenerCount()).toBe(1)

    const event1: VaultWatchEvent = { type: 'file-changed', path: 'site/style.css' }
    mock.emit(event1)
    expect(received).toEqual([event1])

    unsub()
    unsub()
    expect(mock.unsubCalls()).toBe(1)
    expect(mock.listenerCount()).toBe(0)

    mock.emit({ type: 'file-changed', path: 'site/app.js' })
    expect(received).toEqual([event1])
  })

  it('cleans up leaked subscriptions automatically when WorkspaceView unmounts', async () => {
    const mock = installWatchMock()
    const received: VaultWatchEvent[] = []

    const moduleLoader: ExtensionModuleLoader = async () => ({
      default: (_mountEl, rawCtx) => {
        const ctx = rawCtx as FileHandlerContext
        // Intentionally ignore returned unsub and return no cleanup from mount().
        ctx.onVaultChange?.((event) => {
          received.push(event)
        })
      }
    })

    act(() => {
      root.render(
        <WorkspaceView
          vaultPath="/vault"
          activeFilePath="site/index.html"
          themeState={DARK_THEME}
          fileHandler={HANDLER}
          externalChangeVersion={0}
          onAskAbout={vi.fn()}
          onRevealInFinder={vi.fn()}
          onOpenSettings={vi.fn()}
          moduleLoader={moduleLoader}
        />
      )
    })
    await flushReact()

    expect(mock.listenerCount()).toBe(1)
    mock.emit({ type: 'file-changed', path: 'site/style.css' })
    expect(received).toHaveLength(1)

    act(() => {
      root.unmount()
    })

    expect(mock.unsubCalls()).toBe(1)
    expect(mock.listenerCount()).toBe(0)

    mock.emit({ type: 'file-changed', path: 'site/style.css' })
    expect(received).toHaveLength(1)
  })

  it('cleans up leaked subscriptions automatically when activeFilePath changes', async () => {
    const mock = installWatchMock()
    const firstFileEvents: VaultWatchEvent[] = []
    const secondFileEvents: VaultWatchEvent[] = []

    const moduleLoader: ExtensionModuleLoader = async () => ({
      default: (_mountEl, rawCtx) => {
        const ctx = rawCtx as FileHandlerContext
        // Intentionally do not unsubscribe when activeFilePath changes.
        ctx.onVaultChange?.((event) => {
          if (ctx.filePath === 'site/a.html') {
            firstFileEvents.push(event)
          } else {
            secondFileEvents.push(event)
          }
        })
      }
    })

    act(() => {
      root.render(
        <WorkspaceView
          vaultPath="/vault"
          activeFilePath="site/a.html"
          themeState={DARK_THEME}
          fileHandler={HANDLER}
          externalChangeVersion={0}
          onAskAbout={vi.fn()}
          onRevealInFinder={vi.fn()}
          onOpenSettings={vi.fn()}
          moduleLoader={moduleLoader}
        />
      )
    })
    await flushReact()

    expect(mock.listenerCount()).toBe(1)

    act(() => {
      root.render(
        <WorkspaceView
          vaultPath="/vault"
          activeFilePath="site/b.html"
          themeState={DARK_THEME}
          fileHandler={HANDLER}
          externalChangeVersion={0}
          onAskAbout={vi.fn()}
          onRevealInFinder={vi.fn()}
          onOpenSettings={vi.fn()}
          moduleLoader={moduleLoader}
        />
      )
    })
    await flushReact()

    expect(mock.unsubCalls()).toBe(1)
    expect(mock.listenerCount()).toBe(1)

    mock.emit({ type: 'file-changed', path: 'site/shared.css' })
    expect(firstFileEvents).toHaveLength(0)
    expect(secondFileEvents).toEqual([{ type: 'file-changed', path: 'site/shared.css' }])
  })

  it('preserves active onVaultChange subscriptions across theme updates for the same mounted file', async () => {
    const mock = installWatchMock()
    const received: VaultWatchEvent[] = []

    const moduleLoader: ExtensionModuleLoader = async () => ({
      default: (_mountEl, rawCtx) => {
        const ctx = rawCtx as FileHandlerContext
        return ctx.onVaultChange?.((event) => {
          received.push(event)
        })
      }
    })

    act(() => {
      root.render(
        <WorkspaceView
          vaultPath="/vault"
          activeFilePath="site/index.html"
          themeState={DARK_THEME}
          fileHandler={HANDLER}
          externalChangeVersion={0}
          onAskAbout={vi.fn()}
          onRevealInFinder={vi.fn()}
          onOpenSettings={vi.fn()}
          moduleLoader={moduleLoader}
        />
      )
    })
    await flushReact()

    act(() => {
      root.render(
        <WorkspaceView
          vaultPath="/vault"
          activeFilePath="site/index.html"
          themeState={LIGHT_THEME}
          fileHandler={HANDLER}
          externalChangeVersion={0}
          onAskAbout={vi.fn()}
          onRevealInFinder={vi.fn()}
          onOpenSettings={vi.fn()}
          moduleLoader={moduleLoader}
        />
      )
    })
    await flushReact()

    expect(mock.unsubCalls()).toBe(0)
    expect(mock.listenerCount()).toBe(1)

    const event: VaultWatchEvent = { type: 'tree-changed' }
    mock.emit(event)
    expect(received).toEqual([event])
  })

  it('returns a safe no-op unsubscribe when window.piframe.vault.watch is unavailable', async () => {
    const captured = { ctx: null as FileHandlerContext | null }

    const moduleLoader: ExtensionModuleLoader = async () => ({
      default: (_mountEl, rawCtx) => {
        captured.ctx = rawCtx as FileHandlerContext
      }
    })

    act(() => {
      root.render(
        <WorkspaceView
          vaultPath="/vault"
          activeFilePath="site/index.html"
          themeState={DARK_THEME}
          fileHandler={HANDLER}
          externalChangeVersion={0}
          onAskAbout={vi.fn()}
          onRevealInFinder={vi.fn()}
          onOpenSettings={vi.fn()}
          moduleLoader={moduleLoader}
        />
      )
    })
    await flushReact()

    expect(typeof captured.ctx?.onVaultChange).toBe('function')
    const unsub = captured.ctx!.onVaultChange!(vi.fn())
    expect(() => unsub()).not.toThrow()
  })
})
