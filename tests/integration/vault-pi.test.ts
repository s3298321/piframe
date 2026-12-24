import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PiframeExtensionManager } from '../../src/main/extensions'
import { getPiDefaultSessionDir, PiAuthManager, PiSdkService } from '../../src/main/pi'
import { VaultManager } from '../../src/main/vault'

describe('integration: VaultManager + PiAuthManager + PiframeExtensionManager + PiSdkService', () => {
  let tempDir: string
  let userDataDir: string
  let vaultA: string
  let vaultB: string
  let piAgentDir: string

  beforeEach(() => {
    tempDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'piframe-int-')))
    userDataDir = path.join(tempDir, 'user-data')
    vaultA = path.join(tempDir, 'vault-a')
    vaultB = path.join(tempDir, 'vault-b')
    piAgentDir = path.join(tempDir, 'pi-agent')
    mkdirSync(userDataDir, { recursive: true })
    mkdirSync(vaultA, { recursive: true })
    mkdirSync(vaultB, { recursive: true })
    mkdirSync(piAgentDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('shares global ~/.pi/agent/ auth & extensions, respects .pi/ trust, and isolates vault sessions', async () => {
    const vm = new VaultManager({ piframeHomeDir: userDataDir })
    const authManager = new PiAuthManager({ agentDir: piAgentDir })
    const extManager = new PiframeExtensionManager()
    const service = new PiSdkService(vm, {
      authManager,
      extensionManager: extManager,
      agentDir: piAgentDir
    })

    try {
      // Seed a vault-local Pi extension with a piframe manifest inside vaultA/.pi/extensions/demo-ext
      const extDir = path.join(vaultA, '.pi', 'extensions', 'demo-ext')
      mkdirSync(path.join(extDir, 'piframe'), { recursive: true })
      writeFileSync(
        path.join(extDir, 'package.json'),
        JSON.stringify({
          name: 'demo-ext',
          version: '1.0.0',
          pi: { extensions: ['./index.js'] },
          piframe: {
            apiVersion: 1,
            fileHandlers: [
              { id: 'txt', label: 'Plain Text', extensions: ['.txt'], entry: './piframe/view.mjs' }
            ]
          }
        }),
        'utf8'
      )
      writeFileSync(path.join(extDir, 'index.js'), 'export default function () {}\n', 'utf8')
      writeFileSync(
        path.join(extDir, 'piframe', 'view.mjs'),
        'export default function mount(el) { el.textContent = "ok" }\n',
        'utf8'
      )

      vm.open(vaultA)

      // 1. Before trust approval: vault-local extension is NOT loaded.
      const pendingEnv = await service.getEnvironment()
      expect(pendingEnv.trust.state).toBe('pending')
      expect(extManager.getExtensions().some((e) => e.id === 'demo-ext')).toBe(false)

      // 2. Approve trust -> persisted in <piAgentDir>/trust.json and extension becomes active.
      const approvedEnv = await service.setVaultTrust('approved')
      expect(approvedEnv.trust.state).toBe('approved')
      expect(existsSync(path.join(piAgentDir, 'trust.json'))).toBe(true)
      expect(extManager.getExtensions().some((e) => e.id === 'demo-ext')).toBe(true)

      // 3. Create & rename a session in vaultA (stored in Pi's <agentDir>/sessions/<encoded-cwd>/, zero .piframe/).
      const s1 = await service.createSession('Vault A Session')
      expect(path.dirname(s1.sessionFile)).toBe(getPiDefaultSessionDir(vaultA, piAgentDir))
      expect(existsSync(path.join(vaultA, '.piframe'))).toBe(false)
      const renamed = await service.renameSession(s1.id, 'Renamed A')
      expect(renamed.title).toBe('Renamed A')

      // 4. Switching to vaultB isolates sessions.
      await service.dispose()
      vm.open(vaultB)
      const serviceB = new PiSdkService(vm, {
        authManager,
        extensionManager: extManager,
        agentDir: piAgentDir
      })
      try {
        expect(await serviceB.listSessions()).toEqual([])
      } finally {
        await serviceB.dispose()
      }
    } finally {
      await service.dispose()
      await extManager.dispose()
      await authManager.dispose()
      vm.close()
    }
  })
})
