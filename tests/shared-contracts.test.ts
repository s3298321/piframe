import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { IPC_CHANNELS } from '../src/shared/ipc'
import {
  BUILTIN_SETTINGS_TAB_IDS,
  DEFAULT_VAULT_SETTINGS,
  PIFRAME_SETTING_KEYS,
  SHARED_VAULT_SETTING_KEYS
} from '../src/shared/types'

describe('shared contracts', () => {
  it('exposes unique IPC channel names across all namespaces', () => {
    const channels = Object.values(IPC_CHANNELS).flatMap((group) => Object.values(group))
    expect(channels.length).toBeGreaterThan(30)
    expect(new Set(channels).size).toBe(channels.length)

    expect(IPC_CHANNELS.vault.removeRecent).toBe('vault:removeRecent')
    expect(IPC_CHANNELS.vault.onSettingsChanged).toBe('vault:settingsChanged')
    expect(IPC_CHANNELS.files.stat).toBe('files:stat')
    expect(IPC_CHANNELS.files.readText).toBe('files:readText')
    expect(IPC_CHANNELS.files.readBytes).toBe('files:readBytes')
    expect(IPC_CHANNELS.files.writeText).toBe('files:writeText')
    expect(IPC_CHANNELS.files.writeBytes).toBe('files:writeBytes')
    expect(IPC_CHANNELS.files.duplicate).toBe('files:duplicate')
    expect(IPC_CHANNELS.files.copy).toBe('files:copy')
    expect(IPC_CHANNELS.pi.getEnvironment).toBe('pi:getEnvironment')
    expect(IPC_CHANNELS.pi.setVaultTrust).toBe('pi:setVaultTrust')
    expect(IPC_CHANNELS.pi.listProviders).toBe('pi:listProviders')
    expect(IPC_CHANNELS.pi.installPackage).toBe('pi:installPackage')
    expect(IPC_CHANNELS.pi.respondChatBlockRequest).toBe('pi:respondChatBlockRequest')
    expect(IPC_CHANNELS.pi.getToolResultOutput).toBe('pi:getToolResultOutput')
    expect(IPC_CHANNELS.pi.claimSession).toBe('pi:claimSession')
    expect(IPC_CHANNELS.extensions.list).toBe('extensions:list')
    expect(IPC_CHANNELS.extensions.callBackend).toBe('extensions:callBackend')
    expect(IPC_CHANNELS.extensions.getAllSettings).toBe('extensions:settings:getAll')
    expect(IPC_CHANNELS.extensions.setSecret).toBe('extensions:secrets:set')
    expect(IPC_CHANNELS.extensions.onSettingsChanged).toBe('extensions:settings:changed')
    expect(IPC_CHANNELS.app.windowReady).toBe('app:windowReady')
    expect(IPC_CHANNELS.app.getWindowContext).toBe('app:getWindowContext')
    expect(IPC_CHANNELS.app.openWorkspaceWindow).toBe('app:openWorkspaceWindow')
    expect(IPC_CHANNELS.app.getUpdate).toBe('app:getUpdate')
    expect(IPC_CHANNELS.app.checkUpdate).toBe('app:checkUpdate')
    expect(IPC_CHANNELS.app.setUpdateAutomatic).toBe('app:setUpdateAutomatic')
    expect(IPC_CHANNELS.app.installUpdate).toBe('app:installUpdate')
    expect(IPC_CHANNELS.app.onUpdateChanged).toBe('app:updateChanged')
    expect(BUILTIN_SETTINGS_TAB_IDS.slice(-2)).toEqual(['updates', 'about'])
    expect(IPC_CHANNELS.dictation.listProviders).toBe('dictation:listProviders')
    expect(IPC_CHANNELS.dictation.begin).toBe('dictation:begin')
    expect(IPC_CHANNELS.dictation.connect).toBe('dictation:connect')
    expect(IPC_CHANNELS.dictation.transcribe).toBe('dictation:transcribe')
    expect(IPC_CHANNELS.dictation.end).toBe('dictation:end')
    expect(IPC_CHANNELS.dictation.onEnded).toBe('dictation:ended')
    expect(IPC_CHANNELS.terminal.create).toBe('terminal:create')
    expect(IPC_CHANNELS.terminal.write).toBe('terminal:write')
    expect(IPC_CHANNELS.terminal.resize).toBe('terminal:resize')
    expect(IPC_CHANNELS.terminal.kill).toBe('terminal:kill')
    expect(IPC_CHANNELS.terminal.onData).toBe('terminal:data')
    expect(IPC_CHANNELS.terminal.onExit).toBe('terminal:exit')
    expect(IPC_CHANNELS.terminal.onToggle).toBe('terminal:toggle')
    expect(IPC_CHANNELS.terminal.setVisibility).toBe('terminal:setVisibility')
  })

  it('defaults to files workspace, bond theme, and hidden dotfiles', () => {
    expect(DEFAULT_VAULT_SETTINGS.activeWorkspaceId).toBe('files')
    expect(DEFAULT_VAULT_SETTINGS.hiddenRibbonWorkspaces).toEqual([])
    expect(DEFAULT_VAULT_SETTINGS.ribbonWorkspaceOrder).toEqual([])
    expect(PIFRAME_SETTING_KEYS).toContain('ribbonWorkspaceOrder')
    expect(SHARED_VAULT_SETTING_KEYS).toContain('ribbonWorkspaceOrder')
    expect(DEFAULT_VAULT_SETTINGS.theme).toBe('bond')
    expect(DEFAULT_VAULT_SETTINGS.showHiddenFiles).toBe(false)
    expect(DEFAULT_VAULT_SETTINGS.dictationProvider).toBeNull()
    expect(DEFAULT_VAULT_SETTINGS.dictationModel).toBeNull()
    expect(DEFAULT_VAULT_SETTINGS.terminalOpen).toBe(false)
    expect(DEFAULT_VAULT_SETTINGS.terminalHeight).toBe(260)
  })

  it('allows module/blob Web Workers and WASM codecs in renderer CSP without loosening eval', () => {
    const html = readFileSync(
      path.resolve(process.cwd(), 'src/renderer/index.html'),
      'utf8'
    )
    const cspMatch = html.match(/http-equiv="Content-Security-Policy"[\s\S]*?content="([^"]+)"/)
    expect(cspMatch).not.toBeNull()
    const csp = cspMatch![1]!

    expect(csp).toContain("worker-src 'self' blob: piframe-ext:;")
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval' piframe-ext:;")
    expect(csp).not.toContain("'unsafe-eval'")
  })

  it('defines smooth left-ribbon drag, shift, settle, and reduced-motion rules in styles.css', () => {
    const css = readFileSync(
      path.resolve(process.cwd(), 'src/renderer/styles/styles.css'),
      'utf8'
    )
    expect(css).toContain('.left-ribbon-item.is-shifting')
    expect(css).toContain('.left-ribbon-item.is-dragging')
    expect(css).toContain('.left-ribbon-item.is-settling')
    expect(css).toContain('prefers-reduced-motion: reduce')
  })

  it('defines unified frosted-grain shell canvas and borderless rounded workspace card', () => {
    const stylesCss = readFileSync(
      path.resolve(process.cwd(), 'src/renderer/styles/styles.css'),
      'utf8'
    )
    const workspaceCss = readFileSync(
      path.resolve(process.cwd(), 'src/renderer/workspace/workspace.css'),
      'utf8'
    )
    const terminalCss = readFileSync(
      path.resolve(process.cwd(), 'src/renderer/terminal/terminal.css'),
      'utf8'
    )
    const appSource = readFileSync(
      path.resolve(process.cwd(), 'src/renderer/App.tsx'),
      'utf8'
    )

    // Single outer frosted-grain canvas on writing-window only.
    expect(stylesCss).toMatch(/\.app\.writing-window\s*\{[^}]*background-color:\s*var\(--glass\)/)
    expect(stylesCss).toMatch(/\.app\.writing-window\s*\{[^}]*background-image:\s*var\(--glass-grain\)/)

    // Titlebar, left-ribbon, and sidechat are transparent with no dividing borders.
    expect(stylesCss).toMatch(/\.titlebar\s*\{[^}]*background:\s*transparent;/)
    expect(stylesCss).not.toMatch(/\.titlebar\s*\{[^}]*border-bottom:\s*1px/)
    expect(stylesCss).toMatch(/\.left-ribbon\s*\{[^}]*background:\s*transparent;/)
    expect(stylesCss).not.toMatch(/\.left-ribbon\s*\{[^}]*border-right:\s*1px/)
    expect(stylesCss).toMatch(/\.sidechat\s*\{[^}]*background:\s*transparent;/)
    expect(stylesCss).not.toMatch(/\.sidechat\s*\{[^}]*border-left:\s*1px/)

    // File tree sidebar and terminal header use solid tinted surface distinct from Panda reduced-transparency --glass (#f6f4f0).
    expect(stylesCss).not.toMatch(/\.sidebar\.writing-sidebar\s*\{[^}]*background-color:\s*var\(--sidebar-bg\)/)
    expect(stylesCss).toMatch(
      /\.sidebar\.writing-sidebar\s*\{[^}]*background:\s*color-mix\(in srgb,\s*var\(--card\)\s*78%,\s*var\(--bg\)\)/
    )
    expect(terminalCss).not.toMatch(/\.terminal-header\s*\{[^}]*background:\s*var\(--sidebar-bg\)/)
    expect(terminalCss).toMatch(
      /\.terminal-header\s*\{[^}]*background:\s*color-mix\(in srgb,\s*var\(--card\)\s*78%,\s*var\(--bg\)\)/
    )

    // Center workspace island is rounded, opaque, borderless, inset when chat is closed,
    // and keeps a hairline outline under reduced-transparency / high-contrast modes.
    expect(workspaceCss).toMatch(/\.piframe-center-column\s*\{[^}]*border-radius:\s*var\(--pf-radius-xl,\s*12px\)/)
    expect(workspaceCss).toMatch(/\.piframe-center-column\s*\{[^}]*background:\s*var\(--bg\)/)
    expect(workspaceCss).toMatch(/\.body\[data-chat-open='false'\]\s*>\s*\.piframe-center-column/)
    expect(workspaceCss).toMatch(
      /:root\[data-reduced-transparency='true'\]\s+\.piframe-center-column\s*\{[^}]*box-shadow:\s*0 0 0 1px var\(--border\)/
    )
    expect(workspaceCss).toMatch(
      /@media\s*\(prefers-reduced-transparency:\s*reduce\),\s*\(prefers-contrast:\s*more\)\s*\{[\s\S]*?\.piframe-center-column\s*\{[^}]*box-shadow:\s*0 0 0 1px var\(--border\)/
    )
    expect(appSource).toContain('data-chat-open={String(settings.chatOpen)}')
    expect(stylesCss).not.toMatch(/:root\[data-appearance='light'\]\s+\.titlebar\b/)
  })

  it('styles chat title header and sessions search header as identical floating capsule pills', () => {
    const css = readFileSync(
      path.resolve(process.cwd(), 'src/renderer/styles/styles.css'),
      'utf8'
    )
    expect(css).toMatch(
      /\.sidechat-header,\s*\.sidechat-sessions-header\s*\{[^}]*height:\s*var\(--sidechat-header-height\)[^}]*border-radius:\s*var\(--pf-radius-pill,\s*999px\)[^}]*background:\s*var\(--composer-bg\)[^}]*border:\s*1px solid var\(--border\)/
    )
    expect(css).not.toMatch(/\.sidechat-header,\s*\.sidechat-sessions-header\s*\{[^}]*border-bottom:\s*1px/)
    expect(css).toMatch(/\.sidechat-sessions-header:focus-within\s*\{[^}]*border-color:\s*var\(--accent\)/)
    expect(css).toMatch(
      /\.sidechat-sessions-search input\[type=search\]\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/
    )
    expect(css).toMatch(
      /\.sidechat-sessions-search input\[type=search\]:focus\s*\{[^}]*box-shadow:\s*none;/
    )
  })
})
