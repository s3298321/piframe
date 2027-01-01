import { describe, expect, it } from 'vitest'
import {
  type CfbContainer,
  type CfbEntry,
  findCfbStream,
  hasCfbEntry,
  isCfbBuffer,
  readCfb,
  writeCfb
} from '../../src/main/project/office/xls/cfb'

const ENDOFCHAIN = 0xfffffffe
const FREESECT = 0xffffffff
const NOSTREAM = 0xffffffff
const FATSECT = 0xfffffffd
const CFB_SIGNATURE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])

function deterministicBytes(length: number, seed = 17): Buffer {
  const buf = Buffer.allocUnsafe(length)
  let state = seed >>> 0
  for (let i = 0; i < length; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    buf[i] = (state >>> 24) & 0xff
  }
  return buf
}

function compareCfbNamesSpec(a: string, b: string): number {
  if (a.length !== b.length) {
    return a.length - b.length
  }
  const ua = a.toUpperCase()
  const ub = b.toUpperCase()
  for (let i = 0; i < ua.length; i += 1) {
    const diff = ua.charCodeAt(i) - ub.charCodeAt(i)
    if (diff !== 0) {
      return diff
    }
  }
  return 0
}

/**
 * Verifies MS-CFB 2.6.4 Red-Black Tree invariants directly against the raw binary buffer:
 * - Root Entry child tree root is BLACK
 * - No RED node has a RED child
 * - Every path to NOSTREAM has identical black-height
 * - In-order traversal produces all streams in strict MS-CFB length-first uppercase order
 */
function assertValidRedBlackDirectoryTree(cfbBuf: Buffer, container: CfbContainer): void {
  const firstDirSector = cfbBuf.readUInt32LE(0x30)
  const sectorSize = container.sectorSize
  const entriesById = new Map<number, CfbEntry>()
  for (const entry of container.entries) {
    entriesById.set(entry.entryId, entry)
  }

  const root = entriesById.get(0)
  expect(root).toBeDefined()
  expect(root!.type).toBe('root')
  expect(root!.leftSiblingId).toBe(NOSTREAM)
  expect(root!.rightSiblingId).toBe(NOSTREAM)

  // Read node colors directly from raw directory sectors (contiguous starting at firstDirSector for writeCfb).
  function getNodeColor(entryId: number): number {
    const offset = (firstDirSector + 1) * sectorSize + entryId * 128 + 0x43
    return cfbBuf[offset]
  }

  const streamCount = container.entries.filter((e) => e.type === 'stream').length
  if (streamCount === 0) {
    expect(root!.childId).toBe(NOSTREAM)
    return
  }

  expect(root!.childId).not.toBe(NOSTREAM)
  expect(getNodeColor(root!.childId)).toBe(1) // Root of child tree MUST be BLACK

  const visited = new Set<number>()
  const inOrderNames: string[] = []

  function verifyNode(entryId: number, parentIsRed: boolean): number {
    if (entryId === NOSTREAM) {
      return 0
    }
    expect(visited.has(entryId)).toBe(false)
    visited.add(entryId)

    const entry = entriesById.get(entryId)
    expect(entry).toBeDefined()
    const color = getNodeColor(entryId)
    expect(color === 0 || color === 1).toBe(true)

    const isRed = color === 0
    if (parentIsRed) {
      expect(isRed).toBe(false)
    }

    const leftBlackHeight = verifyNode(entry!.leftSiblingId, isRed)
    inOrderNames.push(entry!.name)
    const rightBlackHeight = verifyNode(entry!.rightSiblingId, isRed)

    expect(leftBlackHeight).toBe(rightBlackHeight)
    return leftBlackHeight + (isRed ? 0 : 1)
  }

  verifyNode(root!.childId, false)

  expect(visited.size).toBe(streamCount)
  for (let i = 1; i < inOrderNames.length; i += 1) {
    expect(compareCfbNamesSpec(inOrderNames[i - 1], inOrderNames[i])).toBeLessThan(0)
  }
}

