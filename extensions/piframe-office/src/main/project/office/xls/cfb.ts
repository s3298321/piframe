/**
 * Clean-room MS-CFB (OLE2 Compound File Binary Format) v3/v4 reader and v3 writer.
 * Implements header, DIFAT, FAT, MiniFAT, MiniStream, and Red-Black directory tree
 * handling using only Node.js `Buffer` with zero external dependencies.
 */

const CFB_SIGNATURE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])

const HEADER_MIN_BYTES = 512
const HEADER_DIFAT_COUNT = 109
const HEADER_DIFAT_OFFSET = 0x4c
const DIRECTORY_ENTRY_SIZE = 128

const V3_SECTOR_SHIFT = 9
const V3_SECTOR_SIZE = 512
const V4_SECTOR_SHIFT = 12
const V4_SECTOR_SIZE = 4096
const MINI_SECTOR_SHIFT = 6
const MINI_SECTOR_SIZE = 64
const MINI_STREAM_CUTOFF = 4096
const V3_MAX_STREAM_SIZE = 0x80000000

const BYTE_ORDER_LITTLE_ENDIAN = 0xfffe
const MINOR_VERSION_DEFAULT = 0x003e

const MAXREGSECT = 0xfffffffa
const DIFSECT = 0xfffffffc
const FATSECT = 0xfffffffd
const ENDOFCHAIN = 0xfffffffe
const FREESECT = 0xffffffff
const NOSTREAM = 0xffffffff

const OBJ_TYPE_EMPTY = 0x00
const OBJ_TYPE_STORAGE = 0x01
const OBJ_TYPE_STREAM = 0x02
const OBJ_TYPE_ROOT = 0x05

const COLOR_RED = 0x00
const COLOR_BLACK = 0x01

const FORBIDDEN_NAME_RE = /[/\\:!\0]/

export interface CfbEntry {
  name: string
  type: 'root' | 'storage' | 'stream'
  size: number
  data: Buffer
  entryId: number
  leftSiblingId: number
  rightSiblingId: number
  childId: number
}

export interface CfbContainer {
  version: 3 | 4
  sectorSize: 512 | 4096
  entries: CfbEntry[]
}

export interface CfbWriteStream {
  name: string
  data: Buffer
}

interface ParsedHeader {
  version: 3 | 4
  sectorSize: 512 | 4096
  numDirectorySectors: number
  numFatSectors: number
  firstDirectorySector: number
  miniStreamCutoff: number
  firstMiniFatSector: number
  numMiniFatSectors: number
  firstDifatSector: number
  numDifatSectors: number
}

interface RawDirectoryEntry {
  entryId: number
  name: string
  type: 'root' | 'storage' | 'stream'
  leftSiblingId: number
  rightSiblingId: number
  childId: number
  startSector: number
  size: number
}

interface PreparedStream {
  name: string
  data: Buffer
  storage:
    | { kind: 'empty' }
    | { kind: 'mini'; startMiniSector: number }
    | { kind: 'regular'; startSector: number }
}

interface RbTreeNodeLinks {
  color: number
  leftSiblingId: number
  rightSiblingId: number
}

/** Returns true if `buf` begins with the 8-byte MS-CFB signature. */
export function isCfbBuffer(buf: Buffer): boolean {
  return buf.length >= CFB_SIGNATURE.length && buf.subarray(0, CFB_SIGNATURE.length).equals(CFB_SIGNATURE)
}

