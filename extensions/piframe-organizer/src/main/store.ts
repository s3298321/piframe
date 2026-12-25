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

import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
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
  type CreateGoalInput,
  type CreatePurposeInput,
  type CreateTacticalInput,
  type JournalEntry,
  type OrganizerCollection,
  type OrganizerEntityKind,
  type OrganizerPrivacyClient,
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
const PIFENC_EXT = '.pifenc'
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
  privacy: OrganizerPrivacyClient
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
  private readonly privacy: OrganizerPrivacyClient

  constructor(options: OrganizerStoreOptions) {
    this.rootDir = path.join(options.vaultPath, ORGANIZER_REL_ROOT)
    this.privacy = options.privacy
  }

  private getCollectionDir(collection: OrganizerCollection): string {
    return path.join(this.rootDir, collection)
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

  private async readEntity<T extends AnyOrganizerEntity>(
    collection: OrganizerCollection,
    entry: DirEntryInfo,
    options?: { assumeUnlocked?: boolean }
  ): Promise<T> {
    if (entry.parsed.encrypted) {
      if (!options?.assumeUnlocked) {
        await this.assertCanUsePrivacy()
      }
      const rawText = await this.privacy.readPrivateText(entryLogicalRelPath(collection, entry))
      const parsed = JSON.parse(rawText) as T
      parsed.private = true
      return parsed
    }

    const rawText = readFileSync(entry.filePath, 'utf8')
    const parsed = JSON.parse(rawText) as T
    parsed.private = false
    return parsed
  }

  private async saveEntity<T extends AnyOrganizerEntity>(
    collection: OrganizerCollection,
    entity: T,
    previousEntry?: DirEntryInfo
  ): Promise<T> {
    const jsonText = JSON.stringify(entity, null, 2)
    const nextLogicalRel = buildLogicalEntityRelPath(collection, entity.title, entity.id)

    if (entity.private) {
      await this.assertCanUsePrivacy()
      const nextEncAbs = path.join(
        this.getCollectionDir(collection),
        buildEntityFilename(entity.title, entity.id, true)
      )

      if (previousEntry?.parsed.encrypted) {
        const prevLogicalRel = entryLogicalRelPath(collection, previousEntry)
        if (prevLogicalRel !== nextLogicalRel && isSameFileOnDisk(previousEntry.filePath, nextEncAbs)) {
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

      if (previousEntry) {
        const prevLogicalRel = entryLogicalRelPath(collection, previousEntry)
        if (previousEntry.parsed.encrypted) {
          if (
            prevLogicalRel !== nextLogicalRel &&
            !isSameFileOnDisk(previousEntry.filePath, nextEncAbs)
          ) {
            await this.privacy.deletePrivateFile(prevLogicalRel)
          }
        } else if (
          existsSync(previousEntry.filePath) &&
          !isSameFileOnDisk(previousEntry.filePath, nextEncAbs)
        ) {
          unlinkSync(previousEntry.filePath)
        }
      }
      return entity
    }

    const nextPath = path.join(
      this.getCollectionDir(collection),
      buildEntityFilename(entity.title, entity.id, false)
    )
    replacePlaintextFile(
      nextPath,
      jsonText,
      previousEntry && !previousEntry.parsed.encrypted ? previousEntry.filePath : undefined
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
    if (entry.parsed.encrypted) {
      await this.privacy.deletePrivateFile(entryLogicalRelPath(collection, entry))
      return
    }
    if (existsSync(entry.filePath)) {
      unlinkSync(entry.filePath)
    }
  }

  private async setEntityPrivate<T extends AnyOrganizerEntity>(
    collection: OrganizerCollection,
    id: string,
    label: string,
    isPrivate: boolean
  ): Promise<T> {
    await this.assertCanUsePrivacy()
    const entry = this.requireEntry(collection, id, label)
    const entity = await this.readEntity<T>(collection, entry, { assumeUnlocked: true })
    if (entity.private === isPrivate) return entity

    const logicalRel = entryLogicalRelPath(collection, entry)
    const now = new Date().toISOString()

    if (isPrivate) {
      await this.privacy.makeFilePrivate(logicalRel)
      entity.private = true
      entity.updatedAt = now
      await this.privacy.writePrivateText(logicalRel, JSON.stringify(entity, null, 2))
      return entity
    }

    await this.privacy.makeFilePublic(logicalRel)
    entity.private = false
    entity.updatedAt = now
    const plainPath = path.join(
      this.getCollectionDir(collection),
      entry.filename.slice(0, -PIFENC_EXT.length)
    )
    atomicWriteFile(plainPath, JSON.stringify(entity, null, 2))
    return entity
  }

  private async collectTacticalUnlinks(
    goalIds: Set<string>,
    unlocked: boolean
  ): Promise<Array<{ tactical: OrganizerTactical; entry: DirEntryInfo }>> {
    if (goalIds.size === 0) return []
    const updates: Array<{ tactical: OrganizerTactical; entry: DirEntryInfo }> = []

    for (const entry of this.listEntries('tacticals')) {
      if (entry.parsed.encrypted && !unlocked) continue
      let tactical: OrganizerTactical
      if (entry.parsed.encrypted) {
        try {
          tactical = await this.readEntity<OrganizerTactical>('tacticals', entry, {
            assumeUnlocked: true
          })
        } catch {
          // Match getSnapshot(): skip unreadable .pifenc tacticals so deletion completes cleanly.
          continue
        }
      } else {
        tactical = await this.readEntity<OrganizerTactical>('tacticals', entry)
      }

      if (tactical.strategicGoalId && goalIds.has(tactical.strategicGoalId)) {
        updates.push({ tactical, entry })
      }
    }

    return updates
  }

  private async applyTacticalUnlinks(
    updates: Array<{ tactical: OrganizerTactical; entry: DirEntryInfo }>
  ): Promise<void> {
    if (updates.length === 0) return
    const now = new Date().toISOString()
    for (const { tactical, entry } of updates) {
      tactical.strategicGoalId = null
      tactical.updatedAt = now
      await this.saveEntity('tacticals', tactical, entry)
    }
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

    const now = new Date().toISOString()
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
            tactical.strategicGoalId = null
            tactical.updatedAt = now
            await this.saveEntity('tacticals', tactical, entry)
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
        tactical.strategicGoalId = null
        tactical.updatedAt = now
        await this.saveEntity('tacticals', tactical, entry)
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

  async createPurpose(input: CreatePurposeInput): Promise<OrganizerPurpose> {
    const title = requireNonEmpty(input.title, 'Title')
    const isPrivate = Boolean(input.private)
    if (isPrivate) await this.assertCanUsePrivacy()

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

  async updatePurpose(id: string, patch: UpdatePurposeInput): Promise<OrganizerPurpose> {
    const entry = this.requireEntry('purposes', id, 'Purpose')
    const purpose = await this.readEntity<OrganizerPurpose>('purposes', entry)

    if (patch.title !== undefined) {
      purpose.title = requireNonEmpty(patch.title, 'Title')
    }
    if (patch.definition !== undefined) {
      purpose.definition = patch.definition
    }
    purpose.updatedAt = new Date().toISOString()
    return this.saveEntity('purposes', purpose, entry)
  }

  async deletePurpose(id: string): Promise<void> {
    const purposeEntry = this.requireEntry('purposes', id, 'Purpose')
    if (purposeEntry.parsed.encrypted) {
      await this.assertCanUsePrivacy()
    }
    const goalEntries = this.listEntries('goals')
    const unlocked = await this.isPrivacyUnlocked()

    if (!unlocked && goalEntries.some((entry) => entry.parsed.encrypted)) {
      throw new Error(
        'Unlock the vault before deleting a Purpose while private strategic goals exist.'
      )
    }

    const goalsToDelete: DirEntryInfo[] = []
    for (const entry of goalEntries) {
      const goal = await this.readEntity<OrganizerStrategicGoal>('goals', entry, {
        assumeUnlocked: entry.parsed.encrypted ? unlocked : undefined
      })
      if (goal.purposeId === id) {
        goalsToDelete.push(entry)
      }
    }

    const deletedGoalIds = new Set(goalsToDelete.map((entry) => entry.parsed.id))
    const tacticalUnlinks = await this.collectTacticalUnlinks(deletedGoalIds, unlocked)

    await this.applyTacticalUnlinks(tacticalUnlinks)

    for (const goalEntry of goalsToDelete) {
      await this.deleteEntryFile('goals', goalEntry)
    }

    await this.deleteEntryFile('purposes', purposeEntry)
  }

  async setPurposePrivate(id: string, isPrivate: boolean): Promise<OrganizerPurpose> {
    return this.setEntityPrivate<OrganizerPurpose>('purposes', id, 'Purpose', isPrivate)
  }

  // ---------------------------------------------------------------------------
  // Strategic Goals
  // ---------------------------------------------------------------------------

  async createGoal(input: CreateGoalInput): Promise<OrganizerStrategicGoal> {
    const title = requireNonEmpty(input.title, 'Title')
    this.requireEntry('purposes', input.purposeId, 'Purpose')
    const isPrivate = Boolean(input.private)
    if (isPrivate) await this.assertCanUsePrivacy()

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

  async updateGoal(id: string, patch: UpdateGoalInput): Promise<OrganizerStrategicGoal> {
    const entry = this.requireEntry('goals', id, 'Strategic goal')
    const goal = await this.readEntity<OrganizerStrategicGoal>('goals', entry)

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
    return this.saveEntity('goals', goal, entry)
  }

  async deleteGoal(id: string): Promise<void> {
    const entry = this.requireEntry('goals', id, 'Strategic goal')
    if (entry.parsed.encrypted) {
      await this.assertCanUsePrivacy()
    }
    const unlocked = await this.isPrivacyUnlocked()
    const tacticalUnlinks = await this.collectTacticalUnlinks(new Set([id]), unlocked)
    await this.applyTacticalUnlinks(tacticalUnlinks)
    await this.deleteEntryFile('goals', entry)
  }

  async setGoalPrivate(id: string, isPrivate: boolean): Promise<OrganizerStrategicGoal> {
    return this.setEntityPrivate<OrganizerStrategicGoal>('goals', id, 'Strategic goal', isPrivate)
  }

  // ---------------------------------------------------------------------------
  // Tacticals
  // ---------------------------------------------------------------------------

  async createTactical(input: CreateTacticalInput): Promise<OrganizerTactical> {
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
      associations: [],
      journal: [],
      private: isPrivate,
      createdAt: now,
      updatedAt: now
    }
    return this.saveEntity('tacticals', tactical)
  }

  async updateTactical(id: string, patch: UpdateTacticalInput): Promise<OrganizerTactical> {
    const entry = this.requireEntry('tacticals', id, 'Tactical')
    const tactical = await this.readEntity<OrganizerTactical>('tacticals', entry)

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
    return this.saveEntity('tacticals', tactical, entry)
  }

  async deleteTactical(id: string): Promise<void> {
    const entry = this.requireEntry('tacticals', id, 'Tactical')
    if (entry.parsed.encrypted) {
      await this.assertCanUsePrivacy()
    }
    await this.deleteEntryFile('tacticals', entry)
  }

  async setTacticalPrivate(id: string, isPrivate: boolean): Promise<OrganizerTactical> {
    return this.setEntityPrivate<OrganizerTactical>('tacticals', id, 'Tactical', isPrivate)
  }

  // ---------------------------------------------------------------------------
  // Journal Entries
  // ---------------------------------------------------------------------------

  async addJournalEntry(
    entityType: OrganizerEntityKind,
    entityId: string,
    text: string
  ): Promise<JournalEntry> {
    const trimmed = requireNonEmpty(text, 'Journal entry')
    const collection = kindToCollection(entityType)
    const entry = this.requireEntry(collection, entityId, entityType)
    const entity = await this.readEntity<AnyOrganizerEntity>(collection, entry)

    const now = new Date().toISOString()
    const journalEntry: JournalEntry = {
      id: randomUUID(),
      timestamp: now,
      text: trimmed
    }
    entity.journal.push(journalEntry)
    entity.updatedAt = now
    await this.saveEntity(collection, entity, entry)
    return { ...journalEntry }
  }

  async updateJournalEntry(
    entityType: OrganizerEntityKind,
    entityId: string,
    entryId: string,
    text: string
  ): Promise<JournalEntry> {
    const trimmed = requireNonEmpty(text, 'Journal entry')
    const collection = kindToCollection(entityType)
    const entry = this.requireEntry(collection, entityId, entityType)
    const entity = await this.readEntity<AnyOrganizerEntity>(collection, entry)

    const target = entity.journal.find((item) => item.id === entryId)
    if (!target) {
      throw new Error(`Journal entry not found: ${entryId}`)
    }
    const now = new Date().toISOString()
    target.text = trimmed
    target.updatedAt = now
    entity.updatedAt = now
    await this.saveEntity(collection, entity, entry)
    return { ...target }
  }

  async deleteJournalEntry(
    entityType: OrganizerEntityKind,
    entityId: string,
    entryId: string
  ): Promise<void> {
    const collection = kindToCollection(entityType)
    const entry = this.requireEntry(collection, entityId, entityType)
    const entity = await this.readEntity<AnyOrganizerEntity>(collection, entry)

    const idx = entity.journal.findIndex((item) => item.id === entryId)
    if (idx === -1) {
      throw new Error(`Journal entry not found: ${entryId}`)
    }
    entity.journal.splice(idx, 1)
    entity.updatedAt = new Date().toISOString()
    await this.saveEntity(collection, entity, entry)
  }

  // ---------------------------------------------------------------------------
  // Tactical Associations
  // ---------------------------------------------------------------------------

  async addAssociation(
    tacticalId: string,
    input: AddAssociationInput
  ): Promise<TacticalAssociation> {
    const source = requireNonEmpty(input.source, 'Association source')
    const kind = requireNonEmpty(input.kind, 'Association kind')
    const name = requireNonEmpty(input.name, 'Association name')
    const reference = requireNonEmpty(input.reference, 'Association reference')

    const entry = this.requireEntry('tacticals', tacticalId, 'Tactical')
    const tactical = await this.readEntity<OrganizerTactical>('tacticals', entry)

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
    await this.saveEntity('tacticals', tactical, entry)
    return { ...created }
  }

  async removeAssociation(
    tacticalId: string,
    selector: RemoveAssociationSelector
  ): Promise<boolean> {
    if (
      !selector.associationId &&
      selector.source === undefined &&
      selector.kind === undefined &&
      selector.reference === undefined
    ) {
      throw new Error('Association removal requires associationId or matching fields.')
    }

    const entry = this.requireEntry('tacticals', tacticalId, 'Tactical')
    const tactical = await this.readEntity<OrganizerTactical>('tacticals', entry)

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
    await this.saveEntity('tacticals', tactical, entry)
    return true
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
