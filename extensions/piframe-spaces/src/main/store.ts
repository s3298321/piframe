/**
 * Local-only, atomic, file-backed store for `piframe-spaces` shared between
 * Electron Main RPC handlers and the zero-dependency Pi CLI extension.
 * Uses only Node built-ins plus `src/shared/*`.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { FURNITURE_CATALOG } from '../shared/catalog'
import { computeScenarioDiff } from '../shared/diff'
import {
  computeUtilityPositionOnWall,
  detectClosedRooms,
  pointInPolygon,
  polygonAreaSqMm,
  projectUtilityOntoWall,
  validateOpeningOnWall,
  wallLengthMm,
  wallTangentAndNormals
} from '../shared/geometry'
import {
  ALLOWED_MODEL_EXTENSIONS,
  ALLOWED_TRACE_EXTENSIONS,
  MAX_GLB_MODEL_BYTES,
  MAX_TRACE_IMAGE_BYTES,
  SPACES_REL_ROOT,
  type Annotation,
  type Floor,
  type FurnitureCategory,
  type FurnitureItem,
  type FurnitureMaterial,
  type FurniturePreset,
  type Opening,
  type OpeningKind,
  type Point2D,
  type Point3DMm,
  type Room,
  type RoomCategory,
  type ScenarioDiff,
  type ScenarioDocument,
  type ScenarioSummary,
  type SpaceKind,
  type SpaceRecord,
  type SpaceSummary,
  type SpacesIndexFile,
  type SurfaceFinish,
  type TraceUnderlay,
  type UtilityMounting,
  type UtilityPoint,
  type UtilityPointKind,
  type UtilityRun,
  type UtilityRunKind,
  type UtilitySystem,
  type Wall
} from '../shared/types'
import { roundMm } from '../shared/units'

const ID_RE = /^[a-zA-Z0-9_-]{1,128}$/
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/
const ASSET_FILENAME_RE = /^[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp|glb)$/i
const ALLOWED_TRACE_EXT_SET = new Set<string>(ALLOWED_TRACE_EXTENSIONS)
const ALLOWED_MODEL_EXT_SET = new Set<string>(ALLOWED_MODEL_EXTENSIONS)
const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.glb': 'model/gltf-binary'
}

const DEFAULT_CEILING_HEIGHT_MM = 2700
const DEFAULT_SLAB_THICKNESS_MM = 250
const DEFAULT_WALL_THICKNESS_MM = 150
const DEFAULT_WALL_FINISH: SurfaceFinish = { material: 'paint', color: '#f0ede6' }
const DEFAULT_FLOOR_FINISH: Room['floorFinish'] = { material: 'hardwood', color: '#c4a484' }
const DEFAULT_CEILING_FINISH: SurfaceFinish = { material: 'paint', color: '#ffffff' }

// =============================================================================
// Typed Errors
// =============================================================================

export class SpacesValidationError extends Error {
  readonly code = 'EVALIDATION' as const

  constructor(message: string) {
    super(message)
    this.name = 'SpacesValidationError'
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export class SpacesNotFoundError extends Error {
  readonly code = 'ENOTFOUND' as const

  constructor(message: string) {
    super(message)
    this.name = 'SpacesNotFoundError'
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export class SpacesConflictError extends Error {
  readonly code = 'ECONFLICT' as const

  constructor(message: string) {
    super(message)
    this.name = 'SpacesConflictError'
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export class SpacesScenarioLockedError extends Error {
  readonly code = 'ESCENARIO_LOCKED' as const
  readonly spaceId: string
  readonly scenarioId: string

  constructor(spaceId: string, scenarioId: string, message?: string) {
    super(
      message ??
        `Scenario "${scenarioId}" in space "${spaceId}" is locked. Unlock it or branch a new scenario before making changes.`
    )
    this.name = 'SpacesScenarioLockedError'
    this.spaceId = spaceId
    this.scenarioId = scenarioId
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export class SpacesArchivedError extends Error {
  readonly code = 'EARCHIVED' as const
  readonly spaceId: string
  readonly scenarioId: string

  constructor(spaceId: string, scenarioId: string, message?: string) {
    super(
      message ??
        `Scenario "${scenarioId}" in space "${spaceId}" is archived and read-only. Branch a new scenario if you want to edit from this snapshot.`
    )
    this.name = 'SpacesArchivedError'
    this.spaceId = spaceId
    this.scenarioId = scenarioId
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

// =============================================================================
// Input Types
// =============================================================================

export interface CreateSpaceInput {
  id?: string
  name: string
  kind?: SpaceKind
  address?: string
  notes?: string
  defaultCeilingHeightMm?: number
  northAngleDeg?: number
  initialFloorName?: string
}

export interface UpdateSpaceInput {
  name?: string
  kind?: SpaceKind
  address?: string | null
  notes?: string | null
  defaultCeilingHeightMm?: number
  northAngleDeg?: number
}

export interface CreateScenarioInput {
  id?: string
  name: string
  description?: string
  sourceScenarioId?: string
}

export interface UpdateScenarioInput {
  name?: string
  description?: string | null
}

export interface UpsertFloorInput {
  id?: string
  name?: string
  levelIndex?: number
  elevationMm?: number
  ceilingHeightMm?: number
  slabThicknessMm?: number
  traceUnderlay?: TraceUnderlay | null
}

export interface WallInput {
  id?: string
  splitFromWallId?: string | null
  start?: Point2D
  end?: Point2D
  thicknessMm?: number
  heightMm?: number | null
  baseElevationMm?: number | null
  core?: Partial<Wall['core']>
  leftFinish?: Partial<SurfaceFinish>
  rightFinish?: Partial<SurfaceFinish>
  notes?: string | null
}

export interface OpeningInput {
  id?: string
  wallId?: string
  kind?: OpeningKind
  offsetMm?: number
  widthMm?: number
  heightMm?: number
  sillHeightMm?: number
  swingSide?: 'left' | 'right' | null
  hingeEnd?: 'start' | 'end' | null
  frameColor?: string | null
  notes?: string | null
}

export interface RoomInput {
  id?: string
  name?: string
  category?: RoomCategory
  polygon?: Point2D[]
  floorFinish?: Partial<Room['floorFinish']>
  ceilingFinish?: Partial<SurfaceFinish>
  ceilingHeightMm?: number | null
  notes?: string | null
}

export interface UtilityPointInput {
  id?: string
  system?: UtilitySystem
  kind?: UtilityPointKind
  x?: number
  y?: number
  elevationMm?: number
  wallId?: string | null
  wallSide?: 'left' | 'right' | null
  wallOffsetMm?: number | null
  circuitOrZone?: string | null
  label?: string | null
  notes?: string | null
}

export interface UtilityRunInput {
  id?: string
  system?: UtilitySystem
  kind?: UtilityRunKind
  mounting?: UtilityMounting
  diameterMm?: number | null
  circuitOrZone?: string | null
  label?: string | null
  points?: Point3DMm[]
  notes?: string | null
}

export interface UpsertUtilitiesInput {
  points?: UtilityPointInput[]
  runs?: UtilityRunInput[]
}

export interface FurnitureInput {
  id?: string
  name?: string
  category?: FurnitureCategory
  preset?: FurniturePreset
  x?: number
  y?: number
  elevationMm?: number
  rotationDeg?: number
  widthMm?: number
  depthMm?: number
  heightMm?: number
  material?: FurnitureMaterial
  color?: string
  secondaryColor?: string | null
  customModelAsset?: string | null
  brand?: string | null
  url?: string | null
  notes?: string | null
  locked?: boolean
}

export interface AnnotationInput {
  id?: string
  kind?: 'note' | 'dimension'
  x?: number
  y?: number
  endX?: number | null
  endY?: number | null
  text?: string
  color?: string | null
}

export interface AddAssetInput {
  kind: 'trace' | 'model'
  filename: string
  base64?: string
  sourcePath?: string
}

// =============================================================================
// Validation & Filesystem Helpers
// =============================================================================

function makeId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(6).toString('hex')}`
}

function assertValidId(id: unknown, label: string): string {
  if (typeof id !== 'string' || !ID_RE.test(id)) {
    throw new SpacesValidationError(
      `Invalid ${label} "${String(id)}". IDs must match ^[a-zA-Z0-9_-]{1,128}$.`
    )
  }
  return id
}

function assertNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new SpacesValidationError(`${label} must be a non-empty string.`)
  }
  return value.trim()
}

function assertFiniteNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new SpacesValidationError(`${label} must be a finite number.`)
  }
  return value
}

function assertPositiveNumber(value: unknown, label: string): number {
  const n = assertFiniteNumber(value, label)
  if (n <= 0) {
    throw new SpacesValidationError(`${label} must be greater than zero.`)
  }
  return n
}

function assertNonNegativeNumber(value: unknown, label: string): number {
  const n = assertFiniteNumber(value, label)
  if (n < 0) {
    throw new SpacesValidationError(`${label} cannot be negative.`)
  }
  return n
}

function assertPoint2D(value: unknown, label: string): Point2D {
  if (!value || typeof value !== 'object') {
    throw new SpacesValidationError(`${label} must be a { x, y } point.`)
  }
  const pt = value as Record<string, unknown>
  return {
    x: assertFiniteNumber(pt.x, `${label}.x`),
    y: assertFiniteNumber(pt.y, `${label}.y`)
  }
}

function assertPoint3D(value: unknown, label: string): Point3DMm {
  if (!value || typeof value !== 'object') {
    throw new SpacesValidationError(`${label} must be a { x, y, elevationMm } point.`)
  }
  const pt = value as Record<string, unknown>
  return {
    x: assertFiniteNumber(pt.x, `${label}.x`),
    y: assertFiniteNumber(pt.y, `${label}.y`),
    elevationMm: assertFiniteNumber(pt.elevationMm, `${label}.elevationMm`)
  }
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

function lstatIfExists(targetPath: string): fs.Stats | null {
  try {
    return fs.lstatSync(targetPath)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw err
  }
}

const MAX_SYMLINK_EXPANSIONS = 40

function canonicalizePath(targetPath: string): string {
  const abs = path.resolve(targetPath)
  const { root } = path.parse(abs)
  const queue = abs.slice(root.length).split(path.sep).filter(Boolean)
  let current = root
  let expansions = 0

  while (queue.length > 0) {
    const seg = queue.shift()!
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      current = path.dirname(current)
      continue
    }
    const next = path.join(current, seg)
    const stats = lstatIfExists(next)
    if (!stats) {
      return path.resolve(current, seg, ...queue)
    }
    if (stats.isSymbolicLink()) {
      expansions += 1
      if (expansions > MAX_SYMLINK_EXPANSIONS) {
        throw new SpacesValidationError(`Symlink cycle or too many symlink levels at "${targetPath}".`)
      }
      const linkTarget = fs.readlinkSync(next)
      if (path.isAbsolute(linkTarget)) {
        const linkRoot = path.parse(linkTarget).root
        const linkSegs = linkTarget.slice(linkRoot.length).split(path.sep).filter(Boolean)
        current = linkRoot
        queue.unshift(...linkSegs)
      } else {
        const linkSegs = linkTarget.split(path.sep).filter(Boolean)
        queue.unshift(...linkSegs)
      }
      continue
    }
    current = next
  }

  return current
}

function isPathWithin(rootCanonical: string, targetCanonical: string, allowEqual: boolean): boolean {
  const rel = path.relative(rootCanonical, targetCanonical)
  if (rel === '') return allowEqual
  return !rel.startsWith('..') && !path.isAbsolute(rel)
}

function assertWithinRoot(rootPath: string, targetPath: string, allowEqual = false): string {
  const canonicalRoot = canonicalizePath(rootPath)
  const canonicalTarget = canonicalizePath(targetPath)
  if (!isPathWithin(canonicalRoot, canonicalTarget, allowEqual)) {
    throw new SpacesValidationError(`Path "${targetPath}" escapes allowed root directory.`)
  }
  return canonicalTarget
}

function writeFileAtomic(targetPath: string, content: string | Buffer): void {
  const dir = path.dirname(targetPath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(
    dir,
    `${path.basename(targetPath)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  )
  try {
    fs.writeFileSync(tmpPath, content)
    fs.renameSync(tmpPath, targetPath)
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath)
    } catch {
      // Best-effort cleanup of temp file
    }
    throw err
  }
}

function writeJsonAtomic(targetPath: string, data: unknown): void {
  writeFileAtomic(targetPath, JSON.stringify(data, null, 2))
}

function readJsonFile<T>(targetPath: string, label: string): T {
  const raw = fs.readFileSync(targetPath, 'utf8')
  try {
    return JSON.parse(raw) as T
  } catch (err) {
    throw new SpacesValidationError(
      `Failed to parse ${label}: ${err instanceof Error ? err.message : String(err)}`
    )
  }
}

function polygonCentroid(polygon: Point2D[]): Point2D {
  const n = polygon.length
  if (n === 0) return { x: 0, y: 0 }
  let signed = 0
  let cx = 0
  let cy = 0
  for (let i = 0; i < n; i++) {
    const a = polygon[i]
    const b = polygon[(i + 1) % n]
    const f = a.x * b.y - b.x * a.y
    signed += f
    cx += (a.x + b.x) * f
    cy += (a.y + b.y) * f
  }
  if (Math.abs(signed) < 1e-3) {
    return {
      x: polygon.reduce((s, p) => s + p.x, 0) / n,
      y: polygon.reduce((s, p) => s + p.y, 0) / n
    }
  }
  const factor = 1 / (3 * signed)
  return { x: cx * factor, y: cy * factor }
}

function decodeBase64Strict(raw: string, maxBytes: number): Buffer {
  const compact = raw.replace(/\s+/g, '')
  if (compact.length === 0) {
    throw new SpacesValidationError('Asset payload is empty.')
  }
  if (compact.length % 4 !== 0 || !BASE64_RE.test(compact)) {
    throw new SpacesValidationError('Invalid base64 asset data.')
  }
  const padding = compact.endsWith('==') ? 2 : compact.endsWith('=') ? 1 : 0
  const estimatedBytes = (compact.length * 3) / 4 - padding
  if (estimatedBytes > maxBytes) {
    throw new SpacesValidationError(`Asset exceeds maximum allowed size (${maxBytes} bytes).`)
  }
  const buf = Buffer.from(compact, 'base64')
  if (buf.length === 0) {
    throw new SpacesValidationError('Asset payload is empty.')
  }
  if (buf.length > maxBytes) {
    throw new SpacesValidationError(`Asset exceeds maximum allowed size (${maxBytes} bytes).`)
  }
  return buf
}

function normalizeRelativeAssetPath(assetPath: string): string {
  if (typeof assetPath !== 'string' || assetPath.length === 0 || assetPath.includes('\0')) {
    throw new SpacesValidationError('Invalid asset path.')
  }
  if (path.isAbsolute(assetPath) || assetPath.includes('\\')) {
    throw new SpacesValidationError(`Asset path "${assetPath}" must be a relative POSIX path inside assets/.`)
  }
  const parts = assetPath.split('/')
  if (parts.length !== 2 || parts[0] !== 'assets') {
    throw new SpacesValidationError(`Asset path "${assetPath}" must reside directly inside assets/.`)
  }
  const filename = parts[1]
  if (!ASSET_FILENAME_RE.test(filename)) {
    throw new SpacesValidationError(`Invalid asset filename "${filename}".`)
  }
  return `assets/${filename}`
}

function assertUniqueIds(items: Array<{ id: string }>, label: string): void {
  const seen = new Set<string>()
  for (const item of items) {
    assertValidId(item.id, `${label} ID`)
    if (seen.has(item.id)) {
      throw new SpacesValidationError(`Duplicate ${label} ID "${item.id}".`)
    }
    seen.add(item.id)
  }
}

function applyOpeningBoundsForWall(
  wall: Wall,
  openings: Opening[],
  floorCeilingHeightMm: number,
  clampOpenings: boolean
): void {
  const len = wallLengthMm(wall)
  const wallHeight = wall.heightMm ?? floorCeilingHeightMm

  for (const op of openings) {
    if (op.wallId !== wall.id) continue
    const check = validateOpeningOnWall(op, wall, floorCeilingHeightMm)
    if (check.valid) continue

    if (!clampOpenings) {
      throw new SpacesValidationError(
        `Opening "${op.id}" does not fit on wall "${wall.id}": ${check.reason}`
      )
    }

    if (op.sillHeightMm + op.heightMm > wallHeight + 1e-6) {
      throw new SpacesValidationError(
        `Opening "${op.id}" exceeds height (${roundMm(wallHeight)} mm) of wall "${wall.id}" and cannot be clamped horizontally.`
      )
    }
    if (op.widthMm > len + 1e-6) {
      throw new SpacesValidationError(
        `Opening "${op.id}" (width ${roundMm(op.widthMm)} mm) does not fit on wall "${wall.id}" (length ${roundMm(len)} mm).`
      )
    }

    op.offsetMm = roundMm(Math.max(0, Math.min(len - op.widthMm, op.offsetMm)))
    const recheck = validateOpeningOnWall(op, wall, floorCeilingHeightMm)
    if (!recheck.valid) {
      throw new SpacesValidationError(
        `Opening "${op.id}" does not fit on wall "${wall.id}": ${recheck.reason}`
      )
    }
  }
}

function validateTraceUnderlayMeta(underlay: TraceUnderlay): TraceUnderlay {
  const assetPath = normalizeRelativeAssetPath(underlay.assetPath)
  const ext = path.extname(assetPath).toLowerCase()
  if (!ALLOWED_TRACE_EXT_SET.has(ext)) {
    throw new SpacesValidationError(`Unsupported trace underlay extension "${ext}".`)
  }
  const naturalWidthPx = assertPositiveNumber(underlay.naturalWidthPx, 'traceUnderlay.naturalWidthPx')
  const naturalHeightPx = assertPositiveNumber(underlay.naturalHeightPx, 'traceUnderlay.naturalHeightPx')
  const originXMm = assertFiniteNumber(underlay.originXMm, 'traceUnderlay.originXMm')
  const originYMm = assertFiniteNumber(underlay.originYMm, 'traceUnderlay.originYMm')
  const scaleMmPerPx = assertPositiveNumber(underlay.scaleMmPerPx, 'traceUnderlay.scaleMmPerPx')
  const rotationDeg = assertFiniteNumber(underlay.rotationDeg, 'traceUnderlay.rotationDeg')
  const opacity = assertFiniteNumber(underlay.opacity, 'traceUnderlay.opacity')
  if (opacity < 0 || opacity > 1) {
    throw new SpacesValidationError('traceUnderlay.opacity must be between 0 and 1.')
  }
  return {
    assetPath,
    filename: assertNonEmptyString(underlay.filename, 'traceUnderlay.filename'),
    naturalWidthPx,
    naturalHeightPx,
    originXMm,
    originYMm,
    scaleMmPerPx,
    rotationDeg,
    opacity,
    visible: Boolean(underlay.visible),
    locked: Boolean(underlay.locked)
  }
}

function validateCustomModelAssetPath(assetPath: string): string {
  const normalized = normalizeRelativeAssetPath(assetPath)
  const ext = path.extname(normalized).toLowerCase()
  if (!ALLOWED_MODEL_EXT_SET.has(ext)) {
    throw new SpacesValidationError(`Custom model asset "${normalized}" must have a .glb extension.`)
  }
  return normalized
}

function syncDetectedRoomsOnFloor(floor: Floor): Room[] {
  const detected = detectClosedRooms(floor.walls)
  const existing = floor.rooms
  const existingCentroids = existing.map((r) => polygonCentroid(r.polygon))

  interface MatchCandidate {
    existingIdx: number
    detectedIdx: number
    distSq: number
  }
  const candidates: MatchCandidate[] = []
  for (let ei = 0; ei < existing.length; ei++) {
    const eRoom = existing[ei]
    const ec = existingCentroids[ei]
    for (let di = 0; di < detected.length; di++) {
      const dRoom = detected[di]
      if (pointInPolygon(ec, dRoom.polygon) || pointInPolygon(dRoom.centroid, eRoom.polygon)) {
        const dx = ec.x - dRoom.centroid.x
        const dy = ec.y - dRoom.centroid.y
        candidates.push({ existingIdx: ei, detectedIdx: di, distSq: dx * dx + dy * dy })
      }
    }
  }
  candidates.sort((a, b) => a.distSq - b.distSq)

  const usedExisting = new Set<number>()
  const matchedRoomByDetected = new Map<number, Room>()
  for (const c of candidates) {
    if (usedExisting.has(c.existingIdx) || matchedRoomByDetected.has(c.detectedIdx)) continue
    usedExisting.add(c.existingIdx)
    const prev = existing[c.existingIdx]
    matchedRoomByDetected.set(c.detectedIdx, {
      ...clone(prev),
      polygon: detected[c.detectedIdx].polygon.map((p) => ({ x: p.x, y: p.y }))
    })
  }

  const usedNames = new Set(Array.from(matchedRoomByDetected.values()).map((r) => r.name))
  let nextNum = 1
  const nextDefaultName = (): string => {
    while (usedNames.has(`Room ${nextNum}`)) nextNum += 1
    const name = `Room ${nextNum}`
    usedNames.add(name)
    nextNum += 1
    return name
  }

  const nextRooms: Room[] = detected.map((d, di) => {
    const matched = matchedRoomByDetected.get(di)
    if (matched) return matched
    return {
      id: makeId('room'),
      name: nextDefaultName(),
      category: 'other',
      polygon: d.polygon.map((p) => ({ x: p.x, y: p.y })),
      floorFinish: { ...DEFAULT_FLOOR_FINISH },
      ceilingFinish: { ...DEFAULT_CEILING_FINISH }
    }
  })

  floor.rooms = nextRooms
  return nextRooms
}

function formatArchiveDate(isoTimestamp: string): string {
  return isoTimestamp.slice(0, 10)
}

function assignOptionalString<T extends object, K extends keyof T>(
  target: T,
  key: K,
  value: string | null | undefined,
  label: string
): void {
  if (value === undefined) return
  if (value === null || value === '') {
    delete target[key]
    return
  }
  if (typeof value !== 'string') {
    throw new SpacesValidationError(`${label} must be a string.`)
  }
  ;(target as Record<string, unknown>)[key as string] = value
}

// =============================================================================
// SpacesStore
// =============================================================================

export class SpacesStore {
  readonly vaultPath: string
  readonly rootDir: string

  constructor(vaultPath: string) {
    this.vaultPath = path.resolve(vaultPath)
    this.rootDir = path.join(this.vaultPath, SPACES_REL_ROOT)
  }

  private get indexPath(): string {
    return path.join(this.rootDir, 'index.json')
  }

  private get spacesDir(): string {
    return path.join(this.rootDir, 'spaces')
  }

  private resolveRootPath(...segments: string[]): string {
    assertWithinRoot(this.vaultPath, this.rootDir, false)
    const target = path.join(this.rootDir, ...segments)
    assertWithinRoot(this.rootDir, target, false)
    return target
  }

  private resolveSpaceDir(spaceId: string): string {
    const safeId = assertValidId(spaceId, 'spaceId')
    return this.resolveRootPath('spaces', safeId)
  }

  private resolveSpaceJsonPath(spaceId: string): string {
    const safeId = assertValidId(spaceId, 'spaceId')
    return this.resolveRootPath('spaces', safeId, 'space.json')
  }

  private resolveScenarioPath(spaceId: string, scenarioId: string): string {
    const safeSpaceId = assertValidId(spaceId, 'spaceId')
    const safeScenarioId = assertValidId(scenarioId, 'scenarioId')
    return this.resolveRootPath('spaces', safeSpaceId, 'scenarios', `${safeScenarioId}.json`)
  }

  private resolveAssetsDir(spaceId: string): string {
    const safeSpaceId = assertValidId(spaceId, 'spaceId')
    return this.resolveRootPath('spaces', safeSpaceId, 'assets')
  }

  private resolveAssetPath(spaceId: string, assetPath: string): { normalized: string; fullPath: string } {
    const normalized = normalizeRelativeAssetPath(assetPath)
    const assetsDir = this.resolveAssetsDir(spaceId)
    const fullPath = path.join(assetsDir, path.basename(normalized))
    assertWithinRoot(assetsDir, fullPath, false)
    return { normalized, fullPath }
  }

  private readIndexFile(): SpacesIndexFile {
    const idxPath = this.resolveRootPath('index.json')
    if (!fs.existsSync(idxPath)) {
      return { schemaVersion: 1, spaces: [] }
    }
    const parsed = readJsonFile<SpacesIndexFile>(idxPath, 'index.json')
    return {
      schemaVersion: 1,
      spaces: Array.isArray(parsed.spaces) ? parsed.spaces : []
    }
  }

  private writeIndexFile(index: SpacesIndexFile): void {
    const idxPath = this.resolveRootPath('index.json')
    writeJsonAtomic(idxPath, index)
  }

  private upsertIndexEntry(space: SpaceRecord): void {
    const index = this.readIndexFile()
    const summary: SpaceSummary = {
      id: space.id,
      name: space.name,
      kind: space.kind,
      updatedAt: space.updatedAt
    }
    const existingIdx = index.spaces.findIndex((s) => s.id === space.id)
    if (existingIdx >= 0) {
      index.spaces[existingIdx] = summary
    } else {
      index.spaces.push(summary)
    }
    this.writeIndexFile(index)
  }

  private loadSpaceRecord(spaceId: string): SpaceRecord {
    const spaceJsonPath = this.resolveSpaceJsonPath(spaceId)
    if (!fs.existsSync(spaceJsonPath)) {
      throw new SpacesNotFoundError(`Space "${spaceId}" not found.`)
    }
    return readJsonFile<SpaceRecord>(spaceJsonPath, `space "${spaceId}"`)
  }

  private saveSpaceRecord(space: SpaceRecord): void {
    const spaceJsonPath = this.resolveSpaceJsonPath(space.id)
    writeJsonAtomic(spaceJsonPath, space)
    this.upsertIndexEntry(space)
  }

  private loadScenarioDoc(spaceId: string, scenarioId: string): ScenarioDocument {
    const scenarioPath = this.resolveScenarioPath(spaceId, scenarioId)
    if (!fs.existsSync(scenarioPath)) {
      throw new SpacesNotFoundError(`Scenario "${scenarioId}" not found in space "${spaceId}".`)
    }
    return readJsonFile<ScenarioDocument>(scenarioPath, `scenario "${scenarioId}"`)
  }

  private saveScenarioAndTouch(space: SpaceRecord, doc: ScenarioDocument): void {
    const now = new Date().toISOString()
    doc.updatedAt = now
    const summary = space.scenarios.find((s) => s.id === doc.id)
    if (summary) {
      summary.updatedAt = now
    }
    space.updatedAt = now

    const scenarioPath = this.resolveScenarioPath(space.id, doc.id)
    writeJsonAtomic(scenarioPath, doc)
    this.saveSpaceRecord(space)
  }

  private assertScenarioWritable(space: SpaceRecord, scenarioId: string): ScenarioSummary {
    const safeScenarioId = assertValidId(scenarioId, 'scenarioId')
    const summary = space.scenarios.find((s) => s.id === safeScenarioId)
    if (!summary) {
      throw new SpacesNotFoundError(`Scenario "${safeScenarioId}" not found in space "${space.id}".`)
    }
    if (summary.isArchived) {
      throw new SpacesArchivedError(space.id, safeScenarioId)
    }
    if (summary.isLocked) {
      throw new SpacesScenarioLockedError(space.id, safeScenarioId)
    }
    return summary
  }

  private getFloorOrThrow(doc: ScenarioDocument, floorId: string): Floor {
    const safeFloorId = assertValidId(floorId, 'floorId')
    const floor = doc.floors.find((f) => f.id === safeFloorId)
    if (!floor) {
      throw new SpacesNotFoundError(`Floor "${safeFloorId}" not found in scenario "${doc.id}".`)
    }
    return floor
  }

  private assertAssetPathValidForSpace(spaceId: string, assetPath: string, kind: 'trace' | 'model'): string {
    const { normalized } = this.resolveAssetPath(spaceId, assetPath)
    if (kind === 'model') {
      return validateCustomModelAssetPath(normalized)
    }
    const ext = path.extname(normalized).toLowerCase()
    if (!ALLOWED_TRACE_EXT_SET.has(ext)) {
      throw new SpacesValidationError(`Unsupported trace underlay extension "${ext}".`)
    }
    return normalized
  }

  private loadWritableContext(
    spaceId: string,
    scenarioId: string,
    floorId: string
  ): { space: SpaceRecord; doc: ScenarioDocument; floor: Floor } {
    const space = this.loadSpaceRecord(spaceId)
    this.assertScenarioWritable(space, scenarioId)
    const doc = this.loadScenarioDoc(space.id, scenarioId)
    const floor = this.getFloorOrThrow(doc, floorId)
    return { space, doc, floor }
  }

  // ===========================================================================
  // Index & Space Lifecycle
  // ===========================================================================

  getIndex(): SpaceSummary[] {
    if (!lstatIfExists(this.rootDir)) {
      return []
    }
    const idxPath = this.resolveRootPath('index.json')
    if (!lstatIfExists(idxPath)) {
      return []
    }
    return this.readIndexFile().spaces.map((s) => ({ ...s }))
  }

  getSpace(spaceId: string, scenarioId?: string): { space: SpaceRecord; scenario: ScenarioDocument } {
    const space = this.loadSpaceRecord(spaceId)
    const targetScenarioId = scenarioId ? assertValidId(scenarioId, 'scenarioId') : space.asBuiltScenarioId
    const summary = space.scenarios.find((s) => s.id === targetScenarioId)
    if (!summary) {
      throw new SpacesNotFoundError(`Scenario "${targetScenarioId}" not found in space "${space.id}".`)
    }
    const scenario = this.loadScenarioDoc(space.id, targetScenarioId)
    return { space, scenario }
  }

  createSpace(input: CreateSpaceInput): { space: SpaceRecord; scenario: ScenarioDocument } {
    const spaceId = input.id !== undefined ? assertValidId(input.id, 'spaceId') : makeId('space')
    const name = assertNonEmptyString(input.name, 'Space name')
    const kind: SpaceKind = input.kind ?? 'apartment'
    const defaultCeilingHeightMm =
      input.defaultCeilingHeightMm !== undefined
        ? assertPositiveNumber(input.defaultCeilingHeightMm, 'defaultCeilingHeightMm')
        : DEFAULT_CEILING_HEIGHT_MM
    const northAngleDeg =
      input.northAngleDeg !== undefined
        ? assertFiniteNumber(input.northAngleDeg, 'northAngleDeg')
        : 0

    const spaceJsonPath = this.resolveSpaceJsonPath(spaceId)
    if (lstatIfExists(spaceJsonPath)) {
      throw new SpacesConflictError(`Space "${spaceId}" already exists.`)
    }

    const now = new Date().toISOString()
    const scenarioId = makeId('scen')
    const floorId = 'floor-1'
    const floor: Floor = {
      id: floorId,
      name: input.initialFloorName?.trim() || 'Floor 1',
      levelIndex: 0,
      elevationMm: 0,
      ceilingHeightMm: defaultCeilingHeightMm,
      slabThicknessMm: DEFAULT_SLAB_THICKNESS_MM,
      walls: [],
      openings: [],
      rooms: [],
      utilityPoints: [],
      utilityRuns: [],
      furniture: [],
      annotations: []
    }

    const scenario: ScenarioDocument = {
      schemaVersion: 1,
      id: scenarioId,
      spaceId,
      floors: [floor],
      updatedAt: now
    }

    const space: SpaceRecord = {
      schemaVersion: 1,
      id: spaceId,
      name,
      kind,
      defaultCeilingHeightMm,
      northAngleDeg,
      asBuiltScenarioId: scenarioId,
      scenarios: [
        {
          id: scenarioId,
          name: 'As-Built',
          isAsBuilt: true,
          isLocked: false,
          isArchived: false,
          createdAt: now,
          updatedAt: now
        }
      ],
      createdAt: now,
      updatedAt: now
    }
    if (input.address?.trim()) space.address = input.address.trim()
    if (input.notes?.trim()) space.notes = input.notes.trim()

    writeJsonAtomic(this.resolveScenarioPath(spaceId, scenarioId), scenario)
    this.saveSpaceRecord(space)

    return { space, scenario }
  }

  updateSpace(spaceId: string, patch: UpdateSpaceInput): SpaceRecord {
    const space = this.loadSpaceRecord(spaceId)
    if (patch.name !== undefined) {
      space.name = assertNonEmptyString(patch.name, 'Space name')
    }
    if (patch.kind !== undefined) {
      space.kind = patch.kind
    }
    if (patch.address !== undefined) {
      assignOptionalString(space, 'address', patch.address, 'address')
    }
    if (patch.notes !== undefined) {
      assignOptionalString(space, 'notes', patch.notes, 'notes')
    }
    if (patch.defaultCeilingHeightMm !== undefined) {
      space.defaultCeilingHeightMm = assertPositiveNumber(
        patch.defaultCeilingHeightMm,
        'defaultCeilingHeightMm'
      )
    }
    if (patch.northAngleDeg !== undefined) {
      space.northAngleDeg = assertFiniteNumber(patch.northAngleDeg, 'northAngleDeg')
    }
    space.updatedAt = new Date().toISOString()
    this.saveSpaceRecord(space)
    return space
  }

  deleteSpace(spaceId: string): { deleted: boolean } {
    const safeId = assertValidId(spaceId, 'spaceId')
    const spaceDir = this.resolveSpaceDir(safeId)
    if (!lstatIfExists(spaceDir)) {
      throw new SpacesNotFoundError(`Space "${safeId}" not found.`)
    }
    assertWithinRoot(this.spacesDir, spaceDir, false)
    fs.rmSync(spaceDir, { recursive: true, force: true })

    const index = this.readIndexFile()
    index.spaces = index.spaces.filter((s) => s.id !== safeId)
    this.writeIndexFile(index)
    return { deleted: true }
  }

  // ===========================================================================
  // Scenarios, Lock, Promotion & Diff
  // ===========================================================================

  createScenario(
    spaceId: string,
    input: CreateScenarioInput
  ): { space: SpaceRecord; scenario: ScenarioDocument } {
    const space = this.loadSpaceRecord(spaceId)
    const scenarioId = input.id !== undefined ? assertValidId(input.id, 'scenarioId') : makeId('scen')
    if (space.scenarios.some((s) => s.id === scenarioId)) {
      throw new SpacesConflictError(`Scenario "${scenarioId}" already exists in space "${space.id}".`)
    }
    const name = assertNonEmptyString(input.name, 'Scenario name')
    const sourceId = input.sourceScenarioId
      ? assertValidId(input.sourceScenarioId, 'sourceScenarioId')
      : space.asBuiltScenarioId
    const sourceSummary = space.scenarios.find((s) => s.id === sourceId)
    if (!sourceSummary) {
      throw new SpacesNotFoundError(`Source scenario "${sourceId}" not found in space "${space.id}".`)
    }

    const sourceDoc = this.loadScenarioDoc(space.id, sourceId)
    const now = new Date().toISOString()
    const newDoc: ScenarioDocument = {
      schemaVersion: 1,
      id: scenarioId,
      spaceId: space.id,
      floors: clone(sourceDoc.floors),
      updatedAt: now
    }

    const newSummary: ScenarioSummary = {
      id: scenarioId,
      name,
      isAsBuilt: false,
      isLocked: false,
      isArchived: false,
      basedOnScenarioId: sourceId,
      createdAt: now,
      updatedAt: now
    }
    if (input.description?.trim()) {
      newSummary.description = input.description.trim()
    }

    space.scenarios.push(newSummary)
    space.updatedAt = now

    writeJsonAtomic(this.resolveScenarioPath(space.id, scenarioId), newDoc)
    this.saveSpaceRecord(space)

    return { space, scenario: newDoc }
  }

  updateScenario(spaceId: string, scenarioId: string, patch: UpdateScenarioInput): ScenarioSummary {
    const space = this.loadSpaceRecord(spaceId)
    const summary = this.assertScenarioWritable(space, scenarioId)
    if (patch.name !== undefined) {
      summary.name = assertNonEmptyString(patch.name, 'Scenario name')
    }
    if (patch.description !== undefined) {
      assignOptionalString(summary, 'description', patch.description, 'description')
    }
    const now = new Date().toISOString()
    summary.updatedAt = now
    space.updatedAt = now
    this.saveSpaceRecord(space)
    return { ...summary }
  }

  setScenarioLock(spaceId: string, scenarioId: string, locked: boolean): ScenarioSummary {
    const space = this.loadSpaceRecord(spaceId)
    const safeScenarioId = assertValidId(scenarioId, 'scenarioId')
    const summary = space.scenarios.find((s) => s.id === safeScenarioId)
    if (!summary) {
      throw new SpacesNotFoundError(`Scenario "${safeScenarioId}" not found in space "${space.id}".`)
    }
    if (summary.isArchived) {
      throw new SpacesArchivedError(
        space.id,
        safeScenarioId,
        `Archived scenario "${safeScenarioId}" cannot be unlocked or modified.`
      )
    }
    const now = new Date().toISOString()
    summary.isLocked = Boolean(locked)
    summary.updatedAt = now
    space.updatedAt = now
    this.saveSpaceRecord(space)
    return { ...summary }
  }

  promoteScenario(spaceId: string, scenarioId: string): SpaceRecord {
    const space = this.loadSpaceRecord(spaceId)
    const safeScenarioId = assertValidId(scenarioId, 'scenarioId')
    const target = space.scenarios.find((s) => s.id === safeScenarioId)
    if (!target) {
      throw new SpacesNotFoundError(`Scenario "${safeScenarioId}" not found in space "${space.id}".`)
    }
    if (target.isArchived) {
      throw new SpacesArchivedError(
        space.id,
        safeScenarioId,
        `Archived scenario "${safeScenarioId}" cannot be promoted directly. Branch a new scenario from it first.`
      )
    }
    if (target.id === space.asBuiltScenarioId) {
      throw new SpacesConflictError(`Scenario "${safeScenarioId}" is already the active As-Built baseline.`)
    }

    const now = new Date().toISOString()
    const archiveDate = formatArchiveDate(now)
    const previousAsBuilt = space.scenarios.find((s) => s.id === space.asBuiltScenarioId)
    if (previousAsBuilt) {
      previousAsBuilt.isAsBuilt = false
      previousAsBuilt.isArchived = true
      previousAsBuilt.isLocked = true
      previousAsBuilt.name = `As-Built (archived ${archiveDate})`
      previousAsBuilt.updatedAt = now
    }

    target.isAsBuilt = true
    target.isArchived = false
    target.updatedAt = now
    space.asBuiltScenarioId = target.id
    space.updatedAt = now

    this.saveSpaceRecord(space)
    return space
  }

  deleteScenario(spaceId: string, scenarioId: string): { deleted: boolean } {
    const space = this.loadSpaceRecord(spaceId)
    const safeScenarioId = assertValidId(scenarioId, 'scenarioId')
    const idx = space.scenarios.findIndex((s) => s.id === safeScenarioId)
    if (idx < 0) {
      throw new SpacesNotFoundError(`Scenario "${safeScenarioId}" not found in space "${space.id}".`)
    }
    const summary = space.scenarios[idx]
    if (summary.isArchived) {
      throw new SpacesArchivedError(
        space.id,
        safeScenarioId,
        `Archived scenario "${safeScenarioId}" cannot be deleted.`
      )
    }
    if (summary.isAsBuilt || summary.id === space.asBuiltScenarioId) {
      throw new SpacesConflictError('Cannot delete the active As-Built scenario.')
    }
    if (summary.isLocked) {
      throw new SpacesScenarioLockedError(space.id, safeScenarioId)
    }

    const scenarioPath = this.resolveScenarioPath(space.id, safeScenarioId)
    if (lstatIfExists(scenarioPath)) {
      fs.unlinkSync(scenarioPath)
    }
    space.scenarios.splice(idx, 1)
    space.updatedAt = new Date().toISOString()
    this.saveSpaceRecord(space)
    return { deleted: true }
  }

  getScenarioDiff(spaceId: string, scenarioId: string): ScenarioDiff {
    const space = this.loadSpaceRecord(spaceId)
    const safeScenarioId = assertValidId(scenarioId, 'scenarioId')
    if (!space.scenarios.some((s) => s.id === safeScenarioId)) {
      throw new SpacesNotFoundError(`Scenario "${safeScenarioId}" not found in space "${space.id}".`)
    }
    const asBuiltDoc = this.loadScenarioDoc(space.id, space.asBuiltScenarioId)
    const targetDoc = this.loadScenarioDoc(space.id, safeScenarioId)
    return computeScenarioDiff(asBuiltDoc, targetDoc)
  }

  // ===========================================================================
  // Floors
  // ===========================================================================

  upsertFloor(spaceId: string, scenarioId: string, input: UpsertFloorInput): Floor {
    const space = this.loadSpaceRecord(spaceId)
    this.assertScenarioWritable(space, scenarioId)
    const doc = this.loadScenarioDoc(space.id, scenarioId)

    const floorId = input.id !== undefined ? assertValidId(input.id, 'floorId') : makeId('floor')
    const existing = doc.floors.find((f) => f.id === floorId)

    if (existing) {
      if (input.name !== undefined) {
        existing.name = assertNonEmptyString(input.name, 'Floor name')
      }
      if (input.levelIndex !== undefined) {
        existing.levelIndex = assertFiniteNumber(input.levelIndex, 'levelIndex')
      }
      if (input.elevationMm !== undefined) {
        existing.elevationMm = assertFiniteNumber(input.elevationMm, 'elevationMm')
      }
      if (input.ceilingHeightMm !== undefined) {
        const nextHeight = assertPositiveNumber(input.ceilingHeightMm, 'ceilingHeightMm')
        const wallsById = new Map(existing.walls.map((w) => [w.id, w]))
        for (const op of existing.openings) {
          const wall = wallsById.get(op.wallId)
          if (!wall) continue
          const check = validateOpeningOnWall(op, wall, nextHeight)
          if (!check.valid) {
            throw new SpacesValidationError(
              `Opening "${op.id}" no longer fits after changing floor ceiling height: ${check.reason}`
            )
          }
        }
        existing.ceilingHeightMm = nextHeight
      }
      if (input.slabThicknessMm !== undefined) {
        existing.slabThicknessMm = assertNonNegativeNumber(input.slabThicknessMm, 'slabThicknessMm')
      }
      if (input.traceUnderlay !== undefined) {
        if (input.traceUnderlay === null) {
          delete existing.traceUnderlay
        } else {
          const validated = validateTraceUnderlayMeta(input.traceUnderlay)
          validated.assetPath = this.assertAssetPathValidForSpace(space.id, validated.assetPath, 'trace')
          existing.traceUnderlay = validated
        }
      }

      doc.floors.sort((a, b) => a.levelIndex - b.levelIndex)
      this.saveScenarioAndTouch(space, doc)
      return existing
    }

    const maxLevel = doc.floors.reduce((m, f) => Math.max(m, f.levelIndex), -1)
    const levelIndex =
      input.levelIndex !== undefined
        ? assertFiniteNumber(input.levelIndex, 'levelIndex')
        : maxLevel + 1
    const ceilingHeightMm =
      input.ceilingHeightMm !== undefined
        ? assertPositiveNumber(input.ceilingHeightMm, 'ceilingHeightMm')
        : space.defaultCeilingHeightMm
    const slabThicknessMm =
      input.slabThicknessMm !== undefined
        ? assertNonNegativeNumber(input.slabThicknessMm, 'slabThicknessMm')
        : DEFAULT_SLAB_THICKNESS_MM

    let elevationMm: number
    if (input.elevationMm !== undefined) {
      elevationMm = assertFiniteNumber(input.elevationMm, 'elevationMm')
    } else {
      const below = [...doc.floors]
        .filter((f) => f.levelIndex < levelIndex)
        .sort((a, b) => b.levelIndex - a.levelIndex)[0]
      elevationMm = below
        ? below.elevationMm + below.ceilingHeightMm + below.slabThicknessMm
        : levelIndex * (ceilingHeightMm + slabThicknessMm)
    }

    const newFloor: Floor = {
      id: floorId,
      name: input.name?.trim() || `Floor ${levelIndex + 1}`,
      levelIndex,
      elevationMm,
      ceilingHeightMm,
      slabThicknessMm,
      walls: [],
      openings: [],
      rooms: [],
      utilityPoints: [],
      utilityRuns: [],
      furniture: [],
      annotations: []
    }
    if (input.traceUnderlay) {
      const validated = validateTraceUnderlayMeta(input.traceUnderlay)
      validated.assetPath = this.assertAssetPathValidForSpace(space.id, validated.assetPath, 'trace')
      newFloor.traceUnderlay = validated
    }

    doc.floors.push(newFloor)
    doc.floors.sort((a, b) => a.levelIndex - b.levelIndex)
    this.saveScenarioAndTouch(space, doc)
    return newFloor
  }

  deleteFloor(spaceId: string, scenarioId: string, floorId: string): { deleted: boolean } {
    const space = this.loadSpaceRecord(spaceId)
    this.assertScenarioWritable(space, scenarioId)
    const doc = this.loadScenarioDoc(space.id, scenarioId)
    const safeFloorId = assertValidId(floorId, 'floorId')
    const idx = doc.floors.findIndex((f) => f.id === safeFloorId)
    if (idx < 0) {
      throw new SpacesNotFoundError(`Floor "${safeFloorId}" not found in scenario "${doc.id}".`)
    }
    if (doc.floors.length <= 1) {
      throw new SpacesConflictError('Cannot delete the last remaining floor of a scenario.')
    }
    doc.floors.splice(idx, 1)
    this.saveScenarioAndTouch(space, doc)
    return { deleted: true }
  }

  replaceFloor(spaceId: string, scenarioId: string, floor: Floor): Floor {
    const space = this.loadSpaceRecord(spaceId)
    this.assertScenarioWritable(space, scenarioId)
    const doc = this.loadScenarioDoc(space.id, scenarioId)

    const floorId = assertValidId(floor.id, 'floor.id')
    const idx = doc.floors.findIndex((f) => f.id === floorId)
    if (idx < 0) {
      throw new SpacesNotFoundError(`Floor "${floorId}" not found in scenario "${doc.id}".`)
    }

    const nextFloor = clone(floor)
    nextFloor.name = assertNonEmptyString(nextFloor.name, 'floor.name')
    nextFloor.levelIndex = assertFiniteNumber(nextFloor.levelIndex, 'floor.levelIndex')
    nextFloor.elevationMm = assertFiniteNumber(nextFloor.elevationMm, 'floor.elevationMm')
    nextFloor.ceilingHeightMm = assertPositiveNumber(nextFloor.ceilingHeightMm, 'floor.ceilingHeightMm')
    nextFloor.slabThicknessMm = assertNonNegativeNumber(nextFloor.slabThicknessMm, 'floor.slabThicknessMm')

    if (nextFloor.traceUnderlay) {
      const validated = validateTraceUnderlayMeta(nextFloor.traceUnderlay)
      validated.assetPath = this.assertAssetPathValidForSpace(space.id, validated.assetPath, 'trace')
      nextFloor.traceUnderlay = validated
    }

    assertUniqueIds(nextFloor.walls, 'wall')
    assertUniqueIds(nextFloor.openings, 'opening')
    assertUniqueIds(nextFloor.rooms, 'room')
    assertUniqueIds(nextFloor.utilityPoints, 'utilityPoint')
    assertUniqueIds(nextFloor.utilityRuns, 'utilityRun')
    assertUniqueIds(nextFloor.furniture, 'furniture')
    assertUniqueIds(nextFloor.annotations, 'annotation')

    const wallsById = new Map<string, Wall>()
    for (const wall of nextFloor.walls) {
      wall.start = assertPoint2D(wall.start, `wall "${wall.id}" start`)
      wall.end = assertPoint2D(wall.end, `wall "${wall.id}" end`)
      wall.thicknessMm = assertPositiveNumber(wall.thicknessMm, `wall "${wall.id}" thicknessMm`)
      if (wallLengthMm(wall) < 1) {
        throw new SpacesValidationError(`Wall "${wall.id}" must have length >= 1 mm.`)
      }
      if (wall.heightMm !== undefined) {
        wall.heightMm = assertPositiveNumber(wall.heightMm, `wall "${wall.id}" heightMm`)
      }
      if (wall.baseElevationMm !== undefined) {
        wall.baseElevationMm = assertNonNegativeNumber(
          wall.baseElevationMm,
          `wall "${wall.id}" baseElevationMm`
        )
      }
      if (wall.splitFromWallId !== undefined) {
        wall.splitFromWallId = assertValidId(wall.splitFromWallId, `wall "${wall.id}" splitFromWallId`)
      }
      wallsById.set(wall.id, wall)
    }

    for (const op of nextFloor.openings) {
      const host = wallsById.get(op.wallId)
      if (!host) {
        throw new SpacesValidationError(`Opening "${op.id}" references missing wall "${op.wallId}".`)
      }
      const check = validateOpeningOnWall(op, host, nextFloor.ceilingHeightMm)
      if (!check.valid) {
        throw new SpacesValidationError(`Opening "${op.id}" is invalid on wall "${op.wallId}": ${check.reason}`)
      }
    }

    for (const room of nextFloor.rooms) {
      if (!Array.isArray(room.polygon) || room.polygon.length < 3) {
        throw new SpacesValidationError(`Room "${room.id}" must have at least 3 polygon vertices.`)
      }
      room.polygon = room.polygon.map((p, i) => assertPoint2D(p, `room "${room.id}" polygon[${i}]`))
      if (polygonAreaSqMm(room.polygon) <= 0) {
        throw new SpacesValidationError(`Room "${room.id}" polygon must have positive area.`)
      }
    }

    for (const up of nextFloor.utilityPoints) {
      up.x = assertFiniteNumber(up.x, `utilityPoint "${up.id}" x`)
      up.y = assertFiniteNumber(up.y, `utilityPoint "${up.id}" y`)
      up.elevationMm = assertFiniteNumber(up.elevationMm, `utilityPoint "${up.id}" elevationMm`)
      if (up.wallId !== undefined && !wallsById.has(up.wallId)) {
        throw new SpacesValidationError(`UtilityPoint "${up.id}" references missing wall "${up.wallId}".`)
      }
    }

    for (const run of nextFloor.utilityRuns) {
      if (!Array.isArray(run.points) || run.points.length < 2) {
        throw new SpacesValidationError(`UtilityRun "${run.id}" must have at least 2 points.`)
      }
      run.points = run.points.map((p, i) => assertPoint3D(p, `utilityRun "${run.id}" points[${i}]`))
      if (run.diameterMm !== undefined) {
        run.diameterMm = assertPositiveNumber(run.diameterMm, `utilityRun "${run.id}" diameterMm`)
      }
    }

    for (const item of nextFloor.furniture) {
      item.x = assertFiniteNumber(item.x, `furniture "${item.id}" x`)
      item.y = assertFiniteNumber(item.y, `furniture "${item.id}" y`)
      item.elevationMm = assertFiniteNumber(item.elevationMm, `furniture "${item.id}" elevationMm`)
      item.rotationDeg = assertFiniteNumber(item.rotationDeg, `furniture "${item.id}" rotationDeg`)
      item.widthMm = assertPositiveNumber(item.widthMm, `furniture "${item.id}" widthMm`)
      item.depthMm = assertPositiveNumber(item.depthMm, `furniture "${item.id}" depthMm`)
      item.heightMm = assertPositiveNumber(item.heightMm, `furniture "${item.id}" heightMm`)
      if (item.customModelAsset !== undefined) {
        item.customModelAsset = this.assertAssetPathValidForSpace(
          space.id,
          item.customModelAsset,
          'model'
        )
      }
    }

    for (const ann of nextFloor.annotations) {
      ann.x = assertFiniteNumber(ann.x, `annotation "${ann.id}" x`)
      ann.y = assertFiniteNumber(ann.y, `annotation "${ann.id}" y`)
      if (ann.endX !== undefined) ann.endX = assertFiniteNumber(ann.endX, `annotation "${ann.id}" endX`)
      if (ann.endY !== undefined) ann.endY = assertFiniteNumber(ann.endY, `annotation "${ann.id}" endY`)
    }

    doc.floors[idx] = nextFloor
    doc.floors.sort((a, b) => a.levelIndex - b.levelIndex)
    this.saveScenarioAndTouch(space, doc)
    return nextFloor
  }

  // ===========================================================================
  // Walls (Upsert, Split with Lineage, Cascade Delete)
  // ===========================================================================

  /**
   * Upserts walls on a floor, validates (or optionally clamps) hosted openings,
   * updates coordinates of wall-mounted UtilityPoints, and optionally syncs rooms.
   * Returns the full floor collections for walls, openings, utilityPoints, and rooms.
   */
  upsertWalls(
    spaceId: string,
    scenarioId: string,
    floorId: string,
    walls: WallInput[],
    opts?: { clampOpenings?: boolean; autoDetectRooms?: boolean }
  ): { walls: Wall[]; openings: Opening[]; utilityPoints: UtilityPoint[]; rooms: Room[] } {
    const { space, doc, floor } = this.loadWritableContext(spaceId, scenarioId, floorId)
    const wallMap = new Map(floor.walls.map((w) => [w.id, w]))
    const prevWallSnapshots = new Map<string, Wall>()
    const touchedIds = new Set<string>()

    for (const input of walls) {
      const wallId = input.id !== undefined ? assertValidId(input.id, 'wallId') : makeId('wall')
      const existing = wallMap.get(wallId)
      if (existing && !prevWallSnapshots.has(wallId)) {
        prevWallSnapshots.set(wallId, clone(existing))
      }

      const start =
        input.start !== undefined
          ? assertPoint2D(input.start, `wall "${wallId}" start`)
          : existing
            ? { ...existing.start }
            : (() => {
                throw new SpacesValidationError(`New wall "${wallId}" requires start coordinates.`)
              })()
      const end =
        input.end !== undefined
          ? assertPoint2D(input.end, `wall "${wallId}" end`)
          : existing
            ? { ...existing.end }
            : (() => {
                throw new SpacesValidationError(`New wall "${wallId}" requires end coordinates.`)
              })()

      const len = wallLengthMm({ start, end })
      if (len < 1) {
        throw new SpacesValidationError(`Wall "${wallId}" must have length >= 1 mm.`)
      }

      const thicknessMm =
        input.thicknessMm !== undefined
          ? assertPositiveNumber(input.thicknessMm, `wall "${wallId}" thicknessMm`)
          : existing?.thicknessMm ?? DEFAULT_WALL_THICKNESS_MM

      const nextWall: Wall = {
        id: wallId,
        start,
        end,
        thicknessMm,
        core: {
          material: input.core?.material ?? existing?.core.material ?? 'brick',
          loadBearing: input.core?.loadBearing ?? existing?.core.loadBearing ?? false,
          ...(input.core?.fireRated !== undefined
            ? { fireRated: Boolean(input.core.fireRated) }
            : existing?.core.fireRated !== undefined
              ? { fireRated: existing.core.fireRated }
              : {}),
          ...(input.core?.notes !== undefined
            ? { notes: input.core.notes }
            : existing?.core.notes !== undefined
              ? { notes: existing.core.notes }
              : {})
        },
        leftFinish: {
          material: input.leftFinish?.material ?? existing?.leftFinish.material ?? DEFAULT_WALL_FINISH.material,
          color: input.leftFinish?.color ?? existing?.leftFinish.color ?? DEFAULT_WALL_FINISH.color,
          ...(input.leftFinish?.notes !== undefined
            ? { notes: input.leftFinish.notes }
            : existing?.leftFinish.notes !== undefined
              ? { notes: existing.leftFinish.notes }
              : {})
        },
        rightFinish: {
          material: input.rightFinish?.material ?? existing?.rightFinish.material ?? DEFAULT_WALL_FINISH.material,
          color: input.rightFinish?.color ?? existing?.rightFinish.color ?? DEFAULT_WALL_FINISH.color,
          ...(input.rightFinish?.notes !== undefined
            ? { notes: input.rightFinish.notes }
            : existing?.rightFinish.notes !== undefined
              ? { notes: existing.rightFinish.notes }
              : {})
        }
      }

      if (input.splitFromWallId !== undefined) {
        if (input.splitFromWallId !== null) {
          nextWall.splitFromWallId = assertValidId(input.splitFromWallId, 'splitFromWallId')
        }
      } else if (existing?.splitFromWallId !== undefined) {
        nextWall.splitFromWallId = existing.splitFromWallId
      }

      if (input.heightMm !== undefined) {
        if (input.heightMm !== null) {
          nextWall.heightMm = assertPositiveNumber(input.heightMm, `wall "${wallId}" heightMm`)
        }
      } else if (existing?.heightMm !== undefined) {
        nextWall.heightMm = existing.heightMm
      }

      if (input.baseElevationMm !== undefined) {
        if (input.baseElevationMm !== null) {
          nextWall.baseElevationMm = assertNonNegativeNumber(
            input.baseElevationMm,
            `wall "${wallId}" baseElevationMm`
          )
        }
      } else if (existing?.baseElevationMm !== undefined) {
        nextWall.baseElevationMm = existing.baseElevationMm
      }

      if (input.notes !== undefined) {
        assignOptionalString(nextWall, 'notes', input.notes, `wall "${wallId}" notes`)
      } else if (existing?.notes !== undefined) {
        nextWall.notes = existing.notes
      }

      if (existing) {
        const idx = floor.walls.findIndex((w) => w.id === wallId)
        floor.walls[idx] = nextWall
      } else {
        floor.walls.push(nextWall)
      }
      wallMap.set(wallId, nextWall)
      touchedIds.add(wallId)
    }

    const clampOpenings = Boolean(opts?.clampOpenings)
    for (const wallId of touchedIds) {
      const wall = wallMap.get(wallId)!
      applyOpeningBoundsForWall(wall, floor.openings, floor.ceilingHeightMm, clampOpenings)

      const wallLen = wallLengthMm(wall)
      const prevWall = prevWallSnapshots.get(wallId)
      for (const up of floor.utilityPoints) {
        if (up.wallId !== wallId) continue
        const side = up.wallSide ?? 'left'
        const rawOffset =
          up.wallOffsetMm !== undefined
            ? up.wallOffsetMm
            : prevWall
              ? projectUtilityOntoWall({ x: up.x, y: up.y }, prevWall, side).wallOffsetMm
              : projectUtilityOntoWall({ x: up.x, y: up.y }, wall, side).wallOffsetMm
        const clampedOffset = roundMm(Math.max(0, Math.min(wallLen, rawOffset)))
        const pos = computeUtilityPositionOnWall(wall, clampedOffset, side)
        up.wallSide = side
        up.wallOffsetMm = clampedOffset
        up.x = pos.x
        up.y = pos.y
      }
    }

    if (opts?.autoDetectRooms) {
      syncDetectedRoomsOnFloor(floor)
    }

    this.saveScenarioAndTouch(space, doc)
    return {
      walls: floor.walls,
      openings: floor.openings,
      utilityPoints: floor.utilityPoints,
      rooms: floor.rooms
    }
  }

  /**
   * Splits a wall at `offsetMm` from `wall.start` into two child segments,
   * preserving the root `splitFromWallId` lineage ID across re-splits and
   * re-hosting openings and wall-mounted UtilityPoints.
   * Returns the two child walls and the re-hosted openings and utilityPoints.
   */
  splitWall(
    spaceId: string,
    scenarioId: string,
    floorId: string,
    wallId: string,
    offsetMm: number
  ): { walls: Wall[]; openings: Opening[]; utilityPoints: UtilityPoint[] } {
    const { space, doc, floor } = this.loadWritableContext(spaceId, scenarioId, floorId)
    const safeWallId = assertValidId(wallId, 'wallId')
    const wallIdx = floor.walls.findIndex((w) => w.id === safeWallId)
    if (wallIdx < 0) {
      throw new SpacesNotFoundError(`Wall "${safeWallId}" not found on floor "${floor.id}".`)
    }

    const wall = floor.walls[wallIdx]
    const frame = wallTangentAndNormals(wall)
    const splitOffset = assertFiniteNumber(offsetMm, 'offsetMm')
    if (splitOffset < 1 || splitOffset > frame.lengthMm - 1) {
      throw new SpacesValidationError(
        `Split offset (${splitOffset} mm) must be strictly between 1 mm and ${roundMm(frame.lengthMm - 1)} mm.`
      )
    }

    const hostedOpenings = floor.openings.filter((o) => o.wallId === wall.id)
    for (const op of hostedOpenings) {
      const spanStart = op.offsetMm
      const spanEnd = op.offsetMm + op.widthMm
      if (splitOffset > spanStart + 1e-6 && splitOffset < spanEnd - 1e-6) {
        throw new SpacesValidationError(
          `Cannot split wall "${wall.id}" at ${roundMm(splitOffset)} mm because it intersects opening "${op.id}" (${roundMm(spanStart)}–${roundMm(spanEnd)} mm).`
        )
      }
    }

    const splitPoint: Point2D = {
      x: roundMm(wall.start.x + frame.tx * splitOffset),
      y: roundMm(wall.start.y + frame.ty * splitOffset)
    }
    const child1Len = wallLengthMm({ start: wall.start, end: splitPoint })
    const child2Len = wallLengthMm({ start: splitPoint, end: wall.end })
    if (child1Len < 1 || child2Len < 1) {
      throw new SpacesValidationError(
        `Split offset (${roundMm(splitOffset)} mm) produces a degenerate wall segment shorter than 1 mm.`
      )
    }

    const rootLineageId = wall.splitFromWallId ?? wall.id
    const child1: Wall = {
      ...clone(wall),
      id: makeId('wall'),
      splitFromWallId: rootLineageId,
      start: { ...wall.start },
      end: { ...splitPoint }
    }
    const child2: Wall = {
      ...clone(wall),
      id: makeId('wall'),
      splitFromWallId: rootLineageId,
      start: { ...splitPoint },
      end: { ...wall.end }
    }

    // Re-host openings cleanly (validate before mutating floor)
    const rehostedOpenings: Opening[] = []
    for (const op of hostedOpenings) {
      const belongsToFirst = op.offsetMm + op.widthMm <= splitOffset + 1e-6
      const target = belongsToFirst ? child1 : child2
      const targetLen = belongsToFirst ? child1Len : child2Len
      if (op.widthMm > targetLen + 1e-6) {
        throw new SpacesValidationError(
          `Opening "${op.id}" (width ${roundMm(op.widthMm)} mm) does not fit on split segment (${roundMm(targetLen)} mm).`
        )
      }
      const rawOffset = belongsToFirst ? op.offsetMm : op.offsetMm - splitOffset
      const adjustedOffset = roundMm(Math.max(0, Math.min(targetLen - op.widthMm, rawOffset)))
      const candidate: Opening = { ...op, wallId: target.id, offsetMm: adjustedOffset }
      const check = validateOpeningOnWall(candidate, target, floor.ceilingHeightMm)
      if (!check.valid) {
        throw new SpacesValidationError(
          `Opening "${op.id}" cannot be re-hosted onto split segment "${target.id}": ${check.reason}`
        )
      }
      rehostedOpenings.push(candidate)
    }

    const rehostedOpeningMap = new Map(rehostedOpenings.map((o) => [o.id, o]))
    floor.openings = floor.openings.map((o) => rehostedOpeningMap.get(o.id) ?? o)

    // Re-host wall-mounted UtilityPoints
    const rehostedUtilityPoints: UtilityPoint[] = []
    for (const up of floor.utilityPoints) {
      if (up.wallId !== wall.id) continue
      const side = up.wallSide ?? 'left'
      const rawOffset =
        up.wallOffsetMm !== undefined
          ? up.wallOffsetMm
          : projectUtilityOntoWall({ x: up.x, y: up.y }, wall, side).wallOffsetMm
      const belongsToFirst = rawOffset <= splitOffset + 1e-6
      const target = belongsToFirst ? child1 : child2
      const targetLen = belongsToFirst ? child1Len : child2Len
      const newOffset = roundMm(
        Math.max(0, Math.min(targetLen, belongsToFirst ? rawOffset : rawOffset - splitOffset))
      )
      const pos = computeUtilityPositionOnWall(target, newOffset, side)
      up.wallId = target.id
      up.wallSide = side
      up.wallOffsetMm = newOffset
      up.x = pos.x
      up.y = pos.y
      rehostedUtilityPoints.push(up)
    }

    floor.walls.splice(wallIdx, 1, child1, child2)
    this.saveScenarioAndTouch(space, doc)

    return {
      walls: [child1, child2],
      openings: rehostedOpenings,
      utilityPoints: rehostedUtilityPoints
    }
  }

  deleteWalls(
    spaceId: string,
    scenarioId: string,
    floorId: string,
    wallIds: string[]
  ): { deletedWallIds: string[]; deletedOpeningIds: string[]; detachedUtilityPointIds: string[] } {
    const { space, doc, floor } = this.loadWritableContext(spaceId, scenarioId, floorId)
    const idSet = new Set(wallIds.map((id) => assertValidId(id, 'wallId')))

    const deletedWallIds: string[] = []
    floor.walls = floor.walls.filter((w) => {
      if (idSet.has(w.id)) {
        deletedWallIds.push(w.id)
        return false
      }
      return true
    })

    if (deletedWallIds.length === 0) {
      return { deletedWallIds: [], deletedOpeningIds: [], detachedUtilityPointIds: [] }
    }

    const deletedWallSet = new Set(deletedWallIds)
    const deletedOpeningIds: string[] = []
    floor.openings = floor.openings.filter((o) => {
      if (deletedWallSet.has(o.wallId)) {
        deletedOpeningIds.push(o.id)
        return false
      }
      return true
    })

    const detachedUtilityPointIds: string[] = []
    for (const up of floor.utilityPoints) {
      if (up.wallId && deletedWallSet.has(up.wallId)) {
        delete up.wallId
        delete up.wallSide
        delete up.wallOffsetMm
        detachedUtilityPointIds.push(up.id)
      }
    }

    this.saveScenarioAndTouch(space, doc)
    return { deletedWallIds, deletedOpeningIds, detachedUtilityPointIds }
  }

  // ===========================================================================
  // Openings
  // ===========================================================================

  upsertOpenings(
    spaceId: string,
    scenarioId: string,
    floorId: string,
    openings: OpeningInput[]
  ): Opening[] {
    const { space, doc, floor } = this.loadWritableContext(spaceId, scenarioId, floorId)
    const wallMap = new Map(floor.walls.map((w) => [w.id, w]))
    const openingMap = new Map(floor.openings.map((o) => [o.id, o]))
    const result: Opening[] = []

    for (const input of openings) {
      const opId = input.id !== undefined ? assertValidId(input.id, 'openingId') : makeId('op')
      const existing = openingMap.get(opId)
      const wallId =
        input.wallId !== undefined
          ? assertValidId(input.wallId, 'wallId')
          : existing?.wallId ??
            (() => {
              throw new SpacesValidationError(`New opening "${opId}" requires wallId.`)
            })()

      const hostWall = wallMap.get(wallId)
      if (!hostWall) {
        throw new SpacesNotFoundError(`Host wall "${wallId}" not found for opening "${opId}".`)
      }

      const kind: OpeningKind = input.kind ?? existing?.kind ?? 'door'
      const offsetMm =
        input.offsetMm !== undefined
          ? assertNonNegativeNumber(input.offsetMm, `opening "${opId}" offsetMm`)
          : existing?.offsetMm ?? 0
      const widthMm =
        input.widthMm !== undefined
          ? assertPositiveNumber(input.widthMm, `opening "${opId}" widthMm`)
          : existing?.widthMm ?? (kind === 'window' ? 1200 : 900)
      const heightMm =
        input.heightMm !== undefined
          ? assertPositiveNumber(input.heightMm, `opening "${opId}" heightMm`)
          : existing?.heightMm ?? (kind === 'window' ? 1400 : 2100)
      const sillHeightMm =
        input.sillHeightMm !== undefined
          ? assertNonNegativeNumber(input.sillHeightMm, `opening "${opId}" sillHeightMm`)
          : existing?.sillHeightMm ?? (kind === 'window' ? 850 : 0)

      const next: Opening = {
        id: opId,
        wallId,
        kind,
        offsetMm,
        widthMm,
        heightMm,
        sillHeightMm
      }

      if (input.swingSide !== undefined) {
        if (input.swingSide !== null) next.swingSide = input.swingSide
      } else if (existing?.swingSide !== undefined) {
        next.swingSide = existing.swingSide
      }
      if (input.hingeEnd !== undefined) {
        if (input.hingeEnd !== null) next.hingeEnd = input.hingeEnd
      } else if (existing?.hingeEnd !== undefined) {
        next.hingeEnd = existing.hingeEnd
      }
      if (input.frameColor !== undefined) {
        assignOptionalString(next, 'frameColor', input.frameColor, `opening "${opId}" frameColor`)
      } else if (existing?.frameColor !== undefined) {
        next.frameColor = existing.frameColor
      }
      if (input.notes !== undefined) {
        assignOptionalString(next, 'notes', input.notes, `opening "${opId}" notes`)
      } else if (existing?.notes !== undefined) {
        next.notes = existing.notes
      }

      const check = validateOpeningOnWall(next, hostWall, floor.ceilingHeightMm)
      if (!check.valid) {
        throw new SpacesValidationError(`Opening "${opId}" is invalid on wall "${wallId}": ${check.reason}`)
      }

      if (existing) {
        const idx = floor.openings.findIndex((o) => o.id === opId)
        floor.openings[idx] = next
      } else {
        floor.openings.push(next)
      }
      openingMap.set(opId, next)
      result.push(next)
    }

    this.saveScenarioAndTouch(space, doc)
    return result
  }

  deleteOpenings(
    spaceId: string,
    scenarioId: string,
    floorId: string,
    openingIds: string[]
  ): { deletedOpeningIds: string[] } {
    const { space, doc, floor } = this.loadWritableContext(spaceId, scenarioId, floorId)
    const idSet = new Set(openingIds.map((id) => assertValidId(id, 'openingId')))
    const deletedOpeningIds: string[] = []
    floor.openings = floor.openings.filter((o) => {
      if (idSet.has(o.id)) {
        deletedOpeningIds.push(o.id)
        return false
      }
      return true
    })
    if (deletedOpeningIds.length > 0) {
      this.saveScenarioAndTouch(space, doc)
    }
    return { deletedOpeningIds }
  }

  // ===========================================================================
  // Rooms
  // ===========================================================================

  upsertRooms(spaceId: string, scenarioId: string, floorId: string, rooms: RoomInput[]): Room[] {
    const { space, doc, floor } = this.loadWritableContext(spaceId, scenarioId, floorId)
    const roomMap = new Map(floor.rooms.map((r) => [r.id, r]))
    const result: Room[] = []

    for (const input of rooms) {
      const roomId = input.id !== undefined ? assertValidId(input.id, 'roomId') : makeId('room')
      const existing = roomMap.get(roomId)

      const polygon =
        input.polygon !== undefined
          ? input.polygon.map((p, i) => assertPoint2D(p, `room "${roomId}" polygon[${i}]`))
          : existing
            ? clone(existing.polygon)
            : (() => {
                throw new SpacesValidationError(`New room "${roomId}" requires a polygon with >= 3 points.`)
              })()

      if (polygon.length < 3 || polygonAreaSqMm(polygon) <= 0) {
        throw new SpacesValidationError(`Room "${roomId}" polygon must have >= 3 vertices and positive area.`)
      }

      const next: Room = {
        id: roomId,
        name:
          input.name !== undefined
            ? assertNonEmptyString(input.name, `room "${roomId}" name`)
            : existing?.name ?? `Room ${floor.rooms.length + 1}`,
        category: input.category ?? existing?.category ?? 'other',
        polygon,
        floorFinish: {
          material: input.floorFinish?.material ?? existing?.floorFinish.material ?? DEFAULT_FLOOR_FINISH.material,
          color: input.floorFinish?.color ?? existing?.floorFinish.color ?? DEFAULT_FLOOR_FINISH.color,
          ...(input.floorFinish?.notes !== undefined
            ? { notes: input.floorFinish.notes }
            : existing?.floorFinish.notes !== undefined
              ? { notes: existing.floorFinish.notes }
              : {})
        },
        ceilingFinish: {
          material:
            input.ceilingFinish?.material ?? existing?.ceilingFinish.material ?? DEFAULT_CEILING_FINISH.material,
          color: input.ceilingFinish?.color ?? existing?.ceilingFinish.color ?? DEFAULT_CEILING_FINISH.color,
          ...(input.ceilingFinish?.notes !== undefined
            ? { notes: input.ceilingFinish.notes }
            : existing?.ceilingFinish.notes !== undefined
              ? { notes: existing.ceilingFinish.notes }
              : {})
        }
      }

      if (input.ceilingHeightMm !== undefined) {
        if (input.ceilingHeightMm !== null) {
          next.ceilingHeightMm = assertPositiveNumber(
            input.ceilingHeightMm,
            `room "${roomId}" ceilingHeightMm`
          )
        }
      } else if (existing?.ceilingHeightMm !== undefined) {
        next.ceilingHeightMm = existing.ceilingHeightMm
      }
      if (input.notes !== undefined) {
        assignOptionalString(next, 'notes', input.notes, `room "${roomId}" notes`)
      } else if (existing?.notes !== undefined) {
        next.notes = existing.notes
      }

      if (existing) {
        const idx = floor.rooms.findIndex((r) => r.id === roomId)
        floor.rooms[idx] = next
      } else {
        floor.rooms.push(next)
      }
      roomMap.set(roomId, next)
      result.push(next)
    }

    this.saveScenarioAndTouch(space, doc)
    return result
  }

  deleteRooms(
    spaceId: string,
    scenarioId: string,
    floorId: string,
    roomIds: string[]
  ): { deletedRoomIds: string[] } {
    const { space, doc, floor } = this.loadWritableContext(spaceId, scenarioId, floorId)
    const idSet = new Set(roomIds.map((id) => assertValidId(id, 'roomId')))
    const deletedRoomIds: string[] = []
    floor.rooms = floor.rooms.filter((r) => {
      if (idSet.has(r.id)) {
        deletedRoomIds.push(r.id)
        return false
      }
      return true
    })
    if (deletedRoomIds.length > 0) {
      this.saveScenarioAndTouch(space, doc)
    }
    return { deletedRoomIds }
  }

  detectAndSyncRooms(spaceId: string, scenarioId: string, floorId: string): Room[] {
    const { space, doc, floor } = this.loadWritableContext(spaceId, scenarioId, floorId)
    const rooms = syncDetectedRoomsOnFloor(floor)
    this.saveScenarioAndTouch(space, doc)
    return rooms
  }

  // ===========================================================================
  // Utilities (Points & Runs)
  // ===========================================================================

  upsertUtilities(
    spaceId: string,
    scenarioId: string,
    floorId: string,
    input: UpsertUtilitiesInput
  ): { utilityPoints: UtilityPoint[]; utilityRuns: UtilityRun[] } {
    const { space, doc, floor } = this.loadWritableContext(spaceId, scenarioId, floorId)
    const wallMap = new Map(floor.walls.map((w) => [w.id, w]))
    const pointMap = new Map(floor.utilityPoints.map((p) => [p.id, p]))
    const runMap = new Map(floor.utilityRuns.map((r) => [r.id, r]))

    const upsertedPoints: UtilityPoint[] = []
    for (const pInput of input.points ?? []) {
      const id = pInput.id !== undefined ? assertValidId(pInput.id, 'utilityPointId') : makeId('util')
      const existing = pointMap.get(id)
      const system = pInput.system ?? existing?.system
      const kind = pInput.kind ?? existing?.kind
      if (!system || !kind) {
        throw new SpacesValidationError(`UtilityPoint "${id}" requires system and kind.`)
      }
      const elevationMm =
        pInput.elevationMm !== undefined
          ? assertFiniteNumber(pInput.elevationMm, `utilityPoint "${id}" elevationMm`)
          : existing?.elevationMm ?? 300

      const next: UtilityPoint = {
        id,
        system,
        kind,
        x: 0,
        y: 0,
        elevationMm
      }

      const wallId =
        pInput.wallId === null
          ? undefined
          : pInput.wallId !== undefined
            ? assertValidId(pInput.wallId, 'wallId')
            : existing?.wallId

      if (wallId) {
        const wall = wallMap.get(wallId)
        if (!wall) {
          throw new SpacesNotFoundError(`Host wall "${wallId}" not found for utilityPoint "${id}".`)
        }
        const explicitSide =
          pInput.wallSide === null
            ? undefined
            : pInput.wallSide !== undefined
              ? pInput.wallSide
              : existing?.wallSide
        const explicitOffset =
          pInput.wallOffsetMm === null
            ? undefined
            : pInput.wallOffsetMm !== undefined
              ? assertNonNegativeNumber(pInput.wallOffsetMm, `utilityPoint "${id}" wallOffsetMm`)
              : existing?.wallId === wallId && pInput.x === undefined && pInput.y === undefined
                ? existing.wallOffsetMm
                : undefined

        if (explicitOffset !== undefined) {
          const wallLen = wallLengthMm(wall)
          const side = explicitSide ?? 'left'
          const clampedOffset = roundMm(Math.max(0, Math.min(wallLen, explicitOffset)))
          const pos = computeUtilityPositionOnWall(wall, clampedOffset, side)
          next.x = pos.x
          next.y = pos.y
          next.wallId = wallId
          next.wallSide = side
          next.wallOffsetMm = clampedOffset
        } else {
          const rawX = pInput.x !== undefined ? assertFiniteNumber(pInput.x, 'x') : existing?.x
          const rawY = pInput.y !== undefined ? assertFiniteNumber(pInput.y, 'y') : existing?.y
          if (rawX === undefined || rawY === undefined) {
            throw new SpacesValidationError(
              `Wall-mounted utilityPoint "${id}" requires either wallOffsetMm or (x, y).`
            )
          }
          const projected = projectUtilityOntoWall({ x: rawX, y: rawY }, wall, explicitSide)
          next.x = projected.x
          next.y = projected.y
          next.wallId = wallId
          next.wallSide = projected.wallSide
          next.wallOffsetMm = projected.wallOffsetMm
        }
      } else {
        const x = pInput.x !== undefined ? assertFiniteNumber(pInput.x, `utilityPoint "${id}" x`) : existing?.x
        const y = pInput.y !== undefined ? assertFiniteNumber(pInput.y, `utilityPoint "${id}" y`) : existing?.y
        if (x === undefined || y === undefined) {
          throw new SpacesValidationError(`UtilityPoint "${id}" requires finite x and y coordinates.`)
        }
        next.x = x
        next.y = y
      }

      if (pInput.circuitOrZone !== undefined) {
        assignOptionalString(next, 'circuitOrZone', pInput.circuitOrZone, 'circuitOrZone')
      } else if (existing?.circuitOrZone !== undefined) {
        next.circuitOrZone = existing.circuitOrZone
      }
      if (pInput.label !== undefined) {
        assignOptionalString(next, 'label', pInput.label, 'label')
      } else if (existing?.label !== undefined) {
        next.label = existing.label
      }
      if (pInput.notes !== undefined) {
        assignOptionalString(next, 'notes', pInput.notes, 'notes')
      } else if (existing?.notes !== undefined) {
        next.notes = existing.notes
      }

      if (existing) {
        const idx = floor.utilityPoints.findIndex((p) => p.id === id)
        floor.utilityPoints[idx] = next
      } else {
        floor.utilityPoints.push(next)
      }
      pointMap.set(id, next)
      upsertedPoints.push(next)
    }

    const upsertedRuns: UtilityRun[] = []
    for (const rInput of input.runs ?? []) {
      const id = rInput.id !== undefined ? assertValidId(rInput.id, 'utilityRunId') : makeId('run')
      const existing = runMap.get(id)
      const system = rInput.system ?? existing?.system
      const kind = rInput.kind ?? existing?.kind
      const mounting = rInput.mounting ?? existing?.mounting ?? 'in-wall'
      if (!system || !kind) {
        throw new SpacesValidationError(`UtilityRun "${id}" requires system and kind.`)
      }
      const points =
        rInput.points !== undefined
          ? rInput.points.map((p, i) => assertPoint3D(p, `utilityRun "${id}" points[${i}]`))
          : existing
            ? clone(existing.points)
            : []
      if (points.length < 2) {
        throw new SpacesValidationError(`UtilityRun "${id}" must have at least 2 points.`)
      }

      const next: UtilityRun = { id, system, kind, mounting, points }
      if (rInput.diameterMm !== undefined) {
        if (rInput.diameterMm !== null) {
          next.diameterMm = assertPositiveNumber(rInput.diameterMm, `utilityRun "${id}" diameterMm`)
        }
      } else if (existing?.diameterMm !== undefined) {
        next.diameterMm = existing.diameterMm
      }
      if (rInput.circuitOrZone !== undefined) {
        assignOptionalString(next, 'circuitOrZone', rInput.circuitOrZone, 'circuitOrZone')
      } else if (existing?.circuitOrZone !== undefined) {
        next.circuitOrZone = existing.circuitOrZone
      }
      if (rInput.label !== undefined) {
        assignOptionalString(next, 'label', rInput.label, 'label')
      } else if (existing?.label !== undefined) {
        next.label = existing.label
      }
      if (rInput.notes !== undefined) {
        assignOptionalString(next, 'notes', rInput.notes, 'notes')
      } else if (existing?.notes !== undefined) {
        next.notes = existing.notes
      }

      if (existing) {
        const idx = floor.utilityRuns.findIndex((r) => r.id === id)
        floor.utilityRuns[idx] = next
      } else {
        floor.utilityRuns.push(next)
      }
      runMap.set(id, next)
      upsertedRuns.push(next)
    }

    this.saveScenarioAndTouch(space, doc)
    return { utilityPoints: upsertedPoints, utilityRuns: upsertedRuns }
  }

  deleteUtilities(
    spaceId: string,
    scenarioId: string,
    floorId: string,
    input: { pointIds?: string[]; runIds?: string[] }
  ): { deletedPointIds: string[]; deletedRunIds: string[] } {
    const { space, doc, floor } = this.loadWritableContext(spaceId, scenarioId, floorId)
    const pointIdSet = new Set((input.pointIds ?? []).map((id) => assertValidId(id, 'utilityPointId')))
    const runIdSet = new Set((input.runIds ?? []).map((id) => assertValidId(id, 'utilityRunId')))

    const deletedPointIds: string[] = []
    floor.utilityPoints = floor.utilityPoints.filter((p) => {
      if (pointIdSet.has(p.id)) {
        deletedPointIds.push(p.id)
        return false
      }
      return true
    })

    const deletedRunIds: string[] = []
    floor.utilityRuns = floor.utilityRuns.filter((r) => {
      if (runIdSet.has(r.id)) {
        deletedRunIds.push(r.id)
        return false
      }
      return true
    })

    if (deletedPointIds.length > 0 || deletedRunIds.length > 0) {
      this.saveScenarioAndTouch(space, doc)
    }
    return { deletedPointIds, deletedRunIds }
  }

  // ===========================================================================
  // Furniture
  // ===========================================================================

  upsertFurniture(
    spaceId: string,
    scenarioId: string,
    floorId: string,
    items: FurnitureInput[]
  ): FurnitureItem[] {
    const { space, doc, floor } = this.loadWritableContext(spaceId, scenarioId, floorId)
    const itemMap = new Map(floor.furniture.map((f) => [f.id, f]))
    const result: FurnitureItem[] = []

    for (const input of items) {
      const id = input.id !== undefined ? assertValidId(input.id, 'furnitureId') : makeId('furn')
      const existing = itemMap.get(id)
      const preset: FurniturePreset = input.preset ?? existing?.preset ?? 'box'
      const spec = FURNITURE_CATALOG[preset]
      if (!spec) {
        throw new SpacesValidationError(`Unknown furniture preset "${preset}".`)
      }

      const x =
        input.x !== undefined
          ? assertFiniteNumber(input.x, `furniture "${id}" x`)
          : existing?.x ??
            (() => {
              throw new SpacesValidationError(`New furniture "${id}" requires x coordinate.`)
            })()
      const y =
        input.y !== undefined
          ? assertFiniteNumber(input.y, `furniture "${id}" y`)
          : existing?.y ??
            (() => {
              throw new SpacesValidationError(`New furniture "${id}" requires y coordinate.`)
            })()

      const next: FurnitureItem = {
        id,
        name: input.name !== undefined ? assertNonEmptyString(input.name, `furniture "${id}" name`) : existing?.name ?? spec.label,
        category: input.category ?? existing?.category ?? spec.category,
        preset,
        x,
        y,
        elevationMm:
          input.elevationMm !== undefined
            ? assertFiniteNumber(input.elevationMm, `furniture "${id}" elevationMm`)
            : existing?.elevationMm ?? spec.defaultElevationMm,
        rotationDeg:
          input.rotationDeg !== undefined
            ? assertFiniteNumber(input.rotationDeg, `furniture "${id}" rotationDeg`)
            : existing?.rotationDeg ?? 0,
        widthMm:
          input.widthMm !== undefined
            ? assertPositiveNumber(input.widthMm, `furniture "${id}" widthMm`)
            : existing?.widthMm ?? spec.defaultWidthMm,
        depthMm:
          input.depthMm !== undefined
            ? assertPositiveNumber(input.depthMm, `furniture "${id}" depthMm`)
            : existing?.depthMm ?? spec.defaultDepthMm,
        heightMm:
          input.heightMm !== undefined
            ? assertPositiveNumber(input.heightMm, `furniture "${id}" heightMm`)
            : existing?.heightMm ?? spec.defaultHeightMm,
        material: input.material ?? existing?.material ?? spec.defaultMaterial,
        color: input.color ?? existing?.color ?? spec.defaultColor
      }

      if (input.secondaryColor !== undefined) {
        assignOptionalString(next, 'secondaryColor', input.secondaryColor, 'secondaryColor')
      } else if (existing?.secondaryColor !== undefined) {
        next.secondaryColor = existing.secondaryColor
      } else if (!existing && spec.defaultSecondaryColor) {
        next.secondaryColor = spec.defaultSecondaryColor
      }

      if (input.customModelAsset !== undefined) {
        if (input.customModelAsset !== null) {
          next.customModelAsset = this.assertAssetPathValidForSpace(
            space.id,
            input.customModelAsset,
            'model'
          )
        }
      } else if (existing?.customModelAsset !== undefined) {
        next.customModelAsset = existing.customModelAsset
      }

      if (input.brand !== undefined) {
        assignOptionalString(next, 'brand', input.brand, 'brand')
      } else if (existing?.brand !== undefined) {
        next.brand = existing.brand
      }
      if (input.url !== undefined) {
        assignOptionalString(next, 'url', input.url, 'url')
      } else if (existing?.url !== undefined) {
        next.url = existing.url
      }
      if (input.notes !== undefined) {
        assignOptionalString(next, 'notes', input.notes, 'notes')
      } else if (existing?.notes !== undefined) {
        next.notes = existing.notes
      }
      if (input.locked !== undefined) {
        next.locked = Boolean(input.locked)
      } else if (existing?.locked !== undefined) {
        next.locked = existing.locked
      }

      if (existing) {
        const idx = floor.furniture.findIndex((f) => f.id === id)
        floor.furniture[idx] = next
      } else {
        floor.furniture.push(next)
      }
      itemMap.set(id, next)
      result.push(next)
    }

    this.saveScenarioAndTouch(space, doc)
    return result
  }

  deleteFurniture(
    spaceId: string,
    scenarioId: string,
    floorId: string,
    itemIds: string[]
  ): { deletedFurnitureIds: string[] } {
    const { space, doc, floor } = this.loadWritableContext(spaceId, scenarioId, floorId)
    const idSet = new Set(itemIds.map((id) => assertValidId(id, 'furnitureId')))
    const deletedFurnitureIds: string[] = []
    floor.furniture = floor.furniture.filter((f) => {
      if (idSet.has(f.id)) {
        deletedFurnitureIds.push(f.id)
        return false
      }
      return true
    })
    if (deletedFurnitureIds.length > 0) {
      this.saveScenarioAndTouch(space, doc)
    }
    return { deletedFurnitureIds }
  }

  // ===========================================================================
  // Annotations
  // ===========================================================================

  upsertAnnotations(
    spaceId: string,
    scenarioId: string,
    floorId: string,
    annotations: AnnotationInput[]
  ): Annotation[] {
    const { space, doc, floor } = this.loadWritableContext(spaceId, scenarioId, floorId)
    const annMap = new Map(floor.annotations.map((a) => [a.id, a]))
    const result: Annotation[] = []

    for (const input of annotations) {
      const id = input.id !== undefined ? assertValidId(input.id, 'annotationId') : makeId('ann')
      const existing = annMap.get(id)
      const x =
        input.x !== undefined
          ? assertFiniteNumber(input.x, `annotation "${id}" x`)
          : existing?.x ??
            (() => {
              throw new SpacesValidationError(`New annotation "${id}" requires x coordinate.`)
            })()
      const y =
        input.y !== undefined
          ? assertFiniteNumber(input.y, `annotation "${id}" y`)
          : existing?.y ??
            (() => {
              throw new SpacesValidationError(`New annotation "${id}" requires y coordinate.`)
            })()

      const next: Annotation = {
        id,
        kind: input.kind ?? existing?.kind ?? 'note',
        x,
        y,
        text:
          input.text !== undefined
            ? assertNonEmptyString(input.text, `annotation "${id}" text`)
            : existing?.text ??
              (() => {
                throw new SpacesValidationError(`New annotation "${id}" requires text.`)
              })()
      }

      if (input.endX !== undefined) {
        if (input.endX !== null) next.endX = assertFiniteNumber(input.endX, `annotation "${id}" endX`)
      } else if (existing?.endX !== undefined) {
        next.endX = existing.endX
      }
      if (input.endY !== undefined) {
        if (input.endY !== null) next.endY = assertFiniteNumber(input.endY, `annotation "${id}" endY`)
      } else if (existing?.endY !== undefined) {
        next.endY = existing.endY
      }
      if (input.color !== undefined) {
        assignOptionalString(next, 'color', input.color, `annotation "${id}" color`)
      } else if (existing?.color !== undefined) {
        next.color = existing.color
      }

      if (existing) {
        const idx = floor.annotations.findIndex((a) => a.id === id)
        floor.annotations[idx] = next
      } else {
        floor.annotations.push(next)
      }
      annMap.set(id, next)
      result.push(next)
    }

    this.saveScenarioAndTouch(space, doc)
    return result
  }

  deleteAnnotations(
    spaceId: string,
    scenarioId: string,
    floorId: string,
    annotationIds: string[]
  ): { deletedAnnotationIds: string[] } {
    const { space, doc, floor } = this.loadWritableContext(spaceId, scenarioId, floorId)
    const idSet = new Set(annotationIds.map((id) => assertValidId(id, 'annotationId')))
    const deletedAnnotationIds: string[] = []
    floor.annotations = floor.annotations.filter((a) => {
      if (idSet.has(a.id)) {
        deletedAnnotationIds.push(a.id)
        return false
      }
      return true
    })
    if (deletedAnnotationIds.length > 0) {
      this.saveScenarioAndTouch(space, doc)
    }
    return { deletedAnnotationIds }
  }

  // ===========================================================================
  // Assets (Trace Images & .glb Models)
  // ===========================================================================

  addAsset(
    spaceId: string,
    input: AddAssetInput
  ): { assetPath: string; bytes: number; mimeType: string } {
    const space = this.loadSpaceRecord(spaceId)
    const filename = assertNonEmptyString(input.filename, 'filename')
    if (filename.includes('\0')) {
      throw new SpacesValidationError('Asset filename contains invalid characters.')
    }
    const ext = path.extname(path.basename(filename)).toLowerCase()

    const isTrace = input.kind === 'trace'
    const isModel = input.kind === 'model'
    if (!isTrace && !isModel) {
      throw new SpacesValidationError(`Unsupported asset kind "${String(input.kind)}".`)
    }
    if (isTrace && !ALLOWED_TRACE_EXT_SET.has(ext)) {
      throw new SpacesValidationError(
        `Unsupported trace image extension "${ext}". Allowed: ${ALLOWED_TRACE_EXTENSIONS.join(', ')}.`
      )
    }
    if (isModel && !ALLOWED_MODEL_EXT_SET.has(ext)) {
      throw new SpacesValidationError(
        `Unsupported 3D model extension "${ext}". Allowed: ${ALLOWED_MODEL_EXTENSIONS.join(', ')}.`
      )
    }

    const maxBytes = isTrace ? MAX_TRACE_IMAGE_BYTES : MAX_GLB_MODEL_BYTES
    const hasBase64 = typeof input.base64 === 'string' && input.base64.length > 0
    const hasSourcePath = typeof input.sourcePath === 'string' && input.sourcePath.length > 0
    if (hasBase64 === hasSourcePath) {
      throw new SpacesValidationError('Provide exactly one of base64 or sourcePath when adding an asset.')
    }

    let buffer: Buffer
    if (hasBase64) {
      buffer = decodeBase64Strict(input.base64!, maxBytes)
    } else {
      const sourcePath = input.sourcePath!
      let stats: fs.Stats
      try {
        stats = fs.statSync(sourcePath)
      } catch (err) {
        throw new SpacesNotFoundError(
          `Source asset file "${sourcePath}" not found: ${err instanceof Error ? err.message : String(err)}`
        )
      }
      if (!stats.isFile()) {
        throw new SpacesValidationError(`Source asset path "${sourcePath}" is not a regular file.`)
      }
      if (stats.size === 0) {
        throw new SpacesValidationError('Asset file is empty.')
      }
      if (stats.size > maxBytes) {
        throw new SpacesValidationError(
          `Asset exceeds maximum allowed size (${maxBytes} bytes).`
        )
      }
      buffer = fs.readFileSync(sourcePath)
    }

    const assetFilename = `${isTrace ? 'trace' : 'model'}-${crypto.randomBytes(6).toString('hex')}${ext}`
    const assetPath = `assets/${assetFilename}`
    const assetsDir = this.resolveAssetsDir(space.id)
    const targetPath = path.join(assetsDir, assetFilename)
    assertWithinRoot(assetsDir, targetPath, false)

    writeFileAtomic(targetPath, buffer)
    return {
      assetPath,
      bytes: buffer.length,
      mimeType: MIME_BY_EXT[ext]
    }
  }

  readAsset(spaceId: string, assetPath: string): { base64: string; mimeType: string; bytes: number } {
    this.loadSpaceRecord(spaceId)
    const { normalized, fullPath } = this.resolveAssetPath(spaceId, assetPath)
    const stats = lstatIfExists(fullPath)
    if (!stats) {
      throw new SpacesNotFoundError(`Asset "${normalized}" not found in space "${spaceId}".`)
    }
    if (!stats.isFile()) {
      throw new SpacesValidationError(`Asset "${normalized}" is not a regular file.`)
    }
    const ext = path.extname(normalized).toLowerCase()
    const buf = fs.readFileSync(fullPath)
    return {
      base64: buf.toString('base64'),
      mimeType: MIME_BY_EXT[ext] ?? 'application/octet-stream',
      bytes: buf.length
    }
  }

  deleteAsset(
    spaceId: string,
    assetPath: string
  ): { deleted: boolean; keptBecauseReferenced?: boolean } {
    const space = this.loadSpaceRecord(spaceId)
    const { normalized, fullPath } = this.resolveAssetPath(space.id, assetPath)
    const normalizedLower = normalized.toLowerCase()

    for (const summary of space.scenarios) {
      const scenarioPath = this.resolveScenarioPath(space.id, summary.id)
      if (!lstatIfExists(scenarioPath)) continue
      const doc = readJsonFile<ScenarioDocument>(scenarioPath, `scenario "${summary.id}"`)
      for (const floor of doc.floors) {
        if (floor.traceUnderlay?.assetPath?.toLowerCase() === normalizedLower) {
          return { deleted: false, keptBecauseReferenced: true }
        }
        if (
          floor.furniture.some(
            (item) => item.customModelAsset?.toLowerCase() === normalizedLower
          )
        ) {
          return { deleted: false, keptBecauseReferenced: true }
        }
      }
    }

    const stats = lstatIfExists(fullPath)
    if (!stats) {
      return { deleted: false }
    }
    if (!stats.isFile()) {
      throw new SpacesValidationError(`Asset "${normalized}" is not a regular file.`)
    }
    fs.unlinkSync(fullPath)
    return { deleted: true }
  }
}
