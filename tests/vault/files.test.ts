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
  ContextScopeManager,
  createVaultFile,
  createVaultFolder,
  deleteVaultEntry,
  importDroppedEntries,
  MAX_TEXT_FILE_BYTES,
  moveVaultEntry,
  readVaultFile,
  readVaultFileForceUtf8,
  renameVaultEntry,
  VaultDatabase,
  writeVaultFile
} from '../../src/main/vault'

describe('vault/files', () => {
  let tempDir: string
  let vaultDir: string
  let outsideDir: string
  let db: VaultDatabase
  let scope: ContextScopeManager

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-files-'))
    vaultDir = path.join(tempDir, 'vault')
    outsideDir = path.join(tempDir, 'outside')
    mkdirSync(vaultDir, { recursive: true })
    mkdirSync(outsideDir, { recursive: true })

    db = new VaultDatabase(vaultDir)
    scope = new ContextScopeManager(vaultDir, db, () => db.getSettings().assetsDir)
  })

  afterEach(() => {
    db.close()
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('classifies markdown, code, pdf, image, and video files accurately', () => {
    writeFileSync(path.join(vaultDir, 'note.md'), '# Title\nHello', 'utf8')
    writeFileSync(path.join(vaultDir, 'app.ts'), 'export const x = 1\n', 'utf8')
    writeFileSync(path.join(vaultDir, 'paper.pdf'), '%PDF-1.7\n', 'utf8')
    writeFileSync(path.join(vaultDir, 'photo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    writeFileSync(path.join(vaultDir, 'clip.mp4'), Buffer.from([0x00, 0x00, 0x00, 0x18]))

    const md = readVaultFile(vaultDir, 'note.md')
    expect(md.kind).toBe('markdown')
    if (md.kind === 'markdown') {
      expect(md.language).toBe('markdown')
      expect(md.content).toBe('# Title\nHello')
      expect(md.hash).toMatch(/^[a-f0-9]{64}$/)
    }

    const ts = readVaultFile(vaultDir, 'app.ts')
    expect(ts.kind).toBe('text')
    if (ts.kind === 'text') {
      expect(ts.language).toBe('typescript')
    }

    const pdf = readVaultFile(vaultDir, 'paper.pdf')
    expect(pdf.kind).toBe('pdf')
    if (pdf.kind === 'pdf') {
      expect(pdf.url).toBe('piframe-asset://vault/paper.pdf')
    }

    const img = readVaultFile(vaultDir, 'photo.png')
    expect(img.kind).toBe('image')
    if (img.kind === 'image') {
      expect(img.mimeType).toBe('image/png')
      expect(img.url).toBe('piframe-asset://vault/photo.png')
    }

    const vid = readVaultFile(vaultDir, 'clip.mp4')
    expect(vid.kind).toBe('video')
    if (vid.kind === 'video') {
      expect(vid.mimeType).toBe('video/mp4')
      expect(vid.url).toBe('piframe-asset://vault/clip.mp4')
    }
  })

  it('detects binary NUL bytes, excessive control chars, invalid UTF-8, and >5 MiB files, and supports readForceUtf8', () => {
    writeFileSync(path.join(vaultDir, 'with-nul.bin'), Buffer.from([0x41, 0x42, 0x00, 0x43]))
    writeFileSync(
      path.join(vaultDir, 'control-heavy.dat'),
      Buffer.from([0x01, 0x02, 0x03, 0x04, 0x41, 0x42, 0x43, 0x44])
    )
    writeFileSync(path.join(vaultDir, 'bad-utf8.txt'), Buffer.from([0x48, 0x69, 0xff, 0xfe]))
    writeFileSync(path.join(vaultDir, 'huge.txt'), Buffer.alloc(MAX_TEXT_FILE_BYTES + 1024, 0x61))

    const nulRes = readVaultFile(vaultDir, 'with-nul.bin')
    expect(nulRes.kind).toBe('binary')
    if (nulRes.kind === 'binary') expect(nulRes.reason).toBe('binary')

    const ctrlRes = readVaultFile(vaultDir, 'control-heavy.dat')
    expect(ctrlRes.kind).toBe('binary')
    if (ctrlRes.kind === 'binary') expect(ctrlRes.reason).toBe('binary')

    const utf8Res = readVaultFile(vaultDir, 'bad-utf8.txt')
    expect(utf8Res.kind).toBe('binary')
    if (utf8Res.kind === 'binary') expect(utf8Res.reason).toBe('invalid-utf8')

    const hugeRes = readVaultFile(vaultDir, 'huge.txt')
    expect(hugeRes.kind).toBe('binary')
    if (hugeRes.kind === 'binary') expect(hugeRes.reason).toBe('too-large')

    // Force UTF-8 succeeds with replacement chars and forcedUtf8: true.
    const forced = readVaultFileForceUtf8(vaultDir, 'bad-utf8.txt')
    expect(forced.kind).toBe('text')
    expect(forced.forcedUtf8).toBe(true)
    expect(forced.content).toContain('Hi')
    expect(forced.content).toContain('\uFFFD')
  })

  it('performs atomic writes with SHA-256 conflict detection and leaves no temp files behind', () => {
    const first = writeVaultFile(vaultDir, 'notes/draft.md', 'v1')
    expect(first.status).toBe('ok')
    if (first.status !== 'ok') throw new Error('expected ok')

    const second = writeVaultFile(vaultDir, 'notes/draft.md', 'v2', first.hash)
    expect(second.status).toBe('ok')
    if (second.status !== 'ok') throw new Error('expected ok')
    expect(second.hash).not.toBe(first.hash)

    // Stale expectedHash triggers conflict without modifying disk.
    const conflict = writeVaultFile(vaultDir, 'notes/draft.md', 'stale-overwrite', first.hash)
    expect(conflict.status).toBe('conflict')
    if (conflict.status === 'conflict') {
      expect(conflict.diskContent).toBe('v2')
      expect(conflict.diskHash).toBe(second.hash)
    }
    expect(readFileSync(path.join(vaultDir, 'notes/draft.md'), 'utf8')).toBe('v2')

    // No temp files remain.
    const entries = readdirSync(path.join(vaultDir, 'notes'))
    expect(entries).toEqual(['draft.md'])
  })

  it('supports createFile, createFolder, rename, move, delete, and importDropped', () => {
    const folder = createVaultFolder(vaultDir, '', 'projects', '.assets', scope)
    expect(folder.kind).toBe('folder')
    expect(folder.path).toBe('projects')

    const file = createVaultFile(vaultDir, 'projects', 'plan.md', '# Plan', '.assets', scope)
    expect(file.kind).toBe('file')
    expect(file.path).toBe('projects/plan.md')

    scope.addPath('projects/plan.md')

    const renamed = renameVaultEntry(vaultDir, 'projects/plan.md', 'roadmap.md', '.assets', scope)
    expect(renamed.node.path).toBe('projects/roadmap.md')
    expect(scope.isPathInContext('projects/roadmap.md')).toBe(true)

    createVaultFolder(vaultDir, '', 'archive', '.assets', scope)
    const moved = moveVaultEntry(vaultDir, 'projects/roadmap.md', 'archive', '.assets', scope)
    expect(moved.node.path).toBe('archive/roadmap.md')
    expect(scope.isPathInContext('archive/roadmap.md')).toBe(true)

    // Cannot move a folder into itself.
    expect(() => moveVaultEntry(vaultDir, 'archive', 'archive', '.assets', scope)).toThrow()

    // Import dropped files (with duplicate name disambiguation).
    const externalFile = path.join(outsideDir, 'roadmap.md')
    writeFileSync(externalFile, '# External', 'utf8')
    const imported = importDroppedEntries(vaultDir, 'archive', [externalFile], '.assets', scope)
    expect(imported).toHaveLength(1)
    expect(imported[0]!.path).toBe('archive/roadmap-2.md')
    expect(readFileSync(path.join(vaultDir, 'archive/roadmap-2.md'), 'utf8')).toBe('# External')

    deleteVaultEntry(vaultDir, 'archive', scope)
    expect(existsSync(path.join(vaultDir, 'archive'))).toBe(false)
    expect(scope.isPathInContext('archive/roadmap.md')).toBe(false)
  })

  it('builds a sorted vault tree hiding system/dot-assets entries and marking context accurately', () => {
    mkdirSync(path.join(vaultDir, 'zeta'), { recursive: true })
    mkdirSync(path.join(vaultDir, 'alpha'), { recursive: true })
    mkdirSync(path.join(vaultDir, '.assets'), { recursive: true })
    mkdirSync(path.join(vaultDir, 'attachments'), { recursive: true })
    mkdirSync(path.join(vaultDir, '.git'), { recursive: true })

    writeFileSync(path.join(vaultDir, '.DS_Store'), 'junk', 'utf8')
    writeFileSync(path.join(vaultDir, '.assets/hidden.png'), 'png', 'utf8')
    writeFileSync(path.join(vaultDir, 'attachments/visible.png'), 'png', 'utf8')
    writeFileSync(path.join(vaultDir, 'alpha/a.md'), '# A', 'utf8')
    writeFileSync(path.join(vaultDir, 'zeta/z.md'), '# Z', 'utf8')
    writeFileSync(path.join(vaultDir, 'b-root.md'), '# B', 'utf8')
    writeFileSync(path.join(vaultDir, 'a-root.md'), '# A', 'utf8')

    // Escaping symlink must not appear in tree.
    const outsideSecret = path.join(outsideDir, 'secret.md')
    writeFileSync(outsideSecret, 'secret', 'utf8')
    symlinkSync(outsideSecret, path.join(vaultDir, 'leak.md'))

    scope.addPath('alpha')
    scope.addPath('b-root.md')

    // Default assetsDir = '.assets' -> hidden from tree, while 'attachments' is visible.
    const tree = buildVaultTree(vaultDir, '.assets', scope)
    expect(tree.map((n) => `${n.kind}:${n.name}`)).toEqual([
      'folder:alpha',
      'folder:attachments',
      'folder:zeta',
      'file:a-root.md',
      'file:b-root.md'
    ])

    const alphaNode = tree.find((n) => n.path === 'alpha')!
    expect(alphaNode.inContext).toBe(true)
    expect(alphaNode.directInContext).toBe(true)
    expect(alphaNode.children?.[0]).toMatchObject({
      path: 'alpha/a.md',
      inContext: true,
      directInContext: false
    })

    const bRoot = tree.find((n) => n.path === 'b-root.md')!
    expect(bRoot.inContext).toBe(true)
    expect(bRoot.directInContext).toBe(true)

    const aRoot = tree.find((n) => n.path === 'a-root.md')!
    expect(aRoot.inContext).toBe(false)
    expect(aRoot.directInContext).toBe(false)

    // Custom visible assetsDir ('attachments') remains visible in tree!
    const treeWithCustomAssets = buildVaultTree(vaultDir, 'attachments', scope)
    expect(treeWithCustomAssets.some((n) => n.name === 'attachments')).toBe(true)
  })
})
