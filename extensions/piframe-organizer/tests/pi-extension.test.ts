import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import piframeOrganizerExtension from '../index'

const ORGANIZER_REL_ROOT = '.pi/piframe-extension-data/piframe-organizer'

const EXPECTED_TOOLS = [
  'organizer_get_active_item',
  'organizer_list',
  'organizer_get',
  'organizer_create_purpose',
  'organizer_update_purpose',
  'organizer_create_goal',
  'organizer_update_goal',
  'organizer_create_tactical',
  'organizer_update_tactical',
  'organizer_add_journal_entry',
  'organizer_update_journal_entry',
  'organizer_manage_associations',
  'organizer_manage_actions',
  'organizer_delete',
  'organizer_log_search',
  'organizer_log_summary',
  'organizer_open_item',
  'organizer_close_item',
  'organizer_set_filters'
] as const

interface RegisteredTool {
  name: string
  label: string
  description: string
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
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: undefined,
    ctx: { cwd: string }
  ) => Promise<{
    content: Array<{ type: 'text'; text: string }>
    details: unknown
    isError?: boolean
  }>
}

function registerTools(): Map<string, RegisteredTool> {
  const tools = new Map<string, RegisteredTool>()
  piframeOrganizerExtension({
    registerTool: (tool: RegisteredTool) => {
      tools.set(tool.name, tool)
    }
  })
  return tools
}

function parseResult<T = Record<string, unknown>>(result: {
  content: Array<{ type: 'text'; text: string }>
}): T {
  return JSON.parse(result.content[0]!.text) as T
}

function writeEncryptedFixture(
  vaultDir: string,
  collection: 'purposes' | 'goals' | 'tacticals',
  filename: string
): { filePath: string; bytes: Buffer } {
  const dir = path.join(vaultDir, ORGANIZER_REL_ROOT, collection)
  mkdirSync(dir, { recursive: true })
  const filePath = path.join(dir, filename)
  const bytes = Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x7b, 0xff, 0x00, 0x13])
  writeFileSync(filePath, bytes)
  return { filePath, bytes }
}

