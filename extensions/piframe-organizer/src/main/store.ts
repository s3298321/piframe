/**
 * File-backed entity store for `piframe-organizer`.
 *
 * Entities are stored one-per-file under:
 *   `<vault>/.pi/piframe-extension-data/piframe-organizer/{purposes,goals,tacticals}/`
 * using `<safe-title>--<id>.json` (non-private) or `<safe-title>--<id>.json.pifenc` (private).
 *
 * Organizer contains zero encryption or key-management code of its own: all
 * private-file operations are delegated to an optional cross-extension privacy
 * service (`vault.privacy`, provided by `piframe-private`). Filenames carry the
 * human-readable title so non-private children can display locked parent names
 * without ever reading or decrypting `.pifenc` contents.
 */

import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import {
  ORGANIZER_REL_ROOT,
  type AddAssociationInput,
  type AddTacticalActionInput,
  type CreateGoalInput,
  type CreatePurposeInput,
  type CreateTacticalInput,
  type JournalEntry,
  type OrganizerCollection,
  type OrganizerEntityKind,
  type OrganizerLogActor,
  type OrganizerLogEntry,
  type OrganizerPrivacyClient,
  type OrganizerPurpose,
  type OrganizerSnapshot,
  type OrganizerStrategicGoal,
  type OrganizerTactical,
  type RemoveAssociationSelector,
  type SourceAssociationMatch,
  type TacticalAction,
  type TacticalActionStatus,
  type TacticalAssociation,
  type UpdateGoalInput,
  type UpdatePurposeInput,
  type UpdateTacticalActionInput,
  type UpdateTacticalInput
} from '../shared/types'
import {
  appendActivityLog,
  buildUpdateLogEntries,
  entityKindLabel,
  makeLogEntry,
  readActivityLog,
  snippetForSummary
} from './activity-log'

const MAX_TITLE_FILENAME_LEN = 80
const MAX_ENTITY_ID_LEN = 128
const VALID_ENTITY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const JSON_SUFFIX = '.json'
const ENCRYPTED_SUFFIX = '.json.pifenc'
const PIFENC_EXT = '.pifenc'
const LOCKED_ERROR_PREFIX = 'PIFRAME_FILE_LAYER_LOCKED:'
const ORGANIZER_PREFIX_SEGMENTS = ORGANIZER_REL_ROOT.split('/')

export class OrganizerConflictError extends Error {
  readonly code = 'ECONFLICT'

