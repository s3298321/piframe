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
  copyVaultEntry,
  createVaultFile,
  createVaultFolder,
  deleteVaultEntry,
  duplicateVaultEntry,
  duplicateVaultFile,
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

  it('duplicates files with " - Copy" and " - Copy N" before the extension and sorts copies right after originals', () => {
    mkdirSync(path.join(vaultDir, 'docs'), { recursive: true })
    const binaryPayload = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])
    writeFileSync(path.join(vaultDir, 'docs/report.docx'), binaryPayload)
    writeFileSync(path.join(vaultDir, 'docs/report-2026.docx'), 'other', 'utf8')
    writeFileSync(path.join(vaultDir, 'README'), 'hello', 'utf8')
    writeFileSync(path.join(vaultDir, '.gitignore'), 'node_modules\n', 'utf8')

    const copy1 = duplicateVaultFile(vaultDir, 'docs/report.docx')
    expect(copy1.path).toBe('docs/report - Copy.docx')
    expect(copy1.name).toBe('report - Copy.docx')
    expect(Array.from(readFileSync(path.join(vaultDir, 'docs/report - Copy.docx')))).toEqual(
      Array.from(binaryPayload)
    )

    const copy2 = duplicateVaultFile(vaultDir, 'docs/report.docx')
    expect(copy2.path).toBe('docs/report - Copy 2.docx')

    const copy3 = duplicateVaultFile(vaultDir, 'docs/report - Copy.docx')
    expect(copy3.path).toBe('docs/report - Copy 3.docx')

    const readmeCopy = duplicateVaultFile(vaultDir, 'README')
    expect(readmeCopy.path).toBe('README - Copy')
    expect(readFileSync(path.join(vaultDir, 'README - Copy'), 'utf8')).toBe('hello')

    const dotCopy = duplicateVaultFile(vaultDir, '.gitignore')
    expect(dotCopy.path).toBe('.gitignore - Copy')
    expect(readFileSync(path.join(vaultDir, '.gitignore - Copy'), 'utf8')).toBe('node_modules\n')

    // Duplicating a folder copies it recursively without splitting dots in folder names
    mkdirSync(path.join(vaultDir, 'v1.0'), { recursive: true })
    writeFileSync(path.join(vaultDir, 'v1.0/spec.md'), '# Spec', 'utf8')
    const folderCopy = duplicateVaultEntry(vaultDir, 'v1.0')
    expect(folderCopy.kind).toBe('folder')
    expect(folderCopy.path).toBe('v1.0 - Copy')
    expect(readFileSync(path.join(vaultDir, 'v1.0 - Copy/spec.md'), 'utf8')).toBe('# Spec')

    const tree = buildVaultTree(vaultDir)
    const docsNode = tree.find((n) => n.path === 'docs')
    expect(docsNode?.children?.map((n) => n.name)).toEqual([
      'report.docx',
      'report - Copy.docx',
      'report - Copy 2.docx',
      'report - Copy 3.docx',
      'report-2026.docx'
    ])
  })

  it('copies files and folders into target folders keeping originals, resolving collisions, and rejecting self-copy', () => {
    mkdirSync(path.join(vaultDir, 'src/sub'), { recursive: true })
    mkdirSync(path.join(vaultDir, 'dest'), { recursive: true })
    writeFileSync(path.join(vaultDir, 'src/note.md'), 'hello', 'utf8')
    writeFileSync(path.join(vaultDir, 'src/sub/child.txt'), 'nested', 'utf8')

    // Copy file into another folder keeps original
    const copiedFile = copyVaultEntry(vaultDir, 'src/note.md', 'dest')
    expect(copiedFile.path).toBe('dest/note.md')
    expect(readFileSync(path.join(vaultDir, 'src/note.md'), 'utf8')).toBe('hello')
    expect(readFileSync(path.join(vaultDir, 'dest/note.md'), 'utf8')).toBe('hello')

    // Copy same file again into dest resolves collision with " - Copy"
    const copiedFile2 = copyVaultEntry(vaultDir, 'src/note.md', 'dest')
    expect(copiedFile2.path).toBe('dest/note - Copy.md')

    // Copy folder recursively into dest keeps original
    const copiedFolder = copyVaultEntry(vaultDir, 'src/sub', 'dest')
    expect(copiedFolder.kind).toBe('folder')
    expect(copiedFolder.path).toBe('dest/sub')
    expect(readFileSync(path.join(vaultDir, 'src/sub/child.txt'), 'utf8')).toBe('nested')
    expect(readFileSync(path.join(vaultDir, 'dest/sub/child.txt'), 'utf8')).toBe('nested')

    // Cannot copy a folder into itself or its own descendant
    expect(() => copyVaultEntry(vaultDir, 'src', 'src')).toThrow()
    expect(() => copyVaultEntry(vaultDir, 'src', 'src/sub')).toThrow()
  })

  it('annotates gitignored files, folders, and descendants from root and nested .gitignore without a .git directory', () => {
    mkdirSync(path.join(vaultDir, 'node_modules/pkg'), { recursive: true })
    mkdirSync(path.join(vaultDir, 'sub/cache'), { recursive: true })
    writeFileSync(path.join(vaultDir, '.gitignore'), 'node_modules/\n*.log\n', 'utf8')
    writeFileSync(path.join(vaultDir, 'node_modules/pkg/index.js'), 'export {}', 'utf8')
    writeFileSync(path.join(vaultDir, 'debug.log'), 'log', 'utf8')
    writeFileSync(path.join(vaultDir, 'notes.md'), '# Notes', 'utf8')
    writeFileSync(path.join(vaultDir, 'sub/.gitignore'), 'cache/\n!keep.log\n', 'utf8')
    writeFileSync(path.join(vaultDir, 'sub/cache/item.json'), '{}', 'utf8')
    writeFileSync(path.join(vaultDir, 'sub/keep.log'), 'keep', 'utf8')
    writeFileSync(path.join(vaultDir, 'sub/drop.log'), 'drop', 'utf8')

    const tree = buildVaultTree(vaultDir)
    const find = (nodes: typeof tree, target: string): (typeof tree)[number] | undefined => {
      for (const n of nodes) {
        if (n.path === target) return n
        if (n.children) {
          const hit = find(n.children, target)
          if (hit) return hit
        }
      }
      return undefined
    }

    expect(find(tree, 'node_modules')?.ignored).toBe(true)
    expect(find(tree, 'node_modules/pkg')?.ignored).toBe(true)
    expect(find(tree, 'node_modules/pkg/index.js')?.ignored).toBe(true)
    expect(find(tree, 'debug.log')?.ignored).toBe(true)
    expect(find(tree, 'notes.md')?.ignored).toBeUndefined()
    expect(find(tree, 'sub')?.ignored).toBeUndefined()
    expect(find(tree, 'sub/cache')?.ignored).toBe(true)
    expect(find(tree, 'sub/cache/item.json')?.ignored).toBe(true)
    expect(find(tree, 'sub/keep.log')?.ignored).toBeUndefined()
    expect(find(tree, 'sub/drop.log')?.ignored).toBe(true)
  })
})
