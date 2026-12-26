/**
 * Standard Pi extension entry for `piframe-organizer`.
 *
 * Self-contained with zero runtime npm dependencies and zero relative `src/` imports
 * so it works identically in:
 * - `piframe` desktop app (live active-item awareness + UI refresh via `globalThis.__PIFRAME_ORGANIZER__`)
 * - vanilla `pi` CLI / TUI (reads/writes `<cwd>/.pi/piframe-extension-data/piframe-organizer/` directly)
 *
 * CRITICAL PRIVACY INVARIANT: Never open, read, decrypt, overwrite, or unlink `.pifenc`
 * files. Filenames may only be inspected via `readdirSync` to:
 *   1. Resolve parent Purpose / Strategic Goal display names on non-private children
 *      (marking `privateParent: true`), and
 *   2. Refuse deleting a Purpose when any `.pifenc` goal file exists on disk (and refuse
 *      reading/updating/deleting any ID whose file on disk is `.pifenc`).
 */

import { createHash, randomUUID } from 'node:crypto'
import {
  appendFileSync,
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

const ORGANIZER_REL_ROOT = '.pi/piframe-extension-data/piframe-organizer'
const ORGANIZER_LOG_FILENAME = 'activity.jsonl'
const ORGANIZER_PREFIX_SEGMENTS = ORGANIZER_REL_ROOT.split('/')
const MAX_TITLE_FILENAME_LEN = 80
const MAX_ENTITY_ID_LEN = 128
const VALID_ENTITY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const JSON_SUFFIX = '.json'
const ENCRYPTED_SUFFIX = '.json.pifenc'
const SUMMARY_SNIPPET_MAX = 80
const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/

type OrganizerCollection = 'purposes' | 'goals' | 'tacticals'
type OrganizerEntityKind = 'purpose' | 'goal' | 'tactical'
type OrganizerEntityStatus = 'active' | 'archived'
type StrategicGoalStatus = OrganizerEntityStatus
type TacticalState =
  | 'requires_action'
  | 'requires_routine'
  | 'waiting'
  | 'benched'
  | 'done'

type OrganizerLogActor = 'user' | 'agent'
type OrganizerLogAction =
  | 'created'
  | 'updated'
  | 'archived'
  | 'unarchived'
  | 'state_changed'
  | 'target_date_added'
  | 'target_date_changed'
  | 'target_date_removed'
  | 'reparented'
  | 'deleted'
  | 'journal_added'
  | 'journal_updated'
  | 'journal_deleted'
  | 'association_added'
  | 'association_removed'

interface OrganizerLogFieldChange {
  field: string
  from: unknown
  to: unknown
}

interface OrganizerLogEntry {
  id: string
  timestamp: string
  actor: OrganizerLogActor
  action: OrganizerLogAction
  entityType: OrganizerEntityKind
  entityId: string
  entityTitle: string
  summary: string
  changes?: OrganizerLogFieldChange[]
  details?: Record<string, unknown>
}

const VALID_ENTITY_KINDS = new Set<OrganizerEntityKind>(['purpose', 'goal', 'tactical'])
const VALID_ENTITY_STATUSES = new Set<OrganizerEntityStatus>(['active', 'archived'])
const VALID_TACTICAL_STATES = new Set<TacticalState>([
  'requires_action',
  'requires_routine',
  'waiting',
  'benched',
  'done'
])
const VALID_LOG_ACTORS = new Set<OrganizerLogActor>(['user', 'agent'])
const LOG_ACTIONS_LIST: readonly OrganizerLogAction[] = [
  'created',
  'updated',
  'archived',
  'unarchived',
  'state_changed',
  'target_date_added',
  'target_date_changed',
  'target_date_removed',
  'reparented',
  'deleted',
  'journal_added',
  'journal_updated',
  'journal_deleted',
  'association_added',
  'association_removed'
]
const VALID_LOG_ACTIONS = new Set<OrganizerLogAction>(LOG_ACTIONS_LIST)

interface PiToolTextContent {
  type: 'text'
  text: string
}

interface PiToolResult<TDetails = unknown> {
  content: PiToolTextContent[]
  details: TDetails
  isError?: boolean
}

interface PiToolExecutionContext {
  cwd?: string
}

interface PiToolDefinition<TParams = unknown, TDetails = unknown> {
  name: string
  label: string
  description: string
  promptSnippet?: string
  promptGuidelines?: string[]
  parameters: Record<string, unknown>
  annotations?: {
    readOnlyHint?: boolean
    destructiveHint?: boolean
    idempotentHint?: boolean
    openWorldHint?: boolean
  }
  executionMode?: 'sequential' | 'parallel'
  execute: (
    toolCallId: string,
    params: TParams,
    signal: AbortSignal | undefined,
    onUpdate: ((partialResult: PiToolResult<TDetails>) => void) | undefined,
    ctx: PiToolExecutionContext
  ) => Promise<PiToolResult<TDetails>>
}

interface PiExtensionAPI {
  registerTool?: (tool: PiToolDefinition<any, any>) => void
}

interface OrganizerHostHook {
  vaultPath?: string | null
  getActiveItem?: () => { kind: OrganizerEntityKind; id: string } | null
  notifyChanged?: () => void
}

interface JournalEntry {
  id: string
  timestamp: string
  text: string
  updatedAt?: string
}

interface TacticalAssociation {
  id: string
  source: string
  kind: string
  name: string
  reference: string
  addedAt: string
}

interface OrganizerPurpose {
  id: string
  title: string
  definition: string
  status: OrganizerEntityStatus
  journal: JournalEntry[]
  private: boolean
  createdAt: string
  updatedAt: string
}

interface OrganizerStrategicGoal {
  id: string
  purposeId: string | null
  title: string
  definition: string
  result: string
  targetDate: string | null
  status: StrategicGoalStatus
  journal: JournalEntry[]
  private: boolean
  createdAt: string
  updatedAt: string
}

interface OrganizerTactical {
  id: string
  strategicGoalId: string | null
  title: string
  objective: string
  result: string
  targetDate: string | null
  state: TacticalState
  status: OrganizerEntityStatus
  associations: TacticalAssociation[]
  journal: JournalEntry[]
  private: boolean
  createdAt: string
  updatedAt: string
}

type AnyOrganizerEntity = OrganizerPurpose | OrganizerStrategicGoal | OrganizerTactical

interface ParsedEntityFilename {
  title: string
  id: string
  encrypted: boolean
}

interface DirEntryInfo {
  filePath: string
  filename: string
  parsed: ParsedEntityFilename
}

interface PurposeMeta {
  title: string
  private: boolean
}

interface GoalMeta {
  title: string
  private: boolean
  purposeId?: string | null
  status?: StrategicGoalStatus
}

// -----------------------------------------------------------------------------
// Filename & atomic JSON helpers (mirrors src/main/store.ts exactly)
// -----------------------------------------------------------------------------

function sanitizeFilenameTitle(title: string): string {
  const cleaned = title
    .replace(/[/\0-\x1f\\:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+/, '')
    .slice(0, MAX_TITLE_FILENAME_LEN)
    .replace(/[.\s]+$/, '')
  return cleaned || 'untitled'
}

function isValidEntityId(id: unknown): id is string {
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

function parseEntityFilename(filename: string): ParsedEntityFilename | null {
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

function buildEntityFilename(title: string, id: string): string {
  const safeId = assertValidEntityId(id, 'entity filename')
  return `${sanitizeFilenameTitle(title)}--${safeId}${JSON_SUFFIX}`
}

function kindToCollection(kind: OrganizerEntityKind): OrganizerCollection {
  if (kind === 'purpose') return 'purposes'
  if (kind === 'goal') return 'goals'
  return 'tacticals'
}

function atomicWriteJson(filePath: string, data: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.piframe.tmp.${randomUUID()}`
  try {
    writeFileSync(tmpPath, Buffer.from(JSON.stringify(data, null, 2), 'utf8'))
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

function safeRealpath(target: string): string {
  try {
    return realpathSync(target)
  } catch {
    return path.resolve(target)
  }
}

function resolveVaultPath(ctx?: PiToolExecutionContext): string | null {
  const cwd = typeof ctx?.cwd === 'string' && ctx.cwd.trim() ? ctx.cwd.trim() : null
  const host = (globalThis as { __PIFRAME__?: { getVaultPath?: () => string | null } }).__PIFRAME__
  const hostVault = typeof host?.getVaultPath === 'function' ? host.getVaultPath() : null
  if (hostVault && (!cwd || safeRealpath(cwd) === safeRealpath(hostVault))) {
    return hostVault
  }
  return cwd ?? process.cwd()
}

function getLiveHook(vaultPath: string): OrganizerHostHook | null {
  const hook = (globalThis as { __PIFRAME_ORGANIZER__?: OrganizerHostHook }).__PIFRAME_ORGANIZER__
  if (!hook || typeof hook.vaultPath !== 'string' || !hook.vaultPath) return null
  return safeRealpath(hook.vaultPath) === safeRealpath(vaultPath) ? hook : null
}

function notifyHostChanged(vaultPath: string): void {
  try {
    getLiveHook(vaultPath)?.notifyChanged?.()
  } catch {
    // Do not fail a committed disk mutation because a UI listener threw.
  }
}

function collectionDir(vaultPath: string, collection: OrganizerCollection): string {
  return resolveContainedOrganizerPath(vaultPath, collection)
}

function listEntries(vaultPath: string, collection: OrganizerCollection): DirEntryInfo[] {
  const dir = collectionDir(vaultPath, collection)
  if (!existsSync(dir)) return []

  const entries: DirEntryInfo[] = []
  for (const filename of readdirSync(dir)) {
    const parsed = parseEntityFilename(filename)
    if (!parsed) continue
    let filePath: string
    try {
      filePath = resolveContainedOrganizerPath(vaultPath, collection, filename)
    } catch {
      // Skip broken or escaping symlinks inside the collection directory.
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

function findEntry(
  vaultPath: string,
  collection: OrganizerCollection,
  id: string
): DirEntryInfo | null {
  if (!isValidEntityId(id)) return null
  let plainMatch: DirEntryInfo | null = null
  for (const entry of listEntries(vaultPath, collection)) {
    if (entry.parsed.id !== id) continue
    // If any entry for this ID is encrypted, always treat the ID as private.
    if (entry.parsed.encrypted) return entry
    if (!plainMatch) plainMatch = entry
  }
  return plainMatch
}

function requirePublicEntry(
  vaultPath: string,
  collection: OrganizerCollection,
  id: string,
  label: string
): DirEntryInfo {
  const entry = findEntry(vaultPath, collection, id)
  if (!entry) {
    throw new Error(`${label} not found: ${id}`)
  }
  if (entry.parsed.encrypted) {
    throw new Error(`Cannot access private ${label.toLowerCase()}: ${id}`)
  }
  return entry
}

const vaultMutationQueues = new Map<string, Promise<void>>()

function runVaultMutation<T>(vaultPath: string, fn: () => Promise<T> | T): Promise<T> {
  const key = safeRealpath(vaultPath)
  const prev = vaultMutationQueues.get(key) ?? Promise.resolve()
  const run = prev.then(
    () => fn(),
    () => fn()
  )
  const settled = run.then(
    () => undefined,
    () => undefined
  )
  vaultMutationQueues.set(key, settled)
  void settled.finally(() => {
    if (vaultMutationQueues.get(key) === settled) {
      vaultMutationQueues.delete(key)
    }
  })
  return run
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

function assertFileHashMatches(filePath: string, expectedHash: string, label: string): void {
  if (!existsSync(filePath)) {
    throw new Error(`Conflict: ${label} was removed or renamed externally. Reload and retry.`)
  }
  const actualHash = sha256Hex(readFileSync(filePath))
  if (actualHash !== expectedHash) {
    throw new Error(`Conflict: ${label} was modified externally. Reload and retry.`)
  }
}

function assertExpectedUpdatedAt(
  entity: { updatedAt: string },
  expectedUpdatedAt: string | undefined,
  label: string
): void {
  if (expectedUpdatedAt !== undefined && entity.updatedAt !== expectedUpdatedAt) {
    throw new Error(
      `Conflict: ${label} was modified externally (expected updatedAt '${expectedUpdatedAt}', found '${entity.updatedAt}'). Reload and retry.`
    )
  }
}

function readPublicEntityWithMeta<T extends AnyOrganizerEntity>(
  entry: DirEntryInfo
): { entity: T; diskHash: string } {
  if (entry.parsed.encrypted) {
    throw new Error(`Refusing to read private item: ${entry.parsed.id}`)
  }
  const rawBytes = readFileSync(entry.filePath)
  const diskHash = sha256Hex(rawBytes)
  const rawText = rawBytes.toString('utf8')
  const parsed = JSON.parse(rawText) as unknown
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Invalid Organizer entity JSON in '${entry.filename}'.`)
  }
  const storedId = (parsed as { id?: unknown }).id
  if (!isValidEntityId(storedId) || storedId !== entry.parsed.id) {
    throw new Error(
      `Entity ID mismatch in '${entry.filename}': stored id '${String(storedId)}' does not match filename id '${entry.parsed.id}'.`
    )
  }
  const entity = parsed as T
  entity.private = false
  if (entity.status !== 'active' && entity.status !== 'archived') {
    entity.status = 'active'
  }
  return { entity, diskHash }
}

function readPublicEntity<T extends AnyOrganizerEntity>(entry: DirEntryInfo): T {
  return readPublicEntityWithMeta<T>(entry).entity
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

function replacePlaintextJson(nextPath: string, payload: unknown, previousPath?: string): void {
  const data = JSON.stringify(payload, null, 2)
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

  atomicWriteJson(nextPath, payload)
  if (
    previousPath &&
    previousPath !== nextPath &&
    existsSync(previousPath) &&
    !isSameFileOnDisk(previousPath, nextPath)
  ) {
    unlinkSync(previousPath)
  }
}

function savePublicEntity<T extends AnyOrganizerEntity>(
  vaultPath: string,
  collection: OrganizerCollection,
  entity: T,
  previousEntry?: DirEntryInfo,
  expectedDiskHash?: string
): T {
  if (previousEntry?.parsed.encrypted) {
    throw new Error(`Refusing to overwrite private item: ${entity.id}`)
  }
  assertValidEntityId(entity.id, `${collection} entity`)
  if (previousEntry && previousEntry.parsed.id !== entity.id) {
    throw new Error(
      `Refusing to save entity '${entity.id}' over mismatched previous entry '${previousEntry.parsed.id}'.`
    )
  }
  entity.private = false
  const nextFilename = buildEntityFilename(entity.title, entity.id)
  const nextPath = resolveContainedOrganizerPath(vaultPath, collection, nextFilename)
  const prevPath = previousEntry
    ? resolveContainedOrganizerPath(vaultPath, collection, previousEntry.filename)
    : undefined
  if (previousEntry && prevPath && expectedDiskHash) {
    assertFileHashMatches(prevPath, expectedDiskHash, `${collection}/${entity.id}`)
  }
  replacePlaintextJson(nextPath, entity, prevPath)
  return entity
}

function buildPurposeMetaMap(vaultPath: string): Map<string, PurposeMeta> {
  const map = new Map<string, PurposeMeta>()
  const entries = listEntries(vaultPath, 'purposes')
  const encryptedIds = new Set(entries.filter((e) => e.parsed.encrypted).map((e) => e.parsed.id))

  for (const entry of entries) {
    if (entry.parsed.encrypted) {
      map.set(entry.parsed.id, { title: entry.parsed.title, private: true })
      continue
    }
    if (encryptedIds.has(entry.parsed.id)) continue
    try {
      const purpose = readPublicEntity<OrganizerPurpose>(entry)
      map.set(purpose.id, { title: purpose.title, private: false })
    } catch {
      // Skip malformed plaintext files when building lookup metadata.
    }
  }
  return map
}

function buildGoalMetaMap(vaultPath: string): Map<string, GoalMeta> {
  const map = new Map<string, GoalMeta>()
  const entries = listEntries(vaultPath, 'goals')
  const encryptedIds = new Set(entries.filter((e) => e.parsed.encrypted).map((e) => e.parsed.id))

  for (const entry of entries) {
    if (entry.parsed.encrypted) {
      map.set(entry.parsed.id, { title: entry.parsed.title, private: true })
      continue
    }
    if (encryptedIds.has(entry.parsed.id)) continue
    try {
      const goal = readPublicEntity<OrganizerStrategicGoal>(entry)
      map.set(goal.id, {
        title: goal.title,
        private: false,
        purposeId: goal.purposeId,
        status: goal.status
      })
    } catch {
      // Skip malformed plaintext files when building lookup metadata.
    }
  }
  return map
}

function enrichGoal(
  goal: OrganizerStrategicGoal,
  purposeMap: Map<string, PurposeMeta>
): OrganizerStrategicGoal & { purposeName: string | null; privateParent: boolean } {
  const normalizedPurposeId = goal.purposeId && goal.purposeId.trim() ? goal.purposeId : null
  const parent = normalizedPurposeId !== null ? purposeMap.get(normalizedPurposeId) : undefined
  return {
    ...goal,
    purposeId: normalizedPurposeId,
    purposeName: parent?.title ?? null,
    privateParent: Boolean(parent?.private)
  }
}

function enrichTactical(
  tactical: OrganizerTactical,
  goalMap: Map<string, GoalMeta>
): OrganizerTactical & { strategicGoalName: string | null; privateParent: boolean } {
  const parent = tactical.strategicGoalId !== null ? goalMap.get(tactical.strategicGoalId) : undefined
  return {
    ...tactical,
    strategicGoalName: parent?.title ?? null,
    privateParent: Boolean(parent?.private)
  }
}

function sortEntities<T extends { createdAt: string; title: string; id: string }>(items: T[]): T[] {
  return items.sort(
    (a, b) =>
      a.createdAt.localeCompare(b.createdAt) ||
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id)
  )
}

function collectPublicEntities<T extends AnyOrganizerEntity>(
  vaultPath: string,
  collection: OrganizerCollection
): T[] {
  const entries = listEntries(vaultPath, collection)
  const encryptedIds = new Set(entries.filter((e) => e.parsed.encrypted).map((e) => e.parsed.id))
  const items: T[] = []
  for (const entry of entries) {
    if (entry.parsed.encrypted || encryptedIds.has(entry.parsed.id)) continue
    try {
      items.push(readPublicEntity<T>(entry))
    } catch {
      // Skip malformed plaintext files during listing.
    }
  }
  return sortEntities(items)
}

// -----------------------------------------------------------------------------
// Validation helpers
// -----------------------------------------------------------------------------

function asRecord(params: unknown): Record<string, unknown> {
  if (typeof params === 'object' && params !== null && !Array.isArray(params)) {
    return params as Record<string, unknown>
  }
  return {}
}

function requireNonEmptyString(obj: Record<string, unknown>, field: string): string {
  const value = obj[field]
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Missing or invalid '${field}' parameter: expected non-empty string.`)
  }
  return value.trim()
}

function optionalString(obj: Record<string, unknown>, field: string): string | undefined {
  const value = obj[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new Error(`Invalid '${field}' parameter: expected string.`)
  }
  return value
}

function optionalNonEmptyString(obj: Record<string, unknown>, field: string): string | undefined {
  const value = obj[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Invalid '${field}' parameter: expected non-empty string.`)
  }
  return value.trim()
}