  constructor(message: string) {
    super(message)
    this.name = 'OrganizerConflictError'
  }
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

function computeFileHash(filePath: string): string {
  return sha256Hex(readFileSync(filePath))
}

function assertFileHashMatches(filePath: string, expectedHash: string, label: string): void {
  if (!existsSync(filePath)) {
    throw new OrganizerConflictError(
      `Conflict: ${label} was removed or renamed externally. Reload and retry.`
    )
  }
  const actualHash = computeFileHash(filePath)
  if (actualHash !== expectedHash) {
    throw new OrganizerConflictError(
      `Conflict: ${label} was modified externally. Reload and retry.`
    )
  }
}

function assertExpectedUpdatedAt(
  entity: { updatedAt: string },
  expectedUpdatedAt: string | undefined,
  label: string
): void {
  if (expectedUpdatedAt !== undefined && entity.updatedAt !== expectedUpdatedAt) {
    throw new OrganizerConflictError(
      `Conflict: ${label} was modified externally (expected updatedAt '${expectedUpdatedAt}', found '${entity.updatedAt}'). Reload and retry.`
    )
  }
}

type AnyOrganizerEntity = OrganizerPurpose | OrganizerStrategicGoal | OrganizerTactical

export interface ParsedEntityFilename {
  title: string
  id: string
  encrypted: boolean
}

interface DirEntryInfo {
  filePath: string
  filename: string
  parsed: ParsedEntityFilename
}

export interface OrganizerStoreOptions {
  vaultPath: string
  privacy: OrganizerPrivacyClient
  actor?: OrganizerLogActor
}

/**
 * Produces a filesystem-safe title segment with no path separators, control chars,
 * leading dots, or excessive length.
 */
export function sanitizeFilenameTitle(title: string): string {
  const cleaned = title
    .replace(/[/\0-\x1f\\:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+/, '')
    .slice(0, MAX_TITLE_FILENAME_LEN)
    .replace(/[.\s]+$/, '')
  return cleaned || 'untitled'
}

/**
 * Validates that an organizer entity ID is a safe single-segment identifier
 * (no path separators, traversal sequences, `--` separator, leading dots, or control chars).
 */
export function isValidEntityId(id: unknown): id is string {
  if (typeof id !== 'string') return false
  if (id.length === 0 || id.length > MAX_ENTITY_ID_LEN) return false
  if (id.includes('..') || id.includes('--')) return false
  return VALID_ENTITY_ID_RE.test(id)
}

function assertValidEntityId(id: unknown, context: string): string {
  if (!isValidEntityId(id)) {
    throw new Error(`Invalid entity ID in ${context}.`)
  }
  return id
}

function isPathInsideRoot(realRoot: string, candidate: string): boolean {
  const relative = path.relative(realRoot, candidate)
  if (relative === '') return true
  return !relative.startsWith('..') && !path.isAbsolute(relative)
}

function getNodeErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

/**
 * Verifies canonical containment of `<vault>/.pi/piframe-extension-data/piframe-organizer`
 * (and optional subdirectory/file beneath it), checking all existing prefix segments and
 * the closest existing ancestor against symlink escapes.
 */
function resolveContainedOrganizerPath(
  vaultPath: string,
  collection?: OrganizerCollection,
  filename?: string
): string {
  const realVaultRoot = realpathSync(vaultPath)
  const expectedOrgRoot = path.resolve(realVaultRoot, ...ORGANIZER_PREFIX_SEGMENTS)

  let prefixPath = realVaultRoot
  for (const seg of ORGANIZER_PREFIX_SEGMENTS) {
    prefixPath = path.join(prefixPath, seg)
    let st
    try {
      st = lstatSync(prefixPath)
    } catch (err) {
      if (getNodeErrorCode(err) === 'ENOENT') {
        break
      }
      throw err
    }
    if (st.isSymbolicLink()) {
      throw new Error(`Organizer storage path must not be a symlink: ${prefixPath}`)
    }
    const realPrefix = realpathSync(prefixPath)
    if (realPrefix !== prefixPath) {
      throw new Error(`Organizer storage path escapes canonical root: ${prefixPath}`)
    }
  }

  if (!collection) {
    return expectedOrgRoot
  }

  const expectedCollectionDir = path.join(expectedOrgRoot, collection)
  if (!isPathInsideRoot(expectedOrgRoot, expectedCollectionDir)) {
    throw new Error(`Invalid Organizer collection: ${collection}`)
  }

  let collectionExists = false
  try {
    const colStat = lstatSync(expectedCollectionDir)
    collectionExists = true
    if (colStat.isSymbolicLink()) {
      throw new Error(`Organizer collection directory must not be a symlink: ${collection}`)
    }
    const realCol = realpathSync(expectedCollectionDir)
    if (realCol !== expectedCollectionDir) {
      throw new Error(`Organizer collection directory escapes storage root: ${collection}`)
    }
  } catch (err) {
    if (getNodeErrorCode(err) !== 'ENOENT') throw err
  }

  if (filename === undefined) {
    return expectedCollectionDir
  }

  if (
    !filename ||
    filename === '.' ||
    filename === '..' ||
    filename.includes('/') ||
    filename.includes('\\') ||
    filename.includes('\0')
  ) {
    throw new Error(`Invalid Organizer filename: ${filename}`)
  }

  const candidate = path.resolve(expectedCollectionDir, filename)
  if (!isPathInsideRoot(expectedCollectionDir, candidate) || candidate === expectedCollectionDir) {
    throw new Error(`Organizer file path escapes collection directory: ${filename}`)
  }

  let existsOnDisk = false
  try {
    lstatSync(candidate)
    existsOnDisk = true
  } catch (err) {
    if (getNodeErrorCode(err) !== 'ENOENT') throw err
  }

  if (existsOnDisk) {
    let realCandidate: string
    try {
      realCandidate = realpathSync(candidate)
    } catch {
      throw new Error(`Unresolvable or broken symlink in Organizer storage: ${filename}`)
    }
    if (
      !isPathInsideRoot(expectedCollectionDir, realCandidate) ||
      realCandidate === expectedCollectionDir
    ) {
      throw new Error(`Symlink escapes Organizer storage directory: ${filename}`)
    }
    return realCandidate
  }

  // Target does not exist yet: canonicalize closest existing ancestor and verify containment.
  let ancestor = path.dirname(candidate)
  let canonicalAbs = candidate
  while (isPathInsideRoot(realVaultRoot, ancestor)) {
    try {
      const realAncestor = realpathSync(ancestor)
      if (!isPathInsideRoot(realVaultRoot, realAncestor)) {
        throw new Error(`Ancestor symlink escapes vault root: ${filename}`)
      }
      if (collectionExists && !isPathInsideRoot(expectedCollectionDir, realAncestor)) {
        throw new Error(`Ancestor symlink escapes Organizer collection directory: ${filename}`)
      }
      const tail = path.relative(ancestor, candidate)
      canonicalAbs = tail ? path.join(realAncestor, tail) : realAncestor
      if (
        !isPathInsideRoot(expectedCollectionDir, canonicalAbs) ||
        canonicalAbs === expectedCollectionDir
      ) {
        throw new Error(`Resolved path escapes Organizer collection directory: ${filename}`)
      }
      break
    } catch (err) {
      if (getNodeErrorCode(err) !== 'ENOENT') throw err
      if (ancestor === realVaultRoot) break
      const parent = path.dirname(ancestor)
      if (parent === ancestor) break
      ancestor = parent
    }
  }

  return canonicalAbs
}

/**
 * Parses `<safe-title>--<id>.json` or `<safe-title>--<id>.json.pifenc` by splitting
 * on the last `--` before the extension suffix.
 */
export function parseEntityFilename(filename: string): ParsedEntityFilename | null {
  if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('\0')) {
    return null
  }

  let encrypted: boolean
  let stem: string
  if (filename.endsWith(ENCRYPTED_SUFFIX)) {
    encrypted = true
    stem = filename.slice(0, -ENCRYPTED_SUFFIX.length)
  } else if (filename.endsWith(JSON_SUFFIX)) {
    encrypted = false
    stem = filename.slice(0, -JSON_SUFFIX.length)
  } else {
    return null
  }

  const sepIdx = stem.lastIndexOf('--')
  if (sepIdx <= 0) return null

  const title = stem.slice(0, sepIdx)
  const id = stem.slice(sepIdx + 2)
  if (!title || !isValidEntityId(id)) return null

  return { title, id, encrypted }
}

function buildEntityFilename(title: string, id: string, encrypted: boolean): string {
  const safeId = assertValidEntityId(id, 'entity filename')
  const suffix = encrypted ? ENCRYPTED_SUFFIX : JSON_SUFFIX
  return `${sanitizeFilenameTitle(title)}--${safeId}${suffix}`
}

function buildLogicalEntityRelPath(
  collection: OrganizerCollection,
  title: string,
  id: string
): string {
  return `${ORGANIZER_REL_ROOT}/${collection}/${buildEntityFilename(title, id, false)}`
}

function entryLogicalRelPath(collection: OrganizerCollection, entry: DirEntryInfo): string {
  const logicalName = entry.parsed.encrypted
    ? entry.filename.slice(0, -PIFENC_EXT.length)
    : entry.filename
  return `${ORGANIZER_REL_ROOT}/${collection}/${logicalName}`
}

function kindToCollection(kind: OrganizerEntityKind): OrganizerCollection {
  if (kind === 'purpose') return 'purposes'
  if (kind === 'goal') return 'goals'
  return 'tacticals'
}

function isSameFileOnDisk(pathA: string, pathB: string): boolean {
  if (pathA === pathB) return true
  try {
    const statA = statSync(pathA, { bigint: true })
    const statB = statSync(pathB, { bigint: true })
    return statA.dev === statB.dev && statA.ino === statB.ino
  } catch {
    return false
  }
}

function atomicWriteFile(filePath: string, data: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.piframe.tmp.${randomUUID()}`
  try {
    writeFileSync(tmpPath, data, 'utf8')
    renameSync(tmpPath, filePath)
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true })
    } catch {
      // Best-effort cleanup of temp file.
    }
    throw err
  }
}

function replacePlaintextFile(nextPath: string, data: string, previousPath?: string): void {
  if (previousPath && previousPath !== nextPath && isSameFileOnDisk(previousPath, nextPath)) {
    mkdirSync(path.dirname(nextPath), { recursive: true })
    const tmpPath = `${nextPath}.piframe.tmp.${randomUUID()}`
    const backupPath = `${previousPath}.piframe.tmp.${randomUUID()}`
    try {
      writeFileSync(tmpPath, data, 'utf8')
      renameSync(previousPath, backupPath)
      try {
        renameSync(tmpPath, nextPath)
      } catch (err) {
        try {
          renameSync(backupPath, previousPath)
        } catch {
          // Best-effort rollback of previous file.
        }
        throw err
      }
      try {
        rmSync(backupPath, { force: true })
      } catch {
        // Best-effort cleanup of backup file.
      }
    } catch (err) {
      try {
        rmSync(tmpPath, { force: true })
      } catch {
        // Best-effort cleanup of temp file.
      }
      throw err
    }
    return
  }

  atomicWriteFile(nextPath, data)
  if (
    previousPath &&
    previousPath !== nextPath &&
    existsSync(previousPath) &&
    !isSameFileOnDisk(previousPath, nextPath)
  ) {
    unlinkSync(previousPath)
  }
}

function requireNonEmpty(value: string, label: string): string {
  const trimmed = value.trim()
  if (!trimmed) {
    throw new Error(`${label} cannot be empty.`)
  }
  return trimmed
}

const VALID_ACTION_STATUSES = new Set<TacticalActionStatus>(['planned', 'done', 'cancelled'])
const ACTION_DUE_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const ACTION_DUE_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const check = new Date(year, month - 1, day)
  return (
    check.getFullYear() === year &&
    check.getMonth() === month - 1 &&
    check.getDate() === day
  )
}

function normalizeOptionalDueAt(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const trimmed = value.trim()
  if (!trimmed) return null

  const dateMatch = ACTION_DUE_DATE_RE.exec(trimmed)
  if (dateMatch) {
    const year = Number(dateMatch[1])
    const month = Number(dateMatch[2])
    const day = Number(dateMatch[3])
    if (!isValidCalendarDate(year, month, day)) {
      throw new Error(`Invalid action due date: '${trimmed}'.`)
    }
    return trimmed
  }

  const dtMatch = ACTION_DUE_DATETIME_RE.exec(trimmed)
  if (dtMatch) {
    const year = Number(dtMatch[1])
    const month = Number(dtMatch[2])
    const day = Number(dtMatch[3])
    const hour = Number(dtMatch[4])
    const minute = Number(dtMatch[5])
    if (
      !isValidCalendarDate(year, month, day) ||
      hour < 0 ||
      hour > 23 ||
      minute < 0 ||
      minute > 59
    ) {
      throw new Error(`Invalid action due datetime: '${trimmed}'.`)
    }
    return trimmed
  }

  throw new Error(
    `Invalid action dueAt '${trimmed}': expected 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:mm'.`
  )
}

