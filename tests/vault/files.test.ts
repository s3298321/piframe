import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildVaultTree,
  createVaultFile,
  createVaultFolder,
  deleteVaultEntry,
  importDroppedEntries,
  moveVaultEntry,
  readVaultBytes,
  readVaultText,
  renameVaultEntry,
  statVaultFile,
  writeVaultBytes,
  writeVaultText
} from '../../src/main/vault'

describe('vault/files', () => {
  let tempDir: string
  let vaultDir: string
  let outsideDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-files-'))
    vaultDir = path.join(tempDir, 'vault')
    outsideDir = path.join(tempDir, 'outside')
    mkdirSync(vaultDir, { recursive: true })
    mkdirSync(outsideDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('reads text, raw bytes, and stats generically for any file format', () => {
    writeFileSync(path.join(vaultDir, 'note.md'), '# Title\nHello', 'utf8')
    const bin = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])
    writeFileSync(path.join(vaultDir, 'data.pptx'), bin)

    const text = readVaultText(vaultDir, 'note.md')
    expect(text.content).toBe('# Title\nHello')
    expect(text.extension).toBe('md')
    expect(text.hash).toMatch(/^[a-f0-9]{64}$/)

    const bytes = readVaultBytes(vaultDir, 'data.pptx')
    expect(bytes.extension).toBe('pptx')
    expect(Array.from(bytes.bytes)).toEqual(Array.from(bin))

    const st = statVaultFile(vaultDir, 'data.pptx')
    expect(st.size).toBe(bin.byteLength)
    expect(st.hash).toBe(bytes.hash)
  })

  it('performs atomic text and binary writes with SHA-256 conflict detection', () => {
    const first = writeVaultText(vaultDir, 'notes/draft.md', 'v1')
    expect(first.status).toBe('ok')
    if (first.status !== 'ok') throw new Error('expected ok')

    const second = writeVaultText(vaultDir, 'notes/draft.md', 'v2', first.hash)
    expect(second.status).toBe('ok')
    if (second.status !== 'ok') throw new Error('expected ok')
    expect(second.hash).not.toBe(first.hash)

    const conflict = writeVaultText(vaultDir, 'notes/draft.md', 'stale-overwrite', first.hash)
    expect(conflict.status).toBe('conflict')
    if (conflict.status === 'conflict') {
      expect(conflict.diskContent).toBe('v2')
      expect(conflict.diskHash).toBe(second.hash)
    }
    expect(readFileSync(path.join(vaultDir, 'notes/draft.md'), 'utf8')).toBe('v2')

    const bin1 = writeVaultBytes(vaultDir, 'notes/blob.bin', new Uint8Array([1, 2, 3]))
    expect(bin1.status).toBe('ok')
    if (bin1.status !== 'ok') throw new Error('expected ok')

    const bin2 = writeVaultBytes(vaultDir, 'notes/blob.bin', new Uint8Array([4, 5]), bin1.hash)
    expect(bin2.status).toBe('ok')
    const binConflict = writeVaultBytes(vaultDir, 'notes/blob.bin', new Uint8Array([9]), bin1.hash)
    expect(binConflict.status).toBe('conflict')

    const entries = readdirSync(path.join(vaultDir, 'notes')).sort()
    expect(entries).toEqual(['blob.bin', 'draft.md'])
  })

  it('supports createFile, createFolder, rename, move, delete, and importDropped', () => {
    const folder = createVaultFolder(vaultDir, '', 'projects')
    expect(folder.kind).toBe('folder')
    expect(folder.path).toBe('projects')

    const file = createVaultFile(vaultDir, 'projects', 'plan.md', '# Plan')
    expect(file.kind).toBe('file')
    expect(file.path).toBe('projects/plan.md')

    const renamed = renameVaultEntry(vaultDir, 'projects/plan.md', 'roadmap.md')
    expect(renamed.node.path).toBe('projects/roadmap.md')

    createVaultFolder(vaultDir, '', 'archive')
    const moved = moveVaultEntry(vaultDir, 'projects/roadmap.md', 'archive')
    expect(moved.node.path).toBe('archive/roadmap.md')

    expect(() => moveVaultEntry(vaultDir, 'archive', 'archive')).toThrow()

    const externalFile = path.join(outsideDir, 'roadmap.md')
    writeFileSync(externalFile, '# External', 'utf8')
    const imported = importDroppedEntries(vaultDir, 'archive', [externalFile])
    expect(imported).toHaveLength(1)
    expect(imported[0]!.path).toBe('archive/roadmap-2.md')
    expect(readFileSync(path.join(vaultDir, 'archive/roadmap-2.md'), 'utf8')).toBe('# External')

    deleteVaultEntry(vaultDir, 'archive')
    expect(existsSync(path.join(vaultDir, 'archive'))).toBe(false)
  })

  it('builds a sorted vault tree including dot entries while skipping escaping symlinks', () => {
    mkdirSync(path.join(vaultDir, 'zeta'), { recursive: true })
    mkdirSync(path.join(vaultDir, 'alpha'), { recursive: true })
    mkdirSync(path.join(vaultDir, '.git'), { recursive: true })
    mkdirSync(path.join(vaultDir, '.piframe'), { recursive: true })

    writeFileSync(path.join(vaultDir, '.DS_Store'), 'junk', 'utf8')
    writeFileSync(path.join(vaultDir, '.piframe/custom.txt'), 'editable', 'utf8')
    writeFileSync(path.join(vaultDir, 'alpha/a.md'), '# A', 'utf8')
    writeFileSync(path.join(vaultDir, 'zeta/z.md'), '# Z', 'utf8')
    writeFileSync(path.join(vaultDir, 'b-root.md'), '# B', 'utf8')
    writeFileSync(path.join(vaultDir, 'a-root.md'), '# A', 'utf8')

    const outsideSecret = path.join(outsideDir, 'secret.md')
    writeFileSync(outsideSecret, 'secret', 'utf8')
    symlinkSync(outsideSecret, path.join(vaultDir, 'leak.md'))

    const tree = buildVaultTree(vaultDir)
    expect(tree.map((n) => `${n.kind}:${n.name}`)).toEqual([
      'folder:.git',
      'folder:.piframe',
      'folder:alpha',
      'folder:zeta',
      'file:.DS_Store',
      'file:a-root.md',
      'file:b-root.md'
    ])

    // Files inside .piframe can be read and edited like normal vault files
    expect(readVaultText(vaultDir, '.piframe/custom.txt').content).toBe('editable')
    expect(writeVaultText(vaultDir, '.piframe/custom.txt', 'updated').status).toBe('ok')
    expect(readVaultText(vaultDir, '.piframe/custom.txt').content).toBe('updated')
  })
})