describe('piframe-organizer Pi tools', () => {
  let tmpDir: string
  let otherDir: string
  let tools: Map<string, RegisteredTool>

  const callTool = async (name: string, params: Record<string, unknown> = {}, cwd = tmpDir) => {
    const tool = tools.get(name)
    if (!tool) throw new Error(`Tool not registered: ${name}`)
    return tool.execute(`call-${name}`, params, undefined, undefined, { cwd })
  }

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-org-pi-'))
    otherDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-org-other-'))
    delete (globalThis as { __PIFRAME_ORGANIZER__?: unknown }).__PIFRAME_ORGANIZER__
    tools = registerTools()
  })

  afterEach(() => {
    delete (globalThis as { __PIFRAME_ORGANIZER__?: unknown }).__PIFRAME_ORGANIZER__
    rmSync(tmpDir, { recursive: true, force: true })
    rmSync(otherDir, { recursive: true, force: true })
  })

  it('registers all 18 tools with zero third-party or relative imports and proper annotations', () => {
    expect([...tools.keys()].sort()).toEqual([...EXPECTED_TOOLS].sort())

    const readOnlyTools = [
      'organizer_get_active_item',
      'organizer_list',
      'organizer_get',
      'organizer_log_search',
      'organizer_log_summary'
    ]
    for (const name of readOnlyTools) {
      expect(tools.get(name)?.annotations?.readOnlyHint).toBe(true)
      expect(tools.get(name)?.annotations?.destructiveHint).toBe(false)
    }

    expect(tools.get('organizer_delete')?.annotations?.destructiveHint).toBe(true)
    expect(tools.get('organizer_delete')?.annotations?.readOnlyHint).toBe(false)

    for (const name of EXPECTED_TOOLS) {
      if (readOnlyTools.includes(name) || name === 'organizer_delete') {
        continue
      }
      expect(tools.get(name)?.annotations?.readOnlyHint).toBe(false)
      expect(tools.get(name)?.annotations?.destructiveHint).toBe(false)
    }

    const source = readFileSync(path.resolve(import.meta.dirname, '../index.ts'), 'utf8')
    const importSpecifiers = [...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map((m) => m[1])
    expect(importSpecifiers.length).toBeGreaterThan(0)
    expect(importSpecifiers.sort()).toEqual([
      '@piframe/activity-log',
      '@piframe/navigation',
      'node:crypto',
      'node:fs',
      'node:os',
      'node:path'
    ])

    const bundledPath = path.resolve(import.meta.dirname, '../dist/piframe/pi-extension.mjs')
    if (existsSync(bundledPath)) {
      const bundledSource = readFileSync(bundledPath, 'utf8')
      const bundledImports = [...bundledSource.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map(
        (m) => m[1]
      )
      expect(bundledImports.every((spec) => spec.startsWith('node:'))).toBe(true)
    }
  })

  it('supports full CRUD, journal entries, and associations in vanilla pi CLI mode (no __PIFRAME_ORGANIZER__)', async () => {
    // Create purpose
    const createPurposeRes = await callTool('organizer_create_purpose', {
      title: 'Health: Vitality/Focus',
      definition: 'Long-term energy and clarity.'
    })
    expect(createPurposeRes.isError).toBeUndefined()
    const purpose = parseResult<{ id: string; title: string; definition: string; private: boolean }>(
      createPurposeRes
    )
    expect(purpose.title).toBe('Health: Vitality/Focus')
    expect(purpose.definition).toBe('Long-term energy and clarity.')
    expect(purpose.private).toBe(false)

    const purposesDir = path.join(tmpDir, ORGANIZER_REL_ROOT, 'purposes')
    expect(readdirSync(purposesDir)).toEqual([`Health Vitality Focus--${purpose.id}.json`])

    // Update purpose (rename updates filename atomically)
    const updatePurposeRes = await callTool('organizer_update_purpose', {
      id: purpose.id,
      title: 'Vitality & Focus',
      definition: 'Updated steering definition.'
    })
    expect(updatePurposeRes.isError).toBeUndefined()
    expect(readdirSync(purposesDir)).toEqual([`Vitality & Focus--${purpose.id}.json`])

    // Create goal
    const createGoalRes = await callTool('organizer_create_goal', {
      purposeId: purpose.id,
      title: 'Run a Half Marathon',
      definition: 'Build aerobic base.',
      result: 'Finish under 2 hours.',
      targetDate: '2027-05-01'
    })
    expect(createGoalRes.isError).toBeUndefined()
    const goal = parseResult<{
      id: string
      purposeId: string
      purposeName: string
      status: string
      targetDate: string | null
    }>(createGoalRes)
    expect(goal.purposeId).toBe(purpose.id)
    expect(goal.purposeName).toBe('Vitality & Focus')
    expect(goal.status).toBe('active')
    expect(goal.targetDate).toBe('2027-05-01')

    // Update goal
    const updateGoalRes = await callTool('organizer_update_goal', {
      id: goal.id,
      result: 'Finish comfortably under 1:55.',
      targetDate: ' '
    })
    expect(updateGoalRes.isError).toBeUndefined()
    const updatedGoal = parseResult<{ result: string; targetDate: string | null }>(updateGoalRes)
    expect(updatedGoal.result).toBe('Finish comfortably under 1:55.')
    expect(updatedGoal.targetDate).toBeNull()

    // Create tactical under goal + standalone tactical
    const createTacticalRes = await callTool('organizer_create_tactical', {
      strategicGoalId: goal.id,
      title: 'Follow 12-week plan',
      objective: '4 runs per week',
      state: 'requires_routine'
    })
    expect(createTacticalRes.isError).toBeUndefined()
    const tactical = parseResult<{
      id: string
      strategicGoalId: string | null
      strategicGoalName: string | null
      state: string
    }>(createTacticalRes)
    expect(tactical.strategicGoalId).toBe(goal.id)
    expect(tactical.strategicGoalName).toBe('Run a Half Marathon')
    expect(tactical.state).toBe('requires_routine')

    const standaloneRes = await callTool('organizer_create_tactical', {
      title: 'Buy running shoes',
      state: 'requires_action'
    })
    expect(standaloneRes.isError).toBeUndefined()
    const standalone = parseResult<{ id: string; strategicGoalId: string | null }>(standaloneRes)
    expect(standalone.strategicGoalId).toBeNull()

    // Update tactical
    const updateTacticalRes = await callTool('organizer_update_tactical', {
      id: tactical.id,
      result: 'Completed week 1.',
      state: 'waiting'
    })
    expect(updateTacticalRes.isError).toBeUndefined()
    expect(parseResult<{ state: string; result: string }>(updateTacticalRes)).toMatchObject({
      state: 'waiting',
      result: 'Completed week 1.'
    })

    // Add and update journal entry
    const addJournalRes = await callTool('organizer_add_journal_entry', {
      entityType: 'tactical',
      entityId: tactical.id,
      text: 'Initial 5k felt great.'
    })
    expect(addJournalRes.isError).toBeUndefined()
    const addedJournal = parseResult<{ entry: { id: string; text: string; timestamp: string } }>(
      addJournalRes
    )
    expect(addedJournal.entry.text).toBe('Initial 5k felt great.')

    const updateJournalRes = await callTool('organizer_update_journal_entry', {
      entityType: 'tactical',
      entityId: tactical.id,
      entryId: addedJournal.entry.id,
      text: 'Initial 5k felt great — easy pace.'
    })
    expect(updateJournalRes.isError).toBeUndefined()
    const updatedJournal = parseResult<{ entry: { id: string; text: string; updatedAt?: string } }>(
      updateJournalRes
    )
    expect(updatedJournal.entry.text).toBe('Initial 5k felt great — easy pace.')
    expect(updatedJournal.entry.updatedAt).toBeTruthy()

    // Add association (with deduplication) & remove association
    const addAssoc1 = await callTool('organizer_manage_associations', {
      tacticalId: tactical.id,
      action: 'add',
      source: 'filesystem',
      kind: 'file',
      name: 'plan.md',
      reference: 'notes/plan.md'
    })
    expect(addAssoc1.isError).toBeUndefined()
    const assocPayload1 = parseResult<{ created: boolean; association: { id: string } }>(addAssoc1)
    expect(assocPayload1.created).toBe(true)

    const addAssocDup = await callTool('organizer_manage_associations', {
      tacticalId: tactical.id,
      action: 'add',
      source: 'filesystem',
      kind: 'file',
      name: 'plan.md',
      reference: 'notes/plan.md'
    })
    expect(addAssocDup.isError).toBeUndefined()
    const assocPayloadDup = parseResult<{ created: boolean; association: { id: string } }>(
      addAssocDup
    )
    expect(assocPayloadDup.created).toBe(false)
    expect(assocPayloadDup.association.id).toBe(assocPayload1.association.id)

    // Remove rejects empty associationId / missing selector
    const badRemove = await callTool('organizer_manage_associations', {
      tacticalId: tactical.id,
      action: 'remove',
      associationId: ''
    })
    expect(badRemove.isError).toBe(true)

    const removeAssocRes = await callTool('organizer_manage_associations', {
      tacticalId: tactical.id,
      action: 'remove',
      associationId: assocPayload1.association.id
    })
    expect(removeAssocRes.isError).toBeUndefined()
    expect(parseResult<{ removed: boolean }>(removeAssocRes).removed).toBe(true)

    // Re-add then remove by selector fields
    await callTool('organizer_manage_associations', {
      tacticalId: tactical.id,
      action: 'add',
      source: 'piframe-opencourse',
      kind: 'course',
      name: 'Physiology 101',
      reference: 'course-123'
    })
    const removeByField = await callTool('organizer_manage_associations', {
      tacticalId: tactical.id,
      action: 'remove',
      source: 'piframe-opencourse',
      reference: 'course-123'
    })
    expect(removeByField.isError).toBeUndefined()
    expect(parseResult<{ removed: boolean }>(removeByField).removed).toBe(true)

    // List & filters
    const listAll = parseResult<{
      purposes: Array<{ id: string }>
      goals: Array<{ id: string }>
      tacticals: Array<{ id: string }>
    }>(await callTool('organizer_list'))
    expect(listAll.purposes.map((p) => p.id)).toEqual([purpose.id])
    expect(listAll.goals.map((g) => g.id)).toEqual([goal.id])
    expect(listAll.tacticals.map((t) => t.id).sort()).toEqual([standalone.id, tactical.id].sort())

    const listStandalone = parseResult<{ tacticals: Array<{ id: string }> }>(
      await callTool('organizer_list', { entityType: 'tactical', standaloneOnly: true })
    )
    expect(listStandalone.tacticals.map((t) => t.id)).toEqual([standalone.id])

    const listByPurpose = parseResult<{
      goals: Array<{ id: string }>
      tacticals: Array<{ id: string }>
    }>(await callTool('organizer_list', { purposeId: purpose.id }))
    expect(listByPurpose.goals.map((g) => g.id)).toEqual([goal.id])
    expect(listByPurpose.tacticals.map((t) => t.id)).toEqual([tactical.id])

    const listByState = parseResult<{ tacticals: Array<{ id: string }> }>(
      await callTool('organizer_list', { state: 'waiting' })
    )
    expect(listByState.tacticals.map((t) => t.id)).toEqual([tactical.id])

    // Get full details
    const fetchedTactical = parseResult<{
      id: string
      journal: Array<{ id: string; text: string }>
      associations: unknown[]
      strategicGoalName: string | null
    }>(await callTool('organizer_get', { entityType: 'tactical', id: tactical.id }))
    expect(fetchedTactical.journal).toHaveLength(1)
    expect(fetchedTactical.journal[0]!.text).toBe('Initial 5k felt great — easy pace.')
    expect(fetchedTactical.associations).toEqual([])
    expect(fetchedTactical.strategicGoalName).toBe('Run a Half Marathon')

    // Missing entity returns isError
    const missingGet = await callTool('organizer_get', { entityType: 'goal', id: 'nope' })
    expect(missingGet.isError).toBe(true)

    // Delete goal unlinks tactical to standalone
    const deleteGoalRes = await callTool('organizer_delete', { entityType: 'goal', id: goal.id })
    expect(deleteGoalRes.isError).toBeUndefined()
    const afterGoalDelete = parseResult<{ strategicGoalId: string | null; strategicGoalName: string | null }>(
      await callTool('organizer_get', { entityType: 'tactical', id: tactical.id })
    )
    expect(afterGoalDelete.strategicGoalId).toBeNull()
    expect(afterGoalDelete.strategicGoalName).toBeNull()

    // Create another goal under purpose + tactical under it, then delete purpose
    const goal2 = parseResult<{ id: string }>(
      await callTool('organizer_create_goal', { purposeId: purpose.id, title: 'Sleep 8 hours' })
    )
    const tact2 = parseResult<{ id: string }>(
      await callTool('organizer_create_tactical', {
        strategicGoalId: goal2.id,
        title: 'No screens after 10pm'
      })
    )
    const deletePurposeRes = await callTool('organizer_delete', {
      entityType: 'purpose',
      id: purpose.id
    })
    expect(deletePurposeRes.isError).toBeUndefined()
    expect((await callTool('organizer_get', { entityType: 'purpose', id: purpose.id })).isError).toBe(true)
    expect((await callTool('organizer_get', { entityType: 'goal', id: goal2.id })).isError).toBe(true)
    const afterPurposeDelete = parseResult<{ strategicGoalId: string | null }>(
      await callTool('organizer_get', { entityType: 'tactical', id: tact2.id })
    )
    expect(afterPurposeDelete.strategicGoalId).toBeNull()

    // Delete standalone tactical
    const deleteTacticalRes = await callTool('organizer_delete', {
      entityType: 'tactical',
      id: standalone.id
    })
    expect(deleteTacticalRes.isError).toBeUndefined()
    expect(
      (await callTool('organizer_get', { entityType: 'tactical', id: standalone.id })).isError
    ).toBe(true)

    // Ensure no leftover .tmp files exist in any collection directory
    for (const col of ['purposes', 'goals', 'tacticals']) {
      const colDir = path.join(tmpDir, ORGANIZER_REL_ROOT, col)
      if (existsSync(colDir)) {
        for (const f of readdirSync(colDir)) {
          expect(f).not.toContain('.tmp.')
        }
      }
    }
  })

  it('strictly ignores .pifenc file contents while resolving private parent names from .pifenc filenames', async () => {
    const privatePurpose = writeEncryptedFixture(tmpDir, 'purposes', 'Secret Purpose--p1.json.pifenc')
    const privateGoal = writeEncryptedFixture(tmpDir, 'goals', 'Secret Goal--g1.json.pifenc')
    const privateTactical = writeEncryptedFixture(tmpDir, 'tacticals', 'Secret Task--t1.json.pifenc')

    // Write non-private children referencing the locked parent IDs
    const goalsDir = path.join(tmpDir, ORGANIZER_REL_ROOT, 'goals')
    const tacticalsDir = path.join(tmpDir, ORGANIZER_REL_ROOT, 'tacticals')
    const now = new Date().toISOString()

    writeFileSync(
      path.join(goalsDir, 'Public Goal--g2.json'),
      JSON.stringify({
        id: 'g2',
        purposeId: 'p1',
        title: 'Public Goal',
        definition: '',
        result: '',
        targetDate: null,
        status: 'active',
        journal: [],
        private: false,
        createdAt: now,
        updatedAt: now
      })
    )
    writeFileSync(
      path.join(tacticalsDir, 'Public Task--t2.json'),
      JSON.stringify({
        id: 't2',
        strategicGoalId: 'g1',
        title: 'Public Task',
        objective: '',
        result: '',
        targetDate: null,
        state: 'requires_action',
        associations: [],
        journal: [],
        private: false,
        createdAt: now,
        updatedAt: now
      })
    )

    const listRes = await callTool('organizer_list')
    expect(listRes.isError).toBeUndefined()
    const listed = parseResult<{
      purposes: Array<{ id: string }>
      goals: Array<{ id: string; purposeName: string | null; privateParent: boolean }>
      tacticals: Array<{ id: string; strategicGoalName: string | null; privateParent: boolean }>
    }>(listRes)

    expect(listed.purposes).toEqual([])
    expect(listed.goals).toHaveLength(1)
    expect(listed.goals[0]).toMatchObject({
      id: 'g2',
      purposeName: 'Secret Purpose',
      privateParent: true
    })
    expect(listed.tacticals).toHaveLength(1)
    expect(listed.tacticals[0]).toMatchObject({
      id: 't2',
      strategicGoalName: 'Secret Goal',
      privateParent: true
    })

    // organizer_list with purposeId filters known non-private goal but omits tactical whose goal is encrypted
    const filteredByPrivatePurpose = parseResult<{
      goals: Array<{ id: string }>
      tacticals: Array<{ id: string }>
    }>(await callTool('organizer_list', { purposeId: 'p1' }))
    expect(filteredByPrivatePurpose.goals.map((g) => g.id)).toEqual(['g2'])
    expect(filteredByPrivatePurpose.tacticals).toEqual([])

    // organizer_get refuses all private IDs
    expect((await callTool('organizer_get', { entityType: 'purpose', id: 'p1' })).isError).toBe(true)
    expect((await callTool('organizer_get', { entityType: 'goal', id: 'g1' })).isError).toBe(true)
    expect((await callTool('organizer_get', { entityType: 'tactical', id: 't1' })).isError).toBe(true)

    // Mutations refuse private IDs
    expect((await callTool('organizer_update_purpose', { id: 'p1', title: 'Hijack' })).isError).toBe(true)
    expect((await callTool('organizer_update_goal', { id: 'g1', title: 'Hijack' })).isError).toBe(true)
    expect((await callTool('organizer_update_tactical', { id: 't1', title: 'Hijack' })).isError).toBe(true)
    expect(
      (await callTool('organizer_add_journal_entry', { entityType: 'goal', entityId: 'g1', text: 'x' }))
        .isError
    ).toBe(true)
    expect(
      (
        await callTool('organizer_update_journal_entry', {
          entityType: 'tactical',
          entityId: 't1',
          entryId: 'j1',
          text: 'x'
        })
      ).isError
    ).toBe(true)
    expect(
      (
        await callTool('organizer_manage_associations', {
          tacticalId: 't1',
          action: 'add',
          source: 'filesystem',
          kind: 'file',
          name: 'a.md',
          reference: 'a.md'
        })
      ).isError
    ).toBe(true)
    expect((await callTool('organizer_delete', { entityType: 'goal', id: 'g1' })).isError).toBe(true)
    expect((await callTool('organizer_delete', { entityType: 'tactical', id: 't1' })).isError).toBe(true)

    // Creating new children linked to private parents is refused
    expect(
      (await callTool('organizer_create_goal', { purposeId: 'p1', title: 'Linked to private' }))
        .isError
    ).toBe(true)
    expect(
      (await callTool('organizer_create_tactical', { strategicGoalId: 'g1', title: 'Linked to private' }))
        .isError
    ).toBe(true)

    // Updating a non-private tactical that already references private goal g1 preserves its link
    const updatePublicChild = await callTool('organizer_update_tactical', {
      id: 't2',
      state: 'waiting'
    })
    expect(updatePublicChild.isError).toBeUndefined()
    expect(
      parseResult<{
        strategicGoalId: string | null
        strategicGoalName: string | null
        privateParent: boolean
        state: string
      }>(updatePublicChild)
    ).toMatchObject({
      strategicGoalId: 'g1',
      strategicGoalName: 'Secret Goal',
      privateParent: true,
      state: 'waiting'
    })

    // Confirm .pifenc files remain byte-for-byte untouched
    expect(readFileSync(privatePurpose.filePath).equals(privatePurpose.bytes)).toBe(true)
    expect(readFileSync(privateGoal.filePath).equals(privateGoal.bytes)).toBe(true)
    expect(readFileSync(privateTactical.filePath).equals(privateTactical.bytes)).toBe(true)
  })

  it('hides archived Purposes, Strategic Goals, and Tactical Goals independently (non-cascading) unless includeArchived is true', async () => {
    const activePurpose = parseResult<{ id: string }>(
      await callTool('organizer_create_purpose', { title: 'Work' })
    )
    const archivedPurpose = parseResult<{ id: string }>(
      await callTool('organizer_create_purpose', { title: 'Old Direction', status: 'archived' })
    )
    const activeGoalUnderArchivedPurpose = parseResult<{ id: string }>(
      await callTool('organizer_create_goal', {
        purposeId: archivedPurpose.id,
        title: 'Launch v2',
        status: 'active'
      })
    )
    const archivedGoal = parseResult<{ id: string }>(
      await callTool('organizer_create_goal', {
        purposeId: activePurpose.id,
        title: 'Legacy v1',
        status: 'archived'
      })
    )
    const activeTacticalUnderArchivedGoal = parseResult<{ id: string }>(
      await callTool('organizer_create_tactical', {
        strategicGoalId: archivedGoal.id,
        title: 'Maintain v1 docs'
      })
    )
    const archivedTacticalUnderActiveGoal = parseResult<{ id: string }>(
      await callTool('organizer_create_tactical', {
        strategicGoalId: activeGoalUnderArchivedPurpose.id,
        title: 'Retired checklist',
        status: 'archived'
      })
    )
    const standaloneTactical = parseResult<{ id: string }>(
      await callTool('organizer_create_tactical', {
        title: 'Clean inbox'
      })
    )

    // Default list: hides ONLY items whose own status is 'archived' (no cascading!)
    const defaultList = parseResult<{
      purposes: Array<{ id: string }>
      goals: Array<{ id: string }>
      tacticals: Array<{ id: string }>
    }>(await callTool('organizer_list'))
    expect(defaultList.purposes.map((p) => p.id)).toEqual([activePurpose.id])
    expect(defaultList.goals.map((g) => g.id)).toEqual([activeGoalUnderArchivedPurpose.id])
    expect(defaultList.tacticals.map((t) => t.id).sort()).toEqual(
      [activeTacticalUnderArchivedGoal.id, standaloneTactical.id].sort()
    )

    // includeArchived: true returns all archived items at every level
    const fullList = parseResult<{
      purposes: Array<{ id: string }>
      goals: Array<{ id: string }>
      tacticals: Array<{ id: string }>
    }>(await callTool('organizer_list', { includeArchived: true }))
    expect(fullList.purposes.map((p) => p.id).sort()).toEqual(
      [activePurpose.id, archivedPurpose.id].sort()
    )
    expect(fullList.goals.map((g) => g.id).sort()).toEqual(
      [activeGoalUnderArchivedPurpose.id, archivedGoal.id].sort()
    )
    expect(fullList.tacticals.map((t) => t.id).sort()).toEqual(
      [
        activeTacticalUnderArchivedGoal.id,
        archivedTacticalUnderActiveGoal.id,
        standaloneTactical.id
      ].sort()
    )

    // Legacy alias includeArchivedGoals still works
    const legacyAliasList = parseResult<{
      purposes: Array<{ id: string }>
      goals: Array<{ id: string }>
      tacticals: Array<{ id: string }>
    }>(await callTool('organizer_list', { includeArchivedGoals: true }))
    expect(legacyAliasList.purposes).toHaveLength(2)
    expect(legacyAliasList.goals).toHaveLength(2)
    expect(legacyAliasList.tacticals).toHaveLength(3)

    // Independent archive/unarchive updates on Purpose and Tactical
    const unarchivedPurpose = parseResult<{ status: string }>(
      await callTool('organizer_update_purpose', { id: archivedPurpose.id, status: 'active' })
    )
    expect(unarchivedPurpose.status).toBe('active')
    const archivedStandalone = parseResult<{ status: string }>(
      await callTool('organizer_update_tactical', { id: standaloneTactical.id, status: 'archived' })
    )
    expect(archivedStandalone.status).toBe('archived')
  })

  it('refuses organizer_delete on a Purpose when .pifenc goals exist on disk and calls __PIFRAME_ORGANIZER__.notifyChanged() on mutations', async () => {
    const notifyChanged = vi.fn()
    ;(globalThis as { __PIFRAME_ORGANIZER__?: unknown }).__PIFRAME_ORGANIZER__ = {
      vaultPath: tmpDir,
      getActiveItem: () => null,
      notifyChanged
    }

    const purpose = parseResult<{ id: string }>(
      await callTool('organizer_create_purpose', { title: 'Career' })
    )
    expect(notifyChanged).toHaveBeenCalledTimes(1)

    await callTool('organizer_update_purpose', { id: purpose.id, definition: 'Growth' })
    expect(notifyChanged).toHaveBeenCalledTimes(2)

    const goal = parseResult<{ id: string }>(
      await callTool('organizer_create_goal', { purposeId: purpose.id, title: 'Staff Engineer' })
    )
    expect(notifyChanged).toHaveBeenCalledTimes(3)

    const tactical = parseResult<{ id: string }>(
      await callTool('organizer_create_tactical', { strategicGoalId: goal.id, title: 'Lead RFC' })
    )
    expect(notifyChanged).toHaveBeenCalledTimes(4)

    const journal = parseResult<{ entry: { id: string } }>(
      await callTool('organizer_add_journal_entry', {
        entityType: 'tactical',
        entityId: tactical.id,
        text: 'Started draft.'
      })
    )
    expect(notifyChanged).toHaveBeenCalledTimes(5)

    await callTool('organizer_update_journal_entry', {
      entityType: 'tactical',
      entityId: tactical.id,
      entryId: journal.entry.id,
      text: 'Shared draft.'
    })
    expect(notifyChanged).toHaveBeenCalledTimes(6)

    await callTool('organizer_manage_associations', {
      tacticalId: tactical.id,
      action: 'add',
      source: 'filesystem',
      kind: 'file',
      name: 'rfc.md',
      reference: 'docs/rfc.md'
    })
    expect(notifyChanged).toHaveBeenCalledTimes(7)

    // Read-only calls must NOT call notifyChanged
    await callTool('organizer_list')
    await callTool('organizer_get', { entityType: 'tactical', id: tactical.id })
    await callTool('organizer_get_active_item')
    expect(notifyChanged).toHaveBeenCalledTimes(7)

    // Add an encrypted goal on disk -> deleting Purpose must be refused
    const privateGoal = writeEncryptedFixture(tmpDir, 'goals', 'Confidential Goal--g-enc.json.pifenc')
    const refused = await callTool('organizer_delete', { entityType: 'purpose', id: purpose.id })
    expect(refused.isError).toBe(true)
    expect(refused.content[0]!.text).toMatch(/private/i)
    expect(notifyChanged).toHaveBeenCalledTimes(7)
    expect(existsSync(privateGoal.filePath)).toBe(true)
    expect((await callTool('organizer_get', { entityType: 'purpose', id: purpose.id })).isError).toBeUndefined()

    // Deleting a non-private tactical still works and notifies
    const delTac = await callTool('organizer_delete', { entityType: 'tactical', id: tactical.id })
    expect(delTac.isError).toBeUndefined()
    expect(notifyChanged).toHaveBeenCalledTimes(8)

    // Cross-vault bridge must not be notified when cwd is another vault
    const otherNotify = vi.fn()
    ;(globalThis as { __PIFRAME_ORGANIZER__?: unknown }).__PIFRAME_ORGANIZER__ = {
      vaultPath: otherDir,
      getActiveItem: () => ({ kind: 'purpose', id: purpose.id }),
      notifyChanged: otherNotify
    }
    const activeMismatch = parseResult<{ active: unknown }>(await callTool('organizer_get_active_item'))
    expect(activeMismatch.active).toBeNull()
    await callTool('organizer_create_purpose', { title: 'Unrelated' })
    expect(otherNotify).not.toHaveBeenCalled()
  })

  it('returns active non-private item from organizer_get_active_item and null when absent or in CLI mode', async () => {
    // CLI mode (no global bridge)
    const cliActive = parseResult<{ active: unknown }>(await callTool('organizer_get_active_item'))
    expect(cliActive.active).toBeNull()

    // Bridge present, nothing active
    ;(globalThis as { __PIFRAME_ORGANIZER__?: unknown }).__PIFRAME_ORGANIZER__ = {
      vaultPath: tmpDir,
      getActiveItem: () => null,
      notifyChanged: vi.fn()
    }
    const emptyActive = parseResult<{ active: unknown }>(await callTool('organizer_get_active_item'))
    expect(emptyActive.active).toBeNull()

    // Non-private tactical under a private goal (parent name resolved from filename only)
    writeEncryptedFixture(tmpDir, 'goals', 'Private Parent Goal--g-priv.json.pifenc')
    const now = new Date().toISOString()
    const tacticalsDir = path.join(tmpDir, ORGANIZER_REL_ROOT, 'tacticals')
    mkdirSync(tacticalsDir, { recursive: true })
    writeFileSync(
      path.join(tacticalsDir, 'Open Task--t-open.json'),
      JSON.stringify({
        id: 't-open',
        strategicGoalId: 'g-priv',
        title: 'Open Task',
        objective: 'Finish draft',
        result: '',
        targetDate: null,
        state: 'requires_action',
        associations: [],
        journal: [{ id: 'j1', timestamp: now, text: 'Kicked off.' }],
        private: false,
        createdAt: now,
        updatedAt: now
      })
    )

    ;(globalThis as { __PIFRAME_ORGANIZER__?: unknown }).__PIFRAME_ORGANIZER__ = {
      vaultPath: tmpDir,
      getActiveItem: () => ({ kind: 'tactical', id: 't-open' }),
      notifyChanged: vi.fn()
    }
    const activeRes = parseResult<{
      active: { kind: string; id: string }
      item: {
        id: string
        title: string
        objective: string
        strategicGoalName: string
        privateParent: boolean
        journal: Array<{ text: string }>
      }
    }>(await callTool('organizer_get_active_item'))
    expect(activeRes.active).toEqual({ kind: 'tactical', id: 't-open' })
    expect(activeRes.item).toMatchObject({
      id: 't-open',
      title: 'Open Task',
      objective: 'Finish draft',
      strategicGoalName: 'Private Parent Goal',
      privateParent: true
    })
    expect(activeRes.item.journal).toHaveLength(1)

    // Defense-in-depth: if bridge ever returned a .pifenc ID, still return { active: null }
    ;(globalThis as { __PIFRAME_ORGANIZER__?: unknown }).__PIFRAME_ORGANIZER__ = {
      vaultPath: tmpDir,
      getActiveItem: () => ({ kind: 'goal', id: 'g-priv' }),
      notifyChanged: vi.fn()
    }
    const privActive = parseResult<{ active: unknown }>(await callTool('organizer_get_active_item'))
    expect(privActive.active).toBeNull()
  })

  it('aborts organizer_delete without partial tactical unlinks when a malformed plaintext tactical JSON exists', async () => {
    const notifyChanged = vi.fn()
    ;(globalThis as { __PIFRAME_ORGANIZER__?: unknown }).__PIFRAME_ORGANIZER__ = {
      vaultPath: tmpDir,
      getActiveItem: () => null,
      notifyChanged
    }

    const purpose = parseResult<{ id: string }>(
      await callTool('organizer_create_purpose', { title: 'Resilience' })
    )
    const goal = parseResult<{ id: string }>(
      await callTool('organizer_create_goal', { purposeId: purpose.id, title: 'Ship cleanly' })
    )
    const now = new Date().toISOString()
    const tacticalsDir = path.join(tmpDir, ORGANIZER_REL_ROOT, 'tacticals')
    mkdirSync(tacticalsDir, { recursive: true })
    const validPath = path.join(tacticalsDir, 'AAA Valid--t-valid.json')
    writeFileSync(
      validPath,
      JSON.stringify(
        {
          id: 't-valid',
          strategicGoalId: goal.id,
          title: 'AAA Valid',
          objective: '',
          result: '',
          targetDate: null,
          state: 'requires_action',
          associations: [],
          journal: [],
          private: false,
          createdAt: now,
          updatedAt: now
        },
        null,
        2
      )
    )
    writeFileSync(path.join(tacticalsDir, 'ZZZ Broken--t-broken.json'), '{not valid json')
    notifyChanged.mockClear()

    // Deleting the Goal fails without unlinking AAA Valid or deleting the Goal
    const delGoalRes = await callTool('organizer_delete', { entityType: 'goal', id: goal.id })
    expect(delGoalRes.isError).toBe(true)
    expect(notifyChanged).not.toHaveBeenCalled()
    expect(JSON.parse(readFileSync(validPath, 'utf8')).strategicGoalId).toBe(goal.id)
    expect((await callTool('organizer_get', { entityType: 'goal', id: goal.id })).isError).toBeUndefined()

    // Deleting the Purpose also fails without unlinking AAA Valid or deleting Goal/Purpose
    const delPurposeRes = await callTool('organizer_delete', {
      entityType: 'purpose',
      id: purpose.id
    })
    expect(delPurposeRes.isError).toBe(true)
    expect(notifyChanged).not.toHaveBeenCalled()
    expect(JSON.parse(readFileSync(validPath, 'utf8')).strategicGoalId).toBe(goal.id)
    expect((await callTool('organizer_get', { entityType: 'goal', id: goal.id })).isError).toBeUndefined()
    expect(
      (await callTool('organizer_get', { entityType: 'purpose', id: purpose.id })).isError
    ).toBeUndefined()
  })

  it('ships the organizer-planning Pi skill in package.json with valid frontmatter and accurate tool names', () => {
    const extRoot = path.resolve(import.meta.dirname, '..')
    const pkg = JSON.parse(readFileSync(path.join(extRoot, 'package.json'), 'utf8')) as {
      files?: string[]
      pi?: { skills?: string[] }
    }
    expect(pkg.files).toContain('skills/')
    expect(pkg.pi?.skills).toContain('./skills')

    const skillPath = path.join(extRoot, 'skills', 'organizer-planning', 'SKILL.md')
    expect(existsSync(skillPath)).toBe(true)
    const content = readFileSync(skillPath, 'utf8')
    expect(content).toMatch(/^---\nname: organizer-planning\ndescription: .+\n---/m)
    for (const toolName of EXPECTED_TOOLS) {
      expect(content).toContain(toolName)
    }
  })

  it('preserves items and updates on-disk capitalization on case-only renames via Pi tools', async () => {
    const purpose = parseResult<{ id: string }>(
      await callTool('organizer_create_purpose', {
        title: 'Weekly Review',
        definition: 'Stay aligned'
      })
    )
    const goal = parseResult<{ id: string }>(
      await callTool('organizer_create_goal', {
        purposeId: purpose.id,
        title: 'Weekly Review',
        result: 'Consistent cadence'
      })
    )
    const tactical = parseResult<{ id: string }>(
      await callTool('organizer_create_tactical', {
        strategicGoalId: goal.id,
        title: 'Weekly Review',
        objective: 'Audit board'
      })
    )

    expect(
      (await callTool('organizer_update_purpose', { id: purpose.id, title: 'Weekly review' }))
        .isError
    ).toBeUndefined()
    expect(
      (await callTool('organizer_update_goal', { id: goal.id, title: 'Weekly review' })).isError
    ).toBeUndefined()
    expect(
      (await callTool('organizer_update_tactical', { id: tactical.id, title: 'Weekly review' }))
        .isError
    ).toBeUndefined()

    expect(readdirSync(path.join(tmpDir, ORGANIZER_REL_ROOT, 'purposes'))).toEqual([
      `Weekly review--${purpose.id}.json`
    ])
    expect(readdirSync(path.join(tmpDir, ORGANIZER_REL_ROOT, 'goals'))).toEqual([
      `Weekly review--${goal.id}.json`
    ])
    expect(readdirSync(path.join(tmpDir, ORGANIZER_REL_ROOT, 'tacticals'))).toEqual([
      `Weekly review--${tactical.id}.json`
    ])

    const fetchedP = parseResult<{ title: string; definition: string }>(
      await callTool('organizer_get', { entityType: 'purpose', id: purpose.id })
    )
    const fetchedG = parseResult<{ title: string; result: string }>(
      await callTool('organizer_get', { entityType: 'goal', id: goal.id })
    )
    const fetchedT = parseResult<{ title: string; objective: string }>(
      await callTool('organizer_get', { entityType: 'tactical', id: tactical.id })
    )

    expect(fetchedP).toMatchObject({ title: 'Weekly review', definition: 'Stay aligned' })
    expect(fetchedG).toMatchObject({ title: 'Weekly review', result: 'Consistent cadence' })
    expect(fetchedT).toMatchObject({ title: 'Weekly review', objective: 'Audit board' })
  })

  it('rejects forged stored JSON IDs and symlinked storage directories in vanilla Pi tools', async () => {
    const tacticalsDir = path.join(tmpDir, ORGANIZER_REL_ROOT, 'tacticals')
    mkdirSync(tacticalsDir, { recursive: true })
    const now = new Date().toISOString()

    // 1. Tampered JSON with forged traversal ID inside a valid filename
    writeFileSync(
      path.join(tacticalsDir, 'Safe--legit-pi.json'),
      JSON.stringify({
        id: '../../../pwned',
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

    const getTampered = await callTool('organizer_get', { entityType: 'tactical', id: 'legit-pi' })
    expect(getTampered.isError).toBe(true)
    const updateTampered = await callTool('organizer_update_tactical', {
      id: 'legit-pi',
      title: 'Renamed'
    })
    expect(updateTampered.isError).toBe(true)
    rmSync(path.join(tacticalsDir, 'Safe--legit-pi.json'))

    // 2. Escaping file symlink inside tacticals/ is never read or deleted
    const notesDir = path.join(tmpDir, 'notes')
    mkdirSync(notesDir, { recursive: true })
    const outsideFile = path.join(notesDir, 'outside.json')
    writeFileSync(
      outsideFile,
      JSON.stringify({
        id: 'sym-pi',
        strategicGoalId: null,
        title: 'Outside',
        objective: 'Keep safe',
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
    symlinkSync(outsideFile, path.join(tacticalsDir, 'Outside--sym-pi.json'))
    const listed = parseResult<{ tacticals: unknown[] }>(await callTool('organizer_list', {}))
    expect(listed.tacticals).toEqual([])
    expect((await callTool('organizer_delete', { entityType: 'tactical', id: 'sym-pi' })).isError).toBe(
      true
    )
    expect(existsSync(outsideFile)).toBe(true)

    // 3. Symlinked collection directory pointing inside the vault outside extension-data is rejected
    rmSync(tacticalsDir, { recursive: true, force: true })
    symlinkSync(notesDir, tacticalsDir)
    expect((await callTool('organizer_list', { entityType: 'tactical' })).isError).toBe(true)
    expect((await callTool('organizer_create_tactical', { title: 'Blocked' })).isError).toBe(true)
    expect(readdirSync(notesDir)).toEqual(['outside.json'])
  })

  it('serializes concurrent Pi tool mutations and rejects stale expectedUpdatedAt conflicts', async () => {
    const created = parseResult<{ id: string; updatedAt: string }>(
      await callTool('organizer_create_tactical', {
        title: 'Concurrent Pi Task',
        objective: 'Initial'
      })
    )

    const [r1, r2] = await Promise.all([
      callTool('organizer_add_journal_entry', {
        entityType: 'tactical',
        entityId: created.id,
        text: 'Entry A'
      }),
      callTool('organizer_add_journal_entry', {
        entityType: 'tactical',
        entityId: created.id,
        text: 'Entry B'
      })
    ])
    expect(r1.isError).toBeUndefined()
    expect(r2.isError).toBeUndefined()

    const after = parseResult<{ journal: Array<{ text: string }>; updatedAt: string }>(
      await callTool('organizer_get', { entityType: 'tactical', id: created.id })
    )
    expect(after.journal.map((j) => j.text)).toEqual(['Entry A', 'Entry B'])

    // Stale expectedUpdatedAt after external modification is rejected cleanly
    const conflict = await callTool('organizer_update_tactical', {
      id: created.id,
      objective: 'Stale write',
      expectedUpdatedAt: '2000-01-01T00:00:00.000Z'
    })
    expect(conflict.isError).toBe(true)
    expect(conflict.content[0]!.text).toMatch(/conflict/i)
  })

  it('supports creating and updating Strategic Goals without a Purpose via Pi tools', async () => {
    const created = parseResult<{
      id: string
      purposeId: string | null
      purposeName: string | null
      privateParent: boolean
    }>(await callTool('organizer_create_goal', { title: 'Independent Goal' }))
    expect(created.purposeId).toBeNull()
    expect(created.purposeName).toBeNull()
    expect(created.privateParent).toBe(false)

    const purpose = parseResult<{ id: string }>(
      await callTool('organizer_create_purpose', { title: 'Optional Purpose' })
    )
    const linked = parseResult<{ purposeId: string | null; purposeName: string | null }>(
      await callTool('organizer_update_goal', { id: created.id, purposeId: purpose.id })
    )
    expect(linked.purposeId).toBe(purpose.id)
    expect(linked.purposeName).toBe('Optional Purpose')

    const unlinked = parseResult<{ purposeId: string | null; purposeName: string | null }>(
      await callTool('organizer_update_goal', { id: created.id, purposeId: null })
    )
    expect(unlinked.purposeId).toBeNull()
    expect(unlinked.purposeName).toBeNull()
  })

  it('logs agent actions to activity.jsonl and supports efficient searching, filtering, pagination, and summaries across user and agent activity', async () => {
    // Empty vault returns zero summary/entries without creating activity.jsonl
    const emptySummary = parseResult<{ totalEntries: number; byActor: { user: number; agent: number } }>(
      await callTool('organizer_log_summary')
    )
    expect(emptySummary.totalEntries).toBe(0)
    expect(emptySummary.byActor).toEqual({ user: 0, agent: 0 })
    const logPath = path.join(tmpDir, ORGANIZER_REL_ROOT, 'activity.jsonl')
    expect(existsSync(logPath)).toBe(false)

    // Perform agent mutations via Pi tools
    const goal = parseResult<{ id: string }>(
      await callTool('organizer_create_goal', { title: 'Ship Activity Log' })
    )
    await callTool('organizer_update_goal', { id: goal.id, targetDate: '2027-01-10' })
    await callTool('organizer_update_goal', { id: goal.id, targetDate: '2027-01-25' })
    await callTool('organizer_update_goal', { id: goal.id, status: 'archived' })

    const tactical = parseResult<{ id: string }>(
      await callTool('organizer_create_tactical', {
        strategicGoalId: goal.id,
        title: 'Write log query tool'
      })
    )
    await callTool('organizer_update_tactical', { id: tactical.id, state: 'done' })
    await callTool('organizer_manage_associations', {
      tacticalId: tactical.id,
      action: 'add',
      source: 'filesystem',
      kind: 'file',
      name: 'activity.md',
      reference: 'docs/activity.md'
    })
    await callTool('organizer_add_journal_entry', {
      entityType: 'tactical',
      entityId: tactical.id,
      text: 'Implemented compact summary and search tools.'
    })

    // Seed a simulated UI user entry + a corrupt line directly in activity.jsonl
    const userLine = JSON.stringify({
      id: 'u-log-1',
      timestamp: '2026-12-20T10:00:00.000Z',
      actor: 'user',
      action: 'target_date_removed',
      entityType: 'goal',
      entityId: goal.id,
      entityTitle: 'Ship Activity Log',
      summary: 'Removed target date 2027-01-25 from Strategic Goal "Ship Activity Log"',
      changes: [{ field: 'targetDate', from: '2027-01-25', to: null }]
    })
    const existingRaw = readFileSync(logPath, 'utf8')
    writeFileSync(logPath, `${userLine}\n{corrupt-json-line\n${existingRaw}`, 'utf8')

    // 1. Summary accurately splits user vs agent, counts actions, and ranks top entities
    const summary = parseResult<{
      totalEntries: number
      byActor: { user: number; agent: number }
      byAction: Record<string, number>
      byEntityType: { purpose: number; goal: number; tactical: number }
      topEntities: Array<{ entityId: string; count: number }>
    }>(await callTool('organizer_log_summary'))

    expect(summary.totalEntries).toBe(9)
    expect(summary.byActor).toEqual({ user: 1, agent: 8 })
    expect(summary.byAction.created).toBe(2)
    expect(summary.byAction.target_date_added).toBe(1)
    expect(summary.byAction.target_date_changed).toBe(1)
    expect(summary.byAction.target_date_removed).toBe(1)
    expect(summary.byAction.archived).toBe(1)
    expect(summary.byAction.state_changed).toBe(1)
    expect(summary.byAction.association_added).toBe(1)
    expect(summary.byAction.journal_added).toBe(1)
    expect(summary.byEntityType).toEqual({ purpose: 0, goal: 5, tactical: 4 })
    expect(summary.topEntities[0]!.entityId).toBe(goal.id)
    expect(summary.topEntities[0]!.count).toBe(5)

    // 2. Search filtered by actor='user'
    const userOnly = parseResult<{
      totalMatched: number
      entries: Array<{ id: string; actor: string; action: string }>
    }>(await callTool('organizer_log_search', { actor: 'user' }))
    expect(userOnly.totalMatched).toBe(1)
    expect(userOnly.entries[0]).toMatchObject({
      id: 'u-log-1',
      actor: 'user',
      action: 'target_date_removed'
    })

    // 3. Search filtered by multiple actions + compact mode
    const dateEvents = parseResult<{
      totalMatched: number
      entries: Array<{ action: string; changes?: unknown; details?: unknown }>
    }>(
      await callTool('organizer_log_search', {
        actions: ['target_date_added', 'target_date_changed', 'target_date_removed'],
        order: 'asc',
        compact: true
      })
    )
    expect(dateEvents.totalMatched).toBe(3)
    expect(dateEvents.entries.map((e) => e.action)).toEqual([
      'target_date_removed',
      'target_date_added',
      'target_date_changed'
    ])
    expect(dateEvents.entries.every((e) => e.changes === undefined && e.details === undefined)).toBe(
      true
    )

    // 4. Search by text query (matches association reference) and pagination
    const querySearch = parseResult<{
      totalMatched: number
      entries: Array<{ action: string; entityId: string }>
    }>(await callTool('organizer_log_search', { query: 'docs/activity.md' }))
    expect(querySearch.totalMatched).toBe(1)
    expect(querySearch.entries[0]).toMatchObject({
      action: 'association_added',
      entityId: tactical.id
    })

    const page1 = parseResult<{
      totalMatched: number
      returned: number
      hasMore: boolean
      entries: Array<{ id: string }>
    }>(await callTool('organizer_log_search', { actor: 'agent', limit: 3, offset: 0 }))
    expect(page1.totalMatched).toBe(8)
    expect(page1.returned).toBe(3)
    expect(page1.hasMore).toBe(true)

    const page2 = parseResult<{
      returned: number
      hasMore: boolean
      entries: Array<{ id: string }>
    }>(await callTool('organizer_log_search', { actor: 'agent', limit: 3, offset: 6 }))
    expect(page2.returned).toBe(2)
    expect(page2.hasMore).toBe(false)

    // 5. Date range filtering (until: 2026-12-21 matches only the seeded user entry from 2026-12-20)
    const olderOnly = parseResult<{ totalMatched: number }>(
      await callTool('organizer_log_search', { until: '2026-12-21' })
    )
    expect(olderOnly.totalMatched).toBe(1)
  })

  it('supports action_planned state and organizer_manage_actions with validation, legacy normalization, host notifications, and privacy refusal', async () => {
    const notifyChanged = vi.fn()
    ;(globalThis as { __PIFRAME_ORGANIZER__?: unknown }).__PIFRAME_ORGANIZER__ = {
      vaultPath: tmpDir,
      getActiveItem: () => null,
      notifyChanged
    }

    // 1. Create and filter tactical with state 'action_planned'
    const created = parseResult<{ id: string; state: string; actions: unknown[] }>(
      await callTool('organizer_create_tactical', {
        title: 'File quarterly taxes',
        state: 'action_planned'
      })
    )
    expect(created.state).toBe('action_planned')
    expect(created.actions).toEqual([])

    const listed = parseResult<{ tacticals: Array<{ id: string; state: string }> }>(
      await callTool('organizer_list', { entityType: 'tactical', state: 'action_planned' })
    )
    expect(listed.tacticals.map((t) => t.id)).toEqual([created.id])

    // 2. Add undated, date-only, and datetime actions via organizer_manage_actions
    const addedUndated = parseResult<{
      action: string
      item: { id: string; label: string; dueAt: string | null; status: string }
    }>(
      await callTool('organizer_manage_actions', {
        tacticalId: created.id,
        action: 'add',
        label: 'Gather receipts'
      })
    )
    expect(addedUndated.item).toMatchObject({
      label: 'Gather receipts',
      dueAt: null,
      status: 'planned'
    })

    const addedDated = parseResult<{
      item: { id: string; label: string; dueAt: string | null; status: string }
    }>(
      await callTool('organizer_manage_actions', {
        tacticalId: created.id,
        action: 'add',
        label: 'Meet accountant',
        dueAt: '2027-04-10T11:00',
        status: 'planned'
      })
    )
    expect(addedDated.item.dueAt).toBe('2027-04-10T11:00')

    // 3. Update action label, dueAt (including clearing to null), and status
    const updated = parseResult<{
      item: { id: string; label: string; dueAt: string | null; status: string }
    }>(
      await callTool('organizer_manage_actions', {
        tacticalId: created.id,
        action: 'update',
        actionId: addedDated.item.id,
        label: 'Zoom with accountant',
        dueAt: '2027-04-12',
        status: 'done'
      })
    )
    expect(updated.item).toMatchObject({
      id: addedDated.item.id,
      label: 'Zoom with accountant',
      dueAt: '2027-04-12',
      status: 'done'
    })

    const cleared = parseResult<{ item: { dueAt: string | null } }>(
      await callTool('organizer_manage_actions', {
        tacticalId: created.id,
        action: 'update',
        actionId: addedDated.item.id,
        dueAt: null
      })
    )
    expect(cleared.item.dueAt).toBeNull()

    // 4. Delete action
    const deleted = parseResult<{ deleted: boolean }>(
      await callTool('organizer_manage_actions', {
        tacticalId: created.id,
        action: 'delete',
        actionId: addedUndated.item.id
      })
    )
    expect(deleted.deleted).toBe(true)
    expect(notifyChanged.mock.calls.length).toBeGreaterThanOrEqual(5)

    // Verify tactical.state was never auto-changed and organizer_get includes actions
    const fetched = parseResult<{ state: string; actions: Array<{ id: string }> }>(
      await callTool('organizer_get', { entityType: 'tactical', id: created.id })
    )
    expect(fetched.state).toBe('action_planned')
    expect(fetched.actions.map((a) => a.id)).toEqual([addedDated.item.id])

    // 5. Validation rejects impossible dates, bare time, and invalid status
    expect(
      (
        await callTool('organizer_manage_actions', {
          tacticalId: created.id,
          action: 'add',
          label: 'Impossible',
          dueAt: '2026-02-30'
        })
      ).isError
    ).toBe(true)
    expect(
      (
        await callTool('organizer_manage_actions', {
          tacticalId: created.id,
          action: 'add',
          label: 'Bare time',
          dueAt: '14:30'
        })
      ).isError
    ).toBe(true)

    // 6. Activity log records action_added, action_updated, action_deleted with actor='agent'
    const logSearch = parseResult<{ entries: Array<{ actor: string; action: string }> }>(
      await callTool('organizer_log_search', {
        actions: ['action_added', 'action_updated', 'action_deleted'],
        order: 'asc'
      })
    )
    expect(logSearch.entries.map((e) => e.action)).toEqual([
      'action_added',
      'action_added',
      'action_updated',
      'action_updated',
      'action_deleted'
    ])
    expect(logSearch.entries.every((e) => e.actor === 'agent')).toBe(true)

    // 7. Legacy tactical JSON on disk without `actions` loads cleanly and accepts organizer_manage_actions
    const tacticalsDir = path.join(tmpDir, ORGANIZER_REL_ROOT, 'tacticals')
    const now = new Date().toISOString()
    writeFileSync(
      path.join(tacticalsDir, 'Old Task--t-legacy-pi.json'),
      JSON.stringify({
        id: 't-legacy-pi',
        strategicGoalId: null,
        title: 'Old Task',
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
    const legacyLoaded = parseResult<{ actions: unknown[] }>(
      await callTool('organizer_get', { entityType: 'tactical', id: 't-legacy-pi' })
    )
    expect(legacyLoaded.actions).toEqual([])
    expect(
      (
        await callTool('organizer_manage_actions', {
          tacticalId: 't-legacy-pi',
          action: 'add',
          label: 'Follow up'
        })
      ).isError
    ).toBeUndefined()

    // 8. Private .pifenc tactical is strictly refused
    writeEncryptedFixture(tmpDir, 'tacticals', 'Private Card--t-priv-act.json.pifenc')
    const privRes = await callTool('organizer_manage_actions', {
      tacticalId: 't-priv-act',
      action: 'add',
      label: 'Should be blocked'
    })
    expect(privRes.isError).toBe(true)
  })
})
