import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExtensionSettingsStore } from '../../src/main/extensions/settings-store'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('ExtensionSettingsStore', () => {
  it('stores global settings in <agentDir>/extension-settings and trusted vault overrides in <vault>/.pi/extension-settings', () => {
    const agentDir = makeTempDir('piframe-agent-')
    const vaultDir = makeTempDir('piframe-vault-')
    const store = new ExtensionSettingsStore({ agentDir })
    const changes: Array<{ extensionId: string; scope: string; key?: string }> = []
    store.onChange((ev) => changes.push(ev))

    store.updateContext({ vaultPath: vaultDir, projectTrusted: false })

    // Global settings work even when vault is untrusted
    store.set('my-ext', 'theme', 'compact', 'user')
    store.set('my-ext', 'tabSize', 4, 'user')

    expect(existsSync(path.join(agentDir, 'extension-settings', 'my-ext.json'))).toBe(true)
    expect(store.getAll('my-ext', 'user')).toEqual({ theme: 'compact', tabSize: 4 })
    expect(store.get('my-ext', 'tabSize')).toBe(4)

    // Untrusted vault cannot write project-scoped settings
    expect(() => store.set('my-ext', 'tabSize', 2, 'project')).toThrow(/not trusted/i)

    // Trust vault -> vault settings saved under <vault>/.pi/extension-settings/<extId>.json and override global
    store.updateContext({ vaultPath: vaultDir, projectTrusted: true })
    store.set('my-ext', 'tabSize', 2, 'project')

    const vaultFile = path.join(vaultDir, '.pi', 'extension-settings', 'my-ext.json')
    expect(existsSync(vaultFile)).toBe(true)
    expect(store.getAll('my-ext', 'project')).toEqual({ tabSize: 2 })
    expect(store.getAll('my-ext', 'effective')).toEqual({ theme: 'compact', tabSize: 2 })
    expect(store.get('my-ext', 'tabSize', 'effective')).toBe(2)
    expect(store.get('my-ext', 'tabSize', 'user')).toBe(4)

    // Revoking trust stops reading vault overrides without deleting the file
    store.updateContext({ vaultPath: vaultDir, projectTrusted: false })
    expect(store.getAll('my-ext', 'effective')).toEqual({ theme: 'compact', tabSize: 4 })
    expect(store.getAll('my-ext', 'project')).toEqual({})

    // Delete & reset
    store.updateContext({ vaultPath: vaultDir, projectTrusted: true })
    store.delete('my-ext', 'tabSize', 'project')
    expect(existsSync(vaultFile)).toBe(false)
    expect(store.get('my-ext', 'tabSize', 'effective')).toBe(4)

    store.reset('my-ext', 'user')
    expect(store.getAll('my-ext', 'effective')).toEqual({})
    expect(changes.length).toBeGreaterThanOrEqual(4)
  })

  it('stores secrets strictly globally with 0o600 permissions and supports Pi literal, $ENV_VAR, and !command resolution', () => {
    const agentDir = makeTempDir('piframe-agent-')
    const vaultDir = makeTempDir('piframe-vault-')
    const commandRunner = vi.fn((cmd: string) => (cmd === 'echo secret-from-op' ? 'op-token-99' : undefined))
    const store = new ExtensionSettingsStore({
      agentDir,
      env: { EXA_API_KEY: 'exa-env-12345', CUSTOM_TOKEN: 'tok-from-env' },
      commandRunner
    })
    store.updateContext({ vaultPath: vaultDir, projectTrusted: true })

    // 1. Literal secret -> saved to <agentDir>/extension-secrets/<id>.json (0o600), NEVER in vault/.pi
    const literalStatus = store.setSecret('search-ext', 'apiKey', 'sk-live-12345678abcd')
    expect(literalStatus).toEqual({
      key: 'apiKey',
      configured: true,
      source: 'stored',
      maskedPreview: '••••abcd'
    })

    const secretsFile = path.join(agentDir, 'extension-secrets', 'search-ext.json')
    expect(existsSync(secretsFile)).toBe(true)
    expect(existsSync(path.join(vaultDir, '.pi', 'extension-secrets'))).toBe(false)
    if (process.platform !== 'win32') {
      expect(statSync(secretsFile).mode & 0o777).toBe(0o600)
    }
    expect(store.resolveSecret('search-ext', 'apiKey')).toBe('sk-live-12345678abcd')

    // 2. $ENV_VAR reference stored in secrets file
    const envRefStatus = store.setSecret('search-ext', 'token', '$CUSTOM_TOKEN')
    expect(envRefStatus).toEqual({
      key: 'token',
      configured: true,
      source: 'env',
      envVar: 'CUSTOM_TOKEN'
    })
    expect(store.resolveSecret('search-ext', 'token')).toBe('tok-from-env')

    // 3. !command hook (cached across calls)
    const cmdStatus = store.setSecret('search-ext', 'opSecret', '!echo secret-from-op')
    expect(cmdStatus).toEqual({
      key: 'opSecret',
      configured: true,
      source: 'command',
      maskedPreview: '!…'
    })
    expect(store.resolveSecret('search-ext', 'opSecret')).toBe('op-token-99')
    expect(store.resolveSecret('search-ext', 'opSecret')).toBe('op-token-99')
    expect(commandRunner).toHaveBeenCalledTimes(1)

    // 4. Unstored secret with envVar fallback
    expect(store.getSecretStatus('search-ext', 'exaKey', 'EXA_API_KEY')).toEqual({
      key: 'exaKey',
      configured: true,
      source: 'env',
      envVar: 'EXA_API_KEY'
    })
    expect(store.resolveSecret('search-ext', 'exaKey', 'EXA_API_KEY')).toBe('exa-env-12345')
    expect(store.getSecretStatus('search-ext', 'missingKey', 'NO_SUCH_VAR')).toEqual({
      key: 'missingKey',
      configured: false,
      source: 'none',
      envVar: 'NO_SUCH_VAR'
    })

    // 5. listSecrets & deleteSecret
    expect(store.listSecrets('search-ext').map((s) => s.key)).toEqual([
      'apiKey',
      'opSecret',
      'token'
    ])
    store.deleteSecret('search-ext', 'apiKey')
    expect(store.getSecretStatus('search-ext', 'apiKey').configured).toBe(false)
    expect(store.resolveSecret('search-ext', 'apiKey')).toBeUndefined()
  })

  it('rejects invalid extension IDs and forbidden prototype keys', () => {
    const agentDir = makeTempDir('piframe-agent-')
    const store = new ExtensionSettingsStore({ agentDir })

    expect(() => store.getAll('../escape')).toThrow(/Invalid extension ID/i)
    expect(() => store.set('a/b', 'k', 1)).toThrow(/Invalid extension ID/i)
    expect(() => store.set('my-ext', '__proto__', 1)).toThrow(/Forbidden setting key/i)
    expect(() => store.set('my-ext', 'constructor', 1)).toThrow(/Forbidden setting key/i)
    expect(() => store.setSecret('my-ext', 'apiKey', '   ')).toThrow(/non-empty/i)
  })
})