/** Parses an MS-CFB v3 or v4 binary container into its directory entries and stream payloads. */
export function readCfb(buf: Buffer): CfbContainer {
  const header = parseHeader(buf)
  const totalRegularSectors = Math.floor((buf.length - header.sectorSize) / header.sectorSize)

  if (header.numFatSectors === 0 || header.numFatSectors > totalRegularSectors) {
    throw new Error(`Invalid CFB FAT sector count: ${header.numFatSectors}`)
  }
  if (header.numDifatSectors > totalRegularSectors) {
    throw new Error(`Invalid CFB DIFAT sector count: ${header.numDifatSectors}`)
  }
  if (header.numMiniFatSectors > totalRegularSectors) {
    throw new Error(`Invalid CFB MiniFAT sector count: ${header.numMiniFatSectors}`)
  }

  const fatSectorIds = readDifat(buf, header, totalRegularSectors)
  const fat = readFat(buf, header.sectorSize, fatSectorIds, totalRegularSectors)

  const dirBytes = readSectorChain(
    buf,
    fat,
    header.firstDirectorySector,
    header.sectorSize,
    totalRegularSectors,
    'directory'
  )
  if (dirBytes.length < DIRECTORY_ENTRY_SIZE || dirBytes.length % DIRECTORY_ENTRY_SIZE !== 0) {
    throw new Error(`Invalid CFB directory stream length: ${dirBytes.length}`)
  }

  const rawEntries = parseDirectoryEntries(dirBytes, header.version)
  const rootRaw = rawEntries.find((entry) => entry.entryId === 0 && entry.type === 'root')
  if (rootRaw === undefined) {
    throw new Error('Invalid CFB container: missing Root Entry at directory index 0')
  }

  const miniFat = readMiniFat(buf, fat, header, totalRegularSectors)
  const miniStream = readMiniStream(buf, fat, rootRaw, header.sectorSize, totalRegularSectors)

  const entries: CfbEntry[] = rawEntries.map((raw) => {
    let data: Buffer
    if (raw.type !== 'stream' || raw.size === 0) {
      data = Buffer.alloc(0)
    } else if (raw.size < header.miniStreamCutoff) {
      data = readMiniSectorChain(miniStream, miniFat, raw.startSector, raw.size, raw.name)
    } else {
      const chainBytes = readSectorChain(
        buf,
        fat,
        raw.startSector,
        header.sectorSize,
        totalRegularSectors,
        `stream "${raw.name}"`
      )
      if (chainBytes.length < raw.size) {
        throw new Error(
          `CFB stream "${raw.name}" truncated: expected ${raw.size} bytes, got ${chainBytes.length}`
        )
      }
      data = Buffer.from(chainBytes.subarray(0, raw.size))
    }

    return {
      name: raw.name,
      type: raw.type,
      size: raw.size,
      data,
      entryId: raw.entryId,
      leftSiblingId: raw.leftSiblingId,
      rightSiblingId: raw.rightSiblingId,
      childId: raw.childId
    }
  })

  return {
    version: header.version,
    sectorSize: header.sectorSize,
    entries
  }
}

/** Finds a stream entry by case-insensitive name and returns its payload, or `null` if absent. */
export function findCfbStream(container: CfbContainer, name: string): Buffer | null {
  const target = name.toLowerCase()
  for (const entry of container.entries) {
    if (entry.type === 'stream' && entry.name.toLowerCase() === target) {
      return entry.data
    }
  }
  return null
}

/** Returns true if any directory entry (root, storage, or stream) matches `name` case-insensitively. */
export function hasCfbEntry(container: CfbContainer, name: string): boolean {
  const target = name.toLowerCase()
  return container.entries.some((entry) => entry.name.toLowerCase() === target)
}

