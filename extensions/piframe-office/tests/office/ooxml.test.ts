import { crc32, deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { readDocxBuffer } from '../../src/main/project/office/docx-reader'
import { writeDocxBuffer } from '../../src/main/project/office/docx-writer'
import {
  ZIP_COMPRESSION_DEFLATE,
  ZIP_COMPRESSION_STORE,
  XmlError,
  ZipArchive,
  ZipError,
  childElements,
  decodeXmlEntities,
  el,
  escapeXmlAttr,
  escapeXmlText,
  findChild,
  findChildren,
  findDescendant,
  findDescendants,
  getAttr,
  getLocalName,
  getText,
  isElement,
  isText,
  normalizeZipPath,
  parseXml,
  serializeXml,
  text
} from '../../src/main/project/office/ooxml'
import { readXlsxBuffer, writeXlsxBuffer } from '../../src/main/project/office/spreadsheet-io'

/**
 * Helper to build raw ZIP buffers with fine-grained control over low-level flags,
 * data descriptors, archive comments, ZIP64 records, or intentional corruption.
 */
function buildSyntheticZip(
  entries: Array<{
    name: string | Buffer
    data: Buffer
    compression?: number
    flags?: number
    crcOverride?: number
    uncompressedSizeOverride?: number
    compressedSizeOverride?: number
    useDataDescriptor?: boolean
    dataDescriptorWithSignature?: boolean
    useZip64Entry?: boolean
    extraField?: Buffer
  }>,
  options?: {
    archiveComment?: Buffer
    useZip64Eocd?: boolean
    diskNumber?: number
  }
): Buffer {
  const localParts: Buffer[] = []
  const cdParts: Buffer[] = []
  let offset = 0

  for (const item of entries) {
    const nameBuf = typeof item.name === 'string' ? Buffer.from(item.name, 'utf8') : item.name
    const method = item.compression ?? ZIP_COMPRESSION_DEFLATE
    const compressed = method === ZIP_COMPRESSION_DEFLATE ? deflateRawSync(item.data) : item.data
    const realCrc = (crc32(item.data) >>> 0)
    const crcVal = item.crcOverride ?? realCrc
    const compSize = item.compressedSizeOverride ?? compressed.byteLength
    const uncompSize = item.uncompressedSizeOverride ?? item.data.byteLength
    const flags =
      (item.flags ?? 0x0800) | (item.useDataDescriptor ? 0x0008 : 0)

    const lfhCrc = item.useDataDescriptor ? 0 : crcVal
    const lfhComp = item.useDataDescriptor ? 0 : compSize
    const lfhUncomp = item.useDataDescriptor ? 0 : uncompSize

    const lfh = Buffer.alloc(30 + nameBuf.byteLength)
    lfh.writeUInt32LE(0x04034b50, 0)
    lfh.writeUInt16LE(20, 4)
    lfh.writeUInt16LE(flags, 6)
    lfh.writeUInt16LE(method, 8)
    lfh.writeUInt16LE(0, 10)
    lfh.writeUInt16LE(0x0021, 12)
    lfh.writeUInt32LE(lfhCrc >>> 0, 14)
    lfh.writeUInt32LE(lfhComp >>> 0, 18)
    lfh.writeUInt32LE(lfhUncomp >>> 0, 22)
    lfh.writeUInt16LE(nameBuf.byteLength, 26)
    lfh.writeUInt16LE(0, 28)
    nameBuf.copy(lfh, 30)

    localParts.push(lfh, compressed)
    const entryLocalOffset = offset
    offset += lfh.byteLength + compressed.byteLength

    if (item.useDataDescriptor) {
      if (item.dataDescriptorWithSignature) {
        const dd = Buffer.alloc(16)
        dd.writeUInt32LE(0x08074b50, 0)
        dd.writeUInt32LE(crcVal >>> 0, 4)
        dd.writeUInt32LE(compSize >>> 0, 8)
        dd.writeUInt32LE(uncompSize >>> 0, 12)
        localParts.push(dd)
        offset += dd.byteLength
      } else {
        const dd = Buffer.alloc(12)
        dd.writeUInt32LE(crcVal >>> 0, 0)
        dd.writeUInt32LE(compSize >>> 0, 4)
        dd.writeUInt32LE(uncompSize >>> 0, 8)
        localParts.push(dd)
        offset += dd.byteLength
      }
    }

    let extraField = item.extraField ?? Buffer.alloc(0)
    let cdCompSize = compSize
    let cdUncompSize = uncompSize
    let cdOffset = entryLocalOffset

    if (item.useZip64Entry) {
      const z64Extra = Buffer.alloc(4 + 24)
      z64Extra.writeUInt16LE(0x0001, 0)
      z64Extra.writeUInt16LE(24, 2)
      z64Extra.writeBigUInt64LE(BigInt(uncompSize), 4)
      z64Extra.writeBigUInt64LE(BigInt(compSize), 12)
      z64Extra.writeBigUInt64LE(BigInt(entryLocalOffset), 20)
      extraField = Buffer.concat([extraField, z64Extra])
      cdUncompSize = 0xffffffff
      cdCompSize = 0xffffffff
      cdOffset = 0xffffffff
    }

    const cdh = Buffer.alloc(46 + nameBuf.byteLength + extraField.byteLength)
    cdh.writeUInt32LE(0x02014b50, 0)
    cdh.writeUInt16LE(20, 4)
    cdh.writeUInt16LE(20, 6)
    cdh.writeUInt16LE(flags, 8)
    cdh.writeUInt16LE(method, 10)
    cdh.writeUInt16LE(0, 12)
    cdh.writeUInt16LE(0x0021, 14)
    cdh.writeUInt32LE(crcVal >>> 0, 16)
    cdh.writeUInt32LE(cdCompSize >>> 0, 20)
    cdh.writeUInt32LE(cdUncompSize >>> 0, 24)
    cdh.writeUInt16LE(nameBuf.byteLength, 28)
    cdh.writeUInt16LE(extraField.byteLength, 30)
    cdh.writeUInt16LE(0, 32)
    cdh.writeUInt16LE(0, 34)
    cdh.writeUInt16LE(0, 36)
    cdh.writeUInt32LE(0, 38)
    cdh.writeUInt32LE(cdOffset >>> 0, 42)
    nameBuf.copy(cdh, 46)
    if (extraField.byteLength > 0) {
      extraField.copy(cdh, 46 + nameBuf.byteLength)
    }
    cdParts.push(cdh)
  }

  const cdStart = offset
  const cdBuf = Buffer.concat(cdParts)
  const cdSize = cdBuf.byteLength
  const comment = options?.archiveComment ?? Buffer.alloc(0)

  const extraTail: Buffer[] = []
  if (options?.useZip64Eocd) {
    const zip64EocdOffset = cdStart + cdSize
    const z64Eocd = Buffer.alloc(56)
    z64Eocd.writeUInt32LE(0x06064b50, 0)
    z64Eocd.writeBigUInt64LE(44n, 4)
    z64Eocd.writeUInt16LE(45, 12)
    z64Eocd.writeUInt16LE(45, 14)
    z64Eocd.writeUInt32LE(0, 16)
    z64Eocd.writeUInt32LE(0, 20)
    z64Eocd.writeBigUInt64LE(BigInt(entries.length), 24)
    z64Eocd.writeBigUInt64LE(BigInt(entries.length), 32)
    z64Eocd.writeBigUInt64LE(BigInt(cdSize), 40)
    z64Eocd.writeBigUInt64LE(BigInt(cdStart), 48)

    const locator = Buffer.alloc(20)
    locator.writeUInt32LE(0x07064b50, 0)
    locator.writeUInt32LE(0, 4)
    locator.writeBigUInt64LE(BigInt(zip64EocdOffset), 8)
    locator.writeUInt32LE(1, 16)

    extraTail.push(z64Eocd, locator)
  }

  const eocd = Buffer.alloc(22 + comment.byteLength)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(options?.diskNumber ?? 0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(options?.useZip64Eocd ? 0xffff : entries.length, 8)
  eocd.writeUInt16LE(options?.useZip64Eocd ? 0xffff : entries.length, 10)
  eocd.writeUInt32LE(options?.useZip64Eocd ? 0xffffffff : cdSize, 12)
  eocd.writeUInt32LE(options?.useZip64Eocd ? 0xffffffff : cdStart, 16)
  eocd.writeUInt16LE(comment.byteLength, 20)
  if (comment.byteLength > 0) {
    comment.copy(eocd, 22)
  }

  return Buffer.concat([...localParts, cdBuf, ...extraTail, eocd])
}

describe('ooxml/zip: normalizeZipPath', () => {
  it('normalizes slashes, leading slashes, and dot segments', () => {
    expect(normalizeZipPath('word/document.xml')).toBe('word/document.xml')
    expect(normalizeZipPath('/word/document.xml')).toBe('word/document.xml')
    expect(normalizeZipPath('///word\\\\_rels//document.xml.rels')).toBe(
      'word/_rels/document.xml.rels'
    )
    expect(normalizeZipPath('./xl/./worksheets/sheet1.xml')).toBe('xl/worksheets/sheet1.xml')
    expect(normalizeZipPath('[Content_Types].xml')).toBe('[Content_Types].xml')
  })

  it('rejects traversal, NUL bytes, drive prefixes, trailing slashes, and empty paths', () => {
    expect(() => normalizeZipPath('../secret.txt')).toThrow(ZipError)
    expect(() => normalizeZipPath('word/../../etc/passwd')).toThrow(ZipError)
    expect(() => normalizeZipPath('..')).toThrow(ZipError)
    expect(() => normalizeZipPath('word/doc\0.xml')).toThrow(ZipError)
    expect(() => normalizeZipPath('C:/Windows/win.ini')).toThrow(ZipError)
    expect(() => normalizeZipPath('d:\\data.xml')).toThrow(ZipError)
    expect(() => normalizeZipPath('/C:/Windows/win.ini')).toThrow(ZipError)
    expect(() => normalizeZipPath('./C:/foo.xml')).toThrow(ZipError)
    expect(() => normalizeZipPath('///./d:/bar/baz.xml')).toThrow(ZipError)
    expect(() => normalizeZipPath('word/')).toThrow(ZipError)
    expect(() => normalizeZipPath('')).toThrow(ZipError)
    expect(() => normalizeZipPath('///')).toThrow(ZipError)
    expect(() => normalizeZipPath('./.')).toThrow(ZipError)
  })
})

describe('ooxml/zip: ZipArchive read/write/patch', () => {
  it('creates and re-opens an empty archive', () => {
    const empty = ZipArchive.create()
    expect(empty.list()).toEqual([])
    expect(empty.has('missing.txt')).toBe(false)
    expect(empty.readBuffer('missing.txt')).toBeNull()
    expect(empty.readText('missing.txt')).toBeNull()

    const buf = empty.toBuffer()
    expect(buf.byteLength).toBe(22)

    const reopened = ZipArchive.fromBuffer(buf)
    expect(reopened.list()).toEqual([])
  })

  it('round-trips Store (0) and Deflate (8), empty files, binary buffers, and Uint8Array views', () => {
    const repeatedText = 'Hello OOXML world! '.repeat(500)
    const binaryPayload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff])
    const mtime = new Date('2025-06-15T12:30:10Z')

    const zip = ZipArchive.create()
      .set('stored.txt', 'stored content', { compression: ZIP_COMPRESSION_STORE, mtime })
      .set('deflated.txt', repeatedText, { compression: ZIP_COMPRESSION_DEFLATE, mtime })
      .set('empty-store.bin', Buffer.alloc(0), { compression: ZIP_COMPRESSION_STORE })
      .set('empty-deflate.bin', Buffer.alloc(0), { compression: ZIP_COMPRESSION_DEFLATE })
      .set('media/img.png', binaryPayload, { compression: ZIP_COMPRESSION_STORE })

    const raw = zip.toBuffer()

    // Wrap inside a larger Uint8Array with non-zero byteOffset to verify slice safety.
    const padded = new Uint8Array(raw.byteLength + 17)
    padded.set(raw, 9)
    const view = padded.subarray(9, 9 + raw.byteLength)

    const loaded = ZipArchive.fromBuffer(view)
    expect(loaded.list()).toEqual([
      'stored.txt',
      'deflated.txt',
      'empty-store.bin',
      'empty-deflate.bin',
      'media/img.png'
    ])

    expect(loaded.readText('stored.txt')).toBe('stored content')
    expect(loaded.getEntryInfo('stored.txt')?.compressionMethod).toBe(ZIP_COMPRESSION_STORE)

    expect(loaded.readText('deflated.txt')).toBe(repeatedText)
    const deflatedInfo = loaded.getEntryInfo('deflated.txt')
    expect(deflatedInfo?.compressionMethod).toBe(ZIP_COMPRESSION_DEFLATE)
    expect(deflatedInfo!.compressedSize).toBeLessThan(deflatedInfo!.uncompressedSize / 10)

    expect(loaded.readBuffer('empty-store.bin')).toEqual(Buffer.alloc(0))
    expect(loaded.readBuffer('empty-deflate.bin')).toEqual(Buffer.alloc(0))
    expect(loaded.getEntryInfo('empty-deflate.bin')?.compressionMethod).toBe(
      ZIP_COMPRESSION_DEFLATE
    )
    expect(loaded.readBuffer('media/img.png')).toEqual(binaryPayload)
  })

  it('round-trips UTF-8 filenames and reads legacy non-UTF8 Latin-1 filenames', () => {
    const zip = ZipArchive.create()
      .set('docs/résumé-日本語-🚀.xml', '<root>UTF-8 path!</root>')
      .set('папка/файл.txt', 'Привет')

    const loaded = ZipArchive.fromBuffer(zip.toBuffer())
    expect(loaded.has('docs/résumé-日本語-🚀.xml')).toBe(true)
    expect(loaded.getEntryInfo('docs/résumé-日本語-🚀.xml')?.isUtf8).toBe(true)
    expect(loaded.readText('docs/résumé-日本語-🚀.xml')).toBe('<root>UTF-8 path!</root>')
    expect(loaded.readText('папка/файл.txt')).toBe('Привет')

    // Legacy non-UTF8 entry (bit 11 unset) with raw Latin-1 bytes (0xE9 = 'é')
    const latin1Name = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x2e, 0x74, 0x78, 0x74])
    const legacyBuf = buildSyntheticZip([
      { name: latin1Name, data: Buffer.from('espresso'), flags: 0 }
    ])
    const legacyLoaded = ZipArchive.fromBuffer(legacyBuf)
    expect(legacyLoaded.list()).toEqual(['café.txt'])
    expect(legacyLoaded.readText('café.txt')).toBe('espresso')
  })

  it('handles EOCD archive comments including comments containing fake EOCD signatures', () => {
    const fakeSig = Buffer.alloc(4)
    fakeSig.writeUInt32LE(0x06054b50, 0)
    const comment = Buffer.concat([
      Buffer.from('archive comment prefix '),
      fakeSig,
      Buffer.from(' suffix with extra bytes')
    ])

    const buf = buildSyntheticZip(
      [{ name: 'note.txt', data: Buffer.from('commented archive') }],
      { archiveComment: comment }
    )
    const zip = ZipArchive.fromBuffer(buf)
    expect(zip.readText('note.txt')).toBe('commented archive')
  })

  it('handles bit 3 Data Descriptors (both 12-byte and 16-byte with signature) and rewrites cleanly', () => {
    const buf = buildSyntheticZip([
      {
        name: 'with-sig.xml',
        data: Buffer.from('<a/>'),
        compression: ZIP_COMPRESSION_DEFLATE,
        useDataDescriptor: true,
        dataDescriptorWithSignature: true
      },
      {
        name: 'without-sig.xml',
        data: Buffer.from('<b attr="1">hello</b>'),
        compression: ZIP_COMPRESSION_DEFLATE,
        useDataDescriptor: true,
        dataDescriptorWithSignature: false
      },
      {
        name: 'stored-dd.txt',
        data: Buffer.from('plain stored'),
        compression: ZIP_COMPRESSION_STORE,
        useDataDescriptor: true,
        dataDescriptorWithSignature: true
      }
    ])

    const zip = ZipArchive.fromBuffer(buf)
    expect(zip.readText('with-sig.xml')).toBe('<a/>')
    expect(zip.readText('without-sig.xml')).toBe('<b attr="1">hello</b>')
    expect(zip.readText('stored-dd.txt')).toBe('plain stored')

    // Re-serialize and verify data descriptor flag is cleared and archive re-opens cleanly.
    const rewritten = zip.toBuffer()
    expect(rewritten.readUInt16LE(6) & 0x0008).toBe(0)
    const reopened = ZipArchive.fromBuffer(rewritten)
    expect(reopened.readText('with-sig.xml')).toBe('<a/>')
    expect(reopened.readText('without-sig.xml')).toBe('<b attr="1">hello</b>')
    expect(reopened.readText('stored-dd.txt')).toBe('plain stored')
  })

  it('reads ZIP64 EOCD and ZIP64 entry extra fields', () => {
    const buf = buildSyntheticZip(
      [
        {
          name: 'xl/workbook.xml',
          data: Buffer.from('<workbook/>'),
          useZip64Entry: true
        }
      ],
      { useZip64Eocd: true }
    )

    const zip = ZipArchive.fromBuffer(buf)
    expect(zip.list()).toEqual(['xl/workbook.xml'])
    expect(zip.readText('xl/workbook.xml')).toBe('<workbook/>')

    // Re-serializing produces a clean standard ZIP.
    const roundTripped = ZipArchive.fromBuffer(zip.toBuffer())
    expect(roundTripped.readText('xl/workbook.xml')).toBe('<workbook/>')
  })

  it('handles directory entries without colliding with files', () => {
    const buf = buildSyntheticZip([
      { name: 'word/', data: Buffer.alloc(0), compression: ZIP_COMPRESSION_STORE },
      { name: 'word/document.xml', data: Buffer.from('<w:document/>') }
    ])

    const zip = ZipArchive.fromBuffer(buf)
    expect(zip.list()).toEqual(['word/document.xml'])
    expect(zip.list({ includeDirectories: true })).toEqual(['word/', 'word/document.xml'])
    expect(zip.readText('word/document.xml')).toBe('<w:document/>')

    const roundTripped = ZipArchive.fromBuffer(zip.toBuffer())
    expect(roundTripped.list()).toEqual(['word/document.xml'])
    expect(roundTripped.list({ includeDirectories: true })).toEqual(['word/', 'word/document.xml'])
  })

  it('supports in-place patching while preserving untouched entries intact without re-compression', () => {
    const untouchedPayload = Buffer.from('A'.repeat(2000) + 'B'.repeat(2000))
    const originalBuf = buildSyntheticZip([
      {
        name: 'untouched-store.bin',
        data: untouchedPayload,
        compression: ZIP_COMPRESSION_STORE
      },
      {
        name: 'untouched-deflate.xml',
        data: Buffer.from('<keep>original</keep>'),
        compression: ZIP_COMPRESSION_DEFLATE
      },
      {
        name: 'to-modify.xml',
        data: Buffer.from('<v>1</v>'),
        compression: ZIP_COMPRESSION_DEFLATE
      },
      {
        name: 'to-delete.xml',
        data: Buffer.from('<gone/>'),
        compression: ZIP_COMPRESSION_DEFLATE
      }
    ])

    const archive = ZipArchive.fromBuffer(originalBuf)
    const origUntouchedStoreInfo = archive.getEntryInfo('untouched-store.bin')!
    const origUntouchedDeflateInfo = archive.getEntryInfo('untouched-deflate.xml')!

    archive.set('to-modify.xml', '<v>2</v>')
    archive.set('added.xml', '<new/>')
    expect(archive.delete('to-delete.xml')).toBe(true)
    expect(archive.delete('non-existent.xml')).toBe(false)

    const patchedBuf = archive.toBuffer()
    const patched = ZipArchive.fromBuffer(patchedBuf)

    expect(patched.list()).toEqual([
      'untouched-store.bin',
      'untouched-deflate.xml',
      'to-modify.xml',
      'added.xml'
    ])
    expect(patched.readBuffer('untouched-store.bin')).toEqual(untouchedPayload)
    expect(patched.getEntryInfo('untouched-store.bin')?.compressionMethod).toBe(
      origUntouchedStoreInfo.compressionMethod
    )
    expect(patched.getEntryInfo('untouched-store.bin')?.compressedSize).toBe(
      origUntouchedStoreInfo.compressedSize
    )
    expect(patched.getEntryInfo('untouched-deflate.xml')?.compressedSize).toBe(
      origUntouchedDeflateInfo.compressedSize
    )
    expect(patched.getEntryInfo('untouched-deflate.xml')?.crc32).toBe(
      origUntouchedDeflateInfo.crc32
    )
    expect(patched.readText('untouched-deflate.xml')).toBe('<keep>original</keep>')
    expect(patched.readText('to-modify.xml')).toBe('<v>2</v>')
    expect(patched.readText('added.xml')).toBe('<new/>')
    expect(patched.has('to-delete.xml')).toBe(false)
  })

  it('validates CRC-32 and uncompressed size on read', () => {
    const badCrcZip = buildSyntheticZip([
      {
        name: 'corrupt.txt',
        data: Buffer.from('authentic'),
        crcOverride: 0xdeadbeef
      }
    ])
    const zip1 = ZipArchive.fromBuffer(badCrcZip)
    expect(() => zip1.readText('corrupt.txt')).toThrow(/CRC-32 mismatch/)

    const badSizeZip = buildSyntheticZip([
      {
        name: 'short.txt',
        data: Buffer.from('hello'),
        compression: ZIP_COMPRESSION_DEFLATE,
        uncompressedSizeOverride: 100
      }
    ])
    const zip2 = ZipArchive.fromBuffer(badSizeZip)
    expect(() => zip2.readText('short.txt')).toThrow(/uncompressed size mismatch/)
  })

  it('enforces zip-bomb limits (entry count, entry size, total size, and forged-header bomb)', () => {
    const multiZip = ZipArchive.create()
      .set('a.txt', '12345')
      .set('b.txt', '67890')
      .set('c.txt', 'abcde')
      .toBuffer()

    expect(() => ZipArchive.fromBuffer(multiZip, { maxEntries: 2 })).toThrow(/entry count/)
    expect(() => ZipArchive.fromBuffer(multiZip, { maxEntrySize: 4 })).toThrow(/uncompressed size/)
    expect(() => ZipArchive.fromBuffer(multiZip, { maxTotalSize: 12 })).toThrow(
      /total uncompressed size/
    )

    // Forged-header bomb: CD claims uncompressedSize=16, actual deflate stream expands to 64 KiB.
    const bombData = Buffer.alloc(65536, 0x41)
    const forgedBomb = buildSyntheticZip([
      {
        name: 'bomb.xml',
        data: bombData,
        compression: ZIP_COMPRESSION_DEFLATE,
        uncompressedSizeOverride: 16
      }
    ])
    const openedBomb = ZipArchive.fromBuffer(forgedBomb, {
      maxEntrySize: 1024,
      maxTotalSize: 2048
    })
    expect(() => openedBomb.readBuffer('bomb.xml')).toThrow(ZipError)
  })

  it('rejects Zip Slip entries, encrypted entries, multi-disk archives, and invalid buffers', () => {
    const slipZip = buildSyntheticZip([
      { name: '../../evil.txt', data: Buffer.from('pwn') }
    ])
    expect(() => ZipArchive.fromBuffer(slipZip)).toThrow(/traversal/)

    const encryptedZip = buildSyntheticZip([
      { name: 'secret.txt', data: Buffer.from('hidden'), flags: 0x0001 }
    ])
    expect(() => ZipArchive.fromBuffer(encryptedZip)).toThrow(/Encrypted/)

    const multiDiskZip = buildSyntheticZip(
      [{ name: 'a.txt', data: Buffer.from('x') }],
      { diskNumber: 1 }
    )
    expect(() => ZipArchive.fromBuffer(multiDiskZip)).toThrow(/Multi-disk/)

    const unsupportedMethodZip = buildSyntheticZip([
      { name: 'bzip.bin', data: Buffer.from('raw'), compression: 12 }
    ])
    const loadedUnsupported = ZipArchive.fromBuffer(unsupportedMethodZip)
    expect(() => loadedUnsupported.readBuffer('bzip.bin')).toThrow(/Unsupported ZIP compression/)

    expect(() => ZipArchive.fromBuffer(Buffer.from('not a zip file'))).toThrow(ZipError)
    expect(() => ZipArchive.fromBuffer(Buffer.alloc(100))).toThrow(ZipError)
  })
})

