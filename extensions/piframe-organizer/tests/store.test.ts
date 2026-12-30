import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  OrganizerConflictError,
  OrganizerStore,
  parseEntityFilename,
  sanitizeFilenameTitle
} from '../src/main/store'
import type { OrganizerPrivacyClient, OrganizerPrivacyStatus } from '../src/shared/types'

const DATA_ROOT = path.join('.pi', 'piframe-extension-data', 'piframe-organizer')

function createMockPrivacyClient(
  vaultDir: string,
  initial?: Partial<OrganizerPrivacyStatus>
) {
  const status: OrganizerPrivacyStatus = {
    available: true,
    initialized: true,
    locked: false,
    ...initial
  }

  const assertUnlocked = () => {
    if (!status.available) {
      throw new Error('Install and enable Private Files extension to use private items.')
    }
    if (!status.initialized || status.locked) {
      throw new Error('PIFRAME_FILE_LAYER_LOCKED: Vault is locked')
    }
  }

  const seal = (text: string): string =>
    JSON.stringify({ sealed: true, body: Buffer.from(text, 'utf8').toString('base64') })

  const unseal = (raw: string): string => {
    const parsed = JSON.parse(raw) as { sealed?: boolean; body?: string }
    if (!parsed.sealed || typeof parsed.body !== 'string') {
      throw new Error('Invalid private envelope')
    }
    return Buffer.from(parsed.body, 'base64').toString('utf8')
  }

  const makeFilePrivate = vi.fn(async (logicalRelPath: string) => {
    assertUnlocked()
    const plainAbs = path.join(vaultDir, logicalRelPath)
    const encRelPath = `${logicalRelPath}.pifenc`
    const encAbs = path.join(vaultDir, encRelPath)
    const content = readFileSync(plainAbs, 'utf8')
    mkdirSync(path.dirname(encAbs), { recursive: true })
    writeFileSync(encAbs, seal(content), 'utf8')
    unlinkSync(plainAbs)
    return { encryptedRelPath: encRelPath }
  })

  const makeFilePublic = vi.fn(async (logicalRelPath: string) => {
    assertUnlocked()
    const plainAbs = path.join(vaultDir, logicalRelPath)
    const encAbs = path.join(vaultDir, `${logicalRelPath}.pifenc`)
    const content = unseal(readFileSync(encAbs, 'utf8'))
    mkdirSync(path.dirname(plainAbs), { recursive: true })
    writeFileSync(plainAbs, content, 'utf8')
    unlinkSync(encAbs)
    return { relPath: logicalRelPath }
  })

  const readPrivateText = vi.fn(async (logicalRelPath: string) => {
    assertUnlocked()
    const encAbs = path.join(vaultDir, `${logicalRelPath}.pifenc`)
    return unseal(readFileSync(encAbs, 'utf8'))
  })

  const writePrivateText = vi.fn(async (logicalRelPath: string, content: string) => {
    assertUnlocked()
    const plainAbs = path.join(vaultDir, logicalRelPath)
    const encRelPath = `${logicalRelPath}.pifenc`
    const encAbs = path.join(vaultDir, encRelPath)
    mkdirSync(path.dirname(encAbs), { recursive: true })
    writeFileSync(encAbs, seal(content), 'utf8')
    if (existsSync(plainAbs)) unlinkSync(plainAbs)
    return { encryptedRelPath: encRelPath }
  })

  const renamePrivateFile = vi.fn(async (oldLogicalRelPath: string, newLogicalRelPath: string) => {
    assertUnlocked()
    const oldAbs = path.join(vaultDir, `${oldLogicalRelPath}.pifenc`)
    const newRel = `${newLogicalRelPath}.pifenc`
    const newAbs = path.join(vaultDir, newRel)
    if (oldAbs !== newAbs) {
      mkdirSync(path.dirname(newAbs), { recursive: true })
      const tmpAbs = `${oldAbs}.tmp.${Math.random().toString(36).slice(2)}`
      renameSync(oldAbs, tmpAbs)
      renameSync(tmpAbs, newAbs)
    }
    return { encryptedRelPath: newRel }
  })

  const deletePrivateFile = vi.fn(async (logicalRelPath: string) => {
    assertUnlocked()
    const encAbs = path.join(vaultDir, `${logicalRelPath}.pifenc`)
    if (!existsSync(encAbs)) return { deleted: false }
    unlinkSync(encAbs)
    return { deleted: true }
  })

  const lock = vi.fn(async () => {
    status.locked = true
    return { ...status }
  })

  const client: OrganizerPrivacyClient = {
    getStatus: async () => ({ ...status }),
    lock,
    makeFilePrivate,
    makeFilePublic,
    readPrivateText,
    writePrivateText,
    renamePrivateFile,
    deletePrivateFile
  }

  return {
    client,
    status,
    makeFilePrivate,
    makeFilePublic,
    readPrivateText,
    writePrivateText,
    renamePrivateFile,
    deletePrivateFile,
    lock,
    setLocked(next: boolean) {
      status.locked = next
    },
    setAvailable(next: boolean) {
      status.available = next
    }
  }
}

