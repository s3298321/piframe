import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PiframeStateStore } from '../../src/main/vault/piframe-store'

describe('spellcheckEnabled global-only persistence', () => {
  const dirs: string[] = []
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
  })

  it('defaults to true, ignores vault overrides, and persists globally', () => {
    const homeDir = mkdtempSync(path.join(tmpdir(), 'piframe-home-'))
    const vaultDir = mkdtempSync(path.join(tmpdir(), 'piframe-vault-'))
    dirs.push(homeDir, vaultDir)

    const store = new PiframeStateStore(homeDir)
    expect(store.getGlobalSettings().spellcheckEnabled).toBe(true)
    expect(store.getMergedSettings(null).settings.spellcheckEnabled).toBe(true)

    mkdirSync(path.join(vaultDir, '.piframe'), { recursive: true })
    writeFileSync(
      path.join(vaultDir, '.piframe', 'settings.json'),
      JSON.stringify({ spellcheckEnabled: false }),
      'utf8'
    )
    expect(store.getMergedSettings(vaultDir).settings.spellcheckEnabled).toBe(true)

    store.updateSettings(vaultDir, { spellcheckEnabled: false }, 'vault')
    expect(store.getGlobalSettings().spellcheckEnabled).toBe(true)

    store.updateSettings(null, { spellcheckEnabled: false }, 'global')
    const reloaded = new PiframeStateStore(homeDir)
    expect(reloaded.getGlobalSettings().spellcheckEnabled).toBe(false)
    expect(reloaded.getMergedSettings(vaultDir).settings.spellcheckEnabled).toBe(false)
  })
})