function optionalNullableString(
  obj: Record<string, unknown>,
  field: string
): string | null | undefined {
  const value = obj[field]
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'string') {
    throw new Error(`Invalid '${field}' parameter: expected string or null.`)
  }
  return value
}

function optionalBoolean(obj: Record<string, unknown>, field: string): boolean | undefined {
  const value = obj[field]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') {
    throw new Error(`Invalid '${field}' parameter: expected boolean.`)
  }
  return value
}

function normalizeOptionalDate(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const trimmed = value.trim()
  return trimmed || null
}

function requireEntityKind(obj: Record<string, unknown>, field: string): OrganizerEntityKind {
  const value = requireNonEmptyString(obj, field)
  if (!VALID_ENTITY_KINDS.has(value as OrganizerEntityKind)) {
    throw new Error(`Invalid '${field}' parameter: expected 'purpose', 'goal', or 'tactical'.`)
  }
  return value as OrganizerEntityKind
}

function optionalEntityKind(
  obj: Record<string, unknown>,
  field: string
): OrganizerEntityKind | undefined {
  const value = optionalNonEmptyString(obj, field)
  if (value === undefined) return undefined
  if (!VALID_ENTITY_KINDS.has(value as OrganizerEntityKind)) {
    throw new Error(`Invalid '${field}' parameter: expected 'purpose', 'goal', or 'tactical'.`)
  }
  return value as OrganizerEntityKind
}

