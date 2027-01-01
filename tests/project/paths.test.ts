import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  fromAssetUrl,
  getRealProjectRoot,
  normalizeRelPath,
  resolveProjectPath,
  toAssetUrl,
  validateEntryName,
  ProjectPathError
} from '../../src/main/project'

describe('project/paths', () => {
  let tempDir: string
  let projectDir: string
  let outsideDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-paths-'))
    projectDir = path.join(tempDir, 'project')
    outsideDir = path.join(tempDir, 'outside')
    mkdirSync(projectDir, { recursive: true })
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
      expect(() => normalizeRelPath('../secret.md')).toThrow(ProjectPathError)
      expect(() => normalizeRelPath('notes/../../secret.md')).toThrow(ProjectPathError)
      expect(() => normalizeRelPath('notes/foo\0bar.md')).toThrow(ProjectPathError)
      expect(() => normalizeRelPath('/etc/passwd')).toThrow(ProjectPathError)
      expect(() => normalizeRelPath('\\windows\\system32')).toThrow(ProjectPathError)
      expect(() => normalizeRelPath('C:\\Users\\secret')).toThrow(ProjectPathError)
      expect(() => normalizeRelPath('')).toThrow(ProjectPathError)
      expect(() => normalizeRelPath('.')).toThrow(ProjectPathError)
    })
  })

  describe('resolveProjectPath', () => {
    it('resolves valid paths inside the project', () => {
      mkdirSync(path.join(projectDir, 'notes'), { recursive: true })
      writeFileSync(path.join(projectDir, 'notes/hello.md'), '# hi', 'utf8')

      const resolved = resolveProjectPath(projectDir, 'notes/hello.md', { mustExist: true })
      expect(resolved).toBe(path.join(getRealProjectRoot(projectDir), 'notes/hello.md'))
    })

    it('allows resolving paths inside .piframe', () => {
      mkdirSync(path.join(projectDir, '.piframe'), { recursive: true })
      writeFileSync(path.join(projectDir, '.piframe/piframe.db'), 'db', 'utf8')

      const realRoot = getRealProjectRoot(projectDir)
      expect(resolveProjectPath(projectDir, '.piframe', { mustExist: true })).toBe(
        path.join(realRoot, '.piframe')
      )
      expect(resolveProjectPath(projectDir, '.piframe/piframe.db', { mustExist: true })).toBe(
        path.join(realRoot, '.piframe/piframe.db')
      )
      expect(resolveProjectPath(projectDir, '.piframe/new.txt')).toBe(
        path.join(realRoot, '.piframe/new.txt')
      )
    })

    it('rejects symlinks pointing outside the project and broken symlinks', () => {
      const outsideSecret = path.join(outsideDir, 'secret.txt')
      writeFileSync(outsideSecret, 'TOP SECRET', 'utf8')

      symlinkSync(outsideSecret, path.join(projectDir, 'escape.txt'))
      symlinkSync(outsideDir, path.join(projectDir, 'escape-dir'))
      symlinkSync(path.join(outsideDir, 'nonexistent.txt'), path.join(projectDir, 'broken-link'))

      expect(() => resolveProjectPath(projectDir, 'escape.txt')).toThrow(ProjectPathError)
      expect(() => resolveProjectPath(projectDir, 'escape-dir/secret.txt')).toThrow(ProjectPathError)
      expect(() => resolveProjectPath(projectDir, 'escape-dir/new-file.txt')).toThrow(ProjectPathError)
      expect(() => resolveProjectPath(projectDir, 'broken-link')).toThrow(ProjectPathError)
    })

    it('allows symlinks whose target stays strictly inside the project', () => {
      writeFileSync(path.join(projectDir, 'real.md'), 'content', 'utf8')
      symlinkSync(path.join(projectDir, 'real.md'), path.join(projectDir, 'alias.md'))

      const resolved = resolveProjectPath(projectDir, 'alias.md', { mustExist: true })
      expect(resolved).toBe(path.join(getRealProjectRoot(projectDir), 'alias.md'))
    })

    it('throws ENOENT ProjectPathError when mustExist is true and file is missing', () => {
      try {
        resolveProjectPath(projectDir, 'missing.md', { mustExist: true })
        expect.unreachable('Expected ProjectPathError')
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(ProjectPathError)
        expect((err as ProjectPathError).code).toBe('ENOENT')
      }
    })
  })

  describe('validateEntryName', () => {
    it('accepts valid names including dotfiles and rejects separators and traversal', () => {
      expect(validateEntryName('notes.md')).toBe('notes.md')
      expect(validateEntryName('.piframe')).toBe('.piframe')
      expect(() => validateEntryName('')).toThrow(ProjectPathError)
      expect(() => validateEntryName('   ')).toThrow(ProjectPathError)
      expect(() => validateEntryName('.')).toThrow(ProjectPathError)
      expect(() => validateEntryName('..')).toThrow(ProjectPathError)
      expect(() => validateEntryName('a/b')).toThrow(ProjectPathError)
      expect(() => validateEntryName('a\\b')).toThrow(ProjectPathError)
    })
  })

  describe('asset URLs', () => {
    it('round-trips paths with spaces and Unicode characters', () => {
      const rel = 'notes/Lecture 1/résumé & diagram.pdf'
      const url = toAssetUrl(rel)
      expect(url).toBe('piframe-asset://project/notes/Lecture%201/r%C3%A9sum%C3%A9%20%26%20diagram.pdf')
      expect(fromAssetUrl(url)).toBe(rel)
    })

    it('supports .piframe asset URLs and rejects malformed or traversal URLs', () => {
      expect(fromAssetUrl('http://project/notes.md')).toBeNull()
      expect(fromAssetUrl('piframe-asset://other-host/notes.md')).toBeNull()
      expect(fromAssetUrl('piframe-asset://project/%2e%2e/secret.md')).toBeNull()
      expect(toAssetUrl('.piframe/note.txt')).toBe('piframe-asset://project/.piframe/note.txt')
      expect(fromAssetUrl('piframe-asset://project/.piframe/note.txt')).toBe('.piframe/note.txt')
    })
  })
})