/** Builds a spec-compliant MS-CFB v3 binary container from the provided streams. */
export function writeCfb(streams: readonly CfbWriteStream[]): Buffer {
  validateWriteStreams(streams)

  const sortedStreams = [...streams].sort((a, b) => compareCfbNames(a.name, b.name))

  // Step 1: Allocate mini-streams and assemble MiniStream + MiniFAT.
  const miniFatEntries: number[] = []
  const miniChunks: Buffer[] = []
  let nextMiniSector = 0

  const prepared: PreparedStream[] = sortedStreams.map((stream) => {
    if (stream.data.length === 0) {
      return { name: stream.name, data: stream.data, storage: { kind: 'empty' } }
    }
    if (stream.data.length < MINI_STREAM_CUTOFF) {
      const startMiniSector = nextMiniSector
      const sectorCount = Math.ceil(stream.data.length / MINI_SECTOR_SIZE)
      for (let i = 0; i < sectorCount; i += 1) {
        const current = startMiniSector + i
        miniFatEntries.push(i + 1 < sectorCount ? current + 1 : ENDOFCHAIN)
      }
      const padded = Buffer.alloc(sectorCount * MINI_SECTOR_SIZE)
      stream.data.copy(padded, 0)
      miniChunks.push(padded)
      nextMiniSector += sectorCount
      return { name: stream.name, data: stream.data, storage: { kind: 'mini', startMiniSector } }
    }
    // Regular sector start will be assigned once directory/MiniFAT/MiniStream sectors are laid out.
    return { name: stream.name, data: stream.data, storage: { kind: 'regular', startSector: 0 } }
  })

  const miniStreamBytes = miniChunks.length > 0 ? Buffer.concat(miniChunks) : Buffer.alloc(0)
  const miniStreamByteLength = miniStreamBytes.length

  const entriesPerFatSector = V3_SECTOR_SIZE / 4
  const difatEntriesPerSector = entriesPerFatSector - 1
  const dirEntriesPerSector = V3_SECTOR_SIZE / DIRECTORY_ENTRY_SIZE

  const numDirectorySectors = Math.ceil((1 + prepared.length) / dirEntriesPerSector)
  const numMiniFatSectors =
    miniFatEntries.length > 0 ? Math.ceil(miniFatEntries.length / entriesPerFatSector) : 0
  const numMiniStreamSectors =
    miniStreamByteLength > 0 ? Math.ceil(miniStreamByteLength / V3_SECTOR_SIZE) : 0

  // Step 2: Assign sequential regular sector indices for data regions.
  let cursorSector = 0
  const firstDirectorySector = cursorSector
  cursorSector += numDirectorySectors

  const firstMiniFatSector = numMiniFatSectors > 0 ? cursorSector : ENDOFCHAIN
  cursorSector += numMiniFatSectors

  const firstMiniStreamSector = numMiniStreamSectors > 0 ? cursorSector : ENDOFCHAIN
  cursorSector += numMiniStreamSectors

  for (const item of prepared) {
    if (item.storage.kind === 'regular') {
      item.storage.startSector = cursorSector
      cursorSector += Math.ceil(item.data.length / V3_SECTOR_SIZE)
    }
  }

  const dataSectorCount = cursorSector

  // Step 3: Solve fixed-point count of FAT and DIFAT sectors.
  let numFatSectors = 1
  let numDifatSectors = 0
  while (true) {
    const totalSectors = dataSectorCount + numFatSectors + numDifatSectors
    const neededFat = Math.max(1, Math.ceil(totalSectors / entriesPerFatSector))
    const neededDifat =
      neededFat > HEADER_DIFAT_COUNT
        ? Math.ceil((neededFat - HEADER_DIFAT_COUNT) / difatEntriesPerSector)
        : 0
    if (neededFat === numFatSectors && neededDifat === numDifatSectors) {
      break
    }
    numFatSectors = neededFat
    numDifatSectors = neededDifat
  }

  const firstFatSector = dataSectorCount
  const firstDifatSector = numDifatSectors > 0 ? firstFatSector + numFatSectors : ENDOFCHAIN
  const totalSectors = dataSectorCount + numFatSectors + numDifatSectors

  // Step 4: Populate FAT table.
  const fat = new Uint32Array(numFatSectors * entriesPerFatSector)
  fat.fill(FREESECT)

  writeContiguousFatChain(fat, firstDirectorySector, numDirectorySectors)
  if (numMiniFatSectors > 0) {
    writeContiguousFatChain(fat, firstMiniFatSector, numMiniFatSectors)
  }
  if (numMiniStreamSectors > 0) {
    writeContiguousFatChain(fat, firstMiniStreamSector, numMiniStreamSectors)
  }
  for (const item of prepared) {
    if (item.storage.kind === 'regular') {
      const count = Math.ceil(item.data.length / V3_SECTOR_SIZE)
      writeContiguousFatChain(fat, item.storage.startSector, count)
    }
  }
  for (let i = 0; i < numFatSectors; i += 1) {
    fat[firstFatSector + i] = FATSECT
  }
  for (let i = 0; i < numDifatSectors; i += 1) {
    fat[firstDifatSector + i] = DIFSECT
  }

  // Step 5: Allocate final output buffer and write header + all sectors.
  const out = Buffer.alloc((1 + totalSectors) * V3_SECTOR_SIZE)

  // Header
  CFB_SIGNATURE.copy(out, 0x00)
  out.writeUInt16LE(MINOR_VERSION_DEFAULT, 0x18)
  out.writeUInt16LE(3, 0x1a)
  out.writeUInt16LE(BYTE_ORDER_LITTLE_ENDIAN, 0x1c)
  out.writeUInt16LE(V3_SECTOR_SHIFT, 0x1e)
  out.writeUInt16LE(MINI_SECTOR_SHIFT, 0x20)
  out.writeUInt32LE(0, 0x28) // numDirectorySectors MUST be 0 for v3
  out.writeUInt32LE(numFatSectors, 0x2c)
  out.writeUInt32LE(firstDirectorySector, 0x30)
  out.writeUInt32LE(0, 0x34) // transaction signature
  out.writeUInt32LE(MINI_STREAM_CUTOFF, 0x38)
  out.writeUInt32LE(firstMiniFatSector, 0x3c)
  out.writeUInt32LE(numMiniFatSectors, 0x40)
  out.writeUInt32LE(firstDifatSector, 0x44)
  out.writeUInt32LE(numDifatSectors, 0x48)

  // Inline DIFAT entries (109 slots in header)
  for (let i = 0; i < HEADER_DIFAT_COUNT; i += 1) {
    const value = i < numFatSectors ? firstFatSector + i : FREESECT
    out.writeUInt32LE(value, HEADER_DIFAT_OFFSET + i * 4)
  }

  // Chained DIFAT sectors (when numFatSectors > 109)
  for (let d = 0; d < numDifatSectors; d += 1) {
    const sectorOffset = (firstDifatSector + d + 1) * V3_SECTOR_SIZE
    for (let slot = 0; slot < difatEntriesPerSector; slot += 1) {
      const fatIndex = HEADER_DIFAT_COUNT + d * difatEntriesPerSector + slot
      const value = fatIndex < numFatSectors ? firstFatSector + fatIndex : FREESECT
      out.writeUInt32LE(value, sectorOffset + slot * 4)
    }
    const nextDifat = d + 1 < numDifatSectors ? firstDifatSector + d + 1 : ENDOFCHAIN
    out.writeUInt32LE(nextDifat, sectorOffset + difatEntriesPerSector * 4)
  }

  // Directory sectors (Red-Black Tree over sorted streams)
  const { rootChildId, links } = buildRedBlackTree(prepared.length)
  const dirBaseOffset = (firstDirectorySector + 1) * V3_SECTOR_SIZE
  const totalDirSlots = numDirectorySectors * dirEntriesPerSector

  // Initialize unused trailing directory slots with NOSTREAM sibling/child IDs
  for (let slot = 1 + prepared.length; slot < totalDirSlots; slot += 1) {
    const entryOffset = dirBaseOffset + slot * DIRECTORY_ENTRY_SIZE
    out.writeUInt32LE(NOSTREAM, entryOffset + 0x44)
    out.writeUInt32LE(NOSTREAM, entryOffset + 0x48)
    out.writeUInt32LE(NOSTREAM, entryOffset + 0x4c)
  }

  writeDirectoryEntry(out, dirBaseOffset, {
    name: 'Root Entry',
    objectType: OBJ_TYPE_ROOT,
    color: COLOR_BLACK,
    leftSiblingId: NOSTREAM,
    rightSiblingId: NOSTREAM,
    childId: rootChildId,
    startSector: firstMiniStreamSector,
    size: miniStreamByteLength
  })

  for (let i = 0; i < prepared.length; i += 1) {
    const item = prepared[i]
    const nodeLinks = links[i]
    const startSector =
      item.storage.kind === 'empty'
        ? ENDOFCHAIN
        : item.storage.kind === 'mini'
          ? item.storage.startMiniSector
          : item.storage.startSector

    writeDirectoryEntry(out, dirBaseOffset + (i + 1) * DIRECTORY_ENTRY_SIZE, {
      name: item.name,
      objectType: OBJ_TYPE_STREAM,
      color: nodeLinks.color,
      leftSiblingId: nodeLinks.leftSiblingId,
      rightSiblingId: nodeLinks.rightSiblingId,
      childId: NOSTREAM,
      startSector,
      size: item.data.length
    })
  }

  // MiniFAT sectors
  if (numMiniFatSectors > 0) {
    const miniFatBaseOffset = (firstMiniFatSector + 1) * V3_SECTOR_SIZE
    const totalMiniFatSlots = numMiniFatSectors * entriesPerFatSector
    for (let i = 0; i < totalMiniFatSlots; i += 1) {
      const value = i < miniFatEntries.length ? miniFatEntries[i] : FREESECT
      out.writeUInt32LE(value, miniFatBaseOffset + i * 4)
    }
  }

  // MiniStream sectors
  if (numMiniStreamSectors > 0) {
    const miniStreamBaseOffset = (firstMiniStreamSector + 1) * V3_SECTOR_SIZE
    miniStreamBytes.copy(out, miniStreamBaseOffset)
  }

  // Regular stream sectors
  for (const item of prepared) {
    if (item.storage.kind === 'regular') {
      const streamOffset = (item.storage.startSector + 1) * V3_SECTOR_SIZE
      item.data.copy(out, streamOffset)
    }
  }

  // FAT sectors
  const fatBaseOffset = (firstFatSector + 1) * V3_SECTOR_SIZE
  for (let i = 0; i < fat.length; i += 1) {
    out.writeUInt32LE(fat[i], fatBaseOffset + i * 4)
  }

  return out
}

