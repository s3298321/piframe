import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PiframeStateStore } from '../../src/main/project/piframe-store'

describe('spellcheckEnabled global-only persistence', () => {
  const dirs: string[] = []
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
  })

  it('defaults to true, ignores project overrides, and persists globally', () => {
    const homeDir = mkdtempSync(path.join(tmpdir(), 'piframe-home-'))
    const projectDir = mkdtempSync(path.join(tmpdir(), 'piframe-project-'))
    dirs.push(homeDir, projectDir)

    const store = new PiframeStateStore(homeDir)
    expect(store.getGlobalSettings().spellcheckEnabled).toBe(true)
    expect(store.getMergedSettings(null).settings.spellcheckEnabled).toBe(true)

    mkdirSync(path.join(projectDir, '.piframe'), { recursive: true })
    writeFileSync(
      path.join(projectDir, '.piframe', 'settings.json'),
      JSON.stringify({ spellcheckEnabled: false }),
      'utf8'
    )
    expect(store.getMergedSettings(projectDir).settings.spellcheckEnabled).toBe(true)

    store.updateSettings(projectDir, { spellcheckEnabled: false }, 'project')
    expect(store.getGlobalSettings().spellcheckEnabled).toBe(true)

    store.updateSettings(null, { spellcheckEnabled: false }, 'global')
    const reloaded = new PiframeStateStore(homeDir)
    expect(reloaded.getGlobalSettings().spellcheckEnabled).toBe(false)
    expect(reloaded.getMergedSettings(projectDir).settings.spellcheckEnabled).toBe(false)
  })
})