describe('filename helpers', () => {
  it('sanitizes unsafe titles, leading dots, whitespace, length, and empty fallbacks', () => {
    const safe = sanitizeFilenameTitle('Q1/Q2: ..Ship v2.0?')
    expect(safe).not.toMatch(/[/\0\\:*?"<>|]/)
    expect(safe.startsWith('.')).toBe(false)
    expect(safe).toBe('Q1 Q2 ..Ship v2.0')

    expect(sanitizeFilenameTitle('..hidden')).toBe('hidden')
    expect(sanitizeFilenameTitle('   ...   ')).toBe('untitled')
    expect(sanitizeFilenameTitle('a'.repeat(120)).length).toBe(80)
    expect(sanitizeFilenameTitle('a--b')).toBe('a--b')
  })

  it('parses entity filenames by splitting on the last -- before .json or .json.pifenc', () => {
    expect(parseEntityFilename('Health--p-1.json')).toEqual({
      title: 'Health',
      id: 'p-1',
      encrypted: false
    })
    expect(parseEntityFilename('Plan--Phase 2--g-42.json.pifenc')).toEqual({
      title: 'Plan--Phase 2',
      id: 'g-42',
      encrypted: true
    })
    expect(parseEntityFilename('Health--p-1.json.piframe.tmp.abc')).toBeNull()
    expect(parseEntityFilename('no-separator.json')).toBeNull()
    expect(parseEntityFilename('--missing-title.json')).toBeNull()
    expect(parseEntityFilename('a/b--id.json')).toBeNull()
  })
})

describe('OrganizerStore', () => {
  let vaultDir: string

  beforeEach(() => {
    vaultDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-organizer-store-'))
  })

  afterEach(() => {
    rmSync(vaultDir, { recursive: true, force: true })
  })

  it('writes entities lazily under .pi/piframe-extension-data/piframe-organizer with <safe-title>--<id>.json and renames atomically on title edit', async () => {
    const privacy = createMockPrivacyClient(vaultDir)
    const store = new OrganizerStore({ vaultPath: vaultDir, privacy: privacy.client })
    const rootDir = path.join(vaultDir, DATA_ROOT)

    // Reading before any write must not create directories
    expect(await store.getSnapshot()).toEqual({
      purposes: [],
      goals: [],
      tacticals: [],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    })
    expect(existsSync(rootDir)).toBe(false)

    const p1 = await store.createPurpose({ title: 'Q1/Q2: ..Ship v2.0?', definition: 'First' })
    const p2 = await store.createPurpose({ title: 'Q1/Q2: ..Ship v2.0?', definition: 'Second' })
    expect(p1.id).not.toBe(p2.id)

    const purposesDir = path.join(rootDir, 'purposes')
    const initialFiles = readdirSync(purposesDir)
    expect(initialFiles).toHaveLength(2)
    for (const file of initialFiles) {
      expect(file).toMatch(/\.json$/)
      expect(file).not.toMatch(/^\./)
      expect(file).not.toMatch(/[/\\:*?"<>|\0]/)
    }

    const oldP1File = initialFiles.find((f) => f.endsWith(`--${p1.id}.json`))
    expect(oldP1File).toBeDefined()
    expect(oldP1File!.startsWith('Q1 Q2 ..Ship v2.0--')).toBe(true)

    const updated = await store.updatePurpose(p1.id, { title: 'Ship v3.0' })
    expect(updated.title).toBe('Ship v3.0')

    const afterFiles = readdirSync(purposesDir)
    expect(afterFiles).toHaveLength(2)
    expect(afterFiles).not.toContain(oldP1File)
    expect(afterFiles).toContain(`Ship v3.0--${p1.id}.json`)
  })

  it('delegates all private file operations to vault.privacy without cascading and exposes locked parent names from .pifenc filenames', async () => {
    const privacy = createMockPrivacyClient(vaultDir)
    const store = new OrganizerStore({ vaultPath: vaultDir, privacy: privacy.client })

    const p1 = await store.createPurpose({
      title: 'Personal North Star',
      definition: 'Secret purpose'
    })
    const g1 = await store.createGoal({
      purposeId: p1.id,
      title: 'Confidential Goal',
      result: 'Done'
    })
    const t1 = await store.createTactical({
      strategicGoalId: g1.id,
      title: 'Public Deliverable',
      objective: 'Visible task'
    })

    // Mark only P1 private -> delegates to makeFilePrivate; G1 and T1 remain plaintext .json
    const privP1 = await store.setPurposePrivate(p1.id, true)
    expect(privP1.private).toBe(true)
    expect(privacy.makeFilePrivate).toHaveBeenCalledWith(
      `.pi/piframe-extension-data/piframe-organizer/purposes/Personal North Star--${p1.id}.json`
    )

    const purposesDir = path.join(vaultDir, DATA_ROOT, 'purposes')
    const goalsDir = path.join(vaultDir, DATA_ROOT, 'goals')
    const tacticalsDir = path.join(vaultDir, DATA_ROOT, 'tacticals')

    expect(readdirSync(purposesDir)).toEqual([`Personal North Star--${p1.id}.json.pifenc`])
    expect(readdirSync(goalsDir)).toEqual([`Confidential Goal--${g1.id}.json`])
    expect(readdirSync(tacticalsDir)).toEqual([`Public Deliverable--${t1.id}.json`])

    const rawPurposeBytes = readFileSync(
      path.join(purposesDir, `Personal North Star--${p1.id}.json.pifenc`),
      'utf8'
    )
    expect(rawPurposeBytes).not.toContain('Secret purpose')

    // Mark only G1 private -> T1 remains plaintext .json
    await store.setGoalPrivate(g1.id, true)
    expect(privacy.makeFilePrivate).toHaveBeenCalledWith(
      `.pi/piframe-extension-data/piframe-organizer/goals/Confidential Goal--${g1.id}.json`
    )
    expect(readdirSync(goalsDir)).toEqual([`Confidential Goal--${g1.id}.json.pifenc`])
    expect(readdirSync(tacticalsDir)).toEqual([`Public Deliverable--${t1.id}.json`])

    // Lock vault and clear read spy
    privacy.readPrivateText.mockClear()
    privacy.setLocked(true)

    const lockedSnap = await store.getSnapshot()
    expect(lockedSnap.purposes).toEqual([])
    expect(lockedSnap.goals).toEqual([])
    expect(lockedSnap.tacticals).toHaveLength(1)
    expect(lockedSnap.tacticals[0]!.id).toBe(t1.id)
    expect(lockedSnap.tacticals[0]!.strategicGoalId).toBe(g1.id)
    expect(lockedSnap.lockedPrivateCount).toBe(2)
    expect(lockedSnap.lockedNameById).toEqual({
      purposes: { [p1.id]: 'Personal North Star' },
      goals: { [g1.id]: 'Confidential Goal' }
    })
    expect(privacy.readPrivateText).not.toHaveBeenCalled()

    // Even when privacy service is completely unavailable, .pifenc files stay untouched & readable by filename only
    privacy.setAvailable(false)
    const unavailableSnap = await store.getSnapshot()
    expect(unavailableSnap.lockedPrivateCount).toBe(2)
    expect(unavailableSnap.lockedNameById.purposes[p1.id]).toBe('Personal North Star')
    expect(privacy.readPrivateText).not.toHaveBeenCalled()

    // Re-enable & unlock, then decrypt ONLY P1 -> delegates to makeFilePublic, G1 stays encrypted
    privacy.setAvailable(true)
    privacy.setLocked(false)
    const pubP1 = await store.setPurposePrivate(p1.id, false)
    expect(pubP1.private).toBe(false)
    expect(privacy.makeFilePublic).toHaveBeenCalledWith(
      `.pi/piframe-extension-data/piframe-organizer/purposes/Personal North Star--${p1.id}.json`
    )
    expect(readdirSync(purposesDir)).toEqual([`Personal North Star--${p1.id}.json`])
    expect(readdirSync(goalsDir)).toEqual([`Confidential Goal--${g1.id}.json.pifenc`])
  })

  it('unlinks tacticals to standalone on Goal delete (including reconciling private tacticals on unlock) and blocks Purpose delete while locked if .pifenc goals exist', async () => {
    const privacy = createMockPrivacyClient(vaultDir)
    const store = new OrganizerStore({ vaultPath: vaultDir, privacy: privacy.client })

    const p1 = await store.createPurpose({ title: 'Career' })
    const g1 = await store.createGoal({ purposeId: p1.id, title: 'Ship Release' })
    const t1 = await store.createTactical({
      strategicGoalId: g1.id,
      title: 'Private Task',
      private: true
    })

    // Lock vault -> deleting non-private G1 succeeds without reading private T1
    privacy.readPrivateText.mockClear()
    privacy.setLocked(true)
    await store.deleteGoal(g1.id)
    expect(privacy.readPrivateText).not.toHaveBeenCalled()

    // Unlock vault -> getSnapshot reconciles T1.strategicGoalId to null and persists it
    privacy.setLocked(false)
    const afterReconcile = await store.getSnapshot()
    const reconciledT1 = afterReconcile.tacticals.find((t) => t.id === t1.id)
    expect(reconciledT1?.strategicGoalId).toBeNull()

    // Fresh store instance confirms reconciliation was persisted to disk
    const freshStore = new OrganizerStore({ vaultPath: vaultDir, privacy: privacy.client })
    expect(
      (await freshStore.getSnapshot()).tacticals.find((t) => t.id === t1.id)?.strategicGoalId
    ).toBeNull()

    // Create private Goal G2 under P1 and a plaintext Tactical T2 under G2
    const g2 = await store.createGoal({
      purposeId: p1.id,
      title: 'Secret Strategy',
      private: true
    })
    const t2 = await store.createTactical({ strategicGoalId: g2.id, title: 'Follow-up' })

    // While locked, deleting P1 is blocked because a .pifenc goal exists
    privacy.setLocked(true)
    expect(
      (await store.getSnapshot()).tacticals.find((t) => t.id === t2.id)?.strategicGoalId
    ).toBe(g2.id)
    await expect(store.deletePurpose(p1.id)).rejects.toThrow(/unlock/i)
    expect(readdirSync(path.join(vaultDir, DATA_ROOT, 'purposes'))).toHaveLength(1)
    expect(readdirSync(path.join(vaultDir, DATA_ROOT, 'goals'))).toHaveLength(1)

    // Unlock vault -> deletePurpose deletes P1 & G2 and unlinks T2 to standalone
    privacy.setLocked(false)
    await store.deletePurpose(p1.id)
    const finalSnap = await store.getSnapshot()
    expect(finalSnap.purposes).toEqual([])
    expect(finalSnap.goals).toEqual([])
    expect(finalSnap.tacticals.find((t) => t.id === t2.id)?.strategicGoalId).toBeNull()
  })

  it('does not unlink a tactical referencing an existing .pifenc goal filename and avoids stale writes on corrupt files', async () => {
    const privacy = createMockPrivacyClient(vaultDir)
    const store = new OrganizerStore({ vaultPath: vaultDir, privacy: privacy.client })

    const p1 = await store.createPurpose({ title: 'Learning' })
    const g1 = await store.createGoal({ purposeId: p1.id, title: 'Private Goal', private: true })
    const t1 = await store.createTactical({ strategicGoalId: g1.id, title: 'Study Chapter 1' })

    // Manually corrupt the .pifenc bytes; filename still declares g1.id
    const goalFile = path.join(vaultDir, DATA_ROOT, 'goals', `Private Goal--${g1.id}.json.pifenc`)
    writeFileSync(goalFile, Buffer.from('corrupt-bytes', 'utf8'))

    const snap = await store.getSnapshot()
    expect(snap.lockedNameById.goals[g1.id]).toBe('Private Goal')
    expect(snap.tacticals.find((t) => t.id === t1.id)?.strategicGoalId).toBe(g1.id)
  })

  it('appends, edits, and deletes journal entries preserving oldest-to-newest chronological order, and deduplicates associations', async () => {
    const privacy = createMockPrivacyClient(vaultDir)
    const store = new OrganizerStore({ vaultPath: vaultDir, privacy: privacy.client })

    const t1 = await store.createTactical({ title: 'Finish Lab' })

    const e1 = await store.addJournalEntry('tactical', t1.id, 'Started reading spec')
    const e2 = await store.addJournalEntry('tactical', t1.id, 'Implemented core helper')

    let loaded = (await store.getSnapshot()).tacticals[0]!
    expect(loaded.journal.map((e) => e.id)).toEqual([e1.id, e2.id])
    expect(loaded.journal[0]!.text).toBe('Started reading spec')
    expect(loaded.journal[0]!.updatedAt).toBeUndefined()

    const edited = await store.updateJournalEntry('tactical', t1.id, e1.id, 'Read full spec')
    expect(edited.text).toBe('Read full spec')
    expect(edited.updatedAt).toBeTruthy()

    loaded = (await store.getSnapshot()).tacticals[0]!
    expect(loaded.journal.map((e) => e.id)).toEqual([e1.id, e2.id])
    expect(loaded.journal[0]!.text).toBe('Read full spec')

    await store.deleteJournalEntry('tactical', t1.id, e1.id)
    loaded = (await store.getSnapshot()).tacticals[0]!
    expect(loaded.journal.map((e) => e.id)).toEqual([e2.id])

    // Association deduplication by (source, kind, reference)
    const a1 = await store.addAssociation(t1.id, {
      source: 'filesystem',
      kind: 'file',
      name: 'notes.md',
      reference: 'notes/notes.md'
    })
    const a1Dup = await store.addAssociation(t1.id, {
      source: 'filesystem',
      kind: 'file',
      name: 'notes renamed display',
      reference: 'notes/notes.md'
    })
    expect(a1Dup).toEqual(a1)
    expect((await store.getSnapshot()).tacticals[0]!.associations).toHaveLength(1)

    const a2 = await store.addAssociation(t1.id, {
      source: 'piframe-opencourse',
      kind: 'course',
      name: 'Systems 101',
      reference: 'course-123'
    })
    expect(a2.id).not.toBe(a1.id)

    const matches = await store.listAssociationsForSource({
      source: 'piframe-opencourse',
      kind: 'course',
      reference: 'course-123'
    })
    expect(matches).toHaveLength(1)
    expect(matches[0]!.tacticalId).toBe(t1.id)
    expect(matches[0]!.associations).toEqual([a2])

    expect(await store.removeAssociation(t1.id, { associationId: a1.id })).toBe(true)
    expect(await store.removeAssociation(t1.id, { associationId: a1.id })).toBe(false)
    expect(
      await store.removeAssociation(t1.id, {
        source: 'piframe-opencourse',
        kind: 'course',
        reference: 'course-123'
      })
    ).toBe(true)
    expect((await store.getSnapshot()).tacticals[0]!.associations).toEqual([])
  })

  it('skips locked private tacticals in listAssociationsForSource without calling readPrivateText', async () => {
    const privacy = createMockPrivacyClient(vaultDir)
    const store = new OrganizerStore({ vaultPath: vaultDir, privacy: privacy.client })

    const pubT = await store.createTactical({ title: 'Public' })
    const privT = await store.createTactical({ title: 'Private', private: true })
    await store.addAssociation(pubT.id, {
      source: 'filesystem',
      kind: 'file',
      name: 'a.md',
      reference: 'a.md'
    })
    await store.addAssociation(privT.id, {
      source: 'filesystem',
      kind: 'file',
      name: 'a.md',
      reference: 'a.md'
    })

    privacy.readPrivateText.mockClear()
    privacy.setLocked(true)

    const matches = await store.listAssociationsForSource({
      source: 'filesystem',
      kind: 'file',
      reference: 'a.md'
    })
    expect(matches.map((m) => m.tacticalId)).toEqual([pubT.id])
    expect(privacy.readPrivateText).not.toHaveBeenCalled()
  })

  it('refuses to delete locked .pifenc purpose, goal, or tactical items and preserves their files on disk', async () => {
    const privacy = createMockPrivacyClient(vaultDir)
    const store = new OrganizerStore({ vaultPath: vaultDir, privacy: privacy.client })

    const p1 = await store.createPurpose({ title: 'Locked Purpose', private: true })
    const g1 = await store.createGoal({ purposeId: p1.id, title: 'Locked Goal', private: true })
    const t1 = await store.createTactical({
      strategicGoalId: g1.id,
      title: 'Locked Tactical',
      private: true
    })

    const purposePath = path.join(
      vaultDir,
      DATA_ROOT,
      'purposes',
      `Locked Purpose--${p1.id}.json.pifenc`
    )
    const goalPath = path.join(vaultDir, DATA_ROOT, 'goals', `Locked Goal--${g1.id}.json.pifenc`)
    const tacticalPath = path.join(
      vaultDir,
      DATA_ROOT,
      'tacticals',
      `Locked Tactical--${t1.id}.json.pifenc`
    )

    privacy.setLocked(true)

    await expect(store.deletePurpose(p1.id)).rejects.toThrow(/PIFRAME_FILE_LAYER_LOCKED/)
    await expect(store.deleteGoal(g1.id)).rejects.toThrow(/PIFRAME_FILE_LAYER_LOCKED/)
    await expect(store.deleteTactical(t1.id)).rejects.toThrow(/PIFRAME_FILE_LAYER_LOCKED/)

    expect(existsSync(purposePath)).toBe(true)
    expect(existsSync(goalPath)).toBe(true)
    expect(existsSync(tacticalPath)).toBe(true)

    // Also verify when no .pifenc goals exist, a locked .pifenc purpose is still protected
    privacy.setLocked(false)
    await store.deleteGoal(g1.id)
    const p2 = await store.createPurpose({ title: 'Solo Locked Purpose', private: true })
    const soloPurposePath = path.join(
      vaultDir,
      DATA_ROOT,
      'purposes',
      `Solo Locked Purpose--${p2.id}.json.pifenc`
    )
    privacy.setLocked(true)
    await expect(store.deletePurpose(p2.id)).rejects.toThrow(/PIFRAME_FILE_LAYER_LOCKED/)
    expect(existsSync(soloPurposePath)).toBe(true)
  })

  it('completes deleteGoal and deletePurpose cleanly without partial state when an unreadable .pifenc tactical exists while unlocked', async () => {
    const privacy = createMockPrivacyClient(vaultDir)
    const store = new OrganizerStore({ vaultPath: vaultDir, privacy: privacy.client })

    const p1 = await store.createPurpose({ title: 'Focus' })
    const g1 = await store.createGoal({ purposeId: p1.id, title: 'Goal One' })
    const g2 = await store.createGoal({ purposeId: p1.id, title: 'Goal Two' })
    const corruptT = await store.createTactical({
      strategicGoalId: g1.id,
      title: 'Corrupt Private Task',
      private: true
    })
    const healthyT1 = await store.createTactical({
      strategicGoalId: g1.id,
      title: 'Healthy Task One'
    })
    const healthyT2 = await store.createTactical({
      strategicGoalId: g2.id,
      title: 'Healthy Task Two'
    })

    const corruptTPath = path.join(
      vaultDir,
      DATA_ROOT,
      'tacticals',
      `Corrupt Private Task--${corruptT.id}.json.pifenc`
    )
    writeFileSync(corruptTPath, Buffer.from('not-a-valid-envelope', 'utf8'))

    // deleteGoal skips the corrupt .pifenc tactical, unlinks healthyT1, and removes g1
    await store.deleteGoal(g1.id)
    let snap = await store.getSnapshot()
    expect(snap.goals.map((g) => g.id)).toEqual([g2.id])
    expect(snap.tacticals.find((t) => t.id === healthyT1.id)?.strategicGoalId).toBeNull()
    expect(existsSync(corruptTPath)).toBe(true)

    // deletePurpose skips the corrupt .pifenc tactical, unlinks healthyT2, and removes g2 and p1
    await store.deletePurpose(p1.id)
    snap = await store.getSnapshot()
    expect(snap.purposes).toEqual([])
    expect(snap.goals).toEqual([])
    expect(snap.tacticals.find((t) => t.id === healthyT2.id)?.strategicGoalId).toBeNull()
    expect(existsSync(corruptTPath)).toBe(true)
  })

  it('aborts deleteGoal and deletePurpose before mutating disk when a corrupt plaintext tactical exists', async () => {
    const privacy = createMockPrivacyClient(vaultDir)
    const store = new OrganizerStore({ vaultPath: vaultDir, privacy: privacy.client })

    const p1 = await store.createPurpose({ title: 'Intact Purpose' })
    const g1 = await store.createGoal({ purposeId: p1.id, title: 'Intact Goal' })
    const t1 = await store.createTactical({ strategicGoalId: g1.id, title: 'Broken Json Task' })

    const brokenPath = path.join(
      vaultDir,
      DATA_ROOT,
      'tacticals',
      `Broken Json Task--${t1.id}.json`
    )
    writeFileSync(brokenPath, '{invalid json', 'utf8')

    await expect(store.deleteGoal(g1.id)).rejects.toThrow()
    expect(readdirSync(path.join(vaultDir, DATA_ROOT, 'goals'))).toHaveLength(1)

    await expect(store.deletePurpose(p1.id)).rejects.toThrow()
    expect(readdirSync(path.join(vaultDir, DATA_ROOT, 'goals'))).toHaveLength(1)
    expect(readdirSync(path.join(vaultDir, DATA_ROOT, 'purposes'))).toHaveLength(1)
  })

  it('preserves items and updates on-disk capitalization on case-only renames for plaintext and encrypted Purposes, Goals, and Tacticals', async () => {
    const privacy = createMockPrivacyClient(vaultDir)
    const store = new OrganizerStore({ vaultPath: vaultDir, privacy: privacy.client })

    // Plaintext items
    const pubP = await store.createPurpose({ title: 'Weekly Review', definition: 'Keep aligned' })
    const pubG = await store.createGoal({ purposeId: pubP.id, title: 'Weekly Review', result: 'Done' })
    const pubT = await store.createTactical({
      strategicGoalId: pubG.id,
      title: 'Weekly Review',
      objective: 'Review board'
    })

    // Encrypted items
    const privP = await store.createPurpose({
      title: 'Private Review',
      definition: 'Secret compass',
      private: true
    })
    const privG = await store.createGoal({
      purposeId: privP.id,
      title: 'Private Review',
      result: 'Secret goal',
      private: true
    })
    const privT = await store.createTactical({
      strategicGoalId: privG.id,
      title: 'Private Review',
      objective: 'Secret task',
      private: true
    })

    privacy.deletePrivateFile.mockClear()

    // Case-only renames across all 3 tiers (plaintext & encrypted)
    await store.updatePurpose(pubP.id, { title: 'Weekly review' })
    await store.updateGoal(pubG.id, { title: 'Weekly review' })
    await store.updateTactical(pubT.id, { title: 'Weekly review' })

    await store.updatePurpose(privP.id, { title: 'Private review' })
    await store.updateGoal(privG.id, { title: 'Private review' })
    await store.updateTactical(privT.id, { title: 'Private review' })

    // On-disk files must all still exist with the exact updated capitalization
    expect(readdirSync(path.join(vaultDir, DATA_ROOT, 'purposes')).sort()).toEqual(
      [`Private review--${privP.id}.json.pifenc`, `Weekly review--${pubP.id}.json`].sort()
    )
    expect(readdirSync(path.join(vaultDir, DATA_ROOT, 'goals')).sort()).toEqual(
      [`Private review--${privG.id}.json.pifenc`, `Weekly review--${pubG.id}.json`].sort()
    )
    expect(readdirSync(path.join(vaultDir, DATA_ROOT, 'tacticals')).sort()).toEqual(
      [`Private review--${privT.id}.json.pifenc`, `Weekly review--${pubT.id}.json`].sort()
    )

    // Snapshot must return all 6 items with updated titles & intact definitions/objectives
    const snap = await store.getSnapshot()
    expect(snap.purposes.find((p) => p.id === pubP.id)).toMatchObject({
      title: 'Weekly review',
      definition: 'Keep aligned',
      private: false
    })
    expect(snap.goals.find((g) => g.id === pubG.id)).toMatchObject({
      title: 'Weekly review',
      result: 'Done',
      private: false
    })
    expect(snap.tacticals.find((t) => t.id === pubT.id)).toMatchObject({
      title: 'Weekly review',
      objective: 'Review board',
      private: false
    })
    expect(snap.purposes.find((p) => p.id === privP.id)).toMatchObject({
      title: 'Private review',
      definition: 'Secret compass',
      private: true
    })
    expect(snap.goals.find((g) => g.id === privG.id)).toMatchObject({
      title: 'Private review',
      result: 'Secret goal',
      private: true
    })
    expect(snap.tacticals.find((t) => t.id === privT.id)).toMatchObject({
      title: 'Private review',
      objective: 'Secret task',
      private: true
    })
  })

  it('rejects mismatched or traversal entity IDs stored in JSON and enforces canonical containment against symlinks', async () => {
    const privacy = createMockPrivacyClient(vaultDir)
    const store = new OrganizerStore({ vaultPath: vaultDir, privacy: privacy.client })

    // 1. Tampered JSON with path-traversal ID inside a valid filename must be rejected without writing outside storage
    const tacticalsDir = path.join(vaultDir, DATA_ROOT, 'tacticals')
    mkdirSync(tacticalsDir, { recursive: true })
    const now = new Date().toISOString()
    writeFileSync(
      path.join(tacticalsDir, 'Safe--legit-id.json'),
      JSON.stringify({
        id: '../../../escaped-file',
        strategicGoalId: null,
        title: 'Safe',
        objective: 'Tampered',
        result: '',
        targetDate: null,
        state: 'requires_action',
        associations: [],
        journal: [],
        private: false,
        createdAt: now,
        updatedAt: now
      }),
      'utf8'
    )

    await expect(store.updateTactical('legit-id', { title: 'Renamed' })).rejects.toThrow(
      /ID mismatch/i
    )
    expect(existsSync(path.join(vaultDir, 'Renamed--..'))).toBe(false)
    rmSync(path.join(tacticalsDir, 'Safe--legit-id.json'))

    // 2. File symlink pointing to another file inside the vault is ignored & cannot be read or modified
    const notesDir = path.join(vaultDir, 'notes')
    mkdirSync(notesDir, { recursive: true })
    const outsideFile = path.join(notesDir, 'secret.json')
    writeFileSync(
      outsideFile,
      JSON.stringify({
        id: 'sym-1',
        strategicGoalId: null,
        title: 'Outside',
        objective: 'Do not read',
        result: '',
        targetDate: null,
        state: 'requires_action',
        associations: [],
        journal: [],
        private: false,
        createdAt: now,
        updatedAt: now
      }),
      'utf8'
    )
    symlinkSync(outsideFile, path.join(tacticalsDir, 'Outside--sym-1.json'))
    const snapWithFileSymlink = await store.getSnapshot()
    expect(snapWithFileSymlink.tacticals).toEqual([])
    await expect(store.updateTactical('sym-1', { title: 'Hijacked' })).rejects.toThrow(/not found/i)
    expect(JSON.parse(readFileSync(outsideFile, 'utf8')).title).toBe('Outside')

    // 3. Symlinked collection directory pointing to another vault folder is rejected on read and write
    rmSync(tacticalsDir, { recursive: true, force: true })
    symlinkSync(notesDir, tacticalsDir)
    await expect(store.getSnapshot()).rejects.toThrow(/symlink/i)
    await expect(store.createTactical({ title: 'Should Fail' })).rejects.toThrow(/symlink/i)
    expect(readdirSync(notesDir)).toEqual(['secret.json'])
  })

  it('serializes concurrent journal, association, update, and privacy mutations without losing updates', async () => {
    const privacy = createMockPrivacyClient(vaultDir)
    const baseRead = privacy.client.readPrivateText
    const baseWrite = privacy.client.writePrivateText
    // Introduce async latency in privacy reads/writes so unserialized callers would interleave.
    privacy.client.readPrivateText = vi.fn(async (relPath: string) => {
      await new Promise((r) => setTimeout(r, 15))
      return baseRead(relPath)
    })
    privacy.client.writePrivateText = vi.fn(async (relPath: string, content: string) => {
      await new Promise((r) => setTimeout(r, 10))
      return baseWrite(relPath, content)
    })

    const store = new OrganizerStore({ vaultPath: vaultDir, privacy: privacy.client })

    // Plaintext concurrent journal additions
    const pubT = await store.createTactical({ title: 'Plaintext Task' })
    await Promise.all([
      store.addJournalEntry('tactical', pubT.id, 'First entry'),
      store.addJournalEntry('tactical', pubT.id, 'Second entry'),
      store.addAssociation(pubT.id, {
        source: 'filesystem',
        kind: 'file',
        name: 'a.md',
        reference: 'a.md'
      }),
      store.addAssociation(pubT.id, {
        source: 'filesystem',
        kind: 'file',
        name: 'b.md',
        reference: 'b.md'
      }),
      store.updateTactical(pubT.id, { objective: 'Updated objective' })
    ])

    // Encrypted concurrent journal additions + property update + privacy transition
    const privT = await store.createTactical({ title: 'Encrypted Task', private: true })
    await Promise.all([
      store.addJournalEntry('tactical', privT.id, 'Private entry 1'),
      store.addJournalEntry('tactical', privT.id, 'Private entry 2'),
      store.updateTactical(privT.id, { result: 'Verified outcome' }),
      store.setTacticalPrivate(privT.id, false)
    ])

    const snap = await store.getSnapshot()
    const loadedPub = snap.tacticals.find((t) => t.id === pubT.id)!
    expect(loadedPub.journal.map((j) => j.text)).toEqual(['First entry', 'Second entry'])
    expect(loadedPub.associations.map((a) => a.reference)).toEqual(['a.md', 'b.md'])
    expect(loadedPub.objective).toBe('Updated objective')

    const loadedPriv = snap.tacticals.find((t) => t.id === privT.id)!
    expect(loadedPriv.journal.map((j) => j.text)).toEqual(['Private entry 1', 'Private entry 2'])
    expect(loadedPriv.result).toBe('Verified outcome')
    expect(loadedPriv.private).toBe(false)
  })

  it('detects conflicting external disk modifications via both mid-flight hash check and expectedUpdatedAt', async () => {
    const privacy = createMockPrivacyClient(vaultDir)
    const store = new OrganizerStore({ vaultPath: vaultDir, privacy: privacy.client })

    // 1. Stale expectedUpdatedAt detects external edit between read and write
    const t1 = await store.createTactical({ title: 'Shared Task', objective: 'v1' })
    const t1Path = path.join(vaultDir, DATA_ROOT, 'tacticals', `Shared Task--${t1.id}.json`)
    const externalCopy = JSON.parse(readFileSync(t1Path, 'utf8')) as Record<string, unknown>
    externalCopy.objective = 'Edited externally by another process'
    externalCopy.updatedAt = '2099-01-01T00:00:00.000Z'
    writeFileSync(t1Path, JSON.stringify(externalCopy, null, 2), 'utf8')

    await expect(
      store.updateTactical(t1.id, {
        objective: 'Stale UI edit',
        expectedUpdatedAt: t1.updatedAt
      })
    ).rejects.toThrow(OrganizerConflictError)
    expect(JSON.parse(readFileSync(t1Path, 'utf8')).objective).toBe(
      'Edited externally by another process'
    )

    // 2. External modification occurring during an async private read aborts before overwriting
    const privT = await store.createTactical({ title: 'Race Task', private: true })
    const privFile = path.join(
      vaultDir,
      DATA_ROOT,
      'tacticals',
      `Race Task--${privT.id}.json.pifenc`
    )
    const origReadPrivate = privacy.client.readPrivateText
    privacy.client.readPrivateText = vi.fn(async (relPath: string) => {
      const content = await origReadPrivate(relPath)
      // Simulate another process overwriting the .pifenc file mid-flight
      const externalPayload = JSON.parse(content) as Record<string, unknown>
      externalPayload.objective = 'External concurrent write'
      writeFileSync(
        privFile,
        JSON.stringify({
          sealed: true,
          body: Buffer.from(JSON.stringify(externalPayload), 'utf8').toString('base64')
        }),
        'utf8'
      )
      return content
    })

    await expect(
      store.addJournalEntry('tactical', privT.id, 'Should conflict')
    ).rejects.toThrow(OrganizerConflictError)

    // Restore normal read and confirm external concurrent write was preserved intact
    privacy.client.readPrivateText = origReadPrivate
    const snap = await store.getSnapshot()
    const reloaded = snap.tacticals.find((t) => t.id === privT.id)!
    expect(reloaded.objective).toBe('External concurrent write')
    expect(reloaded.journal).toEqual([])
  })

  it('allows creating, persisting, linking, and unlinking orphaned Strategic Goals without a Purpose', async () => {
    const privacy = createMockPrivacyClient(vaultDir)
    const store = new OrganizerStore({ vaultPath: vaultDir, privacy: privacy.client })

    // Create Strategic Goal with no Purpose at all
    const orphanGoal = await store.createGoal({ title: 'Standalone Strategic Goal' })
    expect(orphanGoal.purposeId).toBeNull()

    // Create a Tactical Goal under the orphaned Strategic Goal
    const tactical = await store.createTactical({
      strategicGoalId: orphanGoal.id,
      title: 'Step 1'
    })
    expect(tactical.strategicGoalId).toBe(orphanGoal.id)

    let snap = await store.getSnapshot()
    expect(snap.purposes).toEqual([])
    expect(snap.goals).toHaveLength(1)
    expect(snap.goals[0]!.purposeId).toBeNull()

    // Optionally link to a Purpose later, then unlink back to orphaned
    const purpose = await store.createPurpose({ title: 'Later Purpose' })
    const linked = await store.updateGoal(orphanGoal.id, { purposeId: purpose.id })
    expect(linked.purposeId).toBe(purpose.id)

    const unlinked = await store.updateGoal(orphanGoal.id, { purposeId: null })
    expect(unlinked.purposeId).toBeNull()

    snap = await store.getSnapshot()
    expect(snap.goals.find((g) => g.id === orphanGoal.id)?.purposeId).toBeNull()
  })

  it('archives Purposes, Strategic Goals, and Tactical Goals independently without cascading and normalizes legacy JSON without status', async () => {
    const privacy = createMockPrivacyClient(vaultDir)
    const store = new OrganizerStore({ vaultPath: vaultDir, privacy: privacy.client })

    const p = await store.createPurpose({ title: 'Craft' })
    const g = await store.createGoal({ purposeId: p.id, title: 'Ship v2' })
    const t = await store.createTactical({ strategicGoalId: g.id, title: 'Write tests' })

    expect(p.status).toBe('active')
    expect(g.status).toBe('active')
    expect(t.status).toBe('active')

    // Archive Purpose -> Goal and Tactical remain active (non-cascading)
    const archivedP = await store.updatePurpose(p.id, { status: 'archived' })
    expect(archivedP.status).toBe('archived')
    let snap = await store.getSnapshot()
    expect(snap.purposes.find((item) => item.id === p.id)?.status).toBe('archived')
    expect(snap.goals.find((item) => item.id === g.id)?.status).toBe('active')
    expect(snap.tacticals.find((item) => item.id === t.id)?.status).toBe('active')

    // Archive Goal -> Tactical remains active (non-cascading)
    await store.updateGoal(g.id, { status: 'archived' })
    snap = await store.getSnapshot()
    expect(snap.goals.find((item) => item.id === g.id)?.status).toBe('archived')
    expect(snap.tacticals.find((item) => item.id === t.id)?.status).toBe('active')

    // Archive Tactical independently -> preserves state
    const archivedT = await store.updateTactical(t.id, { status: 'archived' })
    expect(archivedT.status).toBe('archived')
    expect(archivedT.state).toBe('requires_action')

    // Unarchive Tactical -> Purpose and Goal remain archived
    await store.updateTactical(t.id, { status: 'active' })
    snap = await store.getSnapshot()
    expect(snap.purposes.find((item) => item.id === p.id)?.status).toBe('archived')
    expect(snap.goals.find((item) => item.id === g.id)?.status).toBe('archived')
    expect(snap.tacticals.find((item) => item.id === t.id)?.status).toBe('active')

    // Legacy JSON without `status` normalizes to `'active'`
    const purposesDir = path.join(vaultDir, DATA_ROOT, 'purposes')
    const now = new Date().toISOString()
    writeFileSync(
      path.join(purposesDir, 'Legacy Purpose--p-legacy.json'),
      JSON.stringify({
        id: 'p-legacy',
        title: 'Legacy Purpose',
        definition: '',
        journal: [],
        private: false,
        createdAt: now,
        updatedAt: now
      }),
      'utf8'
    )
    snap = await store.getSnapshot()
    expect(snap.purposes.find((item) => item.id === 'p-legacy')?.status).toBe('active')
  })

  it('logs every non-private UI action to activity.jsonl with actor="user" and never logs private items', async () => {
    const privacy = createMockPrivacyClient(vaultDir)
    const store = new OrganizerStore({ vaultPath: vaultDir, privacy: privacy.client })

    // Reading log before writes returns empty without creating files
    expect(store.getActivityLog()).toEqual([])
    const logPath = path.join(vaultDir, DATA_ROOT, 'activity.jsonl')
    expect(existsSync(logPath)).toBe(false)

    // Non-private lifecycle covering all action kinds
    const p = await store.createPurpose({ title: 'Craft' })
    await store.updatePurpose(p.id, { status: 'archived' })
    await store.updatePurpose(p.id, { status: 'active' })

    const g = await store.createGoal({ purposeId: p.id, title: 'Ship v2' })
    await store.updateGoal(g.id, { targetDate: '2027-01-15' })
    await store.updateGoal(g.id, { targetDate: '2027-02-01' })
    await store.updateGoal(g.id, { targetDate: null })
    await store.updateGoal(g.id, { purposeId: null, definition: 'Updated def' })

    const t = await store.createTactical({ strategicGoalId: g.id, title: 'Build log' })
    await store.updateTactical(t.id, { state: 'waiting' })
    const j = await store.addJournalEntry('tactical', t.id, 'First note')
    await store.updateJournalEntry('tactical', t.id, j.id, 'Revised note')
    await store.deleteJournalEntry('tactical', t.id, j.id)
    const a = await store.addAssociation(t.id, {
      source: 'filesystem',
      kind: 'file',
      name: 'spec.md',
      reference: 'notes/spec.md'
    })
    await store.removeAssociation(t.id, { associationId: a.id })
    await store.deleteTactical(t.id)
    await store.deleteGoal(g.id)
    await store.deletePurpose(p.id)

    const entries = store.getActivityLog()
    expect(existsSync(logPath)).toBe(true)
    expect(entries.every((e) => e.actor === 'user')).toBe(true)

    const actions = entries.map((e) => e.action)
    expect(actions).toEqual([
      'created',
      'archived',
      'unarchived',
      'created',
      'target_date_added',
      'target_date_changed',
      'target_date_removed',
      'reparented',
      'updated',
      'created',
      'state_changed',
      'journal_added',
      'journal_updated',
      'journal_deleted',
      'association_added',
      'association_removed',
      'deleted',
      'deleted',
      'deleted'
    ])

    // Verify private items produce ZERO activity.jsonl entries
    const countBeforePrivate = store.getActivityLog().length
    const privT = await store.createTactical({ title: 'Secret Task', private: true })
    await store.updateTactical(privT.id, {
      state: 'done',
      targetDate: '2027-03-01',
      status: 'archived',
      objective: 'Top secret text'
    })
    const privJ = await store.addJournalEntry('tactical', privT.id, 'Secret journal')
    await store.updateJournalEntry('tactical', privT.id, privJ.id, 'Secret edited')
    await store.deleteJournalEntry('tactical', privT.id, privJ.id)
    const privA = await store.addAssociation(privT.id, {
      source: 'filesystem',
      kind: 'file',
      name: 'secret.md',
      reference: 'secret.md'
    })
    await store.removeAssociation(privT.id, { associationId: privA.id })
    await store.deleteTactical(privT.id)

    expect(store.getActivityLog().length).toBe(countBeforePrivate)
    const rawLog = readFileSync(logPath, 'utf8')
    expect(rawLog).not.toContain('Secret Task')
    expect(rawLog).not.toContain('Top secret text')
    expect(rawLog).not.toContain('Secret journal')
    expect(rawLog).not.toContain('secret.md')
  })

  it('supports action_planned state and CRUD for tactical actions with validation, legacy normalization, and privacy isolation', async () => {
    const privacy = createMockPrivacyClient(vaultDir)
    const store = new OrganizerStore({ vaultPath: vaultDir, privacy: privacy.client })

    // 1. Create and transition tactical to action_planned
    const tactical = await store.createTactical({
      title: 'Renew passport',
      state: 'action_planned'
    })
    expect(tactical.state).toBe('action_planned')
    expect(tactical.actions).toEqual([])

    // 2. Add undated, date-only, and datetime actions (does NOT auto-change tactical state)
    const aUndated = await store.addAction(tactical.id, {
      label: 'Find old passport'
    })
    expect(aUndated.label).toBe('Find old passport')
    expect(aUndated.dueAt).toBeNull()
    expect(aUndated.status).toBe('planned')

    const aDate = await store.addAction(tactical.id, {
      label: 'Take photos',
      dueAt: '2027-02-10',
      status: 'planned'
    })
    expect(aDate.dueAt).toBe('2027-02-10')

    const aDateTime = await store.addAction(tactical.id, {
      label: 'Consulate appointment',
      dueAt: '2027-02-15T09:30',
      status: 'done'
    })
    expect(aDateTime.dueAt).toBe('2027-02-15T09:30')
    expect(aDateTime.status).toBe('done')

    // 3. Update label, dueAt (including clearing to null), and status
    const updated = await store.updateAction(tactical.id, aDate.id, {
      label: 'Take passport photos',
      dueAt: '2027-02-11T14:00',
      status: 'cancelled'
    })
    expect(updated.label).toBe('Take passport photos')
    expect(updated.dueAt).toBe('2027-02-11T14:00')
    expect(updated.status).toBe('cancelled')

    const clearedDate = await store.updateAction(tactical.id, aDate.id, {
      dueAt: null,
      status: 'planned'
    })
    expect(clearedDate.dueAt).toBeNull()
    expect(clearedDate.status).toBe('planned')

    // 4. Delete an action
    expect(await store.deleteAction(tactical.id, aUndated.id)).toBe(true)
    expect(await store.deleteAction(tactical.id, 'nonexistent-action')).toBe(false)

    // Verify tactical state was never auto-changed
    const snap = await store.getSnapshot()
    const reloaded = snap.tacticals.find((t) => t.id === tactical.id)!
    expect(reloaded.state).toBe('action_planned')
    expect(reloaded.actions.map((a) => a.id)).toEqual([aDate.id, aDateTime.id])

    // Verify activity log recorded action_added, action_updated, action_deleted
    const logActions = store.getActivityLog().map((e) => e.action)
    expect(logActions).toEqual([
      'created',
      'action_added',
      'action_added',
      'action_added',
      'action_updated',
      'action_updated',
      'action_deleted'
    ])

    // 5. Validation rejects empty labels, invalid status, impossible dates, bad times, and bare times
    await expect(store.addAction(tactical.id, { label: '   ' })).rejects.toThrow()
    await expect(
      store.addAction(tactical.id, { label: 'Bad status', status: 'invalid' as never })
    ).rejects.toThrow()
    await expect(
      store.addAction(tactical.id, { label: 'Impossible date', dueAt: '2026-02-30' })
    ).rejects.toThrow()
    await expect(
      store.addAction(tactical.id, { label: 'Bad hour', dueAt: '2026-12-29T25:00' })
    ).rejects.toThrow()
    await expect(
      store.addAction(tactical.id, { label: 'Bare time', dueAt: '14:30' })
    ).rejects.toThrow()
    await expect(
      store.updateAction(tactical.id, aDate.id, { dueAt: '2026-02-30' })
    ).rejects.toThrow()

    // 6. Legacy tactical JSON on disk without `actions` normalizes to `[]` and allows adding actions
    const tacticalsDir = path.join(vaultDir, DATA_ROOT, 'tacticals')
    const now = new Date().toISOString()
    writeFileSync(
      path.join(tacticalsDir, 'Legacy Task--t-legacy-no-actions.json'),
      JSON.stringify({
        id: 't-legacy-no-actions',
        strategicGoalId: null,
        title: 'Legacy Task',
        objective: '',
        result: '',
        targetDate: null,
        state: 'requires_action',
        status: 'active',
        associations: [],
        journal: [],
        private: false,
        createdAt: now,
        updatedAt: now
      }),
      'utf8'
    )
    const legacySnap = await store.getSnapshot()
    expect(legacySnap.tacticals.find((t) => t.id === 't-legacy-no-actions')?.actions).toEqual([])
    const addedToLegacy = await store.addAction('t-legacy-no-actions', {
      label: 'First action on legacy card'
    })
    expect(addedToLegacy.label).toBe('First action on legacy card')

    // 7. Private tactical actions stay encrypted and never log to activity.jsonl
    const countBeforePrivate = store.getActivityLog().length
    const privT = await store.createTactical({
      title: 'Private Planned Task',
      state: 'action_planned',
      private: true
    })
    const privAction = await store.addAction(privT.id, {
      label: 'Secret appointment',
      dueAt: '2027-03-01T10:00'
    })
    await store.updateAction(privT.id, privAction.id, { status: 'done' })
    await store.deleteAction(privT.id, privAction.id)

    expect(store.getActivityLog().length).toBe(countBeforePrivate)
    const logPath = path.join(vaultDir, DATA_ROOT, 'activity.jsonl')
    expect(readFileSync(logPath, 'utf8')).not.toContain('Secret appointment')
  })
})
