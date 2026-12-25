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

import { randomUUID } from 'node:crypto'
import {
  existsSync,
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
const MAX_TITLE_FILENAME_LEN = 80
const JSON_SUFFIX = '.json'
const ENCRYPTED_SUFFIX = '.json.pifenc'

type OrganizerCollection = 'purposes' | 'goals' | 'tacticals'
type OrganizerEntityKind = 'purpose' | 'goal' | 'tactical'
type StrategicGoalStatus = 'active' | 'archived'
type TacticalState =
  | 'requires_action'
  | 'requires_routine'
  | 'waiting'
  | 'benched'
  | 'done'

const VALID_ENTITY_KINDS = new Set<OrganizerEntityKind>(['purpose', 'goal', 'tactical'])
const VALID_GOAL_STATUSES = new Set<StrategicGoalStatus>(['active', 'archived'])
const VALID_TACTICAL_STATES = new Set<TacticalState>([
  'requires_action',
  'requires_routine',
  'waiting',
  'benched',
  'done'
])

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
  journal: JournalEntry[]
  private: boolean
  createdAt: string
  updatedAt: string
}

interface OrganizerStrategicGoal {
  id: string
  purposeId: string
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
  purposeId?: string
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
  if (!title || !id || id.includes('--')) return null

  return { title, id, encrypted }
}

function buildEntityFilename(title: string, id: string): string {
  return `${sanitizeFilenameTitle(title)}--${id}${JSON_SUFFIX}`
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
  return path.join(vaultPath, ORGANIZER_REL_ROOT, collection)
}

