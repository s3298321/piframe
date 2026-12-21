import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  discardChatMedia,
  MAX_CHAT_IMAGE_BYTES,
  readChatImageContents,
  stageChatMediaEntries,
  stageVaultChatMedia
} from '../../src/main/pi/media-attachments'

const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53
])

describe('pi/media-attachments (image-only RPC staging)', () => {
  let vaultDir: string

  beforeEach(() => {
    vaultDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-media-'))
  })

  afterEach(() => {
    rmSync(vaultDir, { recursive: true, force: true })
  })

  it('stages PNG bytes into .piframe/chat-media, encodes base64 ImageContent, and discards cleanly', () => {
    const staged = stageChatMediaEntries(vaultDir, [
      { name: 'shot.png', mimeType: 'image/png', bytes: TINY_PNG }
    ])
    expect(staged.rejected).toEqual([])
    expect(staged.attachments).toHaveLength(1)

    const att = staged.attachments[0]!
    expect(att.kind).toBe('image')
    expect(att.mimeType).toBe('image/png')
    expect(att.url).toBe(`piframe-asset://chat-media/${att.storageName}`)
    const diskPath = path.join(vaultDir, '.piframe', 'chat-media', att.storageName)
    expect(existsSync(diskPath)).toBe(true)

    const encoded = readChatImageContents(vaultDir, [att])
    expect(encoded).toEqual([
      {
        type: 'image',
        data: TINY_PNG.toString('base64'),
        mimeType: 'image/png'
      }
    ])

    discardChatMedia(vaultDir, att.storageName)
    expect(existsSync(diskPath)).toBe(false)
  })

  it('stages vault images and rejects non-image / oversized files', () => {
    mkdirSync(path.join(vaultDir, 'imgs'), { recursive: true })
    writeFileSync(path.join(vaultDir, 'imgs/pic.png'), TINY_PNG)
    writeFileSync(path.join(vaultDir, 'imgs/clip.mp4'), Buffer.from('not-an-image'))

    const okRes = stageVaultChatMedia(vaultDir, 'imgs/pic.png')
    expect(okRes.attachments).toHaveLength(1)
    expect(okRes.rejected).toEqual([])

    const rejectedVideo = stageVaultChatMedia(vaultDir, 'imgs/clip.mp4')
    expect(rejectedVideo.attachments).toEqual([])
    expect(rejectedVideo.rejected).toHaveLength(1)

    const oversized = stageChatMediaEntries(vaultDir, [
      { name: 'huge.png', mimeType: 'image/png', bytes: new Uint8Array(MAX_CHAT_IMAGE_BYTES + 1) }
    ])
    expect(oversized.attachments).toEqual([])
    expect(oversized.rejected[0]?.reason).toContain('exceeds maximum size')
  })
})
