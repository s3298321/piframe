import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  OrganizerStore,
  parseEntityFilename,
  sanitizeFilenameTitle
} from '../src/main/store'
import type { ExtensionBackendFileLayerApi, VaultFileLayerStatus } from '../src/shared/types'

const DATA_ROOT = path.join('.pi', 'piframe-extension-data', 'piframe-organizer')

function createMockFileLayer(initial?: Partial<VaultFileLayerStatus>) {
  const status: VaultFileLayerStatus = {
    registered: true,
    extensionId: 'piframe-private',
    label: 'Private Files',
    initialized: true,
    locked: false,
    promptEntryUrl: 'piframe-ext://piframe-private/prompt.mjs',
    protectedFileCount: 0,
    ...initial
  }
  const listeners = new Set<(s: VaultFileLayerStatus) => void>()

  const encryptPayload = vi.fn((plaintext: Uint8Array, aad: string): Uint8Array => {
    if (!status.registered) throw new Error('No file layer registered')
    if (!status.initialized || status.locked) {
      throw new Error('PIFRAME_FILE_LAYER_LOCKED: Vault is locked')
    }
    const body = Buffer.from(plaintext).toString('base64')
    return Buffer.from(JSON.stringify({ sealed: true, aad, body }), 'utf8')
  })

  const decryptPayload = vi.fn((envelope: Uint8Array, aad: string): Uint8Array => {
    if (!status.registered) throw new Error('No file layer registered')
    if (!status.initialized || status.locked) {
      throw new Error('PIFRAME_FILE_LAYER_LOCKED: Vault is locked')
    }
    const parsed = JSON.parse(Buffer.from(envelope).toString('utf8')) as {
      sealed?: boolean
      aad?: string
      body?: string
    }
    if (!parsed.sealed || parsed.aad !== aad || typeof parsed.body !== 'string') {
      throw new Error('Invalid envelope or AAD mismatch')
    }
    return new Uint8Array(Buffer.from(parsed.body, 'base64'))
  })

  const lock = vi.fn(() => {
    status.locked = true
    for (const cb of listeners) cb({ ...status })
  })

  const api: ExtensionBackendFileLayerApi = {
    getStatus: () => ({ ...status }),
    onStatusChanged: (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    encryptPayload,
    decryptPayload,
    lock
  }

  return {
    api,
    status,
    encryptPayload,
    decryptPayload,
    lock,
    setLocked(next: boolean) {
      status.locked = next
      for (const cb of listeners) cb({ ...status })
    },
    setRegistered(next: boolean) {
      status.registered = next
      for (const cb of listeners) cb({ ...status })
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

  it('writes entities lazily under .pi/piframe-extension-data/piframe-organizer with <safe-title>--<id>.json and renames atomically on title edit', () => {
    const fileLayer = createMockFileLayer()
    const store = new OrganizerStore({ vaultPath: vaultDir, fileLayer: fileLayer.api })
    const rootDir = path.join(vaultDir, DATA_ROOT)

    // Reading before any write must not create directories
    expect(store.getSnapshot()).toEqual({
      purposes: [],
      goals: [],
      tacticals: [],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    })
    expect(existsSync(rootDir)).toBe(false)

    const p1 = store.createPurpose({ title: 'Q1/Q2: ..Ship v2.0?', definition: 'First' })
    const p2 = store.createPurpose({ title: 'Q1/Q2: ..Ship v2.0?', definition: 'Second' })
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

    const updated = store.updatePurpose(p1.id, { title: 'Ship v3.0' })
    expect(updated.title).toBe('Ship v3.0')

    const afterFiles = readdirSync(purposesDir)
    expect(afterFiles).toHaveLength(2)
    expect(afterFiles).not.toContain(oldP1File)
    expect(afterFiles).toContain(`Ship v3.0--${p1.id}.json`)
  })

  it('keeps privacy strictly independent per item (no cascading) and exposes locked parent names from .pifenc filenames without reading contents', () => {
    const fileLayer = createMockFileLayer()
    const store = new OrganizerStore({ vaultPath: vaultDir, fileLayer: fileLayer.api })

    const p1 = store.createPurpose({ title: 'Personal North Star', definition: 'Secret purpose' })
    const g1 = store.createGoal({ purposeId: p1.id, title: 'Confidential Goal', result: 'Done' })
    const t1 = store.createTactical({
      strategicGoalId: g1.id,
      title: 'Public Deliverable',
      objective: 'Visible task'
    })

    // Mark only P1 private -> G1 and T1 remain plaintext .json
    const privP1 = store.setPurposePrivate(p1.id, true)
    expect(privP1.private).toBe(true)
    expect(fileLayer.encryptPayload).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      `piframe-organizer:v1:purposes/${p1.id}`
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
    store.setGoalPrivate(g1.id, true)
    expect(fileLayer.encryptPayload).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      `piframe-organizer:v1:goals/${g1.id}`
    )
    expect(readdirSync(goalsDir)).toEqual([`Confidential Goal--${g1.id}.json.pifenc`])
    expect(readdirSync(tacticalsDir)).toEqual([`Public Deliverable--${t1.id}.json`])

    // Lock vault and clear decrypt spy
    fileLayer.decryptPayload.mockClear()
    fileLayer.setLocked(true)

    const lockedSnap = store.getSnapshot()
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
    expect(fileLayer.decryptPayload).not.toHaveBeenCalled()

    // Even when fileLayer is completely unregistered, .pifenc files stay untouched & readable by filename only
    fileLayer.setRegistered(false)
    const unregisteredSnap = store.getSnapshot()
    expect(unregisteredSnap.lockedPrivateCount).toBe(2)
    expect(unregisteredSnap.lockedNameById.purposes[p1.id]).toBe('Personal North Star')
    expect(fileLayer.decryptPayload).not.toHaveBeenCalled()

    // Unlock and decrypt ONLY P1 -> G1 stays encrypted
    fileLayer.setRegistered(true)
    fileLayer.setLocked(false)
    const pubP1 = store.setPurposePrivate(p1.id, false)
    expect(pubP1.private).toBe(false)
    expect(readdirSync(purposesDir)).toEqual([`Personal North Star--${p1.id}.json`])
    expect(readdirSync(goalsDir)).toEqual([`Confidential Goal--${g1.id}.json.pifenc`])
  })

  it('unlinks tacticals to standalone on Goal delete (including reconciling private tacticals on unlock) and blocks Purpose delete while locked if .pifenc goals exist', () => {
    const fileLayer = createMockFileLayer()
    const store = new OrganizerStore({ vaultPath: vaultDir, fileLayer: fileLayer.api })

    const p1 = store.createPurpose({ title: 'Career' })
    const g1 = store.createGoal({ purposeId: p1.id, title: 'Ship Release' })
    const t1 = store.createTactical({
      strategicGoalId: g1.id,
      title: 'Private Task',
      private: true
    })

    // Lock vault -> deleting non-private G1 succeeds without reading private T1
    fileLayer.decryptPayload.mockClear()
    fileLayer.setLocked(true)
    store.deleteGoal(g1.id)
    expect(fileLayer.decryptPayload).not.toHaveBeenCalled()

    // Unlock vault -> getSnapshot reconciles T1.strategicGoalId to null and persists it
    fileLayer.setLocked(false)
    const afterReconcile = store.getSnapshot()
    const reconciledT1 = afterReconcile.tacticals.find((t) => t.id === t1.id)
    expect(reconciledT1?.strategicGoalId).toBeNull()

    // Fresh store instance confirms reconciliation was persisted to disk
    const freshStore = new OrganizerStore({ vaultPath: vaultDir, fileLayer: fileLayer.api })
    expect(freshStore.getSnapshot().tacticals.find((t) => t.id === t1.id)?.strategicGoalId).toBeNull()

    // Create private Goal G2 under P1 and a plaintext Tactical T2 under G2
    const g2 = store.createGoal({ purposeId: p1.id, title: 'Secret Strategy', private: true })
    const t2 = store.createTactical({ strategicGoalId: g2.id, title: 'Follow-up' })

    // While locked, deleting P1 is blocked because a .pifenc goal exists
    fileLayer.setLocked(true)
    expect(store.getSnapshot().tacticals.find((t) => t.id === t2.id)?.strategicGoalId).toBe(g2.id)
    expect(() => store.deletePurpose(p1.id)).toThrow(/unlock/i)
    expect(readdirSync(path.join(vaultDir, DATA_ROOT, 'purposes'))).toHaveLength(1)
    expect(readdirSync(path.join(vaultDir, DATA_ROOT, 'goals'))).toHaveLength(1)

    // Unlock vault -> deletePurpose deletes P1 & G2 and unlinks T2 to standalone
    fileLayer.setLocked(false)
    store.deletePurpose(p1.id)
    const finalSnap = store.getSnapshot()
    expect(finalSnap.purposes).toEqual([])
    expect(finalSnap.goals).toEqual([])
    expect(finalSnap.tacticals.find((t) => t.id === t2.id)?.strategicGoalId).toBeNull()
  })

  it('does not unlink a tactical referencing an existing .pifenc goal filename and avoids stale writes on corrupt files', () => {
    const fileLayer = createMockFileLayer()
    const store = new OrganizerStore({ vaultPath: vaultDir, fileLayer: fileLayer.api })

    const p1 = store.createPurpose({ title: 'Learning' })
    const g1 = store.createGoal({ purposeId: p1.id, title: 'Private Goal', private: true })
    const t1 = store.createTactical({ strategicGoalId: g1.id, title: 'Study Chapter 1' })

    // Manually corrupt the .pifenc bytes; filename still declares g1.id
    const goalFile = path.join(vaultDir, DATA_ROOT, 'goals', `Private Goal--${g1.id}.json.pifenc`)
    writeFileSync(goalFile, Buffer.from('corrupt-bytes', 'utf8'))

    const snap = store.getSnapshot()
    expect(snap.lockedNameById.goals[g1.id]).toBe('Private Goal')
    expect(snap.tacticals.find((t) => t.id === t1.id)?.strategicGoalId).toBe(g1.id)
  })

  it('appends, edits, and deletes journal entries preserving oldest-to-newest chronological order, and deduplicates associations', () => {
    const fileLayer = createMockFileLayer()
    const store = new OrganizerStore({ vaultPath: vaultDir, fileLayer: fileLayer.api })

    const t1 = store.createTactical({ title: 'Finish Lab' })

    const e1 = store.addJournalEntry('tactical', t1.id, 'Started reading spec')
    const e2 = store.addJournalEntry('tactical', t1.id, 'Implemented core helper')

    let loaded = store.getSnapshot().tacticals[0]!
    expect(loaded.journal.map((e) => e.id)).toEqual([e1.id, e2.id])
    expect(loaded.journal[0]!.text).toBe('Started reading spec')
    expect(loaded.journal[0]!.updatedAt).toBeUndefined()

    const edited = store.updateJournalEntry('tactical', t1.id, e1.id, 'Read full spec')
    expect(edited.text).toBe('Read full spec')
    expect(edited.updatedAt).toBeTruthy()

    loaded = store.getSnapshot().tacticals[0]!
    expect(loaded.journal.map((e) => e.id)).toEqual([e1.id, e2.id])
    expect(loaded.journal[0]!.text).toBe('Read full spec')

    store.deleteJournalEntry('tactical', t1.id, e1.id)
    loaded = store.getSnapshot().tacticals[0]!
    expect(loaded.journal.map((e) => e.id)).toEqual([e2.id])

    // Association deduplication by (source, kind, reference)
    const a1 = store.addAssociation(t1.id, {
      source: 'filesystem',
      kind: 'file',
      name: 'notes.md',
      reference: 'notes/notes.md'
    })
    const a1Dup = store.addAssociation(t1.id, {
      source: 'filesystem',
      kind: 'file',
      name: 'notes renamed display',
      reference: 'notes/notes.md'
    })
    expect(a1Dup).toEqual(a1)
    expect(store.getSnapshot().tacticals[0]!.associations).toHaveLength(1)

    const a2 = store.addAssociation(t1.id, {
      source: 'piframe-opencourse',
      kind: 'course',
      name: 'Systems 101',
      reference: 'course-123'
    })
    expect(a2.id).not.toBe(a1.id)

    const matches = store.listAssociationsForSource({
      source: 'piframe-opencourse',
      kind: 'course',
      reference: 'course-123'
    })
    expect(matches).toHaveLength(1)
    expect(matches[0]!.tacticalId).toBe(t1.id)
    expect(matches[0]!.associations).toEqual([a2])

    expect(store.removeAssociation(t1.id, { associationId: a1.id })).toBe(true)
    expect(store.removeAssociation(t1.id, { associationId: a1.id })).toBe(false)
    expect(
      store.removeAssociation(t1.id, {
        source: 'piframe-opencourse',
        kind: 'course',
        reference: 'course-123'
      })
    ).toBe(true)
    expect(store.getSnapshot().tacticals[0]!.associations).toEqual([])
  })

  it('skips locked private tacticals in listAssociationsForSource without calling decryptPayload', () => {
    const fileLayer = createMockFileLayer()
    const store = new OrganizerStore({ vaultPath: vaultDir, fileLayer: fileLayer.api })

    const pubT = store.createTactical({ title: 'Public' })
    const privT = store.createTactical({ title: 'Private', private: true })
    store.addAssociation(pubT.id, {
      source: 'filesystem',
      kind: 'file',
      name: 'a.md',
      reference: 'a.md'
    })
    store.addAssociation(privT.id, {
      source: 'filesystem',
      kind: 'file',
      name: 'a.md',
      reference: 'a.md'
    })

    fileLayer.decryptPayload.mockClear()
    fileLayer.setLocked(true)

    const matches = store.listAssociationsForSource({
      source: 'filesystem',
      kind: 'file',
      reference: 'a.md'
    })
    expect(matches.map((m) => m.tacticalId)).toEqual([pubT.id])
    expect(fileLayer.decryptPayload).not.toHaveBeenCalled()
  })

  it('refuses to delete locked .pifenc purpose, goal, or tactical items and preserves their files on disk', () => {
    const fileLayer = createMockFileLayer()
    const store = new OrganizerStore({ vaultPath: vaultDir, fileLayer: fileLayer.api })

    const p1 = store.createPurpose({ title: 'Locked Purpose', private: true })
    const g1 = store.createGoal({ purposeId: p1.id, title: 'Locked Goal', private: true })
    const t1 = store.createTactical({ strategicGoalId: g1.id, title: 'Locked Tactical', private: true })

    const purposePath = path.join(vaultDir, DATA_ROOT, 'purposes', `Locked Purpose--${p1.id}.json.pifenc`)
    const goalPath = path.join(vaultDir, DATA_ROOT, 'goals', `Locked Goal--${g1.id}.json.pifenc`)
    const tacticalPath = path.join(vaultDir, DATA_ROOT, 'tacticals', `Locked Tactical--${t1.id}.json.pifenc`)

    fileLayer.setLocked(true)

    expect(() => store.deletePurpose(p1.id)).toThrow(/PIFRAME_FILE_LAYER_LOCKED/)
    expect(() => store.deleteGoal(g1.id)).toThrow(/PIFRAME_FILE_LAYER_LOCKED/)
    expect(() => store.deleteTactical(t1.id)).toThrow(/PIFRAME_FILE_LAYER_LOCKED/)

    expect(existsSync(purposePath)).toBe(true)
    expect(existsSync(goalPath)).toBe(true)
    expect(existsSync(tacticalPath)).toBe(true)

    // Also verify when no .pifenc goals exist, a locked .pifenc purpose is still protected
    const p2 = (() => {
      fileLayer.setLocked(false)
      store.deleteGoal(g1.id)
      return store.createPurpose({ title: 'Solo Locked Purpose', private: true })
    })()
    const soloPurposePath = path.join(
      vaultDir,
      DATA_ROOT,
      'purposes',
      `Solo Locked Purpose--${p2.id}.json.pifenc`
    )
    fileLayer.setLocked(true)
    expect(() => store.deletePurpose(p2.id)).toThrow(/PIFRAME_FILE_LAYER_LOCKED/)
    expect(existsSync(soloPurposePath)).toBe(true)
  })

  it('completes deleteGoal and deletePurpose cleanly without partial state when an unreadable .pifenc tactical exists while unlocked', () => {
    const fileLayer = createMockFileLayer()
    const store = new OrganizerStore({ vaultPath: vaultDir, fileLayer: fileLayer.api })

    const p1 = store.createPurpose({ title: 'Focus' })
    const g1 = store.createGoal({ purposeId: p1.id, title: 'Goal One' })
    const g2 = store.createGoal({ purposeId: p1.id, title: 'Goal Two' })
    const corruptT = store.createTactical({
      strategicGoalId: g1.id,
      title: 'Corrupt Private Task',
      private: true
    })
    const healthyT1 = store.createTactical({
      strategicGoalId: g1.id,
      title: 'Healthy Task One'
    })
    const healthyT2 = store.createTactical({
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
    store.deleteGoal(g1.id)
    let snap = store.getSnapshot()
    expect(snap.goals.map((g) => g.id)).toEqual([g2.id])
    expect(snap.tacticals.find((t) => t.id === healthyT1.id)?.strategicGoalId).toBeNull()
    expect(existsSync(corruptTPath)).toBe(true)

    // deletePurpose skips the corrupt .pifenc tactical, unlinks healthyT2, and removes g2 and p1
    store.deletePurpose(p1.id)
    snap = store.getSnapshot()
    expect(snap.purposes).toEqual([])
    expect(snap.goals).toEqual([])
    expect(snap.tacticals.find((t) => t.id === healthyT2.id)?.strategicGoalId).toBeNull()
    expect(existsSync(corruptTPath)).toBe(true)
  })

  it('aborts deleteGoal and deletePurpose before mutating disk when a corrupt plaintext tactical exists', () => {
    const fileLayer = createMockFileLayer()
    const store = new OrganizerStore({ vaultPath: vaultDir, fileLayer: fileLayer.api })

    const p1 = store.createPurpose({ title: 'Intact Purpose' })
    const g1 = store.createGoal({ purposeId: p1.id, title: 'Intact Goal' })
    const t1 = store.createTactical({ strategicGoalId: g1.id, title: 'Broken Json Task' })

    const brokenPath = path.join(
      vaultDir,
      DATA_ROOT,
      'tacticals',
      `Broken Json Task--${t1.id}.json`
    )
    writeFileSync(brokenPath, '{invalid json', 'utf8')

    expect(() => store.deleteGoal(g1.id)).toThrow()
    expect(readdirSync(path.join(vaultDir, DATA_ROOT, 'goals'))).toHaveLength(1)

    expect(() => store.deletePurpose(p1.id)).toThrow()
    expect(readdirSync(path.join(vaultDir, DATA_ROOT, 'goals'))).toHaveLength(1)
    expect(readdirSync(path.join(vaultDir, DATA_ROOT, 'purposes'))).toHaveLength(1)
  })
})
