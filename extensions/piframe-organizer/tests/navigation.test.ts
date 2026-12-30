// @vitest-environment jsdom
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ExtensionNavigationApi,
  HostNavigationBridge,
  HostNavigationResult,
  WorkspaceNavigationHandler
} from '@piframe/navigation'
import piframeOrganizerExtension from '../index'
import mountWorkspace from '../src/renderer/workspace'
import {
  SETTING_PURPOSES_ENABLED,
  SETTING_STRATEGIC_GOALS_ENABLED,
  type OrganizerPurpose,
  type OrganizerSnapshot,
  type OrganizerStrategicGoal,
  type OrganizerTactical,
  type WorkspaceExtensionContext
} from '../src/shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ORGANIZER_REL_ROOT = '.pi/piframe-extension-data/piframe-organizer'

interface RegisteredTool {
  name: string
  label: string
  description: string
  parameters: Record<string, unknown>
  execute: (
    toolCallId: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: undefined,
    ctx: { cwd: string; ui?: { piframe?: { sessionId?: string } } }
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

function writeEncryptedFixture(
  vaultDir: string,
  collection: 'purposes' | 'goals' | 'tacticals',
  filename: string
): void {
  const dir = path.join(vaultDir, ORGANIZER_REL_ROOT, collection)
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    path.join(dir, filename),
    Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x7b, 0xff, 0x00, 0x13])
  )
}

function writeVaultHierarchySettings(
  vaultDir: string,
  settings: { strategicGoalsEnabled?: boolean; purposesEnabled?: boolean }
): void {
  const dir = path.join(vaultDir, '.piframe', 'extension-settings')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    path.join(dir, 'piframe-organizer.json'),
    JSON.stringify(settings, null, 2),
    'utf8'
  )
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function makePurpose(overrides: Partial<OrganizerPurpose> = {}): OrganizerPurpose {
  return {
    id: 'p-1',
    title: 'Health & Energy',
    definition: 'Stay strong and focused.',
    status: 'active',
    journal: [],
    private: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides
  }
}

function makeGoal(overrides: Partial<OrganizerStrategicGoal> = {}): OrganizerStrategicGoal {
  return {
    id: 'g-1',
    purposeId: 'p-1',
    title: 'Run Half Marathon',
    definition: 'Build endurance base.',
    result: 'Finish under 2h.',
    targetDate: '2027-05-01',
    status: 'active',
    journal: [],
    private: false,
    createdAt: '2026-12-02T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
    ...overrides
  }
}

function makeTactical(overrides: Partial<OrganizerTactical> = {}): OrganizerTactical {
  return {
    id: 't-1',
    strategicGoalId: 'g-1',
    title: 'Book race registration',
    objective: 'Register before early bird ends.',
    result: '',
    targetDate: '2027-01-15',
    state: 'requires_action',
    status: 'active',
    associations: [],
    actions: [],
    journal: [],
    private: false,
    createdAt: '2026-12-03T00:00:00.000Z',
    updatedAt: '2026-12-03T00:00:00.000Z',
    ...overrides
  }
}