function parseHeader(buf: Buffer): ParsedHeader {
  if (buf.length < HEADER_MIN_BYTES) {
    throw new Error(`Invalid CFB container: buffer too short (${buf.length} bytes)`)
  }
  if (!isCfbBuffer(buf)) {
    throw new Error('Invalid CFB container: bad signature')
  }

  const byteOrder = buf.readUInt16LE(0x1c)
  if (byteOrder !== BYTE_ORDER_LITTLE_ENDIAN) {
    throw new Error(`Unsupported CFB byte order: 0x${byteOrder.toString(16)}`)
  }

  const majorVersion = buf.readUInt16LE(0x1a)
  const sectorShift = buf.readUInt16LE(0x1e)
  let version: 3 | 4
  let sectorSize: 512 | 4096

  if (majorVersion === 3) {
    if (sectorShift !== V3_SECTOR_SHIFT) {
      throw new Error(`Invalid CFB v3 sector shift: ${sectorShift}`)
    }
    version = 3
    sectorSize = V3_SECTOR_SIZE
  } else if (majorVersion === 4) {
    if (sectorShift !== V4_SECTOR_SHIFT) {
      throw new Error(`Invalid CFB v4 sector shift: ${sectorShift}`)
    }
    if (buf.length < V4_SECTOR_SIZE) {
      throw new Error(`Invalid CFB v4 container: buffer too short for 4096-byte header (${buf.length} bytes)`)
    }
    version = 4
    sectorSize = V4_SECTOR_SIZE
  } else {
    throw new Error(`Unsupported CFB major version: ${majorVersion}`)
  }

  const miniSectorShift = buf.readUInt16LE(0x20)
  if (miniSectorShift !== MINI_SECTOR_SHIFT) {
    throw new Error(`Invalid CFB mini-sector shift: ${miniSectorShift}`)
  }

  const miniStreamCutoff = buf.readUInt32LE(0x38)
  if (miniStreamCutoff !== MINI_STREAM_CUTOFF) {
    throw new Error(`Invalid CFB mini-stream cutoff size: ${miniStreamCutoff}`)
  }

  return {
    version,
    sectorSize,
    numDirectorySectors: buf.readUInt32LE(0x28),
    numFatSectors: buf.readUInt32LE(0x2c),
    firstDirectorySector: buf.readUInt32LE(0x30),
    miniStreamCutoff,
    firstMiniFatSector: buf.readUInt32LE(0x3c),
    numMiniFatSectors: buf.readUInt32LE(0x40),
    firstDifatSector: buf.readUInt32LE(0x44),
    numDifatSectors: buf.readUInt32LE(0x48)
  }
}

