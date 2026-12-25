/**
 * File-backed entity store for `piframe-organizer`.
 *
 * Entities are stored one-per-file under:
 *   `<vault>/.pi/piframe-extension-data/piframe-organizer/{purposes,goals,tacticals}/`
 * using `<safe-title>--<id>.json` (non-private) or `<safe-title>--<id>.json.pifenc` (private).
 *
 * Private items are sealed with the active VaultFileLayer using AAD:
 *   `piframe-organizer:v1:<collection>/<id>`
 * Filenames carry the human-readable title so non-private children can display
 * locked parent names without ever reading or decrypting `.pifenc` contents.
 */

import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import {
  ORGANIZER_AAD_PREFIX,
  ORGANIZER_REL_ROOT,
  type AddAssociationInput,
  type CreateGoalInput,
  type CreatePurposeInput,
  type CreateTacticalInput,
  type ExtensionBackendFileLayerApi,
  type JournalEntry,
  type OrganizerCollection,
  type OrganizerEntityKind,
  type OrganizerPurpose,
  type OrganizerSnapshot,
  type OrganizerStrategicGoal,
  type OrganizerTactical,
  type RemoveAssociationSelector,
  type SourceAssociationMatch,
  type TacticalAssociation,
  type UpdateGoalInput,
  type UpdatePurposeInput,
  type UpdateTacticalInput
} from '../shared/types'

const MAX_TITLE_FILENAME_LEN = 80
const JSON_SUFFIX = '.json'
const ENCRYPTED_SUFFIX = '.json.pifenc'
const LOCKED_ERROR_PREFIX = 'PIFRAME_FILE_LAYER_LOCKED:'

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
  fileLayer: ExtensionBackendFileLayerApi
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
  if (!title || !id || id.includes('--')) return null

  return { title, id, encrypted }
}

function buildEntityFilename(title: string, id: string, encrypted: boolean): string {
  const suffix = encrypted ? ENCRYPTED_SUFFIX : JSON_SUFFIX
  return `${sanitizeFilenameTitle(title)}--${id}${suffix}`
}

function buildEntityAad(collection: OrganizerCollection, id: string): string {
  return `${ORGANIZER_AAD_PREFIX}${collection}/${id}`
}

function kindToCollection(kind: OrganizerEntityKind): OrganizerCollection {
  if (kind === 'purpose') return 'purposes'
  if (kind === 'goal') return 'goals'
  return 'tacticals'
}

