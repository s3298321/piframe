import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { VaultTreeNode } from '../src/shared/types'
import type { ScryptParams } from '../src/main/crypto'
import {
  ACTION_MAKE_FILE_PRIVATE,
  ACTION_MAKE_FILE_PUBLIC,
  ACTION_MAKE_FOLDER_PRIVATE,
  ACTION_MAKE_FOLDER_PUBLIC,
  ENC_SUFFIX,
  extractMarkdownLocalEmbeds,
  FOLDER_MARKER_FILE,
  PrivateFileLayer,
  VAULT_KEY_FILE
} from '../src/main/private-layer'
import { PIFRAME_FILE_LAYER_LOCKED_PREFIX } from '../src/main/paths'

const FAST_SCRYPT: ScryptParams = {
  N: 16_384,
  r: 8,
  p: 1,
  dkLen: 32
}

describe('PrivateFileLayer', () => {
  let vaultDir: string
  let externalDir: string
  let layer: PrivateFileLayer

  beforeEach(() => {
    vaultDir = mkdtempSync(path.join(tmpdir(), 'piframe-priv-vault-'))
    externalDir = mkdtempSync(path.join(tmpdir(), 'piframe-priv-ext-'))
    layer = new PrivateFileLayer({ kdfParams: FAST_SCRYPT })
  })

  afterEach(() => {
    layer.dispose()
    rmSync(vaultDir, { recursive: true, force: true })
    rmSync(externalDir, { recursive: true, force: true })
  })

  it('requires setup on first Make Private, then encrypts in-place and decrypts seamlessly', async () => {
    writeFileSync(path.join(vaultDir, 'secret.md'), '# My Secret\nHello world', 'utf8')

    const beforeSetup = await layer.runContextAction(vaultDir, ACTION_MAKE_FILE_PRIVATE, 'secret.md')
    expect(beforeSetup).toEqual({
      status: 'needs_auth',
      mode: 'setup',
      reason: expect.any(String)
    })

    const status = layer.setupPassword(vaultDir, 'pass1234')
    expect(status.initialized).toBe(true)
    expect(status.locked).toBe(false)
    expect(existsSync(path.join(vaultDir, VAULT_KEY_FILE))).toBe(true)

    const encResult = await layer.runContextAction(vaultDir, ACTION_MAKE_FILE_PRIVATE, 'secret.md')
    expect(encResult).toEqual({ status: 'ok' })

    // Plaintext removed, .pifenc exists on disk, and raw disk bytes do not contain plaintext
    expect(existsSync(path.join(vaultDir, 'secret.md'))).toBe(false)
    const diskBytes = readFileSync(path.join(vaultDir, `secret.md${ENC_SUFFIX}`))
    expect(diskBytes.toString('utf8')).not.toContain('My Secret')

    // Transparent read/write/conflict detection
    const read = layer.readText(vaultDir, 'secret.md')
    expect(read?.content).toBe('# My Secret\nHello world')
    expect(read?.path).toBe('secret.md')
    expect(read?.extension).toBe('md')

    const conflict = layer.writeText(vaultDir, 'secret.md', 'updated', 'wrong-hash')
    expect(conflict?.status).toBe('conflict')

    const okWrite = layer.writeText(vaultDir, 'secret.md', '# Updated Secret', read!.hash)
    expect(okWrite?.status).toBe('ok')
    expect(layer.readText(vaultDir, 'secret.md')?.content).toBe('# Updated Secret')

    // Locking blocks reads & assets; unlocking restores access
    layer.lock()
    expect(layer.getStatus(vaultDir).locked).toBe(true)
    expect(() => layer.readText(vaultDir, 'secret.md')).toThrow(PIFRAME_FILE_LAYER_LOCKED_PREFIX)
    expect(layer.readAssetBytes(vaultDir, 'secret.md')).toEqual({ status: 'locked' })

    layer.unlock(vaultDir, 'pass1234')
    expect(layer.readAssetBytes(vaultDir, 'secret.md')).toEqual({
      status: 'ok',
      bytes: expect.any(Uint8Array),
      isProtected: true
    })

    // Make Public restores plaintext and deletes .pifenc
    const pubResult = await layer.runContextAction(vaultDir, ACTION_MAKE_FILE_PUBLIC, 'secret.md')
    expect(pubResult).toEqual({ status: 'ok' })
    expect(existsSync(path.join(vaultDir, 'secret.md'))).toBe(true)
    expect(existsSync(path.join(vaultDir, `secret.md${ENC_SUFFIX}`))).toBe(false)
    expect(readFileSync(path.join(vaultDir, 'secret.md'), 'utf8')).toBe('# Updated Secret')
  })

  it('transforms tree hiding metadata, stripping .pifenc, adding lock badges, and preserving collisions', () => {
    const raw: VaultTreeNode[] = [
      { path: VAULT_KEY_FILE, name: VAULT_KEY_FILE, kind: 'file', extension: '' },
      { path: 'zeta.md', name: 'zeta.md', kind: 'file', extension: 'md' },
      {
        path: 'alpha.md.pifenc',
        name: 'alpha.md.pifenc',
        kind: 'file',
        extension: 'pifenc'
      },
      { path: 'dup.txt', name: 'dup.txt', kind: 'file', extension: 'txt' },
      {
        path: 'dup.txt.pifenc',
        name: 'dup.txt.pifenc',
        kind: 'file',
        extension: 'pifenc'
      },
      {
        path: 'journal',
        name: 'journal',
        kind: 'folder',
        extension: '',
        children: [
          {
            path: `journal/${FOLDER_MARKER_FILE}`,
            name: FOLDER_MARKER_FILE,
            kind: 'file',
            extension: ''
          },
          {
            path: 'journal/entry.md.pifenc',
            name: 'entry.md.pifenc',
            kind: 'file',
            extension: 'pifenc'
          },
          {
            path: 'journal/public-note.md',
            name: 'public-note.md',
            kind: 'file',
            extension: 'md'
          }
        ]
      }
    ]

    const transformed = layer.transformTree(vaultDir, raw)
    // Folder first, then files sorted alphabetically: alpha.md, dup.txt, dup.txt.pifenc, zeta.md
    expect(transformed.map((n) => n.name)).toEqual([
      'journal',
      'alpha.md',
      'dup.txt',
      'dup.txt.pifenc',
      'zeta.md'
    ])

    const journal = transformed[0]!
    expect(journal.badge).toBe('lock')
    expect(journal.protected).toBe(true)
    expect(journal.children?.map((c) => ({ name: c.name, badge: c.badge }))).toEqual([
      { name: 'entry.md', badge: 'lock' },
      { name: 'public-note.md', badge: undefined }
    ])

    const alpha = transformed[1]!
    expect(alpha.path).toBe('alpha.md')
    expect(alpha.extension).toBe('md')
    expect(alpha.badge).toBe('lock')
    expect(alpha.protected).toBe(true)

    // Collision preserved without hiding either file
    expect(transformed[2]!.protected).toBeUndefined()
    expect(transformed[3]!.name).toBe('dup.txt.pifenc')
    expect(transformed[3]!.protected).toBe(true)
  })

  it('encrypts folders recursively, auto-encrypts new/dropped files inside, and preserves per-file privacy on move', async () => {
    mkdirSync(path.join(vaultDir, 'personal', 'nested'), { recursive: true })
    mkdirSync(path.join(vaultDir, 'public-dir'), { recursive: true })
    writeFileSync(path.join(vaultDir, 'personal', 'a.md'), 'note A', 'utf8')
    writeFileSync(path.join(vaultDir, 'personal', 'nested', 'b.txt'), 'note B', 'utf8')
    writeFileSync(path.join(vaultDir, 'public-dir', 'open.md'), 'public note', 'utf8')

    layer.setupPassword(vaultDir, 'folder-pw')

    const res = await layer.runContextAction(vaultDir, ACTION_MAKE_FOLDER_PRIVATE, 'personal')
    expect(res).toEqual({ status: 'ok' })

    expect(existsSync(path.join(vaultDir, 'personal', FOLDER_MARKER_FILE))).toBe(true)
    expect(existsSync(path.join(vaultDir, 'personal', 'nested', FOLDER_MARKER_FILE))).toBe(true)
    expect(existsSync(path.join(vaultDir, 'personal', `a.md${ENC_SUFFIX}`))).toBe(true)
    expect(existsSync(path.join(vaultDir, 'personal', 'nested', `b.txt${ENC_SUFFIX}`))).toBe(true)

    // Creating a new file in a private folder encrypts immediately
    const created = layer.createFile(vaultDir, 'personal', 'new.md', 'brand new')
    expect(created?.path).toBe('personal/new.md')
    expect(created?.badge).toBe('lock')
    expect(existsSync(path.join(vaultDir, 'personal', 'new.md'))).toBe(false)
    expect(layer.readText(vaultDir, 'personal/new.md')?.content).toBe('brand new')

    // Dropping an external file into a private folder encrypts immediately
    const extFile = path.join(externalDir, 'dropped.txt')
    writeFileSync(extFile, 'dropped secret', 'utf8')
    const imported = layer.importDropped(vaultDir, 'personal', [extFile])
    expect(imported).toHaveLength(1)
    expect(imported![0]!.badge).toBe('lock')
    expect(layer.readText(vaultDir, 'personal/dropped.txt')?.content).toBe('dropped secret')

    // Creating a file inside a private folder while locked fails with LOCKED error
    layer.lock()
    expect(() => layer.createFile(vaultDir, 'personal', 'blocked.md', '')).toThrow(
      PIFRAME_FILE_LAYER_LOCKED_PREFIX
    )

    // Moving a private file out of a private folder works even when locked and keeps it private
    const movedOut = layer.move(vaultDir, 'personal/a.md', 'public-dir')
    expect(movedOut?.newRelPath).toBe('public-dir/a.md')
    expect(movedOut?.node.protected).toBe(true)
    expect(existsSync(path.join(vaultDir, 'public-dir', `a.md${ENC_SUFFIX}`))).toBe(true)

    // Moving a public file into a private folder falls through (returns null) so it stays public
    expect(layer.move(vaultDir, 'public-dir/open.md', 'personal')).toBeNull()

    // Renaming a private file works even when locked
    const renamed = layer.rename(vaultDir, 'public-dir/a.md', 'a-renamed.md')
    expect(renamed?.newRelPath).toBe('public-dir/a-renamed.md')
    expect(existsSync(path.join(vaultDir, 'public-dir', `a-renamed.md${ENC_SUFFIX}`))).toBe(true)

    // Make Folder Public decrypts remaining files and removes markers
    layer.unlock(vaultDir, 'folder-pw')
    const pubRes = await layer.runContextAction(vaultDir, ACTION_MAKE_FOLDER_PUBLIC, 'personal')
    expect(pubRes).toEqual({ status: 'ok' })
    expect(existsSync(path.join(vaultDir, 'personal', FOLDER_MARKER_FILE))).toBe(false)
    expect(existsSync(path.join(vaultDir, 'personal', 'nested', 'b.txt'))).toBe(true)
    expect(readFileSync(path.join(vaultDir, 'personal', 'nested', 'b.txt'), 'utf8')).toBe('note B')
  })

  it('encrypts/decrypts Markdown embedded assets and auto-encrypts new companion writes via sourceFilePath', async () => {
    mkdirSync(path.join(vaultDir, '.assets'), { recursive: true })
    mkdirSync(path.join(vaultDir, 'notes'), { recursive: true })

    writeFileSync(path.join(vaultDir, '.assets', 'img-only-a.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2]))
    writeFileSync(path.join(vaultDir, '.assets', 'shared.sketch.svg'), '<svg>shared</svg>', 'utf8')
    writeFileSync(path.join(vaultDir, 'notes', 'other.md'), '# Other note', 'utf8')
    writeFileSync(
      path.join(vaultDir, 'notes', 'a.md'),
      [
        '# Note A',
        '![Photo](../.assets/img-only-a.png)',
        '![Sketch](../.assets/shared.sketch.svg)',
        '![Remote](https://example.com/pic.png)',
        '[Sibling link](./other.md)',
        '```md',
        '![Ignored in fence](../.assets/fake.png)',
        '```'
      ].join('\n'),
      'utf8'
    )
    writeFileSync(
      path.join(vaultDir, 'notes', 'b.md'),
      '# Note B\n![Sketch](../.assets/shared.sketch.svg)\n',
      'utf8'
    )

    expect(
      extractMarkdownLocalEmbeds(readFileSync(path.join(vaultDir, 'notes', 'a.md'), 'utf8'), 'notes/a.md')
    ).toEqual(['.assets/img-only-a.png', '.assets/shared.sketch.svg'])

    layer.setupPassword(vaultDir, 'md-pass')

    // Make a.md private -> encrypts a.md AND both embedded assets, but NOT sibling other.md
    expect(await layer.runContextAction(vaultDir, ACTION_MAKE_FILE_PRIVATE, 'notes/a.md')).toEqual({
      status: 'ok'
    })
    expect(existsSync(path.join(vaultDir, 'notes', `a.md${ENC_SUFFIX}`))).toBe(true)
    expect(existsSync(path.join(vaultDir, '.assets', `img-only-a.png${ENC_SUFFIX}`))).toBe(true)
    expect(existsSync(path.join(vaultDir, '.assets', 'img-only-a.png'))).toBe(false)
    expect(existsSync(path.join(vaultDir, '.assets', `shared.sketch.svg${ENC_SUFFIX}`))).toBe(true)
    expect(existsSync(path.join(vaultDir, 'notes', 'other.md'))).toBe(true)

    // Make b.md private as well (shares shared.sketch.svg)
    expect(await layer.runContextAction(vaultDir, ACTION_MAKE_FILE_PRIVATE, 'notes/b.md')).toEqual({
      status: 'ok'
    })

    // Pasting a new image / sketch while editing private a.md encrypts into .assets immediately
    const pastedBytes = new Uint8Array([1, 2, 3, 4, 5])
    const writeImg = layer.writeBytes(vaultDir, '.assets/pasted-new.png', pastedBytes, null, {
      sourceFilePath: 'notes/a.md'
    })
    expect(writeImg?.status).toBe('ok')
    expect(existsSync(path.join(vaultDir, '.assets', 'pasted-new.png'))).toBe(false)
    expect(existsSync(path.join(vaultDir, '.assets', `pasted-new.png${ENC_SUFFIX}`))).toBe(true)
    expect(layer.readBytes(vaultDir, '.assets/pasted-new.png')?.bytes).toEqual(pastedBytes)

    const writeSketch = layer.writeText(vaultDir, '.assets/new.sketch.svg', '<svg>new</svg>', null, {
      sourceFilePath: 'notes/a.md'
    })
    expect(writeSketch?.status).toBe('ok')
    expect(existsSync(path.join(vaultDir, '.assets', `new.sketch.svg${ENC_SUFFIX}`))).toBe(true)

    // Writing from a non-private file into .assets still falls through to normal plaintext
    expect(
      layer.writeBytes(vaultDir, '.assets/public-paste.png', pastedBytes, null, {
        sourceFilePath: 'notes/other.md'
      })
    ).toBeNull()

    // Make a.md non-private -> decrypts a.md and img-only-a.png, but keeps shared.sketch.svg
    // encrypted because private b.md still references it!
    expect(await layer.runContextAction(vaultDir, ACTION_MAKE_FILE_PUBLIC, 'notes/a.md')).toEqual({
      status: 'ok'
    })
    expect(existsSync(path.join(vaultDir, 'notes', 'a.md'))).toBe(true)
    expect(existsSync(path.join(vaultDir, '.assets', 'img-only-a.png'))).toBe(true)
    expect(existsSync(path.join(vaultDir, '.assets', `img-only-a.png${ENC_SUFFIX}`))).toBe(false)
    expect(existsSync(path.join(vaultDir, '.assets', `shared.sketch.svg${ENC_SUFFIX}`))).toBe(true)
    expect(existsSync(path.join(vaultDir, '.assets', 'shared.sketch.svg'))).toBe(false)

    // Once b.md is also made non-private, shared.sketch.svg decrypts too
    expect(await layer.runContextAction(vaultDir, ACTION_MAKE_FILE_PUBLIC, 'notes/b.md')).toEqual({
      status: 'ok'
    })
    expect(existsSync(path.join(vaultDir, '.assets', 'shared.sketch.svg'))).toBe(true)
    expect(existsSync(path.join(vaultDir, '.assets', `shared.sketch.svg${ENC_SUFFIX}`))).toBe(false)
  })

  it('forbids making .pi or anything inside .pi private and passes plaintext ops through', async () => {
    mkdirSync(path.join(vaultDir, '.pi', 'piframe-extension-data'), { recursive: true })
    writeFileSync(path.join(vaultDir, '.pi', 'custom.txt'), 'internal', 'utf8')
    writeFileSync(path.join(vaultDir, '.pi', 'piframe-extension-data', 'data.json'), '{}', 'utf8')
    writeFileSync(path.join(vaultDir, 'secret.md'), '# Secret', 'utf8')
    mkdirSync(path.join(vaultDir, 'private-dir'), { recursive: true })
    writeFileSync(path.join(vaultDir, 'private-dir', 'item.md'), 'secret item', 'utf8')

    layer.setupPassword(vaultDir, 'piframe-guard-pw')

    // No context actions on .pi or any descendant
    expect(
      layer.getContextActions(vaultDir, {
        path: '.pi',
        name: '.pi',
        kind: 'folder',
        extension: '',
        children: []
      })
    ).toEqual([])
    expect(
      layer.getContextActions(vaultDir, {
        path: '.pi/custom.txt',
        name: 'custom.txt',
        kind: 'file',
        extension: 'txt'
      })
    ).toEqual([])

    // Context actions attempting to encrypt .pi or files inside it return error
    expect(await layer.runContextAction(vaultDir, ACTION_MAKE_FOLDER_PRIVATE, '.pi')).toEqual({
      status: 'error',
      message: expect.stringContaining('.pi')
    })
    expect(
      await layer.runContextAction(vaultDir, ACTION_MAKE_FOLDER_PRIVATE, '.pi/piframe-extension-data')
    ).toEqual({
      status: 'error',
      message: expect.stringContaining('.pi')
    })
    expect(
      await layer.runContextAction(vaultDir, ACTION_MAKE_FILE_PRIVATE, '.pi/custom.txt')
    ).toEqual({
      status: 'error',
      message: expect.stringContaining('.pi')
    })

    // Normal read/write/create/rename/delete inside .pi fall through (return null)
    expect(layer.readText(vaultDir, '.pi/custom.txt')).toBeNull()
    expect(layer.writeText(vaultDir, '.pi/custom.txt', 'edited')).toBeNull()
    expect(layer.createFile(vaultDir, '.pi', 'new.txt', 'hi')).toBeNull()
    expect(layer.createFolder(vaultDir, '.pi', 'sub')).toBeNull()
    expect(layer.rename(vaultDir, '.pi/custom.txt', 'renamed.txt')).toBeNull()
    expect(layer.delete(vaultDir, '.pi/custom.txt')).toBeNull()

    // Even companion writes originating from a private file cannot encrypt into .pi
    expect(await layer.runContextAction(vaultDir, ACTION_MAKE_FILE_PRIVATE, 'secret.md')).toEqual({
      status: 'ok'
    })
    expect(
      layer.writeBytes(vaultDir, '.pi/companion.png', new Uint8Array([1, 2, 3]), null, {
        sourceFilePath: 'secret.md'
      })
    ).toBeNull()

    // Moving a private file or private folder into .pi or .piframe is blocked
    mkdirSync(path.join(vaultDir, '.piframe'), { recursive: true })
    writeFileSync(path.join(vaultDir, '.piframe', 'settings.json'), '{}', 'utf8')
    expect(await layer.runContextAction(vaultDir, ACTION_MAKE_FOLDER_PRIVATE, '.piframe')).toEqual({
      status: 'error',
      message: expect.stringContaining('.piframe')
    })
    expect(
      await layer.runContextAction(vaultDir, ACTION_MAKE_FILE_PRIVATE, '.piframe/settings.json')
    ).toEqual({
      status: 'error',
      message: expect.stringContaining('.piframe')
    })
    expect(() => layer.move(vaultDir, 'secret.md', '.pi')).toThrow(/\.pi/)
    expect(() => layer.move(vaultDir, 'secret.md', '.piframe')).toThrow(/\.piframe/)
    expect(
      await layer.runContextAction(vaultDir, ACTION_MAKE_FOLDER_PRIVATE, 'private-dir')
    ).toEqual({ status: 'ok' })
    expect(() => layer.move(vaultDir, 'private-dir', '.pi')).toThrow(/\.pi/)
    expect(() => layer.move(vaultDir, 'private-dir', '.piframe')).toThrow(/\.piframe/)
  })

  it('supports extension-data private file lifecycle (encrypt, read, write, rename, decrypt, delete) while blocking non-extension-data paths', () => {
    layer.setupPassword(vaultDir, 'secret-pass')

    const rel = '.pi/piframe-extension-data/piframe-organizer/tacticals/Build--t1.json'
    const abs = path.join(vaultDir, rel)
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, JSON.stringify({ id: 't1', secret: 'alpha' }), 'utf8')

    // Reject paths outside extension-data directories
    expect(() => layer.makeExtensionDataFilePrivate(vaultDir, '.pi/settings.json')).toThrow(
      /extension-data/i
    )
    expect(() => layer.makeExtensionDataFilePrivate(vaultDir, 'plain-note.md')).toThrow(
      /extension-data/i
    )
    expect(() =>
      layer.writeExtensionDataPrivateText(vaultDir, '.piframe/settings.json', '{}')
    ).toThrow(/extension-data/i)

    // Make private: plaintext replaced with .pifenc
    const { encryptedRelPath } = layer.makeExtensionDataFilePrivate(vaultDir, rel)
    expect(encryptedRelPath).toBe(`${rel}${ENC_SUFFIX}`)
    expect(existsSync(abs)).toBe(false)
    expect(existsSync(`${abs}${ENC_SUFFIX}`)).toBe(true)
    expect(readFileSync(`${abs}${ENC_SUFFIX}`, 'utf8')).not.toContain('alpha')
    expect(layer.isExtensionDataFilePrivate(vaultDir, rel)).toBe(true)

    // Read & overwrite private text in memory
    expect(JSON.parse(layer.readExtensionDataPrivateText(vaultDir, rel))).toEqual({
      id: 't1',
      secret: 'alpha'
    })
    layer.writeExtensionDataPrivateText(vaultDir, rel, JSON.stringify({ id: 't1', secret: 'beta' }))
    expect(JSON.parse(layer.readExtensionDataPrivateText(vaultDir, rel))).toEqual({
      id: 't1',
      secret: 'beta'
    })

    // Rename private file
    const renamedRel = '.pi/piframe-extension-data/piframe-organizer/tacticals/Ship--t1.json'
    layer.renameExtensionDataPrivateFile(vaultDir, rel, renamedRel)
    expect(existsSync(`${abs}${ENC_SUFFIX}`)).toBe(false)
    expect(existsSync(path.join(vaultDir, `${renamedRel}${ENC_SUFFIX}`))).toBe(true)

    // Locked vault refuses read/write/rename/public/delete
    layer.lock()
    expect(() => layer.readExtensionDataPrivateText(vaultDir, renamedRel)).toThrow(
      /PIFRAME_FILE_LAYER_LOCKED/
    )
    expect(() => layer.writeExtensionDataPrivateText(vaultDir, renamedRel, '{}')).toThrow(
      /PIFRAME_FILE_LAYER_LOCKED/
    )
    expect(() => layer.deleteExtensionDataPrivateFile(vaultDir, renamedRel)).toThrow(
      /PIFRAME_FILE_LAYER_LOCKED/
    )
    expect(layer.isExtensionDataFilePrivate(vaultDir, renamedRel)).toBe(true)

    // Unlock -> make public -> verify plaintext restored
    layer.unlock(vaultDir, 'secret-pass')
    layer.makeExtensionDataFilePublic(vaultDir, renamedRel)
    expect(existsSync(path.join(vaultDir, `${renamedRel}${ENC_SUFFIX}`))).toBe(false)
    expect(JSON.parse(readFileSync(path.join(vaultDir, renamedRel), 'utf8'))).toEqual({
      id: 't1',
      secret: 'beta'
    })

    // Write fresh private file and delete it
    const tempRel = '.piframe/extension-data/demo/item.json'
    layer.writeExtensionDataPrivateText(vaultDir, tempRel, '{"ok":true}')
    expect(layer.deleteExtensionDataPrivateFile(vaultDir, tempRel)).toEqual({ deleted: true })
    expect(existsSync(path.join(vaultDir, `${tempRel}${ENC_SUFFIX}`))).toBe(false)
  })

  it('preserves file and updates on-disk capitalization on case-only extension-data private renames', () => {
    layer.setupPassword(vaultDir, 'case-pass')

    const oldRel = '.pi/piframe-extension-data/piframe-organizer/tacticals/Weekly Review--t1.json'
    const newRel = '.pi/piframe-extension-data/piframe-organizer/tacticals/Weekly review--t1.json'
    layer.writeExtensionDataPrivateText(vaultDir, oldRel, JSON.stringify({ title: 'Weekly Review' }))

    layer.renameExtensionDataPrivateFile(vaultDir, oldRel, newRel)

    const dir = path.join(vaultDir, '.pi/piframe-extension-data/piframe-organizer/tacticals')
    expect(readdirSync(dir)).toEqual([`Weekly review--t1.json${ENC_SUFFIX}`])
    expect(JSON.parse(layer.readExtensionDataPrivateText(vaultDir, newRel))).toEqual({
      title: 'Weekly Review'
    })
  })

  it('rejects symlinks inside extension-data that target other vault locations outside the intended extension-data root', () => {
    layer.setupPassword(vaultDir, 'containment-pass')

    // Create a normal vault directory & file outside extension-data
    const notesDir = path.join(vaultDir, 'notes')
    mkdirSync(notesDir, { recursive: true })
    const secretNote = path.join(notesDir, 'keep-plain.md')
    writeFileSync(secretNote, 'do-not-touch', 'utf8')

    // Case 1: extension-data/<extId> itself is a symlink pointing to <vault>/notes (inside vault, outside ext-data)
    const extDataParent = path.join(vaultDir, '.pi', 'piframe-extension-data')
    mkdirSync(extDataParent, { recursive: true })
    symlinkSync(notesDir, path.join(extDataParent, 'linked-ext'))
    expect(() =>
      layer.writeExtensionDataPrivateText(
        vaultDir,
        '.pi/piframe-extension-data/linked-ext/new-file.json',
        '{}'
      )
    ).toThrow(/symlink|extension-data/i)
    expect(() =>
      layer.makeExtensionDataFilePrivate(
        vaultDir,
        '.pi/piframe-extension-data/linked-ext/keep-plain.md'
      )
    ).toThrow(/symlink|extension-data/i)

    // Case 2: nested subdirectory inside a real ext-data root is a symlink to <vault>/notes
    const realExtDir = path.join(extDataParent, 'piframe-organizer')
    mkdirSync(realExtDir, { recursive: true })
    symlinkSync(notesDir, path.join(realExtDir, 'tacticals'))
    expect(() =>
      layer.writeExtensionDataPrivateText(
        vaultDir,
        '.pi/piframe-extension-data/piframe-organizer/tacticals/new.json',
        '{}'
      )
    ).toThrow(/escapes extension-data root/i)
    expect(() =>
      layer.makeExtensionDataFilePrivate(
        vaultDir,
        '.pi/piframe-extension-data/piframe-organizer/tacticals/keep-plain.md'
      )
    ).toThrow(/escapes extension-data root/i)

    // Case 3: direct file symlink inside a real subdirectory pointing to <vault>/notes/keep-plain.md
    const realGoalsDir = path.join(realExtDir, 'goals')
    mkdirSync(realGoalsDir, { recursive: true })
    symlinkSync(secretNote, path.join(realGoalsDir, 'Goal--g1.json'))
    expect(() =>
      layer.makeExtensionDataFilePrivate(
        vaultDir,
        '.pi/piframe-extension-data/piframe-organizer/goals/Goal--g1.json'
      )
    ).toThrow(/escapes extension-data root/i)

    // Original vault file must remain completely untouched
    expect(readFileSync(secretNote, 'utf8')).toBe('do-not-touch')
    expect(existsSync(`${secretNote}${ENC_SUFFIX}`)).toBe(false)
  })
})