function readDifat(buf: Buffer, header: ParsedHeader, totalRegularSectors: number): number[] {
  const fatSectorIds: number[] = []

  for (let i = 0; i < HEADER_DIFAT_COUNT && fatSectorIds.length < header.numFatSectors; i += 1) {
    const secId = buf.readUInt32LE(HEADER_DIFAT_OFFSET + i * 4)
    if (secId === FREESECT || secId === ENDOFCHAIN) {
      continue
    }
    assertValidSectorId(secId, totalRegularSectors, 'DIFAT header')
    fatSectorIds.push(secId)
  }

  if (header.numDifatSectors > 0) {
    const entriesPerDifat = header.sectorSize / 4 - 1
    const visited = new Set<number>()
    let current = header.firstDifatSector
    let steps = 0

    while (current !== ENDOFCHAIN && current !== FREESECT && steps < header.numDifatSectors) {
      if (visited.has(current)) {
        throw new Error(`Cyclic DIFAT chain detected at sector ${current}`)
      }
      assertValidSectorId(current, totalRegularSectors, 'DIFAT chain')
      visited.add(current)

      const sectorOffset = (current + 1) * header.sectorSize
      for (let i = 0; i < entriesPerDifat && fatSectorIds.length < header.numFatSectors; i += 1) {
        const secId = buf.readUInt32LE(sectorOffset + i * 4)
        if (secId === FREESECT || secId === ENDOFCHAIN) {
          continue
        }
        assertValidSectorId(secId, totalRegularSectors, 'DIFAT sector')
        fatSectorIds.push(secId)
      }

      current = buf.readUInt32LE(sectorOffset + entriesPerDifat * 4)
      steps += 1
    }
  }

  if (fatSectorIds.length < header.numFatSectors) {
    throw new Error(
      `CFB DIFAT truncated: expected ${header.numFatSectors} FAT sectors, found ${fatSectorIds.length}`
    )
  }

  return fatSectorIds
}

