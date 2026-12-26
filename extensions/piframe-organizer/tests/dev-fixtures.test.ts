import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OrganizerStore } from '../src/main/store'
import type { OrganizerPrivacyClient, TacticalState } from '../src/shared/types'

const FIXTURE_VAULT = path.resolve(import.meta.dirname, '../dev-fixtures/vault')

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
  it('loads valid purposes, active/archived goals, and tacticals across all 5 states', async () => {
    expect(existsSync(FIXTURE_VAULT)).toBe(true)
    const vault = mkdtempSync(path.join(tmpdir(), 'piframe-org-fix-'))
    tempDirs.push(vault)
    cpSync(FIXTURE_VAULT, vault, { recursive: true })

    const store = new OrganizerStore({ vaultPath: vault, privacy: unavailablePrivacy })
    const snapshot = await store.getSnapshot()

    expect(snapshot.purposes.length).toBeGreaterThanOrEqual(2)
    expect(snapshot.goals.some((g) => g.status === 'active')).toBe(true)
    expect(snapshot.goals.some((g) => g.status === 'archived')).toBe(true)

    const expectedStates: TacticalState[] = [
      'requires_action',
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
  })
})
