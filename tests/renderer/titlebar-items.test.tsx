// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import TitleBar, {
  computeTitleBarLeftWidth,
  filterTitleBarItemsForWindow
} from '../../src/renderer/components/TitleBar'
import { createWindowContextHydrator } from '../../src/renderer/window-context'
import type {
  ExtensionModuleExports,
  ExtensionModuleLoader,
  TitleBarItemExtensionContext
} from '../../src/renderer/extensions/ExtensionHost'
import { collectSortedTitleBarItems } from '../../src/renderer/extensions/useExtensions'
import type {
  PiframeExtensionDescriptor,
  PiframeTitleBarItemContribution
} from '../../src/shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flushReact(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function makeExtension(
  id: string,
  titleBarItems: PiframeTitleBarItemContribution[],
  enabled = true
): PiframeExtensionDescriptor {
  return {
    id,
    name: id,
    scope: 'user',
    source: id,
    rootDir: `/tmp/${id}`,
    enabled,
    hasPiExtension: false,
    hasPiframeManifest: true,
    hasBackend: false,
    fileHandlers: [],
    workspaces: [],
    chatBlocks: [],
    settingsTabs: [],
    titleBarItems
  }
}

function makeItem(
  extensionId: string,
  id: string,
  overrides?: Partial<PiframeTitleBarItemContribution>
): PiframeTitleBarItemContribution {
  return {
    extensionId,
    id,
    itemKey: `${extensionId}:${id}`,
    label: id,
    entryUrl: `piframe-ext://${extensionId}/${id}.mjs?v=1`,
    windows: 'main',
    ...overrides
  }
}

function makeStubContext(
  item: PiframeTitleBarItemContribution,
  isMainWindow: boolean
): TitleBarItemExtensionContext {
  return {
    kind: 'titleBarItem',
    extensionId: item.extensionId,
    itemId: item.id,
    windowId: 1,
    isMainWindow,
    projectPath: '/tmp/project',
    theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
    rpc: {
      call: (async () => undefined) as TitleBarItemExtensionContext['rpc']['call'],
      onEvent: () => () => {}
    },
    settings: {
      getAll: async () => ({}),
      get: async () => undefined,
      set: async () => {},
      delete: async () => {},
      reset: async () => {},
      getSecretStatus: async (key) => ({ key, configured: false, source: 'none' }),
      listSecrets: async () => [],
      setSecret: async (key) => ({ key, configured: true, source: 'stored' }),
      deleteSecret: async () => {},
      onChange: () => () => {}
    },
    services: {
      has: async () => false,
      list: async () => [],
      call: (async () => undefined) as TitleBarItemExtensionContext['services']['call'],
      onChanged: () => () => {}
    },
    onThemeChange: () => () => {},
    onOpenWorkspace: () => {},
    onOpenSettings: () => {},
    onOpenExternal: async () => {}
  }
}

