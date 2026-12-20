import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ContextScopeManager, VaultDatabase } from '../../src/main/vault'

describe('vault/context-scope (ContextScopeManager)', () => {
  let tempDir: string
  let vaultDir: string
  let outsideDir: string
  let db: VaultDatabase
  let scope: ContextScopeManager

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-scope-'))
    vaultDir = path.join(tempDir, 'vault')
    outsideDir = path.join(tempDir, 'outside')
    mkdirSync(vaultDir, { recursive: true })
    mkdirSync(outsideDir, { recursive: true })

    // Create sample vault layout.
    mkdirSync(path.join(vaultDir, 'docs/sub'), { recursive: true })
    mkdirSync(path.join(vaultDir, 'docs/keep'), { recursive: true })
    mkdirSync(path.join(vaultDir, 'private'), { recursive: true })
    mkdirSync(path.join(vaultDir, '.assets'), { recursive: true })

    writeFileSync(path.join(vaultDir, 'root.md'), '# Root', 'utf8')
    writeFileSync(path.join(vaultDir, 'docs/a.md'), '# A', 'utf8')
    writeFileSync(path.join(vaultDir, 'docs/sub/b.md'), '# B', 'utf8')
    writeFileSync(path.join(vaultDir, 'docs/sub/c.md'), '# C', 'utf8')
    writeFileSync(path.join(vaultDir, 'docs/keep/d.md'), '# D', 'utf8')
    writeFileSync(path.join(vaultDir, 'private/secret.md'), '# Secret', 'utf8')

    db = new VaultDatabase(vaultDir)
    scope = new ContextScopeManager(vaultDir, db, () => db.getSettings().assetsDir)
  })

  afterEach(() => {
    db.close()
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('excludes everything by default', () => {
    expect(scope.getState()).toEqual({ entries: [], resolvedFiles: [] })
    expect(scope.isPathInContext('root.md')).toBe(false)
    expect(scope.isPathInContext('docs/a.md')).toBe(false)
    expect(scope.isPathInContext('private/secret.md')).toBe(false)
    expect(scope.canCreateFileAt('docs/new.md')).toBe(false)
  })

  it('supports adding files and folders, cleaning up redundant descendants', () => {
    scope.addPath('docs/a.md')
    scope.addPath('docs/sub/b.md')
    expect(scope.getState().entries.map((e) => e.path)).toEqual(['docs/a.md', 'docs/sub/b.md'])

    // Adding ancestor folder `docs` cleans up redundant descendant entries.
    const state = scope.addPath('docs')
    expect(state.entries.map((e) => ({ path: e.path, kind: e.kind }))).toEqual([
      { path: 'docs', kind: 'folder' }
    ])
    expect(state.resolvedFiles).toEqual([
      'docs/a.md',
      'docs/keep/d.md',
      'docs/sub/b.md',
      'docs/sub/c.md'
    ])

    // Adding an already-covered file succeeds cleanly without duplicating entries.
    const afterRedundant = scope.addPath('docs/a.md')
    expect(afterRedundant.entries).toHaveLength(1)
    expect(scope.isPathInContext('docs/sub/c.md')).toBe(true)
    expect(scope.isPathInContext('private/secret.md')).toBe(false)
    expect(scope.canCreateFileAt('docs/new-note.md')).toBe(true)
    expect(scope.canCreateFileAt('docs/sub/deep/new.md')).toBe(true)
    expect(scope.canCreateFileAt('private/new.md')).toBe(false)
    expect(scope.canCreateFileAt('root-new.md')).toBe(false)
  })

  it('splits an allowlisted ancestor folder into remaining siblings when removing a nested child', () => {
    scope.addPath('docs')
    expect(scope.isPathInContext('docs/sub/b.md')).toBe(true)

    const next = scope.removePath('docs/sub/b.md')
    expect(next.entries.map((e) => ({ path: e.path, kind: e.kind }))).toEqual([
      { path: 'docs/a.md', kind: 'file' },
      { path: 'docs/keep', kind: 'folder' },
      { path: 'docs/sub/c.md', kind: 'file' }
    ])

    expect(scope.isPathInContext('docs/sub/b.md')).toBe(false)
    expect(scope.isPathInContext('docs/a.md')).toBe(true)
    expect(scope.isPathInContext('docs/sub/c.md')).toBe(true)
    expect(scope.isPathInContext('docs/keep/d.md')).toBe(true)
    expect(next.resolvedFiles).toEqual(['docs/a.md', 'docs/keep/d.md', 'docs/sub/c.md'])
  })

  it('automatically includes local assets inside assetsDir referenced by in-context .md files only', () => {
    writeFileSync(path.join(vaultDir, '.assets/pub-sketch.sketch.svg'), '<svg/>', 'utf8')
    writeFileSync(path.join(vaultDir, '.assets/pub-photo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    writeFileSync(path.join(vaultDir, '.assets/priv-secret.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    writeFileSync(
      path.join(vaultDir, 'docs/a.md'),
      [
        '# Public note',
        '![sketch](.assets/pub-sketch.sketch.svg)',
        '![photo](../.assets/pub-photo.png "caption")',
        '![external](https://example.com/pic.png)'
      ].join('\n'),
      'utf8'
    )
    writeFileSync(
      path.join(vaultDir, 'private/secret.md'),
      '# Private\n![secret](.assets/priv-secret.png)\n',
      'utf8'
    )

    // Before adding docs/a.md, NO asset is in context.
    expect(scope.isPathInContext('.assets/pub-sketch.sketch.svg')).toBe(false)
    expect(scope.isPathInContext('.assets/pub-photo.png')).toBe(false)
    expect(scope.isPathInContext('.assets/priv-secret.png')).toBe(false)

    // After adding docs/a.md, ONLY assets referenced by docs/a.md are in context.
    scope.addPath('docs/a.md')
    expect(scope.isPathInContext('.assets/pub-sketch.sketch.svg')).toBe(true)
    expect(scope.isPathInContext('.assets/pub-photo.png')).toBe(true)
    expect(scope.isPathInContext('.assets/priv-secret.png')).toBe(false)

    expect(scope.getState().resolvedFiles).toEqual([
      '.assets/pub-photo.png',
      '.assets/pub-sketch.sketch.svg',
      'docs/a.md'
    ])
  })

  it('updates entries on rename, move, and delete', () => {
    scope.addPath('docs/a.md')
    scope.addPath('docs/keep')

    scope.handleRename('docs/a.md', 'docs/a-renamed.md')
    expect(scope.isPathInContext('docs/a.md')).toBe(false)
    expect(scope.isPathInContext('docs/a-renamed.md')).toBe(true)

    // Moving an explicitly listed file inside an allowlisted folder compacts redundant entries.
    scope.handleMove('docs/a-renamed.md', 'docs/keep/a-renamed.md')
    expect(scope.getState().entries.map((e) => e.path)).toEqual(['docs/keep'])

    scope.handleDelete('docs/keep')
    expect(scope.getState().entries).toEqual([])
  })

  it('rejects .piframe, traversal, and escaping symlinks, and skips escaping symlinks inside folders', () => {
    const outsideFile = path.join(outsideDir, 'leak.md')
    writeFileSync(outsideFile, 'LEAK', 'utf8')
    symlinkSync(outsideFile, path.join(vaultDir, 'docs/escape-link.md'))

    expect(() => scope.addPath('.piframe/piframe.db')).toThrow()
    expect(() => scope.addPath('../outside/leak.md')).toThrow()
    expect(() => scope.addPath('docs/escape-link.md')).toThrow()

    const state = scope.addPath('docs')
    expect(state.resolvedFiles).not.toContain('docs/escape-link.md')
    expect(scope.isPathInContext('.piframe/piframe.db')).toBe(false)
  })
})
