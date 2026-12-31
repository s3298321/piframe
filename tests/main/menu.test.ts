import type { MenuItemConstructorOptions } from 'electron'
import { describe, expect, it, vi } from 'vitest'

const mockItems = new Map<string, { id?: string; enabled: boolean; checked: boolean; click?: () => void }>()
const setApplicationMenuSpy = vi.fn()
const buildFromTemplateSpy = vi.fn((template: MenuItemConstructorOptions[]) => {
  mockItems.clear()
  const collect = (items: MenuItemConstructorOptions[]): void => {
    for (const item of items) {
      if (item.id) {
        mockItems.set(item.id, {
          id: item.id,
          enabled: item.enabled !== false,
          checked: Boolean(item.checked),
          click: typeof item.click === 'function' ? () => item.click?.({} as never, undefined, {} as never) : undefined
        })
      }
      if (Array.isArray(item.submenu)) {
        collect(item.submenu)
      }
    }
  }
  collect(template)
  return {
    getMenuItemById: (id: string) => mockItems.get(id) ?? null
  }
})

vi.mock('electron', () => ({
  Menu: {
    buildFromTemplate: (template: MenuItemConstructorOptions[]) => buildFromTemplateSpy(template),
    setApplicationMenu: (menu: unknown) => setApplicationMenuSpy(menu)
  }
}))

import {
  buildApplicationMenuTemplate,
  createApplicationMenuController,
  VIEW_TERMINAL_ACCELERATOR,
  VIEW_TERMINAL_MENU_ID
} from '../../src/main/menu'

describe('main/menu (View -> Terminal)', () => {
  it('builds a View -> Terminal checkbox item with Control+` accelerator', () => {
    const onToggleTerminal = vi.fn()
    const template = buildApplicationMenuTemplate({
      appName: 'piframe',
      platform: 'darwin',
      onToggleTerminal
    })

    const viewMenu = template.find((item) => item.label === 'View')
    expect(viewMenu).toBeDefined()
    const submenu = viewMenu?.submenu as MenuItemConstructorOptions[]
    const terminalItem = submenu.find((item) => item.id === VIEW_TERMINAL_MENU_ID)

    expect(terminalItem).toBeDefined()
    expect(terminalItem?.label).toBe('Terminal')
    expect(terminalItem?.type).toBe('checkbox')
    expect(terminalItem?.accelerator).toBe(VIEW_TERMINAL_ACCELERATOR)
    expect(terminalItem?.enabled).toBe(false)
    expect(terminalItem?.checked).toBe(false)

    terminalItem?.click?.({} as never, undefined, {} as never)
    expect(onToggleTerminal).toHaveBeenCalledTimes(1)
  })

  it('syncs enabled and checked state on the application menu controller', () => {
    const onToggleTerminal = vi.fn()
    const controller = createApplicationMenuController({
      appName: 'piframe',
      platform: 'darwin',
      onToggleTerminal
    })

    expect(setApplicationMenuSpy).toHaveBeenCalledTimes(1)

    const item = mockItems.get(VIEW_TERMINAL_MENU_ID)!
    expect(item.enabled).toBe(false)
    expect(item.checked).toBe(false)

    controller.syncTerminalMenuState({ enabled: true, checked: true })
    expect(item.enabled).toBe(true)
    expect(item.checked).toBe(true)

    controller.syncTerminalMenuState({ enabled: true, checked: false })
    expect(item.enabled).toBe(true)
    expect(item.checked).toBe(false)

    // Disabled menu item always unchecks even if checked=true is passed
    controller.syncTerminalMenuState({ enabled: false, checked: true })
    expect(item.enabled).toBe(false)
    expect(item.checked).toBe(false)
  })

  it('exposes View -> Reload without a Cmd/Ctrl+R accelerator while keeping forceReload and macOS hide', () => {
    const template = buildApplicationMenuTemplate({
      appName: 'piframe',
      platform: 'darwin',
      onToggleTerminal: vi.fn()
    })

    const viewMenu = template.find((item) => item.label === 'View')
    const submenu = viewMenu?.submenu as MenuItemConstructorOptions[]
    expect(submenu.find((item) => item.role === 'reload')).toBeUndefined()

    const reloadItem = submenu.find((item) => item.label === 'Reload')
    expect(reloadItem).toBeDefined()
    expect(reloadItem?.accelerator).toBeUndefined()

    const reloadSpy = vi.fn()
    reloadItem?.click?.({} as never, { webContents: { reload: reloadSpy } } as never, {} as never)
    expect(reloadSpy).toHaveBeenCalledTimes(1)

    expect(submenu.find((item) => item.role === 'forceReload')).toBeDefined()
    const appMenu = template[0]?.submenu as MenuItemConstructorOptions[]
    expect(appMenu.find((item) => item.role === 'hide')).toBeDefined()
  })
})