function listEntries(vaultPath: string, collection: OrganizerCollection): DirEntryInfo[] {
  const dir = collectionDir(vaultPath, collection)
  if (!existsSync(dir)) return []

  const entries: DirEntryInfo[] = []
  for (const filename of readdirSync(dir)) {
    const parsed = parseEntityFilename(filename)
    if (!parsed) continue
    entries.push({
      filePath: path.join(dir, filename),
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

function readPublicEntity<T extends AnyOrganizerEntity>(entry: DirEntryInfo): T {
  if (entry.parsed.encrypted) {
    throw new Error(`Refusing to read private item: ${entry.parsed.id}`)
  }
  const rawText = readFileSync(entry.filePath, 'utf8')
  const parsed = JSON.parse(rawText) as T
  parsed.private = false
  return parsed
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
  previousEntry?: DirEntryInfo
): T {
  if (previousEntry?.parsed.encrypted) {
    throw new Error(`Refusing to overwrite private item: ${entity.id}`)
  }
  entity.private = false
  const nextPath = path.join(
    collectionDir(vaultPath, collection),
    buildEntityFilename(entity.title, entity.id)
  )
  replacePlaintextJson(nextPath, entity, previousEntry?.filePath)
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
  const parent = purposeMap.get(goal.purposeId)
  return {
    ...goal,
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

function optionalGoalStatus(
  obj: Record<string, unknown>,
  field: string
): StrategicGoalStatus | undefined {
  const value = optionalNonEmptyString(obj, field)
  if (value === undefined) return undefined
  if (!VALID_GOAL_STATUSES.has(value as StrategicGoalStatus)) {
    throw new Error(`Invalid '${field}' parameter: expected 'active' or 'archived'.`)
  }
  return value as StrategicGoalStatus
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

function unlinkPublicTacticalsForGoals(vaultPath: string, goalIds: Set<string>): string[] {
  if (goalIds.size === 0) return []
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
  if (updates.length === 0) return []
  const now = new Date().toISOString()
  const unlinkedIds: string[] = []
  for (const { tactical, entry } of updates) {
    tactical.strategicGoalId = null
    tactical.updatedAt = now
    savePublicEntity(vaultPath, 'tacticals', tactical, entry)
    unlinkedIds.push(tactical.id)
  }
  return unlinkedIds
}

// -----------------------------------------------------------------------------
// Tool Definitions (13 tools)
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
        'List non-private Purposes, Strategic Goals, and Tacticals in this vault. Archived Strategic Goals and their Tacticals are hidden by default unless includeArchivedGoals is true. Private (.pifenc) items are never returned; non-private children of private parents include the parent display name from the filename and privateParent: true.',
      promptSnippet: 'List Purposes, Strategic Goals, and Tacticals in Organizer',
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
          includeArchivedGoals: {
            type: 'boolean',
            description: 'When true, includes archived Strategic Goals and Tacticals belonging to archived Strategic Goals. Defaults to false.'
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
          const includeArchivedGoals = optionalBoolean(rec, 'includeArchivedGoals') ?? false

          const purposeMap = buildPurposeMetaMap(vaultPath)
          const goalMap = buildGoalMetaMap(vaultPath)

          const wantPurposes =
            (!entityType || entityType === 'purpose') && !strategicGoalId && !standaloneOnly && !state
          const wantGoals =
            (!entityType || entityType === 'goal') && !standaloneOnly && !state
          const wantTacticals = !entityType || entityType === 'tactical'

          const purposes = wantPurposes
            ? collectPublicEntities<OrganizerPurpose>(vaultPath, 'purposes').filter(
                (p) => !purposeId || p.id === purposeId
              )
            : []

          const goals = wantGoals
            ? collectPublicEntities<OrganizerStrategicGoal>(vaultPath, 'goals')
                .filter((g) => includeArchivedGoals || g.status !== 'archived')
                .filter((g) => !purposeId || g.purposeId === purposeId)
                .filter((g) => !strategicGoalId || g.id === strategicGoalId)
                .map((g) => enrichGoal(g, purposeMap))
            : []

          const tacticals = wantTacticals
            ? collectPublicEntities<OrganizerTactical>(vaultPath, 'tacticals')
                .filter((t) => {
                  if (standaloneOnly && t.strategicGoalId !== null) return false
                  if (strategicGoalId && t.strategicGoalId !== strategicGoalId) return false
                  if (state && t.state !== state) return false
                  const parentGoal = t.strategicGoalId !== null ? goalMap.get(t.strategicGoalId) : undefined
                  if (
                    !includeArchivedGoals &&
                    parentGoal &&
                    !parentGoal.private &&
                    parentGoal.status === 'archived'
                  ) {
                    return false
                  }
                  if (purposeId) {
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
          definition: { type: 'string' }
        },
        required: ['title'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false },
      executionMode: 'sequential',
      async execute(_id, params, _sig, _onUpdate, ctx) {
        const vaultPath = resolveVaultPath(ctx)
        if (!vaultPath) return errResult('No active vault found.')
        try {
          const rec = asRecord(params)
          const title = requireNonEmptyString(rec, 'title')
          const definition = optionalString(rec, 'definition') ?? ''
          const now = new Date().toISOString()
          const purpose: OrganizerPurpose = {
            id: randomUUID(),
            title,
            definition,
            journal: [],
            private: false,
            createdAt: now,
            updatedAt: now
          }
          savePublicEntity(vaultPath, 'purposes', purpose)
          notifyHostChanged(vaultPath)
          return okJson(purpose)
        } catch (err) {
          return errResult(err instanceof Error ? err.message : String(err))
        }
      }
    },

    {
      name: 'organizer_update_purpose',
      label: 'Update Organizer Purpose',
      description: 'Update title or definition of an existing non-private Purpose.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          definition: { type: 'string' }
        },
        required: ['id'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false },
      executionMode: 'sequential',
      async execute(_id, params, _sig, _onUpdate, ctx) {
        const vaultPath = resolveVaultPath(ctx)
        if (!vaultPath) return errResult('No active vault found.')
        try {
          const rec = asRecord(params)
          const id = requireNonEmptyString(rec, 'id')
          const entry = requirePublicEntry(vaultPath, 'purposes', id, 'Purpose')
          const purpose = readPublicEntity<OrganizerPurpose>(entry)

          if (rec.title !== undefined) {
            purpose.title = requireNonEmptyString(rec, 'title')
          }
          if (rec.definition !== undefined) {
            purpose.definition = optionalString(rec, 'definition') ?? ''
          }
          purpose.updatedAt = new Date().toISOString()
          savePublicEntity(vaultPath, 'purposes', purpose, entry)
          notifyHostChanged(vaultPath)
          return okJson(purpose)
        } catch (err) {
          return errResult(err instanceof Error ? err.message : String(err))
        }
      }
    },

    {
      name: 'organizer_create_goal',
      label: 'Create Organizer Strategic Goal',
      description: 'Create a new non-private Strategic Goal under a non-private Purpose.',
      parameters: {
        type: 'object',
        properties: {
          purposeId: { type: 'string' },
          title: { type: 'string' },
          definition: { type: 'string' },
          result: { type: 'string' },
          targetDate: { type: ['string', 'null'], description: 'Target date as YYYY-MM-DD, or null.' },
          status: { type: 'string', enum: ['active', 'archived'] }
        },
        required: ['purposeId', 'title'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false },
      executionMode: 'sequential',
      async execute(_id, params, _sig, _onUpdate, ctx) {
        const vaultPath = resolveVaultPath(ctx)
        if (!vaultPath) return errResult('No active vault found.')
        try {
          const rec = asRecord(params)
          const purposeId = requireNonEmptyString(rec, 'purposeId')
          const title = requireNonEmptyString(rec, 'title')
          requirePublicEntry(vaultPath, 'purposes', purposeId, 'Purpose')

          const now = new Date().toISOString()
          const goal: OrganizerStrategicGoal = {
            id: randomUUID(),
            purposeId,
            title,
            definition: optionalString(rec, 'definition') ?? '',
            result: optionalString(rec, 'result') ?? '',
            targetDate: normalizeOptionalDate(optionalNullableString(rec, 'targetDate')),
            status: optionalGoalStatus(rec, 'status') ?? 'active',
            journal: [],
            private: false,
            createdAt: now,
            updatedAt: now
          }
          savePublicEntity(vaultPath, 'goals', goal)
          notifyHostChanged(vaultPath)
          return okJson(enrichGoal(goal, buildPurposeMetaMap(vaultPath)))
        } catch (err) {
          return errResult(err instanceof Error ? err.message : String(err))
        }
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
          purposeId: { type: 'string' },
          title: { type: 'string' },
          definition: { type: 'string' },
          result: { type: 'string' },
          targetDate: { type: ['string', 'null'], description: 'Target date as YYYY-MM-DD, or null.' },
          status: { type: 'string', enum: ['active', 'archived'] }
        },
        required: ['id'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false },
      executionMode: 'sequential',
      async execute(_id, params, _sig, _onUpdate, ctx) {
        const vaultPath = resolveVaultPath(ctx)
        if (!vaultPath) return errResult('No active vault found.')
        try {
          const rec = asRecord(params)
          const id = requireNonEmptyString(rec, 'id')
          const entry = requirePublicEntry(vaultPath, 'goals', id, 'Strategic goal')
          const goal = readPublicEntity<OrganizerStrategicGoal>(entry)

          if (rec.purposeId !== undefined) {
            const nextPurposeId = requireNonEmptyString(rec, 'purposeId')
            if (nextPurposeId !== goal.purposeId) {
              requirePublicEntry(vaultPath, 'purposes', nextPurposeId, 'Purpose')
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
            goal.status = optionalGoalStatus(rec, 'status') ?? goal.status
          }
          goal.updatedAt = new Date().toISOString()
          savePublicEntity(vaultPath, 'goals', goal, entry)
          notifyHostChanged(vaultPath)
          return okJson(enrichGoal(goal, buildPurposeMetaMap(vaultPath)))
        } catch (err) {
          return errResult(err instanceof Error ? err.message : String(err))
        }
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
          }
        },
        required: ['title'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false },
      executionMode: 'sequential',
      async execute(_id, params, _sig, _onUpdate, ctx) {
        const vaultPath = resolveVaultPath(ctx)
        if (!vaultPath) return errResult('No active vault found.')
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
            associations: [],
            journal: [],
            private: false,
            createdAt: now,
            updatedAt: now
          }
          savePublicEntity(vaultPath, 'tacticals', tactical)
          notifyHostChanged(vaultPath)
          return okJson(enrichTactical(tactical, buildGoalMetaMap(vaultPath)))
        } catch (err) {
          return errResult(err instanceof Error ? err.message : String(err))
        }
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
        try {
          const rec = asRecord(params)
          const id = requireNonEmptyString(rec, 'id')
          const entry = requirePublicEntry(vaultPath, 'tacticals', id, 'Tactical')
          const tactical = readPublicEntity<OrganizerTactical>(entry)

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
          tactical.updatedAt = new Date().toISOString()
          savePublicEntity(vaultPath, 'tacticals', tactical, entry)
          notifyHostChanged(vaultPath)
          return okJson(enrichTactical(tactical, buildGoalMetaMap(vaultPath)))
        } catch (err) {
          return errResult(err instanceof Error ? err.message : String(err))
        }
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
        try {
          const rec = asRecord(params)
          const entityType = requireEntityKind(rec, 'entityType')
          const entityId = requireNonEmptyString(rec, 'entityId')
          const text = requireNonEmptyString(rec, 'text')
          const collection = kindToCollection(entityType)
          const entry = requirePublicEntry(vaultPath, collection, entityId, entityType)
          const entity = readPublicEntity<AnyOrganizerEntity>(entry)

          const now = new Date().toISOString()
          const journalEntry: JournalEntry = {
            id: randomUUID(),
            timestamp: now,
            text
          }
          entity.journal.push(journalEntry)
          entity.updatedAt = now
          savePublicEntity(vaultPath, collection, entity, entry)
          notifyHostChanged(vaultPath)
          return okJson({ entityType, entityId, entry: journalEntry })
        } catch (err) {
          return errResult(err instanceof Error ? err.message : String(err))
        }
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
        try {
          const rec = asRecord(params)
          const entityType = requireEntityKind(rec, 'entityType')
          const entityId = requireNonEmptyString(rec, 'entityId')
          const entryId = requireNonEmptyString(rec, 'entryId')
          const text = requireNonEmptyString(rec, 'text')
          const collection = kindToCollection(entityType)
          const entry = requirePublicEntry(vaultPath, collection, entityId, entityType)
          const entity = readPublicEntity<AnyOrganizerEntity>(entry)

          const target = entity.journal.find((item) => item.id === entryId)
          if (!target) {
            return errResult(`Journal entry not found: ${entryId}`)
          }
          const now = new Date().toISOString()
          target.text = text
          target.updatedAt = now
          entity.updatedAt = now
          savePublicEntity(vaultPath, collection, entity, entry)
          notifyHostChanged(vaultPath)
          return okJson({ entityType, entityId, entry: target })
        } catch (err) {
          return errResult(err instanceof Error ? err.message : String(err))
        }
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
        try {
          const rec = asRecord(params)
          const tacticalId = requireNonEmptyString(rec, 'tacticalId')
          const action = requireNonEmptyString(rec, 'action')
          if (action !== 'add' && action !== 'remove') {
            return errResult("Invalid 'action' parameter: expected 'add' or 'remove'.")
          }

          const entry = requirePublicEntry(vaultPath, 'tacticals', tacticalId, 'Tactical')
          const tactical = readPublicEntity<OrganizerTactical>(entry)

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
            savePublicEntity(vaultPath, 'tacticals', tactical, entry)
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

          const next = tactical.associations.filter((assoc) => {
            if (associationId !== undefined) {
              return assoc.id !== associationId
            }
            const matchSource = source === undefined || assoc.source === source
            const matchKind = kind === undefined || assoc.kind === kind
            const matchRef = reference === undefined || assoc.reference === reference
            return !(matchSource && matchKind && matchRef)
          })

          const removed = next.length !== tactical.associations.length
          if (removed) {
            tactical.associations = next
            tactical.updatedAt = new Date().toISOString()
            savePublicEntity(vaultPath, 'tacticals', tactical, entry)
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
        try {
          const rec = asRecord(params)
          const entityType = requireEntityKind(rec, 'entityType')
          const id = requireNonEmptyString(rec, 'id')
          const collection = kindToCollection(entityType)
          const entry = requirePublicEntry(vaultPath, collection, id, entityType)

          if (entityType === 'purpose') {
            const goalEntries = listEntries(vaultPath, 'goals')
            if (goalEntries.some((g) => g.parsed.encrypted)) {
              return errResult(
                'Cannot delete a Purpose while private (.pifenc) strategic goals exist on disk. Unlock the vault and delete it in Organizer.'
              )
            }

            const goalsToDelete: DirEntryInfo[] = []
            for (const goalEntry of goalEntries) {
              const goal = readPublicEntity<OrganizerStrategicGoal>(goalEntry)
              if (goal.purposeId === id) {
                goalsToDelete.push(goalEntry)
              }
            }

            const deletedGoalIds = goalsToDelete.map((g) => g.parsed.id)
            const unlinkedTacticalIds = unlinkPublicTacticalsForGoals(
              vaultPath,
              new Set(deletedGoalIds)
            )
            for (const goalEntry of goalsToDelete) {
              if (existsSync(goalEntry.filePath)) unlinkSync(goalEntry.filePath)
            }
            if (existsSync(entry.filePath)) unlinkSync(entry.filePath)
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
            const unlinkedTacticalIds = unlinkPublicTacticalsForGoals(vaultPath, new Set([id]))
            if (existsSync(entry.filePath)) unlinkSync(entry.filePath)
            notifyHostChanged(vaultPath)
            return okJson({
              deleted: true,
              entityType,
              id,
              unlinkedTacticalIds
            })
          }

          if (existsSync(entry.filePath)) unlinkSync(entry.filePath)
          notifyHostChanged(vaultPath)
          return okJson({ deleted: true, entityType, id })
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