describe('piframe-organizer Pi navigation tools', () => {
  let tmpDir: string
  let tmpPiframeHome: string
  let prevPiframeHome: string | undefined
  let tools: Map<string, RegisteredTool>
  let navigateWorkspaceSpy: ReturnType<typeof vi.fn>

  const callTool = async (
    name: string,
    params: Record<string, unknown> = {},
    opts?: { cwd?: string; sessionId?: string }
  ) => {
    const tool = tools.get(name)
    if (!tool) throw new Error(`Tool not registered: ${name}`)
    return tool.execute(`call-${name}`, params, undefined, undefined, {
      cwd: opts?.cwd ?? tmpDir,
      ...(opts?.sessionId ? { ui: { piframe: { sessionId: opts.sessionId } } } : {})
    })
  }

  const installHostBridge = (vaultPath = tmpDir) => {
    navigateWorkspaceSpy = vi.fn(async () => ({ ok: true, state: { ok: true } }))
    const bridge: HostNavigationBridge = {
      apiVersion: 1,
      getVaultPath: () => vaultPath,
      navigation: {
        listWorkspaces: () => [],
        getActiveWorkspace: () => null,
        openFile: async () => ({ ok: true }),
        openWorkspace: async () => ({ ok: true }),
        navigateWorkspace:
          navigateWorkspaceSpy as unknown as NonNullable<HostNavigationBridge['navigation']>['navigateWorkspace']
      }
    }
    ;(globalThis as { __PIFRAME__?: HostNavigationBridge }).__PIFRAME__ = bridge
  }

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-org-nav-vault-'))
    tmpPiframeHome = mkdtempSync(path.join(os.tmpdir(), 'piframe-org-nav-home-'))
    prevPiframeHome = process.env.PIFRAME_HOME
    process.env.PIFRAME_HOME = tmpPiframeHome
    delete (globalThis as { __PIFRAME__?: unknown }).__PIFRAME__
    delete (globalThis as { __PIFRAME_ORGANIZER__?: unknown }).__PIFRAME_ORGANIZER__
    tools = registerTools()
  })

  afterEach(() => {
    delete (globalThis as { __PIFRAME__?: unknown }).__PIFRAME__
    delete (globalThis as { __PIFRAME_ORGANIZER__?: unknown }).__PIFRAME_ORGANIZER__
    if (prevPiframeHome === undefined) {
      delete process.env.PIFRAME_HOME
    } else {
      process.env.PIFRAME_HOME = prevPiframeHome
    }
    rmSync(tmpDir, { recursive: true, force: true })
    rmSync(tmpPiframeHome, { recursive: true, force: true })
  })

  describe('organizer_open_item', () => {
    it('rejects cleanly in standalone pi CLI when __PIFRAME__.navigation is unavailable', async () => {
      const created = JSON.parse(
        (await callTool('organizer_create_tactical', { title: 'Public task' })).content[0]!.text
      ) as { id: string }

      const res = await callTool('organizer_open_item', {
        entityType: 'tactical',
        id: created.id
      })
      expect(res.isError).toBe(true)
      expect(res.content[0]!.text).toMatch(/piframe desktop app/i)
    })

    it('refuses goal when strategicGoalsEnabled is false and purpose when purposesEnabled is false', async () => {
      installHostBridge()
      const purpose = JSON.parse(
        (await callTool('organizer_create_purpose', { title: 'My Purpose' })).content[0]!.text
      ) as { id: string }
      const goal = JSON.parse(
        (await callTool('organizer_create_goal', { title: 'My Goal', purposeId: purpose.id })).content[0]!
          .text
      ) as { id: string }

      // Default: both disabled
      const goalRes = await callTool('organizer_open_item', { entityType: 'goal', id: goal.id })
      expect(goalRes.isError).toBe(true)
      expect(goalRes.content[0]!.text).toMatch(/strategic goals/i)
      expect(navigateWorkspaceSpy).not.toHaveBeenCalled()

      const purposeRes = await callTool('organizer_open_item', {
        entityType: 'purpose',
        id: purpose.id
      })
      expect(purposeRes.isError).toBe(true)
      expect(purposeRes.content[0]!.text).toMatch(/purposes/i)
      expect(navigateWorkspaceSpy).not.toHaveBeenCalled()

      // Enable only Strategic Goals; Purposes still disabled
      writeVaultHierarchySettings(tmpDir, {
        strategicGoalsEnabled: true,
        purposesEnabled: false
      })
      const purposeStillDisabled = await callTool('organizer_open_item', {
        entityType: 'purpose',
        id: purpose.id
      })
      expect(purposeStillDisabled.isError).toBe(true)
      expect(purposeStillDisabled.content[0]!.text).toMatch(/purposes/i)
      expect(navigateWorkspaceSpy).not.toHaveBeenCalled()

      // Goal now allowed
      const goalAllowed = await callTool('organizer_open_item', { entityType: 'goal', id: goal.id })
      expect(goalAllowed.isError).toBeUndefined()
      expect(navigateWorkspaceSpy).toHaveBeenCalledTimes(1)
    })

    it('refuses private (.pifenc) items with a generic non-leaking error and never calls navigateWorkspace', async () => {
      installHostBridge()
      writeVaultHierarchySettings(tmpDir, {
        strategicGoalsEnabled: true,
        purposesEnabled: true
      })

      writeEncryptedFixture(tmpDir, 'tacticals', 'Secret Tactical--priv-t1.json.pifenc')
      writeEncryptedFixture(tmpDir, 'goals', 'Secret Goal--priv-g1.json.pifenc')
      writeEncryptedFixture(tmpDir, 'purposes', 'Secret Purpose--priv-p1.json.pifenc')

      for (const [entityType, privateId, missingId] of [
        ['tactical', 'priv-t1', 'missing-t1'],
        ['goal', 'priv-g1', 'missing-g1'],
        ['purpose', 'priv-p1', 'missing-p1']
      ] as const) {
        const privRes = await callTool('organizer_open_item', { entityType, id: privateId })
        const missingRes = await callTool('organizer_open_item', { entityType, id: missingId })

        expect(privRes.isError).toBe(true)
        expect(missingRes.isError).toBe(true)
        // Must be identical generic error so private item existence is never leaked
        expect(privRes.content[0]!.text).toBe(missingRes.content[0]!.text)
        expect(privRes.content[0]!.text.toLowerCase()).not.toContain('private')
        expect(privRes.content[0]!.text.toLowerCase()).not.toContain('encrypt')
        expect(privRes.content[0]!.text.toLowerCase()).not.toContain('pifenc')
      }
      expect(navigateWorkspaceSpy).not.toHaveBeenCalled()
    })

    it('dispatches open_item with sessionId for valid public items', async () => {
      installHostBridge()
      const tactical = JSON.parse(
        (await callTool('organizer_create_tactical', { title: 'Ship feature' })).content[0]!.text
      ) as { id: string }

      const res = await callTool(
        'organizer_open_item',
        { entityType: 'tactical', id: tactical.id },
        { sessionId: 'sess-42' }
      )

      expect(res.isError).toBeUndefined()
      expect(navigateWorkspaceSpy).toHaveBeenCalledTimes(1)
      expect(navigateWorkspaceSpy).toHaveBeenCalledWith(
        {
          extensionId: 'piframe-organizer',
          workspaceId: 'organizer',
          action: 'open_item',
          payload: { entityType: 'tactical', id: tactical.id }
        },
        { sessionId: 'sess-42' }
      )
    })
  })

  describe('organizer_close_item', () => {
    it('dispatches close_item action with sessionId', async () => {
      installHostBridge()

      const res = await callTool('organizer_close_item', {}, { sessionId: 'sess-close' })
      expect(res.isError).toBeUndefined()
      expect(navigateWorkspaceSpy).toHaveBeenCalledTimes(1)
      expect(navigateWorkspaceSpy).toHaveBeenCalledWith(
        {
          extensionId: 'piframe-organizer',
          workspaceId: 'organizer',
          action: 'close_item'
        },
        { sessionId: 'sess-close' }
      )
    })
  })

  describe('organizer_set_filters', () => {
    it('rejects empty params with a validation error', async () => {
      installHostBridge()

      const res = await callTool('organizer_set_filters', {})
      expect(res.isError).toBe(true)
      expect(navigateWorkspaceSpy).not.toHaveBeenCalled()
    })

    it('rejects private or unknown purposeFilter / goalFilter with identical non-leaking errors and enforces hierarchy settings', async () => {
      installHostBridge()
      writeEncryptedFixture(tmpDir, 'purposes', 'Secret Purpose--priv-p1.json.pifenc')
      writeEncryptedFixture(tmpDir, 'goals', 'Secret Goal--priv-g1.json.pifenc')

      // Disabled hierarchy settings first
      const disabledGoalRes = await callTool('organizer_set_filters', { goalFilter: 'priv-g1' })
      expect(disabledGoalRes.isError).toBe(true)
      expect(disabledGoalRes.content[0]!.text).toMatch(/strategic goals/i)

      const disabledPurposeRes = await callTool('organizer_set_filters', {
        purposeFilter: 'priv-p1'
      })
      expect(disabledPurposeRes.isError).toBe(true)
      expect(disabledPurposeRes.content[0]!.text).toMatch(/purposes/i)
      expect(navigateWorkspaceSpy).not.toHaveBeenCalled()

      // Enable hierarchy settings — private and unknown IDs must produce identical non-leaking errors
      writeVaultHierarchySettings(tmpDir, {
        strategicGoalsEnabled: true,
        purposesEnabled: true
      })

      const privPurposeRes = await callTool('organizer_set_filters', { purposeFilter: 'priv-p1' })
      const missingPurposeRes = await callTool('organizer_set_filters', {
        purposeFilter: 'no-such-purpose'
      })
      expect(privPurposeRes.isError).toBe(true)
      expect(privPurposeRes.content[0]!.text).toBe(missingPurposeRes.content[0]!.text)
      expect(privPurposeRes.content[0]!.text.toLowerCase()).not.toContain('private')

      const privGoalRes = await callTool('organizer_set_filters', { goalFilter: 'priv-g1' })
      const missingGoalRes = await callTool('organizer_set_filters', {
        goalFilter: 'no-such-goal'
      })
      expect(privGoalRes.isError).toBe(true)
      expect(privGoalRes.content[0]!.text).toBe(missingGoalRes.content[0]!.text)
      expect(privGoalRes.content[0]!.text.toLowerCase()).not.toContain('private')
      expect(navigateWorkspaceSpy).not.toHaveBeenCalled()
    })

    it('aligns purposeFilter when filtering by a goal belonging to a purpose and auto-enables showArchived for archived targets unless showArchived: false', async () => {
      installHostBridge()
      writeVaultHierarchySettings(tmpDir, {
        strategicGoalsEnabled: true,
        purposesEnabled: true
      })

      const purpose = JSON.parse(
        (await callTool('organizer_create_purpose', { title: 'Career' })).content[0]!.text
      ) as { id: string }
      const activeGoal = JSON.parse(
        (
          await callTool('organizer_create_goal', {
            title: 'Launch v2',
            purposeId: purpose.id
          })
        ).content[0]!.text
      ) as { id: string }
      const archivedGoal = JSON.parse(
        (
          await callTool('organizer_create_goal', {
            title: 'Old Q1 Goal',
            purposeId: purpose.id,
            status: 'archived'
          })
        ).content[0]!.text
      ) as { id: string }
      const archivedPurpose = JSON.parse(
        (
          await callTool('organizer_create_purpose', {
            title: 'Retired Focus',
            status: 'archived'
          })
        ).content[0]!.text
      ) as { id: string }

      // Active goal -> aligns purposeFilter, leaves showArchived unset
      const res1 = await callTool(
        'organizer_set_filters',
        { goalFilter: activeGoal.id },
        { sessionId: 'sess-f1' }
      )
      expect(res1.isError).toBeUndefined()
      expect(navigateWorkspaceSpy).toHaveBeenLastCalledWith(
        {
          extensionId: 'piframe-organizer',
          workspaceId: 'organizer',
          action: 'set_filters',
          payload: {
            purposeFilter: purpose.id,
            goalFilter: activeGoal.id
          }
        },
        { sessionId: 'sess-f1' }
      )

      // Archived goal -> aligns purposeFilter AND sets showArchived: true
      const res2 = await callTool('organizer_set_filters', { goalFilter: archivedGoal.id })
      expect(res2.isError).toBeUndefined()
      expect(navigateWorkspaceSpy).toHaveBeenLastCalledWith(
        {
          extensionId: 'piframe-organizer',
          workspaceId: 'organizer',
          action: 'set_filters',
          payload: {
            purposeFilter: purpose.id,
            goalFilter: archivedGoal.id,
            showArchived: true
          }
        },
        undefined
      )

      // Archived goal with explicit showArchived: false -> respects false
      const res3 = await callTool('organizer_set_filters', {
        goalFilter: archivedGoal.id,
        showArchived: false
      })
      expect(res3.isError).toBeUndefined()
      expect(navigateWorkspaceSpy).toHaveBeenLastCalledWith(
        {
          extensionId: 'piframe-organizer',
          workspaceId: 'organizer',
          action: 'set_filters',
          payload: {
            purposeFilter: purpose.id,
            goalFilter: archivedGoal.id,
            showArchived: false
          }
        },
        undefined
      )

      // Archived purpose -> sets showArchived: true
      const res4 = await callTool('organizer_set_filters', { purposeFilter: archivedPurpose.id })
      expect(res4.isError).toBeUndefined()
      expect(navigateWorkspaceSpy).toHaveBeenLastCalledWith(
        {
          extensionId: 'piframe-organizer',
          workspaceId: 'organizer',
          action: 'set_filters',
          payload: {
            purposeFilter: archivedPurpose.id,
            showArchived: true
          }
        },
        undefined
      )

      // Public goal under a private (.pifenc) purpose must NOT leak the private ID and must reset purposeFilter to 'all'
      writeEncryptedFixture(tmpDir, 'purposes', 'Hidden Purpose--priv-parent.json.pifenc')
      const goalsDir = path.join(tmpDir, ORGANIZER_REL_ROOT, 'goals')
      mkdirSync(goalsDir, { recursive: true })
      writeFileSync(
        path.join(goalsDir, 'Public Child Goal--g-child-priv.json'),
        JSON.stringify(
          makeGoal({ id: 'g-child-priv', purposeId: 'priv-parent', title: 'Public Child Goal' }),
          null,
          2
        ),
        'utf8'
      )
      const res5 = await callTool('organizer_set_filters', { goalFilter: 'g-child-priv' })
      expect(res5.isError).toBeUndefined()
      expect(navigateWorkspaceSpy).toHaveBeenLastCalledWith(
        {
          extensionId: 'piframe-organizer',
          workspaceId: 'organizer',
          action: 'set_filters',
          payload: {
            purposeFilter: 'all',
            goalFilter: 'g-child-priv'
          }
        },
        undefined
      )
    })

    it('uses live __PIFRAME_ORGANIZER__.getHierarchySettings when present (trust-gated host settings)', async () => {
      installHostBridge()
      // Disk file enables goals, but live host hook says disabled (e.g. untrusted vault)
      writeVaultHierarchySettings(tmpDir, {
        strategicGoalsEnabled: true,
        purposesEnabled: true
      })
      ;(globalThis as { __PIFRAME_ORGANIZER__?: unknown }).__PIFRAME_ORGANIZER__ = {
        vaultPath: tmpDir,
        getHierarchySettings: () => ({
          strategicGoalsEnabled: false,
          purposesEnabled: false
        })
      }

      const goal = JSON.parse(
        (await callTool('organizer_create_goal', { title: 'Blocked Goal' })).content[0]!.text
      ) as { id: string }

      const openRes = await callTool('organizer_open_item', { entityType: 'goal', id: goal.id })
      expect(openRes.isError).toBe(true)
      expect(openRes.content[0]!.text).toMatch(/strategic goals/i)
      expect(navigateWorkspaceSpy).not.toHaveBeenCalled()
    })

    it('dispatches clearAll: true to reset all filters', async () => {
      installHostBridge()
      const res = await callTool(
        'organizer_set_filters',
        { clearAll: true },
        { sessionId: 'sess-clear' }
      )
      expect(res.isError).toBeUndefined()
      expect(navigateWorkspaceSpy).toHaveBeenCalledWith(
        {
          extensionId: 'piframe-organizer',
          workspaceId: 'organizer',
          action: 'set_filters',
          payload: { clearAll: true }
        },
        { sessionId: 'sess-clear' }
      )
    })
  })
})