function optionalEntityStatus(
  obj: Record<string, unknown>,
  field: string
): OrganizerEntityStatus | undefined {
  const value = optionalNonEmptyString(obj, field)
  if (value === undefined) return undefined
  if (!VALID_ENTITY_STATUSES.has(value as OrganizerEntityStatus)) {
    throw new Error(`Invalid '${field}' parameter: expected 'active' or 'archived'.`)
  }
  return value as OrganizerEntityStatus
}

function optionalTacticalState(
  obj: Record<string, unknown>,
  field: string
): TacticalState | undefined {
  const value = optionalNonEmptyString(obj, field)
  if (value === undefined) return undefined
  if (!VALID_TACTICAL_STATES.has(value as TacticalState)) {
    throw new Error(
      `Invalid '${field}' parameter: expected one of requires_action, requires_routine, waiting, benched, done.`
    )
  }
  return value as TacticalState
}

function okJson(payload: unknown): PiToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    details: payload
  }
}

function errResult(message: string): PiToolResult {
  return {
    content: [{ type: 'text', text: message }],
    details: { error: message },
    isError: true
  }
}

function resolveContainedLogPath(vaultPath: string): string {
  const expectedOrgRoot = resolveContainedOrganizerPath(vaultPath)
  const candidate = path.join(expectedOrgRoot, ORGANIZER_LOG_FILENAME)
  if (!isPathInsideRoot(expectedOrgRoot, candidate)) {
    throw new Error('Organizer activity log path escapes storage root.')
  }
  try {
    const st = lstatSync(candidate)
    if (st.isSymbolicLink()) {
      throw new Error('Organizer activity log must not be a symlink.')
    }
    const realCandidate = realpathSync(candidate)
    if (realCandidate !== candidate) {
      throw new Error('Organizer activity log path escapes canonical storage root.')
    }
  } catch (err) {
    if (getNodeErrorCode(err) !== 'ENOENT') throw err
  }
  return candidate
}

function appendActivityLog(vaultPath: string, entries: readonly OrganizerLogEntry[]): void {
  if (entries.length === 0) return
  try {
    const logPath = resolveContainedLogPath(vaultPath)
    mkdirSync(path.dirname(logPath), { recursive: true })
    const payload = `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`
    appendFileSync(logPath, payload, 'utf8')
  } catch {
    // Do not fail a committed disk mutation because activity log append failed.
  }
}

function readActivityLog(vaultPath: string): OrganizerLogEntry[] {
  const logPath = resolveContainedLogPath(vaultPath)
  if (!existsSync(logPath)) return []
  const raw = readFileSync(logPath, 'utf8')
  const entries: OrganizerLogEntry[] = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        !Array.isArray(parsed) &&
        typeof (parsed as { id?: unknown }).id === 'string' &&
        typeof (parsed as { timestamp?: unknown }).timestamp === 'string' &&
        typeof (parsed as { actor?: unknown }).actor === 'string' &&
        typeof (parsed as { action?: unknown }).action === 'string' &&
        typeof (parsed as { entityType?: unknown }).entityType === 'string' &&
        typeof (parsed as { entityId?: unknown }).entityId === 'string'
      ) {
        entries.push(parsed as OrganizerLogEntry)
      }
    } catch {
      // Skip malformed JSONL lines gracefully.
    }
  }
  return entries
}

function snippetForSummary(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= SUMMARY_SNIPPET_MAX) return oneLine
  return `${oneLine.slice(0, SUMMARY_SNIPPET_MAX - 1)}…`
}

function entityKindLabel(kind: OrganizerEntityKind): string {
  if (kind === 'purpose') return 'Purpose'
  if (kind === 'goal') return 'Strategic Goal'
  return 'Tactical Goal'
}

function makeLogEntry(input: {
  timestamp?: string
  actor: OrganizerLogActor
  action: OrganizerLogAction
  entityType: OrganizerEntityKind
  entityId: string
  entityTitle: string
  summary: string
  changes?: OrganizerLogFieldChange[]
  details?: Record<string, unknown>
}): OrganizerLogEntry {
  return {
    id: randomUUID(),
    timestamp: input.timestamp ?? new Date().toISOString(),
    actor: input.actor,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    entityTitle: input.entityTitle,
    summary: input.summary,
    ...(input.changes && input.changes.length > 0 ? { changes: input.changes } : {}),
    ...(input.details && Object.keys(input.details).length > 0 ? { details: input.details } : {})
  }
}

function buildUpdateLogEntries(params: {
  timestamp: string
  actor: OrganizerLogActor
  entityType: OrganizerEntityKind
  entityId: string
  entityTitle: string
  before: Record<string, unknown>
  after: Record<string, unknown>
}): OrganizerLogEntry[] {
  const { timestamp, actor, entityType, entityId, entityTitle, before, after } = params
  const label = entityKindLabel(entityType)
  const entries: OrganizerLogEntry[] = []

  if ('status' in before && 'status' in after && before.status !== after.status) {
    const archived = after.status === 'archived'
    entries.push(
      makeLogEntry({
        timestamp,
        actor,
        action: archived ? 'archived' : 'unarchived',
        entityType,
        entityId,
        entityTitle,
        summary: `${archived ? 'Archived' : 'Unarchived'} ${label} "${entityTitle}"`,
        changes: [{ field: 'status', from: before.status, to: after.status }]
      })
    )
  }

  if ('state' in before && 'state' in after && before.state !== after.state) {
    entries.push(
      makeLogEntry({
        timestamp,
        actor,
        action: 'state_changed',
        entityType,
        entityId,
        entityTitle,
        summary: `Changed state of ${label} "${entityTitle}" from ${String(before.state)} to ${String(after.state)}`,
        changes: [{ field: 'state', from: before.state, to: after.state }]
      })
    )
  }

  if ('targetDate' in before && 'targetDate' in after && before.targetDate !== after.targetDate) {
    const prevDate = (before.targetDate as string | null) ?? null
    const nextDate = (after.targetDate as string | null) ?? null
    const action: OrganizerLogAction =
      prevDate === null
        ? 'target_date_added'
        : nextDate === null
          ? 'target_date_removed'
          : 'target_date_changed'
    const summary =
      action === 'target_date_added'
        ? `Added target date ${nextDate} to ${label} "${entityTitle}"`
        : action === 'target_date_removed'
          ? `Removed target date ${prevDate} from ${label} "${entityTitle}"`
          : `Changed target date of ${label} "${entityTitle}" from ${prevDate} to ${nextDate}`
    entries.push(
      makeLogEntry({
        timestamp,
        actor,
        action,
        entityType,
        entityId,
        entityTitle,
        summary,
        changes: [{ field: 'targetDate', from: prevDate, to: nextDate }]
      })
    )
  }

  for (const parentField of ['purposeId', 'strategicGoalId'] as const) {
    if (
      parentField in before &&
      parentField in after &&
      before[parentField] !== after[parentField]
    ) {
      const prevParent = (before[parentField] as string | null) ?? null
      const nextParent = (after[parentField] as string | null) ?? null
      entries.push(
        makeLogEntry({
          timestamp,
          actor,
          action: 'reparented',
          entityType,
          entityId,
          entityTitle,
          summary:
            nextParent === null
              ? `Unlinked ${label} "${entityTitle}" (${parentField})`
              : `Linked ${label} "${entityTitle}" to ${parentField}=${nextParent}`,
          changes: [{ field: parentField, from: prevParent, to: nextParent }]
        })
      )
    }
  }

  const textChanges: OrganizerLogFieldChange[] = []
  for (const field of ['title', 'definition', 'objective', 'result'] as const) {
    if (field in before && field in after && before[field] !== after[field]) {
      textChanges.push({ field, from: before[field], to: after[field] })
    }
  }
  if (textChanges.length > 0) {
    const fieldsList = textChanges.map((c) => c.field).join(', ')
    entries.push(
      makeLogEntry({
        timestamp,
        actor,
        action: 'updated',
        entityType,
        entityId,
        entityTitle,
        summary: `Updated ${fieldsList} on ${label} "${entityTitle}"`,
        changes: textChanges
      })
    )
  }

  return entries
}

function parseTimeBound(
  raw: string | undefined,
  bound: 'since' | 'until'
): number | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const iso = ISO_DATE_ONLY_RE.test(trimmed)
    ? `${trimmed}${bound === 'since' ? 'T00:00:00.000Z' : 'T23:59:59.999Z'}`
    : trimmed
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) {
    throw new Error(`Invalid '${bound}' timestamp/date: '${raw}'.`)
  }
  return ms
}

function optionalLogActor(
  obj: Record<string, unknown>,
  field: string
): OrganizerLogActor | undefined {
  const value = optionalNonEmptyString(obj, field)
  if (value === undefined) return undefined
  if (!VALID_LOG_ACTORS.has(value as OrganizerLogActor)) {
    throw new Error(`Invalid '${field}' parameter: expected 'user' or 'agent'.`)
  }
  return value as OrganizerLogActor
}

function optionalLogActions(obj: Record<string, unknown>): Set<OrganizerLogAction> | undefined {
  const single = optionalNonEmptyString(obj, 'action')
  const listRaw = obj.actions
  if (single === undefined && listRaw === undefined) return undefined
  const result = new Set<OrganizerLogAction>()
  if (single !== undefined) {
    if (!VALID_LOG_ACTIONS.has(single as OrganizerLogAction)) {
      throw new Error(`Invalid 'action' parameter: '${single}'.`)
    }
    result.add(single as OrganizerLogAction)
  }
  if (listRaw !== undefined) {
    if (!Array.isArray(listRaw)) {
      throw new Error("Invalid 'actions' parameter: expected array of strings.")
    }
    for (const item of listRaw) {
      if (typeof item !== 'string' || !VALID_LOG_ACTIONS.has(item as OrganizerLogAction)) {
        throw new Error(`Invalid action in 'actions': '${String(item)}'.`)
      }
      result.add(item as OrganizerLogAction)
    }
  }
  return result.size > 0 ? result : undefined
}

function optionalPositiveInt(
  obj: Record<string, unknown>,
  field: string,
  defaultVal: number,
  min: number,
  max: number
): number {
  const raw = obj[field]
  if (raw === undefined) return defaultVal
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min) {
    throw new Error(`Invalid '${field}' parameter: expected integer >= ${min}.`)
  }
  return Math.min(raw, max)
}