describe('TitleBar extension items', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        disconnect(): void {}
      }
    )
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    vi.unstubAllGlobals()
  })

  it('collects enabled titleBarItems sorted by order, label, then itemKey', () => {
    const extA = makeExtension('ext-a', [
      makeItem('ext-a', 'z', { label: 'Zeta' }),
      makeItem('ext-a', 'a', { label: 'Alpha', order: 10 })
    ])
    const extB = makeExtension('ext-b', [
      makeItem('ext-b', 'b', { label: 'Beta', order: 10 }),
      makeItem('ext-b', 'm', { label: 'Mid' })
    ])
    const disabledExt = makeExtension(
      'ext-off',
      [makeItem('ext-off', 'off', { label: 'Off', order: 1 })],
      false
    )

    const sorted = collectSortedTitleBarItems([extA, extB, disabledExt])
    expect(sorted.map((item) => item.itemKey)).toEqual([
      'ext-a:a',
      'ext-b:b',
      'ext-b:m',
      'ext-a:z'
    ])
  })

  it('filters titleBarItems by window scope for primary vs secondary windows', () => {
    const allItem = makeItem('oc', 'pomodoro', { windows: 'all' })
    const mainItem = makeItem('org', 'status', { windows: 'main' })

    expect(filterTitleBarItemsForWindow([allItem, mainItem], false).map((i) => i.itemKey)).toEqual([
      'oc:pomodoro',
      'org:status'
    ])
    expect(filterTitleBarItemsForWindow([allItem, mainItem], true).map((i) => i.itemKey)).toEqual([
      'oc:pomodoro'
    ])
  })

  it('mounts items compactly without loading text and preserves all-window widgets on promotion', async () => {
    const allItem = makeItem('oc', 'pomodoro', { label: 'Pomodoro', windows: 'all' })
    const mainItem = makeItem('org', 'status', { label: 'Status', windows: 'main' })

    let resolveAllImport!: (mod: ExtensionModuleExports) => void
    let allMountCount = 0
    let allCleanupCount = 0
    let mainMountCount = 0

    const moduleLoader: ExtensionModuleLoader = (url) => {
      if (url === allItem.entryUrl) {
        return new Promise((resolve) => {
          resolveAllImport = resolve
        })
      }
      return Promise.resolve({
        default: (el: HTMLElement) => {
          mainMountCount += 1
          const badge = document.createElement('span')
          badge.className = 'stub-main-item'
          badge.textContent = 'MAIN'
          el.appendChild(badge)
          return () => {
            badge.remove()
          }
        }
      })
    }

    const renderBar = async (isSecondary: boolean): Promise<void> => {
      const visible = filterTitleBarItemsForWindow([allItem, mainItem], isSecondary)
      await act(async () => {
        root.render(
          <TitleBar
            project={{ path: '/tmp/project', name: 'Project', lastOpenedAt: 0 }}
            activeTitle="OpenCourse"
            chatOpen={false}
            onToggleChat={() => {}}
            titleBarItems={visible}
            buildTitleBarItemContext={(item) => makeStubContext(item, !isSecondary)}
            moduleLoader={moduleLoader}
          />
        )
      })
    }

    // Start as secondary window: only 'all' item is pending; no "Loading ..." text shown
    await renderBar(true)
    expect(container.querySelector('.titlebar-left')?.textContent).not.toContain('Loading')
    expect(container.querySelector('.extension-mount-loading')).toBeNull()

    resolveAllImport({
      default: (el) => {
        allMountCount += 1
        const clock = document.createElement('button')
        clock.className = 'stub-all-item'
        clock.textContent = '40:00'
        el.appendChild(clock)
        return () => {
          allCleanupCount += 1
          clock.remove()
        }
      }
    })
    await flushReact()

    expect(allMountCount).toBe(1)
    expect(mainMountCount).toBe(0)
    expect(container.querySelector('.titlebar-left .stub-all-item')?.textContent).toBe('40:00')
    expect(container.querySelector('.titlebar-left .stub-main-item')).toBeNull()

    // Promote secondary window to primary: main item mounts, 'all' item stays mounted without remount
    await renderBar(false)
    await flushReact()

    expect(allMountCount).toBe(1)
    expect(allCleanupCount).toBe(0)
    expect(mainMountCount).toBe(1)
    expect(container.querySelector('.titlebar-left .stub-all-item')?.textContent).toBe('40:00')
    expect(container.querySelector('.titlebar-left .stub-main-item')?.textContent).toBe('MAIN')
  })

  it('isolates broken titleBarItems into a compact alert without blocking sibling items', async () => {
    const brokenItem = makeItem('broken', 'crash', { label: 'Crash', windows: 'all' })
    const healthyItem = makeItem('healthy', 'ok', { label: 'Healthy', windows: 'all' })

    const moduleLoader: ExtensionModuleLoader = (url) => {
      if (url === brokenItem.entryUrl) {
        return Promise.reject(new Error('Boom module load'))
      }
      return Promise.resolve({
        default: (el: HTMLElement) => {
          const span = document.createElement('span')
          span.className = 'stub-healthy'
          span.textContent = 'OK'
          el.appendChild(span)
          return () => span.remove()
        }
      })
    }

    await act(async () => {
      root.render(
        <TitleBar
          project={{ path: '/tmp/project', name: 'Project', lastOpenedAt: 0 }}
          activeTitle="Project"
          chatOpen={false}
          onToggleChat={() => {}}
          titleBarItems={[brokenItem, healthyItem]}
          buildTitleBarItemContext={(item) => makeStubContext(item, true)}
          moduleLoader={moduleLoader}
        />
      )
    })
    await flushReact()

    const alert = container.querySelector<HTMLElement>(
      '.titlebar-left .extension-mount-error-compact[role="alert"]'
    )
    expect(alert).not.toBeNull()
    expect(alert?.getAttribute('title')).toContain('Boom module load')
    expect(container.querySelector('.titlebar-left .extension-mount-error')).toBeNull()
    expect(container.querySelector('.titlebar-left .stub-healthy')?.textContent).toBe('OK')
  })

  it('caps --titlebar-left-width so right-side controls remain reachable on narrow windows', () => {
    // Wide window: uses full measured left width
    expect(computeTitleBarLeftWidth(220, 140, 1200)).toBe(220)
    // Narrow window: caps left width so controlsWidth + gap + titlebar padding fit
    expect(computeTitleBarLeftWidth(500, 140, 480)).toBeLessThanOrEqual(480 - 140 - 48)
    expect(computeTitleBarLeftWidth(50, 140, 480)).toBe(104)
  })

  it('ignores stale initial getWindowContext once a live onWindowContextChanged promotion arrives', () => {
    const applied: Array<{ windowId: number; isSecondaryWindow: boolean }> = []
    const hydrator = createWindowContextHydrator((ctx) => {
      applied.push({ windowId: ctx.windowId, isSecondaryWindow: ctx.isSecondaryWindow })
    })

    // Live promotion arrives before initial getWindowContext() settles
    hydrator.applyLive({ windowId: 2, initialWorkspaceId: 'opencourse', isSecondaryWindow: false })
    hydrator.applyInitial({
      windowId: 2,
      initialWorkspaceId: 'opencourse',
      isSecondaryWindow: true
    })

    expect(applied).toEqual([{ windowId: 2, isSecondaryWindow: false }])
  })
})