/** Builds a minimal spec-compliant MS-CFB v4 buffer (4096-byte sectors) to test v4 reading. */
function buildMinimalV4Cfb(miniPayload: Buffer, regularPayload: Buffer): Buffer {
  const sectorSize = 4096
  const miniSectorCount = Math.ceil(miniPayload.length / 64)
  const miniStreamBytes = Buffer.alloc(miniSectorCount * 64)
  miniPayload.copy(miniStreamBytes)
  const regSectorCount = Math.ceil(regularPayload.length / sectorSize)

  // Sectors:
  // 0: Directory (1 sector)
  // 1: MiniFAT (1 sector)
  // 2: MiniStream (1 sector, fits up to 4096 bytes)
  // 3..3+regSectorCount-1: Regular stream
  // 3+regSectorCount: FAT (1 sector)
  const dirSec = 0
  const miniFatSec = 1
  const miniStreamSec = 2
  const regStartSec = 3
  const fatSec = regStartSec + regSectorCount
  const totalSectors = fatSec + 1

  const buf = Buffer.alloc((1 + totalSectors) * sectorSize)

  // Header (v4)
  CFB_SIGNATURE.copy(buf, 0x00)
  buf.writeUInt16LE(0x003e, 0x18)
  buf.writeUInt16LE(4, 0x1a) // v4
  buf.writeUInt16LE(0xfffe, 0x1c)
  buf.writeUInt16LE(12, 0x1e) // sector shift 12 -> 4096 bytes
  buf.writeUInt16LE(6, 0x20) // mini sector shift 6 -> 64 bytes
  buf.writeUInt32LE(1, 0x28) // numDirectorySectors = 1
  buf.writeUInt32LE(1, 0x2c) // numFatSectors = 1
  buf.writeUInt32LE(dirSec, 0x30)
  buf.writeUInt32LE(4096, 0x38) // miniStreamCutoffSize
  buf.writeUInt32LE(miniFatSec, 0x3c)
  buf.writeUInt32LE(1, 0x40) // numMiniFatSectors = 1
  buf.writeUInt32LE(ENDOFCHAIN, 0x44)
  buf.writeUInt32LE(0, 0x48)
  buf.writeUInt32LE(fatSec, 0x4c)
  for (let i = 1; i < 109; i += 1) {
    buf.writeUInt32LE(FREESECT, 0x4c + i * 4)
  }

  // Directory entries (sector 0 -> offset 4096)
  const dirOff = (dirSec + 1) * sectorSize
  const writeDir = (
    idx: number,
    name: string,
    objType: number,
    color: number,
    left: number,
    right: number,
    child: number,
    startSec: number,
    size: number
  ): void => {
    const off = dirOff + idx * 128
    const nBuf = Buffer.from(name, 'utf16le')
    nBuf.copy(buf, off)
    buf.writeUInt16LE(nBuf.length + 2, off + 0x40)
    buf[off + 0x42] = objType
    buf[off + 0x43] = color
    buf.writeUInt32LE(left, off + 0x44)
    buf.writeUInt32LE(right, off + 0x48)
    buf.writeUInt32LE(child, off + 0x4c)
    buf.writeUInt32LE(startSec, off + 0x74)
    buf.writeUInt32LE(size >>> 0, off + 0x78)
    buf.writeUInt32LE(Math.floor(size / 0x100000000), off + 0x7c)
  }

  writeDir(0, 'Root Entry', 5, 1, NOSTREAM, NOSTREAM, 1, miniStreamSec, miniStreamBytes.length)
  // "Mini" (len 4) < "Regular" (len 7)
  writeDir(1, 'Mini', 2, 1, NOSTREAM, 2, NOSTREAM, 0, miniPayload.length)
  writeDir(2, 'Regular', 2, 0, NOSTREAM, NOSTREAM, NOSTREAM, regStartSec, regularPayload.length)

  // MiniFAT (sector 1)
  const miniFatOff = (miniFatSec + 1) * sectorSize
  for (let i = 0; i < sectorSize / 4; i += 1) {
    const val = i < miniSectorCount ? (i + 1 < miniSectorCount ? i + 1 : ENDOFCHAIN) : FREESECT
    buf.writeUInt32LE(val, miniFatOff + i * 4)
  }

  // MiniStream (sector 2)
  miniStreamBytes.copy(buf, (miniStreamSec + 1) * sectorSize)

  // Regular stream (sectors 3..)
  regularPayload.copy(buf, (regStartSec + 1) * sectorSize)

  // FAT (fatSec)
  const fatOff = (fatSec + 1) * sectorSize
  for (let i = 0; i < sectorSize / 4; i += 1) {
    buf.writeUInt32LE(FREESECT, fatOff + i * 4)
  }
  buf.writeUInt32LE(ENDOFCHAIN, fatOff + dirSec * 4)
  buf.writeUInt32LE(ENDOFCHAIN, fatOff + miniFatSec * 4)
  buf.writeUInt32LE(ENDOFCHAIN, fatOff + miniStreamSec * 4)
  for (let i = 0; i < regSectorCount; i += 1) {
    const next = i + 1 < regSectorCount ? regStartSec + i + 1 : ENDOFCHAIN
    buf.writeUInt32LE(next, fatOff + (regStartSec + i) * 4)
  }
  buf.writeUInt32LE(FATSECT, fatOff + fatSec * 4)

  return buf
}

