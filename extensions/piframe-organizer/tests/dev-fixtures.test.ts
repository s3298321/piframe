import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { OrganizerStore } from '../src/main/store'
import { evaluateTacticalActionUrgency } from '../src/renderer/tactical-actions'
import type { OrganizerPrivacyClient, TacticalState } from '../src/shared/types'

const FIXTURE_VAULT = path.resolve(import.meta.dirname, '../dev-fixtures/vault')
const FIXTURE_SEED = path.resolve(import.meta.dirname, '../dev-fixtures/seed.mjs')

const unavailablePrivacy: OrganizerPrivacyClient = {
  getStatus: async () => ({ available: false, initialized: false, locked: true }),
  lock: async () => ({ available: false, initialized: false, locked: true }),
  makeFilePrivate: async () => {
    throw new Error('unavailable')
  },
  makeFilePublic: async () => {
    throw new Error('unavailable')
  },
  readPrivateText: async () => {
    throw new Error('unavailable')
  },
  writePrivateText: async () => {
    throw new Error('unavailable')
  },
  renamePrivateFile: async () => {
    throw new Error('unavailable')
  },
  deletePrivateFile: async () => {
    throw new Error('unavailable')
  }
}

const tempDirs: string[] = []
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('piframe-organizer dev-fixtures', () => {
  it('loads valid purposes, active/archived goals, tacticals across all 6 states, and seeded action urgency showcases', async () => {
    expect(existsSync(FIXTURE_VAULT)).toBe(true)
    expect(existsSync(FIXTURE_SEED)).toBe(true)
    const vault = mkdtempSync(path.join(tmpdir(), 'piframe-org-fix-'))
    tempDirs.push(vault)
    cpSync(FIXTURE_VAULT, vault, { recursive: true })

    const seedMod = (await import(pathToFileURL(FIXTURE_SEED).href)) as {
      seed: (ctx: { vaultDir: string; extensionDir: string }) => Promise<void> | void
    }
    await seedMod.seed({
      vaultDir: vault,
      extensionDir: path.resolve(import.meta.dirname, '..')
    })

    const store = new OrganizerStore({ vaultPath: vault, privacy: unavailablePrivacy })
    const snapshot = await store.getSnapshot()

    expect(snapshot.purposes.length).toBeGreaterThanOrEqual(2)
    expect(snapshot.goals.some((g) => g.status === 'active')).toBe(true)
    expect(snapshot.goals.some((g) => g.status === 'archived')).toBe(true)

    const expectedStates: TacticalState[] = [
      'requires_action',
      'action_planned',
      'requires_routine',
      'waiting',
      'benched',
      'done'
    ]
    for (const state of expectedStates) {
      expect(snapshot.tacticals.some((t) => t.state === state)).toBe(true)
    }

    expect(snapshot.tacticals.some((t) => t.associations.length > 0)).toBe(true)
    expect(
      snapshot.purposes.some((p) => p.journal.length > 0) ||
        snapshot.goals.some((g) => g.journal.length > 0) ||
        snapshot.tacticals.some((t) => t.journal.length > 0)
    ).toBe(true)

    // Verify all action statuses and card urgency dot colors (green, yellow, red, and none with done/cancelled actions)
    const allActions = snapshot.tacticals.flatMap((t) => t.actions)
    expect(allActions.some((a) => a.status === 'planned' && a.dueAt === null)).toBe(true)
    expect(allActions.some((a) => a.status === 'planned' && /^\d{4}-\d{2}-\d{2}$/.test(a.dueAt ?? ''))).toBe(true)
    expect(allActions.some((a) => a.status === 'planned' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(a.dueAt ?? ''))).toBe(true)
    expect(allActions.some((a) => a.status === 'done')).toBe(true)
    expect(allActions.some((a) => a.status === 'cancelled')).toBe(true)

    const nowMs = Date.now()
    const urgencies = new Set(
      snapshot.tacticals.map((t) => evaluateTacticalActionUrgency(t.actions, nowMs))
    )
    expect(urgencies.has('green')).toBe(true)
    expect(urgencies.has('yellow')).toBe(true)
    expect(urgencies.has('red')).toBe(true)
    expect(
      snapshot.tacticals.some(
        (t) => t.actions.length > 0 && evaluateTacticalActionUrgency(t.actions, nowMs) === null
      )
    ).toBe(true)
  })
})