function normalizeActionStatus(
  value: TacticalActionStatus | undefined,
  fallback: TacticalActionStatus
): TacticalActionStatus {
  if (value === undefined) return fallback
  if (!VALID_ACTION_STATUSES.has(value)) {
    throw new Error(`Invalid action status '${String(value)}': expected 'planned', 'done', or 'cancelled'.`)
  }
  return value
}

function normalizeOptionalDate(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const trimmed = value.trim()
  return trimmed || null
}

function sortEntities<T extends { createdAt: string; title: string; id: string }>(items: T[]): T[] {
  return items.sort(
    (a, b) =>
      a.createdAt.localeCompare(b.createdAt) ||
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id)
  )
}

export class OrganizerStore {
  private readonly vaultPath: string
  private readonly privacy: OrganizerPrivacyClient
  private readonly actor: OrganizerLogActor
  private mutationQueue: Promise<void> = Promise.resolve()

  constructor(options: OrganizerStoreOptions) {
    this.vaultPath = options.vaultPath
    this.privacy = options.privacy
    this.actor = options.actor ?? 'user'
  }

  private recordLog(entries: readonly OrganizerLogEntry[]): void {
    if (entries.length === 0) return
    try {
      appendActivityLog(this.vaultPath, entries)
    } catch {
      // Never fail a committed entity mutation if activity log append fails.
    }
  }

  getActivityLog(): OrganizerLogEntry[] {
    return readActivityLog(this.vaultPath)
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.mutationQueue.then(fn, fn)
    this.mutationQueue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private getCollectionDir(collection: OrganizerCollection): string {
    return resolveContainedOrganizerPath(this.vaultPath, collection)
  }

  private resolveEntityPath(collection: OrganizerCollection, filename: string): string {
    return resolveContainedOrganizerPath(this.vaultPath, collection, filename)
  }

  private async isPrivacyUnlocked(): Promise<boolean> {
    const status = await this.privacy.getStatus()
    return status.available && status.initialized && !status.locked
  }

  private async assertCanUsePrivacy(): Promise<void> {
    const status = await this.privacy.getStatus()
    if (!status.available) {
      throw new Error('Install and enable Private Files extension to use private items.')
    }
    if (!status.initialized || status.locked) {
      throw new Error(`${LOCKED_ERROR_PREFIX} Unlock the vault to access or modify private items.`)
    }
  }

  private listEntries(collection: OrganizerCollection): DirEntryInfo[] {
    const dir = this.getCollectionDir(collection)
    if (!existsSync(dir)) return []

    const entries: DirEntryInfo[] = []
    for (const filename of readdirSync(dir)) {
      const parsed = parseEntityFilename(filename)
      if (!parsed) continue
      let filePath: string
      try {
        filePath = this.resolveEntityPath(collection, filename)
      } catch {
        // Ignore broken or escaping symlinks inside the collection directory.
        continue
      }
      entries.push({
        filePath,
        filename,
        parsed
      })
    }
    return entries
  }

  private findEntry(collection: OrganizerCollection, id: string): DirEntryInfo | null {
    if (!isValidEntityId(id)) return null
    return this.listEntries(collection).find((entry) => entry.parsed.id === id) ?? null
  }

  private requireEntry(collection: OrganizerCollection, id: string, label: string): DirEntryInfo {
    const entry = this.findEntry(collection, id)
    if (!entry) {
      throw new Error(`${label} not found: ${id}`)
    }
    return entry
  }

  private async readEntityWithMeta<T extends AnyOrganizerEntity>(
    collection: OrganizerCollection,
    entry: DirEntryInfo,
    options?: { assumeUnlocked?: boolean }
  ): Promise<{ entity: T; diskHash: string }> {
    const safeFilePath = this.resolveEntityPath(collection, entry.filename)
    let rawText: string
    let diskHash: string
    if (entry.parsed.encrypted) {
      if (!options?.assumeUnlocked) {
        await this.assertCanUsePrivacy()
      }
      diskHash = computeFileHash(safeFilePath)
      rawText = await this.privacy.readPrivateText(entryLogicalRelPath(collection, entry))
    } else {
      const rawBytes = readFileSync(safeFilePath)
      diskHash = sha256Hex(rawBytes)
      rawText = rawBytes.toString('utf8')
    }

    const parsed = JSON.parse(rawText) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error(`Invalid Organizer entity JSON in '${entry.filename}'.`)
    }
    const entity = parsed as T
    const storedId = (parsed as { id?: unknown }).id
    if (!isValidEntityId(storedId) || storedId !== entry.parsed.id) {
      throw new Error(
        `Entity ID mismatch in '${entry.filename}': stored id '${String(storedId)}' does not match filename id '${entry.parsed.id}'.`
      )
    }
    entity.private = entry.parsed.encrypted
    if (entity.status !== 'active' && entity.status !== 'archived') {
      entity.status = 'active'
    }
    if (collection === 'goals') {
      const goalEntity = entity as OrganizerStrategicGoal
      if (goalEntity.purposeId === undefined || goalEntity.purposeId === '') {
        goalEntity.purposeId = null
      }
    }
    if (collection === 'tacticals') {
      const tacticalEntity = entity as OrganizerTactical
      if (!Array.isArray(tacticalEntity.actions)) {
        tacticalEntity.actions = []
      }
    }
    return { entity, diskHash }
  }

  private async readEntity<T extends AnyOrganizerEntity>(
    collection: OrganizerCollection,
    entry: DirEntryInfo,
    options?: { assumeUnlocked?: boolean }
  ): Promise<T> {
    const { entity } = await this.readEntityWithMeta<T>(collection, entry, options)
    return entity
  }

  private async saveEntity<T extends AnyOrganizerEntity>(
    collection: OrganizerCollection,
    entity: T,
    previousEntry?: DirEntryInfo,
    expectedDiskHash?: string
  ): Promise<T> {
    assertValidEntityId(entity.id, `${collection} entity`)
    if (previousEntry && previousEntry.parsed.id !== entity.id) {
      throw new Error(
        `Refusing to save entity '${entity.id}' over mismatched previous entry '${previousEntry.parsed.id}'.`
      )
    }

    const jsonText = JSON.stringify(entity, null, 2)
    const nextLogicalRel = buildLogicalEntityRelPath(collection, entity.title, entity.id)
    const prevSafePath = previousEntry
      ? this.resolveEntityPath(collection, previousEntry.filename)
      : undefined

    if (previousEntry && prevSafePath && expectedDiskHash) {
      assertFileHashMatches(prevSafePath, expectedDiskHash, `${collection}/${entity.id}`)
    }

    if (entity.private) {
      await this.assertCanUsePrivacy()
      const nextEncFilename = buildEntityFilename(entity.title, entity.id, true)
      const nextEncAbs = this.resolveEntityPath(collection, nextEncFilename)

      if (previousEntry?.parsed.encrypted && prevSafePath) {
        const prevLogicalRel = entryLogicalRelPath(collection, previousEntry)
        if (prevLogicalRel !== nextLogicalRel && isSameFileOnDisk(prevSafePath, nextEncAbs)) {
          await this.privacy.renamePrivateFile(prevLogicalRel, nextLogicalRel)
          try {
            await this.privacy.writePrivateText(nextLogicalRel, jsonText)
          } catch (err) {
            try {
              await this.privacy.renamePrivateFile(nextLogicalRel, prevLogicalRel)
            } catch {
              // Best-effort rollback of filename casing.
            }
            throw err
          }
          return entity
        }
      }

      await this.privacy.writePrivateText(nextLogicalRel, jsonText)

      if (previousEntry && prevSafePath) {
        const prevLogicalRel = entryLogicalRelPath(collection, previousEntry)
        if (previousEntry.parsed.encrypted) {
          if (
            prevLogicalRel !== nextLogicalRel &&
            !isSameFileOnDisk(prevSafePath, nextEncAbs)
          ) {
            await this.privacy.deletePrivateFile(prevLogicalRel)
          }
        } else if (
          existsSync(prevSafePath) &&
          !isSameFileOnDisk(prevSafePath, nextEncAbs)
        ) {
          unlinkSync(prevSafePath)
        }
      }
      return entity
    }

    const nextPlainFilename = buildEntityFilename(entity.title, entity.id, false)
    const nextPath = this.resolveEntityPath(collection, nextPlainFilename)
    replacePlaintextFile(
      nextPath,
      jsonText,
      previousEntry && !previousEntry.parsed.encrypted ? prevSafePath : undefined
    )

    if (previousEntry?.parsed.encrypted) {
      await this.privacy.deletePrivateFile(entryLogicalRelPath(collection, previousEntry))
    }
    return entity
  }

