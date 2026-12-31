/**
 * Native Electron application menu with View -> Terminal (`Control+``) toggle.
 * Keeps the View -> Terminal checkbox enabled/checked state synchronized with
 * whichever BrowserWindow currently has focus.
 */

import { Menu, type MenuItemConstructorOptions } from 'electron'

export const VIEW_TERMINAL_MENU_ID = 'view-terminal'
export const VIEW_TERMINAL_ACCELERATOR = 'Control+`'

export interface ApplicationMenuTemplateOptions {
  appName: string
  platform: NodeJS.Platform
  onToggleTerminal: () => void
}

export interface TerminalMenuState {
  enabled: boolean
  checked: boolean
}

export interface ApplicationMenuController {
  syncTerminalMenuState: (state: TerminalMenuState) => void
}

export function buildApplicationMenuTemplate(
  options: ApplicationMenuTemplateOptions
): MenuItemConstructorOptions[] {
  const isMac = options.platform === 'darwin'

  const viewSubmenu: MenuItemConstructorOptions[] = [
    {
      id: VIEW_TERMINAL_MENU_ID,
      label: 'Terminal',
      type: 'checkbox',
      checked: false,
      enabled: false,
      accelerator: VIEW_TERMINAL_ACCELERATOR,
      click: () => options.onToggleTerminal()
    },
    { type: 'separator' },
    {
      label: 'Reload',
      click: (_item, focusedWindow) => {
        const win = focusedWindow as { webContents?: { reload: () => void } } | undefined
        win?.webContents?.reload()
      }
    },
    { role: 'forceReload' },
    { role: 'toggleDevTools' },
    { type: 'separator' },
    { role: 'resetZoom' },
    { role: 'zoomIn' },
    { role: 'zoomOut' },
    { type: 'separator' },
    { role: 'togglefullscreen' }
  ]

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: options.appName,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' }
            ] as MenuItemConstructorOptions[]
          }
        ]
      : []),
    {
      label: 'File',
      submenu: [isMac ? { role: 'close' } : { role: 'quit' }]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        ...(isMac
          ? ([
              { role: 'pasteAndMatchStyle' },
              { role: 'delete' },
              { role: 'selectAll' },
              { type: 'separator' },
              {
                label: 'Speech',
                submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }]
              }
            ] as MenuItemConstructorOptions[])
          : ([
              { role: 'delete' },
              { type: 'separator' },
              { role: 'selectAll' }
            ] as MenuItemConstructorOptions[]))
      ]
    },
    {
      label: 'View',
      submenu: viewSubmenu
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac
          ? ([
              { type: 'separator' },
              { role: 'front' },
              { type: 'separator' },
              { role: 'window' }
            ] as MenuItemConstructorOptions[])
          : ([{ role: 'close' }] as MenuItemConstructorOptions[]))
      ]
    }
  ]

  return template
}

export function createApplicationMenuController(
  options: ApplicationMenuTemplateOptions
): ApplicationMenuController {
  const menu = Menu.buildFromTemplate(buildApplicationMenuTemplate(options))
  Menu.setApplicationMenu(menu)

  return {
    syncTerminalMenuState(state: TerminalMenuState): void {
      const item = menu.getMenuItemById(VIEW_TERMINAL_MENU_ID)
      if (!item) return
      item.enabled = state.enabled
      item.checked = state.enabled && state.checked
    }
  }
}