function readFat(
  buf: Buffer,
  sectorSize: number,
  fatSectorIds: readonly number[],
  totalRegularSectors: number
): Uint32Array {
  const entriesPerSector = sectorSize / 4
  const fat = new Uint32Array(fatSectorIds.length * entriesPerSector)

  for (let s = 0; s < fatSectorIds.length; s += 1) {
    const secId = fatSectorIds[s]
    assertValidSectorId(secId, totalRegularSectors, 'FAT')
    const sectorOffset = (secId + 1) * sectorSize
    const fatOffset = s * entriesPerSector
    for (let i = 0; i < entriesPerSector; i += 1) {
      fat[fatOffset + i] = buf.readUInt32LE(sectorOffset + i * 4)
    }
  }

  return fat
}

function readSectorChain(
  buf: Buffer,
  fat: Uint32Array,
  startSector: number,
  sectorSize: number,
  totalRegularSectors: number,
  label: string
): Buffer {
  if (startSector === ENDOFCHAIN || startSector === FREESECT) {
    return Buffer.alloc(0)
  }

  const visited = new Set<number>()
  const chunks: Buffer[] = []
  let current = startSector

  while (current !== ENDOFCHAIN) {
    if (visited.has(current)) {
      throw new Error(`Cyclic FAT chain detected in ${label} at sector ${current}`)
    }
    assertValidSectorId(current, totalRegularSectors, label)
    if (current >= fat.length) {
      throw new Error(`CFB ${label} sector ${current} exceeds FAT table length ${fat.length}`)
    }

    visited.add(current)
    const offset = (current + 1) * sectorSize
    chunks.push(buf.subarray(offset, offset + sectorSize))
    current = fat[current]
  }

  return chunks.length === 1 ? Buffer.from(chunks[0]) : Buffer.concat(chunks)
}

function parseDirectoryEntries(dirBytes: Buffer, version: 3 | 4): RawDirectoryEntry[] {
  const entryCount = dirBytes.length / DIRECTORY_ENTRY_SIZE
  const entries: RawDirectoryEntry[] = []

  for (let entryId = 0; entryId < entryCount; entryId += 1) {
    const base = entryId * DIRECTORY_ENTRY_SIZE
    const objectType = dirBytes[base + 0x42]
    if (objectType === OBJ_TYPE_EMPTY) {
      continue
    }

    let type: 'root' | 'storage' | 'stream'
    if (objectType === OBJ_TYPE_ROOT) {
      type = 'root'
    } else if (objectType === OBJ_TYPE_STORAGE) {
      type = 'storage'
    } else if (objectType === OBJ_TYPE_STREAM) {
      type = 'stream'
    } else {
      throw new Error(`Invalid CFB directory object type 0x${objectType.toString(16)} at entry ${entryId}`)
    }

    const nameLength = dirBytes.readUInt16LE(base + 0x40)
    if (nameLength > 64 || nameLength % 2 !== 0) {
      throw new Error(`Invalid CFB directory entry name length ${nameLength} at entry ${entryId}`)
    }
    const nameByteLen = nameLength >= 2 ? nameLength - 2 : 0
    const name = dirBytes.subarray(base, base + nameByteLen).toString('utf16le')

    const leftSiblingId = dirBytes.readUInt32LE(base + 0x44)
    const rightSiblingId = dirBytes.readUInt32LE(base + 0x48)
    const childId = dirBytes.readUInt32LE(base + 0x4c)
    const startSector = dirBytes.readUInt32LE(base + 0x74)
    const sizeLow = dirBytes.readUInt32LE(base + 0x78)
    const sizeHigh = dirBytes.readUInt32LE(base + 0x7c)

    let size: number
    if (version === 3) {
      // MS-CFB 2.6.1: high 32 bits of Stream Size MUST be ignored for v3 files.
      size = sizeLow
    } else {
      size = sizeLow + sizeHigh * 0x100000000
      if (!Number.isSafeInteger(size)) {
        throw new Error(`CFB v4 stream "${name}" size exceeds safe integer range`)
      }
    }

    entries.push({
      entryId,
      name,
      type,
      leftSiblingId,
      rightSiblingId,
      childId,
      startSector,
      size
    })
  }

  return entries
}