  private async deleteEntryFile(
    collection: OrganizerCollection,
    entry: DirEntryInfo
  ): Promise<void> {
    const safePath = this.resolveEntityPath(collection, entry.filename)
    if (entry.parsed.encrypted) {
      await this.privacy.deletePrivateFile(entryLogicalRelPath(collection, entry))
      return
    }
    if (existsSync(safePath)) {
      unlinkSync(safePath)
    }
  }

  private async setEntityPrivate<T extends AnyOrganizerEntity>(
    collection: OrganizerCollection,
    id: string,
    label: string,
    isPrivate: boolean,
    expectedUpdatedAt?: string
  ): Promise<T> {
    return this.runSerialized(async () => {
      await this.assertCanUsePrivacy()
      const entry = this.requireEntry(collection, id, label)
      const safePath = this.resolveEntityPath(collection, entry.filename)
      const { entity, diskHash } = await this.readEntityWithMeta<T>(collection, entry, {
        assumeUnlocked: true
      })
      assertExpectedUpdatedAt(entity, expectedUpdatedAt, label)
      if (entity.private === isPrivate) return entity

      const logicalRel = entryLogicalRelPath(collection, entry)
      const now = new Date().toISOString()

      assertFileHashMatches(safePath, diskHash, `${label} '${id}'`)

      if (isPrivate) {
        this.resolveEntityPath(collection, `${entry.filename}${PIFENC_EXT}`)
        await this.privacy.makeFilePrivate(logicalRel)
        entity.private = true
        entity.updatedAt = now
        await this.privacy.writePrivateText(logicalRel, JSON.stringify(entity, null, 2))
        return entity
      }

      const plainFilename = entry.filename.slice(0, -PIFENC_EXT.length)
      const plainPath = this.resolveEntityPath(collection, plainFilename)
      await this.privacy.makeFilePublic(logicalRel)
      entity.private = false
      entity.updatedAt = now
      atomicWriteFile(plainPath, JSON.stringify(entity, null, 2))
      return entity
    })
  }

  private async collectTacticalUnlinks(
    goalIds: Set<string>,
    unlocked: boolean
  ): Promise<Array<{ tactical: OrganizerTactical; entry: DirEntryInfo; diskHash: string }>> {
    if (goalIds.size === 0) return []
    const updates: Array<{ tactical: OrganizerTactical; entry: DirEntryInfo; diskHash: string }> = []

    for (const entry of this.listEntries('tacticals')) {
      if (entry.parsed.encrypted && !unlocked) continue
      let result: { entity: OrganizerTactical; diskHash: string }
      if (entry.parsed.encrypted) {
        try {
          result = await this.readEntityWithMeta<OrganizerTactical>('tacticals', entry, {
            assumeUnlocked: true
          })
        } catch {
          // Match getSnapshot(): skip unreadable .pifenc tacticals so deletion completes cleanly.
          continue
        }
      } else {
        result = await this.readEntityWithMeta<OrganizerTactical>('tacticals', entry)
      }

      if (result.entity.strategicGoalId && goalIds.has(result.entity.strategicGoalId)) {
        updates.push({ tactical: result.entity, entry, diskHash: result.diskHash })
      }
    }

    return updates
  }

  private async applyTacticalUnlinks(
    updates: Array<{ tactical: OrganizerTactical; entry: DirEntryInfo; diskHash: string }>
  ): Promise<OrganizerLogEntry[]> {
    if (updates.length === 0) return []
    const now = new Date().toISOString()
    const logEntries: OrganizerLogEntry[] = []
    for (const { tactical, entry, diskHash } of updates) {
      const prevGoalId = tactical.strategicGoalId
      tactical.strategicGoalId = null
      tactical.updatedAt = now
      await this.saveEntity('tacticals', tactical, entry, diskHash)
      if (!tactical.private) {
        logEntries.push(
          makeLogEntry({
            timestamp: now,
            actor: this.actor,
            action: 'reparented',
            entityType: 'tactical',
            entityId: tactical.id,
            entityTitle: tactical.title,
            summary: `Unlinked Tactical Goal "${tactical.title}" (parent deleted)`,
            changes: [{ field: 'strategicGoalId', from: prevGoalId, to: null }]
          })
        )
      }
    }
    return logEntries
  }

  async getSnapshot(): Promise<OrganizerSnapshot> {
    const unlocked = await this.isPrivacyUnlocked()
    const purposes: OrganizerPurpose[] = []
    const goals: OrganizerStrategicGoal[] = []
    const tacticals: OrganizerTactical[] = []
    const lockedNameById = {
      purposes: {} as Record<string, string>,
      goals: {} as Record<string, string>
    }
    let lockedPrivateCount = 0

    for (const entry of this.listEntries('purposes')) {
      if (entry.parsed.encrypted) {
        if (!unlocked) {
          lockedPrivateCount += 1
          lockedNameById.purposes[entry.parsed.id] = entry.parsed.title
          continue
        }
        try {
          purposes.push(
            await this.readEntity<OrganizerPurpose>('purposes', entry, { assumeUnlocked: true })
          )
        } catch {
          lockedPrivateCount += 1
          lockedNameById.purposes[entry.parsed.id] = entry.parsed.title
        }
        continue
      }
      purposes.push(await this.readEntity<OrganizerPurpose>('purposes', entry))
    }

    const goalEntries = this.listEntries('goals')
    const allGoalIds = new Set(goalEntries.map((entry) => entry.parsed.id))

    for (const entry of goalEntries) {
      if (entry.parsed.encrypted) {
        if (!unlocked) {
          lockedPrivateCount += 1
          lockedNameById.goals[entry.parsed.id] = entry.parsed.title
          continue
        }
        try {
          goals.push(
            await this.readEntity<OrganizerStrategicGoal>('goals', entry, { assumeUnlocked: true })
          )
        } catch {
          lockedPrivateCount += 1
          lockedNameById.goals[entry.parsed.id] = entry.parsed.title
        }
        continue
      }
      goals.push(await this.readEntity<OrganizerStrategicGoal>('goals', entry))
    }

    const orphanedTacticalIds: string[] = []
    for (const entry of this.listEntries('tacticals')) {
      if (entry.parsed.encrypted) {
        if (!unlocked) {
          lockedPrivateCount += 1
          continue
        }
        try {
          const tactical = await this.readEntity<OrganizerTactical>('tacticals', entry, {
            assumeUnlocked: true
          })
          if (tactical.strategicGoalId !== null && !allGoalIds.has(tactical.strategicGoalId)) {
            orphanedTacticalIds.push(tactical.id)
          }
          tacticals.push(tactical)
        } catch {
          lockedPrivateCount += 1
        }
        continue
      }

      const tactical = await this.readEntity<OrganizerTactical>('tacticals', entry)
      if (
        unlocked &&
        tactical.strategicGoalId !== null &&
        !allGoalIds.has(tactical.strategicGoalId)
      ) {
        orphanedTacticalIds.push(tactical.id)
      }
      tacticals.push(tactical)
    }

    if (orphanedTacticalIds.length > 0) {
      const reconciled = await this.runSerialized(async () => {
        const stillUnlocked = await this.isPrivacyUnlocked()
        const currentGoalIds = new Set(this.listEntries('goals').map((e) => e.parsed.id))
        const updatedById = new Map<string, OrganizerTactical>()
        const now = new Date().toISOString()

        for (const tacticalId of orphanedTacticalIds) {
          const entry = this.findEntry('tacticals', tacticalId)
          if (!entry) continue
          if (entry.parsed.encrypted && !stillUnlocked) continue
          try {
            const { entity, diskHash } = await this.readEntityWithMeta<OrganizerTactical>(
              'tacticals',
              entry,
              { assumeUnlocked: entry.parsed.encrypted ? stillUnlocked : undefined }
            )
            if (entity.strategicGoalId !== null && !currentGoalIds.has(entity.strategicGoalId)) {
              entity.strategicGoalId = null
              entity.updatedAt = now
              await this.saveEntity('tacticals', entity, entry, diskHash)
              updatedById.set(entity.id, entity)
            }
          } catch {
            // Skip reconciliation if concurrently modified or locked.
          }
        }
        return updatedById
      })

      for (let i = 0; i < tacticals.length; i += 1) {
        const updated = reconciled.get(tacticals[i]!.id)
        if (updated) {
          tacticals[i] = updated
        }
      }
    }

    return {
      purposes: sortEntities(purposes),
      goals: sortEntities(goals),
      tacticals: sortEntities(tacticals),
      lockedPrivateCount,
      lockedNameById
    }
  }

