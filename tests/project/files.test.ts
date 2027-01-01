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
  buildProjectTree,
  copyProjectEntry,
  createProjectFile,
  createProjectFolder,
  deleteProjectEntry,
  duplicateProjectEntry,
  duplicateProjectFile,
  importDroppedEntries,
  moveProjectEntry,
  readProjectBytes,
  readProjectText,
  renameProjectEntry,
  statProjectFile,
  writeProjectBytes,
  writeProjectText
} from '../../src/main/project'

describe('project/files', () => {
  let tempDir: string
  let projectDir: string
  let outsideDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-files-'))
    projectDir = path.join(tempDir, 'project')
    outsideDir = path.join(tempDir, 'outside')
    mkdirSync(projectDir, { recursive: true })
    mkdirSync(outsideDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('reads text, raw bytes, and stats generically for any file format', () => {
    writeFileSync(path.join(projectDir, 'note.md'), '# Title\nHello', 'utf8')
    const bin = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])
    writeFileSync(path.join(projectDir, 'data.pptx'), bin)

    const text = readProjectText(projectDir, 'note.md')
    expect(text.content).toBe('# Title\nHello')
    expect(text.extension).toBe('md')
    expect(text.hash).toMatch(/^[a-f0-9]{64}$/)

    const bytes = readProjectBytes(projectDir, 'data.pptx')
    expect(bytes.extension).toBe('pptx')
    expect(Array.from(bytes.bytes)).toEqual(Array.from(bin))

    const st = statProjectFile(projectDir, 'data.pptx')
    expect(st.size).toBe(bin.byteLength)
    expect(st.hash).toBe(bytes.hash)
  })

  it('performs atomic text and binary writes with SHA-256 conflict detection', () => {
    const first = writeProjectText(projectDir, 'notes/draft.md', 'v1')
    expect(first.status).toBe('ok')
    if (first.status !== 'ok') throw new Error('expected ok')

    const second = writeProjectText(projectDir, 'notes/draft.md', 'v2', first.hash)
    expect(second.status).toBe('ok')
    if (second.status !== 'ok') throw new Error('expected ok')
    expect(second.hash).not.toBe(first.hash)

    const conflict = writeProjectText(projectDir, 'notes/draft.md', 'stale-overwrite', first.hash)
    expect(conflict.status).toBe('conflict')
    if (conflict.status === 'conflict') {
      expect(conflict.diskContent).toBe('v2')
      expect(conflict.diskHash).toBe(second.hash)
    }
    expect(readFileSync(path.join(projectDir, 'notes/draft.md'), 'utf8')).toBe('v2')

    const bin1 = writeProjectBytes(projectDir, 'notes/blob.bin', new Uint8Array([1, 2, 3]))
    expect(bin1.status).toBe('ok')
    if (bin1.status !== 'ok') throw new Error('expected ok')

    const bin2 = writeProjectBytes(projectDir, 'notes/blob.bin', new Uint8Array([4, 5]), bin1.hash)
    expect(bin2.status).toBe('ok')
    const binConflict = writeProjectBytes(projectDir, 'notes/blob.bin', new Uint8Array([9]), bin1.hash)
    expect(binConflict.status).toBe('conflict')

    const entries = readdirSync(path.join(projectDir, 'notes')).sort()
    expect(entries).toEqual(['blob.bin', 'draft.md'])
  })

  it('supports createFile, createFolder, rename, move, delete, and importDropped', () => {
    const folder = createProjectFolder(projectDir, '', 'projects')
    expect(folder.kind).toBe('folder')
    expect(folder.path).toBe('projects')

    const file = createProjectFile(projectDir, 'projects', 'plan.md', '# Plan')
    expect(file.kind).toBe('file')
    expect(file.path).toBe('projects/plan.md')

    const renamed = renameProjectEntry(projectDir, 'projects/plan.md', 'roadmap.md')
    expect(renamed.node.path).toBe('projects/roadmap.md')

    createProjectFolder(projectDir, '', 'archive')
    const moved = moveProjectEntry(projectDir, 'projects/roadmap.md', 'archive')
    expect(moved.node.path).toBe('archive/roadmap.md')

    expect(() => moveProjectEntry(projectDir, 'archive', 'archive')).toThrow()

    const externalFile = path.join(outsideDir, 'roadmap.md')
    writeFileSync(externalFile, '# External', 'utf8')
    const imported = importDroppedEntries(projectDir, 'archive', [externalFile])
    expect(imported).toHaveLength(1)
    expect(imported[0]!.path).toBe('archive/roadmap-2.md')
    expect(readFileSync(path.join(projectDir, 'archive/roadmap-2.md'), 'utf8')).toBe('# External')

    deleteProjectEntry(projectDir, 'archive')
    expect(existsSync(path.join(projectDir, 'archive'))).toBe(false)
  })

  it('builds a sorted project tree including dot entries while skipping escaping symlinks', () => {
    mkdirSync(path.join(projectDir, 'zeta'), { recursive: true })
    mkdirSync(path.join(projectDir, 'alpha'), { recursive: true })
    mkdirSync(path.join(projectDir, '.git'), { recursive: true })
    mkdirSync(path.join(projectDir, '.piframe'), { recursive: true })

    writeFileSync(path.join(projectDir, '.DS_Store'), 'junk', 'utf8')
    writeFileSync(path.join(projectDir, '.piframe/custom.txt'), 'editable', 'utf8')
    writeFileSync(path.join(projectDir, 'alpha/a.md'), '# A', 'utf8')
    writeFileSync(path.join(projectDir, 'zeta/z.md'), '# Z', 'utf8')
    writeFileSync(path.join(projectDir, 'b-root.md'), '# B', 'utf8')
    writeFileSync(path.join(projectDir, 'a-root.md'), '# A', 'utf8')

    const outsideSecret = path.join(outsideDir, 'secret.md')
    writeFileSync(outsideSecret, 'secret', 'utf8')
    symlinkSync(outsideSecret, path.join(projectDir, 'leak.md'))

    const tree = buildProjectTree(projectDir)
    expect(tree.map((n) => `${n.kind}:${n.name}`)).toEqual([
      'folder:.git',
      'folder:.piframe',
      'folder:alpha',
      'folder:zeta',
      'file:.DS_Store',
      'file:a-root.md',
      'file:b-root.md'
    ])

    // Files inside .piframe can be read and edited like normal project files
    expect(readProjectText(projectDir, '.piframe/custom.txt').content).toBe('editable')
    expect(writeProjectText(projectDir, '.piframe/custom.txt', 'updated').status).toBe('ok')
    expect(readProjectText(projectDir, '.piframe/custom.txt').content).toBe('updated')
  })

  it('duplicates files with " - Copy" and " - Copy N" before the extension and sorts copies right after originals', () => {
    mkdirSync(path.join(projectDir, 'docs'), { recursive: true })
    const binaryPayload = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])
    writeFileSync(path.join(projectDir, 'docs/report.docx'), binaryPayload)
    writeFileSync(path.join(projectDir, 'docs/report-2026.docx'), 'other', 'utf8')
    writeFileSync(path.join(projectDir, 'README'), 'hello', 'utf8')
    writeFileSync(path.join(projectDir, '.gitignore'), 'node_modules\n', 'utf8')

    const copy1 = duplicateProjectFile(projectDir, 'docs/report.docx')
    expect(copy1.path).toBe('docs/report - Copy.docx')
    expect(copy1.name).toBe('report - Copy.docx')
    expect(Array.from(readFileSync(path.join(projectDir, 'docs/report - Copy.docx')))).toEqual(
      Array.from(binaryPayload)
    )

    const copy2 = duplicateProjectFile(projectDir, 'docs/report.docx')
    expect(copy2.path).toBe('docs/report - Copy 2.docx')

    const copy3 = duplicateProjectFile(projectDir, 'docs/report - Copy.docx')
    expect(copy3.path).toBe('docs/report - Copy 3.docx')

    const readmeCopy = duplicateProjectFile(projectDir, 'README')
    expect(readmeCopy.path).toBe('README - Copy')
    expect(readFileSync(path.join(projectDir, 'README - Copy'), 'utf8')).toBe('hello')

    const dotCopy = duplicateProjectFile(projectDir, '.gitignore')
    expect(dotCopy.path).toBe('.gitignore - Copy')
    expect(readFileSync(path.join(projectDir, '.gitignore - Copy'), 'utf8')).toBe('node_modules\n')

    // Duplicating a folder copies it recursively without splitting dots in folder names
    mkdirSync(path.join(projectDir, 'v1.0'), { recursive: true })
    writeFileSync(path.join(projectDir, 'v1.0/spec.md'), '# Spec', 'utf8')
    const folderCopy = duplicateProjectEntry(projectDir, 'v1.0')
    expect(folderCopy.kind).toBe('folder')
    expect(folderCopy.path).toBe('v1.0 - Copy')
    expect(readFileSync(path.join(projectDir, 'v1.0 - Copy/spec.md'), 'utf8')).toBe('# Spec')

    const tree = buildProjectTree(projectDir)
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
    mkdirSync(path.join(projectDir, 'src/sub'), { recursive: true })
    mkdirSync(path.join(projectDir, 'dest'), { recursive: true })
    writeFileSync(path.join(projectDir, 'src/note.md'), 'hello', 'utf8')
    writeFileSync(path.join(projectDir, 'src/sub/child.txt'), 'nested', 'utf8')

    // Copy file into another folder keeps original
    const copiedFile = copyProjectEntry(projectDir, 'src/note.md', 'dest')
    expect(copiedFile.path).toBe('dest/note.md')
    expect(readFileSync(path.join(projectDir, 'src/note.md'), 'utf8')).toBe('hello')
    expect(readFileSync(path.join(projectDir, 'dest/note.md'), 'utf8')).toBe('hello')

    // Copy same file again into dest resolves collision with " - Copy"
    const copiedFile2 = copyProjectEntry(projectDir, 'src/note.md', 'dest')
    expect(copiedFile2.path).toBe('dest/note - Copy.md')

    // Copy folder recursively into dest keeps original
    const copiedFolder = copyProjectEntry(projectDir, 'src/sub', 'dest')
    expect(copiedFolder.kind).toBe('folder')
    expect(copiedFolder.path).toBe('dest/sub')
    expect(readFileSync(path.join(projectDir, 'src/sub/child.txt'), 'utf8')).toBe('nested')
    expect(readFileSync(path.join(projectDir, 'dest/sub/child.txt'), 'utf8')).toBe('nested')

    // Cannot copy a folder into itself or its own descendant
    expect(() => copyProjectEntry(projectDir, 'src', 'src')).toThrow()
    expect(() => copyProjectEntry(projectDir, 'src', 'src/sub')).toThrow()
  })

  it('annotates gitignored files, folders, and descendants from root and nested .gitignore without a .git directory', () => {
    mkdirSync(path.join(projectDir, 'node_modules/pkg'), { recursive: true })
    mkdirSync(path.join(projectDir, 'sub/cache'), { recursive: true })
    writeFileSync(path.join(projectDir, '.gitignore'), 'node_modules/\n*.log\n', 'utf8')
    writeFileSync(path.join(projectDir, 'node_modules/pkg/index.js'), 'export {}', 'utf8')
    writeFileSync(path.join(projectDir, 'debug.log'), 'log', 'utf8')
    writeFileSync(path.join(projectDir, 'notes.md'), '# Notes', 'utf8')
    writeFileSync(path.join(projectDir, 'sub/.gitignore'), 'cache/\n!keep.log\n', 'utf8')
    writeFileSync(path.join(projectDir, 'sub/cache/item.json'), '{}', 'utf8')
    writeFileSync(path.join(projectDir, 'sub/keep.log'), 'keep', 'utf8')
    writeFileSync(path.join(projectDir, 'sub/drop.log'), 'drop', 'utf8')

    const tree = buildProjectTree(projectDir)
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
