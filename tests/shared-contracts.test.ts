import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { IPC_CHANNELS } from '../src/shared/ipc'
import {
  BUILTIN_SETTINGS_TAB_IDS,
  DEFAULT_PROJECT_SETTINGS,
  PIFRAME_SETTING_KEYS,
  SHARED_PROJECT_SETTING_KEYS
} from '../src/shared/types'

describe('shared contracts', () => {
  it('exposes unique IPC channel names across all namespaces', () => {
    const channels = Object.values(IPC_CHANNELS).flatMap((group) => Object.values(group))
    expect(channels.length).toBeGreaterThan(30)
    expect(new Set(channels).size).toBe(channels.length)

    expect(IPC_CHANNELS.project.removeRecent).toBe('project:removeRecent')
    expect(IPC_CHANNELS.project.onSettingsChanged).toBe('project:settingsChanged')
    expect(IPC_CHANNELS.files.stat).toBe('files:stat')
    expect(IPC_CHANNELS.files.readText).toBe('files:readText')
    expect(IPC_CHANNELS.files.readBytes).toBe('files:readBytes')
    expect(IPC_CHANNELS.files.writeText).toBe('files:writeText')
    expect(IPC_CHANNELS.files.writeBytes).toBe('files:writeBytes')
    expect(IPC_CHANNELS.files.duplicate).toBe('files:duplicate')
    expect(IPC_CHANNELS.files.copy).toBe('files:copy')
    expect(IPC_CHANNELS.pi.getEnvironment).toBe('pi:getEnvironment')
    expect(IPC_CHANNELS.pi.setProjectTrust).toBe('pi:setProjectTrust')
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
    expect(IPC_CHANNELS.app.onWindowContextChanged).toBe('app:windowContextChanged')
    expect(IPC_CHANNELS.app.openWorkspaceWindow).toBe('app:openWorkspaceWindow')
    expect(IPC_CHANNELS.app.getUpdate).toBe('app:getUpdate')
    expect(IPC_CHANNELS.app.getRuntimeInfo).toBe('app:getRuntimeInfo')
    expect(IPC_CHANNELS.app.checkUpdate).toBe('app:checkUpdate')
    expect(IPC_CHANNELS.app.setUpdateAutomatic).toBe('app:setUpdateAutomatic')
    expect(IPC_CHANNELS.app.installUpdate).toBe('app:installUpdate')
    expect(IPC_CHANNELS.app.onUpdateChanged).toBe('app:updateChanged')
    expect(BUILTIN_SETTINGS_TAB_IDS.slice(-2)).toEqual(['updates', 'about'])
    expect(BUILTIN_SETTINGS_TAB_IDS.indexOf('dictionary')).toBe(
      BUILTIN_SETTINGS_TAB_IDS.indexOf('appearance') + 1
    )
    expect(IPC_CHANNELS.spellcheck.getState).toBe('spellcheck:getState')
    expect(IPC_CHANNELS.spellcheck.setEnabled).toBe('spellcheck:setEnabled')
    expect(IPC_CHANNELS.spellcheck.addWord).toBe('spellcheck:addWord')
    expect(IPC_CHANNELS.spellcheck.removeWord).toBe('spellcheck:removeWord')
    expect(IPC_CHANNELS.spellcheck.executeContextAction).toBe('spellcheck:executeContextAction')
    expect(IPC_CHANNELS.spellcheck.onChanged).toBe('spellcheck:changed')
    expect(IPC_CHANNELS.spellcheck.onContextMenu).toBe('spellcheck:contextMenu')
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
    expect(DEFAULT_PROJECT_SETTINGS.activeWorkspaceId).toBe('files')
    expect(DEFAULT_PROJECT_SETTINGS.hiddenRibbonWorkspaces).toEqual([])
    expect(DEFAULT_PROJECT_SETTINGS.ribbonWorkspaceOrder).toEqual([])
    expect(PIFRAME_SETTING_KEYS).toContain('ribbonWorkspaceOrder')
    expect(SHARED_PROJECT_SETTING_KEYS).toContain('ribbonWorkspaceOrder')
    expect(DEFAULT_PROJECT_SETTINGS.theme).toBe('bond')
    expect(DEFAULT_PROJECT_SETTINGS.showHiddenFiles).toBe(false)
    expect(DEFAULT_PROJECT_SETTINGS.dictationProvider).toBeNull()
    expect(DEFAULT_PROJECT_SETTINGS.dictationModel).toBeNull()
    expect(DEFAULT_PROJECT_SETTINGS.terminalOpen).toBe(false)
    expect(DEFAULT_PROJECT_SETTINGS.terminalHeight).toBe(260)
    expect(DEFAULT_PROJECT_SETTINGS.spellcheckEnabled).toBe(true)
    expect(PIFRAME_SETTING_KEYS).toContain('spellcheckEnabled')
    expect(SHARED_PROJECT_SETTING_KEYS).toContain('spellcheckEnabled')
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

  it('uses visible var(--err) token instead of white --err-fg for dictionary validation errors', () => {
    const css = readFileSync(
      path.resolve(process.cwd(), 'src/renderer/styles/styles.css'),
      'utf8'
    )
    const match = css.match(/\.dictionary-feedback-error\s*\{[^}]*\}/)
    expect(match).not.toBeNull()
    expect(match![0]).toContain('var(--err)')
    expect(match![0]).not.toContain('--err-fg')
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
    expect(stylesCss).toMatch(/\.titlebar \.chat-chip\.on\s*\{[^}]*background:\s*transparent;[^}]*color:\s*var\(--fg\);/)
    expect(stylesCss).toMatch(/\.left-ribbon\s*\{[^}]*background:\s*transparent;/)
    expect(stylesCss).toMatch(/\.left-ribbon\s*\{[^}]*padding:\s*0 10px 10px;/)
    expect(stylesCss).toMatch(
      /\.left-ribbon \.left-ribbon-btn\s*\{[^}]*width:\s*var\(--pill-header-height,\s*40px\);[^}]*height:\s*var\(--pill-header-height,\s*40px\);/
    )
    expect(stylesCss).toMatch(
      /\.left-ribbon \.left-ribbon-btn\.active\s*\{[^}]*background:\s*var\(--pill-bg\);[^}]*border-color:\s*var\(--pill-border\);[^}]*backdrop-filter:\s*blur\(/
    )
    expect(stylesCss).not.toMatch(/\.left-ribbon\s*\{[^}]*border-right:\s*1px/)
    expect(stylesCss).toMatch(/\.sidechat\s*\{[^}]*background:\s*transparent;/)
    expect(stylesCss).not.toMatch(/\.sidechat\s*\{[^}]*border-left:\s*1px/)

    // File tree sits on the unified frosted shell canvas (transparent, borderless) and is parked outside the rounded workspace card.
    expect(stylesCss).toMatch(/\.sidebar\.writing-sidebar\s*\{[^}]*background:\s*transparent;/)
    expect(stylesCss).not.toMatch(/\.sidebar\.writing-sidebar\s*\{[^}]*border-right:\s*1px/)
    expect(stylesCss).toMatch(/\.writing-tree-row\s*\{[^}]*border-radius:\s*var\(--pf-radius-control\)/)
    expect(workspaceCss).toMatch(/\.piframe-files-sidebar-host\[data-active='false'\]\s*\{[^}]*visibility:\s*hidden;/)
    expect(appSource).toContain('className="piframe-files-sidebar-host"')
    expect(appSource.indexOf('className="piframe-files-sidebar-host"')).toBeLessThan(
      appSource.indexOf('className="piframe-center-column"')
    )

    // Terminal host floats inside the shell gutter with a subtle border radius, and its header keeps a solid tinted surface distinct from Panda reduced-transparency --glass (#f6f4f0).
    expect(terminalCss).toMatch(
      /\.piframe-terminal-host\s*\{[^}]*margin:\s*0 10px 10px 0;[^}]*border:\s*1px solid var\(--border\);[^}]*border-radius:\s*var\(--pf-radius-xs,\s*4px\);/
    )
    expect(terminalCss).toMatch(
      /\.piframe-terminal-host\[data-open='false'\]\s*\{[^}]*margin:\s*0;[^}]*border-width:\s*0;/
    )
    expect(terminalCss).not.toMatch(/\.terminal-header\s*\{[^}]*background:\s*var\(--sidebar-bg\)/)
    expect(terminalCss).toMatch(
      /\.terminal-header\s*\{[^}]*border-radius:\s*calc\(var\(--pf-radius-xs,\s*4px\) - 1px\) calc\(var\(--pf-radius-xs,\s*4px\) - 1px\) 0 0;[^}]*background:\s*color-mix\(in srgb,\s*var\(--card\)\s*78%,\s*var\(--bg\)\)/
    )
    expect(terminalCss).toMatch(
      /\.terminal-stage\s*\{[^}]*border-radius:\s*0 0 calc\(var\(--pf-radius-xs,\s*4px\) - 1px\) calc\(var\(--pf-radius-xs,\s*4px\) - 1px\);/
    )

    // Center workspace column clips rounded opaque islands while remaining transparent by default
    // so extensions that omit a background sit directly on the frosted glass shell and voice wave.
    expect(workspaceCss).toMatch(/\.piframe-center-column\s*\{[^}]*border-radius:\s*var\(--pf-radius-xl,\s*12px\)/)
    expect(workspaceCss).toMatch(/\.piframe-center-column\s*\{[^}]*background:\s*transparent/)
    expect(workspaceCss).toMatch(/\.body\[data-chat-open='false'\]\s+\.piframe-center-column/)
    expect(workspaceCss).toMatch(
      /\.workspace-pane\.workspace-extension-pane,[\s\S]*?background:\s*transparent;/
    )
    expect(workspaceCss).toMatch(
      /:root\[data-reduced-transparency='true'\][\s\S]*?\.piframe-center-column:has\([\s\S]*?box-shadow:\s*0 0 0 1px var\(--border\)/
    )
    expect(workspaceCss).toMatch(
      /@media\s*\(prefers-reduced-transparency:\s*reduce\),\s*\(prefers-contrast:\s*more\)\s*\{[\s\S]*?\.piframe-center-column:has\([\s\S]*?box-shadow:\s*0 0 0 1px var\(--border\)/
    )
    expect(appSource).toContain('data-chat-open={String(effectiveChatOpen)}')
    expect(stylesCss).not.toMatch(/:root\[data-appearance='light'\]\s+\.titlebar\b/)
  })

  it('styles project sidebar header, chat title header, and sessions search header as matching rounded glass bars', () => {
    const css = readFileSync(
      path.resolve(process.cwd(), 'src/renderer/styles/styles.css'),
      'utf8'
    )
    expect(css).toMatch(/\.app\.writing-window\s*\{[^}]*--pane-heading-padding-top:\s*6px;[^}]*--pane-heading-padding-bottom:\s*6px;[^}]*--pane-heading-height:\s*calc\([^;]*16px \* 1\.3[^;]*\);[^}]*--pill-header-height:\s*var\(--pane-heading-height\);/)
    expect(css).toMatch(
      /\.sidebar-header\s*\{[^}]*height:\s*var\(--pill-header-height,\s*40px\)[^}]*border-radius:\s*var\(--pf-radius-xl,\s*12px\)[^}]*background:\s*var\(--pill-bg\)[^}]*border:\s*1px solid var\(--pill-border\)[^}]*backdrop-filter:\s*blur\(/
    )
    expect(css).toMatch(
      /\.sidechat-header,\s*\.sidechat-sessions-header\s*\{[^}]*--sidechat-header-height:\s*var\(--pill-header-height,\s*40px\)[^}]*height:\s*var\(--sidechat-header-height\)[^}]*border-radius:\s*var\(--pf-radius-xl,\s*12px\)[^}]*background:\s*var\(--pill-bg\)[^}]*border:\s*1px solid var\(--pill-border\)[^}]*backdrop-filter:\s*blur\(/
    )
    expect(css).not.toMatch(/\.sidechat-header,\s*\.sidechat-sessions-header\s*\{[^}]*border-bottom:\s*1px/)
    expect(css).toMatch(/\.sidechat-sessions-header:focus-within\s*\{[^}]*border-color:\s*var\(--accent\)/)
    expect(css).toMatch(
      /\.sidechat-sessions-search input\[type=search\]\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/
    )
    expect(css).toMatch(
      /\.sidechat-sessions-search input\[type=search\]:focus\s*\{[^}]*box-shadow:\s*none;/
    )
    expect(css).toMatch(
      /\.chat-bubble\s*\{[^}]*background:\s*var\(--pill-bg\)[^}]*border:\s*1px solid var\(--pill-border\)[^}]*backdrop-filter:\s*blur\(/
    )
    expect(css).toMatch(
      /\.sidechat-box\s*\{[^}]*background:\s*var\(--pill-bg\)[^}]*border:\s*1px solid var\(--pill-border\)[^}]*backdrop-filter:\s*blur\(/
    )
    expect(css).toMatch(
      /\.sidebar-header \.sidebar-search-toggle\s*\{[^}]*width:\s*30px;[^}]*height:\s*30px;[^}]*border-radius:\s*var\(--pf-radius-md,\s*8px\);/
    )
    expect(css).toMatch(
      /\.sidechat-back,\s*\.sidechat-new,\s*\.sidechat-more,\s*\.sidechat-sessions-new\s*\{[^}]*width:\s*30px;\s*height:\s*30px;[^}]*border-radius:\s*var\(--pf-radius-md,\s*8px\);/
    )
    expect(css).toMatch(
      /\.sidechat-note\s*\{[^}]*background:\s*var\(--pill-bg\)[^}]*border:\s*1px solid var\(--pill-border\)[^}]*backdrop-filter:\s*blur\(/
    )

    const overlaysCss = readFileSync(
      path.resolve(process.cwd(), 'packages/piframe-ui/src/styles/overlays.css'),
      'utf8'
    )
    expect(overlaysCss).toMatch(
      /\.pf-menu-panel\s*\{[^}]*border:\s*1px solid var\(--popover-glass-border\);[^}]*border-radius:\s*var\(--pf-radius-xl\);[^}]*background:\s*var\(--popover-glass-bg\);/
    )
    expect(overlaysCss).toMatch(
      /\.pf-menu-item\s*\{[^}]*border-radius:\s*var\(--pf-radius-md\);/
    )
    expect(overlaysCss).toMatch(
      /\.pf-tooltip\s*\{[^}]*border:\s*1px solid var\(--popover-glass-border\);[^}]*border-radius:\s*var\(--pf-radius-xl\);[^}]*background:\s*var\(--popover-glass-bg\);/
    )
    expect(css).toMatch(
      /\.menu-panel,\s*\.tooltip\s*\{[^}]*border-radius:\s*var\(--pf-radius-xl,\s*12px\);[^}]*border:\s*1px solid var\(--popover-glass-border\);[^}]*background:\s*var\(--popover-glass-bg\);/
    )
    expect(css).toMatch(
      /\.sidechat-session-popover\s*\{[^}]*border-radius:\s*var\(--pf-radius-xl,\s*12px\);[^}]*border:\s*1px solid var\(--popover-glass-border\);[^}]*background:\s*var\(--popover-glass-bg\);/
    )
  })

  it('matches T3 Code settings surfaces and borders on .settings-modal for Bond and mirrored Panda light', () => {
    const css = readFileSync(
      path.resolve(process.cwd(), 'src/renderer/styles/styles.css'),
      'utf8'
    )
    expect(css).toMatch(
      /\.settings-modal\s*\{[^}]*--bg:\s*#000000;[^}]*--card:\s*#070707;[^}]*--border:\s*#131313;[^}]*--settings-nav-bg:\s*#111111;[^}]*--settings-nav-border:\s*#242424;[^}]*--settings-outer-border:\s*#141414;/
    )
    expect(css).toMatch(
      /\.settings-modal\s*\{[^}]*width:\s*min\(1060px,\s*calc\(100vw - 64px\)\);[^}]*height:\s*min\(760px,\s*calc\(100vh - 76px\)\);[^}]*border:\s*1px solid var\(--settings-outer-border\);[^}]*border-radius:\s*16px;/
    )
    expect(css).toMatch(
      /\.dialog-backdrop\s*\{[^}]*background:\s*var\(--overlay\);[^}]*-webkit-app-region:\s*no-drag;/
    )
    expect(css).toMatch(
      /body:has\(>\s*\.dialog-backdrop,\s*>\s*\.pf-dialog-backdrop\)\s+#root\s*>\s*\.app\s*>\s*\*\s*\{[^}]*filter:\s*blur\(4px\);/
    )
    const overlaysCss = readFileSync(
      path.resolve(process.cwd(), 'packages/piframe-ui/src/styles/overlays.css'),
      'utf8'
    )
    expect(overlaysCss).toMatch(
      /\.pf-dialog-backdrop\s*\{[^}]*background:\s*var\(--overlay\);[^}]*-webkit-app-region:\s*no-drag;/
    )
    expect(css).toMatch(
      /\.settings-modal-nav\s*\{[^}]*border-right:\s*1px solid var\(--settings-nav-border\);[^}]*background:\s*var\(--settings-nav-bg\);/
    )
    expect(css).toMatch(
      /\.settings-modal\s*\{[^}]*--settings-control-bg:\s*#101010;[^}]*--settings-control-border:\s*#2a2a2a;[^}]*--settings-control-shadow:\s*inset 0 1px 0 rgba\(255,\s*255,\s*255,\s*0\.06\);/
    )
    expect(css).toMatch(
      /\.settings-modal :is\([^{]*\.pf-input[^{]*\.pf-select[^{]*\)\s*\{[^}]*background-color:\s*var\(--settings-control-bg\);[^}]*border:\s*1px solid var\(--settings-control-border\);[^}]*border-radius:\s*var\(--pf-radius-md,\s*8px\);[^}]*box-shadow:\s*var\(--settings-control-shadow\);/
    )
    expect(css).toMatch(
      /:root\[data-appearance='light'\]\s+\.settings-modal,\s*:root\[data-theme='panda'\]\s+\.settings-modal\s*\{[^}]*--bg:\s*#ffffff;[^}]*--card:\s*#f9f9f9;[^}]*--border:\s*#ececec;[^}]*--settings-nav-bg:\s*#f3f3f3;[^}]*--settings-nav-border:\s*#dedede;[^}]*--settings-outer-border:\s*#ebebeb;/
    )
  })

  it('keeps titlebar-left clearance draggable while making mounted titleBarItems no-drag and auto-sized', () => {
    const stylesCss = readFileSync(
      path.resolve(process.cwd(), 'src/renderer/styles/styles.css'),
      'utf8'
    )
    const workspaceCss = readFileSync(
      path.resolve(process.cwd(), 'src/renderer/workspace/workspace.css'),
      'utf8'
    )

    expect(stylesCss).toMatch(/\.titlebar-left\s*\{[^}]*padding-left:\s*76px;/)
    expect(stylesCss).toMatch(/\.titlebar-left\s*\{[^}]*overflow:\s*hidden;/)
    expect(stylesCss).not.toMatch(/\.titlebar-left\s*\{[^}]*-webkit-app-region:\s*no-drag;/)
    expect(stylesCss).toMatch(/\.titlebar-left\s*>\s*\*[^}]*-webkit-app-region:\s*no-drag;/)
    expect(workspaceCss).toMatch(
      /\.extension-mount-host\.titlebar-item-mount[\s\S]*?width:\s*auto;[\s\S]*?height:\s*auto;/
    )
  })
})
