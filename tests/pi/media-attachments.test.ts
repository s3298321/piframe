import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ChatMediaStore,
  cleanupAllAttachments,
  cleanupChatMediaStagingDir,
  cleanupSessionAttachments,
  discardChatMedia,
  getAllAttachmentStats,
  getChatAttachmentsRootDir,
  getSessionAttachmentStats,
  MAX_CHAT_FILE_BYTES,
  MAX_CHAT_IMAGE_BYTES,
  readChatImageContents,
  resolveRevealableAttachmentPath,
  sanitizeAttachmentFileName,
  stageChatMediaEntries,
  stageProjectChatMedia
} from '../../src/main/pi/media-attachments'
import { createPiframeAssetHandler, peekChatMediaStagingDir } from '../../src/main/project'

const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53
])

describe('pi/media-attachments (images + general file attachments)', () => {
  let projectDir: string
  let externalDir: string
  let piframeHomeDir: string

  beforeEach(() => {
    cleanupChatMediaStagingDir()
    projectDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-media-project-'))
    externalDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-media-ext-'))
    piframeHomeDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-media-home-'))
  })

  afterEach(() => {
    cleanupChatMediaStagingDir()
    rmSync(projectDir, { recursive: true, force: true })
    rmSync(externalDir, { recursive: true, force: true })
    rmSync(piframeHomeDir, { recursive: true, force: true })
  })

  it('creates a per-process 0700 mkdtemp staging dir lazily, serves images via piframe-asset://chat-media, encodes base64, and cleans up on quit', async () => {
    expect(peekChatMediaStagingDir()).toBeNull()

    const staged = stageChatMediaEntries([
      { name: 'shot.png', mimeType: 'image/png', bytes: TINY_PNG }
    ])
    expect(staged.rejected).toEqual([])
    expect(staged.attachments).toHaveLength(1)

    const stagingDir = peekChatMediaStagingDir()!
    expect(stagingDir).not.toBeNull()
    expect(path.basename(stagingDir).startsWith('piframe-chat-media-')).toBe(true)
    if (process.platform !== 'win32') {
      expect(statSync(stagingDir).mode & 0o777).toBe(0o700)
    }

    const att = staged.attachments[0]!
    expect(att.kind).toBe('image')
    expect(att.mimeType).toBe('image/png')
    expect(att.url).toBe(`piframe-asset://chat-media/${att.storageName}`)
    const diskPath = path.join(stagingDir, att.storageName)
    expect(existsSync(diskPath)).toBe(true)
    expect(existsSync(path.join(projectDir, '.piframe'))).toBe(false)

    // Protocol handler shares the same per-process staging directory
    const handler = createPiframeAssetHandler(() => projectDir)
    const res = await handler(new Request(att.url))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await res.arrayBuffer()).equals(TINY_PNG)).toBe(true)

    const encoded = readChatImageContents([att])
    expect(encoded).toEqual([
      {
        type: 'image',
        data: TINY_PNG.toString('base64'),
        mimeType: 'image/png'
      }
    ])

    discardChatMedia(att.storageName)
    expect(existsSync(diskPath)).toBe(false)

    cleanupChatMediaStagingDir()
    expect(existsSync(stagingDir)).toBe(false)
    expect(peekChatMediaStagingDir()).toBeNull()
  })

  it('stages external non-image files (including special/Unicode names and 0-byte files) into files/<id>/<name> and blocks piframe-asset://chat-media serving', async () => {
    const res = stageChatMediaEntries([
      { name: 'Q4 Report (final): v2.pdf', mimeType: 'application/pdf', bytes: Buffer.from('%PDF-1.4') },
      { name: '日本語 file.csv', mimeType: 'text/csv', bytes: Buffer.from('a,b\n1,2\n') },
      { name: 'empty.txt', mimeType: 'text/plain', bytes: new Uint8Array(0) }
    ])

    expect(res.rejected).toEqual([])
    expect(res.attachments).toHaveLength(3)

    const stagingDir = peekChatMediaStagingDir()!
    for (const att of res.attachments) {
      expect(att.kind).toBe('file')
      expect(att.source).toBe('staged')
      expect(att.url).toBe('')
      expect(att.storageName.startsWith(`${att.id}/`)).toBe(true)
      const draftPath = path.join(stagingDir, 'files', att.storageName)
      expect(existsSync(draftPath)).toBe(true)
    }

    expect(res.attachments[0]?.name).toBe('Q4 Report (final): v2.pdf')
    expect(res.attachments[1]?.name).toBe('日本語 file.csv')
    expect(res.attachments[2]?.name).toBe('empty.txt')
    expect(res.attachments[2]?.size).toBe(0)

    // Staged non-image draft files must NEVER be served over piframe-asset://chat-media/
    const handler = createPiframeAssetHandler(() => projectDir)
    const blocked = await handler(
      new Request(`piframe-asset://chat-media/files/${encodeURIComponent(res.attachments[0]!.storageName)}`)
    )
    expect(blocked.status).toBe(403)

    // Discarding a staged file draft deletes its files/<id> directory
    const firstDir = path.join(stagingDir, 'files', res.attachments[0]!.id)
    discardChatMedia(res.attachments[0]!.storageName)
    expect(existsSync(firstDir)).toBe(false)
  })

  it('rejects folders, oversized images, and oversized external files', () => {
    const subDir = path.join(externalDir, 'some-folder')
    mkdirSync(subDir)
    const hugeFile = path.join(externalDir, 'huge.bin')
    writeFileSync(hugeFile, '')
    truncateSync(hugeFile, MAX_CHAT_FILE_BYTES + 1)

    const folderRes = stageChatMediaEntries([{ name: 'some-folder', sourcePath: subDir }])
    expect(folderRes.attachments).toEqual([])
    expect(folderRes.rejected).toEqual([{ name: 'some-folder', reason: 'Folders cannot be attached.' }])

    const hugeFileRes = stageChatMediaEntries([{ name: 'huge.bin', sourcePath: hugeFile }])
    expect(hugeFileRes.attachments).toEqual([])
    expect(hugeFileRes.rejected[0]?.reason).toContain('exceeds maximum size')

    const oversizedImg = stageChatMediaEntries([
      { name: 'huge.png', mimeType: 'image/png', bytes: new Uint8Array(MAX_CHAT_IMAGE_BYTES + 1) }
    ])
    expect(oversizedImg.attachments).toEqual([])
    expect(oversizedImg.rejected[0]?.reason).toContain('exceeds maximum size')
  })

  it('references project non-image files in place (without copying) while keeping project images base64-staged, and rejects protected project files', () => {
    mkdirSync(path.join(projectDir, 'imgs'), { recursive: true })
    mkdirSync(path.join(projectDir, 'docs'), { recursive: true })
    writeFileSync(path.join(projectDir, 'imgs/pic.png'), TINY_PNG)
    writeFileSync(path.join(projectDir, 'docs/spec.md'), '# Spec\n')
    writeFileSync(path.join(projectDir, 'docs/secret.pdf'), '%PDF-secret')

    const isProtected = (rel: string) => rel === 'docs/secret.pdf'

    // Project image still goes through ephemeral image staging
    const imgRes = stageProjectChatMedia(projectDir, 'imgs/pic.png', { isProtectedProjectPath: isProtected })
    expect(imgRes.rejected).toEqual([])
    expect(imgRes.attachments).toHaveLength(1)
    expect(imgRes.attachments[0]?.kind).toBe('image')

    // Project non-image via stageProjectChatMedia: referenced in place, no copy
    const docRes = stageProjectChatMedia(projectDir, 'docs/spec.md', { isProtectedProjectPath: isProtected })
    expect(docRes.rejected).toEqual([])
    expect(docRes.attachments).toHaveLength(1)
    expect(docRes.attachments[0]).toMatchObject({
      kind: 'file',
      source: 'project',
      name: 'spec.md',
      filePath: 'docs/spec.md',
      storageName: '',
      url: ''
    })

    // Project non-image dropped/picked via OS sourcePath: also detected as project file, no copy
    const osDropProjectRes = stageChatMediaEntries(
      [{ name: 'spec.md', sourcePath: path.join(projectDir, 'docs/spec.md') }],
      { projectPath: projectDir, isProtectedProjectPath: isProtected }
    )
    expect(osDropProjectRes.rejected).toEqual([])
    expect(osDropProjectRes.attachments[0]).toMatchObject({
      kind: 'file',
      source: 'project',
      filePath: 'docs/spec.md',
      storageName: ''
    })
    expect(existsSync(path.join(projectDir, '.piframe'))).toBe(false)

    // Protected project file rejected via both project drag and OS drop
    const protProject = stageProjectChatMedia(projectDir, 'docs/secret.pdf', { isProtectedProjectPath: isProtected })
    expect(protProject.attachments).toEqual([])
    expect(protProject.rejected[0]?.reason).toBe('Protected files cannot be attached directly to chat.')

    const protOs = stageChatMediaEntries(
      [{ name: 'secret.pdf', sourcePath: path.join(projectDir, 'docs/secret.pdf') }],
      { projectPath: projectDir, isProtectedProjectPath: isProtected }
    )
    expect(protOs.attachments).toEqual([])
    expect(protOs.rejected[0]?.reason).toBe('Protected files cannot be attached directly to chat.')
  })

  it('commits duplicate-basename files into isolated <sessionId>/<attId>/<name> dirs, finalizes drafts, and rolls back cleanly on send failure', () => {
    const store = new ChatMediaStore(undefined, undefined, piframeHomeDir)
    const stagedA = store.stage([{ name: 'report.pdf', bytes: Buffer.from('PDF-A') }])
    const stagedB = store.stage([{ name: 'report.pdf', bytes: Buffer.from('PDF-B') }])
    const attA = stagedA.attachments[0]!
    const attB = stagedB.attachments[0]!

    // First test rollback: committed dirs removed, drafts remain intact for retry
    const firstAttempt = store.commitFiles('session_1', [attA, attB])
    expect(firstAttempt.files).toHaveLength(2)
    expect(firstAttempt.files[0]!.path).not.toBe(firstAttempt.files[1]!.path)
    expect(path.basename(firstAttempt.files[0]!.path)).toBe('report.pdf')
    expect(path.basename(firstAttempt.files[1]!.path)).toBe('report.pdf')
    expect(existsSync(firstAttempt.files[0]!.path)).toBe(true)
    expect(existsSync(firstAttempt.files[1]!.path)).toBe(true)

    firstAttempt.rollback()
    expect(existsSync(firstAttempt.files[0]!.path)).toBe(false)
    expect(existsSync(firstAttempt.files[1]!.path)).toBe(false)

    // Retry succeeds because drafts are still intact
    const secondAttempt = store.commitFiles('session_1', [attA, attB])
    expect(readFileSync(secondAttempt.files[0]!.path, 'utf8')).toBe('PDF-A')
    expect(readFileSync(secondAttempt.files[1]!.path, 'utf8')).toBe('PDF-B')

    if (process.platform !== 'win32') {
      const rootDir = getChatAttachmentsRootDir(piframeHomeDir)
      expect(statSync(rootDir).mode & 0o777).toBe(0o700)
    }

    const stagingDir = peekChatMediaStagingDir()!
    secondAttempt.finalize()
    expect(existsSync(path.join(stagingDir, 'files', attA.id))).toBe(false)
    expect(existsSync(path.join(stagingDir, 'files', attB.id))).toBe(false)
    expect(existsSync(secondAttempt.files[0]!.path)).toBe(true)
    expect(existsSync(secondAttempt.files[1]!.path)).toBe(true)
  })

  it('tracks per-session and global attachment stats, cleans up accurately, and blocks traversal/symlink escapes', () => {
    const store = new ChatMediaStore(undefined, undefined, piframeHomeDir)
    const a = store.stage([{ name: 'one.txt', bytes: Buffer.from('12345') }]).attachments[0]!
    const b = store.stage([{ name: 'two.txt', bytes: Buffer.from('1234567890') }]).attachments[0]!
    const c = store.stage([{ name: 'three.txt', bytes: Buffer.from('abc') }]).attachments[0]!

    const p1 = store.commitFiles('sess-A', [a, b])
    p1.finalize()
    const p2 = store.commitFiles('sess-B', [c])
    p2.finalize()

    expect(getSessionAttachmentStats('sess-A', piframeHomeDir)).toEqual({
      fileCount: 2,
      totalBytes: 15,
      sessionCount: 1
    })
    expect(getAllAttachmentStats(piframeHomeDir)).toEqual({
      fileCount: 3,
      totalBytes: 18,
      sessionCount: 2
    })

    // Valid reveal path returns canonical realpath
    const revealOk = resolveRevealableAttachmentPath(p1.files[0]!.path, piframeHomeDir)
    expect(revealOk).not.toBeNull()
    expect(path.basename(revealOk!)).toBe('one.txt')

    // Traversal / outside-root / symlink escape checks
    expect(resolveRevealableAttachmentPath('/etc/passwd', piframeHomeDir)).toBeNull()
    const outsideFile = path.join(externalDir, 'outside.txt')
    writeFileSync(outsideFile, 'secret')
    const escapeLink = path.join(getChatAttachmentsRootDir(piframeHomeDir), 'sess-A', 'escape.txt')
    symlinkSync(outsideFile, escapeLink)
    expect(resolveRevealableAttachmentPath(escapeLink, piframeHomeDir)).toBeNull()
    rmSync(escapeLink, { force: true })

    // Invalid sessionId / storageName traversal does not touch sibling folders
    expect(cleanupSessionAttachments('../outside', piframeHomeDir)).toEqual({
      removedFiles: 0,
      freedBytes: 0,
      removedSessions: 0
    })
    discardChatMedia('../../etc/passwd')
    expect(existsSync(outsideFile)).toBe(true)

    // Clean up sess-A only
    expect(cleanupSessionAttachments('sess-A', piframeHomeDir)).toEqual({
      removedFiles: 2,
      freedBytes: 15,
      removedSessions: 1
    })
    expect(getSessionAttachmentStats('sess-A', piframeHomeDir)).toEqual({
      fileCount: 0,
      totalBytes: 0,
      sessionCount: 0
    })
    expect(getAllAttachmentStats(piframeHomeDir)).toEqual({
      fileCount: 1,
      totalBytes: 3,
      sessionCount: 1
    })

    // Clean up all remaining sessions
    expect(cleanupAllAttachments(piframeHomeDir)).toEqual({
      removedFiles: 1,
      freedBytes: 3,
      removedSessions: 1
    })
    expect(getAllAttachmentStats(piframeHomeDir)).toEqual({
      fileCount: 0,
      totalBytes: 0,
      sessionCount: 0
    })
  })

  it('sanitizes unsafe filenames while keeping readable extensions', () => {
    expect(sanitizeAttachmentFileName('../foo/bar\x00baz.txt')).toBe('barbaz.txt')
    expect(sanitizeAttachmentFileName('..')).toBe('file')
    expect(sanitizeAttachmentFileName('   ')).toBe('file')
    expect(sanitizeAttachmentFileName('Q4 Report (final): v2.pdf')).toBe('Q4 Report (final): v2.pdf')
  })

  it('commitFiles normalizes project paths and re-checks protection against realpath-resolved symlinks', () => {
    mkdirSync(path.join(projectDir, 'docs'), { recursive: true })
    const specPath = path.join(projectDir, 'docs/spec.md')
    const secretBacking = path.join(projectDir, 'docs/secret.pdf.enc')
    const aliasLink = path.join(projectDir, 'docs/alias.pdf')
    writeFileSync(specPath, '# Spec\n')
    writeFileSync(secretBacking, 'ciphertext')
    symlinkSync(secretBacking, aliasLink)

    const store = new ChatMediaStore(undefined, undefined, piframeHomeDir)
    const isProtected = (rel: string) => rel === 'docs/secret.pdf.enc'

    // Unnormalized project path is normalized in committed output
    const ok = store.commitFiles(
      'sess-norm',
      [
        {
          id: 'v1',
          kind: 'file',
          source: 'project',
          name: 'spec.md',
          mimeType: '',
          size: 7,
          filePath: './docs//spec.md',
          storageName: '',
          url: ''
        }
      ],
      { projectPath: projectDir, isProtectedProjectPath: isProtected }
    )
    expect(ok.files[0]?.path).toBe('docs/spec.md')

    // In-project symlink pointing to a protected backing file is rejected on commit
    expect(() =>
      store.commitFiles(
        'sess-symlink',
        [
          {
            id: 'v2',
            kind: 'file',
            source: 'project',
            name: 'alias.pdf',
            mimeType: '',
            size: 10,
            filePath: 'docs/alias.pdf',
            storageName: '',
            url: ''
          }
        ],
        { projectPath: projectDir, isProtectedProjectPath: isProtected }
      )
    ).toThrow('Protected files cannot be attached directly to chat.')
  })
})