function readMiniFat(
  buf: Buffer,
  fat: Uint32Array,
  header: ParsedHeader,
  totalRegularSectors: number
): Uint32Array {
  if (
    header.numMiniFatSectors === 0 ||
    header.firstMiniFatSector === ENDOFCHAIN ||
    header.firstMiniFatSector === FREESECT
  ) {
    return new Uint32Array(0)
  }

  const miniFatBytes = readSectorChain(
    buf,
    fat,
    header.firstMiniFatSector,
    header.sectorSize,
    totalRegularSectors,
    'MiniFAT'
  )
  const count = Math.floor(miniFatBytes.length / 4)
  const miniFat = new Uint32Array(count)
  for (let i = 0; i < count; i += 1) {
    miniFat[i] = miniFatBytes.readUInt32LE(i * 4)
  }
  return miniFat
}

function readMiniStream(
  buf: Buffer,
  fat: Uint32Array,
  root: RawDirectoryEntry,
  sectorSize: number,
  totalRegularSectors: number
): Buffer {
  if (root.size === 0 || root.startSector === ENDOFCHAIN || root.startSector === FREESECT) {
    return Buffer.alloc(0)
  }
  const chainBytes = readSectorChain(
    buf,
    fat,
    root.startSector,
    sectorSize,
    totalRegularSectors,
    'MiniStream'
  )
  if (chainBytes.length < root.size) {
    throw new Error(`CFB MiniStream truncated: expected ${root.size} bytes, got ${chainBytes.length}`)
  }
  return chainBytes.subarray(0, root.size)
}

function readMiniSectorChain(
  miniStream: Buffer,
  miniFat: Uint32Array,
  startMiniSector: number,
  expectedSize: number,
  streamName: string
): Buffer {
  if (startMiniSector === ENDOFCHAIN || startMiniSector === FREESECT) {
    throw new Error(`CFB mini-stream "${streamName}" has no sectors for ${expectedSize} bytes`)
  }

  const totalMiniSectors = Math.ceil(miniStream.length / MINI_SECTOR_SIZE)
  const visited = new Set<number>()
  const chunks: Buffer[] = []
  let current = startMiniSector

  while (current !== ENDOFCHAIN) {
    if (visited.has(current)) {
      throw new Error(`Cyclic MiniFAT chain detected in stream "${streamName}" at mini-sector ${current}`)
    }
    if (current > MAXREGSECT || current >= totalMiniSectors) {
      throw new Error(
        `CFB mini-stream "${streamName}" mini-sector ${current} is out of MiniStream bounds (${totalMiniSectors})`
      )
    }
    if (current >= miniFat.length) {
      throw new Error(
        `CFB mini-stream "${streamName}" mini-sector ${current} exceeds MiniFAT length ${miniFat.length}`
      )
    }

    visited.add(current)
    const offset = current * MINI_SECTOR_SIZE
    chunks.push(miniStream.subarray(offset, Math.min(offset + MINI_SECTOR_SIZE, miniStream.length)))
    current = miniFat[current]
  }

  const combined = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks)
  if (combined.length < expectedSize) {
    throw new Error(
      `CFB mini-stream "${streamName}" truncated: expected ${expectedSize} bytes, got ${combined.length}`
    )
  }
  return Buffer.from(combined.subarray(0, expectedSize))
}

function assertValidSectorId(sectorId: number, totalRegularSectors: number, context: string): void {
  if (sectorId > MAXREGSECT || sectorId >= totalRegularSectors) {
    throw new Error(
      `CFB ${context} references out-of-bounds sector 0x${sectorId.toString(16)} (available: ${totalRegularSectors})`
    )
  }
}