describe('MS-CFB reader and writer', () => {
  it('detects CFB buffers with isCfbBuffer', () => {
    const valid = writeCfb([{ name: 'Workbook', data: Buffer.from('hello') }])
    expect(isCfbBuffer(valid)).toBe(true)
    expect(isCfbBuffer(CFB_SIGNATURE)).toBe(true)
    expect(isCfbBuffer(Buffer.from('PK\x03\x04not-a-cfb'))).toBe(false)
    expect(isCfbBuffer(Buffer.from([0xd0, 0xcf, 0x11]))).toBe(false)
    expect(isCfbBuffer(Buffer.alloc(0))).toBe(false)
  })

  it('round-trips a single mini-stream (< 4096 bytes) across mini-sector boundaries', () => {
    for (const size of [1, 63, 64, 65, 513, 4095]) {
      const payload = deterministicBytes(size, size + 1)
      const cfb = writeCfb([{ name: 'MiniStream', data: payload }])

      expect(isCfbBuffer(cfb)).toBe(true)
      expect(cfb.length % 512).toBe(0)
      // Verify MiniFAT and MiniStream were actually used in the header.
      expect(cfb.readUInt32LE(0x40)).toBeGreaterThan(0) // numMiniFatSectors

      const parsed = readCfb(cfb)
      expect(parsed.version).toBe(3)
      expect(parsed.sectorSize).toBe(512)
      expect(findCfbStream(parsed, 'MiniStream')).toEqual(payload)

      const root = parsed.entries.find((e) => e.type === 'root')
      expect(root).toBeDefined()
      expect(root!.size).toBe(Math.ceil(size / 64) * 64)
    }
  })

  it('round-trips an empty container and empty (0-byte) streams', () => {
    const emptyContainerBuf = writeCfb([])
    const emptyContainer = readCfb(emptyContainerBuf)
    expect(emptyContainer.entries).toHaveLength(1)
    expect(emptyContainer.entries[0].type).toBe('root')
    expect(emptyContainer.entries[0].childId).toBe(NOSTREAM)

    const zeroStreamBuf = writeCfb([{ name: 'Empty', data: Buffer.alloc(0) }])
    const parsed = readCfb(zeroStreamBuf)
    expect(hasCfbEntry(parsed, 'Empty')).toBe(true)
    expect(findCfbStream(parsed, 'Empty')).toEqual(Buffer.alloc(0))
  })

  it('places an exact 4096-byte boundary stream in regular sectors (not MiniStream)', () => {
    const payload = deterministicBytes(4096, 4096)
    const cfb = writeCfb([{ name: 'Workbook', data: payload }])

    // 4096 >= miniStreamCutoffSize (4096), so MiniFAT must be empty.
    expect(cfb.readUInt32LE(0x3c)).toBe(ENDOFCHAIN)
    expect(cfb.readUInt32LE(0x40)).toBe(0)

    const parsed = readCfb(cfb)
    const root = parsed.entries.find((e) => e.type === 'root')
    expect(root!.size).toBe(0)
    expect(findCfbStream(parsed, 'Workbook')).toEqual(payload)
  })

  it('round-trips a large multi-sector stream (> 100 KiB spanning multiple FAT sectors)', () => {
    // 200 KiB = 400 sectors -> needs 4 FAT sectors (400 / 128 > 3)
    const payload = deterministicBytes(200 * 1024 + 37, 999)
    const cfb = writeCfb([{ name: 'Workbook', data: payload }])

    expect(cfb.readUInt32LE(0x2c)).toBeGreaterThanOrEqual(4) // numFatSectors
    expect(cfb.readUInt32LE(0x48)).toBe(0) // numDifatSectors (<= 109 FAT sectors)

    const parsed = readCfb(cfb)
    const out = findCfbStream(parsed, 'Workbook')
    expect(out).not.toBeNull()
    expect(out!.length).toBe(payload.length)
    expect(out!.equals(payload)).toBe(true)
  })

  it('round-trips a very large stream requiring DIFAT sector chaining (> 109 FAT sectors)', () => {
    // 110 FAT sectors hold 14,080 sectors (~7.2 MiB). Use 7.5 MiB to require chained DIFAT sectors.
    const payload = deterministicBytes(7_500_000, 12345)
    const cfb = writeCfb([{ name: 'Workbook', data: payload }])

    const numFatSectors = cfb.readUInt32LE(0x2c)
    const firstDifatSector = cfb.readUInt32LE(0x44)
    const numDifatSectors = cfb.readUInt32LE(0x48)

    expect(numFatSectors).toBeGreaterThan(109)
    expect(numDifatSectors).toBeGreaterThanOrEqual(1)
    expect(firstDifatSector).not.toBe(ENDOFCHAIN)

    const parsed = readCfb(cfb)
    const out = findCfbStream(parsed, 'Workbook')
    expect(out).not.toBeNull()
    expect(out!.length).toBe(payload.length)
    expect(out!.equals(payload)).toBe(true)
  })

  it('round-trips mixed mini, regular, and empty streams together', () => {
    const workbook = deterministicBytes(12_345, 1)
    const summaryInfo = deterministicBytes(310, 2)
    const docSummary = deterministicBytes(128, 3)
    const compObj = deterministicBytes(4095, 4)
    const exactBoundary = deterministicBytes(4096, 5)
    const empty = Buffer.alloc(0)

    const cfb = writeCfb([
      { name: 'Workbook', data: workbook },
      { name: '\u0005SummaryInformation', data: summaryInfo },
      { name: '\u0005DocumentSummaryInformation', data: docSummary },
      { name: '\u0001CompObj', data: compObj },
      { name: 'Boundary', data: exactBoundary },
      { name: 'Zero', data: empty }
    ])

    const parsed = readCfb(cfb)
    assertValidRedBlackDirectoryTree(cfb, parsed)

    expect(findCfbStream(parsed, 'Workbook')).toEqual(workbook)
    expect(findCfbStream(parsed, '\u0005SummaryInformation')).toEqual(summaryInfo)
    expect(findCfbStream(parsed, '\u0005DocumentSummaryInformation')).toEqual(docSummary)
    expect(findCfbStream(parsed, '\u0001CompObj')).toEqual(compObj)
    expect(findCfbStream(parsed, 'Boundary')).toEqual(exactBoundary)
    expect(findCfbStream(parsed, 'Zero')).toEqual(empty)
  })

  it('builds a valid MS-CFB sorted Red-Black directory tree for varying stream counts', () => {
    const candidateNames = [
      'z',
      'A',
      'bb',
      'aa',
      'Workbook',
      'Book',
      '\u0005SummaryInformation',
      '\u0005DocumentSummaryInformation',
      'WordDocument',
      '1Table',
      '0Table',
      'Data',
      'Macros',
      'alpha',
      'BETA',
      'gamma',
      'delta',
      'epsilon',
      'zeta',
      'eta',
      'theta',
      'iota',
      'kappa',
      'lambda',
      'mu'
    ]

    for (const count of [0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 15, 16, 25]) {
      const inputs = candidateNames.slice(0, count).map((name, i) => ({
        name,
        data: deterministicBytes(i % 2 === 0 ? 100 + i * 7 : 4096 + i * 13, i + 10)
      }))
      const cfb = writeCfb(inputs)
      const parsed = readCfb(cfb)

      assertValidRedBlackDirectoryTree(cfb, parsed)

      for (const input of inputs) {
        expect(findCfbStream(parsed, input.name)).toEqual(input.data)
      }
    }
  })

  it('supports case-insensitive lookup via findCfbStream and hasCfbEntry', () => {
    const payload = Buffer.from('excel-biff8-stream-payload')
    const cfb = writeCfb([{ name: 'Workbook', data: payload }])
    const parsed = readCfb(cfb)

    expect(hasCfbEntry(parsed, 'Workbook')).toBe(true)
    expect(hasCfbEntry(parsed, 'workbook')).toBe(true)
    expect(hasCfbEntry(parsed, 'WORKBOOK')).toBe(true)
    expect(hasCfbEntry(parsed, 'root entry')).toBe(true)
    expect(hasCfbEntry(parsed, 'MissingStream')).toBe(false)

    expect(findCfbStream(parsed, 'Workbook')).toEqual(payload)
    expect(findCfbStream(parsed, 'workbook')).toEqual(payload)
    expect(findCfbStream(parsed, 'WORKBOOK')).toEqual(payload)
    // Root Entry is not a stream.
    expect(findCfbStream(parsed, 'Root Entry')).toBeNull()
    expect(findCfbStream(parsed, 'MissingStream')).toBeNull()
  })

  it('reads MS-CFB v4 containers (4096-byte sectors)', () => {
    const miniPayload = deterministicBytes(321, 77)
    const regularPayload = deterministicBytes(9000, 88)
    const v4Buf = buildMinimalV4Cfb(miniPayload, regularPayload)

    expect(isCfbBuffer(v4Buf)).toBe(true)
    const parsed = readCfb(v4Buf)
    expect(parsed.version).toBe(4)
    expect(parsed.sectorSize).toBe(4096)
    expect(findCfbStream(parsed, 'mini')).toEqual(miniPayload)
    expect(findCfbStream(parsed, 'REGULAR')).toEqual(regularPayload)
  })

  it('rejects bad signature, unsupported versions, and truncated buffers', () => {
    expect(() => readCfb(Buffer.alloc(0))).toThrow(/too short/i)
    expect(() => readCfb(Buffer.alloc(512))).toThrow(/bad signature/i)

    const valid = writeCfb([{ name: 'Workbook', data: deterministicBytes(6000, 5) }])

    // Corrupt signature
    const badSig = Buffer.from(valid)
    badSig[0] = 0x00
    expect(() => readCfb(badSig)).toThrow(/bad signature/i)

    // Unsupported version
    const badVer = Buffer.from(valid)
    badVer.writeUInt16LE(5, 0x1a)
    expect(() => readCfb(badVer)).toThrow(/unsupported cfb major version/i)

    // Invalid byte order
    const badOrder = Buffer.from(valid)
    badOrder.writeUInt16LE(0xfeff, 0x1c)
    expect(() => readCfb(badOrder)).toThrow(/byte order/i)

    // Truncated mid-file (drops last sector)
    const truncated = valid.subarray(0, valid.length - 256)
    expect(() => readCfb(truncated)).toThrow(/out-of-bounds|truncated|invalid/i)
  })

  it('detects cyclic FAT, MiniFAT, and DIFAT chains without hanging', () => {
    // 1) Cyclic regular FAT chain
    const regularCfb = writeCfb([{ name: 'Workbook', data: deterministicBytes(5000, 3) }])
    const fatSector = regularCfb.readUInt32LE(0x4c)
    const fatOffset = (fatSector + 1) * 512
    const dirOffset = (regularCfb.readUInt32LE(0x30) + 1) * 512
    const streamStartSector = regularCfb.readUInt32LE(dirOffset + 128 + 0x74)
    // Point streamStartSector's second sector back to streamStartSector
    const cyclicFat = Buffer.from(regularCfb)
    const secondSector = cyclicFat.readUInt32LE(fatOffset + streamStartSector * 4)
    cyclicFat.writeUInt32LE(streamStartSector, fatOffset + secondSector * 4)
    expect(() => readCfb(cyclicFat)).toThrow(/cyclic fat chain/i)

    // 2) Cyclic MiniFAT chain
    const miniCfb = writeCfb([{ name: 'Mini', data: deterministicBytes(200, 4) }])
    const firstMiniFatSec = miniCfb.readUInt32LE(0x3c)
    const miniFatOffset = (firstMiniFatSec + 1) * 512
    const cyclicMiniFat = Buffer.from(miniCfb)
    // Mini-sector 0 -> 1 -> 0
    cyclicMiniFat.writeUInt32LE(0, miniFatOffset + 1 * 4)
    expect(() => readCfb(cyclicMiniFat)).toThrow(/cyclic minifat chain/i)

    // 3) Cyclic DIFAT chain
    const cyclicDifat = Buffer.from(regularCfb)
    // Point firstDifatSector to sector 0 and set sector 0's last 4 bytes to 0 (self-cycle)
    cyclicDifat.writeUInt32LE(0, 0x44) // firstDifatSector = 0
    cyclicDifat.writeUInt32LE(2, 0x48) // numDifatSectors = 2
    const sec0Offset = (0 + 1) * 512
    cyclicDifat.writeUInt32LE(0, sec0Offset + 508)
    expect(() => readCfb(cyclicDifat)).toThrow(/cyclic difat chain/i)
  })

  it('validates stream names on writeCfb', () => {
    expect(() => writeCfb([{ name: '', data: Buffer.alloc(0) }])).toThrow(/empty/i)
    expect(() => writeCfb([{ name: 'a'.repeat(32), data: Buffer.alloc(0) }])).toThrow(/31/)
    expect(() => writeCfb([{ name: 'a'.repeat(31), data: Buffer.from('ok') }])).not.toThrow()

    for (const bad of ['foo/bar', 'foo\\bar', 'foo:bar', 'foo!bar', 'foo\0bar']) {
      expect(() => writeCfb([{ name: bad, data: Buffer.alloc(0) }])).toThrow(/forbidden/i)
    }

    expect(() =>
      writeCfb([
        { name: 'Workbook', data: Buffer.from('a') },
        { name: 'WORKBOOK', data: Buffer.from('b') }
      ])
    ).toThrow(/duplicate/i)
  })
})
