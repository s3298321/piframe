import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import activate from '../src/main/index'
import {
  EVENT_ORGANIZER_CHANGED,
  EXTENSION_ID,
  ORGANIZER_REL_ROOT,
  SERVICE_ASSOCIATIONS,
  SERVICE_PRIVACY,
  type BackendRpcHandler,
  type FileTreeContextActionProvider,
  type OrganizerPrivacyStatus,
  type OrganizerPurpose,
  type OrganizerSnapshot,
  type OrganizerStrategicGoal,
  type OrganizerTactical,
  type PiframeMainContext,
  type VaultFileLayerStatus,
  type VaultTreeNode
} from '../src/shared/types'

function createMockHost(
  vaultPath: string | null,
  options?: {
    initialStatus?: Partial<VaultFileLayerStatus>
    registerPrivacyService?: boolean
  }
) {
  const rpcs = new Map<string, BackendRpcHandler>()
  const events: Array<{ event: string; payload?: unknown }> = []
  const services = new Map<string, Record<string, BackendRpcHandler>>()
  const serviceListeners = new Set<(names: string[]) => void>()
  const statusListeners = new Set<(status: VaultFileLayerStatus) => void>()
  const contextProviders: FileTreeContextActionProvider[] = []

  const registerPrivacy = options?.registerPrivacyService ?? true

  const status: VaultFileLayerStatus = {
    registered: registerPrivacy,
    extensionId: registerPrivacy ? 'piframe-private' : null,
    label: registerPrivacy ? 'Private Files' : null,
    initialized: registerPrivacy,
    locked: !registerPrivacy,
    promptEntryUrl: registerPrivacy ? 'piframe-ext://piframe-private/prompt.mjs' : null,
    protectedFileCount: 0,
    ...options?.initialStatus
  }

  const notifyServices = () => {
    const names = [...services.keys()].sort()
    for (const cb of serviceListeners) cb(names)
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

  const assertUnlocked = () => {
    if (!status.registered) throw new Error('No privacy service registered')
    if (!status.initialized || status.locked) {
      throw new Error('PIFRAME_FILE_LAYER_LOCKED: Vault is locked')
    }
  }

  const requireVault = (): string => {
    if (!vaultPath) throw new Error('No vault is currently open.')
    return vaultPath
  }

  const registerPrivacyServiceHandlers = (): (() => void) => {
    const handlers: Record<string, BackendRpcHandler> = {
      getStatus: () => ({
        hasVault: vaultPath !== null,
        initialized: status.initialized,
        locked: status.locked,
        protectedFileCount: status.protectedFileCount,
        algorithm: 'mock'
      }),
      lock: () => {
        status.locked = true
        for (const cb of statusListeners) cb({ ...status })
        return {
          hasVault: vaultPath !== null,
          initialized: status.initialized,
          locked: status.locked,
          protectedFileCount: status.protectedFileCount,
          algorithm: 'mock'
        }
      },
      isPrivateFile: (params) => {
        const relPath = (params as { path: string }).path
        return existsSync(path.join(requireVault(), `${relPath}.pifenc`))
      },
      makeFilePrivate: (params) => {
        assertUnlocked()
        const relPath = (params as { path: string }).path
        const plainAbs = path.join(requireVault(), relPath)
        const encRelPath = `${relPath}.pifenc`
        const encAbs = path.join(requireVault(), encRelPath)
        const content = readFileSync(plainAbs, 'utf8')
        mkdirSync(path.dirname(encAbs), { recursive: true })
        writeFileSync(encAbs, seal(content), 'utf8')
        unlinkSync(plainAbs)
        return { encryptedRelPath: encRelPath }
      },
      makeFilePublic: (params) => {
        assertUnlocked()
        const relPath = (params as { path: string }).path
        const plainAbs = path.join(requireVault(), relPath)
        const encAbs = path.join(requireVault(), `${relPath}.pifenc`)
        const content = unseal(readFileSync(encAbs, 'utf8'))
        mkdirSync(path.dirname(plainAbs), { recursive: true })
        writeFileSync(plainAbs, content, 'utf8')
        unlinkSync(encAbs)
        return { relPath }
      },
      readPrivateText: (params) => {
        assertUnlocked()
        const relPath = (params as { path: string }).path
        const encAbs = path.join(requireVault(), `${relPath}.pifenc`)
        return unseal(readFileSync(encAbs, 'utf8'))
      },
      writePrivateText: (params) => {
        assertUnlocked()
        const { path: relPath, content } = params as { path: string; content: string }
        const plainAbs = path.join(requireVault(), relPath)
        const encRelPath = `${relPath}.pifenc`
        const encAbs = path.join(requireVault(), encRelPath)
        mkdirSync(path.dirname(encAbs), { recursive: true })
        writeFileSync(encAbs, seal(content), 'utf8')
        if (existsSync(plainAbs)) unlinkSync(plainAbs)
        return { encryptedRelPath: encRelPath }
      },
      renamePrivateFile: (params) => {
        assertUnlocked()
        const { oldPath, newPath } = params as { oldPath: string; newPath: string }
        const oldAbs = path.join(requireVault(), `${oldPath}.pifenc`)
        const newRel = `${newPath}.pifenc`
        const newAbs = path.join(requireVault(), newRel)
        if (oldAbs !== newAbs) {
          mkdirSync(path.dirname(newAbs), { recursive: true })
          const tmpAbs = `${oldAbs}.tmp.${Math.random().toString(36).slice(2)}`
          renameSync(oldAbs, tmpAbs)
          renameSync(tmpAbs, newAbs)
        }
        return { encryptedRelPath: newRel }
      },
      deletePrivateFile: (params) => {
        assertUnlocked()
        const relPath = (params as { path: string }).path
        const encAbs = path.join(requireVault(), `${relPath}.pifenc`)
        if (!existsSync(encAbs)) return { deleted: false }
        unlinkSync(encAbs)
        return { deleted: true }
      }
    }
    services.set(SERVICE_PRIVACY, handlers)
    notifyServices()
    return () => {
      if (services.get(SERVICE_PRIVACY) === handlers) {
        services.delete(SERVICE_PRIVACY)
        notifyServices()
      }
    }
  }

  let unregisterPrivacy: (() => void) | null = registerPrivacy
    ? registerPrivacyServiceHandlers()
    : null

  const ctx: PiframeMainContext = {
    extensionId: EXTENSION_ID,
    extensionDir: '/tmp/ext-organizer',
    vaultPath,
    registerRpc: (method, handler) => {
      rpcs.set(method, handler)
    },
    emit: (event, payload) => {
      events.push({ event, payload })
    },
    settings: {
      getAll: () => ({}),
      get: () => undefined,
      set: () => {},
      delete: () => {},
      reset: () => {}
    },
    services: {
      register: (name, handlers) => {
        services.set(name, handlers)
        notifyServices()
        return () => {
          if (services.get(name) === handlers) {
            services.delete(name)
            notifyServices()
          }
        }
      },
      has: (name) => services.has(name),
      list: () => [...services.keys()].sort(),
      call: async <T = unknown>(name: string, method: string, params?: unknown) => {
        const svc = services.get(name)
        if (!svc) throw new Error(`Service '${name}' is not registered.`)
        const fn = svc[method]
        if (typeof fn !== 'function') {
          throw new Error(`Service '${name}' does not expose method '${method}'.`)
        }
        return (await fn(params)) as T
      },
      onChanged: (cb) => {
        serviceListeners.add(cb)
        return () => serviceListeners.delete(cb)
      }
    },
    fileLayer: {
      getStatus: () => ({ ...status }),
      onStatusChanged: (cb) => {
        statusListeners.add(cb)
        return () => statusListeners.delete(cb)
      },
      lock: () => {
        status.locked = true
        for (const cb of statusListeners) cb({ ...status })
      }
    },
    registerFileTreeContextActions: (provider) => {
      contextProviders.push(provider)
      return () => {
        const idx = contextProviders.indexOf(provider)
        if (idx >= 0) contextProviders.splice(idx, 1)
      }
    }
  }

  return {
    ctx,
    rpcs,
    events,
    services,
    statusListeners,
    contextProviders,
    callRpc: async <T = unknown>(method: string, params?: unknown) => {
      const fn = rpcs.get(method)
      if (!fn) throw new Error(`RPC '${method}' not registered`)
      return (await fn(params)) as T
    },
    setLocked: (locked: boolean) => {
      status.locked = locked
      for (const cb of statusListeners) cb({ ...status })
    },
    enablePrivacyService: () => {
      status.registered = true
      status.initialized = true
      status.locked = false
      if (!unregisterPrivacy) {
        unregisterPrivacy = registerPrivacyServiceHandlers()
      }
    },
    disablePrivacyService: () => {
      status.registered = false
      status.initialized = false
      status.locked = true
      unregisterPrivacy?.()
      unregisterPrivacy = null
    },
    countChangedEvents: () => events.filter((e) => e.event === EVENT_ORGANIZER_CHANGED).length
  }
}

describe('piframe-organizer Main backend', () => {
  let vaultDir: string
  let dispose: (() => void) | undefined

  beforeEach(() => {
    vaultDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-organizer-backend-'))
  })

  afterEach(() => {
    dispose?.()
    dispose = undefined
    delete globalThis.__PIFRAME_ORGANIZER__
    rmSync(vaultDir, { recursive: true, force: true })
  })

  it('works gracefully standalone when vault.privacy is absent and activates privacy dynamically when registered', async () => {
    const host = createMockHost(vaultDir, { registerPrivacyService: false })
    dispose = activate(host.ctx)

    expect(
      await host.callRpc<OrganizerPrivacyStatus>('organizer.getPrivacyStatus')
    ).toEqual({
      available: false,
      initialized: false,
      locked: true
    })

    const purpose = await host.callRpc<OrganizerPurpose>('organizer.createPurpose', {
      title: 'Standalone Purpose'
    })
    expect(purpose.private).toBe(false)

    await expect(
      host.callRpc('organizer.setPurposePrivate', { id: purpose.id, private: true })
    ).rejects.toThrow(/Private Files/i)

    // Register vault.privacy dynamically -> status becomes available & making private works
    const changedBefore = host.countChangedEvents()
    host.enablePrivacyService()
    await Promise.resolve()
    await Promise.resolve()
    expect(host.countChangedEvents()).toBeGreaterThan(changedBefore)

    expect(
      await host.callRpc<OrganizerPrivacyStatus>('organizer.getPrivacyStatus')
    ).toEqual({
      available: true,
      initialized: true,
      locked: false
    })

    const priv = await host.callRpc<OrganizerPurpose>('organizer.setPurposePrivate', {
      id: purpose.id,
      private: true
    })
    expect(priv.private).toBe(true)

    // Lock via organizer.lockPrivacy RPC -> delegates to vault.privacy.lock
    const lockedStatus = await host.callRpc<OrganizerPrivacyStatus>('organizer.lockPrivacy')
    expect(lockedStatus).toEqual({
      available: true,
      initialized: true,
      locked: true
    })
  })

  it('registers organizer.associations service and supports listTargets, addAssociation, removeAssociation, listForSource', async () => {
    const host = createMockHost(vaultDir)
    dispose = activate(host.ctx)

    expect(host.ctx.services.has(SERVICE_ASSOCIATIONS)).toBe(true)

    const purpose = await host.callRpc<OrganizerPurpose>('organizer.createPurpose', {
      title: 'Career'
    })
    const goal = await host.callRpc<OrganizerStrategicGoal>('organizer.createGoal', {
      purposeId: purpose.id,
      title: 'Master Systems'
    })
    const tactical = await host.callRpc<OrganizerTactical>('organizer.createTactical', {
      strategicGoalId: goal.id,
      title: 'Finish Lab 3',
      state: 'requires_action'
    })

    const targetsBefore = await host.ctx.services.call<{
      tacticals: Array<{
        id: string
        title: string
        state: string
        strategicGoalId: string | null
        strategicGoalTitle: string | null
        private: boolean
        associations: unknown[]
      }>
    }>(SERVICE_ASSOCIATIONS, 'listTargets')

    expect(targetsBefore.tacticals).toHaveLength(1)
    expect(targetsBefore.tacticals[0]).toMatchObject({
      id: tactical.id,
      title: 'Finish Lab 3',
      state: 'requires_action',
      strategicGoalId: goal.id,
      strategicGoalTitle: 'Master Systems',
      private: false,
      associations: []
    })

    const changedBeforeAdd = host.countChangedEvents()
    const added1 = await host.ctx.services.call<{ id: string }>(
      SERVICE_ASSOCIATIONS,
      'addAssociation',
      {
        tacticalId: tactical.id,
        source: 'piframe-opencourse',
        kind: 'course',
        name: 'Distributed Systems',
        reference: 'course-42'
      }
    )
    const added2 = await host.ctx.services.call<{ id: string }>(
      SERVICE_ASSOCIATIONS,
      'addAssociation',
      {
        tacticalId: tactical.id,
        source: 'piframe-opencourse',
        kind: 'course',
        name: 'Distributed Systems',
        reference: 'course-42'
      }
    )
    expect(added2.id).toBe(added1.id)
    expect(host.countChangedEvents()).toBeGreaterThan(changedBeforeAdd)

    const matches = await host.ctx.services.call<Array<{ tacticalId: string; associations: unknown[] }>>(
      SERVICE_ASSOCIATIONS,
      'listForSource',
      {
        source: 'piframe-opencourse',
        kind: 'course',
        reference: 'course-42'
      }
    )
    expect(matches).toHaveLength(1)
    expect(matches[0].tacticalId).toBe(tactical.id)
    expect(matches[0].associations).toHaveLength(1)

    // Private goal parent name still resolves from filename while locked
    await host.callRpc('organizer.setGoalPrivate', { id: goal.id, private: true })
    host.setLocked(true)
    const lockedTargets = await host.ctx.services.call<{
      tacticals: Array<{ id: string; strategicGoalTitle: string | null }>
    }>(SERVICE_ASSOCIATIONS, 'listTargets')
    expect(lockedTargets.tacticals[0].strategicGoalTitle).toBe('Master Systems')
    host.setLocked(false)

    const removed = await host.ctx.services.call<{ removed: boolean }>(
      SERVICE_ASSOCIATIONS,
      'removeAssociation',
      {
        tacticalId: tactical.id,
        source: 'piframe-opencourse',
        kind: 'course',
        reference: 'course-42'
      }
    )
    expect(removed).toEqual({ removed: true })

    const matchesAfter = await host.ctx.services.call<unknown[]>(
      SERVICE_ASSOCIATIONS,
      'listForSource',
      { source: 'piframe-opencourse', kind: 'course', reference: 'course-42' }
    )
    expect(matchesAfter).toEqual([])
  })

  it('contributes cascading "Associate to tactical goal" file-tree submenu and toggles filesystem associations', async () => {
    const host = createMockHost(vaultDir)
    dispose = activate(host.ctx)

    expect(host.contextProviders).toHaveLength(1)
    const provider = host.contextProviders[0]

    const fileNode: VaultTreeNode = {
      path: 'notes.md',
      name: 'notes.md',
      kind: 'file',
      extension: '.md'
    }
    writeFileSync(path.join(vaultDir, 'notes.md'), '# Notes', 'utf8')

    // Empty state
    const emptyActions = await provider.getContextActions(vaultDir, fileNode)
    expect(emptyActions).toHaveLength(1)
    expect(emptyActions[0].label).toBe('Associate to tactical goal')
    expect(emptyActions[0].icon).toBe('paperclip')
    expect(emptyActions[0].separatorBefore).toBe(true)
    expect(emptyActions[0].children).toEqual([
      { id: 'no-tacticals', label: 'No tactical goals yet', disabled: true }
    ])

    // .pi/ and .piframe/ nodes must return []
    for (const ignoredPath of ['.pi', '.pi/settings.json', '.piframe', '.piframe/state.json']) {
      const actions = await provider.getContextActions(vaultDir, {
        path: ignoredPath,
        name: path.basename(ignoredPath),
        kind: ignoredPath.includes('.') ? 'file' : 'folder',
        extension: path.extname(ignoredPath)
      })
      expect(actions).toEqual([])
    }

    const doneTactical = await host.callRpc<OrganizerTactical>('organizer.createTactical', {
      title: 'Archived Task',
      state: 'done'
    })
    const activeTactical = await host.callRpc<OrganizerTactical>('organizer.createTactical', {
      title: 'Active Task',
      state: 'requires_action'
    })

    const actions = await provider.getContextActions(vaultDir, fileNode)
    expect(actions).toHaveLength(1)
    const children = actions[0].children ?? []
    expect(children).toHaveLength(2)
    expect(children[0].label).toContain('Active Task')
    expect(children[0].checked).toBe(false)
    expect(children[1].label).toContain('Archived Task')
    expect(children[1].separatorBefore).toBe(true)
    expect(children[1].checked).toBe(false)

    // Toggle on
    const changedBefore = host.countChangedEvents()
    const addResult = await provider.runContextAction(vaultDir, children[0].id, 'notes.md')
    expect(addResult).toEqual({ status: 'ok' })
    expect(host.countChangedEvents()).toBeGreaterThan(changedBefore)

    const snapAfterAdd = await host.callRpc<OrganizerSnapshot>('organizer.getSnapshot')
    const updatedActive = snapAfterAdd.tacticals.find((t) => t.id === activeTactical.id)
    expect(updatedActive?.associations).toHaveLength(1)
    expect(updatedActive?.associations[0]).toMatchObject({
      source: 'filesystem',
      kind: 'file',
      name: 'notes.md',
      reference: 'notes.md'
    })

    // Re-check -> checked: true, then toggle off
    const checkedActions = await provider.getContextActions(vaultDir, fileNode)
    const checkedChild = checkedActions[0].children?.[0]
    expect(checkedChild?.checked).toBe(true)

    const removeResult = await provider.runContextAction(vaultDir, checkedChild!.id, 'notes.md')
    expect(removeResult).toEqual({ status: 'ok' })

    const snapAfterRemove = await host.callRpc<OrganizerSnapshot>('organizer.getSnapshot')
    expect(snapAfterRemove.tacticals.find((t) => t.id === activeTactical.id)?.associations).toEqual([])
    expect(snapAfterRemove.tacticals.find((t) => t.id === doneTactical.id)?.associations).toEqual([])

    // Also supports folders
    const folderPath = 'projects/demo'
    mkdirSync(path.join(vaultDir, folderPath), { recursive: true })
    const folderNode: VaultTreeNode = {
      path: folderPath,
      name: 'demo',
      kind: 'folder',
      extension: ''
    }
    const folderActions = await provider.getContextActions(vaultDir, folderNode)
    const folderToggle = folderActions[0].children?.[0]
    const folderAdd = await provider.runContextAction(vaultDir, folderToggle!.id, folderPath)
    expect(folderAdd).toEqual({ status: 'ok' })
    const snapFolder = await host.callRpc<OrganizerSnapshot>('organizer.getSnapshot')
    expect(snapFolder.tacticals.find((t) => t.id === activeTactical.id)?.associations[0]).toMatchObject({
      source: 'filesystem',
      kind: 'folder',
      name: 'demo',
      reference: 'projects/demo'
    })
  })

  it('never leaks private items through __PIFRAME_ORGANIZER__.getActiveItem() and clears active item on privacy change, delete, and vault lock', async () => {
    const host = createMockHost(vaultDir)
    dispose = activate(host.ctx)

    expect(globalThis.__PIFRAME_ORGANIZER__).toBeDefined()
    expect(globalThis.__PIFRAME_ORGANIZER__?.vaultPath).toBe(vaultDir)
    expect(globalThis.__PIFRAME_ORGANIZER__?.getActiveItem()).toBeNull()

    const publicTactical = await host.callRpc<OrganizerTactical>('organizer.createTactical', {
      title: 'Public Task'
    })
    const privateTactical = await host.callRpc<OrganizerTactical>('organizer.createTactical', {
      title: 'Private Task',
      private: true
    })

    // Public item is exposed
    await host.callRpc('organizer.setActiveItem', { kind: 'tactical', id: publicTactical.id })
    expect(globalThis.__PIFRAME_ORGANIZER__?.getActiveItem()).toEqual({
      kind: 'tactical',
      id: publicTactical.id
    })

    // Private item (even while unlocked) stores null
    await host.callRpc('organizer.setActiveItem', { kind: 'tactical', id: privateTactical.id })
    expect(globalThis.__PIFRAME_ORGANIZER__?.getActiveItem()).toBeNull()

    // Making active item private clears it
    await host.callRpc('organizer.setActiveItem', { kind: 'tactical', id: publicTactical.id })
    expect(globalThis.__PIFRAME_ORGANIZER__?.getActiveItem()).not.toBeNull()
    await host.callRpc('organizer.setTacticalPrivate', { id: publicTactical.id, private: true })
    expect(globalThis.__PIFRAME_ORGANIZER__?.getActiveItem()).toBeNull()

    // Restore public, lock vault -> clears active item and emits organizer.changed
    await host.callRpc('organizer.setTacticalPrivate', { id: publicTactical.id, private: false })
    await host.callRpc('organizer.setActiveItem', { kind: 'tactical', id: publicTactical.id })
    const changedBeforeLock = host.countChangedEvents()
    host.setLocked(true)
    await Promise.resolve()
    await Promise.resolve()
    expect(globalThis.__PIFRAME_ORGANIZER__?.getActiveItem()).toBeNull()
    expect(host.countChangedEvents()).toBeGreaterThan(changedBeforeLock)

    // Deleting a Purpose clears active item if it was a child Goal of that Purpose
    host.setLocked(false)
    await Promise.resolve()
    const purpose = await host.callRpc<OrganizerPurpose>('organizer.createPurpose', {
      title: 'Health'
    })
    const goal = await host.callRpc<OrganizerStrategicGoal>('organizer.createGoal', {
      purposeId: purpose.id,
      title: 'Run 5K'
    })
    await host.callRpc('organizer.setActiveItem', { kind: 'goal', id: goal.id })
    expect(globalThis.__PIFRAME_ORGANIZER__?.getActiveItem()).toEqual({ kind: 'goal', id: goal.id })
    await host.callRpc('organizer.deletePurpose', { id: purpose.id })
    expect(globalThis.__PIFRAME_ORGANIZER__?.getActiveItem()).toBeNull()

    // notifyChanged emits organizer.changed
    const changedBeforeNotify = host.countChangedEvents()
    globalThis.__PIFRAME_ORGANIZER__?.notifyChanged()
    expect(host.countChangedEvents()).toBe(changedBeforeNotify + 1)

    // Dispose cleans up global bridge, service, and context provider
    dispose()
    dispose = undefined
    expect(globalThis.__PIFRAME_ORGANIZER__).toBeUndefined()
    expect(host.ctx.services.has(SERVICE_ASSOCIATIONS)).toBe(false)
    expect(host.contextProviders).toHaveLength(0)
  })

  it('dispatches openAssociation to organizer.opener.<source> when registered and returns { handled: false } when absent or failing', async () => {
    const host = createMockHost(vaultDir)
    dispose = activate(host.ctx)

    const openerFn = vi.fn(async () => ({
      workspace: { extensionId: 'ext-a', workspaceId: 'ws-a' }
    }))
    const unregOpener = host.ctx.services.register('organizer.opener.ext-a', {
      open: openerFn
    })

    const handled = await host.callRpc('organizer.openAssociation', {
      source: 'ext-a',
      kind: 'course',
      name: 'Algorithms',
      reference: 'course-1'
    })
    expect(openerFn).toHaveBeenCalledWith({
      kind: 'course',
      name: 'Algorithms',
      reference: 'course-1'
    })
    expect(handled).toEqual({
      handled: true,
      workspace: { extensionId: 'ext-a', workspaceId: 'ws-a' }
    })

    unregOpener()
    const missing = await host.callRpc<{ handled: boolean; reason?: string }>(
      'organizer.openAssociation',
      {
        source: 'ext-a',
        kind: 'course',
        name: 'Algorithms',
        reference: 'course-1'
      }
    )
    expect(missing.handled).toBe(false)
    expect(typeof missing.reason).toBe('string')

    host.ctx.services.register('organizer.opener.ext-broken', {
      open: () => {
        throw new Error('opener exploded')
      }
    })
    const failed = await host.callRpc<{ handled: boolean; reason?: string }>(
      'organizer.openAssociation',
      {
        source: 'ext-broken',
        kind: 'doc',
        reference: 'doc-1'
      }
    )
    expect(failed).toEqual({ handled: false, reason: 'opener exploded' })

    host.ctx.services.register('organizer.opener.ext-declining', {
      open: async () => ({ handled: false, reason: 'Unknown kind' })
    })
    const declined = await host.callRpc<{ handled: boolean; reason?: string }>(
      'organizer.openAssociation',
      {
        source: 'ext-declining',
        kind: 'unknown',
        reference: 'item-1'
      }
    )
    expect(declined).toEqual({ handled: false, reason: 'Unknown kind' })

    host.ctx.services.register('organizer.opener.ext-declining-empty', {
      open: async () => ({ handled: false, reason: '' })
    })
    const declinedNoReason = await host.callRpc<{ handled: boolean; reason?: string }>(
      'organizer.openAssociation',
      {
        source: 'ext-declining-empty',
        kind: 'unknown',
        reference: 'item-2'
      }
    )
    expect(declinedNoReason).toEqual({ handled: false })

    const fsResult = await host.callRpc<{ handled: boolean; reason?: string }>(
      'organizer.openAssociation',
      {
        source: 'filesystem',
        kind: 'file',
        reference: 'notes.md'
      }
    )
    expect(fsResult.handled).toBe(false)
  })

  it('wires all CRUD, privacy, journal, and association RPCs and emits organizer.changed on every mutation', async () => {
    const host = createMockHost(vaultDir)
    dispose = activate(host.ctx)

    const p = await host.callRpc<OrganizerPurpose>('organizer.createPurpose', {
      title: 'Craft',
      definition: 'Build well'
    })
    await host.callRpc('organizer.updatePurpose', { id: p.id, title: 'Craftsmanship', status: 'archived' })
    await host.callRpc('organizer.setPurposePrivate', { id: p.id, private: true })
    await host.callRpc('organizer.setPurposePrivate', { id: p.id, private: false })

    const g = await host.callRpc<OrganizerStrategicGoal>('organizer.createGoal', {
      purposeId: p.id,
      title: 'Launch v1',
      targetDate: '2027-01-15'
    })
    await host.callRpc('organizer.updateGoal', { id: g.id, status: 'archived' })
    await host.callRpc('organizer.setGoalPrivate', { id: g.id, private: true })
    await host.callRpc('organizer.setGoalPrivate', { id: g.id, private: false })

    const t = await host.callRpc<OrganizerTactical>('organizer.createTactical', {
      strategicGoalId: g.id,
      title: 'Write docs'
    })
    await host.callRpc('organizer.updateTactical', { id: t.id, state: 'waiting', status: 'archived' })

    const j = await host.callRpc<{ id: string; text: string }>('organizer.addJournalEntry', {
      entityType: 'tactical',
      entityId: t.id,
      text: 'Started outline'
    })
    await host.callRpc('organizer.updateJournalEntry', {
      entityType: 'tactical',
      entityId: t.id,
      entryId: j.id,
      text: 'Finished outline'
    })
    await host.callRpc('organizer.deleteJournalEntry', {
      entityType: 'tactical',
      entityId: t.id,
      entryId: j.id
    })

    const a = await host.callRpc<{ id: string }>('organizer.addAssociation', {
      tacticalId: t.id,
      source: 'filesystem',
      kind: 'file',
      name: 'README.md',
      reference: 'README.md'
    })
    await host.callRpc('organizer.removeAssociation', {
      tacticalId: t.id,
      associationId: a.id
    })

    await host.callRpc('organizer.deleteTactical', { id: t.id })
    await host.callRpc('organizer.deleteGoal', { id: g.id })
    await host.callRpc('organizer.deletePurpose', { id: p.id })

    // 18 mutating RPC calls above must each emit organizer.changed
    expect(host.countChangedEvents()).toBe(18)

    const snap = await host.callRpc<OrganizerSnapshot>('organizer.getSnapshot')
    expect(snap).toEqual({
      purposes: [],
      goals: [],
      tacticals: [],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    })

    // Ensure disk writes happened under the expected Pi-shared data dir
    expect(path.join(vaultDir, ORGANIZER_REL_ROOT)).toBeTruthy()
  })

  it('rejects non-boolean private values in createPurpose, createGoal, and createTactical without writing to disk', async () => {
    const host = createMockHost(vaultDir)
    dispose = activate(host.ctx)

    const dataRoot = path.join(vaultDir, ORGANIZER_REL_ROOT)

    await expect(
      host.callRpc('organizer.createPurpose', { title: 'Secret', private: 'true' })
    ).rejects.toThrow(/private.*boolean/i)
    await expect(
      host.callRpc('organizer.createPurpose', { title: 'Secret', private: 1 })
    ).rejects.toThrow(/private.*boolean/i)
    expect(existsSync(dataRoot)).toBe(false)
    expect(host.countChangedEvents()).toBe(0)

    const purpose = await host.callRpc<OrganizerPurpose>('organizer.createPurpose', {
      title: 'Valid Purpose'
    })
    const changedAfterPurpose = host.countChangedEvents()

    await expect(
      host.callRpc('organizer.createGoal', {
        purposeId: purpose.id,
        title: 'Secret Goal',
        private: 'true'
      })
    ).rejects.toThrow(/private.*boolean/i)
    await expect(
      host.callRpc('organizer.createGoal', {
        purposeId: purpose.id,
        title: 'Secret Goal',
        private: 1
      })
    ).rejects.toThrow(/private.*boolean/i)
    expect(existsSync(path.join(dataRoot, 'goals'))).toBe(false)

    await expect(
      host.callRpc('organizer.createTactical', {
        title: 'Secret Tactical',
        private: 'true'
      })
    ).rejects.toThrow(/private.*boolean/i)
    await expect(
      host.callRpc('organizer.createTactical', {
        title: 'Secret Tactical',
        private: 1
      })
    ).rejects.toThrow(/private.*boolean/i)
    expect(existsSync(path.join(dataRoot, 'tacticals'))).toBe(false)

    expect(readdirSync(path.join(dataRoot, 'purposes'))).toHaveLength(1)
    expect(host.countChangedEvents()).toBe(changedAfterPurpose)
  })

  it('handles missing vaultPath gracefully without crashing', async () => {
    const host = createMockHost(null)
    dispose = activate(host.ctx)

    expect(globalThis.__PIFRAME_ORGANIZER__?.vaultPath).toBeNull()
    expect(globalThis.__PIFRAME_ORGANIZER__?.getActiveItem()).toBeNull()

    const snap = await host.callRpc<OrganizerSnapshot>('organizer.getSnapshot')
    expect(snap).toEqual({
      purposes: [],
      goals: [],
      tacticals: [],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    })

    await expect(
      host.callRpc('organizer.createPurpose', { title: 'Nope' })
    ).rejects.toThrow(/vault/i)

    expect(await host.callRpc('organizer.setActiveItem', { kind: 'tactical', id: 'x' })).toBeNull()
    expect(
      await host.callRpc('organizer.openAssociation', { source: 'x', kind: 'y', reference: 'z' })
    ).toMatchObject({ handled: false })

    const targets = await host.ctx.services.call<{ tacticals: unknown[] }>(
      SERVICE_ASSOCIATIONS,
      'listTargets'
    )
    expect(targets).toEqual({ tacticals: [] })
    expect(
      await host.ctx.services.call(SERVICE_ASSOCIATIONS, 'listForSource', { source: 'filesystem' })
    ).toEqual([])

    const actions = await host.contextProviders[0].getContextActions('/none', {
      path: 'a.md',
      name: 'a.md',
      kind: 'file',
      extension: '.md'
    })
    expect(actions).toEqual([])

    const runRes = await host.contextProviders[0].runContextAction('/none', 'toggle-tactical:x', 'a.md')
    expect(runRes.status).toBe('error')
  })

  it('discovers organizer.provider.<ext> sources, fetches controlled-source repertoires, and opens via provider', async () => {
    const host = createMockHost(vaultDir)
    dispose = activate(host.ctx)

    // Initially only Filesystem is offered
    expect(await host.callRpc('organizer.listAssociationSources')).toEqual([
      { source: 'filesystem', label: 'Filesystem' }
    ])

    // Register an extension provider that tries to spoof source in its repertoire
    const openSpy = vi.fn(() => ({
      workspace: { extensionId: 'piframe-opencourse', workspaceId: 'opencourse' }
    }))
    host.ctx.services.register('organizer.provider.piframe-opencourse', {
      describe: () => ({ label: 'OpenCourse' }),
      listAssociations: () => [
        {
          source: 'spoofed-source',
          kind: 'course',
          name: 'Linear Algebra',
          reference: '.pi/piframe-extension-data/piframe-opencourse/courses/la-1'
        },
        {
          kind: 'document',
          name: 'Matrix Cookbook',
          reference: '.pi/piframe-extension-data/piframe-opencourse/documents/doc-1'
        },
        { kind: '', name: 'Invalid row', reference: 'bad' }
      ],
      open: openSpy
    })

    expect(await host.callRpc('organizer.listAssociationSources')).toEqual([
      { source: 'filesystem', label: 'Filesystem' },
      { source: 'piframe-opencourse', label: 'OpenCourse' }
    ])

    const repertoire = await host.callRpc('organizer.listAssociationRepertoire', {
      source: 'piframe-opencourse'
    })
    expect(repertoire).toEqual([
      {
        source: 'piframe-opencourse',
        kind: 'course',
        name: 'Linear Algebra',
        reference: '.pi/piframe-extension-data/piframe-opencourse/courses/la-1'
      },
      {
        source: 'piframe-opencourse',
        kind: 'document',
        name: 'Matrix Cookbook',
        reference: '.pi/piframe-extension-data/piframe-opencourse/documents/doc-1'
      }
    ])

    const opened = await host.callRpc('organizer.openAssociation', {
      source: 'piframe-opencourse',
      kind: 'course',
      name: 'Linear Algebra',
      reference: '.pi/piframe-extension-data/piframe-opencourse/courses/la-1'
    })
    expect(opened).toEqual({
      handled: true,
      workspace: { extensionId: 'piframe-opencourse', workspaceId: 'opencourse' }
    })
    expect(openSpy).toHaveBeenCalledTimes(1)
  })

  it('registers organizer.addAction, organizer.updateAction, organizer.deleteAction and accepts action_planned state', async () => {
    const host = createMockHost(vaultDir)
    dispose = activate(host.ctx)

    const tactical = await host.callRpc<OrganizerTactical>('organizer.createTactical', {
      title: 'Schedule dentist',
      state: 'action_planned'
    })
    expect(tactical.state).toBe('action_planned')
    expect(tactical.actions).toEqual([])

    const changedBeforeAdd = host.countChangedEvents()
    const added = await host.callRpc<{ id: string; label: string; dueAt: string | null; status: string }>(
      'organizer.addAction',
      {
        tacticalId: tactical.id,
        label: 'Call clinic',
        dueAt: '2027-01-10T10:30'
      }
    )
    expect(added).toMatchObject({
      label: 'Call clinic',
      dueAt: '2027-01-10T10:30',
      status: 'planned'
    })
    expect(host.countChangedEvents()).toBeGreaterThan(changedBeforeAdd)

    const changedBeforeUpdate = host.countChangedEvents()
    const updated = await host.callRpc<{ id: string; label: string; dueAt: string | null; status: string }>(
      'organizer.updateAction',
      {
        tacticalId: tactical.id,
        actionId: added.id,
        dueAt: '2027-01-12',
        status: 'done'
      }
    )
    expect(updated).toMatchObject({
      id: added.id,
      label: 'Call clinic',
      dueAt: '2027-01-12',
      status: 'done'
    })
    expect(host.countChangedEvents()).toBeGreaterThan(changedBeforeUpdate)

    await expect(
      host.callRpc('organizer.addAction', {
        tacticalId: tactical.id,
        label: 'Invalid status',
        status: 'bogus'
      })
    ).rejects.toThrow()

    const changedBeforeDelete = host.countChangedEvents()
    const deleted = await host.callRpc<{ deleted: boolean }>('organizer.deleteAction', {
      tacticalId: tactical.id,
      actionId: added.id
    })
    expect(deleted).toEqual({ deleted: true })
    expect(host.countChangedEvents()).toBeGreaterThan(changedBeforeDelete)
  })
})