function matchesLogQuery(entry: OrganizerLogEntry, lowerQuery: string): boolean {
  if (entry.entityTitle.toLowerCase().includes(lowerQuery)) return true
  if (entry.summary.toLowerCase().includes(lowerQuery)) return true
  if (entry.action.toLowerCase().includes(lowerQuery)) return true
  if (entry.entityId.toLowerCase().includes(lowerQuery)) return true
  if (entry.changes && JSON.stringify(entry.changes).toLowerCase().includes(lowerQuery)) {
    return true
  }
  if (entry.details && JSON.stringify(entry.details).toLowerCase().includes(lowerQuery)) {
    return true
  }
  return false
}

function filterLogEntries(
  entries: readonly OrganizerLogEntry[],
  filters: {
    actor?: OrganizerLogActor
    actions?: Set<OrganizerLogAction>
    entityType?: OrganizerEntityKind
    entityId?: string
    query?: string
    sinceMs?: number
    untilMs?: number
  }
): OrganizerLogEntry[] {
  const lowerQuery = filters.query?.trim().toLowerCase() || ''
  return entries.filter((entry) => {
    if (filters.actor && entry.actor !== filters.actor) return false
    if (filters.actions && !filters.actions.has(entry.action)) return false
    if (filters.entityType && entry.entityType !== filters.entityType) return false
    if (filters.entityId && entry.entityId !== filters.entityId) return false
    if (filters.sinceMs !== undefined || filters.untilMs !== undefined) {
      const ts = Date.parse(entry.timestamp)
      if (!Number.isFinite(ts)) return false
      if (filters.sinceMs !== undefined && ts < filters.sinceMs) return false
      if (filters.untilMs !== undefined && ts > filters.untilMs) return false
    }
    if (lowerQuery && !matchesLogQuery(entry, lowerQuery)) return false
    return true
  })
}

function unlinkPublicTacticalsForGoals(
  vaultPath: string,
  goalIds: Set<string>
): { unlinkedIds: string[]; logEntries: OrganizerLogEntry[] } {
  if (goalIds.size === 0) return { unlinkedIds: [], logEntries: [] }
  const entries = listEntries(vaultPath, 'tacticals')
  const encryptedIds = new Set(entries.filter((e) => e.parsed.encrypted).map((e) => e.parsed.id))
  const updates: Array<{ tactical: OrganizerTactical; entry: DirEntryInfo }> = []

  // Phase 1: read all non-private tacticals before mutating any file on disk.
  for (const entry of entries) {
    if (entry.parsed.encrypted || encryptedIds.has(entry.parsed.id)) continue
    const tactical = readPublicEntity<OrganizerTactical>(entry)
    if (tactical.strategicGoalId && goalIds.has(tactical.strategicGoalId)) {
      updates.push({ tactical, entry })
    }
  }

  // Phase 2: apply unlinks only after every read succeeded.
  if (updates.length === 0) return { unlinkedIds: [], logEntries: [] }
  const now = new Date().toISOString()
  const unlinkedIds: string[] = []
  const logEntries: OrganizerLogEntry[] = []
  for (const { tactical, entry } of updates) {
    const prevGoalId = tactical.strategicGoalId
    tactical.strategicGoalId = null
    tactical.updatedAt = now
    savePublicEntity(vaultPath, 'tacticals', tactical, entry)
    unlinkedIds.push(tactical.id)
    logEntries.push(
      makeLogEntry({
        timestamp: now,
        actor: 'agent',
        action: 'reparented',
        entityType: 'tactical',
        entityId: tactical.id,
        entityTitle: tactical.title,
        summary: `Unlinked Tactical Goal "${tactical.title}" (parent deleted)`,
        changes: [{ field: 'strategicGoalId', from: prevGoalId, to: null }]
      })
    )
  }
  return { unlinkedIds, logEntries }
}

// -----------------------------------------------------------------------------
// Tool Definitions (15 tools)
// -----------------------------------------------------------------------------