describe('OrganizerApp renderer workspace navigation handling', () => {
  let container: HTMLDivElement
  let unmount: (() => void) | null = null

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    if (unmount) {
      act(() => {
        unmount!()
      })
      unmount = null
    }
    container.remove()
  })

  function mountHarness(options: {
    snapshot: OrganizerSnapshot
    purposesEnabled?: boolean
    strategicGoalsEnabled?: boolean
  }) {
    let snapshot: OrganizerSnapshot = structuredClone(options.snapshot)
    const settingsValues: Record<string, unknown> = {
      [SETTING_STRATEGIC_GOALS_ENABLED]: options.strategicGoalsEnabled ?? false,
      [SETTING_PURPOSES_ENABLED]: options.purposesEnabled ?? false
    }

    let registeredNavHandler: WorkspaceNavigationHandler | null = null
    const navigation: ExtensionNavigationApi = {
      onNavigate: (handler) => {
        registeredNavHandler = handler
        return () => {
          if (registeredNavHandler === handler) registeredNavHandler = null
        }
      }
    }

    const rpcCall = vi.fn(async (method: string, params?: unknown) => {
      switch (method) {
        case 'organizer.getPrivacyStatus':
          return { available: true, initialized: true, locked: false }
        case 'organizer.getSnapshot':
          return structuredClone(snapshot)
        case 'organizer.setActiveItem':
          return params ?? null
        default:
          return null
      }
    })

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
        onEvent: () => () => {}
      },
      settings: {
        getAll: async () => ({ ...settingsValues }),
        get: async <T = unknown>(key: string) => settingsValues[key] as T | undefined,
        set: async () => {},
        delete: async () => {},
        reset: async () => {}
      },
      services: {
        has: async () => false,
        list: async () => [],
        call: async () => {
          throw new Error('not implemented')
        },
        onChanged: () => () => {}
      },
      fileLayer: {
        getStatus: async () => ({
          registered: true,
          extensionId: 'piframe-private',
          label: 'Private Files',
          initialized: true,
          locked: false,
          promptEntryUrl: null,
          protectedFileCount: 1
        }),
        onStatusChanged: () => () => {},
        requestAuth: async () => true,
        lock: async () => {}
      },
      navigation,
      chat: {
        askAbout: () => {},
        openChat: () => {}
      },
      onThemeChange: () => () => {},
      onTextScaleChange: () => () => {},
      onUpdateTextScale: () => {},
      onRevealInFinder: () => {},
      onOpenExternal: async () => {},
      onSelectFile: () => {},
      onOpenWorkspace: () => {},
      onOpenSettings: () => {}
    }

    act(() => {
      unmount = mountWorkspace(container, ctx)
    })

    const dispatch = async (action: string, payload?: unknown): Promise<HostNavigationResult> => {
      if (!registeredNavHandler) {
        throw new Error('OrganizerApp did not register a navigation handler via ctx.navigation')
      }
      let result: HostNavigationResult | void = undefined
      await act(async () => {
        result = await registeredNavHandler!({ action, payload })
      })
      await flush()
      return result ?? { ok: true }
    }

    return {
      rpcCall,
      dispatch,
      setSnapshot: (next: OrganizerSnapshot) => {
        snapshot = structuredClone(next)
      }
    }
  }

  it('open_item opens ItemDetailModal, refreshes snapshot if needed, calls rpc.setActiveItem, and close_item closes it', async () => {
    const initialSnap: OrganizerSnapshot = {
      purposes: [makePurpose()],
      goals: [makeGoal()],
      tacticals: [makeTactical()],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    }
    const harness = mountHarness({
      snapshot: initialSnap,
      purposesEnabled: true,
      strategicGoalsEnabled: true
    })
    await flush()

    // Open newly-created tactical not yet in initial snapshot -> must refresh snapshot first
    const freshTactical = makeTactical({ id: 't-fresh', title: 'Freshly Created Card' })
    harness.setSnapshot({
      ...initialSnap,
      tacticals: [...initialSnap.tacticals, freshTactical]
    })

    const openRes = await harness.dispatch('open_item', {
      entityType: 'tactical',
      id: 't-fresh'
    })
    expect(openRes.ok).toBe(true)
    expect(harness.rpcCall).toHaveBeenCalledWith('organizer.setActiveItem', {
      kind: 'tactical',
      id: 't-fresh'
    })
    // Modal is open with the tactical's dialog aria-label
    const dialog = container.querySelector('[role="dialog"][aria-label="Freshly Created Card"]')
    expect(dialog).not.toBeNull()

    // Close modal via close_item
    const closeRes = await harness.dispatch('close_item')
    expect(closeRes.ok).toBe(true)
    expect(harness.rpcCall).toHaveBeenCalledWith('organizer.setActiveItem', null)
    expect(container.querySelector('[role="dialog"]')).toBeNull()

    // Open the Create modal and verify close_item dismisses it too
    const createBtn = [...container.querySelectorAll<HTMLButtonElement>('header button')].find(
      (btn) => btn.textContent?.includes('Tactical Goal')
    )
    expect(createBtn).toBeDefined()
    act(() => {
      createBtn!.click()
    })
    await flush()
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()

    const closeCreateRes = await harness.dispatch('close_item')
    expect(closeCreateRes.ok).toBe(true)
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  it('refuses open_item and set_filters targeting private: true items in snapshot (Review Focus #3)', async () => {
    const snap: OrganizerSnapshot = {
      purposes: [
        makePurpose({ id: 'p-pub', title: 'Public Purpose' }),
        makePurpose({ id: 'p-priv', title: 'Secret Purpose', private: true })
      ],
      goals: [
        makeGoal({ id: 'g-pub', purposeId: 'p-pub', title: 'Public Goal' }),
        makeGoal({ id: 'g-priv', purposeId: 'p-priv', title: 'Secret Goal', private: true })
      ],
      tacticals: [
        makeTactical({ id: 't-pub', strategicGoalId: 'g-pub', title: 'Public Tactical' }),
        makeTactical({ id: 't-priv', strategicGoalId: 'g-priv', title: 'Secret Tactical', private: true })
      ],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    }
    const harness = mountHarness({
      snapshot: snap,
      purposesEnabled: true,
      strategicGoalsEnabled: true
    })
    await flush()

    const openPrivRes = await harness.dispatch('open_item', {
      entityType: 'tactical',
      id: 't-priv'
    })
    expect(openPrivRes.ok).toBe(false)
    expect(openPrivRes.error?.toLowerCase()).not.toContain('private')
    expect(harness.rpcCall).not.toHaveBeenCalledWith('organizer.setActiveItem', {
      kind: 'tactical',
      id: 't-priv'
    })
    expect(container.querySelector('[role="dialog"]')).toBeNull()

    const filterPrivGoalRes = await harness.dispatch('set_filters', { goalFilter: 'g-priv' })
    expect(filterPrivGoalRes.ok).toBe(false)
    expect(filterPrivGoalRes.error?.toLowerCase()).not.toContain('private')

    const filterPrivPurposeRes = await harness.dispatch('set_filters', { purposeFilter: 'p-priv' })
    expect(filterPrivPurposeRes.ok).toBe(false)
    expect(filterPrivPurposeRes.error?.toLowerCase()).not.toContain('private')
  })

  it('set_filters updates purposeFilter, goalFilter, showArchived on the board and returns normalized state', async () => {
    const snap: OrganizerSnapshot = {
      purposes: [
        makePurpose({ id: 'p-1', title: 'Purpose One' }),
        makePurpose({ id: 'p-2', title: 'Purpose Two' })
      ],
      goals: [
        makeGoal({ id: 'g-1', purposeId: 'p-1', title: 'Goal One' }),
        makeGoal({ id: 'g-2', purposeId: 'p-2', title: 'Goal Two', status: 'archived' })
      ],
      tacticals: [
        makeTactical({ id: 't-1', strategicGoalId: 'g-1', title: 'Card One' }),
        makeTactical({
          id: 't-2',
          strategicGoalId: 'g-2',
          title: 'Archived Card Two',
          status: 'archived'
        })
      ],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    }
    const harness = mountHarness({
      snapshot: snap,
      purposesEnabled: true,
      strategicGoalsEnabled: true
    })
    await flush()

    // Initially only active Card One is visible
    expect(container.textContent).toContain('Card One')
    expect(container.textContent).not.toContain('Archived Card Two')

    // Filter to archived goal g-2 with showArchived: true
    const res1 = await harness.dispatch('set_filters', {
      purposeFilter: 'p-2',
      goalFilter: 'g-2',
      showArchived: true
    })
    expect(res1).toEqual({
      ok: true,
      state: {
        purposeFilter: 'p-2',
        goalFilter: 'g-2',
        showArchived: true
      }
    })
    expect(container.textContent).not.toContain('Card One')
    expect(container.textContent).toContain('Archived Card Two')

    // Reset all filters with clearAll: true
    const res2 = await harness.dispatch('set_filters', { clearAll: true })
    expect(res2).toEqual({
      ok: true,
      state: {
        purposeFilter: 'all',
        goalFilter: null,
        showArchived: false
      }
    })
    expect(container.textContent).toContain('Card One')
    expect(container.textContent).not.toContain('Archived Card Two')
  })

  it('enforces disabled hierarchy settings in renderer open_item and handles cold-start open_item', async () => {
    const snap: OrganizerSnapshot = {
      purposes: [makePurpose({ id: 'p-1', title: 'Purpose One' })],
      goals: [makeGoal({ id: 'g-1', purposeId: 'p-1', title: 'Goal One' })],
      tacticals: [makeTactical({ id: 't-1', strategicGoalId: 'g-1', title: 'Card One' })],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    }

    // Disabled hierarchy settings
    const disabledHarness = mountHarness({
      snapshot: snap,
      purposesEnabled: false,
      strategicGoalsEnabled: false
    })
    await flush()

    const blockedGoal = await disabledHarness.dispatch('open_item', {
      entityType: 'goal',
      id: 'g-1'
    })
    expect(blockedGoal.ok).toBe(false)
    expect(blockedGoal.error).toMatch(/strategic goals/i)
    expect(disabledHarness.rpcCall).not.toHaveBeenCalledWith('organizer.setActiveItem', {
      kind: 'goal',
      id: 'g-1'
    })

    // Unmount and remount with enabled hierarchy settings; dispatch immediately before flush() (cold start)
    act(() => {
      unmount!()
      unmount = null
    })
    const coldHarness = mountHarness({
      snapshot: snap,
      purposesEnabled: true,
      strategicGoalsEnabled: true
    })
    const coldGoalRes = await coldHarness.dispatch('open_item', {
      entityType: 'goal',
      id: 'g-1'
    })
    expect(coldGoalRes.ok).toBe(true)
    expect(coldHarness.rpcCall).toHaveBeenCalledWith('organizer.setActiveItem', {
      kind: 'goal',
      id: 'g-1'
    })
  })

  it('sanitizes active private Purpose/Goal UI filters from returned set_filters state without mutating user filters', async () => {
    const snap: OrganizerSnapshot = {
      purposes: [
        makePurpose({ id: 'p-pub', title: 'Public Purpose' }),
        makePurpose({ id: 'p-priv', title: 'Secret Purpose', private: true })
      ],
      goals: [
        makeGoal({ id: 'g-pub', purposeId: 'p-pub', title: 'Public Goal' }),
        makeGoal({ id: 'g-priv', purposeId: 'p-priv', title: 'Secret Goal', private: true })
      ],
      tacticals: [
        makeTactical({ id: 't-pub', strategicGoalId: 'g-pub', title: 'Public Tactical' }),
        makeTactical({ id: 't-priv', strategicGoalId: 'g-priv', title: 'Secret Tactical', private: true })
      ],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    }
    const harness = mountHarness({
      snapshot: snap,
      purposesEnabled: true,
      strategicGoalsEnabled: true
    })
    await flush()

    // Simulate user manually filtering UI to unlocked private Purpose + Goal via context menus
    const privPurposeCard = container.querySelector<HTMLButtonElement>('[data-purpose-id="p-priv"]')
    expect(privPurposeCard).not.toBeNull()
    act(() => {
      privPurposeCard!.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })
      )
    })
    await flush()
    const usePurposeFilterItem = [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"], [role="menuitem"]')].find(
      (el) => el.textContent?.includes('Use as filter')
    )
    expect(usePurposeFilterItem).toBeDefined()
    act(() => {
      usePurposeFilterItem!.click()
    })
    await flush()

    const privGoalCard = container.querySelector<HTMLButtonElement>('[data-goal-id="g-priv"]')
    expect(privGoalCard).not.toBeNull()
    act(() => {
      privGoalCard!.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })
      )
    })
    await flush()
    const useGoalFilterItem = [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"], [role="menuitem"]')].find(
      (el) => el.textContent?.includes('Use as filter')
    )
    expect(useGoalFilterItem).toBeDefined()
    act(() => {
      useGoalFilterItem!.click()
    })
    await flush()

    expect(container.querySelector('[data-purpose-id="p-priv"]')?.classList.contains('is-active')).toBe(true)
    expect(container.querySelector('[data-goal-id="g-priv"]')?.classList.contains('is-active')).toBe(true)
    expect(container.textContent).toContain('Secret Tactical')
    expect(container.textContent).not.toContain('Public Tactical')

    // Partial set_filters({ showArchived: true }) must NOT leak p-priv or g-priv in returned state
    // and must leave user's active UI filter intact
    const res = await harness.dispatch('set_filters', { showArchived: true })
    expect(res).toEqual({
      ok: true,
      state: {
        purposeFilter: 'all',
        goalFilter: null,
        showArchived: true
      }
    })
    expect(JSON.stringify(res)).not.toContain('p-priv')
    expect(JSON.stringify(res)).not.toContain('g-priv')
    expect(container.querySelector('[data-purpose-id="p-priv"]')?.classList.contains('is-active')).toBe(true)
    expect(container.querySelector('[data-goal-id="g-priv"]')?.classList.contains('is-active')).toBe(true)
    expect(container.textContent).toContain('Secret Tactical')
    expect(container.textContent).not.toContain('Public Tactical')
  })

  it('resets purposeFilter from standalone to all when filtering by a public goal under a private parent purpose', async () => {
    const snap: OrganizerSnapshot = {
      purposes: [
        makePurpose({ id: 'p-pub', title: 'Public Purpose' }),
        makePurpose({ id: 'p-priv', title: 'Secret Purpose', private: true })
      ],
      goals: [
        makeGoal({ id: 'g-child-priv', purposeId: 'p-priv', title: 'Public Goal Under Private Parent' })
      ],
      tacticals: [
        makeTactical({
          id: 't-standalone',
          strategicGoalId: null,
          title: 'Standalone Card'
        }),
        makeTactical({
          id: 't-child',
          strategicGoalId: 'g-child-priv',
          title: 'Child Goal Card'
        })
      ],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    }
    const harness = mountHarness({
      snapshot: snap,
      purposesEnabled: true,
      strategicGoalsEnabled: true
    })
    await flush()

    // First switch board to standalone filter
    const standaloneRes = await harness.dispatch('set_filters', { purposeFilter: 'standalone' })
    expect(standaloneRes).toEqual({
      ok: true,
      state: { purposeFilter: 'standalone', goalFilter: null, showArchived: false }
    })
    expect(container.textContent).toContain('Standalone Card')
    expect(container.textContent).not.toContain('Child Goal Card')

    // Now filter directly by the public goal whose parent purpose is private
    const goalRes = await harness.dispatch('set_filters', { goalFilter: 'g-child-priv' })
    expect(goalRes).toEqual({
      ok: true,
      state: { purposeFilter: 'all', goalFilter: 'g-child-priv', showArchived: false }
    })
    expect(container.textContent).toContain('Child Goal Card')
    expect(container.textContent).not.toContain('Standalone Card')
    expect(container.querySelector('[data-goal-id="g-child-priv"]')?.classList.contains('is-active')).toBe(true)
  })
})
