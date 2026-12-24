import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  cleanupChatMediaStagingDir,
  discardChatMedia,
  MAX_CHAT_IMAGE_BYTES,
  readChatImageContents,
  stageChatMediaEntries,
  stageVaultChatMedia
} from '../../src/main/pi/media-attachments'
import { createPiframeAssetHandler, peekChatMediaStagingDir } from '../../src/main/vault'

const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53
])

describe('pi/media-attachments (per-process temp staging — G1–G4)', () => {
  let vaultDir: string

  beforeEach(() => {
    cleanupChatMediaStagingDir()
    vaultDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-media-vault-'))
  })

  afterEach(() => {
    cleanupChatMediaStagingDir()
    rmSync(vaultDir, { recursive: true, force: true })
  })

  it('creates a per-process 0700 mkdtemp staging dir lazily, serves via piframe-asset://chat-media, encodes base64, and cleans up on quit', async () => {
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
    expect(existsSync(path.join(vaultDir, '.piframe'))).toBe(false)

    // Protocol handler shares the same per-process staging directory
    const handler = createPiframeAssetHandler(() => vaultDir)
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

  it('stages vault images and rejects non-image / oversized files', () => {
    mkdirSync(path.join(vaultDir, 'imgs'), { recursive: true })
    writeFileSync(path.join(vaultDir, 'imgs/pic.png'), TINY_PNG)
    writeFileSync(path.join(vaultDir, 'imgs/clip.mp4'), Buffer.from('not-an-image'))

    const okRes = stageVaultChatMedia(vaultDir, 'imgs/pic.png')
    expect(okRes.attachments).toHaveLength(1)
    expect(okRes.rejected).toEqual([])
    expect(existsSync(path.join(vaultDir, '.piframe'))).toBe(false)

    const rejectedVideo = stageVaultChatMedia(vaultDir, 'imgs/clip.mp4')
    expect(rejectedVideo.attachments).toEqual([])
    expect(rejectedVideo.rejected).toHaveLength(1)

    const oversized = stageChatMediaEntries([
      { name: 'huge.png', mimeType: 'image/png', bytes: new Uint8Array(MAX_CHAT_IMAGE_BYTES + 1) }
    ])
    expect(oversized.attachments).toEqual([])
    expect(oversized.rejected[0]?.reason).toContain('exceeds maximum size')
  })
})