describe('ooxml/xml: parser, entities, CDATA, namespaces, mixed content, errors', () => {
  it('parses XML declarations, BOM, PIs, comments, namespaces, and single/double-quoted attrs', () => {
    const xml =
      '\uFEFF<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n' +
      '<!-- top comment -->\n' +
      '<?mso-application progid="Word.Document"?>\n' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
      "xmlns:r='http://schemas.openxmlformats.org/officeDocument/2006/relationships'>\n" +
      '  <w:body>\n' +
      '    <!-- paragraph comment -->\n' +
      '    <w:p>\n' +
      '      <w:pPr><w:jc w:val = "center" /></w:pPr>\n' +
      '      <w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve"> Hello </w:t></w:r>\n' +
      '    </w:p>\n' +
      '  </w:body>\n' +
      '</w:document>\n' +
      '<!-- epilog comment -->'

    const root = parseXml(xml)
    expect(root.name).toBe('w:document')
    expect(getAttr(root, 'xmlns:w')).toBe(
      'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
    )
    expect(getAttr(root, 'xmlns:r')).toBe(
      'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    )

    const body = findChild(root, 'w:body')
    expect(body).toBeDefined()
    const p = findChild(body, 'w:p')
    const jc = findDescendant(p, 'w:jc')
    expect(getAttr(jc, 'w:val')).toBe('center')

    const wt = findDescendant(p, 'w:t')
    expect(getAttr(wt, 'xml:space')).toBe('preserve')
    expect(getText(wt)).toBe(' Hello ')
  })

  it('decodes predefined, decimal, and hex entities in a single pass and normalizes attr whitespace', () => {
    const xml =
      '<item a="1 &amp; 2 &lt; 3 &gt; 4 &quot;5&quot; &apos;6&apos;" ' +
      'b="line1\nline2\tline3" c="keep&#10;lf&#x9;tab" d="&amp;lt;">' +
      '&amp; &lt; &gt; &quot; &apos; &#169; &#x20AC; &#x1F680; &amp;amp;' +
      '</item>'

    const root = parseXml(xml)
    expect(getAttr(root, 'a')).toBe('1 & 2 < 3 > 4 "5" \'6\'')
    expect(getAttr(root, 'b')).toBe('line1 line2 line3')
    expect(getAttr(root, 'c')).toBe('keep\nlf\ttab')
    expect(getAttr(root, 'd')).toBe('&lt;')
    expect(getText(root)).toBe('& < > " \' © € 🚀 &amp;')
  })

  it('preserves CDATA literally and preserves exact mixed-content child order', () => {
    const xml =
      '<w:p>lead<![CDATA[ <not-a-tag> &amp; raw ]]>' +
      '<w:r><w:t>first</w:t><w:br/><w:t>second</w:t></w:r>' +
      '<w:hyperlink r:id="rId1"><w:r><w:t>link</w:t></w:r></w:hyperlink>' +
      'tail</w:p>'

    const root = parseXml(xml)
    expect(root.children).toHaveLength(4)
    expect(isText(root.children[0])).toBe(true)
    expect(getText(root.children[0])).toBe('lead <not-a-tag> &amp; raw ')
    expect(isElement(root.children[1]) && root.children[1].name).toBe('w:r')
    expect(isElement(root.children[2]) && root.children[2].name).toBe('w:hyperlink')
    expect(isText(root.children[3]) && root.children[3].text).toBe('tail')

    const run = root.children[1]!
    expect(isElement(run)).toBe(true)
    if (isElement(run)) {
      expect(childElements(run).map((c) => c.name)).toEqual(['w:t', 'w:br', 'w:t'])
      expect(findChildren(run, 'w:t').map((t) => getText(t))).toEqual(['first', 'second'])
    }
    expect(getText(root)).toBe('lead <not-a-tag> &amp; raw firstsecondlinktail')
  })

  it('rejects malformed XML, DOCTYPE/XXE, invalid entities, and excessive depth', () => {
    expect(() => parseXml('')).toThrow(XmlError)
    expect(() => parseXml('   <!-- only comment -->  ')).toThrow(XmlError)
    expect(() => parseXml('<a/><b/>')).toThrow(XmlError)
    expect(() => parseXml('stray<a/>')).toThrow(XmlError)
    expect(() => parseXml('<a/>stray')).toThrow(XmlError)
    expect(() => parseXml('<a></b>')).toThrow(XmlError)
    expect(() => parseXml('<a><b></a>')).toThrow(XmlError)
    expect(() => parseXml('<a>unclosed')).toThrow(XmlError)
    expect(() => parseXml('</a>')).toThrow(XmlError)
    expect(() => parseXml('<!-- unclosed')).toThrow(XmlError)
    expect(() => parseXml('<!-- bad -- comment --><a/>')).toThrow(XmlError)
    expect(() => parseXml('<a><![CDATA[unclosed</a>')).toThrow(XmlError)
    expect(() => parseXml('<![CDATA[outside]]><a/>')).toThrow(XmlError)
    expect(() => parseXml('<a>bad ]]> text</a>')).toThrow(XmlError)
    expect(() => parseXml('<!DOCTYPE foo [<!ENTITY x "y">]><foo/>')).toThrow(/DOCTYPE/)
    expect(() => parseXml('<a x="1" x="2"/>')).toThrow(/Duplicate attribute/)
    expect(() => parseXml('<a x="1"y="2"/>')).toThrow(/whitespace/)
    expect(() => parseXml('<a x="bad<val"/>')).toThrow(XmlError)
    expect(() => parseXml('<a x=unquoted/>')).toThrow(XmlError)
    expect(() => parseXml('<a>&unknown;</a>')).toThrow(/Unknown XML entity/)
    expect(() => parseXml('<a>&toString;</a>')).toThrow(/Unknown XML entity/)
    expect(() => parseXml('<a>&constructor;</a>')).toThrow(/Unknown XML entity/)
    expect(() => parseXml('<a>&valueOf;</a>')).toThrow(/Unknown XML entity/)
    expect(() => parseXml('<a>&#0;</a>')).toThrow(XmlError)
    expect(() => parseXml('<a>&#xD800;</a>')).toThrow(XmlError)
    expect(() => parseXml('<a>&#x110000;</a>')).toThrow(XmlError)
    expect(() => parseXml('<a>bare & amp</a>')).toThrow(XmlError)
    expect(() => decodeXmlEntities('&;')).toThrow(XmlError)

    // Nesting depth guardrail (including self-closing elements at depth > maxDepth)
    const deep = '<a>'.repeat(20) + '</a>'.repeat(20)
    expect(() => parseXml(deep, { maxDepth: 10 })).toThrow(/depth/)
    expect(parseXml(deep, { maxDepth: 20 }).name).toBe('a')
    expect(() => parseXml('<a><b/></a>', { maxDepth: 1 })).toThrow(/depth/)
    expect(parseXml('<a/>', { maxDepth: 1 }).name).toBe('a')
  })

  it('safely handles __proto__ attribute names without prototype pollution', () => {
    const parsed = parseXml('<node __proto__="polluted" toString="ok"/>')
    expect(getAttr(parsed, '__proto__')).toBe('polluted')
    expect(getAttr(parsed, 'toString')).toBe('ok')
    expect(getAttr(parsed, 'valueOf')).toBeUndefined()
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('builds, escapes, serializes, and round-trips XML cleanly', () => {
    const doc = el(
      'worksheet',
      {
        xmlns: 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
        omittedNull: null,
        omittedUndef: undefined,
        numAttr: 42,
        boolAttr: true
      },
      [
        false,
        null,
        undefined,
        el('sheetData', null, [
          el('row', { r: 1 }, [
            el('c', { r: 'A1', t: 'n' }, [el('v', null, 0)]),
            el('c', { r: 'B1', t: 'inlineStr' }, [
              el('is', null, [
                el('t', { 'xml:space': 'preserve' }, [' A & B < C > D ', text('line\r\n2')])
              ])
            ]),
            el('c', { r: 'C1', custom: 'a"b\'c\td\ne' })
          ])
        ])
      ]
    )

    const xml = serializeXml(doc, { declaration: true })
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>')).toBe(true)
    expect(xml).toContain('<v>0</v>')
    expect(xml).toContain('numAttr="42"')
    expect(xml).toContain('boolAttr="true"')
    expect(xml).not.toContain('omittedNull')
    expect(xml).not.toContain('omittedUndef')
    expect(xml).toContain('custom="a&quot;b&apos;c&#x9;d&#xA;e"')

    const reparsed = parseXml(xml)
    const cells = findDescendants(reparsed, 'c')
    expect(cells).toHaveLength(3)
    expect(getText(findChild(cells[0], 'v'))).toBe('0')
    expect(getText(findDescendant(cells[1], 't'))).toBe(' A & B < C > D line\r\n2')
    expect(getAttr(cells[2], 'custom')).toBe('a"b\'c\td\ne')

    // Standalone option variants
    expect(serializeXml(el('x'), { declaration: true, standalone: 'no' })).toBe(
      '<?xml version="1.0" encoding="UTF-8" standalone="no"?><x/>'
    )
    expect(serializeXml(el('x'), { declaration: true, standalone: null })).toBe(
      '<?xml version="1.0" encoding="UTF-8"?><x/>'
    )
    expect(serializeXml(el('x'))).toBe('<x/>')

    // Escaping helpers strip illegal XML 1.0 control chars while keeping \t, \n, \r
    expect(escapeXmlText('a\u0000b\u000Bc\td\ne\rf<&>')).toBe('abc\td\ne&#xD;f&lt;&amp;&gt;')
    expect(escapeXmlAttr('a\u0000"b\'\t\n\r')).toBe('a&quot;b&apos;&#x9;&#xA;&#xD;')
  })

  it('provides ergonomic query helpers on elements, node arrays, and undefined', () => {
    const tree = parseXml(
      '<w:document><w:body><w:p><w:r><a:blip r:embed="rId7"/></w:r></w:p><w:p/></w:body></w:document>'
    )
    expect(getLocalName('w:document')).toBe('document')
    expect(getLocalName('Relationships')).toBe('Relationships')
    expect(findChild(undefined, 'w:body')).toBeUndefined()
    expect(findChildren(undefined, 'w:p')).toEqual([])
    expect(findDescendant(undefined, 'a:blip')).toBeUndefined()
    expect(findDescendants(undefined, 'w:p')).toEqual([])
    expect(childElements(undefined)).toEqual([])
    expect(getAttr(undefined, 'r:embed')).toBeUndefined()
    expect(getText(undefined)).toBe('')

    const body = findChild(tree, 'w:body')!
    expect(findChildren(body, 'w:p')).toHaveLength(2)
    expect(findChildren(body.children, 'w:p')).toHaveLength(2)
    const blip = findDescendant(tree, 'a:blip')
    expect(getAttr(blip, 'r:embed')).toBe('rId7')
    expect(findDescendants(tree, 'w:p')).toHaveLength(2)
  })
})

describe('ooxml integration: cross-check against real .docx and .xlsx archives', () => {
  it('parses and in-place patches a real .docx archive', async () => {
    const docxBuf = await writeDocxBuffer({
      html: '<h1>Title &amp; Intro</h1><p>Hello <strong>bold</strong> world</p>'
    })

    const zip = ZipArchive.fromBuffer(docxBuf)
    expect(zip.has('[Content_Types].xml')).toBe(true)
    expect(zip.has('word/document.xml')).toBe(true)

    const docXml = zip.readText('word/document.xml')
    expect(docXml).not.toBeNull()
    const docRoot = parseXml(docXml!)
    expect(docRoot.name).toBe('w:document')

    const textNodes = findDescendants(docRoot, 'w:t')
    const combinedText = textNodes.map((n) => getText(n)).join('')
    expect(combinedText).toContain('Title & Intro')
    expect(combinedText).toContain('Hello ')
    expect(combinedText).toContain('bold')
    expect(combinedText).toContain(' world')

    // Patch word/document.xml in-place and confirm the resulting .docx still reads cleanly.
    const firstT = textNodes.find((n) => getText(n).includes('Title'))!
    firstT.children = [text('Patched Title')]
    zip.set('word/document.xml', serializeXml(docRoot, { declaration: true }))

    const patchedBuf = zip.toBuffer()
    const readBack = await readDocxBuffer(patchedBuf)
    expect(readBack.html).toContain('Patched Title')
    expect(readBack.html).toContain('<strong>bold</strong>')
  })

  it('parses and in-place patches a real .xlsx archive', async () => {
    const xlsxBuf = await writeXlsxBuffer({
      activeSheetIndex: 0,
      sheets: [
        {
          name: 'Budget',
          cells: {
            A1: { value: 'Item', display: 'Item' },
            B1: { value: 42, display: '42' },
            B2: { value: 84, display: '84', formula: '=B1*2' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 2,
          colCount: 2
        }
      ]
    })

    const zip = ZipArchive.fromBuffer(xlsxBuf)
    expect(zip.has('[Content_Types].xml')).toBe(true)
    expect(zip.has('xl/workbook.xml')).toBe(true)

    const wbXml = zip.readText('xl/workbook.xml')!
    const wbRoot = parseXml(wbXml)
    expect(wbRoot.name).toBe('workbook')

    const sheetEl = findDescendant(wbRoot, 'sheet')
    expect(getAttr(sheetEl, 'name')).toBe('Budget')

    // Patch sheet name in xl/workbook.xml in-place while preserving all other entries untouched.
    sheetEl!.attrs.name = 'PatchedBudget'
    zip.set('xl/workbook.xml', serializeXml(wbRoot, { declaration: true }))

    const patchedBuf = zip.toBuffer()
    const readBack = await readXlsxBuffer(patchedBuf)
    expect(readBack.workbook.sheets[0]?.name).toBe('PatchedBudget')
    expect(readBack.workbook.sheets[0]?.cells.A1?.value).toBe('Item')
    expect(readBack.workbook.sheets[0]?.cells.B1?.value).toBe(42)
    expect(readBack.workbook.sheets[0]?.cells.B2?.formula).toBe('=B1*2')
  })
})
