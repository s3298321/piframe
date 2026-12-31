// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import mountWorkspace from '../src/renderer/workspace'
import mountSettings from '../src/renderer/settings'
import {
  buildGoalColorMap,
  computeVisibleAssociationCount,
  GOAL_COLOR_COUNT
} from '../src/renderer/goal-colors'
import {
  EVENT_ORGANIZER_CHANGED,
  SETTING_PURPOSES_ENABLED,
  SETTING_STRATEGIC_GOALS_ENABLED,
  type OrganizerPurpose,
  type OrganizerSnapshot,
  type OrganizerStrategicGoal,
  type OrganizerTactical,
  type SettingsTabExtensionContext,
  type VaultFileLayerStatus,
  type WorkspaceExtensionContext
} from '../src/shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const EMOJI_REGEX = /\p{Extended_Pictographic}/u

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function setInputValue(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function setTextareaValue(el: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function setSelectValue(el: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

interface MockHarnessOptions {
  snapshot: OrganizerSnapshot
  purposesEnabled?: boolean
  strategicGoalsEnabled?: boolean
  fileLayerStatus?: VaultFileLayerStatus
  openAssociationResult?: {
    handled: boolean
    workspace?: { extensionId: string; workspaceId: string }
    reason?: string
  }
}

function makeHarness(options: MockHarnessOptions) {
  let snapshot: OrganizerSnapshot = structuredClone(options.snapshot)
  const settingsValues: Record<string, unknown> = {}
  if (options.purposesEnabled !== undefined) {
    settingsValues[SETTING_PURPOSES_ENABLED] = options.purposesEnabled
  }
  if (options.strategicGoalsEnabled !== undefined) {
    settingsValues[SETTING_STRATEGIC_GOALS_ENABLED] = options.strategicGoalsEnabled
  }
  const settingsListeners = new Set<
    (event: { extensionId: string; scope: 'user' | 'project' }) => void
  >()
  let fileLayerStatus: VaultFileLayerStatus = options.fileLayerStatus ?? {
    registered: true,
    extensionId: 'piframe-private',
    label: 'Private Files',
    initialized: true,
    locked: false,
    promptEntryUrl: null,
    protectedFileCount: 1
  }

  const rpcListeners = new Set<
    (event: { extensionId: string; event: string; payload?: unknown }) => void
  >()
  const fileLayerListeners = new Set<(status: VaultFileLayerStatus) => void>()

  const rpcCall = vi.fn(async (method: string, params?: unknown) => {
    switch (method) {
      case 'organizer.getPrivacyStatus':
        return {
          available: fileLayerStatus.registered,
          initialized: fileLayerStatus.initialized,
          locked: fileLayerStatus.locked
        }
      case 'organizer.lockPrivacy':
        fileLayerStatus = { ...fileLayerStatus, locked: true }
        return {
          available: fileLayerStatus.registered,
          initialized: fileLayerStatus.initialized,
          locked: true
        }
      case 'organizer.getSnapshot':
        return structuredClone(snapshot)
      case 'organizer.setActiveItem':
        return params ?? null
      case 'organizer.updateTactical': {
        const rec = params as { id: string } & Partial<OrganizerTactical>
        const target = snapshot.tacticals.find((t) => t.id === rec.id)
        if (!target) throw new Error('Tactical not found')
        Object.assign(target, rec)
        return structuredClone(target)
      }
      case 'organizer.updateGoal': {
        const rec = params as { id: string } & Partial<OrganizerStrategicGoal>
        const target = snapshot.goals.find((g) => g.id === rec.id)
        if (!target) throw new Error('Goal not found')
        Object.assign(target, rec)
        return structuredClone(target)
      }
      case 'organizer.updatePurpose': {
        const rec = params as { id: string } & Partial<OrganizerPurpose>
        const target = snapshot.purposes.find((p) => p.id === rec.id)
        if (!target) throw new Error('Purpose not found')
        Object.assign(target, rec)
        return structuredClone(target)
      }
      case 'organizer.updateJournalEntry': {
        const rec = params as {
          entityType: 'purpose' | 'goal' | 'tactical'
          entityId: string
          entryId: string
          text: string
        }
        const collection =
          rec.entityType === 'purpose'
            ? snapshot.purposes
            : rec.entityType === 'goal'
              ? snapshot.goals
              : snapshot.tacticals
        const item = collection.find((entry) => entry.id === rec.entityId)
        const journalEntry = item?.journal.find((entry) => entry.id === rec.entryId)
        if (!journalEntry) throw new Error('Journal entry not found')
        journalEntry.text = rec.text
        journalEntry.updatedAt = '2026-12-25T05:00:00.000Z'
        return structuredClone(journalEntry)
      }
      case 'organizer.addJournalEntry': {
        const rec = params as {
          entityType: 'purpose' | 'goal' | 'tactical'
          entityId: string
          text: string
        }
        const collection =
          rec.entityType === 'purpose'
            ? snapshot.purposes
            : rec.entityType === 'goal'
              ? snapshot.goals
              : snapshot.tacticals
        const item = collection.find((entry) => entry.id === rec.entityId)
        if (!item) throw new Error('Entity not found')
        const created = {
          id: `j-${item.journal.length + 1}`,
          timestamp: '2026-12-25T06:00:00.000Z',
          text: rec.text
        }
        item.journal.push(created)
        return structuredClone(created)
      }
      case 'organizer.deleteJournalEntry': {
        const rec = params as {
          entityType: 'purpose' | 'goal' | 'tactical'
          entityId: string
          entryId: string
        }
        const collection =
          rec.entityType === 'purpose'
            ? snapshot.purposes
            : rec.entityType === 'goal'
              ? snapshot.goals
              : snapshot.tacticals
        const item = collection.find((entry) => entry.id === rec.entityId)
        if (item) {
          item.journal = item.journal.filter((entry) => entry.id !== rec.entryId)
        }
        return { ok: true }
      }
      case 'organizer.openAssociation':
        return options.openAssociationResult ?? { handled: false, reason: 'Extension not installed' }
      case 'organizer.deletePurpose': {
        const rec = params as { id: string }
        const deletedGoalIds = new Set(
          snapshot.goals.filter((g) => g.purposeId === rec.id).map((g) => g.id)
        )
        snapshot.tacticals = snapshot.tacticals.map((t) =>
          t.strategicGoalId && deletedGoalIds.has(t.strategicGoalId)
            ? { ...t, strategicGoalId: null }
            : t
        )
        snapshot.goals = snapshot.goals.filter((g) => g.purposeId !== rec.id)
        snapshot.purposes = snapshot.purposes.filter((p) => p.id !== rec.id)
        return { ok: true }
      }
      case 'organizer.setTacticalPrivate': {
        const rec = params as { id: string; private: boolean }
        const target = snapshot.tacticals.find((t) => t.id === rec.id)
        if (!target) throw new Error('Tactical not found')
        target.private = rec.private
        return structuredClone(target)
      }
      case 'organizer.addAction': {
        const rec = params as {
          tacticalId: string
          label: string
          dueAt?: string | null
          status?: 'planned' | 'done' | 'cancelled'
        }
        const target = snapshot.tacticals.find((t) => t.id === rec.tacticalId)
        if (!target) throw new Error('Tactical not found')
        if (!Array.isArray(target.actions)) target.actions = []
        const now = '2026-12-29T03:00:00.000Z'
        const created = {
          id: `act-${target.actions.length + 1}`,
          label: rec.label.trim(),
          dueAt: rec.dueAt ?? null,
          status: rec.status ?? 'planned',
          createdAt: now,
          updatedAt: now
        }
        target.actions.push(created)
        return structuredClone(created)
      }
      case 'organizer.updateAction': {
        const rec = params as {
          tacticalId: string
          actionId: string
          label?: string
          dueAt?: string | null
          status?: 'planned' | 'done' | 'cancelled'
        }
        const target = snapshot.tacticals.find((t) => t.id === rec.tacticalId)
        if (!target) throw new Error('Tactical not found')
        const action = (target.actions ?? []).find((a) => a.id === rec.actionId)
        if (!action) throw new Error('Action not found')
        if (rec.label !== undefined) action.label = rec.label.trim()
        if (rec.dueAt !== undefined) action.dueAt = rec.dueAt
        if (rec.status !== undefined) action.status = rec.status
        action.updatedAt = '2026-12-29T03:05:00.000Z'
        return structuredClone(action)
      }
      case 'organizer.deleteAction': {
        const rec = params as { tacticalId: string; actionId: string }
        const target = snapshot.tacticals.find((t) => t.id === rec.tacticalId)
        if (!target) throw new Error('Tactical not found')
        const before = (target.actions ?? []).length
        target.actions = (target.actions ?? []).filter((a) => a.id !== rec.actionId)
        return { deleted: target.actions.length !== before }
      }
      default:
        return null
    }
  })

  const onSelectFile = vi.fn()
  const onOpenWorkspace = vi.fn()
  const requestAuth = vi.fn(async () => true)
  const lock = vi.fn(async () => {})

  const ctx: WorkspaceExtensionContext = {
    kind: 'workspace',
    extensionId: 'piframe-organizer',
    workspaceId: 'organizer',
    vaultPath: '/tmp/test-vault',
    theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
    textScale: 1,
    vault: {
      getTree: async () => [],
      watch: () => () => {}
    },
    rpc: {
      call: rpcCall as WorkspaceExtensionContext['rpc']['call'],
      onEvent: (handler) => {
        rpcListeners.add(handler)
        return () => rpcListeners.delete(handler)
      }
    },
    settings: {
      getAll: async () => ({ ...settingsValues }),
      get: async <T = unknown>(key: string) => settingsValues[key] as T | undefined,
      set: async (key: string, value: unknown, scope: 'user' | 'project' = 'project') => {
        settingsValues[key] = value
        for (const listener of settingsListeners) {
          listener({ extensionId: 'piframe-organizer', scope })
        }
      },
      delete: async (key: string, scope: 'user' | 'project' = 'project') => {
        delete settingsValues[key]
        for (const listener of settingsListeners) {
          listener({ extensionId: 'piframe-organizer', scope })
        }
      },
      reset: async (scope: 'user' | 'project' = 'project') => {
        for (const key of Object.keys(settingsValues)) delete settingsValues[key]
        for (const listener of settingsListeners) {
          listener({ extensionId: 'piframe-organizer', scope })
        }
      },
      onChange: (handler) => {
        settingsListeners.add(handler)
        return () => settingsListeners.delete(handler)
      }
    },
    services: {
      has: async () => false,
      list: async () => [],
      call: async () => null as never,
      onChanged: () => () => {}
    },
    fileLayer: {
      getStatus: async () => fileLayerStatus,
      onStatusChanged: (cb) => {
        fileLayerListeners.add(cb)
        return () => fileLayerListeners.delete(cb)
      },
      requestAuth,
      lock
    },
    chat: {
      askAbout: vi.fn(),
      openChat: vi.fn()
    },
    onThemeChange: () => () => {},
    onTextScaleChange: () => () => {},
    onUpdateTextScale: () => {},
    onRevealInFinder: () => {},
    onOpenExternal: async () => {},
    onSelectFile,
    onOpenWorkspace,
    onOpenSettings: () => {}
  }

  return {
    ctx,
    rpcCall,
    onSelectFile,
    onOpenWorkspace,
    requestAuth,
    lock,
    setSnapshot(next: OrganizerSnapshot) {
      snapshot = structuredClone(next)
      for (const listener of rpcListeners) {
        listener({ extensionId: 'piframe-organizer', event: EVENT_ORGANIZER_CHANGED })
      }
    },
    emitFileLayerStatus(next: VaultFileLayerStatus) {
      fileLayerStatus = next
      for (const listener of fileLayerListeners) {
        listener(next)
      }
    }
  }
}

function makeBaseSnapshot(): OrganizerSnapshot {
  return {
    purposes: [
      {
        id: 'p1',
        title: 'Health & Craft',
        definition: 'Stay sharp and ship durable work.',
        status: 'active',
        journal: [],
        private: false,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z'
      },
      {
        id: 'p-arch',
        title: 'Retired Direction',
        definition: 'Archived purpose.',
        status: 'archived',
        journal: [],
        private: false,
        createdAt: '2026-09-01T00:00:00.000Z',
        updatedAt: '2026-09-01T00:00:00.000Z'
      }
    ],
    goals: [
      {
        id: 'g1',
        purposeId: 'p1',
        title: 'Ship Organizer',
        definition: 'Complete local Kanban workspace.',
        result: 'Usable daily across Bond and Panda themes.',
        targetDate: '2026-12-31',
        status: 'active',
        journal: [],
        private: false,
        createdAt: '2026-12-02T00:00:00.000Z',
        updatedAt: '2026-12-02T00:00:00.000Z'
      },
      {
        id: 'g-arch',
        purposeId: 'p1',
        title: 'Legacy Migration',
        definition: 'Old archived effort.',
        result: 'Done and tucked away.',
        targetDate: '2026-11-01',
        status: 'archived',
        journal: [],
        private: false,
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z'
      }
    ],
    tacticals: [
      {
        id: 't1',
        strategicGoalId: 'g1',
        title: 'Build Kanban UI',
        objective: 'Render 5 columns cleanly.',
        result: 'All interactions tested.',
        targetDate: '2026-12-28',
        state: 'requires_action',
        status: 'active',
        associations: [
          {
            id: 'a1',
            source: 'filesystem',
            kind: 'file',
            name: 'spec.md',
            reference: 'notes/spec.md',
            addedAt: '2026-12-20T00:00:00.000Z'
          },
          {
            id: 'a2',
            source: 'opencourse',
            kind: 'course',
            name: 'UI Design',
            reference: 'course:ui-design',
            addedAt: '2026-12-21T00:00:00.000Z'
          }
        ],
        actions: [],
        journal: [
          { id: 'j1', timestamp: '2026-12-20T09:00:00.000Z', text: 'Entry 1 oldest' },
          { id: 'j2', timestamp: '2026-12-21T09:00:00.000Z', text: 'Entry 2' },
          { id: 'j3', timestamp: '2026-12-22T09:00:00.000Z', text: 'Entry 3' },
          { id: 'j4', timestamp: '2026-12-23T09:00:00.000Z', text: 'Entry 4' },
          { id: 'j5', timestamp: '2026-12-24T09:00:00.000Z', text: 'Entry 5 newest' }
        ],
        private: false,
        createdAt: '2026-12-20T00:00:00.000Z',
        updatedAt: '2026-12-24T00:00:00.000Z'
      },
      {
        id: 't-under-arch-goal',
        strategicGoalId: 'g-arch',
        title: 'Active Task Under Archived Goal',
        objective: 'Remains visible because archiving does not cascade.',
        result: '',
        targetDate: null,
        state: 'waiting',
        status: 'active',
        associations: [],
        actions: [],
        journal: [],
        private: false,
        createdAt: '2026-10-02T00:00:00.000Z',
        updatedAt: '2026-10-02T00:00:00.000Z'
      },
      {
        id: 't-arch',
        strategicGoalId: 'g1',
        title: 'Archived Tactical Item',
        objective: 'Hidden when Show archived is off.',
        result: '',
        targetDate: null,
        state: 'waiting',
        status: 'archived',
        associations: [],
        actions: [],
        journal: [],
        private: false,
        createdAt: '2026-10-03T00:00:00.000Z',
        updatedAt: '2026-10-03T00:00:00.000Z'
      },
      {
        id: 't-priv',
        strategicGoalId: null,
        title: 'Private Reflection',
        objective: 'Personal notes only.',
        result: '',
        targetDate: null,
        state: 'requires_routine',
        status: 'active',
        associations: [],
        actions: [],
        journal: [],
        private: true,
        createdAt: '2026-12-20T00:00:00.000Z',
        updatedAt: '2026-12-20T00:00:00.000Z'
      },
      {
        id: 't-benched',
        strategicGoalId: null,
        title: 'Someday Idea',
        objective: 'Park for later.',
        result: '',
        targetDate: null,
        state: 'benched',
        status: 'active',
        associations: [],
        actions: [],
        journal: [],
        private: false,
        createdAt: '2026-12-19T00:00:00.000Z',
        updatedAt: '2026-12-19T00:00:00.000Z'
      },
      {
        id: 't-done',
        strategicGoalId: 'g1',
        title: 'Design RPC schema',
        objective: 'Finalize RPC handlers.',
        result: '20 RPCs live.',
        targetDate: '2026-12-22',
        state: 'done',
        status: 'active',
        associations: [],
        actions: [],
        journal: [],
        private: false,
        createdAt: '2026-12-18T00:00:00.000Z',
        updatedAt: '2026-12-22T00:00:00.000Z'
      }
    ],
    lockedPrivateCount: 0,
    lockedNameById: {
      purposes: {},
      goals: {}
    }
  }
}

describe('OrganizerApp Workspace UI', () => {
  let container: HTMLDivElement

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    container.remove()
    document.body.innerHTML = ''
  })

  it('renders only Tactical Goals by default (Purposes and Strategic Goals disabled) with Show archived in the top row', async () => {
    const harness = makeHarness({ snapshot: makeBaseSnapshot() })
    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    // Both Purposes and Strategic Goals are hidden by default; only Tactical Goal button appears in header
    expect(container.querySelector('.org-hierarchy')).toBeNull()
    expect(container.querySelector('.org-purpose-row')).toBeNull()
    expect(container.querySelector('.org-goals-row')).toBeNull()
    const headerLabels = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.org-header-actions button')
    ).map((b) => b.textContent?.trim())
    expect(headerLabels).toEqual(['Tactical Goal'])

    // Tactical Goal cards omit the Strategic Goal pill row when Strategic Goals are disabled;
    // active tactical under archived goal remains visible (non-cascading!), archived tactical hidden
    expect(container.querySelector('.org-card-goal-row')).toBeNull()
    expect(container.textContent).not.toContain('Archived Tactical Item')
    expect(container.textContent).toContain('Active Task Under Archived Goal')

    // Default active Kanban columns rendered; Benched and Done hidden by default
    const getColumnHeaders = () =>
      Array.from(container.querySelectorAll('.org-column-title')).map((el) =>
        el.textContent?.trim()
      )
    expect(getColumnHeaders()).toEqual([
      'Requires action',
      'Action planned',
      'Requires routine',
      'Waiting'
    ])
    expect(container.textContent).not.toContain('Someday Idea')
    expect(container.textContent).not.toContain('Design RPC schema')

    // Tactical Goals header row has the label on the left and Show archived + column options menu on the right
    const boardHead = container.querySelector<HTMLElement>('.org-board-head')!
    expect(boardHead).toBeTruthy()
    expect(boardHead.querySelector('.org-strip-label')?.textContent).toBe('Tactical Goals')

    // Top-right corner column options menu toggles Benched and Done columns
    const columnMenuBtn = boardHead.querySelector<HTMLButtonElement>(
      '.org-board-corner-menu button[aria-label="Column options"]'
    )!
    expect(columnMenuBtn).toBeTruthy()
    act(() => {
      columnMenuBtn.click()
    })
    await flush()

    const showBenchedItem = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"], [role="menuitem"]')
    ).find((el) => el.textContent?.includes('Show Benched'))!
    const showDoneItem = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"], [role="menuitem"]')
    ).find((el) => el.textContent?.includes('Show Done'))!
    expect(showBenchedItem).toBeTruthy()
    expect(showDoneItem).toBeTruthy()

    act(() => {
      showBenchedItem.click()
    })
    await flush()
    expect(getColumnHeaders()).toEqual([
      'Requires action',
      'Action planned',
      'Requires routine',
      'Waiting',
      'Benched'
    ])
    expect(container.textContent).toContain('Someday Idea')

    act(() => {
      showDoneItem.click()
    })
    await flush()
    expect(getColumnHeaders()).toEqual([
      'Requires action',
      'Action planned',
      'Requires routine',
      'Waiting',
      'Benched',
      'Done'
    ])
    expect(container.textContent).toContain('Design RPC schema')

    // Zero emojis and zero Ask Pi buttons anywhere
    expect(EMOJI_REGEX.test(container.textContent ?? '')).toBe(false)
    const askPiButton = Array.from(container.querySelectorAll('button')).find((b) =>
      /ask pi/i.test(b.textContent ?? '')
    )
    expect(askPiButton).toBeUndefined()

    // Toggle "Show archived" sits in the top row (Tactical Goals when Purposes & Strategic Goals are disabled)
    const showArchivedToggle = boardHead.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Show archived"]'
    )!
    expect(showArchivedToggle).toBeTruthy()
    act(() => {
      showArchivedToggle.click()
    })
    await flush()

    expect(container.textContent).toContain('Archived Tactical Item')
    expect(
      container.querySelector('.org-card[data-tactical-id="t-arch"]')?.className
    ).toContain('is-archived')

    act(() => {
      unmount()
    })
  })

  it('opens Notion-style detail sheet with click-to-edit plain text fields and oldest-to-newest tail-3 editable journal', async () => {
    const harness = makeHarness({ snapshot: makeBaseSnapshot() })
    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    // Open tactical card "Build Kanban UI"
    const cardTitleBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.org-card-title-btn')).find(
      (b) => b.textContent?.includes('Build Kanban UI')
    )!
    act(() => {
      cardTitleBtn.click()
    })
    await flush()

    expect(harness.rpcCall).toHaveBeenCalledWith('organizer.setActiveItem', {
      kind: 'tactical',
      id: 't1'
    })

    const modal = container.querySelector<HTMLElement>('.org-detail-dialog')!
    expect(modal).toBeTruthy()

    // Objective renders as plain text (no <textarea> initially inside the field)
    const objectiveField = modal.querySelector<HTMLElement>('[data-field="objective"]')!
    expect(objectiveField.querySelector('textarea')).toBeNull()
    expect(objectiveField.textContent).toContain('Render 5 columns cleanly.')

    // Click Objective -> switches to <textarea> with Save/Cancel; clicking elsewhere in card stays in edit mode
    act(() => {
      objectiveField.querySelector<HTMLElement>('.org-inline-text')!.click()
    })
    await flush()
    const objectiveTextarea = objectiveField.querySelector<HTMLTextAreaElement>('textarea')!
    expect(objectiveTextarea).toBeTruthy()
    const saveBtn = Array.from(
      objectiveField.querySelectorAll<HTMLButtonElement>('.org-inline-editor-actions button')
    ).find((b) => b.textContent?.trim() === 'Save')!
    expect(saveBtn).toBeTruthy()
    act(() => {
      setTextareaValue(objectiveTextarea, 'Render 5 drag-and-drop columns cleanly.')
      objectiveTextarea.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
      modal.querySelector<HTMLElement>('.org-detail-header')!.click()
    })
    await flush()
    // Still in edit mode until Save is clicked
    expect(objectiveField.querySelector('textarea')).toBeTruthy()
    expect(harness.rpcCall).not.toHaveBeenCalledWith('organizer.updateTactical', expect.anything())

    act(() => {
      saveBtn.click()
    })
    await flush()

    expect(objectiveField.querySelector('textarea')).toBeNull()
    expect(harness.rpcCall).toHaveBeenCalledWith('organizer.updateTactical', {
      id: 't1',
      objective: 'Render 5 drag-and-drop columns cleanly.'
    })

    // 3-column layout: left (metadata/objective/result/associations), center (journal editor), right (all entries newest on top)
    expect(modal.querySelector('.org-detail-col--left [data-field="objective"]')).toBeTruthy()
    expect(modal.querySelector('.org-detail-col--center .org-journal-editor-textarea')).toBeTruthy()
    expect(modal.querySelector('.org-detail-col--right .org-journal-history')).toBeTruthy()

    // Right column renders ALL journal entries (no limit), ordered latest on top -> oldest on bottom
    const entries = Array.from(
      modal.querySelectorAll('.org-detail-col--right .org-journal-entry-text')
    ).map((el) => el.textContent?.trim())
    expect(entries).toEqual([
      'Entry 5 newest',
      'Entry 4',
      'Entry 3',
      'Entry 2',
      'Entry 1 oldest'
    ])

    // Clicking Entry 5 (top entry in right column) opens it in the center editor without the bottom footer strip,
    // and auto-saves edits via organizer.updateJournalEntry
    const entryCards = modal.querySelectorAll<HTMLElement>('.org-detail-col--right .org-journal-entry')
    act(() => {
      entryCards[0]!.click()
    })
    await flush()
    expect(modal.querySelector('.org-journal-editor-footer')).toBeNull()
    const editTextarea = modal.querySelector<HTMLTextAreaElement>(
      '.org-detail-col--center textarea[aria-label="Edit journal entry"]'
    )!
    expect(editTextarea.value).toBe('Entry 5 newest')
    expect(document.activeElement).not.toBe(editTextarea)
    act(() => {
      setTextareaValue(editTextarea, 'Entry 5 edited')
    })

    // Clicking the + button in Journal Entries flushes the autosave and opens a clean new-entry editor with the Save footer
    const newEntryBtn = modal.querySelector<HTMLButtonElement>(
      '.org-detail-col--right button[aria-label="New journal entry"]'
    )!
    expect(newEntryBtn).toBeTruthy()
    expect(modal.querySelector('.org-journal-history-head .pf-badge')).toBeNull()
    act(() => {
      newEntryBtn.click()
    })
    await flush()

    expect(harness.rpcCall).toHaveBeenCalledWith('organizer.updateJournalEntry', {
      entityType: 'tactical',
      entityId: 't1',
      entryId: 'j5',
      text: 'Entry 5 edited'
    })

    // Add a new journal entry in the clean center editor (focused at position 0, not auto-saved) and save via the footer Save button
    expect(modal.querySelector('.org-journal-editor-footer')).toBeTruthy()
    const addTextarea = modal.querySelector<HTMLTextAreaElement>(
      '.org-detail-col--center textarea[aria-label="New journal entry"]'
    )!
    expect(addTextarea).toBeTruthy()
    expect(addTextarea.value).toBe('')
    expect(document.activeElement).toBe(addTextarea)
    expect(addTextarea.selectionStart).toBe(0)
    act(() => {
      setTextareaValue(addTextarea, 'Entry 6 added from UI')
    })
    await flush()
    expect(harness.rpcCall).not.toHaveBeenCalledWith('organizer.addJournalEntry', expect.anything())

    const addSaveBtn = modal.querySelector<HTMLButtonElement>(
      '.org-detail-col--center .org-journal-compose-actions .pf-btn--primary'
    )!
    expect(addSaveBtn.textContent?.trim()).toBe('Save')
    expect(addSaveBtn.className).toContain('pf-btn--sm')
    act(() => {
      addSaveBtn.click()
    })
    await flush()

    expect(harness.rpcCall).toHaveBeenCalledWith('organizer.addJournalEntry', {
      entityType: 'tactical',
      entityId: 't1',
      text: 'Entry 6 added from UI'
    })

    // Confirm no Ask Pi button inside modal either
    expect(
      Array.from(modal.querySelectorAll('button')).find((b) => /ask pi/i.test(b.textContent ?? ''))
    ).toBeUndefined()

    act(() => {
      unmount()
    })
  })

  it('closes an open private detail sheet immediately when fileLayer locks', async () => {
    const harness = makeHarness({ snapshot: makeBaseSnapshot() })
    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    // Open private tactical card
    const privateCardBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.org-card-title-btn')
    ).find((b) => b.textContent?.includes('Private Reflection'))!
    act(() => {
      privateCardBtn.click()
    })
    await flush()

    expect(container.querySelector('.org-detail-dialog')).toBeTruthy()
    harness.rpcCall.mockClear()

    // Transition fileLayer to locked
    act(() => {
      harness.emitFileLayerStatus({
        registered: true,
        extensionId: 'piframe-private',
        label: 'Private Files',
        initialized: true,
        locked: true,
        promptEntryUrl: null,
        protectedFileCount: 1
      })
    })
    await flush()

    expect(container.querySelector('.org-detail-dialog')).toBeNull()
    expect(harness.rpcCall).toHaveBeenCalledWith('organizer.setActiveItem', null)

    act(() => {
      unmount()
    })
  })

  it('places Show archived toggle in the top row (Purposes when enabled) and archives Purposes, Strategic Goals, and Tactical Goals independently without cascading', async () => {
    const harness = makeHarness({
      snapshot: makeBaseSnapshot(),
      purposesEnabled: true,
      strategicGoalsEnabled: true
    })
    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    // When Purposes are enabled, Show archived sits in the Purposes (top) row — NOT the Strategic Goals row
    const purposeRowToggle = container.querySelector<HTMLButtonElement>(
      '.org-purpose-row button[role="switch"][aria-label="Show archived"]'
    )!
    expect(purposeRowToggle).toBeTruthy()
    expect(
      container.querySelector('.org-goals-row button[role="switch"][aria-label="Show archived"]')
    ).toBeNull()

    // Archived items at all 3 levels are hidden initially, while active task under archived goal stays visible
    const purposeRow = container.querySelector<HTMLElement>('.org-purpose-row')!
    const goalsRow = container.querySelector<HTMLElement>('.org-goals-row')!
    const board = container.querySelector<HTMLElement>('.org-board')!
    expect(purposeRow.textContent).not.toContain('Retired Direction')
    expect(goalsRow.textContent).not.toContain('Legacy Migration')
    expect(board.textContent).not.toContain('Archived Tactical Item')
    expect(board.textContent).toContain('Active Task Under Archived Goal')

    // Toggling Show archived ON reveals archived Purpose, archived Strategic Goal, and archived Tactical Goal
    act(() => {
      purposeRowToggle.click()
    })
    await flush()
    expect(purposeRow.textContent).toContain('Retired Direction')
    expect(goalsRow.textContent).toContain('Legacy Migration')
    expect(board.textContent).toContain('Archived Tactical Item')

    // Turn Show archived back OFF before testing independent archiving
    act(() => {
      purposeRowToggle.click()
    })
    await flush()

    // 1. Archive Strategic Goal via More actions menu (no Status field in left pane, no cascading warning dialog)
    const openGoalBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Open Ship Organizer"]'
    )!
    act(() => {
      openGoalBtn.click()
    })
    await flush()

    expect(container.querySelector('select[aria-label="Status"]')).toBeNull()
    act(() => {
      container.querySelector<HTMLButtonElement>('.org-detail-dialog button[aria-label="More actions"]')!.click()
    })
    await flush()
    const archiveGoalMenuItem = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((el) => el.textContent?.trim() === 'Archive')!
    expect(archiveGoalMenuItem).toBeTruthy()
    act(() => {
      archiveGoalMenuItem.click()
    })
    await flush()

    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    expect(harness.rpcCall).toHaveBeenCalledWith('organizer.updateGoal', {
      id: 'g1',
      status: 'archived'
    })
    // Close modal -> Build Kanban UI (active tactical under now-archived g1) is still visible!
    act(() => {
      container.querySelector<HTMLButtonElement>('.org-detail-dialog button[aria-label="Close"]')!.click()
    })
    await flush()
    expect(goalsRow.textContent).not.toContain('Ship Organizer')
    expect(board.textContent).toContain('Build Kanban UI')

    // 2. Archive Purpose independently via its detail modal More actions menu (no Status field rendered)
    const openPurposeBtn = container.querySelector<HTMLButtonElement>(
      'button.org-purpose-card[aria-label="Open Health & Craft"]'
    )!
    act(() => {
      openPurposeBtn.click()
    })
    await flush()
    expect(container.querySelector('select[aria-label="Status"]')).toBeNull()
    act(() => {
      container.querySelector<HTMLButtonElement>('.org-detail-dialog button[aria-label="More actions"]')!.click()
    })
    await flush()
    const archivePurposeMenuItem = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((el) => el.textContent?.trim() === 'Archive')!
    act(() => {
      archivePurposeMenuItem.click()
    })
    await flush()
    expect(harness.rpcCall).toHaveBeenCalledWith('organizer.updatePurpose', {
      id: 'p1',
      status: 'archived'
    })
    act(() => {
      container.querySelector<HTMLButtonElement>('.org-detail-dialog button[aria-label="Close"]')!.click()
    })
    await flush()
    expect(purposeRow.textContent).not.toContain('Health & Craft')
    expect(board.textContent).toContain('Build Kanban UI')

    // 3. Archive Tactical Goal independently via right-click context menu
    const t1Card = container.querySelector<HTMLElement>('.org-card[data-tactical-id="t1"]')!
    act(() => {
      t1Card.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 140 })
      )
    })
    await flush()
    const archiveTacticalMenuItem = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((el) => el.textContent?.trim() === 'Archive')!
    expect(archiveTacticalMenuItem).toBeTruthy()
    act(() => {
      archiveTacticalMenuItem.click()
    })
    await flush()
    expect(harness.rpcCall).toHaveBeenCalledWith('organizer.updateTactical', {
      id: 't1',
      status: 'archived'
    })
    expect(board.textContent).not.toContain('Build Kanban UI')

    act(() => {
      unmount()
    })
  })

  it('handles association clicks for filesystem paths, registered extension openers, and disabled extensions gracefully', async () => {
    const harness = makeHarness({
      snapshot: makeBaseSnapshot(),
      openAssociationResult: {
        handled: true,
        workspace: { extensionId: 'piframe-opencourse', workspaceId: 'opencourse' }
      }
    })
    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    const fsChip = Array.from(container.querySelectorAll<HTMLButtonElement>('.org-assoc-chip')).find(
      (b) => b.textContent?.includes('spec.md')
    )!
    act(() => {
      fsChip.click()
    })
    expect(harness.onSelectFile).toHaveBeenCalledWith('notes/spec.md')

    const ocChip = Array.from(container.querySelectorAll<HTMLButtonElement>('.org-assoc-chip')).find(
      (b) => b.textContent?.includes('UI Design')
    )!
    act(() => {
      ocChip.click()
    })
    await flush()

    expect(harness.rpcCall).toHaveBeenCalledWith(
      'organizer.openAssociation',
      expect.objectContaining({ source: 'opencourse', reference: 'course:ui-design' })
    )
    expect(harness.onOpenWorkspace).toHaveBeenCalledWith('piframe-opencourse', 'opencourse')

    act(() => {
      unmount()
    })

    // Second mount where extension opener returns handled: false
    const unhandledHarness = makeHarness({
      snapshot: makeBaseSnapshot(),
      openAssociationResult: { handled: false, reason: 'OpenCourse is disabled.' }
    })
    act(() => {
      unmount = mountWorkspace(container, unhandledHarness.ctx)
    })
    await flush()

    const chip2 = Array.from(container.querySelectorAll<HTMLButtonElement>('.org-assoc-chip')).find(
      (b) => b.textContent?.includes('UI Design')
    )!
    act(() => {
      chip2.click()
    })
    await flush()

    expect(container.querySelector('.pf-banner')?.textContent).toContain('OpenCourse is disabled.')

    act(() => {
      unmount()
    })
  })

  it('ignores global keydown Escape when mounted inside an inert parked container', async () => {
    const parkedWrapper = document.createElement('div')
    parkedWrapper.setAttribute('inert', '')
    const inner = document.createElement('div')
    parkedWrapper.appendChild(inner)
    document.body.appendChild(parkedWrapper)

    const harness = makeHarness({ snapshot: makeBaseSnapshot() })
    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(inner, harness.ctx)
    })
    await flush()

    const cardTitleBtn = Array.from(inner.querySelectorAll<HTMLButtonElement>('.org-card-title-btn')).find(
      (b) => b.textContent?.includes('Build Kanban UI')
    )!
    act(() => {
      cardTitleBtn.click()
    })
    await flush()

    expect(inner.querySelector('.org-detail-dialog')).toBeTruthy()

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flush()

    // Detail sheet must remain open because container is inside [inert]
    expect(inner.querySelector('.org-detail-dialog')).toBeTruthy()

    // Once inert is removed, Escape closes the modal cleanly
    parkedWrapper.removeAttribute('inert')
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flush()

    expect(inner.querySelector('.org-detail-dialog')).toBeNull()

    act(() => {
      unmount()
    })
    parkedWrapper.remove()
  })

  it('warns accurately about cascading goal deletion when deleting a Purpose and clears stale goalFilter', async () => {
    const harness = makeHarness({
      snapshot: makeBaseSnapshot(),
      purposesEnabled: true,
      strategicGoalsEnabled: true
    })
    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    // Right-click goal g1 card and select "Use as filter" (hides standalone "Private Reflection")
    expect(container.querySelector('.org-purpose-open-btn')).toBeNull()
    expect(container.querySelector('.org-goal-open-btn')).toBeNull()
    const goalCardBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.org-goal-card')
    ).find((b) => b.textContent?.includes('Ship Organizer'))!
    act(() => {
      goalCardBtn.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 })
      )
    })
    await flush()

    const useAsFilterItem = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]')
    ).find((item) => item.textContent?.includes('Use as filter'))!
    expect(useAsFilterItem).toBeTruthy()
    act(() => {
      useAsFilterItem.click()
    })
    await flush()
    expect(container.textContent).not.toContain('Private Reflection')

    // Left-click Purpose card "Health & Craft" directly to open it, verify Make Private & Delete are in the title-row three-dot menu (not topbar)
    const openPurposeBtn = container.querySelector<HTMLButtonElement>(
      'button.org-purpose-card[aria-label="Open Health & Craft"]'
    )!
    act(() => {
      openPurposeBtn.click()
    })
    await flush()

    // No topbar/breadcrumbs row; both More actions and Close sit on the title row
    expect(container.querySelector('.org-detail-topbar')).toBeNull()
    expect(container.querySelector('.org-detail-breadcrumb')).toBeNull()

    const titleRow = container.querySelector<HTMLElement>('.org-detail-title-row')!
    const moreBtn = titleRow.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!
    const closeBtn = titleRow.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!
    expect(moreBtn).toBeTruthy()
    expect(closeBtn).toBeTruthy()
    act(() => {
      moreBtn.click()
    })
    await flush()

    const menuItems = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    expect(menuItems.some((item) => item.textContent?.includes('Make Private'))).toBe(true)
    const deleteMenuItem = menuItems.find((item) => item.textContent?.trim() === 'Delete')!
    expect(deleteMenuItem).toBeTruthy()
    act(() => {
      deleteMenuItem.click()
    })
    await flush()

    const alertDialog = document.querySelector('[role="alertdialog"]')
    expect(alertDialog).toBeTruthy()
    expect(alertDialog?.textContent).toContain(
      'This will also delete 2 strategic goals and move 4 linked tactical goals to Standalone.'
    )

    // Confirm delete -> cascades goals, clears goalFilter so standalone & unlinked tacticals show
    const confirmBtn = alertDialog?.querySelector<HTMLButtonElement>('.dialog-confirm')!
    act(() => {
      confirmBtn.click()
    })
    await flush()

    expect(harness.rpcCall).toHaveBeenCalledWith('organizer.deletePurpose', { id: 'p1' })
    expect(container.querySelector('.org-detail-dialog')).toBeNull()
    expect(container.textContent).toContain('Private Reflection')
    expect(container.textContent).toContain('Build Kanban UI')

    act(() => {
      unmount()
    })
  })

  it('preserves JournalTimeline drafts when addJournalEntry or updateJournalEntry fails', async () => {
    const harness = makeHarness({ snapshot: makeBaseSnapshot() })
    const origImpl = harness.rpcCall.getMockImplementation()!
    harness.rpcCall.mockImplementation(async (method: string, params?: unknown) => {
      if (method === 'organizer.updateJournalEntry') {
        throw new Error('Failed to update entry.')
      }
      if (method === 'organizer.addJournalEntry') {
        throw new Error('Failed to save entry.')
      }
      return origImpl(method, params)
    })

    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    const cardTitleBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.org-card-title-btn')
    ).find((b) => b.textContent?.includes('Build Kanban UI'))!
    act(() => {
      cardTitleBtn.click()
    })
    await flush()

    const modal = container.querySelector<HTMLElement>('.org-detail-dialog')!

    // Attempt failing autosave on existing entry -> keeps draft intact and shows error banner
    const entryCards = modal.querySelectorAll<HTMLElement>('.org-detail-col--right .org-journal-entry')
    act(() => {
      entryCards[0]!.click()
    })
    await flush()
    const editTextarea = modal.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Edit journal entry"]'
    )!
    act(() => {
      setTextareaValue(editTextarea, 'Unsaved edit draft')
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500))
    })
    await flush()

    expect(
      modal.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit journal entry"]')?.value
    ).toBe('Unsaved edit draft')
    expect(modal.querySelector('.pf-banner')?.textContent).toContain('Failed to update entry.')

    // Click + to open clean new entry editor
    const newEntryBtn = modal.querySelector<HTMLButtonElement>(
      '.org-detail-col--right button[aria-label="New journal entry"]'
    )!
    act(() => {
      newEntryBtn.click()
    })
    await flush()

    // Attempt failing new entry -> must keep compose textarea text intact
    const addTextarea = modal.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="New journal entry"]'
    )!
    act(() => {
      setTextareaValue(addTextarea, 'Unsaved new journal draft')
    })
    act(() => {
      modal.querySelector<HTMLButtonElement>('.org-journal-compose-actions .pf-btn--primary')!.click()
    })
    await flush()

    expect(
      modal.querySelector<HTMLTextAreaElement>('textarea[aria-label="New journal entry"]')?.value
    ).toBe('Unsaved new journal draft')
    expect(modal.querySelector('.pf-banner')?.textContent).toContain('Failed to save entry.')

    act(() => {
      unmount()
    })
  })

  it('renders error banner inside createModal when creation fails', async () => {
    const harness = makeHarness({
      snapshot: makeBaseSnapshot(),
      strategicGoalsEnabled: true,
      purposesEnabled: true
    })
    const origImpl = harness.rpcCall.getMockImplementation()!
    harness.rpcCall.mockImplementation(async (method: string, params?: unknown) => {
      if (method === 'organizer.createPurpose') {
        throw new Error('Purpose write failed.')
      }
      return origImpl(method, params)
    })

    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    const addPurposeBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.org-header-actions button')
    ).find((b) => b.textContent?.trim() === 'Purpose')!
    act(() => {
      addPurposeBtn.click()
    })
    await flush()

    const createDialog = container.querySelector<HTMLElement>('.org-create-dialog')!
    expect(createDialog).toBeTruthy()
    const titleInput = createDialog.querySelector<HTMLInputElement>('input')!
    act(() => {
      setInputValue(titleInput, 'Failing Purpose')
    })
    act(() => {
      createDialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click()
    })
    await flush()

    expect(createDialog.querySelector('.pf-banner')?.textContent).toContain('Purpose write failed.')
    expect(container.querySelector('.org-banner-bar')).toBeNull()

    act(() => {
      unmount()
    })
  })

  it('truncates journal entry previews to the first line only and reveals full text when editing', async () => {
    const snap = makeBaseSnapshot()
    snap.tacticals[0]!.journal = [
      {
        id: 'j-multi',
        timestamp: '2026-12-24T12:00:00.000Z',
        text: 'First row summary of progress\nSecond row hidden in preview\nThird row also hidden'
      }
    ]
    const harness = makeHarness({ snapshot: snap })
    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    const cardTitleBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.org-card-title-btn')
    ).find((b) => b.textContent?.includes('Build Kanban UI'))!
    act(() => {
      cardTitleBtn.click()
    })
    await flush()

    const modal = container.querySelector<HTMLElement>('.org-detail-dialog')!
    const preview = modal.querySelector<HTMLElement>('.org-journal-entry-text')!
    expect(preview.textContent).toBe('First row summary of progress\u2026')
    expect(preview.textContent).not.toContain('Second row')
    expect(preview.textContent).not.toContain('Third row')

    const css = readFileSync(
      path.resolve(import.meta.dirname, '../src/renderer/styles.css'),
      'utf8'
    )
    expect(css).toMatch(/\.org-journal-entry-text\s*\{[^}]*white-space:\s*nowrap;/)
    expect(css).toMatch(/\.org-journal-entry-text\s*\{[^}]*overflow:\s*hidden;/)
    expect(css).toMatch(/\.org-journal-entry-text\s*\{[^}]*text-overflow:\s*ellipsis;/)

    const entryCard = modal.querySelector<HTMLElement>('.org-detail-col--right .org-journal-entry')!
    act(() => {
      entryCard.click()
    })
    await flush()

    const editTextarea = modal.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Edit journal entry"]'
    )!
    expect(editTextarea.value).toBe(
      'First row summary of progress\nSecond row hidden in preview\nThird row also hidden'
    )

    act(() => {
      unmount()
    })
  })

  it('shows Save button when editing Definition, keeps editing on click elsewhere in card, and warns before discarding on close', async () => {
    const harness = makeHarness({
      snapshot: makeBaseSnapshot(),
      strategicGoalsEnabled: true,
      purposesEnabled: true
    })
    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    // Open Purpose detail sheet
    const openPurposeBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Open Health & Craft"]'
    )!
    act(() => {
      openPurposeBtn.click()
    })
    await flush()

    const modal = container.querySelector<HTMLElement>('.org-detail-dialog')!
    const defField = modal.querySelector<HTMLElement>('[data-field="definition"]')!
    act(() => {
      defField.querySelector<HTMLElement>('.org-inline-text')!.click()
    })
    await flush()

    const textarea = defField.querySelector<HTMLTextAreaElement>('textarea')!
    expect(textarea).toBeTruthy()
    const saveBtn = Array.from(
      defField.querySelectorAll<HTMLButtonElement>('.org-inline-editor-actions button')
    ).find((b) => b.textContent?.trim() === 'Save')!
    expect(saveBtn).toBeTruthy()

    act(() => {
      setTextareaValue(textarea, 'Updated purpose steering draft')
      textarea.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
      modal.querySelector<HTMLElement>('.org-detail-header')!.click()
    })
    await flush()

    // Still editing with draft intact
    expect(defField.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe(
      'Updated purpose steering draft'
    )

    // Attempt to close via Close button -> warning ConfirmDialog appears
    const closeBtn = modal.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!
    act(() => {
      closeBtn.click()
    })
    await flush()

    const confirmDialog = document.body.querySelector<HTMLElement>('.pf-dialog')!
    expect(confirmDialog).toBeTruthy()
    expect(confirmDialog.textContent).toContain('Discard unsaved changes?')
    expect(confirmDialog.textContent).toContain('discard')

    // Click Keep editing -> modal stays open with draft preserved
    const keepBtn = Array.from(confirmDialog.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === 'Keep editing'
    )!
    act(() => {
      keepBtn.click()
    })
    await flush()

    expect(container.querySelector('.org-detail-dialog')).toBeTruthy()
    expect(defField.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe(
      'Updated purpose steering draft'
    )

    // Attempt to close via Escape while still editing -> warning appears again, Discard closes card without saving
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flush()

    const confirmDialog2 = document.body.querySelector<HTMLElement>('.pf-dialog')!
    expect(confirmDialog2).toBeTruthy()
    const discardBtn = Array.from(
      confirmDialog2.querySelectorAll<HTMLButtonElement>('button')
    ).find((b) => b.textContent?.trim() === 'Discard')!
    act(() => {
      discardBtn.click()
    })
    await flush()

    expect(container.querySelector('.org-detail-dialog')).toBeNull()
    expect(harness.rpcCall).not.toHaveBeenCalledWith('organizer.updatePurpose', expect.anything())

    act(() => {
      unmount()
    })
  })

  it('lets the user pick an association source and attach items from the 4-column repertoire table', async () => {
    const harness = makeHarness({ snapshot: makeBaseSnapshot() })
    harness.ctx.vault.getTree = vi.fn(async () => [
      {
        path: '.pi',
        name: '.pi',
        kind: 'folder' as const,
        extension: '',
        children: [{ path: '.pi/settings.json', name: 'settings.json', kind: 'file' as const, extension: 'json' }]
      },
      {
        path: 'notes',
        name: 'notes',
        kind: 'folder' as const,
        extension: '',
        children: [
          { path: 'notes/spec.md', name: 'spec.md', kind: 'file' as const, extension: 'md' },
          { path: 'notes/roadmap.md', name: 'roadmap.md', kind: 'file' as const, extension: 'md' }
        ]
      }
    ])
    const origRpc = harness.rpcCall.getMockImplementation()!
    harness.rpcCall.mockImplementation(async (method: string, params?: unknown) => {
      if (method === 'organizer.listAssociationSources') {
        return [
          { source: 'filesystem', label: 'Filesystem' },
          { source: 'piframe-opencourse', label: 'OpenCourse' }
        ]
      }
      if (method === 'organizer.listAssociationRepertoire') {
        const rec = params as { source: string }
        if (rec.source === 'piframe-opencourse') {
          return [
            {
              source: 'piframe-opencourse',
              kind: 'course',
              name: 'Deep Learning',
              reference: '.pi/piframe-extension-data/piframe-opencourse/courses/dl-1'
            }
          ]
        }
        return []
      }
      return origRpc(method, params)
    })

    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    // Open tactical "Build Kanban UI"
    const cardTitleBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.org-card-title-btn')
    ).find((b) => b.textContent?.includes('Build Kanban UI'))!
    act(() => {
      cardTitleBtn.click()
    })
    await flush()

    const modal = container.querySelector<HTMLElement>('.org-detail-dialog')!
    const assocSection = modal.querySelector<HTMLElement>('[data-field="associations"]')!
    // No permanent dropdown; existing associations view is open and picker view is collapsed
    expect(assocSection.querySelector('select[aria-label="Association source"]')).toBeNull()
    const existingShell = assocSection.querySelector<HTMLElement>('.org-assoc-shell[data-view="existing"]')!
    const pickerShell = assocSection.querySelector<HTMLElement>('.org-assoc-shell[data-view="picker"]')!
    expect(existingShell.getAttribute('data-open')).toBe('true')
    expect(pickerShell.getAttribute('data-open')).toBe('false')

    // Click + button on Associations row -> menu opens with Filesystem & OpenCourse
    const addAssocBtn = assocSection.querySelector<HTMLButtonElement>('button[aria-label="Add association"]')!
    expect(addAssocBtn).toBeTruthy()
    act(() => {
      addAssocBtn.click()
    })
    await flush()

    const sourceItems = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    )
    expect(sourceItems.map((el) => el.textContent?.trim())).toEqual(['Filesystem', 'OpenCourse'])

    // Pick Filesystem -> existing associations collapse, picker (Filter input + 4-column table) expands,
    // and + button transforms into Close (x) button
    act(() => {
      sourceItems[0]!.click()
    })
    await flush()

    expect(existingShell.getAttribute('data-open')).toBe('false')
    expect(pickerShell.getAttribute('data-open')).toBe('true')
    expect(assocSection.querySelector('button[aria-label="Add association"]')).toBeNull()
    const closePickerBtn = assocSection.querySelector<HTMLButtonElement>(
      'button[aria-label="Close association picker"]'
    )!
    expect(closePickerBtn).toBeTruthy()
    expect(pickerShell.querySelector('input[aria-label="Filter associations"]')).toBeTruthy()

    const table = pickerShell.querySelector<HTMLTableElement>('table.org-assoc-table')!
    expect(table).toBeTruthy()
    const headers = Array.from(table.querySelectorAll('thead th')).map((th) => th.textContent?.trim())
    expect(headers).toEqual(['Kind', 'Name', 'Reference', ''])
    expect(table.textContent).not.toContain('.pi')
    expect(table.textContent).toContain('folder')
    expect(table.textContent).toContain('notes/roadmap.md')

    // Click + to attach roadmap.md
    const attachRoadmapBtn = table.querySelector<HTMLButtonElement>(
      'button[aria-label="Attach roadmap.md"]'
    )!
    act(() => {
      attachRoadmapBtn.click()
    })
    await flush()

    expect(harness.rpcCall).toHaveBeenCalledWith('organizer.addAssociation', {
      tacticalId: 't1',
      source: 'filesystem',
      kind: 'file',
      name: 'roadmap.md',
      reference: 'notes/roadmap.md'
    })

    // Click Close (x) button -> picker collapses, existing associations return, + button is back
    act(() => {
      closePickerBtn.click()
    })
    await flush()

    expect(pickerShell.getAttribute('data-open')).toBe('false')
    expect(existingShell.getAttribute('data-open')).toBe('true')
    const addAssocBtnAgain = assocSection.querySelector<HTMLButtonElement>(
      'button[aria-label="Add association"]'
    )!
    expect(addAssocBtnAgain).toBeTruthy()

    // Open + menu again and pick OpenCourse -> table lists offered course and attaches with controlled source
    act(() => {
      addAssocBtnAgain.click()
    })
    await flush()
    const ocItem = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((el) => el.textContent?.trim() === 'OpenCourse')!
    act(() => {
      ocItem.click()
    })
    await flush()

    const ocTable = pickerShell.querySelector<HTMLTableElement>('table.org-assoc-table')!
    expect(ocTable.textContent).toContain('course')
    expect(ocTable.textContent).toContain('Deep Learning')
    expect(ocTable.textContent).toContain('.pi/piframe-extension-data/piframe-opencourse/courses/dl-1')

    const attachCourseBtn = ocTable.querySelector<HTMLButtonElement>(
      'button[aria-label="Attach Deep Learning"]'
    )!
    act(() => {
      attachCourseBtn.click()
    })
    await flush()

    expect(harness.rpcCall).toHaveBeenCalledWith('organizer.addAssociation', {
      tacticalId: 't1',
      source: 'piframe-opencourse',
      kind: 'course',
      name: 'Deep Learning',
      reference: '.pi/piframe-extension-data/piframe-opencourse/courses/dl-1'
    })

    act(() => {
      unmount()
    })
  })

  it('renders compact up-to-4-row tactical cards (omitting empty date and associations rows) with matching Bond/Panda goal colors', async () => {
    const snap = makeBaseSnapshot()
    snap.goals.push({
      id: 'g2',
      purposeId: 'p1',
      title: 'Learn ML',
      definition: 'Foundations',
      result: 'Model built',
      targetDate: '2027-01-03',
      status: 'active',
      journal: [],
      private: false,
      createdAt: '2026-12-03T00:00:00.000Z',
      updatedAt: '2026-12-03T00:00:00.000Z'
    })
    snap.tacticals.push({
      id: 't-ml',
      strategicGoalId: 'g2',
      title: 'Train baseline',
      objective: '',
      result: '',
      targetDate: '2027-01-03',
      state: 'requires_action',
      status: 'active',
      associations: [
        { id: 'm1', source: 'filesystem', kind: 'file', name: 'test.md', reference: 'test.md', addedAt: '2026-12-20T00:00:00.000Z' },
        { id: 'm2', source: 'filesystem', kind: 'file', name: '.DS_Store', reference: '.DS_Store', addedAt: '2026-12-20T00:00:00.000Z' },
        { id: 'm3', source: 'filesystem', kind: 'file', name: 'test.py', reference: 'test.py', addedAt: '2026-12-20T00:00:00.000Z' }
      ],
      actions: [],
      journal: [],
      private: false,
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-21T00:00:00.000Z'
    })

    const harness = makeHarness({ snapshot: snap, strategicGoalsEnabled: true })
    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    // Card with date + associations renders all 4 rows in order; card without date & associations renders only 2 rows
    const t1Card = container.querySelector<HTMLElement>('.org-card[data-tactical-id="t1"]')!
    const tMlCard = container.querySelector<HTMLElement>('.org-card[data-tactical-id="t-ml"]')!
    const tPrivCard = container.querySelector<HTMLElement>('.org-card[data-tactical-id="t-priv"]')!
    expect(Array.from(t1Card.children).map((el) => el.className)).toEqual([
      'org-card-top',
      'org-card-date-row',
      'org-card-goal-row',
      'org-card-assocs'
    ])
    expect(Array.from(tPrivCard.children).map((el) => el.className)).toEqual([
      'org-card-top',
      'org-card-goal-row'
    ])

    // Matching distinct colors between Strategic Goals shelf cards and Tactical card goal pills
    const shelfCards = Array.from(container.querySelectorAll<HTMLElement>('.org-goal-card'))
    const g1Shelf = shelfCards.find((el) => el.textContent?.includes('Ship Organizer'))!
    const g2Shelf = shelfCards.find((el) => el.textContent?.includes('Learn ML'))!
    const g1Color = g1Shelf.getAttribute('data-goal-color')
    const g2Color = g2Shelf.getAttribute('data-goal-color')
    expect(g1Color).toMatch(/^\d+$/)
    expect(g2Color).toMatch(/^\d+$/)
    expect(g1Color).not.toBe(g2Color)

    expect(t1Card.querySelector('.org-goal-pill')?.getAttribute('data-goal-color')).toBe(g1Color)
    expect(tMlCard.querySelector('.org-goal-pill')?.getAttribute('data-goal-color')).toBe(g2Color)

    // Color map assigns 14 distinct colors without collisions and stays stable across lock/unlock
    const manyGoals = Array.from({ length: GOAL_COLOR_COUNT }, (_, i) => ({ id: `goal-${i}` }))
    const unlockedColors = buildGoalColorMap(manyGoals, [])
    expect(new Set(unlockedColors.values()).size).toBe(GOAL_COLOR_COUNT)
    const lockedColors = buildGoalColorMap(
      manyGoals.slice(3),
      manyGoals.slice(0, 3).map((g) => g.id)
    )
    for (const g of manyGoals) {
      expect(lockedColors.get(g.id)).toBe(unlockedColors.get(g.id))
    }

    // 1-row association overflow calculation reserves space for '...'
    expect(computeVisibleAssociationCount([70, 80, 70], 240, 5, 24)).toBe(3)
    expect(computeVisibleAssociationCount([70, 80, 70], 190, 5, 24)).toBe(2)
    expect(computeVisibleAssociationCount([70, 80, 70], 140, 5, 24)).toBe(1)
    expect(computeVisibleAssociationCount([220, 80], 140, 5, 24)).toBe(1)

    // Styles define all 14 Bond & Panda goal colors and keep text color on var(--fg)
    const css = readFileSync(
      path.resolve(import.meta.dirname, '../src/renderer/styles.css'),
      'utf8'
    )
    for (let i = 0; i < GOAL_COLOR_COUNT; i += 1) {
      expect(css).toContain(`.org-root [data-goal-color='${i}']`)
      expect(css).toContain(`:root[data-theme='panda'] .org-root [data-goal-color='${i}']`)
    }
    expect(css).toMatch(/\.org-goal-pill\s*\{[^}]*color:\s*var\(--fg\);/)
    expect(css).toMatch(/\.org-card-assocs\s*\{[^}]*flex-wrap:\s*nowrap;/)

    act(() => {
      unmount()
    })
  })

  it('toggles per-column search next to + button and filters by title, objective, result, and journal entries', async () => {
    const snap = makeBaseSnapshot()
    snap.tacticals.push({
      id: 't2',
      strategicGoalId: 'g1',
      title: 'Tune database index',
      objective: 'Lower p99 latency under 20ms',
      result: 'Benchmarked with synthetic load',
      targetDate: '2026-12-30',
      state: 'requires_action',
      status: 'active',
      associations: [],
      actions: [],
      journal: [
        { id: 'j-db-1', timestamp: '2026-12-24T10:00:00.000Z', text: 'Added composite btree index' }
      ],
      private: false,
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-24T10:00:00.000Z'
    })

    const harness = makeHarness({ snapshot: snap })
    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    const reqActionCol = container.querySelector<HTMLElement>(
      '.org-column[data-state="requires_action"]'
    )!
    expect(reqActionCol).toBeTruthy()

    // Search button sits immediately to the left of the + button inside .org-column-actions
    const actionButtons = Array.from(
      reqActionCol.querySelectorAll<HTMLButtonElement>('.org-column-actions button')
    )
    expect(actionButtons.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Search Requires action',
      'Add tactical goal to Requires action'
    ])

    const searchToggleBtn = actionButtons[0]!
    const searchShell = reqActionCol.querySelector<HTMLElement>('.org-column-search-shell')!
    expect(searchShell.getAttribute('data-open')).toBe('false')

    // Open column search -> input appears inside the column and gets focus
    act(() => {
      searchToggleBtn.click()
    })
    await flush()

    expect(searchShell.getAttribute('data-open')).toBe('true')
    const searchInput = reqActionCol.querySelector<HTMLInputElement>(
      'input[aria-label="Filter Requires action"]'
    )!
    expect(searchInput).toBeTruthy()
    expect(document.activeElement).toBe(searchInput)

    // Matches by objective (definition)
    act(() => {
      setInputValue(searchInput, 'p99 latency')
    })
    await flush()
    expect(
      Array.from(reqActionCol.querySelectorAll('.org-card-title-btn')).map((el) => el.textContent)
    ).toEqual(['Tune database index'])

    // Matches by result
    act(() => {
      setInputValue(searchInput, 'All interactions tested')
    })
    await flush()
    expect(
      Array.from(reqActionCol.querySelectorAll('.org-card-title-btn')).map((el) => el.textContent)
    ).toEqual(['Build Kanban UI'])

    // Matches by journal entry text
    act(() => {
      setInputValue(searchInput, 'composite btree')
    })
    await flush()
    expect(
      Array.from(reqActionCol.querySelectorAll('.org-card-title-btn')).map((el) => el.textContent)
    ).toEqual(['Tune database index'])

    // Matches by title
    act(() => {
      setInputValue(searchInput, 'Kanban')
    })
    await flush()
    expect(
      Array.from(reqActionCol.querySelectorAll('.org-card-title-btn')).map((el) => el.textContent)
    ).toEqual(['Build Kanban UI'])

    // Non-matching query shows empty search state
    act(() => {
      setInputValue(searchInput, 'does-not-exist-anywhere')
    })
    await flush()
    expect(reqActionCol.querySelector('.org-column-empty')?.textContent).toBe(
      'No matching tactical goals'
    )

    // Escape closes search and restores all cards in the column
    act(() => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flush()

    expect(searchShell.getAttribute('data-open')).toBe('false')
    expect(
      Array.from(reqActionCol.querySelectorAll('.org-card-title-btn')).map((el) => el.textContent)
    ).toEqual(['Build Kanban UI', 'Tune database index'])

    act(() => {
      unmount()
    })
  })

  it('sorts tacticals inside each column by nearest (lowest) target date first, with dateless tacticals last', async () => {
    const snap = makeBaseSnapshot()
    snap.tacticals = [
      {
        id: 't-nodate',
        strategicGoalId: 'g1',
        title: 'No Deadline Yet',
        objective: '',
        result: '',
        targetDate: null,
        state: 'requires_action',
        status: 'active',
        associations: [],
        actions: [],
        journal: [],
        private: false,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z'
      },
      {
        id: 't-later',
        strategicGoalId: 'g1',
        title: 'Later Deadline',
        objective: '',
        result: '',
        targetDate: '2027-03-15',
        state: 'requires_action',
        status: 'active',
        associations: [],
        actions: [],
        journal: [],
        private: false,
        createdAt: '2026-12-02T00:00:00.000Z',
        updatedAt: '2026-12-02T00:00:00.000Z'
      },
      {
        id: 't-soonest',
        strategicGoalId: 'g1',
        title: 'Soonest Deadline',
        objective: '',
        result: '',
        targetDate: '2026-12-26',
        state: 'requires_action',
        status: 'active',
        associations: [],
        actions: [],
        journal: [],
        private: false,
        createdAt: '2026-12-05T00:00:00.000Z',
        updatedAt: '2026-12-05T00:00:00.000Z'
      },
      {
        id: 't-middle',
        strategicGoalId: 'g1',
        title: 'Middle Deadline',
        objective: '',
        result: '',
        targetDate: '2027-01-10',
        state: 'requires_action',
        status: 'active',
        associations: [],
        actions: [],
        journal: [],
        private: false,
        createdAt: '2026-12-04T00:00:00.000Z',
        updatedAt: '2026-12-04T00:00:00.000Z'
      }
    ]

    const harness = makeHarness({ snapshot: snap })
    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    const reqActionCol = container.querySelector<HTMLElement>(
      '.org-column[data-state="requires_action"]'
    )!
    expect(
      Array.from(reqActionCol.querySelectorAll('.org-card-title-btn')).map((el) => el.textContent)
    ).toEqual(['Soonest Deadline', 'Middle Deadline', 'Later Deadline', 'No Deadline Yet'])

    act(() => {
      unmount()
    })
  })

  it('immediately purges private items on lock even when snapshot refresh fails (e.g. malformed public JSON)', async () => {
    const snap = makeBaseSnapshot()
    snap.purposes.push({
      id: 'p-priv',
      title: 'Private Purpose',
      definition: 'Top secret purpose definition',
      status: 'active',
      journal: [],
      private: true,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z'
    })
    snap.goals.push({
      id: 'g-priv',
      purposeId: 'p-priv',
      title: 'Private Goal',
      definition: 'Secret goal definition',
      result: '',
      targetDate: null,
      status: 'active',
      journal: [],
      private: true,
      createdAt: '2026-12-02T00:00:00.000Z',
      updatedAt: '2026-12-02T00:00:00.000Z'
    })
    snap.tacticals.push({
      id: 't-pub-under-priv-goal',
      strategicGoalId: 'g-priv',
      title: 'Public Task Under Private Goal',
      objective: 'Visible objective',
      result: '',
      targetDate: null,
      state: 'requires_action',
      status: 'active',
      associations: [],
      actions: [],
      journal: [],
      private: false,
      createdAt: '2026-12-22T00:00:00.000Z',
      updatedAt: '2026-12-22T00:00:00.000Z'
    })

    const harness = makeHarness({
      snapshot: snap,
      purposesEnabled: true,
      strategicGoalsEnabled: true
    })
    let failSnapshots = false
    const origImpl = harness.rpcCall.getMockImplementation()!
    harness.rpcCall.mockImplementation(async (method: string, params?: unknown) => {
      if (method === 'organizer.getSnapshot' && failSnapshots) {
        throw new Error('Unexpected token in malformed public JSON')
      }
      return origImpl(method, params)
    })

    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    // Private items are initially visible while unlocked
    expect(container.textContent).toContain('Private Purpose')
    expect(container.textContent).toContain('Private Goal')
    expect(container.textContent).toContain('Private Reflection')

    // Simulate malformed public JSON breaking snapshot refreshes, then lock the vault
    failSnapshots = true
    expect(container.textContent).not.toContain('Lock Vault')
    expect(container.textContent).not.toContain('Unlock Vault')

    act(() => {
      harness.emitFileLayerStatus({
        registered: true,
        extensionId: 'piframe-private',
        label: 'Private Files',
        initialized: true,
        locked: true,
        promptEntryUrl: null,
        protectedFileCount: 3
      })
    })
    await flush()

    // Every private entity must be purged from DOM/state despite getSnapshot failing
    expect(container.textContent).not.toContain('Private Reflection')
    expect(container.textContent).not.toContain('Private Purpose')
    expect(container.querySelector('.org-goal-card[data-goal-color] .org-goal-title')?.textContent).toBe(
      'Ship Organizer'
    )
    // Non-private child still displays locked parent goal name cleanly, without Unlock Vault in header
    expect(container.textContent).toContain('Public Task Under Private Goal')
    expect(container.textContent).not.toContain('Unlock Vault')

    act(() => {
      unmount()
    })
  })

  it('rejects stale pre-lock getSnapshot and getPrivacyStatus responses that resolve after locking', async () => {
    const snap = makeBaseSnapshot()
    const harness = makeHarness({ snapshot: snap })
    const origImpl = harness.rpcCall.getMockImplementation()!

    let resolveStaleSnapshot: ((val: OrganizerSnapshot) => void) | null = null
    let resolveStalePrivacy: ((val: { available: boolean; initialized: boolean; locked: boolean }) => void) | null = null
    let holdNextCalls = false

    harness.rpcCall.mockImplementation(async (method: string, params?: unknown) => {
      if (holdNextCalls && method === 'organizer.getSnapshot' && !resolveStaleSnapshot) {
        return new Promise<OrganizerSnapshot>((resolve) => {
          resolveStaleSnapshot = resolve
        })
      }
      if (holdNextCalls && method === 'organizer.getPrivacyStatus' && !resolveStalePrivacy) {
        return new Promise((resolve) => {
          resolveStalePrivacy = resolve
        })
      }
      return origImpl(method, params)
    })

    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    expect(container.textContent).toContain('Private Reflection')

    // Start an in-flight snapshot & privacy status fetch while still unlocked
    holdNextCalls = true
    act(() => {
      harness.setSnapshot(snap)
    })
    await flush()
    expect(resolveStaleSnapshot).not.toBeNull()
    expect(resolveStalePrivacy).not.toBeNull()

    // Lock the vault BEFORE those pre-lock promises resolve
    holdNextCalls = false
    act(() => {
      harness.emitFileLayerStatus({
        registered: true,
        extensionId: 'piframe-private',
        label: 'Private Files',
        initialized: true,
        locked: true,
        promptEntryUrl: null,
        protectedFileCount: 1
      })
    })
    await flush()

    expect(container.textContent).not.toContain('Private Reflection')
    expect(container.textContent).not.toContain('Unlock Vault')

    // Now resolve the stale pre-lock responses containing decrypted private data + locked: false
    await act(async () => {
      resolveStalePrivacy!({ available: true, initialized: true, locked: false })
      resolveStaleSnapshot!(structuredClone(snap))
      await Promise.resolve()
    })
    await flush()

    // Stale pre-lock responses must be rejected: private card remains purged and vault stays locked
    expect(container.textContent).not.toContain('Private Reflection')
    expect(container.textContent).not.toContain('Private Purpose')

    act(() => {
      unmount()
    })
  })

  it('updates an open tactical card and Kanban board immediately on organizer.changed when privacy is locked/unavailable and getPrivacyStatus resolves before getSnapshot', async () => {
    const initialSnap: OrganizerSnapshot = {
      purposes: [],
      goals: [],
      tacticals: [
        {
          id: 't-verify-handlers',
          title: 'Test every file handler in Bond and Panda themes',
          objective: 'Open all handlers.',
          result: 'Consistent headers.',
          state: 'requires_action',
          targetDate: '2026-12-28',
          strategicGoalId: null,
          status: 'active',
          private: false,
          createdAt: '2026-12-25T10:00:00Z',
          updatedAt: '2026-12-25T10:00:00Z',
          journal: [
            {
              id: 'j-1',
              timestamp: '2026-12-25T20:15:00Z',
              text: 'Verify parked workspace state preservation'
            }
          ],
          associations: [],
          actions: []
        }
      ],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    }

    const harness = makeHarness({
      snapshot: initialSnap,
      fileLayerStatus: {
        registered: false,
        extensionId: null,
        label: null,
        initialized: false,
        locked: true,
        promptEntryUrl: null,
        protectedFileCount: 0
      }
    })
    const baseImpl = harness.rpcCall.getMockImplementation()!
    let delaySnapshot = false
    let resolveDelayedSnapshot: ((val: OrganizerSnapshot) => void) | null = null

    harness.rpcCall.mockImplementation(async (method: string, params?: unknown) => {
      if (delaySnapshot && method === 'organizer.getSnapshot') {
        return new Promise<OrganizerSnapshot>((resolve) => {
          resolveDelayedSnapshot = resolve
        })
      }
      return baseImpl(method, params)
    })

    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    // Open the tactical card modal
    const card = container.querySelector<HTMLElement>('[data-tactical-id="t-verify-handlers"]')!
    expect(card).toBeTruthy()
    act(() => {
      card.click()
    })
    await flush()

    const dialog = container.querySelector<HTMLElement>('.org-detail-dialog')!
    expect(dialog).toBeTruthy()
    const stateSelect = dialog.querySelector<HTMLSelectElement>('select[aria-label="State"]')!
    expect(stateSelect.value).toBe('requires_action')
    expect(dialog.textContent).not.toContain('Finished testing every file handler')

    // Simulate agent mutation (journal entry + state change) emitting organizer.changed,
    // where in-memory getPrivacyStatus resolves BEFORE disk-backed getSnapshot.
    const updatedSnap: OrganizerSnapshot = {
      ...initialSnap,
      tacticals: [
        {
          ...initialSnap.tacticals[0]!,
          state: 'waiting',
          journal: [
            ...initialSnap.tacticals[0]!.journal,
            {
              id: 'j-2',
              timestamp: '2026-12-27T07:58:18.280Z',
              text: 'Finished testing every file handler in both the Bond and Panda themes.'
            }
          ]
        }
      ]
    }

    delaySnapshot = true
    act(() => {
      harness.setSnapshot(updatedSnap)
    })
    // Let getPrivacyStatus resolve first while getSnapshot is still pending
    await flush()
    expect(resolveDelayedSnapshot).not.toBeNull()

    // Now resolve getSnapshot with the updated tactical
    await act(async () => {
      resolveDelayedSnapshot!(structuredClone(updatedSnap))
      await Promise.resolve()
    })
    await flush()

    expect(stateSelect.value).toBe('waiting')
    expect(dialog.textContent).toContain(
      'Finished testing every file handler in both the Bond and Panda themes.'
    )

    act(() => {
      unmount()
    })
  })

  it('hides both Strategic Goals and Purposes by default and live-reveals each layer when enabled in Settings', async () => {
    const emptySnap: OrganizerSnapshot = {
      purposes: [],
      goals: [],
      tacticals: [],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    }
    const harness = makeHarness({ snapshot: emptySnap })
    const origImpl = harness.rpcCall.getMockImplementation()!
    harness.rpcCall.mockImplementation(async (method: string, params?: unknown) => {
      if (method === 'organizer.createGoal') {
        const rec = params as {
          title: string
          purposeId?: string | null
          targetDate?: string | null
          private?: boolean
        }
        const created: OrganizerStrategicGoal = {
          id: 'g-orphan',
          purposeId: rec.purposeId ?? null,
          title: rec.title,
          definition: '',
          result: '',
          targetDate: rec.targetDate ?? null,
          status: 'active',
          journal: [],
          private: Boolean(rec.private),
          createdAt: '2026-12-26T00:00:00.000Z',
          updatedAt: '2026-12-26T00:00:00.000Z'
        }
        emptySnap.goals.push(created)
        harness.setSnapshot(emptySnap)
        return created
      }
      if (method === 'organizer.createTactical') {
        const rec = params as {
          title: string
          strategicGoalId?: string | null
          state?: OrganizerTactical['state']
          targetDate?: string | null
          private?: boolean
        }
        const created: OrganizerTactical = {
          id: 't-solo',
          strategicGoalId: rec.strategicGoalId ?? null,
          title: rec.title,
          objective: '',
          result: '',
          targetDate: rec.targetDate ?? null,
          state: rec.state ?? 'requires_action',
          status: 'active',
          associations: [],
          actions: [],
          journal: [],
          private: Boolean(rec.private),
          createdAt: '2026-12-26T00:00:00.000Z',
          updatedAt: '2026-12-26T00:00:00.000Z'
        }
        emptySnap.tacticals.push(created)
        harness.setSnapshot(emptySnap)
        return created
      }
      return origImpl(method, params)
    })

    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    // Default: only Tactical Goal button in header, no Strategic Goals or Purposes shelf
    expect(
      Array.from(container.querySelectorAll<HTMLButtonElement>('.org-header-actions button')).map((b) =>
        b.textContent?.trim()
      )
    ).toEqual(['Tactical Goal'])

    // Create a Tactical Goal without being offered Strategic Goal
    act(() => {
      container.querySelector<HTMLButtonElement>('.org-header-actions button')!.click()
    })
    await flush()
    const tacticalDialog = container.querySelector<HTMLElement>('.org-create-dialog')!
    expect(tacticalDialog.textContent).not.toContain('Strategic Goal')
    act(() => {
      setInputValue(tacticalDialog.querySelector<HTMLInputElement>('input')!, 'Solo Task')
    })
    act(() => {
      tacticalDialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click()
    })
    await flush()
    expect(harness.rpcCall).toHaveBeenCalledWith('organizer.createTactical', {
      strategicGoalId: null,
      title: 'Solo Task',
      state: 'requires_action',
      targetDate: null,
      private: false
    })

    // Opening Tactical Goal detail modal does not show Strategic Goal selector while disabled
    act(() => {
      container.querySelector<HTMLButtonElement>('.org-card-title-btn')!.click()
    })
    await flush()
    expect(container.querySelector('select[aria-label="Strategic Goal"]')).toBeNull()
    act(() => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click()
    })
    await flush()

    // Mount Settings tab: both toggles start off
    const settingsHost = document.createElement('div')
    document.body.appendChild(settingsHost)
    const settingsCtx: SettingsTabExtensionContext = {
      kind: 'settingsTab',
      extensionId: 'piframe-organizer',
      tabId: 'organizer',
      tabKey: 'ext:piframe-organizer:organizer',
      vaultPath: '/tmp/vault',
      projectTrusted: true,
      theme: harness.ctx.theme,
      rpc: harness.ctx.rpc,
      settings: harness.ctx.settings,
      onThemeChange: () => () => {},
      onOpenSettings: () => {},
      onClose: () => {}
    }
    let unmountSettings!: () => void
    act(() => {
      unmountSettings = mountSettings(settingsHost, settingsCtx)
    })
    await flush()

    const goalsToggle = settingsHost.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Enable Strategic Goals"]'
    )!
    const purposesToggle = settingsHost.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Enable Purposes"]'
    )!
    expect(goalsToggle.getAttribute('aria-checked')).toBe('false')
    expect(purposesToggle.getAttribute('aria-checked')).toBe('false')
    // Purposes toggle is disabled until Strategic Goals is enabled
    expect(purposesToggle.disabled).toBe(true)

    // 1. Enable Strategic Goals -> unlocks Purposes toggle, live-reveals Strategic Goals shelf (with Show archived in its top row) & + Strategic Goal
    act(() => {
      goalsToggle.click()
    })
    await flush()
    expect(goalsToggle.getAttribute('aria-checked')).toBe('true')
    expect(purposesToggle.disabled).toBe(false)
    expect(container.querySelector('.org-goals-row')).not.toBeNull()
    expect(
      container.querySelector('.org-goals-row button[role="switch"][aria-label="Show archived"]')
    ).not.toBeNull()
    expect(
      container.querySelector('.org-board-head button[role="switch"][aria-label="Show archived"]')
    ).toBeNull()

    // Create an orphaned Strategic Goal (still no Purpose selector offered while Purposes is off)
    const addGoalBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.org-header-actions button')
    ).find((b) => b.textContent?.trim() === 'Strategic Goal')!
    expect(addGoalBtn).toBeTruthy()
    act(() => {
      addGoalBtn.click()
    })
    await flush()
    const goalDialog = container.querySelector<HTMLElement>('.org-create-dialog')!
    expect(goalDialog.textContent).not.toContain('Purpose')
    act(() => {
      setInputValue(goalDialog.querySelector<HTMLInputElement>('input')!, 'Orphan Strategy')
    })
    act(() => {
      goalDialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click()
    })
    await flush()
    expect(harness.rpcCall).toHaveBeenCalledWith('organizer.createGoal', {
      purposeId: null,
      title: 'Orphan Strategy',
      targetDate: null,
      private: false
    })

    // Tactical Goal modal now offers optional Strategic Goal selector
    act(() => {
      container.querySelector<HTMLButtonElement>('.org-card-title-btn')!.click()
    })
    await flush()
    expect(container.querySelector('select[aria-label="Strategic Goal"]')).not.toBeNull()
    act(() => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click()
    })
    await flush()

    // 2. Enable Purposes -> live-reveals Purposes shelf (moving Show archived up to Purposes row) & optional Purpose selector
    act(() => {
      purposesToggle.click()
    })
    await flush()
    expect(purposesToggle.getAttribute('aria-checked')).toBe('true')
    expect(container.querySelector('.org-purpose-row')).not.toBeNull()
    expect(
      container.querySelector('.org-purpose-row button[role="switch"][aria-label="Show archived"]')
    ).not.toBeNull()
    expect(
      container.querySelector('.org-goals-row button[role="switch"][aria-label="Show archived"]')
    ).toBeNull()

    // Verify New Strategic Goal modal renders "Purpose (optional)" label and "None" default option
    const addGoalBtnWithPurposes = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.org-header-actions button')
    ).find((b) => b.textContent?.trim() === 'Strategic Goal')!
    act(() => {
      addGoalBtnWithPurposes.click()
    })
    await flush()
    const goalDialogWithPurposes = container.querySelector<HTMLElement>('.org-create-dialog')!
    const purposeField = Array.from(
      goalDialogWithPurposes.querySelectorAll<HTMLElement>('.pf-field')
    ).find((field) => field.querySelector('select'))!
    expect(purposeField.querySelector('.pf-field-label')?.textContent?.trim()).toBe(
      'Purpose (optional)'
    )
    expect(purposeField.querySelector<HTMLOptionElement>('option[value=""]')?.textContent).toBe(
      'None'
    )
    act(() => {
      Array.from(goalDialogWithPurposes.querySelectorAll<HTMLButtonElement>('button'))
        .find((b) => b.textContent?.trim() === 'Cancel')!
        .click()
    })
    await flush()

    act(() => {
      container.querySelector<HTMLButtonElement>('button.org-goal-card')!.click()
    })
    await flush()
    const purposeSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Purpose"]')!
    expect(purposeSelect).toBeTruthy()
    expect(purposeSelect.value).toBe('')
    act(() => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click()
    })
    await flush()

    // 3. Disabling Strategic Goals automatically turns off and disables Purposes too
    act(() => {
      goalsToggle.click()
    })
    await flush()
    expect(goalsToggle.getAttribute('aria-checked')).toBe('false')
    expect(purposesToggle.getAttribute('aria-checked')).toBe('false')
    expect(purposesToggle.disabled).toBe(true)
    expect(container.querySelector('.org-hierarchy')).toBeNull()

    act(() => {
      unmountSettings()
      unmount()
    })
    settingsHost.remove()
  })

  describe('popup origin animations', () => {
    interface RecordedAnimation {
      element: HTMLElement
      keyframes: Keyframe[]
      options: KeyframeAnimationOptions
      cancelled: boolean
      resolve: () => void
      cancel: ReturnType<typeof vi.fn>
    }

    function makeDomRect(left: number, top: number, width: number, height: number): DOMRect {
      return {
        left,
        top,
        width,
        height,
        right: left + width,
        bottom: top + height,
        x: left,
        y: top,
        toJSON: () => ({})
      }
    }

    function installMockWebAnimations() {
      const calls: RecordedAnimation[] = []
      const originalAnimate = Element.prototype.animate

      const animateMock = vi.fn(function (
        this: HTMLElement,
        keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
        options?: number | KeyframeAnimationOptions
      ): Animation {
        let resolveFinished!: () => void
        const finished = new Promise<Animation>((resolve) => {
          resolveFinished = () => resolve(anim)
        })
        const record: RecordedAnimation = {
          element: this,
          keyframes: Array.isArray(keyframes) ? keyframes : [],
          options: typeof options === 'number' ? { duration: options } : (options ?? {}),
          cancelled: false,
          resolve: () => resolveFinished(),
          cancel: vi.fn(() => {
            record.cancelled = true
          })
        }
        const anim = {
          finished,
          cancel: record.cancel
        } as unknown as Animation
        calls.push(record)
        return anim
      })

      Object.defineProperty(Element.prototype, 'animate', {
        configurable: true,
        writable: true,
        value: animateMock
      })

      return {
        calls,
        restore: () => {
          if (originalAnimate === undefined) {
            delete (Element.prototype as { animate?: unknown }).animate
          } else {
            Object.defineProperty(Element.prototype, 'animate', {
              configurable: true,
              writable: true,
              value: originalAnimate
            })
          }
        }
      }
    }

    function stubOrganizerRects() {
      return vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: HTMLElement
      ): DOMRect {
        if (this.classList.contains('org-root')) return makeDomRect(0, 0, 1200, 800)
        if (this.classList.contains('org-detail-dialog')) return makeDomRect(100, 80, 1000, 640)
        if (this.classList.contains('org-create-dialog')) return makeDomRect(370, 220, 460, 360)
        if (this.getAttribute('data-purpose-id') === 'p1') return makeDomRect(30, 60, 200, 48)
        if (this.getAttribute('data-goal-id') === 'g1') return makeDomRect(260, 120, 220, 56)
        if (this.getAttribute('data-tactical-id') === 't1') {
          const col = this.closest<HTMLElement>('.org-column')
          const state = col?.getAttribute('data-state')
          return state === 'waiting'
            ? makeDomRect(820, 240, 240, 100)
            : makeDomRect(40, 240, 240, 100)
        }
        if (this.getAttribute('data-tactical-id') === 't-priv') {
          return makeDomRect(420, 240, 240, 100)
        }
        if (this.closest('.org-header-actions')) return makeDomRect(980, 12, 120, 28)
        if (this.closest('.org-column-actions')) return makeDomRect(240, 190, 24, 24)
        return makeDomRect(0, 0, 0, 0)
      })
    }

    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('animates card detail open from purpose, goal, and tactical cards and reverses on close', async () => {
      const waapi = installMockWebAnimations()
      stubOrganizerRects()
      const harness = makeHarness({
        snapshot: makeBaseSnapshot(),
        purposesEnabled: true,
        strategicGoalsEnabled: true
      })
      let unmount!: () => void
      act(() => {
        unmount = mountWorkspace(container, harness.ctx)
      })
      await flush()

      try {
        // 1. Tactical card open + close via Close button
        const tacticalCard = container.querySelector<HTMLElement>('[data-tactical-id="t1"]')!
        expect(tacticalCard).toBeTruthy()
        act(() => {
          tacticalCard.click()
        })
        await flush()

        const detailDialog = container.querySelector<HTMLElement>('.org-detail-dialog')!
        const backdrop = container.querySelector<HTMLElement>('.org-modal-backdrop')!
        const openDialogCall = waapi.calls.find((c) => c.element === detailDialog)!
        const openBackdropCall = waapi.calls.find((c) => c.element === backdrop)!
        expect(openDialogCall).toBeTruthy()
        expect(openDialogCall.options.duration).toBe(160)
        expect(String(openDialogCall.keyframes[0]?.transform)).toContain('translate(-440px, -110px)')
        expect(openDialogCall.keyframes[0]?.opacity).toBe(0)
        expect(openDialogCall.keyframes[1]?.transform).toBe('translate(0px, 0px) scale(1)')
        expect(openBackdropCall.options.duration).toBe(140)
        expect(openBackdropCall.keyframes[0]?.opacity).toBe(0)
        expect(openBackdropCall.keyframes[1]?.opacity).toBe(1)

        // Closing starts 175ms reverse animation, disables interaction, and ignores duplicate close triggers
        waapi.calls.length = 0
        act(() => {
          container.querySelector<HTMLButtonElement>('.org-detail-dialog button[aria-label="Close"]')!.click()
        })
        await flush()

        expect(container.querySelector('.org-detail-dialog')).toBeTruthy()
        expect(backdrop.classList.contains('is-closing')).toBe(true)
        expect(detailDialog.hasAttribute('inert')).toBe(true)
        const closeDialogCall = waapi.calls.find((c) => c.element === detailDialog)!
        expect(closeDialogCall).toBeTruthy()
        expect(closeDialogCall.options.duration).toBe(120)
        expect(String(closeDialogCall.keyframes[1]?.transform)).toContain('translate(-440px, -110px)')
        expect(closeDialogCall.keyframes[1]?.opacity).toBe(0)

        // Duplicate Escape and Close clicks mid-close do not restart animation
        const callCountBeforeDup = waapi.calls.length
        act(() => {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
          container.querySelector<HTMLButtonElement>('.org-detail-dialog button[aria-label="Close"]')!.click()
        })
        await flush()
        expect(waapi.calls.length).toBe(callCountBeforeDup)
        expect(container.querySelector('.org-detail-dialog')).toBeTruthy()

        // Resolving close animation unmounts the dialog
        act(() => {
          closeDialogCall.resolve()
        })
        await flush()
        expect(container.querySelector('.org-detail-dialog')).toBeNull()

        // 2. Purpose card has data-purpose-id and animates from its origin
        waapi.calls.length = 0
        const purposeCard = container.querySelector<HTMLElement>('[data-purpose-id="p1"]')!
        expect(purposeCard).toBeTruthy()
        act(() => {
          purposeCard.click()
        })
        await flush()
        const purposeOpenCall = waapi.calls.find((c) =>
          c.element.classList.contains('org-detail-dialog')
        )!
        expect(String(purposeOpenCall.keyframes[0]?.transform)).toContain('translate(-470px, -316px)')
        act(() => {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        })
        await flush()
        const purposeCloseCall = [...waapi.calls]
          .reverse()
          .find((c) => c.element.classList.contains('org-detail-dialog'))!
        act(() => {
          purposeCloseCall.resolve()
        })
        await flush()
        expect(container.querySelector('.org-detail-dialog')).toBeNull()

        // 3. Strategic Goal card has data-goal-id and animates from its origin
        waapi.calls.length = 0
        const goalCard = container.querySelector<HTMLElement>('[data-goal-id="g1"]')!
        expect(goalCard).toBeTruthy()
        act(() => {
          goalCard.click()
        })
        await flush()
        const goalOpenCall = waapi.calls.find((c) =>
          c.element.classList.contains('org-detail-dialog')
        )!
        expect(String(goalOpenCall.keyframes[0]?.transform)).toContain('translate(-230px, -252px)')
      } finally {
        act(() => unmount())
        waapi.restore()
      }
    })

    it('re-targets close animation when a card moves columns and falls back when archived away', async () => {
      const waapi = installMockWebAnimations()
      stubOrganizerRects()
      const harness = makeHarness({
        snapshot: makeBaseSnapshot(),
        purposesEnabled: true,
        strategicGoalsEnabled: true
      })
      let unmount!: () => void
      act(() => {
        unmount = mountWorkspace(container, harness.ctx)
      })
      await flush()

      try {
        // Open t1 in requires_action (left: 40, cx: 160, dx: -440)
        act(() => {
          container.querySelector<HTMLElement>('[data-tactical-id="t1"]')!.click()
        })
        await flush()

        // Move t1 to waiting column (left: 820, cx: 940, dx: +340)
        const stateSelect = container.querySelector<HTMLSelectElement>('select[aria-label="State"]')!
        act(() => {
          setSelectValue(stateSelect, 'waiting')
        })
        await flush()

        waapi.calls.length = 0
        act(() => {
          container.querySelector<HTMLButtonElement>('.org-detail-dialog button[aria-label="Close"]')!.click()
        })
        await flush()

        const movedCloseCall = waapi.calls.find((c) =>
          c.element.classList.contains('org-detail-dialog')
        )!
        expect(String(movedCloseCall.keyframes[1]?.transform)).toContain('translate(340px, -110px)')
        act(() => {
          movedCloseCall.resolve()
        })
        await flush()
        expect(container.querySelector('.org-detail-dialog')).toBeNull()

        // Re-open t1, then archive it (hidden from board since Show archived is off) -> centered fallback
        act(() => {
          container.querySelector<HTMLElement>('[data-tactical-id="t1"]')!.click()
        })
        await flush()
        act(() => {
          container
            .querySelector<HTMLButtonElement>('.org-detail-dialog button[aria-label="More actions"]')!
            .click()
        })
        await flush()
        const archiveBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('.pf-menu-item')).find(
          (item) => item.textContent?.includes('Archive')
        )!
        act(() => {
          archiveBtn.click()
        })
        await flush()

        waapi.calls.length = 0
        act(() => {
          container.querySelector<HTMLButtonElement>('.org-detail-dialog button[aria-label="Close"]')!.click()
        })
        await flush()
        const fallbackCloseCall = waapi.calls.find((c) =>
          c.element.classList.contains('org-detail-dialog')
        )!
        expect(fallbackCloseCall.keyframes[1]?.transform).toBe('translate(0px, 0px) scale(0.95)')
      } finally {
        act(() => unmount())
        waapi.restore()
      }
    })

    it('unmounts private card modal immediately on privacy lock without running close animation', async () => {
      const waapi = installMockWebAnimations()
      stubOrganizerRects()
      const harness = makeHarness({ snapshot: makeBaseSnapshot() })
      let unmount!: () => void
      act(() => {
        unmount = mountWorkspace(container, harness.ctx)
      })
      await flush()

      try {
        act(() => {
          container.querySelector<HTMLElement>('[data-tactical-id="t-priv"]')!.click()
        })
        await flush()
        expect(container.querySelector('.org-detail-dialog')).toBeTruthy()

        waapi.calls.length = 0
        act(() => {
          harness.emitFileLayerStatus({
            registered: true,
            extensionId: 'piframe-private',
            label: 'Private Files',
            initialized: true,
            locked: true,
            promptEntryUrl: null,
            protectedFileCount: 1
          })
        })
        await flush()

        expect(container.querySelector('.org-detail-dialog')).toBeNull()
        expect(waapi.calls).toHaveLength(0)
      } finally {
        act(() => unmount())
        waapi.restore()
      }
    })

    it('skips WAAPI animations and unmounts immediately when prefers-reduced-motion is enabled', async () => {
      const waapi = installMockWebAnimations()
      stubOrganizerRects()
      vi.spyOn(window, 'matchMedia').mockReturnValue({
        matches: true
      } as MediaQueryList)
      const harness = makeHarness({ snapshot: makeBaseSnapshot() })
      let unmount!: () => void
      act(() => {
        unmount = mountWorkspace(container, harness.ctx)
      })
      await flush()

      try {
        act(() => {
          container.querySelector<HTMLElement>('[data-tactical-id="t1"]')!.click()
        })
        await flush()
        expect(container.querySelector('.org-detail-dialog')).toBeTruthy()
        expect(waapi.calls).toHaveLength(0)

        act(() => {
          container.querySelector<HTMLButtonElement>('.org-detail-dialog button[aria-label="Close"]')!.click()
        })
        await flush()
        expect(container.querySelector('.org-detail-dialog')).toBeNull()
        expect(waapi.calls).toHaveLength(0)
      } finally {
        act(() => unmount())
        waapi.restore()
      }
    })

    it('animates create modal open from header and column + buttons and reverses on Cancel, Escape, and submit', async () => {
      const waapi = installMockWebAnimations()
      stubOrganizerRects()
      const harness = makeHarness({
        snapshot: makeBaseSnapshot(),
        purposesEnabled: true,
        strategicGoalsEnabled: true
      })
      let unmount!: () => void
      act(() => {
        unmount = mountWorkspace(container, harness.ctx)
      })
      await flush()

      try {
        // 1. Header "+ Tactical Goal" button (left: 980, top: 12, 120x28 -> cx 1040, cy 26; dialog cx 600, cy 400 -> dx +440, dy -374)
        const addTacticalBtn = Array.from(
          container.querySelectorAll<HTMLButtonElement>('.org-header-actions button')
        ).find((b) => b.textContent?.trim() === 'Tactical Goal')!
        expect(addTacticalBtn).toBeTruthy()
        act(() => {
          addTacticalBtn.click()
        })
        await flush()

        const createDialog = container.querySelector<HTMLElement>('.org-create-dialog')!
        const backdrop = container.querySelector<HTMLElement>('.org-modal-backdrop')!
        const openDialogCall = waapi.calls.find((c) => c.element === createDialog)!
        const openBackdropCall = waapi.calls.find((c) => c.element === backdrop)!
        expect(openDialogCall).toBeTruthy()
        expect(openDialogCall.options.duration).toBe(160)
        expect(String(openDialogCall.keyframes[0]?.transform)).toContain('translate(440px, -374px)')
        expect(openDialogCall.keyframes[0]?.opacity).toBe(0)
        expect(openBackdropCall.options.duration).toBe(140)

        // Cancel starts 175ms reverse animation back to button, disables interaction, and ignores duplicate Escape/Cancel
        waapi.calls.length = 0
        const cancelBtn = Array.from(
          createDialog.querySelectorAll<HTMLButtonElement>('button')
        ).find((b) => b.textContent?.trim() === 'Cancel')!
        act(() => {
          cancelBtn.click()
        })
        await flush()

        expect(container.querySelector('.org-create-dialog')).toBeTruthy()
        expect(backdrop.classList.contains('is-closing')).toBe(true)
        expect(createDialog.hasAttribute('inert')).toBe(true)
        const closeCall = waapi.calls.find((c) => c.element === createDialog)!
        expect(closeCall).toBeTruthy()
        expect(closeCall.options.duration).toBe(120)
        expect(String(closeCall.keyframes[1]?.transform)).toContain('translate(440px, -374px)')

        const countBeforeDup = waapi.calls.length
        act(() => {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
          cancelBtn.click()
        })
        await flush()
        expect(waapi.calls.length).toBe(countBeforeDup)

        act(() => {
          closeCall.resolve()
        })
        await flush()
        expect(container.querySelector('.org-create-dialog')).toBeNull()

        // 2. Column "+" button (left: 240, top: 190, 24x24 -> cx 252, cy 202; dialog cx 600, cy 400 -> dx -348, dy -198)
        waapi.calls.length = 0
        const quickCreateBtn = container.querySelector<HTMLButtonElement>(
          'button[aria-label="Add tactical goal to Requires action"]'
        )!
        act(() => {
          quickCreateBtn.click()
        })
        await flush()

        const colCreateDialog = container.querySelector<HTMLElement>('.org-create-dialog')!
        const colOpenCall = waapi.calls.find((c) => c.element === colCreateDialog)!
        expect(colOpenCall).toBeTruthy()
        expect(String(colOpenCall.keyframes[0]?.transform)).toContain('translate(-348px, -198px)')

        // Submitting form runs 175ms close animation before unmounting
        waapi.calls.length = 0
        act(() => {
          setInputValue(colCreateDialog.querySelector<HTMLInputElement>('input')!, 'Animated Task')
        })
        act(() => {
          colCreateDialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click()
        })
        await flush()

        expect(container.querySelector('.org-create-dialog')).toBeTruthy()
        const submitCloseCall = waapi.calls.find((c) => c.element === colCreateDialog)!
        expect(submitCloseCall).toBeTruthy()
        expect(submitCloseCall.options.duration).toBe(120)
        act(() => {
          submitCloseCall.resolve()
        })
        await flush()
        expect(container.querySelector('.org-create-dialog')).toBeNull()
      } finally {
        act(() => unmount())
        waapi.restore()
      }
    })

    it('reopens the same card cleanly if clicked mid-close without letting the stale close finish dismiss it', async () => {
      const waapi = installMockWebAnimations()
      stubOrganizerRects()
      const harness = makeHarness({ snapshot: makeBaseSnapshot() })
      let unmount!: () => void
      act(() => {
        unmount = mountWorkspace(container, harness.ctx)
      })
      await flush()

      try {
        const card = container.querySelector<HTMLElement>('[data-tactical-id="t1"]')!
        act(() => {
          card.click()
        })
        await flush()

        // Start closing
        waapi.calls.length = 0
        act(() => {
          container
            .querySelector<HTMLButtonElement>('.org-detail-dialog button[aria-label="Close"]')!
            .click()
        })
        await flush()

        const staleCloseCall = waapi.calls.find((c) =>
          c.element.classList.contains('org-detail-dialog')
        )!
        expect(staleCloseCall).toBeTruthy()
        expect(container.querySelector('.org-modal-backdrop')?.classList.contains('is-closing')).toBe(
          true
        )

        // Click the exact same card again mid-close
        waapi.calls.length = 0
        act(() => {
          card.click()
        })
        await flush()

        expect(staleCloseCall.cancelled).toBe(true)
        const reopenCall = waapi.calls.find((c) =>
          c.element.classList.contains('org-detail-dialog')
        )!
        expect(reopenCall).toBeTruthy()
        expect(reopenCall.options.duration).toBe(160)
        expect(container.querySelector('.org-modal-backdrop')?.classList.contains('is-closing')).toBe(
          false
        )

        // Even if the stale close promise settles afterward, the reopened dialog remains open
        act(() => {
          staleCloseCall.resolve()
        })
        await flush()
        expect(container.querySelector('.org-detail-dialog')).toBeTruthy()
      } finally {
        act(() => unmount())
        waapi.restore()
      }
    })

    it('blocks dismissing CreateItemModal while submitting so a pending submit cannot race with close', async () => {
      const waapi = installMockWebAnimations()
      stubOrganizerRects()
      const harness = makeHarness({ snapshot: makeBaseSnapshot() })
      let resolveCreate!: () => void
      const baseImpl = harness.rpcCall.getMockImplementation()!
      harness.rpcCall.mockImplementation(async (method: string, params?: unknown) => {
        if (method === 'organizer.createTactical') {
          await new Promise<void>((resolve) => {
            resolveCreate = resolve
          })
          return { id: 't-new' }
        }
        return baseImpl(method, params)
      })

      let unmount!: () => void
      act(() => {
        unmount = mountWorkspace(container, harness.ctx)
      })
      await flush()

      try {
        const addBtn = Array.from(
          container.querySelectorAll<HTMLButtonElement>('.org-header-actions button')
        ).find((b) => b.textContent?.trim() === 'Tactical Goal')!
        act(() => {
          addBtn.click()
        })
        await flush()

        const dialog = container.querySelector<HTMLElement>('.org-create-dialog')!
        const cancelBtn = Array.from(dialog.querySelectorAll<HTMLButtonElement>('button')).find(
          (b) => b.textContent?.trim() === 'Cancel'
        )!
        act(() => {
          setInputValue(dialog.querySelector<HTMLInputElement>('input')!, 'In-flight Task')
        })

        waapi.calls.length = 0
        act(() => {
          dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click()
        })
        await flush()

        // While submitting, Cancel is disabled and Escape / backdrop click do not trigger close
        expect(cancelBtn.disabled).toBe(true)
        act(() => {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
          container
            .querySelector<HTMLElement>('.org-modal-backdrop')!
            .dispatchEvent(new Event('pointerdown', { bubbles: true }))
        })
        await flush()
        expect(waapi.calls).toHaveLength(0)
        expect(container.querySelector('.org-create-dialog')).toBeTruthy()

        // Once submit finishes, close animation runs once and unmounts on finish
        act(() => {
          resolveCreate()
        })
        await flush()
        const closeCall = waapi.calls.find((c) =>
          c.element.classList.contains('org-create-dialog')
        )!
        expect(closeCall).toBeTruthy()
        expect(closeCall.options.duration).toBe(120)
        act(() => {
          closeCall.resolve()
        })
        await flush()
        expect(container.querySelector('.org-create-dialog')).toBeNull()
      } finally {
        act(() => unmount())
        waapi.restore()
      }
    })
  })

  it('allows scrolling past the end of the journal editor with half-height empty overscroll space', async () => {
    const css = readFileSync(
      path.resolve(__dirname, '../src/renderer/styles.css'),
      'utf8'
    )
    expect(css).toMatch(/\.org-journal-editor-body\s*\{[^}]*overflow-y:\s*auto;/s)
    expect(css).toMatch(/\.org-journal-editor-body\s*\{[^}]*container-type:\s*size;/s)
    expect(css).toMatch(/\.org-journal-editor-textarea\s*\{[^}]*field-sizing:\s*content;/s)
    expect(css).toMatch(/\.org-journal-editor-textarea\s*\{[^}]*overflow:\s*hidden;/s)
    expect(css).toMatch(/\.org-journal-editor-spacer\s*\{[^}]*height:\s*50cqh;/s)

    const snapshot = makeBaseSnapshot()
    snapshot.tacticals[0]!.journal = [
      { id: 'j1', timestamp: '2026-12-20T10:00:00.000Z', text: 'First long entry' },
      { id: 'j2', timestamp: '2026-12-21T10:00:00.000Z', text: 'Second long entry' }
    ]
    const harness = makeHarness({ snapshot })

    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    try {
      act(() => {
        container.querySelector<HTMLButtonElement>('.org-card-title-btn')!.click()
      })
      await flush()

      const body = container.querySelector<HTMLDivElement>('.org-journal-editor-body')!
      const textarea = body.querySelector<HTMLTextAreaElement>('.org-journal-editor-textarea')!
      const spacer = body.querySelector<HTMLDivElement>('.org-journal-editor-spacer')!
      expect(body).toBeTruthy()
      expect(textarea).toBeTruthy()
      expect(spacer).toBeTruthy()
      expect(spacer.getAttribute('aria-hidden')).toBe('true')
      expect(textarea.nextElementSibling).toBe(spacer)

      // Type text and click in the empty overscroll area below the textarea:
      // focuses textarea without scrolling and places caret at the end.
      act(() => {
        setTextareaValue(textarea, 'Draft note')
      })
      textarea.blur()
      const focusSpy = vi.spyOn(textarea, 'focus')
      Object.defineProperty(body, 'clientWidth', { value: 500, configurable: true })
      Object.defineProperty(body, 'clientHeight', { value: 400, configurable: true })
      vi.spyOn(body, 'getBoundingClientRect').mockReturnValue({
        left: 100,
        top: 50,
        right: 615,
        bottom: 450,
        width: 515,
        height: 400,
        x: 100,
        y: 50,
        toJSON: () => ({})
      })

      // Clicking on the vertical scrollbar track (x >= left + clientWidth) should not hijack focus
      const scrollbarDown = new MouseEvent('mousedown', {
        bubbles: true,
        cancelable: true,
        clientX: 608,
        clientY: 200
      })
      act(() => {
        body.dispatchEvent(scrollbarDown)
      })
      expect(scrollbarDown.defaultPrevented).toBe(false)
      expect(focusSpy).not.toHaveBeenCalled()

      // Clicking inside the empty content area focuses textarea with preventScroll and moves caret to end
      const contentDown = new MouseEvent('mousedown', {
        bubbles: true,
        cancelable: true,
        clientX: 250,
        clientY: 360
      })
      act(() => {
        body.dispatchEvent(contentDown)
      })
      expect(contentDown.defaultPrevented).toBe(true)
      expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true })
      expect(textarea.selectionStart).toBe('Draft note'.length)
      expect(textarea.selectionEnd).toBe('Draft note'.length)

      // Scroll down, type more text -> scrollTop is preserved; switching entries resets scrollTop to 0
      body.scrollTop = 240
      act(() => {
        setTextareaValue(textarea, 'Draft note with more text')
      })
      expect(body.scrollTop).toBe(240)

      const entries = container.querySelectorAll<HTMLElement>('.org-journal-entry')
      act(() => {
        entries[0]!.click()
      })
      await flush()
      expect(body.scrollTop).toBe(0)
    } finally {
      act(() => unmount())
    }
  })

  it('dims the dragged tactical card and shows an insert line marker at the target landing slot without highlighting column borders', async () => {
    const css = readFileSync(
      path.resolve(__dirname, '../src/renderer/styles.css'),
      'utf8'
    )
    expect(css).not.toContain('.org-column.is-drop-target')
    expect(css).toMatch(/\.org-drop-indicator\s*\{[^}]*height:\s*0;[^}]*pointer-events:\s*none;/s)
    expect(css).toMatch(/\.org-drop-indicator::after\s*\{[^}]*background:\s*var\(--accent\);/s)
    // Dragging opacity must override archived opacity so archived cards also dim while dragging
    expect(css.indexOf('.org-card.is-dragging')).toBeGreaterThan(
      css.indexOf('.org-card.is-archived')
    )

    const makeDataTransfer = (initial: Record<string, string> = {}) => {
      const store = new Map<string, string>(Object.entries(initial))
      return {
        effectAllowed: 'none',
        dropEffect: 'none',
        setData: (type: string, value: string) => {
          store.set(type, value)
        },
        getData: (type: string) => store.get(type) ?? ''
      }
    }

    const dispatchDrag = (
      target: EventTarget,
      type: 'dragstart' | 'dragover' | 'dragleave' | 'drop' | 'dragend',
      dataTransfer: ReturnType<typeof makeDataTransfer>,
      relatedTarget: EventTarget | null = null
    ) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'dataTransfer', { value: dataTransfer, configurable: true })
      if (type === 'dragleave') {
        Object.defineProperty(event, 'relatedTarget', { value: relatedTarget, configurable: true })
      }
      target.dispatchEvent(event)
      return event
    }

    const snap = makeBaseSnapshot()
    snap.tacticals = [
      {
        id: 't-early',
        strategicGoalId: 'g1',
        title: 'Early Action',
        objective: '',
        result: '',
        targetDate: '2026-12-20',
        state: 'requires_action',
        status: 'active',
        associations: [],
        actions: [],
        journal: [],
        private: false,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z'
      },
      {
        id: 't-mid',
        strategicGoalId: 'g1',
        title: 'Mid Action',
        objective: '',
        result: '',
        targetDate: '2027-01-15',
        state: 'requires_action',
        status: 'active',
        associations: [],
        actions: [],
        journal: [],
        private: false,
        createdAt: '2026-12-02T00:00:00.000Z',
        updatedAt: '2026-12-02T00:00:00.000Z'
      },
      {
        id: 't-undated',
        strategicGoalId: 'g1',
        title: 'Undated Action',
        objective: '',
        result: '',
        targetDate: null,
        state: 'requires_action',
        status: 'active',
        associations: [],
        actions: [],
        journal: [],
        private: false,
        createdAt: '2026-12-03T00:00:00.000Z',
        updatedAt: '2026-12-03T00:00:00.000Z'
      },
      {
        id: 't-r1',
        strategicGoalId: 'g1',
        title: 'Routine Jan 01',
        objective: '',
        result: '',
        targetDate: '2027-01-01',
        state: 'requires_routine',
        status: 'active',
        associations: [],
        actions: [],
        journal: [],
        private: false,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z'
      },
      {
        id: 't-r2',
        strategicGoalId: 'g1',
        title: 'Routine Feb 01',
        objective: '',
        result: '',
        targetDate: '2027-02-01',
        state: 'requires_routine',
        status: 'active',
        associations: [],
        actions: [],
        journal: [],
        private: false,
        createdAt: '2026-12-02T00:00:00.000Z',
        updatedAt: '2026-12-02T00:00:00.000Z'
      }
    ]

    const harness = makeHarness({ snapshot: snap })
    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    try {
      const actionCol = container.querySelector<HTMLElement>(
        '.org-column[data-state="requires_action"]'
      )!
      const routineCol = container.querySelector<HTMLElement>(
        '.org-column[data-state="requires_routine"]'
      )!
      const waitingCol = container.querySelector<HTMLElement>(
        '.org-column[data-state="waiting"]'
      )!

      // 1. Drag "Mid Action" (2027-01-15): should dim in original column,
      // show no column border highlight, and insert between Routine Jan 01 and Routine Feb 01 (index 1).
      const midCard = actionCol.querySelector<HTMLElement>('[data-tactical-id="t-mid"]')!
      const dtMid = makeDataTransfer()
      act(() => {
        dispatchDrag(midCard, 'dragstart', dtMid)
      })
      expect(midCard.classList.contains('is-dragging')).toBe(true)

      // Dragging over its own column shows no indicator and no column border highlight
      act(() => {
        dispatchDrag(actionCol, 'dragover', dtMid)
      })
      expect(actionCol.classList.contains('is-drop-target')).toBe(false)
      expect(actionCol.querySelector('.org-drop-indicator')).toBeNull()

      // Dragging over "Requires routine" places indicator at index 1 (between t-r1 and t-r2)
      act(() => {
        dispatchDrag(routineCol, 'dragover', dtMid)
      })
      expect(routineCol.classList.contains('is-drop-target')).toBe(false)
      const routineBodyChildren = Array.from(
        routineCol.querySelector<HTMLElement>('.org-column-body')!.children
      )
      expect(
        routineBodyChildren.map(
          (el) => el.getAttribute('data-tactical-id') ?? el.className
        )
      ).toEqual(['t-r1', 'org-drop-indicator', 't-r2'])
      expect(
        routineCol.querySelector('.org-drop-indicator')?.getAttribute('data-drop-index')
      ).toBe('1')

      // Dragging over empty "Waiting" column places indicator at index 0 before empty notice
      act(() => {
        dispatchDrag(routineCol, 'dragleave', dtMid, waitingCol)
        dispatchDrag(waitingCol, 'dragover', dtMid)
      })
      expect(routineCol.querySelector('.org-drop-indicator')).toBeNull()
      expect(waitingCol.classList.contains('is-drop-target')).toBe(false)
      const waitingBodyChildren = Array.from(
        waitingCol.querySelector<HTMLElement>('.org-column-body')!.children
      )
      expect(waitingBodyChildren.map((el) => el.className)).toEqual([
        'org-drop-indicator',
        'org-column-empty'
      ])

      // Leaving the target column clears the indicator
      act(() => {
        dispatchDrag(waitingCol, 'dragleave', dtMid, null)
      })
      expect(waitingCol.querySelector('.org-drop-indicator')).toBeNull()

      // Ending drag clears dimmed state
      act(() => {
        dispatchDrag(midCard, 'dragend', dtMid)
      })
      expect(midCard.classList.contains('is-dragging')).toBe(false)

      // 2. Drag "Early Action" (2026-12-20): lands at index 0 (before t-r1) in Requires routine
      const earlyCard = actionCol.querySelector<HTMLElement>('[data-tactical-id="t-early"]')!
      const dtEarly = makeDataTransfer()
      act(() => {
        dispatchDrag(earlyCard, 'dragstart', dtEarly)
        dispatchDrag(routineCol, 'dragover', dtEarly)
      })
      expect(
        Array.from(routineCol.querySelector<HTMLElement>('.org-column-body')!.children).map(
          (el) => el.getAttribute('data-tactical-id') ?? el.className
        )
      ).toEqual(['org-drop-indicator', 't-r1', 't-r2'])

      act(() => {
        dispatchDrag(earlyCard, 'dragend', dtEarly)
      })

      // 3. Drag "Undated Action" (null targetDate): lands at index 2 (after t-r2) and drops cleanly
      const undatedCard = actionCol.querySelector<HTMLElement>('[data-tactical-id="t-undated"]')!
      const dtUndated = makeDataTransfer()
      act(() => {
        dispatchDrag(undatedCard, 'dragstart', dtUndated)
        dispatchDrag(routineCol, 'dragover', dtUndated)
      })
      expect(
        Array.from(routineCol.querySelector<HTMLElement>('.org-column-body')!.children).map(
          (el) => el.getAttribute('data-tactical-id') ?? el.className
        )
      ).toEqual(['t-r1', 't-r2', 'org-drop-indicator'])

      act(() => {
        dispatchDrag(routineCol, 'drop', dtUndated)
      })
      await flush()

      expect(routineCol.querySelector('.org-drop-indicator')).toBeNull()
      expect(undatedCard.classList.contains('is-dragging')).toBe(false)
      expect(harness.rpcCall).toHaveBeenCalledWith('organizer.updateTactical', {
        id: 't-undated',
        state: 'requires_routine'
      })
    } finally {
      act(() => unmount())
    }
  })

  it('renders Action planned as the 2nd default column and shows urgency dots on card title rows only for planned actions', async () => {
    const css = readFileSync(
      path.resolve(__dirname, '../src/renderer/styles.css'),
      'utf8'
    )
    expect(css).toMatch(/\.org-card-title-btn\s*\{[^}]*flex:\s*1 1 auto;[^}]*text-overflow:\s*ellipsis;/s)
    expect(css).toMatch(/\.org-card-action-dot\s*\{[^}]*flex:\s*none;/s)
    expect(css).toMatch(/\.org-card-action-dot\[data-urgency='green'\]\s*\{[^}]*background:\s*var\(--ok\);/s)
    expect(css).toMatch(/\.org-card-action-dot\[data-urgency='yellow'\]\s*\{[^}]*background:\s*var\(--warn\);/s)
    expect(css).toMatch(
      /\.org-card-action-dot\[data-urgency='red'\]\s*\{[^}]*background:\s*var\(--org-action-red/s
    )

    const now = new Date()
    const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n))
    const fmtDate = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
    const fmtDateTime = (d: Date) => `${fmtDate(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`

    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
    const inThreeHours = new Date(now.getTime() + 3 * 60 * 60 * 1000)
    const inThreeDays = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3)
    const iso = now.toISOString()

    const snap = makeBaseSnapshot()
    snap.tacticals = [
      {
        id: 't-none',
        strategicGoalId: null,
        title: 'No Actions Card',
        objective: '',
        result: '',
        targetDate: null,
        state: 'requires_action',
        status: 'active',
        associations: [],
        actions: [],
        journal: [],
        private: false,
        createdAt: iso,
        updatedAt: iso
      },
      {
        id: 't-done-only',
        strategicGoalId: null,
        title: 'Done & Cancelled Only',
        objective: '',
        result: '',
        targetDate: null,
        state: 'requires_action',
        status: 'active',
        associations: [],
        actions: [
          {
            id: 'a1',
            label: 'Past done',
            dueAt: fmtDate(yesterday),
            status: 'done',
            createdAt: iso,
            updatedAt: iso
          },
          {
            id: 'a2',
            label: 'Past cancelled',
            dueAt: fmtDate(yesterday),
            status: 'cancelled',
            createdAt: iso,
            updatedAt: iso
          }
        ],
        journal: [],
        private: false,
        createdAt: iso,
        updatedAt: iso
      },
      {
        id: 't-green',
        strategicGoalId: null,
        title: 'Future Planned Card',
        objective: '',
        result: '',
        targetDate: null,
        state: 'action_planned',
        status: 'active',
        associations: [],
        actions: [
          {
            id: 'a3',
            label: 'Someday check-in',
            dueAt: fmtDate(inThreeDays),
            status: 'planned',
            createdAt: iso,
            updatedAt: iso
          }
        ],
        journal: [],
        private: false,
        createdAt: iso,
        updatedAt: iso
      },
      {
        id: 't-yellow',
        strategicGoalId: null,
        title: 'Soon Planned Card',
        objective: '',
        result: '',
        targetDate: null,
        state: 'action_planned',
        status: 'active',
        associations: [],
        actions: [
          {
            id: 'a4',
            label: 'Call in 3h',
            dueAt: fmtDateTime(inThreeHours),
            status: 'planned',
            createdAt: iso,
            updatedAt: iso
          }
        ],
        journal: [],
        private: false,
        createdAt: iso,
        updatedAt: iso
      },
      {
        id: 't-red',
        strategicGoalId: null,
        title: 'Overdue Planned Card With Very Long Title That Truncates',
        objective: '',
        result: '',
        targetDate: null,
        state: 'action_planned',
        status: 'active',
        associations: [],
        actions: [
          {
            id: 'a5',
            label: 'Future item',
            dueAt: fmtDate(inThreeDays),
            status: 'planned',
            createdAt: iso,
            updatedAt: iso
          },
          {
            id: 'a6',
            label: 'Missed yesterday',
            dueAt: fmtDate(yesterday),
            status: 'planned',
            createdAt: iso,
            updatedAt: iso
          }
        ],
        journal: [],
        private: false,
        createdAt: iso,
        updatedAt: iso
      }
    ]

    const harness = makeHarness({ snapshot: snap })
    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    try {
      const colStates = Array.from(container.querySelectorAll<HTMLElement>('.org-column')).map(
        (el) => el.getAttribute('data-state')
      )
      expect(colStates).toEqual([
        'requires_action',
        'action_planned',
        'requires_routine',
        'waiting'
      ])

      const plannedCol = container.querySelector<HTMLElement>(
        '.org-column[data-state="action_planned"]'
      )!
      expect(plannedCol.querySelector('.org-column-title')?.textContent).toBe('Action planned')

      expect(
        container.querySelector('[data-tactical-id="t-none"] .org-card-action-dot')
      ).toBeNull()
      expect(
        container.querySelector('[data-tactical-id="t-done-only"] .org-card-action-dot')
      ).toBeNull()
      expect(
        container
          .querySelector('[data-tactical-id="t-green"] .org-card-top .org-card-action-dot')
          ?.getAttribute('data-urgency')
      ).toBe('green')
      expect(
        container
          .querySelector('[data-tactical-id="t-yellow"] .org-card-top .org-card-action-dot')
          ?.getAttribute('data-urgency')
      ).toBe('yellow')
      expect(
        container
          .querySelector('[data-tactical-id="t-red"] .org-card-top .org-card-action-dot')
          ?.getAttribute('data-urgency')
      ).toBe('red')
    } finally {
      act(() => unmount())
    }
  })

  it('manages tactical actions under Associations in ItemDetailModal, clears time when date is cleared, updates card dot live, and never auto-changes state', async () => {
    const snap = makeBaseSnapshot()
    const harness = makeHarness({ snapshot: snap })
    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    try {
      // Open "Build Kanban UI" tactical detail modal
      const cardBtn = Array.from(
        container.querySelectorAll<HTMLButtonElement>('.org-card-title-btn')
      ).find((b) => b.textContent?.includes('Build Kanban UI'))!
      act(() => {
        cardBtn.click()
      })
      await flush()

      // State selector includes "Action planned"
      const stateSelect = container.querySelector<HTMLSelectElement>('select[aria-label="State"]')!
      expect(Array.from(stateSelect.options).map((o) => o.value)).toContain('action_planned')

      // Actions section sits directly below Associations in the left column
      const leftCol = container.querySelector<HTMLElement>('.org-detail-col--left')!
      const sections = Array.from(leftCol.querySelectorAll<HTMLElement>('[data-field]')).map((el) =>
        el.getAttribute('data-field')
      )
      expect(sections.indexOf('actions')).toBe(sections.indexOf('associations') + 1)

      const actionsSection = leftCol.querySelector<HTMLElement>('[data-field="actions"]')!
      expect(actionsSection).toBeTruthy()
      expect(container.querySelector('[data-tactical-id="t1"] .org-card-action-dot')).toBeNull()

      // Open inline add form via + button
      const addBtn = actionsSection.querySelector<HTMLButtonElement>(
        'button[aria-label="Add action"]'
      )!
      act(() => {
        addBtn.click()
      })
      await flush()

      const labelInput = actionsSection.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Action label"]'
      )!
      const timeInput = actionsSection.querySelector<HTMLButtonElement>(
        'button.pf-time-trigger[aria-label="Action time"]'
      )!
      expect(timeInput.disabled).toBe(true)

      // Add undated planned action -> calls organizer.addAction, shows green dot, keeps state unchanged
      act(() => {
        setTextareaValue(labelInput, 'Draft follow-up email')
      })
      const saveBtn = Array.from(actionsSection.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent?.trim() === 'Add'
      )!
      act(() => {
        saveBtn.click()
      })
      await flush()

      expect(harness.rpcCall).toHaveBeenCalledWith('organizer.addAction', {
        tacticalId: 't1',
        label: 'Draft follow-up email',
        dueAt: null,
        status: 'planned'
      })
      expect(actionsSection.textContent).toContain('Draft follow-up email')
      expect(
        container
          .querySelector('[data-tactical-id="t1"] .org-card-action-dot')
          ?.getAttribute('data-urgency')
      ).toBe('green')
      expect(stateSelect.value).toBe('requires_action')

      // Action card has no dot, no edit button, × in the top-right header, click-to-edit title,
      // and a DatePicker dropdown right away (with urgency color on the schedule row).
      const actionRow = actionsSection.querySelector<HTMLElement>('.org-action-row[data-action-id="act-1"]')!
      expect(actionRow.querySelector('.org-action-dot')).toBeNull()
      expect(actionRow.querySelector('button[aria-label^="Edit "]')).toBeNull()
      expect(
        actionRow.querySelector('.org-action-header button[aria-label="Delete Draft follow-up email"]')
      ).toBeTruthy()
      expect(
        actionRow.querySelector('button.pf-time-trigger[aria-label="Time for Draft follow-up email"]')
      ).toBeNull()

      // Click title directly to edit inline via auto-growing textarea (with hidden measuring twin) and press Enter to save
      const titleDisplay = actionRow.querySelector<HTMLElement>(
        '[role="button"][aria-label="Title for Draft follow-up email"]'
      )!
      act(() => {
        titleDisplay.click()
      })
      await flush()
      const titleInput = actionRow.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Title for Draft follow-up email"]'
      )!
      expect(titleInput).toBeTruthy()
      expect(actionRow.querySelector('textarea.org-autogrow-twin')).toBeTruthy()
      act(() => {
        setTextareaValue(titleInput, 'Send follow-up email')
        titleInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      await flush()
      expect(harness.rpcCall).toHaveBeenCalledWith('organizer.updateAction', {
        tacticalId: 't1',
        actionId: 'act-1',
        label: 'Send follow-up email'
      })

      // Pick Today directly from the card's DatePicker dropdown -> saves immediately, turns card dot & date yellow, reveals optional time input
      const dateTrigger = actionRow.querySelector<HTMLButtonElement>(
        'button[aria-label="Date for Send follow-up email"]'
      )!
      act(() => {
        dateTrigger.click()
      })
      await flush()
      const todayBtn = Array.from(
        document.body.querySelectorAll<HTMLButtonElement>('.pf-date-footer button')
      ).find((b) => b.textContent?.trim() === 'Today')!
      act(() => {
        todayBtn.click()
      })
      await flush()

      expect(
        actionRow.querySelector('.org-action-schedule-row')?.getAttribute('data-urgency')
      ).toBe('yellow')
      expect(
        container
          .querySelector('[data-tactical-id="t1"] .org-card-action-dot')
          ?.getAttribute('data-urgency')
      ).toBe('yellow')

      const rowTimeTrigger = actionRow.querySelector<HTMLButtonElement>(
        'button.pf-time-trigger[aria-label="Time for Send follow-up email"]'
      )!
      expect(rowTimeTrigger).toBeTruthy()
      act(() => {
        rowTimeTrigger.click()
      })
      await flush()
      const timePopover = document.body.querySelector<HTMLElement>('.pf-popover.pf-time-popover')!
      expect(timePopover).toBeTruthy()
      act(() => {
        timePopover.querySelector<HTMLButtonElement>('button[data-hour="15"]')!.click()
      })
      await flush()
      act(() => {
        timePopover.querySelector<HTMLButtonElement>('button[data-minute="30"]')!.click()
      })
      await flush()
      expect(harness.rpcCall).toHaveBeenCalledWith(
        'organizer.updateAction',
        expect.objectContaining({
          tacticalId: 't1',
          actionId: 'act-1',
          dueAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T15:30$/)
        })
      )
      // Close time popover
      act(() => {
        rowTimeTrigger.click()
      })
      await flush()

      // Clearing date directly via DatePicker Clear clears dueAt to null and hides time picker
      act(() => {
        dateTrigger.click()
      })
      await flush()
      const clearBtn = Array.from(
        document.body.querySelectorAll<HTMLButtonElement>('.pf-date-footer button')
      ).find((b) => b.textContent?.trim() === 'Clear')!
      act(() => {
        clearBtn.click()
      })
      await flush()
      expect(harness.rpcCall).toHaveBeenCalledWith('organizer.updateAction', {
        tacticalId: 't1',
        actionId: 'act-1',
        dueAt: null
      })
      expect(
        actionRow.querySelector('button.pf-time-trigger[aria-label="Time for Send follow-up email"]')
      ).toBeNull()

      // Inline status change planned -> done clears card dot without changing tactical.state
      const rowStatusSelect = actionsSection.querySelector<HTMLSelectElement>(
        'select[aria-label="Status for Send follow-up email"]'
      )!
      act(() => {
        rowStatusSelect.value = 'done'
        rowStatusSelect.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await flush()

      expect(harness.rpcCall).toHaveBeenCalledWith('organizer.updateAction', {
        tacticalId: 't1',
        actionId: 'act-1',
        status: 'done'
      })
      expect(container.querySelector('[data-tactical-id="t1"] .org-card-action-dot')).toBeNull()
      expect(stateSelect.value).toBe('requires_action')

      // External organizer.changed event adds a past-due planned action -> modal date urgency red & card red dot update live
      const nextSnap = makeBaseSnapshot()
      nextSnap.tacticals[0]!.actions = [
        {
          id: 'act-ext',
          label: 'External overdue step',
          dueAt: '2020-01-01',
          status: 'planned',
          createdAt: '2026-12-29T03:00:00.000Z',
          updatedAt: '2026-12-29T03:00:00.000Z'
        }
      ]
      act(() => {
        harness.setSnapshot(nextSnap)
      })
      await flush()

      expect(actionsSection.textContent).toContain('External overdue step')
      expect(
        actionsSection
          .querySelector('.org-action-row[data-action-id="act-ext"] .org-action-schedule-row')
          ?.getAttribute('data-urgency')
      ).toBe('red')
      expect(
        container
          .querySelector('[data-tactical-id="t1"] .org-card-action-dot')
          ?.getAttribute('data-urgency')
      ).toBe('red')

      // Delete action via top-right × button
      const deleteBtn = actionsSection.querySelector<HTMLButtonElement>(
        '.org-action-header button[aria-label="Delete External overdue step"]'
      )!
      act(() => {
        deleteBtn.click()
      })
      await flush()

      expect(harness.rpcCall).toHaveBeenCalledWith('organizer.deleteAction', {
        tacticalId: 't1',
        actionId: 'act-ext'
      })
      expect(actionsSection.textContent).not.toContain('External overdue step')
      expect(container.querySelector('[data-tactical-id="t1"] .org-card-action-dot')).toBeNull()
    } finally {
      act(() => unmount())
    }
  })

  it('keeps ActionsSection form draft open when Escape dismisses an open DatePicker popover and stacks row/schedule layouts cleanly for narrow left column', async () => {
    const css = readFileSync(
      path.resolve(__dirname, '../src/renderer/styles.css'),
      'utf8'
    )
    expect(css).toMatch(/\.org-action-row\s*\{[^}]*flex-direction:\s*column;/s)
    expect(css).toMatch(/\.org-action-form-schedule\s*\{[^}]*flex-wrap:\s*wrap;/s)
    expect(css).toMatch(/\.org-action-time-input\s*\{[^}]*min-width:\s*116px;/s)
    expect(css).toMatch(/\.org-autogrow-input\s*\{[^}]*resize:\s*none;[^}]*overflow-y:\s*hidden;/s)
    expect(css).toMatch(/\.org-autogrow-input\.is-animated\s*\{[^}]*transition:\s*height\s+/s)
    expect(css).toMatch(/\.org-autogrow-twin\s*\{[^}]*height:\s*0;[^}]*visibility:\s*hidden;/s)

    const snap = makeBaseSnapshot()
    const harness = makeHarness({ snapshot: snap })
    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    try {
      const cardBtn = Array.from(
        container.querySelectorAll<HTMLButtonElement>('.org-card-title-btn')
      ).find((b) => b.textContent?.includes('Build Kanban UI'))!
      act(() => {
        cardBtn.click()
      })
      await flush()

      const actionsSection = container.querySelector<HTMLElement>('[data-field="actions"]')!
      act(() => {
        actionsSection.querySelector<HTMLButtonElement>('button[aria-label="Add action"]')!.click()
      })
      await flush()

      const labelInput = actionsSection.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Action label"]'
      )!
      act(() => {
        setTextareaValue(labelInput, 'Keep this draft')
      })

      // Open DatePicker popover inside the action form
      const dateTrigger = actionsSection.querySelector<HTMLButtonElement>(
        'button[aria-label="Action date"]'
      )!
      act(() => {
        dateTrigger.click()
      })
      await flush()
      expect(dateTrigger.getAttribute('aria-expanded')).toBe('true')
      expect(document.body.querySelector('.pf-date-popover')).toBeTruthy()

      // First Escape (dispatched from the trigger inside the form) must close ONLY the DatePicker,
      // keeping the action form open and preserving the typed draft label.
      act(() => {
        dateTrigger.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
        )
      })
      await flush()

      expect(document.body.querySelector('.pf-date-popover')).toBeNull()
      expect(dateTrigger.getAttribute('aria-expanded')).toBe('false')
      const remainingInput = actionsSection.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Action label"]'
      )
      expect(remainingInput).toBeTruthy()
      expect(remainingInput?.value).toBe('Keep this draft')

      // Second Escape (now with DatePicker closed) closes the action form without closing the modal
      act(() => {
        remainingInput!.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
        )
      })
      await flush()

      expect(actionsSection.querySelector('textarea[aria-label="Action label"]')).toBeNull()
      expect(container.querySelector('.org-detail-dialog')).toBeTruthy()
    } finally {
      act(() => unmount())
    }
  })

  it('gives association and goal chips descender-safe line-height and zero vertical chip padding so letters like g/y/p are not clipped', () => {
    const css = readFileSync(
      path.resolve(__dirname, '../src/renderer/styles.css'),
      'utf8'
    )

    const assocChipBlock = css.match(/\.org-assoc-chip,\s*\n\.org-assoc-chip-measure\s*\{([^}]*)\}/)
    expect(assocChipBlock).toBeTruthy()
    const assocLineHeight = assocChipBlock![1].match(/line-height:\s*([0-9.]+)\s*;/)
    expect(assocLineHeight).toBeTruthy()
    expect(Number(assocLineHeight![1])).toBeGreaterThanOrEqual(1.3)

    const goalPillBlock = css.match(/\.org-goal-pill\s*\{([^}]*)\}/)
    expect(goalPillBlock).toBeTruthy()
    const goalLineHeight = goalPillBlock![1].match(/line-height:\s*([0-9.]+)\s*;/)
    expect(goalLineHeight).toBeTruthy()
    expect(Number(goalLineHeight![1])).toBeGreaterThanOrEqual(1.3)

    const assocRowBlock = css.match(/\.org-assoc-row\s*\{([^}]*)\}/)
    expect(assocRowBlock).toBeTruthy()
    expect(assocRowBlock![1]).toMatch(/padding:\s*0\s+/)

    const assocRowChipBlock = css.match(/\.org-assoc-row\s+\.org-assoc-chip\s*\{([^}]*)\}/)
    expect(assocRowChipBlock).toBeTruthy()
    expect(assocRowChipBlock![1]).toMatch(/padding:\s*0\s+/)
  })

  it('toggles slide-down journal search to the left of + in all card types with journals, filters entries, and Escape closes only search', async () => {
    const css = readFileSync(
      path.resolve(__dirname, '../src/renderer/styles.css'),
      'utf8'
    )
    expect(css).toMatch(/\.org-journal-search-shell\s*\{[^}]*grid-template-rows:\s*0fr;/s)
    expect(css).toMatch(/\.org-journal-search-shell\[data-open='true'\]\s*\{[^}]*grid-template-rows:\s*1fr;/s)
    expect(css).toMatch(/\.org-journal-search-shell-inner\s*\{[^}]*transform:\s*translateY\(-6px\)\s*scale\(0\.985\);/s)

    const snap = makeBaseSnapshot()
    snap.purposes[0]!.journal = [
      { id: 'pj1', timestamp: '2026-04-10T09:00:00.000Z', text: 'Quarterly reflection\nHidden second-line insight' },
      { id: 'pj2', timestamp: '2026-05-15T14:30:00.000Z', text: 'Reviewed long-term focus' }
    ]
    snap.goals[0]!.journal = [
      { id: 'gj1', timestamp: '2026-06-01T12:00:00.000Z', text: 'Goal checkpoint alpha' }
    ]
    snap.tacticals[0]!.journal = [
      { id: 'tj1', timestamp: '2026-07-02T08:00:00.000Z', text: 'Started prototype\nDeep benchmark numbers' },
      { id: 'tj2', timestamp: '2026-08-20T16:45:00.000Z', text: 'Shipped polish pass' }
    ]

    const harness = makeHarness({
      snapshot: snap,
      purposesEnabled: true,
      strategicGoalsEnabled: true
    })
    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    try {
      // 1. Tactical card detail modal: verify search button placement, slide-down, filtering, clear, and Escape
      const tacticalBtn = Array.from(
        container.querySelectorAll<HTMLButtonElement>('.org-card-title-btn')
      ).find((b) => b.textContent?.includes('Build Kanban UI'))!
      act(() => {
        tacticalBtn.click()
      })
      await flush()

      const history = container.querySelector<HTMLElement>('.org-journal-history')!
      expect(history).toBeTruthy()
      const actionButtons = Array.from(
        history.querySelectorAll<HTMLButtonElement>('.org-journal-history-actions button')
      )
      expect(actionButtons.map((b) => b.getAttribute('aria-label'))).toEqual([
        'Search journal entries',
        'New journal entry'
      ])

      const searchToggle = actionButtons[0]!
      const searchShell = history.querySelector<HTMLElement>('.org-journal-search-shell')!
      expect(searchShell.getAttribute('data-open')).toBe('false')
      expect(searchShell.getAttribute('aria-hidden')).toBe('true')
      expect(searchToggle.getAttribute('aria-expanded')).toBe('false')

      // Open slide-down search -> input focuses automatically
      act(() => {
        searchToggle.click()
      })
      await flush()

      expect(searchShell.getAttribute('data-open')).toBe('true')
      expect(searchShell.getAttribute('aria-hidden')).toBeNull()
      expect(searchToggle.getAttribute('aria-expanded')).toBe('true')
      const searchInput = history.querySelector<HTMLInputElement>(
        'input[aria-label="Search journal entries"]'
      )!
      expect(searchInput).toBeTruthy()
      expect(document.activeElement).toBe(searchInput)

      // Matches text on lines beyond the first-line preview
      act(() => {
        setInputValue(searchInput, 'benchmark numbers')
      })
      await flush()
      expect(
        Array.from(history.querySelectorAll('.org-journal-entry-text')).map((el) => el.textContent)
      ).toEqual(['Started prototype…'])

      // Non-matching query shows empty search message
      act(() => {
        setInputValue(searchInput, 'no-such-journal-term')
      })
      await flush()
      expect(history.querySelector('.org-journal-empty')?.textContent).toBe(
        'No matching journal entries.'
      )

      // Clear button resets query and keeps focus in the search input
      const clearBtn = history.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]')!
      expect(clearBtn).toBeTruthy()
      act(() => {
        clearBtn.click()
      })
      await flush()
      expect(searchInput.value).toBe('')
      expect(document.activeElement).toBe(searchInput)
      expect(history.querySelectorAll('.org-journal-entry')).toHaveLength(2)

      // Filter again, then press Escape -> closes ONLY journal search, restores all entries, keeps modal open
      act(() => {
        setInputValue(searchInput, 'polish')
      })
      await flush()
      expect(history.querySelectorAll('.org-journal-entry')).toHaveLength(1)

      act(() => {
        searchInput.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
        )
      })
      await flush()

      expect(searchShell.getAttribute('data-open')).toBe('false')
      expect(history.querySelectorAll('.org-journal-entry')).toHaveLength(2)
      expect(container.querySelector('.org-detail-dialog')).toBeTruthy()

      // Close tactical modal
      act(() => {
        container.querySelector<HTMLButtonElement>('.org-detail-header button[aria-label="Close"]')!.click()
      })
      await flush()

      // 2. Strategic Goal card also has the journal search button to the left of +
      const goalCard = container.querySelector<HTMLButtonElement>('.org-goal-card')!
      act(() => {
        goalCard.click()
      })
      await flush()
      const goalHistoryBtns = Array.from(
        container.querySelectorAll<HTMLButtonElement>('.org-journal-history-actions button')
      )
      expect(goalHistoryBtns.map((b) => b.getAttribute('aria-label'))).toEqual([
        'Search journal entries',
        'New journal entry'
      ])
      act(() => {
        container.querySelector<HTMLButtonElement>('.org-detail-header button[aria-label="Close"]')!.click()
      })
      await flush()

      // 3. Purpose card also has the journal search button to the left of +
      const purposeCard = container.querySelector<HTMLButtonElement>('.org-purpose-card')!
      act(() => {
        purposeCard.click()
      })
      await flush()
      const purposeHistoryBtns = Array.from(
        container.querySelectorAll<HTMLButtonElement>('.org-journal-history-actions button')
      )
      expect(purposeHistoryBtns.map((b) => b.getAttribute('aria-label'))).toEqual([
        'Search journal entries',
        'New journal entry'
      ])
    } finally {
      act(() => unmount())
    }
  })
})