  // ---------------------------------------------------------------------------
  // Purposes
  // ---------------------------------------------------------------------------

  async createPurpose(input: CreatePurposeInput): Promise<OrganizerPurpose> {
    return this.runSerialized(async () => {
      const title = requireNonEmpty(input.title, 'Title')
      const isPrivate = Boolean(input.private)
      if (isPrivate) await this.assertCanUsePrivacy()

      const now = new Date().toISOString()
      const purpose: OrganizerPurpose = {
        id: randomUUID(),
        title,
        definition: input.definition ?? '',
        status: input.status ?? 'active',
        journal: [],
        private: isPrivate,
        createdAt: now,
        updatedAt: now
      }
      const saved = await this.saveEntity('purposes', purpose)
      if (!saved.private) {
        this.recordLog([
          makeLogEntry({
            timestamp: now,
            actor: this.actor,
            action: 'created',
            entityType: 'purpose',
            entityId: saved.id,
            entityTitle: saved.title,
            summary: `Created Purpose "${saved.title}"`,
            details: {
              status: saved.status,
              ...(saved.definition ? { definition: saved.definition } : {})
            }
          })
        ])
      }
      return saved
    })
  }

  async updatePurpose(id: string, patch: UpdatePurposeInput): Promise<OrganizerPurpose> {
    return this.runSerialized(async () => {
      const entry = this.requireEntry('purposes', id, 'Purpose')
      const { entity: purpose, diskHash } = await this.readEntityWithMeta<OrganizerPurpose>(
        'purposes',
        entry
      )
      assertExpectedUpdatedAt(purpose, patch.expectedUpdatedAt, 'Purpose')

      const before = {
        title: purpose.title,
        definition: purpose.definition,
        status: purpose.status
      }

      if (patch.title !== undefined) {
        purpose.title = requireNonEmpty(patch.title, 'Title')
      }
      if (patch.definition !== undefined) {
        purpose.definition = patch.definition
      }
      if (patch.status !== undefined) {
        purpose.status = patch.status
      }
      const now = new Date().toISOString()
      purpose.updatedAt = now
      const saved = await this.saveEntity('purposes', purpose, entry, diskHash)
      if (!saved.private) {
        this.recordLog(
          buildUpdateLogEntries({
            timestamp: now,
            actor: this.actor,
            entityType: 'purpose',
            entityId: saved.id,
            entityTitle: saved.title,
            before,
            after: {
              title: saved.title,
              definition: saved.definition,
              status: saved.status
            }
          })
        )
      }
      return saved
    })
  }

  async deletePurpose(id: string): Promise<void> {
    return this.runSerialized(async () => {
      const purposeEntry = this.requireEntry('purposes', id, 'Purpose')
      if (purposeEntry.parsed.encrypted) {
        await this.assertCanUsePrivacy()
      }
      const purposeBefore = purposeEntry.parsed.encrypted
        ? null
        : await this.readEntity<OrganizerPurpose>('purposes', purposeEntry)
      const goalEntries = this.listEntries('goals')
      const unlocked = await this.isPrivacyUnlocked()

      if (!unlocked && goalEntries.some((entry) => entry.parsed.encrypted)) {
        throw new Error(
          'Unlock the vault before deleting a Purpose while private strategic goals exist.'
        )
      }

      const goalsToDelete: Array<{ entry: DirEntryInfo; publicTitle: string | null }> = []
      for (const entry of goalEntries) {
        const goal = await this.readEntity<OrganizerStrategicGoal>('goals', entry, {
          assumeUnlocked: entry.parsed.encrypted ? unlocked : undefined
        })
        if (goal.purposeId === id) {
          goalsToDelete.push({
            entry,
            publicTitle: goal.private ? null : goal.title
          })
        }
      }

      const deletedGoalIds = new Set(goalsToDelete.map((g) => g.entry.parsed.id))
      const tacticalUnlinks = await this.collectTacticalUnlinks(deletedGoalIds, unlocked)

      const unlinkLogs = await this.applyTacticalUnlinks(tacticalUnlinks)

      for (const { entry: goalEntry } of goalsToDelete) {
        await this.deleteEntryFile('goals', goalEntry)
      }

      await this.deleteEntryFile('purposes', purposeEntry)

      const now = new Date().toISOString()
      const logEntries: OrganizerLogEntry[] = [...unlinkLogs]
      for (const { entry: goalEntry, publicTitle } of goalsToDelete) {
        if (publicTitle !== null) {
          logEntries.push(
            makeLogEntry({
              timestamp: now,
              actor: this.actor,
              action: 'deleted',
              entityType: 'goal',
              entityId: goalEntry.parsed.id,
              entityTitle: publicTitle,
              summary: `Deleted Strategic Goal "${publicTitle}" (parent Purpose deleted)`
            })
          )
        }
      }
      if (purposeBefore && !purposeBefore.private) {
        logEntries.push(
          makeLogEntry({
            timestamp: now,
            actor: this.actor,
            action: 'deleted',
            entityType: 'purpose',
            entityId: purposeBefore.id,
            entityTitle: purposeBefore.title,
            summary: `Deleted Purpose "${purposeBefore.title}"`
          })
        )
      }
      this.recordLog(logEntries)
    })
  }

  async setPurposePrivate(
    id: string,
    isPrivate: boolean,
    expectedUpdatedAt?: string
  ): Promise<OrganizerPurpose> {
    return this.setEntityPrivate<OrganizerPurpose>(
      'purposes',
      id,
      'Purpose',
      isPrivate,
      expectedUpdatedAt
    )
  }

  // ---------------------------------------------------------------------------
  // Strategic Goals
  // ---------------------------------------------------------------------------