function atomicWriteFile(filePath: string, data: string | Uint8Array): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.piframe.tmp.${randomUUID()}`
  try {
    writeFileSync(tmpPath, data)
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

function requireNonEmpty(value: string, label: string): string {
  const trimmed = value.trim()
  if (!trimmed) {
    throw new Error(`${label} cannot be empty.`)
  }
  return trimmed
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
  private readonly rootDir: string
  private readonly fileLayer: ExtensionBackendFileLayerApi

  constructor(options: OrganizerStoreOptions) {
    this.rootDir = path.join(options.vaultPath, ORGANIZER_REL_ROOT)
    this.fileLayer = options.fileLayer
  }

  private getCollectionDir(collection: OrganizerCollection): string {
    return path.join(this.rootDir, collection)
  }

  private isFileLayerUnlocked(): boolean {
    const status = this.fileLayer.getStatus()
    return status.registered && status.initialized && !status.locked
  }

  private assertCanUseEncryption(): void {
    const status = this.fileLayer.getStatus()
    if (!status.registered) {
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
      entries.push({
        filePath: path.join(dir, filename),
        filename,
        parsed
      })
    }
    return entries
  }

  private findEntry(collection: OrganizerCollection, id: string): DirEntryInfo | null {
    return this.listEntries(collection).find((entry) => entry.parsed.id === id) ?? null
  }

  private requireEntry(collection: OrganizerCollection, id: string, label: string): DirEntryInfo {
    const entry = this.findEntry(collection, id)
    if (!entry) {
      throw new Error(`${label} not found: ${id}`)
    }
    return entry
  }

  private readEntity<T extends AnyOrganizerEntity>(
    collection: OrganizerCollection,
    entry: DirEntryInfo
  ): T {
    if (entry.parsed.encrypted) {
      this.assertCanUseEncryption()
      const rawEnvelope = readFileSync(entry.filePath)
      const plaintext = this.fileLayer.decryptPayload(
        new Uint8Array(rawEnvelope),
        buildEntityAad(collection, entry.parsed.id)
      )
      const parsed = JSON.parse(Buffer.from(plaintext).toString('utf8')) as T
      parsed.private = true
      return parsed
    }

    const rawText = readFileSync(entry.filePath, 'utf8')
    const parsed = JSON.parse(rawText) as T
    parsed.private = false
    return parsed
  }

  private saveEntity<T extends AnyOrganizerEntity>(
    collection: OrganizerCollection,
    entity: T,
    previousFilePath?: string
  ): T {
    const dir = this.getCollectionDir(collection)
    const nextPath = path.join(dir, buildEntityFilename(entity.title, entity.id, entity.private))
    const jsonBytes = Buffer.from(JSON.stringify(entity, null, 2), 'utf8')

    if (entity.private) {
      this.assertCanUseEncryption()
      const envelope = this.fileLayer.encryptPayload(
        new Uint8Array(jsonBytes),
        buildEntityAad(collection, entity.id)
      )
      atomicWriteFile(nextPath, envelope)
    } else {
      atomicWriteFile(nextPath, jsonBytes)
    }

    if (previousFilePath && previousFilePath !== nextPath && existsSync(previousFilePath)) {
      unlinkSync(previousFilePath)
    }
    return entity
  }

  private collectTacticalUnlinks(
    goalIds: Set<string>
  ): Array<{ tactical: OrganizerTactical; filePath: string }> {
    if (goalIds.size === 0) return []
    const unlocked = this.isFileLayerUnlocked()
    const updates: Array<{ tactical: OrganizerTactical; filePath: string }> = []

    for (const entry of this.listEntries('tacticals')) {
      if (entry.parsed.encrypted && !unlocked) continue
      let tactical: OrganizerTactical
      if (entry.parsed.encrypted) {
        try {
          tactical = this.readEntity<OrganizerTactical>('tacticals', entry)
        } catch {
          // Match getSnapshot(): skip unreadable .pifenc tacticals so deletion completes cleanly.
          continue
        }
      } else {
        tactical = this.readEntity<OrganizerTactical>('tacticals', entry)
      }

      if (tactical.strategicGoalId && goalIds.has(tactical.strategicGoalId)) {
        updates.push({ tactical, filePath: entry.filePath })
      }
    }

    return updates
  }

  private applyTacticalUnlinks(
    updates: Array<{ tactical: OrganizerTactical; filePath: string }>
  ): void {
    if (updates.length === 0) return
    const now = new Date().toISOString()
    for (const { tactical, filePath } of updates) {
      tactical.strategicGoalId = null
      tactical.updatedAt = now
      this.saveEntity('tacticals', tactical, filePath)
    }
  }

  getSnapshot(): OrganizerSnapshot {
    const unlocked = this.isFileLayerUnlocked()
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
          purposes.push(this.readEntity<OrganizerPurpose>('purposes', entry))
        } catch {
          lockedPrivateCount += 1
          lockedNameById.purposes[entry.parsed.id] = entry.parsed.title
        }
        continue
      }
      purposes.push(this.readEntity<OrganizerPurpose>('purposes', entry))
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
          goals.push(this.readEntity<OrganizerStrategicGoal>('goals', entry))
        } catch {
          lockedPrivateCount += 1
          lockedNameById.goals[entry.parsed.id] = entry.parsed.title
        }
        continue
      }
      goals.push(this.readEntity<OrganizerStrategicGoal>('goals', entry))
    }

    const now = new Date().toISOString()
    for (const entry of this.listEntries('tacticals')) {
      if (entry.parsed.encrypted) {
        if (!unlocked) {
          lockedPrivateCount += 1
          continue
        }
        try {
          const tactical = this.readEntity<OrganizerTactical>('tacticals', entry)
          if (tactical.strategicGoalId !== null && !allGoalIds.has(tactical.strategicGoalId)) {
            tactical.strategicGoalId = null
            tactical.updatedAt = now
            this.saveEntity('tacticals', tactical, entry.filePath)
          }
          tacticals.push(tactical)
        } catch {
          lockedPrivateCount += 1
        }
        continue
      }

      const tactical = this.readEntity<OrganizerTactical>('tacticals', entry)
      if (
        unlocked &&
        tactical.strategicGoalId !== null &&
        !allGoalIds.has(tactical.strategicGoalId)
      ) {
        tactical.strategicGoalId = null
        tactical.updatedAt = now
        this.saveEntity('tacticals', tactical, entry.filePath)
      }
      tacticals.push(tactical)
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

  createPurpose(input: CreatePurposeInput): OrganizerPurpose {
    const title = requireNonEmpty(input.title, 'Title')
    const isPrivate = Boolean(input.private)
    if (isPrivate) this.assertCanUseEncryption()

    const now = new Date().toISOString()
    const purpose: OrganizerPurpose = {
      id: randomUUID(),
      title,
      definition: input.definition ?? '',
      journal: [],
      private: isPrivate,
      createdAt: now,
      updatedAt: now
    }
    return this.saveEntity('purposes', purpose)
  }

  updatePurpose(id: string, patch: UpdatePurposeInput): OrganizerPurpose {
    const entry = this.requireEntry('purposes', id, 'Purpose')
    const purpose = this.readEntity<OrganizerPurpose>('purposes', entry)

    if (patch.title !== undefined) {
      purpose.title = requireNonEmpty(patch.title, 'Title')
    }
    if (patch.definition !== undefined) {
      purpose.definition = patch.definition
    }
    purpose.updatedAt = new Date().toISOString()
    return this.saveEntity('purposes', purpose, entry.filePath)
  }

  deletePurpose(id: string): void {
    const purposeEntry = this.requireEntry('purposes', id, 'Purpose')
    if (purposeEntry.parsed.encrypted) {
      this.assertCanUseEncryption()
    }
    const goalEntries = this.listEntries('goals')

    if (!this.isFileLayerUnlocked() && goalEntries.some((entry) => entry.parsed.encrypted)) {
      throw new Error(
        'Unlock the vault before deleting a Purpose while private strategic goals exist.'
      )
    }

    const goalsToDelete: DirEntryInfo[] = []
    for (const entry of goalEntries) {
      const goal = this.readEntity<OrganizerStrategicGoal>('goals', entry)
      if (goal.purposeId === id) {
        goalsToDelete.push(entry)
      }
    }

    const deletedGoalIds = new Set(goalsToDelete.map((entry) => entry.parsed.id))
    const tacticalUnlinks = this.collectTacticalUnlinks(deletedGoalIds)

    this.applyTacticalUnlinks(tacticalUnlinks)

    for (const goalEntry of goalsToDelete) {
      if (existsSync(goalEntry.filePath)) {
        unlinkSync(goalEntry.filePath)
      }
    }

    if (existsSync(purposeEntry.filePath)) {
      unlinkSync(purposeEntry.filePath)
    }
  }

  setPurposePrivate(id: string, isPrivate: boolean): OrganizerPurpose {
    this.assertCanUseEncryption()
    const entry = this.requireEntry('purposes', id, 'Purpose')
    const purpose = this.readEntity<OrganizerPurpose>('purposes', entry)
    if (purpose.private === isPrivate) return purpose

    purpose.private = isPrivate
    purpose.updatedAt = new Date().toISOString()
    return this.saveEntity('purposes', purpose, entry.filePath)
  }

  // ---------------------------------------------------------------------------
  // Strategic Goals
  // ---------------------------------------------------------------------------

  createGoal(input: CreateGoalInput): OrganizerStrategicGoal {
    const title = requireNonEmpty(input.title, 'Title')
    this.requireEntry('purposes', input.purposeId, 'Purpose')
    const isPrivate = Boolean(input.private)
    if (isPrivate) this.assertCanUseEncryption()

    const now = new Date().toISOString()
    const goal: OrganizerStrategicGoal = {
      id: randomUUID(),
      purposeId: input.purposeId,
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
    return this.saveEntity('goals', goal)
  }

  updateGoal(id: string, patch: UpdateGoalInput): OrganizerStrategicGoal {
    const entry = this.requireEntry('goals', id, 'Strategic goal')
    const goal = this.readEntity<OrganizerStrategicGoal>('goals', entry)

    if (patch.purposeId !== undefined && patch.purposeId !== goal.purposeId) {
      this.requireEntry('purposes', patch.purposeId, 'Purpose')
      goal.purposeId = patch.purposeId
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
    goal.updatedAt = new Date().toISOString()
    return this.saveEntity('goals', goal, entry.filePath)
  }

  deleteGoal(id: string): void {
    const entry = this.requireEntry('goals', id, 'Strategic goal')
    if (entry.parsed.encrypted) {
      this.assertCanUseEncryption()
    }
    const tacticalUnlinks = this.collectTacticalUnlinks(new Set([id]))
    this.applyTacticalUnlinks(tacticalUnlinks)
    if (existsSync(entry.filePath)) {
      unlinkSync(entry.filePath)
    }
  }

  setGoalPrivate(id: string, isPrivate: boolean): OrganizerStrategicGoal {
    this.assertCanUseEncryption()
    const entry = this.requireEntry('goals', id, 'Strategic goal')
    const goal = this.readEntity<OrganizerStrategicGoal>('goals', entry)
    if (goal.private === isPrivate) return goal

    goal.private = isPrivate
    goal.updatedAt = new Date().toISOString()
    return this.saveEntity('goals', goal, entry.filePath)
  }

  // ---------------------------------------------------------------------------
  // Tacticals
  // ---------------------------------------------------------------------------

  createTactical(input: CreateTacticalInput): OrganizerTactical {
    const title = requireNonEmpty(input.title, 'Title')
    const strategicGoalId = input.strategicGoalId ?? null
    if (strategicGoalId !== null) {
      this.requireEntry('goals', strategicGoalId, 'Strategic goal')
    }
    const isPrivate = Boolean(input.private)
    if (isPrivate) this.assertCanUseEncryption()

    const now = new Date().toISOString()
    const tactical: OrganizerTactical = {
      id: randomUUID(),
      strategicGoalId,
      title,
      objective: input.objective ?? '',
      result: input.result ?? '',
      targetDate: normalizeOptionalDate(input.targetDate),
      state: input.state ?? 'requires_action',
      associations: [],
      journal: [],
      private: isPrivate,
      createdAt: now,
      updatedAt: now
    }
    return this.saveEntity('tacticals', tactical)
  }

  updateTactical(id: string, patch: UpdateTacticalInput): OrganizerTactical {
    const entry = this.requireEntry('tacticals', id, 'Tactical')
    const tactical = this.readEntity<OrganizerTactical>('tacticals', entry)

    if (patch.strategicGoalId !== undefined && patch.strategicGoalId !== tactical.strategicGoalId) {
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
    tactical.updatedAt = new Date().toISOString()
    return this.saveEntity('tacticals', tactical, entry.filePath)
  }

  deleteTactical(id: string): void {
    const entry = this.requireEntry('tacticals', id, 'Tactical')
    if (entry.parsed.encrypted) {
      this.assertCanUseEncryption()
    }
    if (existsSync(entry.filePath)) {
      unlinkSync(entry.filePath)
    }
  }

  setTacticalPrivate(id: string, isPrivate: boolean): OrganizerTactical {
    this.assertCanUseEncryption()
    const entry = this.requireEntry('tacticals', id, 'Tactical')
    const tactical = this.readEntity<OrganizerTactical>('tacticals', entry)
    if (tactical.private === isPrivate) return tactical

    tactical.private = isPrivate
    tactical.updatedAt = new Date().toISOString()
    return this.saveEntity('tacticals', tactical, entry.filePath)
  }

  // ---------------------------------------------------------------------------
  // Journal Entries
  // ---------------------------------------------------------------------------

  addJournalEntry(entityType: OrganizerEntityKind, entityId: string, text: string): JournalEntry {
    const trimmed = requireNonEmpty(text, 'Journal entry')
    const collection = kindToCollection(entityType)
    const entry = this.requireEntry(collection, entityId, entityType)
    const entity = this.readEntity<AnyOrganizerEntity>(collection, entry)

    const now = new Date().toISOString()
    const journalEntry: JournalEntry = {
      id: randomUUID(),
      timestamp: now,
      text: trimmed
    }
    entity.journal.push(journalEntry)
    entity.updatedAt = now
    this.saveEntity(collection, entity, entry.filePath)
    return { ...journalEntry }
  }

  updateJournalEntry(
    entityType: OrganizerEntityKind,
    entityId: string,
    entryId: string,
    text: string
  ): JournalEntry {
    const trimmed = requireNonEmpty(text, 'Journal entry')
    const collection = kindToCollection(entityType)
    const entry = this.requireEntry(collection, entityId, entityType)
    const entity = this.readEntity<AnyOrganizerEntity>(collection, entry)

    const target = entity.journal.find((item) => item.id === entryId)
    if (!target) {
      throw new Error(`Journal entry not found: ${entryId}`)
    }
    const now = new Date().toISOString()
    target.text = trimmed
    target.updatedAt = now
    entity.updatedAt = now
    this.saveEntity(collection, entity, entry.filePath)
    return { ...target }
  }

  deleteJournalEntry(entityType: OrganizerEntityKind, entityId: string, entryId: string): void {
    const collection = kindToCollection(entityType)
    const entry = this.requireEntry(collection, entityId, entityType)
    const entity = this.readEntity<AnyOrganizerEntity>(collection, entry)

    const idx = entity.journal.findIndex((item) => item.id === entryId)
    if (idx === -1) {
      throw new Error(`Journal entry not found: ${entryId}`)
    }
    entity.journal.splice(idx, 1)
    entity.updatedAt = new Date().toISOString()
    this.saveEntity(collection, entity, entry.filePath)
  }

  // ---------------------------------------------------------------------------
  // Tactical Associations
  // ---------------------------------------------------------------------------

  addAssociation(tacticalId: string, input: AddAssociationInput): TacticalAssociation {
    const source = requireNonEmpty(input.source, 'Association source')
    const kind = requireNonEmpty(input.kind, 'Association kind')
    const name = requireNonEmpty(input.name, 'Association name')
    const reference = requireNonEmpty(input.reference, 'Association reference')

    const entry = this.requireEntry('tacticals', tacticalId, 'Tactical')
    const tactical = this.readEntity<OrganizerTactical>('tacticals', entry)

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
    this.saveEntity('tacticals', tactical, entry.filePath)
    return { ...created }
  }

  removeAssociation(tacticalId: string, selector: RemoveAssociationSelector): boolean {
    if (
      !selector.associationId &&
      selector.source === undefined &&
      selector.kind === undefined &&
      selector.reference === undefined
    ) {
      throw new Error('Association removal requires associationId or matching fields.')
    }

    const entry = this.requireEntry('tacticals', tacticalId, 'Tactical')
    const tactical = this.readEntity<OrganizerTactical>('tacticals', entry)

    const next = tactical.associations.filter((assoc) => {
      if (selector.associationId !== undefined) {
        return assoc.id !== selector.associationId
      }
      const matchSource = selector.source === undefined || assoc.source === selector.source
      const matchKind = selector.kind === undefined || assoc.kind === selector.kind
      const matchRef = selector.reference === undefined || assoc.reference === selector.reference
      return !(matchSource && matchKind && matchRef)
    })

    if (next.length === tactical.associations.length) {
      return false
    }

    tactical.associations = next
    tactical.updatedAt = new Date().toISOString()
    this.saveEntity('tacticals', tactical, entry.filePath)
    return true
  }

  listAssociationsForSource(filter: {
    source: string
    kind?: string
    reference?: string
  }): SourceAssociationMatch[] {
    const unlocked = this.isFileLayerUnlocked()
    const matches: SourceAssociationMatch[] = []

    for (const entry of this.listEntries('tacticals')) {
      if (entry.parsed.encrypted && !unlocked) continue
      let tactical: OrganizerTactical
      try {
        tactical = this.readEntity<OrganizerTactical>('tacticals', entry)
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