function validateWriteStreams(streams: readonly CfbWriteStream[]): void {
  const seenUpper = new Set<string>()
  for (const stream of streams) {
    if (stream.name.length === 0) {
      throw new Error('CFB stream name must not be empty')
    }
    if (stream.name.length > 31) {
      throw new Error(`CFB stream name "${stream.name}" exceeds maximum length of 31 UTF-16 code units`)
    }
    if (FORBIDDEN_NAME_RE.test(stream.name)) {
      throw new Error(`CFB stream name "${stream.name}" contains forbidden character (/ \\ : ! or NUL)`)
    }
    if (stream.data.length > V3_MAX_STREAM_SIZE) {
      throw new Error(`CFB v3 stream "${stream.name}" exceeds maximum size of 2 GiB`)
    }
    const key = toCfbUpperCase(stream.name)
    if (seenUpper.has(key)) {
      throw new Error(`Duplicate CFB stream name (case-insensitive): "${stream.name}"`)
    }
    seenUpper.add(key)
  }
}

function charCodeToCfbUpper(code: number): number {
  if (code >= 0x61 && code <= 0x7a) {
    return code - 0x20
  }
  if (code < 0x80) {
    return code
  }
  const upper = String.fromCharCode(code).toUpperCase()
  return upper.length === 1 ? upper.charCodeAt(0) : code
}

function toCfbUpperCase(name: string): string {
  let out = ''
  for (let i = 0; i < name.length; i += 1) {
    out += String.fromCharCode(charCodeToCfbUpper(name.charCodeAt(i)))
  }
  return out
}

/** MS-CFB 2.6.4 directory entry comparison: shorter UTF-16 length first, then uppercase code unit order. */
function compareCfbNames(a: string, b: string): number {
  if (a.length !== b.length) {
    return a.length - b.length
  }
  for (let i = 0; i < a.length; i += 1) {
    const ua = charCodeToCfbUpper(a.charCodeAt(i))
    const ub = charCodeToCfbUpper(b.charCodeAt(i))
    if (ua !== ub) {
      return ua - ub
    }
  }
  return 0
}

/**
 * Builds a balanced Red-Black Tree over `count` sorted stream entries (directory IDs `1..count`).
 * Nodes at maximum depth (when `maxDepth > 0`) are colored RED; all shallower nodes are BLACK,
 * guaranteeing root is BLACK, no adjacent RED nodes, and uniform black-height on every path.
 */
function buildRedBlackTree(count: number): { rootChildId: number; links: RbTreeNodeLinks[] } {
  if (count === 0) {
    return { rootChildId: NOSTREAM, links: [] }
  }

  const links: RbTreeNodeLinks[] = Array.from({ length: count }, () => ({
    color: COLOR_BLACK,
    leftSiblingId: NOSTREAM,
    rightSiblingId: NOSTREAM
  }))
  const maxDepth = Math.floor(Math.log2(count))

  function buildSubtree(lo: number, hi: number, depth: number): number {
    if (lo > hi) {
      return NOSTREAM
    }
    const mid = (lo + hi) >>> 1
    links[mid] = {
      color: maxDepth > 0 && depth === maxDepth ? COLOR_RED : COLOR_BLACK,
      leftSiblingId: buildSubtree(lo, mid - 1, depth + 1),
      rightSiblingId: buildSubtree(mid + 1, hi, depth + 1)
    }
    return mid + 1
  }

  const rootChildId = buildSubtree(0, count - 1, 0)
  return { rootChildId, links }
}

function writeContiguousFatChain(fat: Uint32Array, startSector: number, sectorCount: number): void {
  for (let i = 0; i < sectorCount; i += 1) {
    fat[startSector + i] = i + 1 < sectorCount ? startSector + i + 1 : ENDOFCHAIN
  }
}

interface DirectoryEntryWriteArgs {
  name: string
  objectType: number
  color: number
  leftSiblingId: number
  rightSiblingId: number
  childId: number
  startSector: number
  size: number
}

function writeDirectoryEntry(buf: Buffer, offset: number, entry: DirectoryEntryWriteArgs): void {
  const nameBuf = Buffer.from(entry.name, 'utf16le')
  nameBuf.copy(buf, offset)
  // Two-byte UTF-16LE NUL terminator is already zero-initialized in `buf`.
  buf.writeUInt16LE(nameBuf.length + 2, offset + 0x40)
  buf[offset + 0x42] = entry.objectType
  buf[offset + 0x43] = entry.color
  buf.writeUInt32LE(entry.leftSiblingId, offset + 0x44)
  buf.writeUInt32LE(entry.rightSiblingId, offset + 0x48)
  buf.writeUInt32LE(entry.childId, offset + 0x4c)
  buf.writeUInt32LE(entry.startSector, offset + 0x74)
  buf.writeUInt32LE(entry.size, offset + 0x78)
  buf.writeUInt32LE(0, offset + 0x7c)
}
