import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PiframeExtensionManager } from '../../src/main/extensions'
import { PiAuthManager, PiSdkService } from '../../src/main/pi'
import { VaultManager } from '../../src/main/vault'

describe('Pi built-in extensions, all-extension enable/disable, and Codemode settings parity', () => {
  let tempDir: string
  let userDataDir: string
  let vaultDir: string
  let agentDir: string
  let vm: VaultManager
  let authManager: PiAuthManager
  let extManager: PiframeExtensionManager
  let service: PiSdkService

  beforeEach(() => {
    tempDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'piframe-builtin-cfg-')))
    userDataDir = path.join(tempDir, 'user-data')
    vaultDir = path.join(tempDir, 'vault')
    agentDir = path.join(tempDir, 'pi-agent')
    mkdirSync(userDataDir, { recursive: true })
    mkdirSync(vaultDir, { recursive: true })
    mkdirSync(agentDir, { recursive: true })

    vm = new VaultManager({ piframeHomeDir: userDataDir })
    vm.open(vaultDir)
    authManager = new PiAuthManager({ agentDir })
    extManager = new PiframeExtensionManager()
    service = new PiSdkService(vm, {
      authManager,
      extensionManager: extManager,
      agentDir
    })
  })

  afterEach(async () => {
    await service.dispose()
    await extManager.dispose()
    await authManager.dispose()
    vm.close()
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('lists and toggles built-in extensions globally and with vault overrides matching pi config', async () => {
    const initial = await service.listBuiltinExtensions()
    expect(initial.map((b) => b.id)).toEqual([
      'mcp',
      'codemode',
      'tool-search',
      'awareness',
      'navigation'
    ])
    expect(initial.every((b) => b.globalEnabled && b.projectOverride === 'inherit')).toBe(true)

    // Disable built-in MCP globally -> writes -builtin:mcp in <agentDir>/settings.json
    const afterGlobalDisable = await service.setBuiltinExtensionState('mcp', 'user', 'disabled')
    const mcpGlobalOff = afterGlobalDisable.find((b) => b.id === 'mcp')!
    expect(mcpGlobalOff.globalEnabled).toBe(false)
    expect(mcpGlobalOff.effectiveEnabled).toBe(false)

    const globalSettings = JSON.parse(readFileSync(path.join(agentDir, 'settings.json'), 'utf8'))
    expect(globalSettings.extensions).toContain('-builtin:mcp')
    expect((await service.listCommands()).some((c) => c.name === 'mcp')).toBe(false)

    // Override built-in MCP to enabled for This Vault (clean vault auto-initializes & trusts .pi/)
    const afterVaultEnable = await service.setBuiltinExtensionState('mcp', 'project', 'enabled')
    const mcpVaultOn = afterVaultEnable.find((b) => b.id === 'mcp')!
    expect(mcpVaultOn.globalEnabled).toBe(false)
    expect(mcpVaultOn.projectOverride).toBe('enabled')
    expect(mcpVaultOn.effectiveEnabled).toBe(true)

    const projectSettings = JSON.parse(
      readFileSync(path.join(vaultDir, '.pi', 'settings.json'), 'utf8')
    )
    expect(projectSettings.extensions).toContain('+builtin:mcp')
    expect((await service.listCommands()).some((c) => c.name === 'mcp')).toBe(true)

    // Reset vault override back to inherit -> removes +builtin:mcp from project settings
    const afterReset = await service.setBuiltinExtensionState('mcp', 'project', 'inherit')
    expect(afterReset.find((b) => b.id === 'mcp')?.projectOverride).toBe('inherit')
    expect(afterReset.find((b) => b.id === 'mcp')?.effectiveEnabled).toBe(false)
  })

  it('enables/disables installed package extensions and loose extensions via settings.json while keeping disabled extensions listed and inactive', async () => {
    // Seed a local Pi + piframe package with a backend that writes a marker file when loaded
    const pkgDir = path.join(tempDir, 'my-viewer-pkg')
    const backendMarker = path.join(tempDir, 'backend-loaded.txt')
    mkdirSync(path.join(pkgDir, 'piframe'), { recursive: true })
    writeFileSync(
      path.join(pkgDir, 'package.json'),
      JSON.stringify(
        {
          name: 'my-viewer-pkg',
          version: '1.0.0',
          pi: { extensions: ['./index.js'] },
          piframe: {
            apiVersion: 1,
            main: './piframe/main.mjs',
            fileHandlers: [
              { id: 'demo', label: 'Demo', extensions: ['.demo'], entry: './piframe/view.mjs' }
            ]
          }
        },
        null,
        2
      ),
      'utf8'
    )
    writeFileSync(
      path.join(pkgDir, 'index.js'),
      `export default function (pi) {
        pi.registerCommand('demo-cmd', { description: 'Demo cmd', handler: async () => {} })
      }\n`,
      'utf8'
    )
    writeFileSync(
      path.join(pkgDir, 'piframe', 'main.mjs'),
      `import { writeFileSync } from 'node:fs'
      export default function activate() {
        writeFileSync(${JSON.stringify(backendMarker)}, 'loaded', 'utf8')
      }\n`,
      'utf8'
    )
    writeFileSync(
      path.join(pkgDir, 'piframe', 'view.mjs'),
      'export default function mount(el) { el.textContent = "ok" }\n',
      'utf8'
    )

    // Install globally as a local package
    await service.installPackage(pkgDir, 'user')
    expect(existsSync(backendMarker)).toBe(true)
    expect(extManager.getExtensions().find((e) => e.id === 'my-viewer-pkg')?.enabled).toBe(true)
    expect((await service.listCommands()).some((c) => c.name === 'demo-cmd')).toBe(true)

    // Disable the extension (NOT removing the package!)
    rmSync(backendMarker, { force: true })
    const afterDisable = await service.setExtensionEnabled('my-viewer-pkg', 'user', false)
    const disabledDesc = afterDisable.find((e) => e.id === 'my-viewer-pkg')
    expect(disabledDesc).toBeDefined()
    expect(disabledDesc?.enabled).toBe(false)
    // Backend was NOT loaded while disabled and Pi command is gone
    expect(existsSync(backendMarker)).toBe(false)
    expect((await service.listCommands()).some((c) => c.name === 'demo-cmd')).toBe(false)

    // Verify pi config compatible settings.json package filter format
    const globalSettingsDisabled = JSON.parse(
      readFileSync(path.join(agentDir, 'settings.json'), 'utf8')
    )
    expect(globalSettingsDisabled.packages).toEqual([
      { source: '../my-viewer-pkg', extensions: ['-index.js'] }
    ])

    // Re-enable -> cleans package filter back to plain string and reactivates backend & Pi command
    const afterReenable = await service.setExtensionEnabled('my-viewer-pkg', 'user', true)
    expect(afterReenable.find((e) => e.id === 'my-viewer-pkg')?.enabled).toBe(true)
    expect(existsSync(backendMarker)).toBe(true)
    expect((await service.listCommands()).some((c) => c.name === 'demo-cmd')).toBe(true)

    const globalSettingsEnabled = JSON.parse(
      readFileSync(path.join(agentDir, 'settings.json'), 'utf8')
    )
    expect(globalSettingsEnabled.packages).toEqual(['../my-viewer-pkg'])
  })

  it('persists codemode.mode, codemode.inlineBudget, and defaultTools (+codemode/+tool_search) preserving unrelated settings', async () => {
    writeFileSync(
      path.join(agentDir, 'settings.json'),
      JSON.stringify(
        {
          $schema: 'https://pi.dev/schemas/settings.schema.json',
          defaultThinkingLevel: 'high',
          defaultTools: ['+grep']
        },
        null,
        2
      ) + '\n',
      'utf8'
    )

    const initial = await service.getCodemodeSettings()
    expect(initial.effective.mode).toBe('on')
    expect(initial.effective.inlineBudget).toBe(0)
    expect(initial.effective.defaultActiveCodemode).toBe(false)
    expect(initial.effective.defaultActiveToolSearch).toBe(false)

    const updatedGlobal = await service.updateCodemodeSettings('user', {
      mode: 'only',
      inlineBudget: 1500,
      defaultActiveCodemode: true,
      defaultActiveToolSearch: true
    })
    expect(updatedGlobal.global.mode).toBe('only')
    expect(updatedGlobal.global.inlineBudget).toBe(1500)
    expect(updatedGlobal.effective.mode).toBe('only')
    expect(updatedGlobal.effective.inlineBudget).toBe(1500)
    expect(updatedGlobal.effective.defaultActiveCodemode).toBe(true)
    expect(updatedGlobal.effective.defaultActiveToolSearch).toBe(true)

    const rawGlobal = JSON.parse(readFileSync(path.join(agentDir, 'settings.json'), 'utf8'))
    expect(rawGlobal.$schema).toBe('https://pi.dev/schemas/settings.schema.json')
    expect(rawGlobal.defaultThinkingLevel).toBe('high')
    expect(rawGlobal.defaultTools).toEqual(['+grep', '+codemode', '+tool_search'])
    expect(rawGlobal.codemode).toEqual({ mode: 'only', inlineBudget: 1500 })

    // Vault override sets mode back to 'on' and disables startup codemode for this vault only
    const updatedVault = await service.updateCodemodeSettings('project', {
      mode: 'on',
      inlineBudget: 400,
      defaultActiveCodemode: false
    })
    expect(updatedVault.effective.mode).toBe('on')
    expect(updatedVault.effective.inlineBudget).toBe(400)
    expect(updatedVault.effective.defaultActiveCodemode).toBe(false)
    expect(updatedVault.effective.defaultActiveToolSearch).toBe(true)
  })
})
