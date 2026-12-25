// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import mountWorkspace from '../src/renderer/workspace'
import {
  buildGoalColorMap,
  computeVisibleAssociationCount,
  GOAL_COLOR_COUNT
} from '../src/renderer/goal-colors'
import {
  EVENT_ORGANIZER_CHANGED,
  type OrganizerPurpose,
  type OrganizerSnapshot,
  type OrganizerStrategicGoal,
  type OrganizerTactical,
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
  fileLayerStatus?: VaultFileLayerStatus
  openAssociationResult?: {
    handled: boolean
    workspace?: { extensionId: string; workspaceId: string }
    reason?: string
  }
}

function makeHarness(options: MockHarnessOptions) {
  let snapshot: OrganizerSnapshot = structuredClone(options.snapshot)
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
      getAll: async () => ({}),
      get: async () => undefined,
      set: async () => {},
      delete: async () => {},
      reset: async () => {}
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
        journal: [],
        private: false,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z'
      }
    ],
    goals: [
      {
        id: 'g1',
        purposeId: 'p1',
        title: 'Ship Organizer',
        definition: 'Complete local-first Kanban workspace.',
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
        id: 't-arch',
        strategicGoalId: 'g-arch',
        title: 'Archived Tactical Item',
        objective: 'Hidden when Show archived is off.',
        result: '',
        targetDate: null,
        state: 'waiting',
        associations: [],
        journal: [],
        private: false,
        createdAt: '2026-10-02T00:00:00.000Z',
        updatedAt: '2026-10-02T00:00:00.000Z'
      },
      {
        id: 't-priv',
        strategicGoalId: null,
        title: 'Private Reflection',
        objective: 'Personal notes only.',
        result: '',
        targetDate: null,
        state: 'requires_routine',
        associations: [],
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
        associations: [],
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
        associations: [],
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

  it('renders Purpose filter strip, Strategic Goals strip, and all 5 Kanban columns without emojis or Ask Pi buttons', async () => {
    const harness = makeHarness({ snapshot: makeBaseSnapshot() })
    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    // Purpose strip
    expect(container.textContent).toContain('All')
    expect(container.textContent).toContain('Health & Craft')
    expect(container.textContent).toContain('Standalone')

    // Active goal visible (without tactical done/total progress), archived goal & its tactical hidden by default
    expect(container.textContent).toContain('Ship Organizer')
    expect(container.textContent).not.toContain('1/2')
    expect(container.textContent).not.toContain('Legacy Migration')
    expect(container.textContent).not.toContain('Archived Tactical Item')

    // Default active Kanban columns rendered; Benched and Done hidden by default
    const getColumnHeaders = () =>
      Array.from(container.querySelectorAll('.org-column-title')).map((el) =>
        el.textContent?.trim()
      )
    expect(getColumnHeaders()).toEqual(['Requires action', 'Requires routine', 'Waiting'])
    expect(container.textContent).not.toContain('Someday Idea')
    expect(container.textContent).not.toContain('Design RPC schema')

    // Tacticals header row has the label on the left and column options menu on the right
    const boardHead = container.querySelector<HTMLElement>('.org-board-head')!
    expect(boardHead).toBeTruthy()
    expect(boardHead.querySelector('.org-strip-label')?.textContent).toBe('Tacticals')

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

    // Toggle "Show archived" on -> reveals archived goal AND its tactical
    const showArchivedToggle = container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Show archived"]'
    )!
    expect(showArchivedToggle).toBeTruthy()
    act(() => {
      showArchivedToggle.click()
    })
    await flush()

    expect(container.textContent).toContain('Legacy Migration')
    expect(container.textContent).toContain('Archived Tactical Item')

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
      modal.querySelector<HTMLElement>('.org-detail-breadcrumb')!.click()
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

    // Edit Entry 5 (top entry in right column) -> opens in center editor and saves via organizer.updateJournalEntry
    const editButtons = modal.querySelectorAll<HTMLButtonElement>(
      '.org-detail-col--right button[aria-label="Edit entry"]'
    )
    act(() => {
      editButtons[0]!.click()
    })
    await flush()
    const editTextarea = modal.querySelector<HTMLTextAreaElement>(
      '.org-detail-col--center textarea[aria-label="Edit journal entry"]'
    )!
    expect(editTextarea.value).toBe('Entry 5 newest')
    act(() => {
      setTextareaValue(editTextarea, 'Entry 5 edited')
    })
    const saveEditBtn = modal.querySelector<HTMLButtonElement>(
      '.org-detail-col--center .org-journal-compose-actions .pf-btn--primary'
    )!
    act(() => {
      saveEditBtn.click()
    })
    await flush()

    expect(harness.rpcCall).toHaveBeenCalledWith('organizer.updateJournalEntry', {
      entityType: 'tactical',
      entityId: 't1',
      entryId: 'j5',
      text: 'Entry 5 edited'
    })

    // Add a new journal entry in the center editor and save via the compact Save button underneath
    const addTextarea = modal.querySelector<HTMLTextAreaElement>(
      '.org-detail-col--center textarea[aria-label="New journal entry"]'
    )!
    expect(addTextarea).toBeTruthy()
    act(() => {
      setTextareaValue(addTextarea, 'Entry 6 added from UI')
    })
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

  it('warns via ConfirmDialog when archiving a Strategic Goal that still has open tacticals', async () => {
    const harness = makeHarness({ snapshot: makeBaseSnapshot() })
    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    const openGoalBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Open Ship Organizer"]'
    )!
    act(() => {
      openGoalBtn.click()
    })
    await flush()

    const statusSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Status"]')!
    act(() => {
      setSelectValue(statusSelect, 'archived')
    })
    await flush()

    // ConfirmDialog is rendered in document.body warning about 1 open tactical
    const alertDialog = document.querySelector('[role="alertdialog"]')
    expect(alertDialog).toBeTruthy()
    expect(alertDialog?.textContent).toContain('1 open tactical')

    // Confirm archiving
    const confirmBtn = alertDialog?.querySelector<HTMLButtonElement>('.dialog-confirm')!
    act(() => {
      confirmBtn.click()
    })
    await flush()

    expect(harness.rpcCall).toHaveBeenCalledWith('organizer.updateGoal', {
      id: 'g1',
      status: 'archived'
    })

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
    const harness = makeHarness({ snapshot: makeBaseSnapshot() })
    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    // Select goal g1 as active filter first (hides standalone "Private Reflection")
    const goalFilterBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.org-goal-filter-btn')
    ).find((b) => b.textContent?.includes('Ship Organizer'))!
    act(() => {
      goalFilterBtn.click()
    })
    await flush()
    expect(container.textContent).not.toContain('Private Reflection')

    // Open Purpose "Health & Craft", verify Make Private & Delete are in the title-row three-dot menu (not topbar)
    const openPurposeBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Open Health & Craft"]'
    )!
    act(() => {
      openPurposeBtn.click()
    })
    await flush()

    const topbar = container.querySelector<HTMLElement>('.org-detail-topbar')!
    expect(topbar.textContent).not.toContain('Make Private')
    expect(topbar.querySelector('button[aria-label="Delete item"]')).toBeNull()

    const titleRow = container.querySelector<HTMLElement>('.org-detail-title-row')!
    const moreBtn = titleRow.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!
    expect(moreBtn).toBeTruthy()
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
      'This will also delete 2 strategic goals and move 3 linked tacticals to Standalone.'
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

    // Attempt failing edit -> must keep edit mode open in center editor and draft intact
    const editButtons = modal.querySelectorAll<HTMLButtonElement>('button[aria-label="Edit entry"]')
    act(() => {
      editButtons[0]!.click()
    })
    await flush()
    const editTextarea = modal.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Edit journal entry"]'
    )!
    act(() => {
      setTextareaValue(editTextarea, 'Unsaved edit draft')
    })
    act(() => {
      modal.querySelector<HTMLButtonElement>('.org-journal-compose-actions .pf-btn--primary')!.click()
    })
    await flush()

    expect(
      modal.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit journal entry"]')?.value
    ).toBe('Unsaved edit draft')
    expect(modal.querySelector('.pf-banner')?.textContent).toContain('Failed to update entry.')

    // Cancel edit to return to new entry compose mode
    const cancelEditBtn = Array.from(
      modal.querySelectorAll<HTMLButtonElement>('.org-journal-compose-actions button')
    ).find((b) => b.textContent?.trim() === 'Cancel')!
    act(() => {
      cancelEditBtn.click()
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
    const harness = makeHarness({ snapshot: makeBaseSnapshot() })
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

    const editBtn = modal.querySelector<HTMLButtonElement>('button[aria-label="Edit entry"]')!
    act(() => {
      editBtn.click()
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
    const harness = makeHarness({ snapshot: makeBaseSnapshot() })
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
      modal.querySelector<HTMLElement>('.org-detail-breadcrumb')!.click()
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
    const sourceSelect = modal.querySelector<HTMLSelectElement>('select[aria-label="Association source"]')!
    expect(sourceSelect).toBeTruthy()
    expect(Array.from(sourceSelect.options).map((o) => o.textContent)).toEqual([
      'Add association from source...',
      'Filesystem',
      'OpenCourse'
    ])

    // Pick Filesystem -> 4-column table appears with folder & files (excluding .pi)
    act(() => {
      sourceSelect.value = 'filesystem'
      sourceSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flush()

    const table = modal.querySelector<HTMLTableElement>('table.org-assoc-table')!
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

    // Switch source to OpenCourse -> table lists offered course and attaches with controlled source
    act(() => {
      sourceSelect.value = 'piframe-opencourse'
      sourceSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flush()

    const ocTable = modal.querySelector<HTMLTableElement>('table.org-assoc-table')!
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

  it('renders fixed 4-row tactical cards (title, date, goal, 1-row associations) with matching Bond/Panda goal colors', async () => {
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
      associations: [
        { id: 'm1', source: 'filesystem', kind: 'file', name: 'test.md', reference: 'test.md', addedAt: '2026-12-20T00:00:00.000Z' },
        { id: 'm2', source: 'filesystem', kind: 'file', name: '.DS_Store', reference: '.DS_Store', addedAt: '2026-12-20T00:00:00.000Z' },
        { id: 'm3', source: 'filesystem', kind: 'file', name: 'test.py', reference: 'test.py', addedAt: '2026-12-20T00:00:00.000Z' }
      ],
      journal: [],
      private: false,
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-21T00:00:00.000Z'
    })

    const harness = makeHarness({ snapshot: snap })
    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, harness.ctx)
    })
    await flush()

    // Every tactical card has the exact 4 row elements in order: title, date, goal, associations
    const cards = Array.from(container.querySelectorAll<HTMLElement>('.org-card'))
    expect(cards.length).toBeGreaterThanOrEqual(3)
    for (const card of cards) {
      const rowClasses = Array.from(card.children).map((el) => el.className)
      expect(rowClasses).toEqual([
        'org-card-top',
        'org-card-date-row',
        'org-card-goal-row',
        'org-card-assocs'
      ])
    }

    // Matching distinct colors between Strategic Goals shelf cards and Tactical card goal pills
    const shelfCards = Array.from(container.querySelectorAll<HTMLElement>('.org-goal-card'))
    const g1Shelf = shelfCards.find((el) => el.textContent?.includes('Ship Organizer'))!
    const g2Shelf = shelfCards.find((el) => el.textContent?.includes('Learn ML'))!
    const g1Color = g1Shelf.getAttribute('data-goal-color')
    const g2Color = g2Shelf.getAttribute('data-goal-color')
    expect(g1Color).toMatch(/^\d+$/)
    expect(g2Color).toMatch(/^\d+$/)
    expect(g1Color).not.toBe(g2Color)

    const t1Card = container.querySelector<HTMLElement>('.org-card[data-tactical-id="t1"]')!
    const tMlCard = container.querySelector<HTMLElement>('.org-card[data-tactical-id="t-ml"]')!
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
      associations: [],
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
      'Add tactical to Requires action'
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
      'No matching tacticals'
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
        associations: [],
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
        associations: [],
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
        associations: [],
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
        associations: [],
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
      associations: [],
      journal: [],
      private: false,
      createdAt: '2026-12-22T00:00:00.000Z',
      updatedAt: '2026-12-22T00:00:00.000Z'
    })

    const harness = makeHarness({ snapshot: snap })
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
    const lockBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.org-header-actions button')
    ).find((b) => b.textContent?.includes('Lock Vault'))!
    expect(lockBtn).toBeTruthy()

    act(() => {
      lockBtn.click()
    })
    await flush()

    // Every private entity must be purged from DOM/state despite getSnapshot failing
    expect(container.textContent).not.toContain('Private Reflection')
    expect(container.textContent).not.toContain('Private Purpose')
    expect(container.querySelector('.org-goal-card[data-goal-color] .org-goal-title')?.textContent).toBe(
      'Ship Organizer'
    )
    // Non-private child still displays locked parent goal name cleanly, and Unlock Vault + locked count show
    expect(container.textContent).toContain('Public Task Under Private Goal')
    expect(container.textContent).toContain('3 locked')
    expect(container.textContent).toContain('Unlock Vault')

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
    expect(container.textContent).toContain('Unlock Vault')

    // Now resolve the stale pre-lock responses containing decrypted private data + locked: false
    await act(async () => {
      resolveStalePrivacy!({ available: true, initialized: true, locked: false })
      resolveStaleSnapshot!(structuredClone(snap))
      await Promise.resolve()
    })
    await flush()

    // Stale pre-lock responses must be rejected: private card remains purged and vault stays locked
    expect(container.textContent).not.toContain('Private Reflection')
    expect(container.textContent).toContain('Unlock Vault')

    act(() => {
      unmount()
    })
  })
})
