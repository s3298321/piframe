import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { PrivateFileLayer } from '../src/main/private-layer'

const SEED_PATH = path.resolve(import.meta.dirname, '../dev-fixtures/seed.mjs')

const tempDirs: string[] = []
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('piframe-private dev-fixtures seed', () => {
  it('initializes .piflock-vault and encrypts private/secret-notes.md with passphrase piframe-dev', async () => {
    expect(existsSync(SEED_PATH)).toBe(true)
    const vaultDir = mkdtempSync(path.join(tmpdir(), 'piframe-priv-seed-'))
    tempDirs.push(vaultDir)

    const mod = (await import(pathToFileURL(SEED_PATH).href)) as {
      seed: (ctx: { vaultDir: string }) => Promise<void> | void
    }
    await mod.seed({ vaultDir })

    expect(existsSync(path.join(vaultDir, '.piflock-vault'))).toBe(true)
    expect(existsSync(path.join(vaultDir, 'private', '.pifprivate'))).toBe(true)
    expect(existsSync(path.join(vaultDir, 'private', 'secret-notes.md.pifenc'))).toBe(true)

    const layer = new PrivateFileLayer()
    const beforeUnlock = layer.getStatus(vaultDir)
    expect(beforeUnlock.initialized).toBe(true)
    expect(beforeUnlock.locked).toBe(true)
    expect(beforeUnlock.protectedFileCount).toBeGreaterThanOrEqual(1)

    const unlocked = layer.unlock(vaultDir, 'piframe-dev')
    expect(unlocked.locked).toBe(false)

    const decrypted = layer.readText(vaultDir, 'private/secret-notes.md')
    expect(decrypted).not.toBeNull()
    expect(decrypted!.content).toContain('Private Notes')
    layer.dispose()
  })
})