  async createGoal(input: CreateGoalInput): Promise<OrganizerStrategicGoal> {
    return this.runSerialized(async () => {
      const title = requireNonEmpty(input.title, 'Title')
      const purposeId = input.purposeId && input.purposeId.trim() ? input.purposeId.trim() : null
      if (purposeId !== null) {
        this.requireEntry('purposes', purposeId, 'Purpose')
      }
      const isPrivate = Boolean(input.private)
      if (isPrivate) await this.assertCanUsePrivacy()

      const now = new Date().toISOString()
      const goal: OrganizerStrategicGoal = {
        id: randomUUID(),
        purposeId,
        title,
        definition: input.definition ?? '',
        result: input.result ?? '',
        targetDate: normalizeOptionalDate(input.targetDate),
        status: input.status ?? 'active',
        journal: [],
        private: isPrivate,
        createdAt: now,
        updatedAt: now
      }
      const saved = await this.saveEntity('goals', goal)
      if (!saved.private) {
        this.recordLog([
          makeLogEntry({
            timestamp: now,
            actor: this.actor,
            action: 'created',
            entityType: 'goal',
            entityId: saved.id,
            entityTitle: saved.title,
            summary: `Created Strategic Goal "${saved.title}"`,
            details: {
              purposeId: saved.purposeId,
              targetDate: saved.targetDate,
              status: saved.status
            }
          })
        ])
      }
      return saved
    })
  }

  async updateGoal(id: string, patch: UpdateGoalInput): Promise<OrganizerStrategicGoal> {
    return this.runSerialized(async () => {
      const entry = this.requireEntry('goals', id, 'Strategic goal')
      const { entity: goal, diskHash } = await this.readEntityWithMeta<OrganizerStrategicGoal>(
        'goals',
        entry
      )
      assertExpectedUpdatedAt(goal, patch.expectedUpdatedAt, 'Strategic goal')

      const before = {
        purposeId: goal.purposeId,
        title: goal.title,
        definition: goal.definition,
        result: goal.result,
        targetDate: goal.targetDate,
        status: goal.status
      }

      if (patch.purposeId !== undefined) {
        const nextPurposeId =
          patch.purposeId && patch.purposeId.trim() ? patch.purposeId.trim() : null
        if (nextPurposeId !== goal.purposeId) {
          if (nextPurposeId !== null) {
            this.requireEntry('purposes', nextPurposeId, 'Purpose')
          }
          goal.purposeId = nextPurposeId
        }
      }
      if (patch.title !== undefined) {
        goal.title = requireNonEmpty(patch.title, 'Title')
      }
      if (patch.definition !== undefined) {
        goal.definition = patch.definition
      }
      if (patch.result !== undefined) {
        goal.result = patch.result
      }
      if (patch.targetDate !== undefined) {
        goal.targetDate = normalizeOptionalDate(patch.targetDate)
      }
      if (patch.status !== undefined) {
        goal.status = patch.status
      }
      const now = new Date().toISOString()
      goal.updatedAt = now
      const saved = await this.saveEntity('goals', goal, entry, diskHash)
      if (!saved.private) {
        this.recordLog(
          buildUpdateLogEntries({
            timestamp: now,
            actor: this.actor,
            entityType: 'goal',
            entityId: saved.id,
            entityTitle: saved.title,
            before,
            after: {
              purposeId: saved.purposeId,
              title: saved.title,
              definition: saved.definition,
              result: saved.result,
              targetDate: saved.targetDate,
              status: saved.status
            }
          })
        )
      }
      return saved
    })
  }

  async deleteGoal(id: string): Promise<void> {
    return this.runSerialized(async () => {
      const entry = this.requireEntry('goals', id, 'Strategic goal')
      if (entry.parsed.encrypted) {
        await this.assertCanUsePrivacy()
      }
      const goalBefore = entry.parsed.encrypted
        ? null
        : await this.readEntity<OrganizerStrategicGoal>('goals', entry)
      const unlocked = await this.isPrivacyUnlocked()
      const tacticalUnlinks = await this.collectTacticalUnlinks(new Set([id]), unlocked)
      const unlinkLogs = await this.applyTacticalUnlinks(tacticalUnlinks)
      await this.deleteEntryFile('goals', entry)

      const logEntries: OrganizerLogEntry[] = [...unlinkLogs]
      if (goalBefore && !goalBefore.private) {
        logEntries.push(
          makeLogEntry({
            actor: this.actor,
            action: 'deleted',
            entityType: 'goal',
            entityId: goalBefore.id,
            entityTitle: goalBefore.title,
            summary: `Deleted Strategic Goal "${goalBefore.title}"`
          })
        )
      }
      this.recordLog(logEntries)
    })
  }

  async setGoalPrivate(
    id: string,
    isPrivate: boolean,
    expectedUpdatedAt?: string
  ): Promise<OrganizerStrategicGoal> {
    return this.setEntityPrivate<OrganizerStrategicGoal>(
      'goals',
      id,
      'Strategic goal',
      isPrivate,
      expectedUpdatedAt
    )
  }

  // ---------------------------------------------------------------------------
  // Tacticals
  // ---------------------------------------------------------------------------

  async createTactical(input: CreateTacticalInput): Promise<OrganizerTactical> {
    return this.runSerialized(async () => {
      const title = requireNonEmpty(input.title, 'Title')
      const strategicGoalId = input.strategicGoalId ?? null
      if (strategicGoalId !== null) {
        this.requireEntry('goals', strategicGoalId, 'Strategic goal')
      }
      const isPrivate = Boolean(input.private)
      if (isPrivate) await this.assertCanUsePrivacy()

      const now = new Date().toISOString()
      const tactical: OrganizerTactical = {
        id: randomUUID(),
        strategicGoalId,
        title,
        objective: input.objective ?? '',
        result: input.result ?? '',
        targetDate: normalizeOptionalDate(input.targetDate),
        state: input.state ?? 'requires_action',
        status: input.status ?? 'active',
        associations: [],
        actions: [],
        journal: [],
        private: isPrivate,
        createdAt: now,
        updatedAt: now
      }
      const saved = await this.saveEntity('tacticals', tactical)
      if (!saved.private) {
        this.recordLog([
          makeLogEntry({
            timestamp: now,
            actor: this.actor,
            action: 'created',
            entityType: 'tactical',
            entityId: saved.id,
            entityTitle: saved.title,
            summary: `Created Tactical Goal "${saved.title}" (${saved.state})`,
            details: {
              strategicGoalId: saved.strategicGoalId,
              state: saved.state,
              targetDate: saved.targetDate,
              status: saved.status
            }
          })
        ])
      }
      return saved
    })
  }

  async updateTactical(id: string, patch: UpdateTacticalInput): Promise<OrganizerTactical> {
    return this.runSerialized(async () => {
      const entry = this.requireEntry('tacticals', id, 'Tactical')
      const { entity: tactical, diskHash } = await this.readEntityWithMeta<OrganizerTactical>(
        'tacticals',
        entry
      )
      assertExpectedUpdatedAt(tactical, patch.expectedUpdatedAt, 'Tactical')

      const before = {
        strategicGoalId: tactical.strategicGoalId,
        title: tactical.title,
        objective: tactical.objective,
        result: tactical.result,
        targetDate: tactical.targetDate,
        state: tactical.state,
        status: tactical.status
      }

      if (
        patch.strategicGoalId !== undefined &&
        patch.strategicGoalId !== tactical.strategicGoalId
      ) {
        if (patch.strategicGoalId !== null) {
          this.requireEntry('goals', patch.strategicGoalId, 'Strategic goal')
        }
        tactical.strategicGoalId = patch.strategicGoalId
      }
      if (patch.title !== undefined) {
        tactical.title = requireNonEmpty(patch.title, 'Title')
      }
      if (patch.objective !== undefined) {
        tactical.objective = patch.objective
      }
      if (patch.result !== undefined) {
        tactical.result = patch.result
      }
      if (patch.targetDate !== undefined) {
        tactical.targetDate = normalizeOptionalDate(patch.targetDate)
      }
      if (patch.state !== undefined) {
        tactical.state = patch.state
      }
      if (patch.status !== undefined) {
        tactical.status = patch.status
      }
      const now = new Date().toISOString()
      tactical.updatedAt = now
      const saved = await this.saveEntity('tacticals', tactical, entry, diskHash)
      if (!saved.private) {
        this.recordLog(
          buildUpdateLogEntries({
            timestamp: now,
            actor: this.actor,
            entityType: 'tactical',
            entityId: saved.id,
            entityTitle: saved.title,
            before,
            after: {
              strategicGoalId: saved.strategicGoalId,
              title: saved.title,
              objective: saved.objective,
              result: saved.result,
              targetDate: saved.targetDate,
              state: saved.state,
              status: saved.status
            }
          })
        )
      }
      return saved
    })
  }

