import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  fromAssetUrl,
  getRealVaultRoot,
  isHiddenSystemEntry,
  normalizeAssetsDir,
  normalizeRelPath,
  resolveVaultPath,
  toAssetUrl,
  validateEntryName,
  VaultPathError
} from '../../src/main/vault'

describe('vault/paths', () => {
  let tempDir: string
  let vaultDir: string
  let outsideDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-paths-'))
    vaultDir = path.join(tempDir, 'vault')
    outsideDir = path.join(tempDir, 'outside')
    mkdirSync(vaultDir, { recursive: true })
    mkdirSync(outsideDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  describe('normalizeRelPath', () => {
    it('normalizes valid relative POSIX and backslash paths', () => {
      expect(normalizeRelPath('notes/intro.md')).toBe('notes/intro.md')
      expect(normalizeRelPath('./notes//sub/./doc.md')).toBe('notes/sub/doc.md')
      expect(normalizeRelPath('notes\\sub\\doc.md')).toBe('notes/sub/doc.md')
      expect(normalizeRelPath('', { allowEmpty: true })).toBe('')
      expect(normalizeRelPath('.', { allowEmpty: true })).toBe('')
    })

    it('rejects traversal, NUL bytes, empty paths, and absolute paths', () => {
      expect(() => normalizeRelPath('../secret.md')).toThrow(VaultPathError)
      expect(() => normalizeRelPath('notes/../../secret.md')).toThrow(VaultPathError)
      expect(() => normalizeRelPath('notes/foo\0bar.md')).toThrow(VaultPathError)
      expect(() => normalizeRelPath('/etc/passwd')).toThrow(VaultPathError)
      expect(() => normalizeRelPath('\\windows\\system32')).toThrow(VaultPathError)
      expect(() => normalizeRelPath('C:\\Users\\secret')).toThrow(VaultPathError)
      expect(() => normalizeRelPath('')).toThrow(VaultPathError)
      expect(() => normalizeRelPath('.')).toThrow(VaultPathError)
    })
  })

  describe('resolveVaultPath', () => {
    it('resolves valid paths inside the vault', () => {
      mkdirSync(path.join(vaultDir, 'notes'), { recursive: true })
      writeFileSync(path.join(vaultDir, 'notes/hello.md'), '# hi', 'utf8')

      const resolved = resolveVaultPath(vaultDir, 'notes/hello.md', { mustExist: true })
      expect(resolved).toBe(path.join(getRealVaultRoot(vaultDir), 'notes/hello.md'))
    })

    it('rejects access to .piframe by default', () => {
      mkdirSync(path.join(vaultDir, '.piframe'), { recursive: true })
      writeFileSync(path.join(vaultDir, '.piframe/piframe.db'), 'db', 'utf8')

      expect(() => resolveVaultPath(vaultDir, '.piframe')).toThrow(VaultPathError)
      expect(() => resolveVaultPath(vaultDir, '.piframe/piframe.db')).toThrow(VaultPathError)
      expect(() => resolveVaultPath(vaultDir, '.piframe/new.txt')).toThrow(VaultPathError)
      expect(() => normalizeAssetsDir('.piframe/assets')).toThrow(VaultPathError)
    })

    it('rejects symlinks pointing outside the vault and broken symlinks', () => {
      const outsideSecret = path.join(outsideDir, 'secret.txt')
      writeFileSync(outsideSecret, 'TOP SECRET', 'utf8')

      symlinkSync(outsideSecret, path.join(vaultDir, 'escape.txt'))
      symlinkSync(outsideDir, path.join(vaultDir, 'escape-dir'))
      symlinkSync(path.join(outsideDir, 'nonexistent.txt'), path.join(vaultDir, 'broken-link'))

      expect(() => resolveVaultPath(vaultDir, 'escape.txt')).toThrow(VaultPathError)
      expect(() => resolveVaultPath(vaultDir, 'escape-dir/secret.txt')).toThrow(VaultPathError)
      expect(() => resolveVaultPath(vaultDir, 'escape-dir/new-file.txt')).toThrow(VaultPathError)
      expect(() => resolveVaultPath(vaultDir, 'broken-link')).toThrow(VaultPathError)
    })

    it('allows symlinks whose target stays strictly inside the vault', () => {
      writeFileSync(path.join(vaultDir, 'real.md'), 'content', 'utf8')
      symlinkSync(path.join(vaultDir, 'real.md'), path.join(vaultDir, 'alias.md'))

      const resolved = resolveVaultPath(vaultDir, 'alias.md', { mustExist: true })
      expect(resolved).toBe(path.join(getRealVaultRoot(vaultDir), 'alias.md'))
    })

    it('throws ENOENT VaultPathError when mustExist is true and file is missing', () => {
      try {
        resolveVaultPath(vaultDir, 'missing.md', { mustExist: true })
        expect.unreachable('Expected VaultPathError')
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(VaultPathError)
        expect((err as VaultPathError).code).toBe('ENOENT')
      }
    })
  })

  describe('validateEntryName', () => {
    it('accepts valid names and rejects separators, traversal, and .piframe', () => {
      expect(validateEntryName('notes.md')).toBe('notes.md')
      expect(() => validateEntryName('')).toThrow(VaultPathError)
      expect(() => validateEntryName('   ')).toThrow(VaultPathError)
      expect(() => validateEntryName('.')).toThrow(VaultPathError)
      expect(() => validateEntryName('..')).toThrow(VaultPathError)
      expect(() => validateEntryName('a/b')).toThrow(VaultPathError)
      expect(() => validateEntryName('a\\b')).toThrow(VaultPathError)
      expect(() => validateEntryName('.piframe')).toThrow(VaultPathError)
    })
  })

  describe('isHiddenSystemEntry', () => {
    it('hides .piframe, .DS_Store, .git and dot-prefixed assetsDir only', () => {
      expect(isHiddenSystemEntry('.piframe', '.assets')).toBe(true)
      expect(isHiddenSystemEntry('.piframe/piframe.db', '.assets')).toBe(true)
      expect(isHiddenSystemEntry('notes/.DS_Store', '.assets')).toBe(true)
      expect(isHiddenSystemEntry('.git/config', '.assets')).toBe(true)

      // Default dot-prefixed assetsDir is hidden.
      expect(isHiddenSystemEntry('.assets', '.assets')).toBe(true)
      expect(isHiddenSystemEntry('.assets/pic.png', '.assets')).toBe(true)
      expect(isHiddenSystemEntry('.media/sub/pic.png', '.media/sub')).toBe(true)

      // Custom non-dot assetsDir is visible!
      expect(isHiddenSystemEntry('attachments', 'attachments')).toBe(false)
      expect(isHiddenSystemEntry('attachments/pic.png', 'attachments')).toBe(false)

      // Normal files and unrelated dotfiles like .gitignore remain visible.
      expect(isHiddenSystemEntry('notes/intro.md', '.assets')).toBe(false)
      expect(isHiddenSystemEntry('.gitignore', '.assets')).toBe(false)
    })
  })

  describe('asset URLs', () => {
    it('round-trips paths with spaces and Unicode characters', () => {
      const rel = 'notes/Lecture 1/résumé & diagram.pdf'
      const url = toAssetUrl(rel)
      expect(url).toBe('piframe-asset://vault/notes/Lecture%201/r%C3%A9sum%C3%A9%20%26%20diagram.pdf')
      expect(fromAssetUrl(url)).toBe(rel)
    })

    it('rejects malformed, traversal, and .piframe URLs', () => {
      expect(fromAssetUrl('http://vault/notes.md')).toBeNull()
      expect(fromAssetUrl('piframe-asset://other-host/notes.md')).toBeNull()
      expect(fromAssetUrl('piframe-asset://vault/%2e%2e/secret.md')).toBeNull()
      expect(fromAssetUrl('piframe-asset://vault/.piframe/piframe.db')).toBeNull()
      expect(() => toAssetUrl('.piframe/piframe.db')).toThrow(VaultPathError)
    })
  })
})
