import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { evaluateVaultTrust } from '../../src/main/pi/trust'
import {
  EXAMPLE_VAULT_DIR_NAME,
  EXAMPLE_VAULT_SENTINEL_REL_PATH,
  scaffoldExampleVault
} from '../../src/main/vault/example-vault'

describe('scaffoldExampleVault', () => {
  const tempRoots: string[] = []

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(path.join(tmpdir(), prefix))
    tempRoots.push(dir)
    return dir
  }

  afterEach(() => {
    while (tempRoots.length > 0) {
      const dir = tempRoots.pop()!
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('scaffolds static and dynamic dev-fixtures from installed extensions and pre-trusts in the provided global Pi agent dir', async () => {
    const root = makeTempDir('piframe-ex-vault-test-')
    const baseDir = path.join(root, 'tmp-base')
    const piAgentDir = path.join(root, 'global-pi-agent')
    mkdirSync(piAgentDir, { recursive: true })

    // Extension A: static vault files + an ignored dev-fixtures/pi-agent file (must NOT touch global piAgentDir)
    const extA = path.join(root, 'exts', 'ext-a')
    mkdirSync(path.join(extA, 'dev-fixtures', 'vault', 'notes'), { recursive: true })
    mkdirSync(path.join(extA, 'dev-fixtures', 'pi-agent'), { recursive: true })
    writeFileSync(path.join(extA, 'dev-fixtures', 'vault', 'notes', 'hello.md'), '# Hello\n', 'utf8')
    writeFileSync(
      path.join(extA, 'dev-fixtures', 'pi-agent', 'should-not-copy.json'),
      '{"bad":true}\n',
      'utf8'
    )

    // Extension B: dynamic seed.mjs generating a vault file + .pi extension data
    const extB = path.join(root, 'exts', 'ext-b')
    mkdirSync(path.join(extB, 'dev-fixtures'), { recursive: true })
    writeFileSync(
      path.join(extB, 'dev-fixtures', 'seed.mjs'),
      `import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
export async function seed({ vaultDir }) {
  const dir = path.join(vaultDir, 'generated')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'sample.txt'), 'seeded-ok', 'utf8')
  const piData = path.join(vaultDir, '.pi', 'piframe-extension-data', 'ext-b')
  mkdirSync(piData, { recursive: true })
  writeFileSync(path.join(piData, 'item.json'), '{"ok":true}', 'utf8')
}
`,
      'utf8'
    )

    const result = await scaffoldExampleVault({
      baseDir,
      piAgentDir,
      extensions: [
        { id: 'ext-b', rootDir: extB },
        { id: 'ext-a', rootDir: extA }
      ]
    })

    expect(path.basename(result.vaultPath)).toBe(EXAMPLE_VAULT_DIR_NAME)
    expect(result.seededExtensionIds).toEqual(['ext-a', 'ext-b'])
    expect(result.warnings).toEqual([])
    expect(readFileSync(path.join(result.vaultPath, 'notes', 'hello.md'), 'utf8')).toBe('# Hello\n')
    expect(readFileSync(path.join(result.vaultPath, 'generated', 'sample.txt'), 'utf8')).toBe(
      'seeded-ok'
    )
    // Fallback Welcome.md is created since no extension provided one.
    expect(existsSync(path.join(result.vaultPath, 'Welcome.md'))).toBe(true)
    // Sentinel exists under .piframe/
    expect(existsSync(path.join(result.vaultPath, EXAMPLE_VAULT_SENTINEL_REL_PATH))).toBe(true)
    // Never copied dev-fixtures/pi-agent into the user's global piAgentDir
    expect(existsSync(path.join(piAgentDir, 'should-not-copy.json'))).toBe(false)
    // Example vault is pre-trusted in the user's real global Pi ProjectTrustStore
    const trust = evaluateVaultTrust(result.vaultPath, { piAgentDir })
    expect(trust.state).toBe('approved')
  })

  it('refreshes an existing managed example vault and never overwrites an unrelated non-empty directory', async () => {
    const root = makeTempDir('piframe-ex-vault-safe-')
    const baseDir = path.join(root, 'tmp-base')
    const piAgentDir = path.join(root, 'pi-agent')
    mkdirSync(piAgentDir, { recursive: true })

    // Pre-create an unrelated non-empty directory at the default location.
    const unrelatedDir = path.join(baseDir, EXAMPLE_VAULT_DIR_NAME)
    mkdirSync(unrelatedDir, { recursive: true })
    writeFileSync(path.join(unrelatedDir, 'keep-me.txt'), 'precious', 'utf8')

    const first = await scaffoldExampleVault({ baseDir, piAgentDir, extensions: [] })
    expect(first.vaultPath).not.toBe(unrelatedDir)
    expect(readFileSync(path.join(unrelatedDir, 'keep-me.txt'), 'utf8')).toBe('precious')
    expect(existsSync(path.join(first.vaultPath, 'Welcome.md'))).toBe(true)

    // Re-running on a managed target dir cleanly replaces it in place.
    const managedName = 'managed-example'
    const run1 = await scaffoldExampleVault({
      baseDir,
      dirName: managedName,
      piAgentDir,
      extensions: []
    })
    writeFileSync(path.join(run1.vaultPath, 'stale.txt'), 'old', 'utf8')

    const run2 = await scaffoldExampleVault({
      baseDir,
      dirName: managedName,
      piAgentDir,
      extensions: []
    })
    expect(run2.vaultPath).toBe(run1.vaultPath)
    expect(existsSync(path.join(run2.vaultPath, 'stale.txt'))).toBe(false)
  })

  it('isolates broken seed scripts and skips symlinks in static fixtures', async () => {
    const root = makeTempDir('piframe-ex-vault-resilience-')
    const baseDir = path.join(root, 'tmp-base')
    const piAgentDir = path.join(root, 'pi-agent')
    mkdirSync(piAgentDir, { recursive: true })

    const outsideSecret = path.join(root, 'secret.txt')
    writeFileSync(outsideSecret, 'top-secret', 'utf8')

    const extGood = path.join(root, 'exts', 'ext-good')
    mkdirSync(path.join(extGood, 'dev-fixtures', 'vault'), { recursive: true })
    writeFileSync(path.join(extGood, 'dev-fixtures', 'vault', 'Welcome.md'), '# Custom\n', 'utf8')
    symlinkSync(outsideSecret, path.join(extGood, 'dev-fixtures', 'vault', 'leaked-link.txt'))

    const extBroken = path.join(root, 'exts', 'ext-broken')
    mkdirSync(path.join(extBroken, 'dev-fixtures'), { recursive: true })
    writeFileSync(
      path.join(extBroken, 'dev-fixtures', 'seed.mjs'),
      `export async function seed() { throw new Error('boom') }\n`,
      'utf8'
    )

    const result = await scaffoldExampleVault({
      baseDir,
      piAgentDir,
      extensions: [
        { id: 'ext-broken', rootDir: extBroken },
        { id: 'ext-good', rootDir: extGood }
      ]
    })

    expect(readFileSync(path.join(result.vaultPath, 'Welcome.md'), 'utf8')).toBe('# Custom\n')
    expect(existsSync(path.join(result.vaultPath, 'leaked-link.txt'))).toBe(false)
    expect(result.seededExtensionIds).toEqual(['ext-good'])
    expect(result.warnings).toHaveLength(1)
    expect(result.warnings[0]).toContain('ext-broken')
  })
})