export function createOrganizerTools(): PiToolDefinition<any, any>[] {
  return [
    {
      name: 'organizer_get_active_item',
      label: 'Organizer Active Item',
      description:
        'Return the currently open non-private Purpose, Strategic Goal, or Tactical in the piframe Organizer UI (or { active: null } when nothing is open, a private item is open, or running in vanilla pi CLI).',
      promptSnippet: 'Check which non-private Purpose, Goal, or Tactical is open in Organizer',
      promptGuidelines: [
        'Call organizer_get_active_item whenever the user refers to "this tactical", "this goal", "this purpose", or "this item" inside Organizer.'
      ],
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      async execute(_id, _params, _sig, _onUpdate, ctx) {
        const vaultPath = resolveVaultPath(ctx)
        if (!vaultPath) return errResult('No active vault found.')
        const active = getLiveHook(vaultPath)?.getActiveItem?.() ?? null
        if (!active || !VALID_ENTITY_KINDS.has(active.kind) || typeof active.id !== 'string' || !active.id.trim()) {
          return okJson({ active: null })
        }

        const collection = kindToCollection(active.kind)
        const entry = findEntry(vaultPath, collection, active.id)
        if (!entry || entry.parsed.encrypted) {
          return okJson({ active: null })
        }

        try {
          if (active.kind === 'purpose') {
            const purpose = readPublicEntity<OrganizerPurpose>(entry)
            return okJson({ active: { kind: active.kind, id: active.id }, item: purpose })
          }
          if (active.kind === 'goal') {
            const goal = readPublicEntity<OrganizerStrategicGoal>(entry)
            const purposeMap = buildPurposeMetaMap(vaultPath)
            return okJson({
              active: { kind: active.kind, id: active.id },
              item: enrichGoal(goal, purposeMap)
            })
          }
          const tactical = readPublicEntity<OrganizerTactical>(entry)
          const goalMap = buildGoalMetaMap(vaultPath)
          return okJson({
            active: { kind: active.kind, id: active.id },
            item: enrichTactical(tactical, goalMap)
          })
        } catch (err) {
          return errResult(err instanceof Error ? err.message : String(err))
        }
      }
    },

    {
      name: 'organizer_list',
      label: 'List Organizer Items',
      description:
        'List non-private Purposes, Strategic Goals, and Tactical Goals in this vault. Archived items at each level are hidden independently by default (non-cascading) unless includeArchived (or legacy alias includeArchivedGoals) is true. Private (.pifenc) items are never returned; non-private children of private parents include the parent display name from the filename and privateParent: true.',
      promptSnippet: 'List Purposes, Strategic Goals, and Tactical Goals in Organizer',
      parameters: {
        type: 'object',
        properties: {
          entityType: {
            type: 'string',
            enum: ['purpose', 'goal', 'tactical'],
            description: 'Optional filter to return only one entity type.'
          },
          purposeId: {
            type: 'string',
            description: 'Optional Purpose ID filter (applies to Purposes, Goals, and Tacticals under non-private Goals).'
          },
          strategicGoalId: {
            type: 'string',
            description: 'Optional Strategic Goal ID filter (applies to Goals and Tacticals).'
          },
          standaloneOnly: {
            type: 'boolean',
            description: 'When true, returns only standalone Tacticals (strategicGoalId === null).'
          },
          state: {
            type: 'string',
            enum: ['requires_action', 'requires_routine', 'waiting', 'benched', 'done'],
            description: 'Optional Tactical Kanban state filter.'
          },
          includeArchived: {
            type: 'boolean',
            description: 'When true, includes archived Purposes, Strategic Goals, and Tactical Goals. Defaults to false.'
          },
          includeArchivedGoals: {
            type: 'boolean',
            description: 'Legacy alias for includeArchived.'
          }
        },
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      async execute(_id, params, _sig, _onUpdate, ctx) {
        const vaultPath = resolveVaultPath(ctx)
        if (!vaultPath) return errResult('No active vault found.')
        try {
          const rec = asRecord(params)
          const entityType = optionalEntityKind(rec, 'entityType')
          const purposeId = optionalNonEmptyString(rec, 'purposeId')
          const strategicGoalId = optionalNonEmptyString(rec, 'strategicGoalId')
          const standaloneOnly = optionalBoolean(rec, 'standaloneOnly') ?? false
          const state = optionalTacticalState(rec, 'state')
          const includeArchived =
            optionalBoolean(rec, 'includeArchived') ??
            optionalBoolean(rec, 'includeArchivedGoals') ??
            false

          const purposeMap = buildPurposeMetaMap(vaultPath)
          const goalMap = buildGoalMetaMap(vaultPath)

          const wantPurposes =
            (!entityType || entityType === 'purpose') && !strategicGoalId && !standaloneOnly && !state
          const wantGoals =
            (!entityType || entityType === 'goal') && !standaloneOnly && !state
          const wantTacticals = !entityType || entityType === 'tactical'

          const purposes = wantPurposes
            ? collectPublicEntities<OrganizerPurpose>(vaultPath, 'purposes')
                .filter((p) => includeArchived || p.status !== 'archived')
                .filter((p) => !purposeId || p.id === purposeId)
            : []

          const goals = wantGoals
            ? collectPublicEntities<OrganizerStrategicGoal>(vaultPath, 'goals')
                .filter((g) => includeArchived || g.status !== 'archived')
                .filter((g) => !purposeId || g.purposeId === purposeId)
                .filter((g) => !strategicGoalId || g.id === strategicGoalId)
                .map((g) => enrichGoal(g, purposeMap))
            : []

          const tacticals = wantTacticals
            ? collectPublicEntities<OrganizerTactical>(vaultPath, 'tacticals')
                .filter((t) => {
                  if (!includeArchived && t.status === 'archived') return false
                  if (standaloneOnly && t.strategicGoalId !== null) return false
                  if (strategicGoalId && t.strategicGoalId !== strategicGoalId) return false
                  if (state && t.state !== state) return false
                  if (purposeId) {
                    const parentGoal =
                      t.strategicGoalId !== null ? goalMap.get(t.strategicGoalId) : undefined
                    if (!parentGoal || parentGoal.private || parentGoal.purposeId !== purposeId) {
                      return false
                    }
                  }
                  return true
                })
                .map((t) => enrichTactical(t, goalMap))
            : []

          return okJson({ purposes, goals, tacticals })
        } catch (err) {
          return errResult(err instanceof Error ? err.message : String(err))
        }
      }
    },

    {
      name: 'organizer_get',
      label: 'Get Organizer Item',
      description:
        'Fetch full details (including journal and associations) of one non-private Purpose, Strategic Goal, or Tactical by entityType and id.',
      parameters: {
        type: 'object',
        properties: {
          entityType: { type: 'string', enum: ['purpose', 'goal', 'tactical'] },
          id: { type: 'string' }
        },
        required: ['entityType', 'id'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      async execute(_id, params, _sig, _onUpdate, ctx) {
        const vaultPath = resolveVaultPath(ctx)
        if (!vaultPath) return errResult('No active vault found.')
        try {
          const rec = asRecord(params)
          const entityType = requireEntityKind(rec, 'entityType')
          const id = requireNonEmptyString(rec, 'id')
          const entry = requirePublicEntry(vaultPath, kindToCollection(entityType), id, entityType)

          if (entityType === 'purpose') {
            return okJson(readPublicEntity<OrganizerPurpose>(entry))
          }
          if (entityType === 'goal') {
            const goal = readPublicEntity<OrganizerStrategicGoal>(entry)
            return okJson(enrichGoal(goal, buildPurposeMetaMap(vaultPath)))
          }
          const tactical = readPublicEntity<OrganizerTactical>(entry)
          return okJson(enrichTactical(tactical, buildGoalMetaMap(vaultPath)))
        } catch (err) {
          return errResult(err instanceof Error ? err.message : String(err))
        }
      }
    },

    {
      name: 'organizer_create_purpose',
      label: 'Create Organizer Purpose',
      description: 'Create a new non-private Purpose in Organizer.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          definition: { type: 'string' },
          status: { type: 'string', enum: ['active', 'archived'] }
        },
        required: ['title'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false },
      executionMode: 'sequential',
      async execute(_id, params, _sig, _onUpdate, ctx) {
        const vaultPath = resolveVaultPath(ctx)
        if (!vaultPath) return errResult('No active vault found.')
        return runVaultMutation(vaultPath, () => {
          try {
            const rec = asRecord(params)
            const title = requireNonEmptyString(rec, 'title')
            const definition = optionalString(rec, 'definition') ?? ''
            const now = new Date().toISOString()
            const purpose: OrganizerPurpose = {
              id: randomUUID(),
              title,
              definition,
              status: optionalEntityStatus(rec, 'status') ?? 'active',
              journal: [],
              private: false,
              createdAt: now,
              updatedAt: now
            }
            savePublicEntity(vaultPath, 'purposes', purpose)
            appendActivityLog(vaultPath, [
              makeLogEntry({
                timestamp: now,
                actor: 'agent',
                action: 'created',
                entityType: 'purpose',
                entityId: purpose.id,
                entityTitle: purpose.title,
                summary: `Created Purpose "${purpose.title}"`,
                details: {
                  status: purpose.status,
                  ...(purpose.definition ? { definition: purpose.definition } : {})
                }
              })
            ])
            notifyHostChanged(vaultPath)
            return okJson(purpose)
          } catch (err) {
            return errResult(err instanceof Error ? err.message : String(err))
          }
        })
      }
    },

    {
      name: 'organizer_update_purpose',
      label: 'Update Organizer Purpose',
      description: 'Update title, definition, or status of an existing non-private Purpose.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          definition: { type: 'string' },
          status: { type: 'string', enum: ['active', 'archived'] },
          expectedUpdatedAt: {
            type: 'string',
            description: 'Optional optimistic concurrency token (previous updatedAt ISO timestamp).'
          }
        },
        required: ['id'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false },
      executionMode: 'sequential',
      async execute(_id, params, _sig, _onUpdate, ctx) {
        const vaultPath = resolveVaultPath(ctx)
        if (!vaultPath) return errResult('No active vault found.')
        return runVaultMutation(vaultPath, () => {
          try {
            const rec = asRecord(params)
            const id = requireNonEmptyString(rec, 'id')
            const expectedUpdatedAt = optionalNonEmptyString(rec, 'expectedUpdatedAt')
            const entry = requirePublicEntry(vaultPath, 'purposes', id, 'Purpose')
            const { entity: purpose, diskHash } = readPublicEntityWithMeta<OrganizerPurpose>(entry)
            assertExpectedUpdatedAt(purpose, expectedUpdatedAt, 'Purpose')

            const before = {
              title: purpose.title,
              definition: purpose.definition,
              status: purpose.status
            }

            if (rec.title !== undefined) {
              purpose.title = requireNonEmptyString(rec, 'title')
            }
            if (rec.definition !== undefined) {
              purpose.definition = optionalString(rec, 'definition') ?? ''
            }
            if (rec.status !== undefined) {
              purpose.status = optionalEntityStatus(rec, 'status') ?? purpose.status
            }
            const now = new Date().toISOString()
            purpose.updatedAt = now
            savePublicEntity(vaultPath, 'purposes', purpose, entry, diskHash)
            appendActivityLog(
              vaultPath,
              buildUpdateLogEntries({
                timestamp: now,
                actor: 'agent',
                entityType: 'purpose',
                entityId: purpose.id,
                entityTitle: purpose.title,
                before,
                after: {
                  title: purpose.title,
                  definition: purpose.definition,
                  status: purpose.status
                }
              })
            )
            notifyHostChanged(vaultPath)
            return okJson(purpose)
          } catch (err) {
            return errResult(err instanceof Error ? err.message : String(err))
          }
        })
      }
    },

    {
      name: 'organizer_create_goal',
      label: 'Create Organizer Strategic Goal',
      description:
        'Create a new non-private Strategic Goal, optionally linked to a non-private Purpose when purposeId is provided.',
      parameters: {
        type: 'object',
        properties: {
          purposeId: {
            type: ['string', 'null'],
            description: 'Optional parent Purpose ID, or null/omitted for an unlinked Strategic Goal.'
          },
          title: { type: 'string' },
          definition: { type: 'string' },
          result: { type: 'string' },
          targetDate: { type: ['string', 'null'], description: 'Target date as YYYY-MM-DD, or null.' },
          status: { type: 'string', enum: ['active', 'archived'] }
        },
        required: ['title'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false },
      executionMode: 'sequential',
      async execute(_id, params, _sig, _onUpdate, ctx) {
        const vaultPath = resolveVaultPath(ctx)
        if (!vaultPath) return errResult('No active vault found.')
        return runVaultMutation(vaultPath, () => {
          try {
            const rec = asRecord(params)
            const rawPurposeId = optionalNullableString(rec, 'purposeId')
            const purposeId = rawPurposeId && rawPurposeId.trim() ? rawPurposeId.trim() : null
            const title = requireNonEmptyString(rec, 'title')
            if (purposeId !== null) {
              requirePublicEntry(vaultPath, 'purposes', purposeId, 'Purpose')
            }

            const now = new Date().toISOString()
            const goal: OrganizerStrategicGoal = {
              id: randomUUID(),
              purposeId,
              title,
              definition: optionalString(rec, 'definition') ?? '',
              result: optionalString(rec, 'result') ?? '',
              targetDate: normalizeOptionalDate(optionalNullableString(rec, 'targetDate')),
              status: optionalEntityStatus(rec, 'status') ?? 'active',
              journal: [],
              private: false,
              createdAt: now,
              updatedAt: now
            }
            savePublicEntity(vaultPath, 'goals', goal)
            appendActivityLog(vaultPath, [
              makeLogEntry({
                timestamp: now,
                actor: 'agent',
                action: 'created',
                entityType: 'goal',
                entityId: goal.id,
                entityTitle: goal.title,
                summary: `Created Strategic Goal "${goal.title}"`,
                details: {
                  purposeId: goal.purposeId,
                  targetDate: goal.targetDate,
                  status: goal.status
                }
              })
            ])
            notifyHostChanged(vaultPath)
            return okJson(enrichGoal(goal, buildPurposeMetaMap(vaultPath)))
          } catch (err) {
            return errResult(err instanceof Error ? err.message : String(err))
          }
        })
      }
    },

    {
      name: 'organizer_update_goal',
      label: 'Update Organizer Strategic Goal',
      description: 'Update fields of an existing non-private Strategic Goal.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          purposeId: {
            type: ['string', 'null'],
            description: 'Optional parent Purpose ID, or null to unlink from its Purpose.'
          },
          title: { type: 'string' },
          definition: { type: 'string' },
          result: { type: 'string' },
          targetDate: { type: ['string', 'null'], description: 'Target date as YYYY-MM-DD, or null.' },
          status: { type: 'string', enum: ['active', 'archived'] },
          expectedUpdatedAt: {
            type: 'string',
            description: 'Optional optimistic concurrency token (previous updatedAt ISO timestamp).'
          }
        },
        required: ['id'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false },
      executionMode: 'sequential',
      async execute(_id, params, _sig, _onUpdate, ctx) {
        const vaultPath = resolveVaultPath(ctx)
        if (!vaultPath) return errResult('No active vault found.')
        return runVaultMutation(vaultPath, () => {
          try {
            const rec = asRecord(params)
            const id = requireNonEmptyString(rec, 'id')
            const expectedUpdatedAt = optionalNonEmptyString(rec, 'expectedUpdatedAt')
            const entry = requirePublicEntry(vaultPath, 'goals', id, 'Strategic goal')
            const { entity: goal, diskHash } =
              readPublicEntityWithMeta<OrganizerStrategicGoal>(entry)
            assertExpectedUpdatedAt(goal, expectedUpdatedAt, 'Strategic goal')

            const before = {
              purposeId: goal.purposeId,
              title: goal.title,
              definition: goal.definition,
              result: goal.result,
              targetDate: goal.targetDate,
              status: goal.status
            }

            if (rec.purposeId !== undefined) {
              const rawPurposeId = optionalNullableString(rec, 'purposeId')
              const nextPurposeId = rawPurposeId && rawPurposeId.trim() ? rawPurposeId.trim() : null
              if (nextPurposeId !== goal.purposeId) {
                if (nextPurposeId !== null) {
                  requirePublicEntry(vaultPath, 'purposes', nextPurposeId, 'Purpose')
                }
                goal.purposeId = nextPurposeId
              }
            }
            if (rec.title !== undefined) {
              goal.title = requireNonEmptyString(rec, 'title')
            }
            if (rec.definition !== undefined) {
              goal.definition = optionalString(rec, 'definition') ?? ''
            }
            if (rec.result !== undefined) {
              goal.result = optionalString(rec, 'result') ?? ''
            }
            if (rec.targetDate !== undefined) {
              goal.targetDate = normalizeOptionalDate(optionalNullableString(rec, 'targetDate'))
            }
            if (rec.status !== undefined) {
              goal.status = optionalEntityStatus(rec, 'status') ?? goal.status
            }
            const now = new Date().toISOString()
            goal.updatedAt = now
            savePublicEntity(vaultPath, 'goals', goal, entry, diskHash)
            appendActivityLog(
              vaultPath,
              buildUpdateLogEntries({
                timestamp: now,
                actor: 'agent',
                entityType: 'goal',
                entityId: goal.id,
                entityTitle: goal.title,
                before,
                after: {
                  purposeId: goal.purposeId,
                  title: goal.title,
                  definition: goal.definition,
                  result: goal.result,
                  targetDate: goal.targetDate,
                  status: goal.status
                }
              })
            )
            notifyHostChanged(vaultPath)
            return okJson(enrichGoal(goal, buildPurposeMetaMap(vaultPath)))
          } catch (err) {
            return errResult(err instanceof Error ? err.message : String(err))
          }
        })
      }
    },

    {
      name: 'organizer_create_tactical',
      label: 'Create Organizer Tactical',
      description:
        'Create a new non-private Tactical under a non-private Strategic Goal, or standalone when strategicGoalId is omitted or null.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          strategicGoalId: {
            type: ['string', 'null'],
            description: 'Parent Strategic Goal ID, or null/omitted for a standalone Tactical.'
          },
          objective: { type: 'string' },
          result: { type: 'string' },
          targetDate: { type: ['string', 'null'], description: 'Target date as YYYY-MM-DD, or null.' },
          state: {
            type: 'string',
            enum: ['requires_action', 'requires_routine', 'waiting', 'benched', 'done']
          },
          status: { type: 'string', enum: ['active', 'archived'] }
        },
        required: ['title'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false },
      executionMode: 'sequential',
      async execute(_id, params, _sig, _onUpdate, ctx) {
        const vaultPath = resolveVaultPath(ctx)
        if (!vaultPath) return errResult('No active vault found.')
        return runVaultMutation(vaultPath, () => {
          try {
            const rec = asRecord(params)
            const title = requireNonEmptyString(rec, 'title')
            const rawGoalId = optionalNullableString(rec, 'strategicGoalId')
            const strategicGoalId =
              rawGoalId === undefined || rawGoalId === null ? null : rawGoalId.trim() || null
            if (strategicGoalId !== null) {
              requirePublicEntry(vaultPath, 'goals', strategicGoalId, 'Strategic goal')
            }

            const now = new Date().toISOString()
            const tactical: OrganizerTactical = {
              id: randomUUID(),
              strategicGoalId,
              title,
              objective: optionalString(rec, 'objective') ?? '',
              result: optionalString(rec, 'result') ?? '',
              targetDate: normalizeOptionalDate(optionalNullableString(rec, 'targetDate')),
              state: optionalTacticalState(rec, 'state') ?? 'requires_action',
              status: optionalEntityStatus(rec, 'status') ?? 'active',
              associations: [],
              journal: [],
              private: false,
              createdAt: now,
              updatedAt: now
            }
            savePublicEntity(vaultPath, 'tacticals', tactical)
            appendActivityLog(vaultPath, [
              makeLogEntry({
                timestamp: now,
                actor: 'agent',
                action: 'created',
                entityType: 'tactical',
                entityId: tactical.id,
                entityTitle: tactical.title,
                summary: `Created Tactical Goal "${tactical.title}" (${tactical.state})`,
                details: {
                  strategicGoalId: tactical.strategicGoalId,
                  state: tactical.state,
                  targetDate: tactical.targetDate,
                  status: tactical.status
                }
              })
            ])
            notifyHostChanged(vaultPath)
            return okJson(enrichTactical(tactical, buildGoalMetaMap(vaultPath)))
          } catch (err) {
            return errResult(err instanceof Error ? err.message : String(err))
          }
        })
      }
    },

    {
      name: 'organizer_update_tactical',
      label: 'Update Organizer Tactical',
      description: 'Update fields or Kanban state of an existing non-private Tactical.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          strategicGoalId: {
            type: ['string', 'null'],
            description: 'Parent Strategic Goal ID, or null to make standalone.'
          },
          title: { type: 'string' },
          objective: { type: 'string' },
          result: { type: 'string' },
          targetDate: { type: ['string', 'null'], description: 'Target date as YYYY-MM-DD, or null.' },
          state: {
            type: 'string',
            enum: ['requires_action', 'requires_routine', 'waiting', 'benched', 'done']
          },
          status: { type: 'string', enum: ['active', 'archived'] },
          expectedUpdatedAt: {
            type: 'string',
            description: 'Optional optimistic concurrency token (previous updatedAt ISO timestamp).'
          }
        },
        required: ['id'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false },
      executionMode: 'sequential',
      async execute(_id, params, _sig, _onUpdate, ctx) {
        const vaultPath = resolveVaultPath(ctx)
        if (!vaultPath) return errResult('No active vault found.')
        return runVaultMutation(vaultPath, () => {
          try {
            const rec = asRecord(params)
            const id = requireNonEmptyString(rec, 'id')
            const expectedUpdatedAt = optionalNonEmptyString(rec, 'expectedUpdatedAt')
            const entry = requirePublicEntry(vaultPath, 'tacticals', id, 'Tactical')
            const { entity: tactical, diskHash } =
              readPublicEntityWithMeta<OrganizerTactical>(entry)
            assertExpectedUpdatedAt(tactical, expectedUpdatedAt, 'Tactical')

            const before = {
              strategicGoalId: tactical.strategicGoalId,
              title: tactical.title,
              objective: tactical.objective,
              result: tactical.result,
              targetDate: tactical.targetDate,
              state: tactical.state,
              status: tactical.status
            }

            if (rec.strategicGoalId !== undefined) {
              const rawGoalId = optionalNullableString(rec, 'strategicGoalId')
              const nextGoalId =
                rawGoalId === null || rawGoalId === undefined ? null : rawGoalId.trim() || null
              if (nextGoalId !== tactical.strategicGoalId) {
                if (nextGoalId !== null) {
                  requirePublicEntry(vaultPath, 'goals', nextGoalId, 'Strategic goal')
                }
                tactical.strategicGoalId = nextGoalId
              }
            }
            if (rec.title !== undefined) {
              tactical.title = requireNonEmptyString(rec, 'title')
            }
            if (rec.objective !== undefined) {
              tactical.objective = optionalString(rec, 'objective') ?? ''
            }
            if (rec.result !== undefined) {
              tactical.result = optionalString(rec, 'result') ?? ''
            }
            if (rec.targetDate !== undefined) {
              tactical.targetDate = normalizeOptionalDate(optionalNullableString(rec, 'targetDate'))
            }
            if (rec.state !== undefined) {
              tactical.state = optionalTacticalState(rec, 'state') ?? tactical.state
            }
            if (rec.status !== undefined) {
              tactical.status = optionalEntityStatus(rec, 'status') ?? tactical.status
            }
            const now = new Date().toISOString()
            tactical.updatedAt = now
            savePublicEntity(vaultPath, 'tacticals', tactical, entry, diskHash)
            appendActivityLog(
              vaultPath,
              buildUpdateLogEntries({
                timestamp: now,
                actor: 'agent',
                entityType: 'tactical',
                entityId: tactical.id,
                entityTitle: tactical.title,
                before,
                after: {
                  strategicGoalId: tactical.strategicGoalId,
                  title: tactical.title,
                  objective: tactical.objective,
                  result: tactical.result,
                  targetDate: tactical.targetDate,
                  state: tactical.state,
                  status: tactical.status
                }
              })
            )
            notifyHostChanged(vaultPath)
            return okJson(enrichTactical(tactical, buildGoalMetaMap(vaultPath)))
          } catch (err) {
            return errResult(err instanceof Error ? err.message : String(err))
          }
        })
      }
    },

    {
      name: 'organizer_add_journal_entry',
      label: 'Add Organizer Journal Entry',
      description: 'Append a timestamped plain-text journal entry to a non-private Purpose, Strategic Goal, or Tactical.',
      parameters: {
        type: 'object',
        properties: {
          entityType: { type: 'string', enum: ['purpose', 'goal', 'tactical'] },
          entityId: { type: 'string' },
          text: { type: 'string' }
        },
        required: ['entityType', 'entityId', 'text'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false },
      executionMode: 'sequential',
      async execute(_id, params, _sig, _onUpdate, ctx) {
        const vaultPath = resolveVaultPath(ctx)
        if (!vaultPath) return errResult('No active vault found.')
        return runVaultMutation(vaultPath, () => {
          try {
            const rec = asRecord(params)
            const entityType = requireEntityKind(rec, 'entityType')
            const entityId = requireNonEmptyString(rec, 'entityId')
            const text = requireNonEmptyString(rec, 'text')
            const collection = kindToCollection(entityType)
            const entry = requirePublicEntry(vaultPath, collection, entityId, entityType)
            const { entity, diskHash } = readPublicEntityWithMeta<AnyOrganizerEntity>(entry)

            const now = new Date().toISOString()
            const journalEntry: JournalEntry = {
              id: randomUUID(),
              timestamp: now,
              text
            }
            entity.journal.push(journalEntry)
            entity.updatedAt = now
            savePublicEntity(vaultPath, collection, entity, entry, diskHash)
            appendActivityLog(vaultPath, [
              makeLogEntry({
                timestamp: now,
                actor: 'agent',
                action: 'journal_added',
                entityType,
                entityId: entity.id,
                entityTitle: entity.title,
                summary: `Added journal entry to ${entityKindLabel(entityType)} "${entity.title}": "${snippetForSummary(text)}"`,
                details: { entryId: journalEntry.id, text }
              })
            ])
            notifyHostChanged(vaultPath)
            return okJson({ entityType, entityId, entry: journalEntry })
          } catch (err) {
            return errResult(err instanceof Error ? err.message : String(err))
          }
        })
      }
    },

    {
      name: 'organizer_update_journal_entry',
      label: 'Update Organizer Journal Entry',
      description: 'Update the text of an existing journal entry on a non-private Purpose, Strategic Goal, or Tactical.',
      parameters: {
        type: 'object',
        properties: {
          entityType: { type: 'string', enum: ['purpose', 'goal', 'tactical'] },
          entityId: { type: 'string' },
          entryId: { type: 'string' },
          text: { type: 'string' }
        },
        required: ['entityType', 'entityId', 'entryId', 'text'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false },
      executionMode: 'sequential',
      async execute(_id, params, _sig, _onUpdate, ctx) {
        const vaultPath = resolveVaultPath(ctx)
        if (!vaultPath) return errResult('No active vault found.')
        return runVaultMutation(vaultPath, () => {
          try {
            const rec = asRecord(params)
            const entityType = requireEntityKind(rec, 'entityType')
            const entityId = requireNonEmptyString(rec, 'entityId')
            const entryId = requireNonEmptyString(rec, 'entryId')
            const text = requireNonEmptyString(rec, 'text')
            const collection = kindToCollection(entityType)
            const entry = requirePublicEntry(vaultPath, collection, entityId, entityType)
            const { entity, diskHash } = readPublicEntityWithMeta<AnyOrganizerEntity>(entry)

            const target = entity.journal.find((item) => item.id === entryId)
            if (!target) {
              return errResult(`Journal entry not found: ${entryId}`)
            }
            const prevText = target.text
            const now = new Date().toISOString()
            target.text = text
            target.updatedAt = now
            entity.updatedAt = now
            savePublicEntity(vaultPath, collection, entity, entry, diskHash)
            if (prevText !== text) {
              appendActivityLog(vaultPath, [
                makeLogEntry({
                  timestamp: now,
                  actor: 'agent',
                  action: 'journal_updated',
                  entityType,
                  entityId: entity.id,
                  entityTitle: entity.title,
                  summary: `Updated journal entry on ${entityKindLabel(entityType)} "${entity.title}": "${snippetForSummary(text)}"`,
                  changes: [{ field: 'text', from: prevText, to: text }],
                  details: { entryId }
                })
              ])
            }
            notifyHostChanged(vaultPath)
            return okJson({ entityType, entityId, entry: target })
          } catch (err) {
            return errResult(err instanceof Error ? err.message : String(err))
          }
        })
      }
    },

    {
      name: 'organizer_manage_associations',
      label: 'Manage Tactical Associations',
      description:
        'Add or remove generic associations ({ source, kind, name, reference }) on a non-private Tactical. Adding deduplicates by (source, kind, reference).',
      parameters: {
        type: 'object',
        properties: {
          tacticalId: { type: 'string' },
          action: { type: 'string', enum: ['add', 'remove'] },
          associationId: { type: 'string', description: 'Optional association ID when removing.' },
          source: { type: 'string', description: "e.g. 'filesystem' or hosting extension ID." },
          kind: { type: 'string', description: "e.g. 'file', 'folder', 'course', 'document'." },
          name: { type: 'string', description: 'Human-readable display name (required when adding).' },
          reference: { type: 'string', description: 'Path or extension-scoped identifier.' }
        },
        required: ['tacticalId', 'action'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false },
      executionMode: 'sequential',
      async execute(_id, params, _sig, _onUpdate, ctx) {
        const vaultPath = resolveVaultPath(ctx)
        if (!vaultPath) return errResult('No active vault found.')
        return runVaultMutation(vaultPath, () => {
          try {
            const rec = asRecord(params)
            const tacticalId = requireNonEmptyString(rec, 'tacticalId')
            const action = requireNonEmptyString(rec, 'action')
            if (action !== 'add' && action !== 'remove') {
              return errResult("Invalid 'action' parameter: expected 'add' or 'remove'.")
            }

            const entry = requirePublicEntry(vaultPath, 'tacticals', tacticalId, 'Tactical')
            const { entity: tactical, diskHash } =
              readPublicEntityWithMeta<OrganizerTactical>(entry)

            if (action === 'add') {
              const source = requireNonEmptyString(rec, 'source')
              const kind = requireNonEmptyString(rec, 'kind')
              const name = requireNonEmptyString(rec, 'name')
              const reference = requireNonEmptyString(rec, 'reference')
              const existing = tactical.associations.find(
                (assoc) =>
                  assoc.source === source && assoc.kind === kind && assoc.reference === reference
              )
              if (existing) {
                return okJson({
                  action: 'add',
                  created: false,
                  tacticalId,
                  association: existing,
                  associations: tactical.associations
                })
              }

              const now = new Date().toISOString()
              const association: TacticalAssociation = {
                id: randomUUID(),
                source,
                kind,
                name,
                reference,
                addedAt: now
              }
              tactical.associations.push(association)
              tactical.updatedAt = now
              savePublicEntity(vaultPath, 'tacticals', tactical, entry, diskHash)
              appendActivityLog(vaultPath, [
                makeLogEntry({
                  timestamp: now,
                  actor: 'agent',
                  action: 'association_added',
                  entityType: 'tactical',
                  entityId: tactical.id,
                  entityTitle: tactical.title,
                  summary: `Associated ${kind} "${name}" (${source}) with Tactical Goal "${tactical.title}"`,
                  details: {
                    associationId: association.id,
                    source,
                    kind,
                    name,
                    reference
                  }
                })
              ])
              notifyHostChanged(vaultPath)
              return okJson({
                action: 'add',
                created: true,
                tacticalId,
                association,
                associations: tactical.associations
              })
            }

            const associationId = optionalNonEmptyString(rec, 'associationId')
            const source = optionalString(rec, 'source')
            const kind = optionalString(rec, 'kind')
            const reference = optionalString(rec, 'reference')

            if (
              associationId === undefined &&
              source === undefined &&
              kind === undefined &&
              reference === undefined
            ) {
              return errResult('Association removal requires associationId or matching fields.')
            }

            const removedList: TacticalAssociation[] = []
            const next = tactical.associations.filter((assoc) => {
              let shouldRemove: boolean
              if (associationId !== undefined) {
                shouldRemove = assoc.id === associationId
              } else {
                const matchSource = source === undefined || assoc.source === source
                const matchKind = kind === undefined || assoc.kind === kind
                const matchRef = reference === undefined || assoc.reference === reference
                shouldRemove = matchSource && matchKind && matchRef
              }
              if (shouldRemove) {
                removedList.push(assoc)
                return false
              }
              return true
            })

            const removed = removedList.length > 0
            if (removed) {
              const now = new Date().toISOString()
              tactical.associations = next
              tactical.updatedAt = now
              savePublicEntity(vaultPath, 'tacticals', tactical, entry, diskHash)
              appendActivityLog(
                vaultPath,
                removedList.map((assoc) =>
                  makeLogEntry({
                    timestamp: now,
                    actor: 'agent',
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
              notifyHostChanged(vaultPath)
            }
            return okJson({
              action: 'remove',
              removed,
              tacticalId,
              associations: tactical.associations
            })
          } catch (err) {
            return errResult(err instanceof Error ? err.message : String(err))
          }
        })
      }
    },

    {
      name: 'organizer_delete',
      label: 'Delete Organizer Item',
      description:
        'Delete a non-private Purpose, Strategic Goal, or Tactical. Deleting a Goal unlinks its non-private Tacticals to standalone. Deleting a Purpose deletes its child Goals and unlinks their non-private Tacticals, and is refused if any private (.pifenc) Goal exists on disk.',
      parameters: {
        type: 'object',
        properties: {
          entityType: { type: 'string', enum: ['purpose', 'goal', 'tactical'] },
          id: { type: 'string' }
        },
        required: ['entityType', 'id'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: true },
      executionMode: 'sequential',
      async execute(_id, params, _sig, _onUpdate, ctx) {
        const vaultPath = resolveVaultPath(ctx)
        if (!vaultPath) return errResult('No active vault found.')
        return runVaultMutation(vaultPath, () => {
          try {
            const rec = asRecord(params)
            const entityType = requireEntityKind(rec, 'entityType')
            const id = requireNonEmptyString(rec, 'id')
            const collection = kindToCollection(entityType)
            const entry = requirePublicEntry(vaultPath, collection, id, entityType)

            if (entityType === 'purpose') {
              const purposeBefore = readPublicEntity<OrganizerPurpose>(entry)
              const goalEntries = listEntries(vaultPath, 'goals')
              if (goalEntries.some((g) => g.parsed.encrypted)) {
                return errResult(
                  'Cannot delete a Purpose while private (.pifenc) strategic goals exist on disk. Unlock the vault and delete it in Organizer.'
                )
              }

              const goalsToDelete: Array<{ entry: DirEntryInfo; title: string }> = []
              for (const goalEntry of goalEntries) {
                const goal = readPublicEntity<OrganizerStrategicGoal>(goalEntry)
                if (goal.purposeId === id) {
                  goalsToDelete.push({ entry: goalEntry, title: goal.title })
                }
              }

              const deletedGoalIds = goalsToDelete.map((g) => g.entry.parsed.id)
              const { unlinkedIds: unlinkedTacticalIds, logEntries: unlinkLogs } =
                unlinkPublicTacticalsForGoals(vaultPath, new Set(deletedGoalIds))
              for (const { entry: goalEntry } of goalsToDelete) {
                const goalPath = resolveContainedOrganizerPath(vaultPath, 'goals', goalEntry.filename)
                if (existsSync(goalPath)) unlinkSync(goalPath)
              }
              const entryPath = resolveContainedOrganizerPath(vaultPath, collection, entry.filename)
              if (existsSync(entryPath)) unlinkSync(entryPath)

              const now = new Date().toISOString()
              appendActivityLog(vaultPath, [
                ...unlinkLogs,
                ...goalsToDelete.map((g) =>
                  makeLogEntry({
                    timestamp: now,
                    actor: 'agent',
                    action: 'deleted',
                    entityType: 'goal',
                    entityId: g.entry.parsed.id,
                    entityTitle: g.title,
                    summary: `Deleted Strategic Goal "${g.title}" (parent Purpose deleted)`
                  })
                ),
                makeLogEntry({
                  timestamp: now,
                  actor: 'agent',
                  action: 'deleted',
                  entityType: 'purpose',
                  entityId: purposeBefore.id,
                  entityTitle: purposeBefore.title,
                  summary: `Deleted Purpose "${purposeBefore.title}"`
                })
              ])
              notifyHostChanged(vaultPath)
              return okJson({
                deleted: true,
                entityType,
                id,
                deletedGoalIds,
                unlinkedTacticalIds
              })
            }

            if (entityType === 'goal') {
              const goalBefore = readPublicEntity<OrganizerStrategicGoal>(entry)
              const { unlinkedIds: unlinkedTacticalIds, logEntries: unlinkLogs } =
                unlinkPublicTacticalsForGoals(vaultPath, new Set([id]))
              const entryPath = resolveContainedOrganizerPath(vaultPath, collection, entry.filename)
              if (existsSync(entryPath)) unlinkSync(entryPath)
              appendActivityLog(vaultPath, [
                ...unlinkLogs,
                makeLogEntry({
                  actor: 'agent',
                  action: 'deleted',
                  entityType: 'goal',
                  entityId: goalBefore.id,
                  entityTitle: goalBefore.title,
                  summary: `Deleted Strategic Goal "${goalBefore.title}"`
                })
              ])
              notifyHostChanged(vaultPath)
              return okJson({
                deleted: true,
                entityType,
                id,
                unlinkedTacticalIds
              })
            }

            const tacticalBefore = readPublicEntity<OrganizerTactical>(entry)
            const entryPath = resolveContainedOrganizerPath(vaultPath, collection, entry.filename)
            if (existsSync(entryPath)) unlinkSync(entryPath)
            appendActivityLog(vaultPath, [
              makeLogEntry({
                actor: 'agent',
                action: 'deleted',
                entityType: 'tactical',
                entityId: tacticalBefore.id,
                entityTitle: tacticalBefore.title,
                summary: `Deleted Tactical Goal "${tacticalBefore.title}"`
              })
            ])
            notifyHostChanged(vaultPath)
            return okJson({ deleted: true, entityType, id })
          } catch (err) {
            return errResult(err instanceof Error ? err.message : String(err))
          }
        })
      }
    },

    {
      name: 'organizer_log_search',
      label: 'Search Organizer Activity Log',
      description:
        'Search and filter the Organizer activity log (activity.jsonl) across user and agent actions (create, update, archive, unarchive, state change, target date changes, journal edits, associations, deletions). Supports actor, action(s), entityType, entityId, text query, date range, order, pagination, and compact output.',
      promptSnippet: 'Search and inspect Organizer user/agent activity history',
      parameters: {
        type: 'object',
        properties: {
          actor: {
            type: 'string',
            enum: ['user', 'agent'],
            description: "Filter by who performed the action ('user' in UI or 'agent' via Pi tools)."
          },
          action: {
            type: 'string',
            enum: [...LOG_ACTIONS_LIST],
            description: 'Optional single action filter.'
          },
          actions: {
            type: 'array',
            items: { type: 'string', enum: [...LOG_ACTIONS_LIST] },
            description: 'Optional list of actions to match (OR).'
          },
          entityType: {
            type: 'string',
            enum: ['purpose', 'goal', 'tactical'],
            description: 'Optional entity type filter.'
          },
          entityId: {
            type: 'string',
            description: 'Optional exact entity ID to trace one item history.'
          },
          query: {
            type: 'string',
            description: 'Case-insensitive substring search across title, summary, changes, and details.'
          },
          since: {
            type: 'string',
            description: 'Inclusive lower bound (YYYY-MM-DD or ISO timestamp).'
          },
          until: {
            type: 'string',
            description: 'Inclusive upper bound (YYYY-MM-DD or ISO timestamp).'
          },
          order: {
            type: 'string',
            enum: ['desc', 'asc'],
            description: "Sort order by timestamp: 'desc' (newest first, default) or 'asc' (oldest first)."
          },
          limit: {
            type: 'integer',
            description: 'Maximum number of entries to return (default 50, max 200).'
          },
          offset: {
            type: 'integer',
            description: 'Number of matching entries to skip for pagination (default 0).'
          },
          compact: {
            type: 'boolean',
            description: 'When true, omits verbose changes/details payloads for token-efficient scanning.'
          }
        },
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      async execute(_id, params, _sig, _onUpdate, ctx) {
        const vaultPath = resolveVaultPath(ctx)
        if (!vaultPath) return errResult('No active vault found.')
        try {
          const rec = asRecord(params)
          const actor = optionalLogActor(rec, 'actor')
          const actions = optionalLogActions(rec)
          const entityType = optionalEntityKind(rec, 'entityType')
          const entityId = optionalNonEmptyString(rec, 'entityId')
          const query = optionalString(rec, 'query')
          const sinceMs = parseTimeBound(optionalNonEmptyString(rec, 'since'), 'since')
          const untilMs = parseTimeBound(optionalNonEmptyString(rec, 'until'), 'until')
          const orderRaw = optionalNonEmptyString(rec, 'order') ?? 'desc'
          if (orderRaw !== 'desc' && orderRaw !== 'asc') {
            return errResult("Invalid 'order' parameter: expected 'desc' or 'asc'.")
          }
          const limit = optionalPositiveInt(rec, 'limit', 50, 1, 200)
          const offset = optionalPositiveInt(rec, 'offset', 0, 0, 100_000)
          const compact = optionalBoolean(rec, 'compact') ?? false

          const allEntries = readActivityLog(vaultPath)
          const matched = filterLogEntries(allEntries, {
            actor,
            actions,
            entityType,
            entityId,
            query,
            sinceMs,
            untilMs
          })

          const ordered = orderRaw === 'desc' ? [...matched].reverse() : matched
          const sliced = ordered.slice(offset, offset + limit)
          const entries = compact
            ? sliced.map(({ id, timestamp, actor: a, action, entityType: et, entityId: eid, entityTitle, summary }) => ({
                id,
                timestamp,
                actor: a,
                action,
                entityType: et,
                entityId: eid,
                entityTitle,
                summary
              }))
            : sliced

          return okJson({
            totalMatched: matched.length,
            returned: entries.length,
            offset,
            limit,
            hasMore: offset + entries.length < matched.length,
            entries
          })
        } catch (err) {
          return errResult(err instanceof Error ? err.message : String(err))
        }
      }
    },

    {
      name: 'organizer_log_summary',
      label: 'Summarize Organizer Activity Log',
      description:
        'Return a compact statistical overview of Organizer activity (counts by actor, action, entity type, daily breakdown, and most active entities) over an optional date range or filter, without dumping raw log entries.',
      promptSnippet: 'Get high-level summary stats of Organizer activity log',
      parameters: {
        type: 'object',
        properties: {
          actor: {
            type: 'string',
            enum: ['user', 'agent'],
            description: "Optional actor filter ('user' or 'agent')."
          },
          entityType: {
            type: 'string',
            enum: ['purpose', 'goal', 'tactical'],
            description: 'Optional entity type filter.'
          },
          entityId: {
            type: 'string',
            description: 'Optional exact entity ID filter.'
          },
          since: {
            type: 'string',
            description: 'Inclusive lower bound (YYYY-MM-DD or ISO timestamp).'
          },
          until: {
            type: 'string',
            description: 'Inclusive upper bound (YYYY-MM-DD or ISO timestamp).'
          },
          topEntitiesLimit: {
            type: 'integer',
            description: 'Maximum number of top active entities to return (default 10, max 50).'
          }
        },
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      async execute(_id, params, _sig, _onUpdate, ctx) {
        const vaultPath = resolveVaultPath(ctx)
        if (!vaultPath) return errResult('No active vault found.')
        try {
          const rec = asRecord(params)
          const actor = optionalLogActor(rec, 'actor')
          const entityType = optionalEntityKind(rec, 'entityType')
          const entityId = optionalNonEmptyString(rec, 'entityId')
          const sinceMs = parseTimeBound(optionalNonEmptyString(rec, 'since'), 'since')
          const untilMs = parseTimeBound(optionalNonEmptyString(rec, 'until'), 'until')
          const topEntitiesLimit = optionalPositiveInt(rec, 'topEntitiesLimit', 10, 1, 50)

          const allEntries = readActivityLog(vaultPath)
          const matched = filterLogEntries(allEntries, {
            actor,
            entityType,
            entityId,
            sinceMs,
            untilMs
          })

          const byActor: Record<OrganizerLogActor, number> = { user: 0, agent: 0 }
          const byAction: Record<string, number> = {}
          const byEntityType: Record<OrganizerEntityKind, number> = {
            purpose: 0,
            goal: 0,
            tactical: 0
          }
          const byDayMap = new Map<string, { date: string; count: number; user: number; agent: number }>()
          const entityMap = new Map<
            string,
            {
              entityType: OrganizerEntityKind
              entityId: string
              entityTitle: string
              count: number
              lastTimestamp: string
            }
          >()

          for (const entry of matched) {
            if (entry.actor === 'user' || entry.actor === 'agent') {
              byActor[entry.actor] += 1
            }
            byAction[entry.action] = (byAction[entry.action] ?? 0) + 1
            if (
              entry.entityType === 'purpose' ||
              entry.entityType === 'goal' ||
              entry.entityType === 'tactical'
            ) {
              byEntityType[entry.entityType] += 1
            }

            const day = entry.timestamp.slice(0, 10)
            let dayBucket = byDayMap.get(day)
            if (!dayBucket) {
              dayBucket = { date: day, count: 0, user: 0, agent: 0 }
              byDayMap.set(day, dayBucket)
            }
            dayBucket.count += 1
            if (entry.actor === 'user') dayBucket.user += 1
            if (entry.actor === 'agent') dayBucket.agent += 1

            const key = `${entry.entityType}:${entry.entityId}`
            const existing = entityMap.get(key)
            if (existing) {
              existing.count += 1
              existing.entityTitle = entry.entityTitle
              existing.lastTimestamp = entry.timestamp
            } else {
              entityMap.set(key, {
                entityType: entry.entityType,
                entityId: entry.entityId,
                entityTitle: entry.entityTitle,
                count: 1,
                lastTimestamp: entry.timestamp
              })
            }
          }

          const byDay = [...byDayMap.values()].sort((a, b) => b.date.localeCompare(a.date))
          const topEntities = [...entityMap.values()]
            .sort(
              (a, b) =>
                b.count - a.count || b.lastTimestamp.localeCompare(a.lastTimestamp)
            )
            .slice(0, topEntitiesLimit)

          return okJson({
            totalEntries: matched.length,
            firstTimestamp: matched.length > 0 ? matched[0]!.timestamp : null,
            lastTimestamp: matched.length > 0 ? matched[matched.length - 1]!.timestamp : null,
            byActor,
            byAction,
            byEntityType,
            byDay,
            topEntities
          })
        } catch (err) {
          return errResult(err instanceof Error ? err.message : String(err))
        }
      }
    }
  ]
}

export default function piframeOrganizerExtension(pi: PiExtensionAPI): void {
  if (typeof pi?.registerTool === 'function') {
    for (const tool of createOrganizerTools()) {
      pi.registerTool(tool)
    }
  }
}