  async deleteTactical(id: string): Promise<void> {
    return this.runSerialized(async () => {
      const entry = this.requireEntry('tacticals', id, 'Tactical')
      if (entry.parsed.encrypted) {
        await this.assertCanUsePrivacy()
      }
      const tacticalBefore = entry.parsed.encrypted
        ? null
        : await this.readEntity<OrganizerTactical>('tacticals', entry)
      await this.deleteEntryFile('tacticals', entry)
      if (tacticalBefore && !tacticalBefore.private) {
        this.recordLog([
          makeLogEntry({
            actor: this.actor,
            action: 'deleted',
            entityType: 'tactical',
            entityId: tacticalBefore.id,
            entityTitle: tacticalBefore.title,
            summary: `Deleted Tactical Goal "${tacticalBefore.title}"`
          })
        ])
      }
    })
  }

  async setTacticalPrivate(
    id: string,
    isPrivate: boolean,
    expectedUpdatedAt?: string
  ): Promise<OrganizerTactical> {
    return this.setEntityPrivate<OrganizerTactical>(
      'tacticals',
      id,
      'Tactical',
      isPrivate,
      expectedUpdatedAt
    )
  }

  // ---------------------------------------------------------------------------
  // Journal Entries
  // ---------------------------------------------------------------------------

  async addJournalEntry(
    entityType: OrganizerEntityKind,
    entityId: string,
    text: string
  ): Promise<JournalEntry> {
    return this.runSerialized(async () => {
      const trimmed = requireNonEmpty(text, 'Journal entry')
      const collection = kindToCollection(entityType)
      const entry = this.requireEntry(collection, entityId, entityType)
      const { entity, diskHash } = await this.readEntityWithMeta<AnyOrganizerEntity>(
        collection,
        entry
      )

      const now = new Date().toISOString()
      const journalEntry: JournalEntry = {
        id: randomUUID(),
        timestamp: now,
        text: trimmed
      }
      entity.journal.push(journalEntry)
      entity.updatedAt = now
      await this.saveEntity(collection, entity, entry, diskHash)
      if (!entity.private) {
        this.recordLog([
          makeLogEntry({
            timestamp: now,
            actor: this.actor,
            action: 'journal_added',
            entityType,
            entityId: entity.id,
            entityTitle: entity.title,
            summary: `Added journal entry to ${entityKindLabel(entityType)} "${entity.title}": "${snippetForSummary(trimmed)}"`,
            details: { entryId: journalEntry.id, text: trimmed }
          })
        ])
      }
      return { ...journalEntry }
    })
  }

  async updateJournalEntry(
    entityType: OrganizerEntityKind,
    entityId: string,
    entryId: string,
    text: string
  ): Promise<JournalEntry> {
    return this.runSerialized(async () => {
      const trimmed = requireNonEmpty(text, 'Journal entry')
      const collection = kindToCollection(entityType)
      const entry = this.requireEntry(collection, entityId, entityType)
      const { entity, diskHash } = await this.readEntityWithMeta<AnyOrganizerEntity>(
        collection,
        entry
      )

      const target = entity.journal.find((item) => item.id === entryId)
      if (!target) {
        throw new Error(`Journal entry not found: ${entryId}`)
      }
      const prevText = target.text
      const now = new Date().toISOString()
      target.text = trimmed
      target.updatedAt = now
      entity.updatedAt = now
      await this.saveEntity(collection, entity, entry, diskHash)
      if (!entity.private && prevText !== trimmed) {
        this.recordLog([
          makeLogEntry({
            timestamp: now,
            actor: this.actor,
            action: 'journal_updated',
            entityType,
            entityId: entity.id,
            entityTitle: entity.title,
            summary: `Updated journal entry on ${entityKindLabel(entityType)} "${entity.title}": "${snippetForSummary(trimmed)}"`,
            changes: [{ field: 'text', from: prevText, to: trimmed }],
            details: { entryId }
          })
        ])
      }
      return { ...target }
    })
  }

  async deleteJournalEntry(
    entityType: OrganizerEntityKind,
    entityId: string,
    entryId: string
  ): Promise<void> {
    return this.runSerialized(async () => {
      const collection = kindToCollection(entityType)
      const entry = this.requireEntry(collection, entityId, entityType)
      const { entity, diskHash } = await this.readEntityWithMeta<AnyOrganizerEntity>(
        collection,
        entry
      )

      const idx = entity.journal.findIndex((item) => item.id === entryId)
      if (idx === -1) {
        throw new Error(`Journal entry not found: ${entryId}`)
      }
      const [removed] = entity.journal.splice(idx, 1)
      const now = new Date().toISOString()
      entity.updatedAt = now
      await this.saveEntity(collection, entity, entry, diskHash)
      if (!entity.private && removed) {
        this.recordLog([
          makeLogEntry({
            timestamp: now,
            actor: this.actor,
            action: 'journal_deleted',
            entityType,
            entityId: entity.id,
            entityTitle: entity.title,
            summary: `Deleted journal entry from ${entityKindLabel(entityType)} "${entity.title}": "${snippetForSummary(removed.text)}"`,
            details: { entryId, previousText: removed.text }
          })
        ])
      }
    })
  }

  // ---------------------------------------------------------------------------
  // Tactical Associations
  // ---------------------------------------------------------------------------

  async addAssociation(
    tacticalId: string,
    input: AddAssociationInput
  ): Promise<TacticalAssociation> {
    return this.runSerialized(async () => {
      const source = requireNonEmpty(input.source, 'Association source')
      const kind = requireNonEmpty(input.kind, 'Association kind')
      const name = requireNonEmpty(input.name, 'Association name')
      const reference = requireNonEmpty(input.reference, 'Association reference')

      const entry = this.requireEntry('tacticals', tacticalId, 'Tactical')
      const { entity: tactical, diskHash } = await this.readEntityWithMeta<OrganizerTactical>(
        'tacticals',
        entry
      )

      const existing = tactical.associations.find(
        (assoc) => assoc.source === source && assoc.kind === kind && assoc.reference === reference
      )
      if (existing) {
        return { ...existing }
      }

      const now = new Date().toISOString()
      const created: TacticalAssociation = {
        id: randomUUID(),
        source,
        kind,
        name,
        reference,
        addedAt: now
      }
      tactical.associations.push(created)
      tactical.updatedAt = now
      await this.saveEntity('tacticals', tactical, entry, diskHash)
      if (!tactical.private) {
        this.recordLog([
          makeLogEntry({
            timestamp: now,
            actor: this.actor,
            action: 'association_added',
            entityType: 'tactical',
            entityId: tactical.id,
            entityTitle: tactical.title,
            summary: `Associated ${kind} "${name}" (${source}) with Tactical Goal "${tactical.title}"`,
            details: {
              associationId: created.id,
              source,
              kind,
              name,
              reference
            }
          })
        ])
      }
      return { ...created }
    })
  }

