import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { crc32 as zlibCrc32, deflateRawSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { COURSE_POLICY } from '../src/core/import'
import { extractArchiveBuffer, extractArchiveFile } from '../src/main/unzip'

interface SyntheticZipEntry {
  name: string
  data: Uint8Array
  method?: 0 | 8
  flags?: number
  externalAttrs?: number
  crcOverride?: number
  uncompressedSizeOverride?: number
  dataDescriptor?: boolean
  zip64?: boolean
}

function buildSyntheticZip(entries: SyntheticZipEntry[], opts?: { comment?: string; zip64Eocd?: boolean }): Buffer {
  const localParts: Buffer[] = []
  const cdParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const method = entry.method ?? 8
    const raw = Buffer.from(entry.data)
    const compressed = method === 8 ? deflateRawSync(raw) : raw
    const crc = entry.crcOverride ?? (zlibCrc32(raw) >>> 0)
    const declaredUncompressed = entry.uncompressedSizeOverride ?? raw.byteLength
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const baseFlags = (entry.flags ?? 0x0800) | (entry.dataDescriptor ? 0x0008 : 0)

    const lfh = Buffer.alloc(30)
    lfh.writeUInt32LE(0x04034b50, 0)
    lfh.writeUInt16LE(entry.zip64 ? 45 : 20, 4)
    lfh.writeUInt16LE(baseFlags, 6)
    lfh.writeUInt16LE(method, 8)
    lfh.writeUInt32LE(entry.dataDescriptor ? 0 : crc, 14)
    lfh.writeUInt32LE(entry.dataDescriptor ? 0 : compressed.byteLength, 18)
    lfh.writeUInt32LE(entry.dataDescriptor ? 0 : declaredUncompressed, 22)
    lfh.writeUInt16LE(nameBuf.byteLength, 26)
    lfh.writeUInt16LE(0, 28)

    localParts.push(lfh, nameBuf, compressed)
    let ddLen = 0
    if (entry.dataDescriptor) {
      const dd = Buffer.alloc(16)
      dd.writeUInt32LE(0x08074b50, 0)
      dd.writeUInt32LE(crc, 4)
      dd.writeUInt32LE(compressed.byteLength, 8)
      dd.writeUInt32LE(declaredUncompressed, 12)
      localParts.push(dd)
      ddLen = 16
    }

    let cdExtra = Buffer.alloc(0)
    let cdUncompressedField = declaredUncompressed
    let cdCompressedField = compressed.byteLength
    let cdOffsetField = offset
    if (entry.zip64) {
      cdExtra = Buffer.alloc(28)
      cdExtra.writeUInt16LE(0x0001, 0)
      cdExtra.writeUInt16LE(24, 2)
      cdExtra.writeBigUInt64LE(BigInt(declaredUncompressed), 4)
      cdExtra.writeBigUInt64LE(BigInt(compressed.byteLength), 12)
      cdExtra.writeBigUInt64LE(BigInt(offset), 20)
      cdUncompressedField = 0xffffffff
      cdCompressedField = 0xffffffff
      cdOffsetField = 0xffffffff
    }

    const cdh = Buffer.alloc(46)
    cdh.writeUInt32LE(0x02014b50, 0)
    cdh.writeUInt16LE((3 << 8) | (entry.zip64 ? 45 : 20), 4)
    cdh.writeUInt16LE(entry.zip64 ? 45 : 20, 6)
    cdh.writeUInt16LE(baseFlags, 8)
    cdh.writeUInt16LE(method, 10)
    cdh.writeUInt32LE(crc, 16)
    cdh.writeUInt32LE(cdCompressedField, 20)
    cdh.writeUInt32LE(cdUncompressedField, 24)
    cdh.writeUInt16LE(nameBuf.byteLength, 28)
    cdh.writeUInt16LE(cdExtra.byteLength, 30)
    cdh.writeUInt16LE(0, 32)
    cdh.writeUInt32LE(entry.externalAttrs ?? ((0o100644 << 16) >>> 0), 38)
    cdh.writeUInt32LE(cdOffsetField, 42)

    cdParts.push(cdh, nameBuf, cdExtra)
    offset += 30 + nameBuf.byteLength + compressed.byteLength + ddLen
  }

  const cdBuf = Buffer.concat(cdParts)
  const parts: Buffer[] = [...localParts, cdBuf]
  const commentBuf = Buffer.from(opts?.comment ?? '', 'utf8')

  if (opts?.zip64Eocd) {
    const z64EocdOffset = offset + cdBuf.byteLength
    const z64Eocd = Buffer.alloc(56)
    z64Eocd.writeUInt32LE(0x06064b50, 0)
    z64Eocd.writeBigUInt64LE(44n, 4)
    z64Eocd.writeUInt16LE(45, 12)
    z64Eocd.writeUInt16LE(45, 14)
    z64Eocd.writeUInt32LE(0, 16)
    z64Eocd.writeUInt32LE(0, 20)
    z64Eocd.writeBigUInt64LE(BigInt(entries.length), 24)
    z64Eocd.writeBigUInt64LE(BigInt(entries.length), 32)
    z64Eocd.writeBigUInt64LE(BigInt(cdBuf.byteLength), 40)
    z64Eocd.writeBigUInt64LE(BigInt(offset), 48)

    const locator = Buffer.alloc(20)
    locator.writeUInt32LE(0x07064b50, 0)
    locator.writeUInt32LE(0, 4)
    locator.writeBigUInt64LE(BigInt(z64EocdOffset), 8)
    locator.writeUInt32LE(1, 16)

    const eocd = Buffer.alloc(22)
    eocd.writeUInt32LE(0x06054b50, 0)
    eocd.writeUInt16LE(0xffff, 8)
    eocd.writeUInt16LE(0xffff, 10)
    eocd.writeUInt32LE(0xffffffff, 12)
    eocd.writeUInt32LE(0xffffffff, 16)
    eocd.writeUInt16LE(commentBuf.byteLength, 20)

    parts.push(z64Eocd, locator, eocd, commentBuf)
  } else {
    const eocd = Buffer.alloc(22)
    eocd.writeUInt32LE(0x06054b50, 0)
    eocd.writeUInt16LE(entries.length, 8)
    eocd.writeUInt16LE(entries.length, 10)
    eocd.writeUInt32LE(cdBuf.byteLength, 12)
    eocd.writeUInt32LE(offset, 16)
    eocd.writeUInt16LE(commentBuf.byteLength, 20)
    parts.push(eocd, commentBuf)
  }

  return Buffer.concat(parts)
}

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'piframe-oc-unzip-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('streaming zero-dep ZIP extractor (piframe-opencourse)', () => {
  it('extracts Deflate, Store, empty, UTF-8, data-descriptor, and Finder-wrapped archives from buffer and file', async () => {
    const archive = buildSyntheticZip(
      [
        { name: 'my-course/course.json', data: Buffer.from('{"ok":true}\n'), method: 8, dataDescriptor: true },
        { name: 'my-course/assets/café.txt', data: Buffer.from('hello café'), method: 0 },
        { name: 'my-course/empty.md', data: Buffer.alloc(0), method: 0 },
        { name: '__MACOSX/my-course/._course.json', data: Buffer.from('junk'), method: 0 },
        { name: 'my-course/.DS_Store', data: Buffer.from('junk'), method: 0 }
      ],
      { comment: 'course archive comment' }
    )

    const bufOut = makeTempDir()
    const bufRes = await extractArchiveBuffer(archive, bufOut)
    expect(bufRes.error).toBeUndefined()
    expect(readFileSync(path.join(bufOut, 'course.json'), 'utf8')).toBe('{"ok":true}\n')
    expect(readFileSync(path.join(bufOut, 'assets/café.txt'), 'utf8')).toBe('hello café')
    expect(readFileSync(path.join(bufOut, 'empty.md')).byteLength).toBe(0)
    expect(existsSync(path.join(bufOut, '.DS_Store'))).toBe(false)

    const fileStage = makeTempDir()
    const zipPath = path.join(fileStage, 'test.zip')
    writeFileSync(zipPath, archive)
    const fileOut = makeTempDir()
    const fileRes = await extractArchiveFile(zipPath, fileOut)
    expect(fileRes.error).toBeUndefined()
    expect(readFileSync(path.join(fileOut, 'course.json'), 'utf8')).toBe('{"ok":true}\n')
    expect(readFileSync(path.join(fileOut, 'assets/café.txt'), 'utf8')).toBe('hello café')
  })

  it('supports ZIP64 EOCD and entry extra fields', async () => {
    const archive = buildSyntheticZip(
      [{ name: 'course.json', data: Buffer.from('{"zip64":true}'), method: 8, zip64: true }],
      { zip64Eocd: true }
    )
    const out = makeTempDir()
    const res = await extractArchiveBuffer(archive, out)
    expect(res.error).toBeUndefined()
    expect(readFileSync(path.join(out, 'course.json'), 'utf8')).toBe('{"zip64":true}')
  })

  it('rejects zip-slip traversal, symlinks, encrypted entries, bad CRC-32, and forged-header zip bombs', async () => {
    // Zip-slip
    const slip = buildSyntheticZip([{ name: '../escape.txt', data: Buffer.from('nope') }])
    expect((await extractArchiveBuffer(slip, makeTempDir())).error).toMatch(/escapes/i)

    // Symlink
    const symlink = buildSyntheticZip([
      { name: 'link.txt', data: Buffer.from('/etc/passwd'), externalAttrs: (0o120777 << 16) >>> 0 }
    ])
    expect((await extractArchiveBuffer(symlink, makeTempDir())).error).toMatch(/symlink/i)

    // Encrypted
    const encrypted = buildSyntheticZip([
      { name: 'secret.txt', data: Buffer.from('abc'), flags: 0x0801 }
    ])
    expect((await extractArchiveBuffer(encrypted, makeTempDir())).error).toMatch(/encrypted/i)

    // Bad CRC-32 (and cleans up partial file)
    const badCrcOut = makeTempDir()
    const badCrc = buildSyntheticZip([
      { name: 'corrupt.txt', data: Buffer.from('hello world'), crcOverride: 0xdeadbeef }
    ])
    expect((await extractArchiveBuffer(badCrc, badCrcOut)).error).toMatch(/CRC-32/i)
    expect(existsSync(path.join(badCrcOut, 'corrupt.txt'))).toBe(false)

    // Forged-header zip bomb: header claims 10 bytes, stream inflates to 256 KiB
    const bombOut = makeTempDir()
    const bomb = buildSyntheticZip([
      {
        name: 'bomb.txt',
        data: Buffer.alloc(256 * 1024, 0x41),
        method: 8,
        uncompressedSizeOverride: 10
      }
    ])
    const bombRes = await extractArchiveBuffer(bomb, bombOut, {
      ...COURSE_POLICY,
      limits: { archiveBytes: 1024 * 1024, memberBytes: 1024, members: 10, unpackedBytes: 2048 }
    })
    expect(bombRes.error).toBeDefined()
    expect(existsSync(path.join(bombOut, 'bomb.txt'))).toBe(false)
  })
})