  async removeAssociation(
    tacticalId: string,
    selector: RemoveAssociationSelector
  ): Promise<boolean> {
    return this.runSerialized(async () => {
      if (
        !selector.associationId &&
        selector.source === undefined &&
        selector.kind === undefined &&
        selector.reference === undefined
      ) {
        throw new Error('Association removal requires associationId or matching fields.')
      }

      const entry = this.requireEntry('tacticals', tacticalId, 'Tactical')
      const { entity: tactical, diskHash } = await this.readEntityWithMeta<OrganizerTactical>(
        'tacticals',
        entry
      )

      const removedList: TacticalAssociation[] = []
      const next = tactical.associations.filter((assoc) => {
        let shouldRemove: boolean
        if (selector.associationId !== undefined) {
          shouldRemove = assoc.id === selector.associationId
        } else {
          const matchSource = selector.source === undefined || assoc.source === selector.source
          const matchKind = selector.kind === undefined || assoc.kind === selector.kind
          const matchRef = selector.reference === undefined || assoc.reference === selector.reference
          shouldRemove = matchSource && matchKind && matchRef
        }
        if (shouldRemove) {
          removedList.push(assoc)
          return false
        }
        return true
      })

      if (removedList.length === 0) {
        return false
      }

      const now = new Date().toISOString()
      tactical.associations = next
      tactical.updatedAt = now
      await this.saveEntity('tacticals', tactical, entry, diskHash)
      if (!tactical.private) {
        this.recordLog(
          removedList.map((assoc) =>
            makeLogEntry({
              timestamp: now,
              actor: this.actor,
              action: 'association_removed',
              entityType: 'tactical',
              entityId: tactical.id,
              entityTitle: tactical.title,
              summary: `Disassociated ${assoc.kind} "${assoc.name}" (${assoc.source}) from Tactical Goal "${tactical.title}"`,
              details: {
                associationId: assoc.id,
                source: assoc.source,
                kind: assoc.kind,
                name: assoc.name,
                reference: assoc.reference
              }
            })
          )
        )
      }
      return true
    })
  }

  // ---------------------------------------------------------------------------
  // Tactical Actions
  // ---------------------------------------------------------------------------

  async addAction(tacticalId: string, input: AddTacticalActionInput): Promise<TacticalAction> {
    return this.runSerialized(async () => {
      const label = requireNonEmpty(input.label, 'Action label')
      const dueAt = normalizeOptionalDueAt(input.dueAt)
      const status = normalizeActionStatus(input.status, 'planned')

      const entry = this.requireEntry('tacticals', tacticalId, 'Tactical')
      const { entity: tactical, diskHash } = await this.readEntityWithMeta<OrganizerTactical>(
        'tacticals',
        entry
      )

      const now = new Date().toISOString()
      const created: TacticalAction = {
        id: randomUUID(),
        label,
        dueAt,
        status,
        createdAt: now,
        updatedAt: now
      }
      tactical.actions.push(created)
      tactical.updatedAt = now
      await this.saveEntity('tacticals', tactical, entry, diskHash)
      if (!tactical.private) {
        this.recordLog([
          makeLogEntry({
            timestamp: now,
            actor: this.actor,
            action: 'action_added',
            entityType: 'tactical',
            entityId: tactical.id,
            entityTitle: tactical.title,
            summary: `Added action "${label}"${dueAt ? ` (${dueAt})` : ''} to Tactical Goal "${tactical.title}"`,
            details: {
              actionId: created.id,
              label,
              dueAt,
              status
            }
          })
        ])
      }
      return { ...created }
    })
  }

  async updateAction(
    tacticalId: string,
    actionId: string,
    patch: UpdateTacticalActionInput
  ): Promise<TacticalAction> {
    return this.runSerialized(async () => {
      const entry = this.requireEntry('tacticals', tacticalId, 'Tactical')
      const { entity: tactical, diskHash } = await this.readEntityWithMeta<OrganizerTactical>(
        'tacticals',
        entry
      )

      const target = tactical.actions.find((item) => item.id === actionId)
      if (!target) {
        throw new Error(`Action not found: ${actionId}`)
      }

      const nextLabel =
        patch.label !== undefined ? requireNonEmpty(patch.label, 'Action label') : target.label
      const nextDueAt =
        patch.dueAt !== undefined ? normalizeOptionalDueAt(patch.dueAt) : target.dueAt
      const nextStatus =
        patch.status !== undefined ? normalizeActionStatus(patch.status, target.status) : target.status

      const changes: { field: string; from: unknown; to: unknown }[] = []
      if (nextLabel !== target.label) {
        changes.push({ field: 'label', from: target.label, to: nextLabel })
      }
      if (nextDueAt !== target.dueAt) {
        changes.push({ field: 'dueAt', from: target.dueAt, to: nextDueAt })
      }
      if (nextStatus !== target.status) {
        changes.push({ field: 'status', from: target.status, to: nextStatus })
      }
      if (changes.length === 0) {
        return { ...target }
      }

      const now = new Date().toISOString()
      target.label = nextLabel
      target.dueAt = nextDueAt
      target.status = nextStatus
      target.updatedAt = now
      tactical.updatedAt = now
      await this.saveEntity('tacticals', tactical, entry, diskHash)
      if (!tactical.private) {
        this.recordLog([
          makeLogEntry({
            timestamp: now,
            actor: this.actor,
            action: 'action_updated',
            entityType: 'tactical',
            entityId: tactical.id,
            entityTitle: tactical.title,
            summary: `Updated action "${nextLabel}" on Tactical Goal "${tactical.title}"`,
            changes,
            details: {
              actionId: target.id,
              label: nextLabel,
              dueAt: nextDueAt,
              status: nextStatus
            }
          })
        ])
      }
      return { ...target }
    })
  }

  async deleteAction(tacticalId: string, actionId: string): Promise<boolean> {
    return this.runSerialized(async () => {
      const entry = this.requireEntry('tacticals', tacticalId, 'Tactical')
      const { entity: tactical, diskHash } = await this.readEntityWithMeta<OrganizerTactical>(
        'tacticals',
        entry
      )

      const idx = tactical.actions.findIndex((item) => item.id === actionId)
      if (idx === -1) {
        return false
      }
      const [removed] = tactical.actions.splice(idx, 1)
      const now = new Date().toISOString()
      tactical.updatedAt = now
      await this.saveEntity('tacticals', tactical, entry, diskHash)
      if (!tactical.private && removed) {
        this.recordLog([
          makeLogEntry({
            timestamp: now,
            actor: this.actor,
            action: 'action_deleted',
            entityType: 'tactical',
            entityId: tactical.id,
            entityTitle: tactical.title,
            summary: `Deleted action "${removed.label}" from Tactical Goal "${tactical.title}"`,
            details: {
              actionId: removed.id,
              label: removed.label,
              dueAt: removed.dueAt,
              status: removed.status
            }
          })
        ])
      }
      return true
    })
  }

  async listAssociationsForSource(filter: {
    source: string
    kind?: string
    reference?: string
  }): Promise<SourceAssociationMatch[]> {
    const unlocked = await this.isPrivacyUnlocked()
    const matches: SourceAssociationMatch[] = []

    for (const entry of this.listEntries('tacticals')) {
      if (entry.parsed.encrypted && !unlocked) continue
      let tactical: OrganizerTactical
      try {
        tactical = await this.readEntity<OrganizerTactical>('tacticals', entry, {
          assumeUnlocked: entry.parsed.encrypted ? unlocked : undefined
        })
      } catch {
        continue
      }

      const matched = tactical.associations.filter(
        (assoc) =>
          assoc.source === filter.source &&
          (filter.kind === undefined || assoc.kind === filter.kind) &&
          (filter.reference === undefined || assoc.reference === filter.reference)
      )
      if (matched.length > 0) {
        matches.push({
          tacticalId: tactical.id,
          title: tactical.title,
          state: tactical.state,
          strategicGoalId: tactical.strategicGoalId,
          private: tactical.private,
          associations: matched.map((assoc) => ({ ...assoc }))
        })
      }
    }

    return matches
  }
}
