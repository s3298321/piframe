import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CalendarStore } from '../src/main/store'
import { SyncStateStore } from '../src/main/sync-state-store'
import type {
  BackendRpcHandler,
  CalendarGlobalBridge,
  CalendarSyncStatusSnapshot,
  ExtensionBackendMcpApi,
  ExtensionBackendSettingsApi,
  ExtensionMcpToolCallResult,
  ExtensionMcpToolDescriptor,
  ExtensionSettingsReadScope,
  ExtensionSettingsScope,
  ExtensionSettingsTarget,
  PiframeExtensionSettingsChangedEvent,
  PiframeMainContext
} from '../src/shared/types'
import registerCalendarTools, {
  createCalendarTools,
  type PiExtensionAPI,
  type PiToolDefinition
} from '../index'
import { activate } from '../src/main/index'

const EXPECTED_TOOL_NAMES = [
  'calendar_list_calendars',
  'calendar_create_calendar',
  'calendar_list_events',
  'calendar_get_event',
  'calendar_create_event',
  'calendar_update_event',
  'calendar_delete_event',
  'calendar_get_active_context',
  'calendar_sync_now',
  'calendar_navigate'
] as const

const tmpDirs: string[] = []
const disposers: Array<() => void> = []

function makeTempProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-cal-pitools-'))
  tmpDirs.push(dir)
  return dir
}

function collectTools(): Map<string, PiToolDefinition> {
  const map = new Map<string, PiToolDefinition>()
  const api: PiExtensionAPI = {
    registerTool(tool) {
      map.set(tool.name, tool)
    }
  }
  registerCalendarTools(api)
  return map
}

function createMockSettings(initial?: {
  user?: Record<string, unknown>
  project?: Record<string, unknown>
}): {
  settings: ExtensionBackendSettingsApi
  set: (key: string, value: unknown, scope: ExtensionSettingsScope) => void
  userMap: Map<string, unknown>
  projectMap: Map<string, unknown>
} {
  const userMap = new Map<string, unknown>(Object.entries(initial?.user ?? {}))
  const projectMap = new Map<string, unknown>(Object.entries(initial?.project ?? {}))
  const listeners = new Set<(event: PiframeExtensionSettingsChangedEvent) => void>()

  const emitChange = (scope: ExtensionSettingsScope, key?: string) => {
    const event: PiframeExtensionSettingsChangedEvent = {
      extensionId: 'piframe-calendar',
      target: 'piframe',
      scope,
      ...(key !== undefined ? { key } : {})
    }
    for (const listener of listeners) {
      listener(event)
    }
  }

  const getMap = (scope: ExtensionSettingsScope) => (scope === 'project' ? projectMap : userMap)

  const getAll = (
    scope: ExtensionSettingsReadScope = 'effective',
    _target?: ExtensionSettingsTarget
  ): Record<string, unknown> => {
    if (scope === 'user') return Object.fromEntries(userMap)
    if (scope === 'project') return Object.fromEntries(projectMap)
    return {
      ...Object.fromEntries(userMap),
      ...Object.fromEntries(projectMap)
    }
  }

  const settings: ExtensionBackendSettingsApi = {
    getAll,
    get(key, scope = 'effective') {
      if (scope === 'user') return userMap.get(key)
      if (scope === 'project') return projectMap.get(key)
      return projectMap.has(key) ? projectMap.get(key) : userMap.get(key)
    },
    set(key, value, scope = 'project') {
      getMap(scope).set(key, value)
      emitChange(scope, key)
    },
    delete(key, scope = 'project') {
      getMap(scope).delete(key)
      emitChange(scope, key)
    },
    reset(scope = 'project') {
      getMap(scope).clear()
      emitChange(scope)
    },
    getSecretStatus(key) {
      return { key, configured: false, source: 'none' }
    },
    listSecrets() {
      return []
    },
    setSecret(key) {
      return { key, configured: true, source: 'stored' }
    },
    deleteSecret() {},
    resolveSecret() {
      return undefined
    },
    onChange(handler) {
      listeners.add(handler)
      return () => {
        listeners.delete(handler)
      }
    }
  }

  return {
    settings,
    set: (key, value, scope) => settings.set(key, value, scope, 'piframe'),
    userMap,
    projectMap
  }
}

function createDirectMcpMock(overrides?: {
  listTools?: () => Promise<ExtensionMcpToolDescriptor[]>
  callTool?: (
    serverName: string,
    toolName: string,
    args?: Record<string, unknown>
  ) => Promise<ExtensionMcpToolCallResult>
}) {
  const defaultTools: ExtensionMcpToolDescriptor[] = [
    {
      name: 'GOOGLECALENDAR_LIST_CALENDARS',
      inputSchema: { type: 'object', properties: { page_token: { type: 'string' } } }
    },
    {
      name: 'GOOGLECALENDAR_EVENTS_LIST',
      inputSchema: {
        type: 'object',
        properties: {
          calendar_id: { type: 'string' },
          sync_token: { type: 'string' },
          time_min: { type: 'string' },
          time_max: { type: 'string' },
          show_deleted: { type: 'boolean' },
          single_events: { type: 'boolean' }
        }
      }
    },
    {
      name: 'GOOGLECALENDAR_CREATE_EVENT',
      inputSchema: {
        type: 'object',
        properties: {
          calendar_id: { type: 'string' },
          summary: { type: 'string' },
          description: { type: 'string' },
          start_datetime: { type: 'string' },
          end_datetime: { type: 'string' }
        }
      }
    },
    {
      name: 'GOOGLECALENDAR_PATCH_EVENT',
      inputSchema: {
        type: 'object',
        properties: {
          calendar_id: { type: 'string' },
          event_id: { type: 'string' },
          summary: { type: 'string' },
          start_datetime: { type: 'string' },
          end_datetime: { type: 'string' }
        }
      }
    },
    {
      name: 'GOOGLECALENDAR_DELETE_EVENT',
      inputSchema: {
        type: 'object',
        properties: {
          calendar_id: { type: 'string' },
          event_id: { type: 'string' }
        }
      }
    }
  ]

  const mcp: {
    listServers: ReturnType<typeof vi.fn<ExtensionBackendMcpApi['listServers']>>
    listTools: ReturnType<typeof vi.fn<ExtensionBackendMcpApi['listTools']>>
    callTool: ReturnType<typeof vi.fn<ExtensionBackendMcpApi['callTool']>>
  } = {
    listServers: vi.fn<ExtensionBackendMcpApi['listServers']>(() => [
      {
        name: 'composio',
        scope: 'global',
        enabled: true,
        transport: 'http',
        usesOAuth: true,
        hasStoredOAuthCredentials: true
      }
    ]),
    listTools: vi.fn<ExtensionBackendMcpApi['listTools']>(
      async () => (overrides?.listTools ? overrides.listTools() : defaultTools)
    ),
    callTool: vi.fn<ExtensionBackendMcpApi['callTool']>(async (serverName, toolName, args) => {
      if (overrides?.callTool) {
        return overrides.callTool(serverName, toolName, args)
      }
      if (toolName === 'GOOGLECALENDAR_LIST_CALENDARS') {
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                items: [{ id: 'primary', summary: 'Primary', primary: true }]
              })
            }
          ]
        }
      }
      if (toolName === 'GOOGLECALENDAR_EVENTS_LIST') {
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                items: [],
                nextSyncToken: 'tok_1'
              })
            }
          ]
        }
      }
      if (toolName === 'GOOGLECALENDAR_CREATE_EVENT') {
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                id: 'gcal_created_1',
                summary: String(args?.summary ?? 'Created'),
                start: { dateTime: String(args?.start_datetime ?? '2026-12-30T10:00:00Z') },
                end: { dateTime: String(args?.end_datetime ?? '2026-12-30T11:00:00Z') },
                status: 'confirmed',
                etag: '"etag-c1"',
                updated: '2026-12-30T12:00:00.000Z'
              })
            }
          ]
        }
      }
      if (toolName === 'GOOGLECALENDAR_PATCH_EVENT') {
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                id: String(args?.event_id ?? 'gcal_created_1'),
                summary: String(args?.summary ?? 'Updated'),
                start: { dateTime: String(args?.start_datetime ?? '2026-12-30T10:00:00Z') },
                end: { dateTime: String(args?.end_datetime ?? '2026-12-30T11:00:00Z') },
                status: 'confirmed',
                etag: '"etag-u1"',
                updated: '2026-12-30T12:05:00.000Z'
              })
            }
          ]
        }
      }
      if (toolName === 'GOOGLECALENDAR_DELETE_EVENT') {
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] }
      }
      return { content: [{ type: 'text', text: JSON.stringify({}) }] }
    })
  }
  return mcp
}

function createMockMainContext(options: {
  projectPath: string | null
  settings: ExtensionBackendSettingsApi
  mcp: ExtensionBackendMcpApi
}) {
  const rpcs = new Map<string, BackendRpcHandler>()
  const emitted: Array<{ event: string; payload: unknown }> = []
  const resumeHandlers = new Set<() => void>()

  const ctx: PiframeMainContext = {
    extensionId: 'piframe-calendar',
    extensionDir: '/tmp/piframe-calendar',
    projectPath: options.projectPath,
    registerRpc(method, handler) {
      rpcs.set(method, handler)
    },
    emit(event, payload) {
      emitted.push({ event, payload })
    },
    settings: options.settings,
    files: {
      stat: () => {
        throw new Error('Not used')
      },
      readText: () => {
        throw new Error('Not used')
      },
      readBytes: () => {
        throw new Error('Not used')
      },
      writeText: () => {
        throw new Error('Not used')
      },
      writeBytes: () => {
        throw new Error('Not used')
      }
    },
    mcp: options.mcp,
    onSystemResume(handler) {
      resumeHandlers.add(handler)
      return () => {
        resumeHandlers.delete(handler)
      }
    }
  }

  return {
    ctx,
    rpcs,
    emitted,
    triggerResume() {
      for (const handler of resumeHandlers) {
        handler()
      }
    },
    callRpc: async <T = unknown>(method: string, params?: unknown): Promise<T> => {
      const handler = rpcs.get(method)
      if (!handler) throw new Error(`RPC not registered: ${method}`)
      return (await handler(params)) as T
    }
  }
}

async function runTool(
  tools: Map<string, PiToolDefinition>,
  name: string,
  params: Record<string, unknown>,
  cwd: string
) {
  const tool = tools.get(name)
  if (!tool) throw new Error(`Tool not registered: ${name}`)
  return tool.execute(`call_${name}`, params, undefined, undefined, { cwd })
}

afterEach(() => {
  vi.useRealTimers()
  while (disposers.length > 0) {
    const dispose = disposers.pop()!
    dispose()
  }
  delete (globalThis as { __PIFRAME_CALENDAR__?: CalendarGlobalBridge }).__PIFRAME_CALENDAR__
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true })
  }
})

describe('piframe-calendar Pi tools (standalone CLI mode)', () => {
  it('registers all 10 tools and performs full CRUD + tombstone + standalone sync message', async () => {
    const project = makeTempProject()
    const tools = collectTools()

    expect(createCalendarTools()).toHaveLength(10)
    expect([...tools.keys()].sort()).toEqual([...EXPECTED_TOOL_NAMES].sort())

    // Active context returns unavailable in standalone CLI mode
    const ctxRes = await runTool(tools, 'calendar_get_active_context', {}, project)
    expect(ctxRes.isError).toBeFalsy()
    expect(ctxRes.details).toMatchObject({ available: false, mode: 'cli' })

    // Create a calendar
    const createCalRes = await runTool(
      tools,
      'calendar_create_calendar',
      { id: 'work', name: 'Work', color: '#10b981' },
      project
    )
    expect(createCalRes.isError).toBeFalsy()
    expect((createCalRes.details as { id: string }).id).toBe('work')

    // List calendars
    const listCalRes = await runTool(tools, 'calendar_list_calendars', {}, project)
    expect((listCalRes.details as { calendars: Array<{ id: string }> }).calendars.map((c) => c.id)).toEqual(
      expect.arrayContaining(['personal', 'work'])
    )

    // Create event
    const createEvtRes = await runTool(
      tools,
      'calendar_create_event',
      {
        calendarId: 'work',
        title: 'Sprint Planning',
        start: '2026-12-30T09:00:00Z',
        end: '2026-12-30T10:00:00Z',
        location: 'Room A',
        description: 'Plan Q1 work'
      },
      project
    )
    expect(createEvtRes.isError).toBeFalsy()
    const createdId = (createEvtRes.details as { id: string }).id

    // List & get event
    const listEvtRes = await runTool(
      tools,
      'calendar_list_events',
      { start: '2026-12-01', end: '2027-01-01', calendarId: 'work' },
      project
    )
    expect((listEvtRes.details as { count: number }).count).toBe(1)

    const getEvtRes = await runTool(tools, 'calendar_get_event', { id: createdId }, project)
    expect((getEvtRes.details as { title: string }).title).toBe('Sprint Planning')

    // Update event
    const updateEvtRes = await runTool(
      tools,
      'calendar_update_event',
      { id: createdId, title: 'Sprint Planning v2', location: null },
      project
    )
    expect(updateEvtRes.isError).toBeFalsy()
    expect((updateEvtRes.details as { title: string }).title).toBe('Sprint Planning v2')

    // Mark event as previously synced on disk so delete must create a tombstone
    const store = new CalendarStore(project)
    store.saveSyncedRemoteMeta(createdId, {
      serverName: 'composio',
      calendarId: 'primary',
      eventId: 'gcal_remote_99'
    })

    const deleteEvtRes = await runTool(tools, 'calendar_delete_event', { id: createdId }, project)
    expect(deleteEvtRes.isError).toBeFalsy()
    expect((deleteEvtRes.details as { deleted: boolean }).deleted).toBe(true)

    const tombstones = store.listTombstones()
    expect(tombstones).toHaveLength(1)
    expect(tombstones[0]).toMatchObject({
      id: createdId,
      calendarId: 'work',
      remote: { eventId: 'gcal_remote_99', calendarId: 'primary' }
    })

    // Sync tool returns informational non-error message in standalone CLI mode
    const syncRes = await runTool(tools, 'calendar_sync_now', {}, project)
    expect(syncRes.isError).toBeFalsy()
    expect(syncRes.content[0].text.toLowerCase()).toContain('piframe')
    expect(syncRes.details).toMatchObject({ synced: false, mode: 'cli' })
  })
})

describe('piframe-calendar Electron main backend integration', () => {
  it('wires notifyMutation, calendar.changed, outbox enqueue, and calendar_sync_now when project sync is enabled', async () => {
    const project = makeTempProject()
    const store = new CalendarStore(project)
    store.createCalendar({ id: 'work', name: 'Work' })

    const { settings } = createMockSettings({
      user: {
        'sync.adapter': 'mcp',
        'sync.mcp.serverName': 'composio',
        'sync.mcp.preset': 'composio-google-calendar',
        'sync.pollIntervalSeconds': 120,
        'sync.autoPushOnChange': true,
        'sync.conflictPolicy': 'last-write-wins'
      },
      project: {
        'sync.enabled': true,
        'sync.linkedCalendars': [
          {
            localCalendarId: 'work',
            remoteCalendarId: 'primary',
            remoteCalendarName: 'Primary',
            enabled: true
          }
        ]
      }
    })
    const mcp = createDirectMcpMock()
    const host = createMockMainContext({ projectPath: project, settings, mcp })
    disposers.push(activate(host.ctx))

    const bridge = (globalThis as { __PIFRAME_CALENDAR__?: CalendarGlobalBridge })
      .__PIFRAME_CALENDAR__
    expect(bridge).toBeDefined()
    expect(bridge?.notifyMutation).toBeTypeOf('function')
    expect(bridge?.syncNow).toBeTypeOf('function')

    const tools = collectTools()

    // Create event via Pi tool -> emits calendar.changed AND enqueues outbox create
    const createdRes = await runTool(
      tools,
      'calendar_create_event',
      {
        calendarId: 'work',
        title: 'Design Review',
        start: '2026-12-30T14:00:00Z',
        end: '2026-12-30T15:00:00Z'
      },
      project
    )
    const eventId = (createdRes.details as { id: string }).id
    expect(host.emitted.some((e) => e.event === 'calendar.changed')).toBe(true)

    const syncStateStore = new SyncStateStore(project)
    expect(syncStateStore.read().outbox).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'create',
          eventId,
          calendarId: 'work',
          remoteCalendarId: 'primary'
        })
      ])
    )

    // Update event via Pi tool -> coalesced create remains in outbox & emits calendar.changed
    const emittedCountBeforeUpdate = host.emitted.length
    await runTool(
      tools,
      'calendar_update_event',
      { id: eventId, title: 'Design Review Updated' },
      project
    )
    expect(host.emitted.length).toBeGreaterThan(emittedCountBeforeUpdate)
    expect(syncStateStore.read().outbox).toHaveLength(1)
    expect(syncStateStore.read().outbox[0].kind).toBe('create')

    // calendar_sync_now delegates to syncEngine.syncNow() and pushes the event
    const syncRes = await runTool(tools, 'calendar_sync_now', {}, project)
    expect(syncRes.isError).toBeFalsy()
    const syncStatus = syncRes.details as CalendarSyncStatusSnapshot
    expect(syncStatus.state).toBe('idle')
    expect(syncStatus.lastSummary?.pushed).toBe(1)
    expect(mcp.callTool).toHaveBeenCalledWith(
      'composio',
      'GOOGLECALENDAR_CREATE_EVENT',
      expect.objectContaining({ summary: 'Design Review Updated' }),
      undefined
    )

    // Delete synced event via Pi tool -> emits calendar.changed AND enqueues delete
    await runTool(tools, 'calendar_delete_event', { id: eventId }, project)
    expect(syncStateStore.read().outbox).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'delete',
          eventId,
          remoteEventId: 'gcal_created_1'
        })
      ])
    )

    // Snapshot & static server listing & active context RPCs
    await host.callRpc('calendar.setActiveContext', {
      view: 'week',
      anchorDate: '2026-12-30',
      selectedEventId: null,
      selectedCalendarIds: ['work']
    })
    const activeCtxTool = await runTool(tools, 'calendar_get_active_context', {}, project)
    expect(activeCtxTool.details).toMatchObject({
      available: true,
      mode: 'piframe',
      view: 'week',
      anchorDate: '2026-12-30',
      selectedCalendarIds: ['work']
    })

    const snapshot = await host.callRpc<{
      calendars: unknown[]
      occurrences: unknown[]
      events: unknown[]
      syncStatus: CalendarSyncStatusSnapshot
      uiSettings: { defaultView: string }
    }>('calendar.getSnapshot', { start: '2026-12-01', end: '2027-01-01' })
    expect(snapshot.calendars.length).toBeGreaterThanOrEqual(1)
    expect(Array.isArray(snapshot.occurrences)).toBe(true)
    expect(Array.isArray(snapshot.events)).toBe(true)
    expect(snapshot.syncStatus.enabled).toBe(true)
    expect(snapshot.uiSettings.defaultView).toBe('week')

    const servers = await host.callRpc<unknown[]>('calendar.listMcpServers')
    expect(servers).toHaveLength(1)
    expect(mcp.listServers).toHaveBeenCalledTimes(1)

    // clearSyncLogs RPC clears logs
    await host.callRpc('calendar.clearSyncLogs')
    expect(syncStateStore.read().log).toEqual([])
  })

  it('keeps sync disabled with zero MCP calls and zero project writes when sync.enabled is set ONLY in Global scope', async () => {
    vi.useFakeTimers()
    const project = makeTempProject()
    const { settings } = createMockSettings({
      user: {
        'sync.enabled': true,
        'sync.linkedCalendars': [
          {
            localCalendarId: 'personal',
            remoteCalendarId: 'primary',
            enabled: true
          }
        ],
        'sync.adapter': 'mcp',
        'sync.mcp.serverName': 'composio',
        'sync.mcp.preset': 'composio-google-calendar',
        'sync.pollIntervalSeconds': 10
      },
      project: {}
    })
    const mcp = createDirectMcpMock()
    const host = createMockMainContext({ projectPath: project, settings, mcp })
    disposers.push(activate(host.ctx))

    // Trigger system resume and advance timers well past pollIntervalSeconds
    host.triggerResume()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(mcp.listTools).not.toHaveBeenCalled()
    expect(mcp.callTool).not.toHaveBeenCalled()
    expect(fs.existsSync(path.join(project, '.pi'))).toBe(false)
    expect(fs.existsSync(path.join(project, '.piframe'))).toBe(false)

    const status = await host.callRpc<CalendarSyncStatusSnapshot>('calendar.getSyncStatus')
    expect(status.enabled).toBe(false)
    expect(status.state).toBe('disabled')

    // Clearing logs on an untouched project must also not create .piframe/
    await host.callRpc('calendar.clearSyncLogs')
    expect(fs.existsSync(path.join(project, '.piframe'))).toBe(false)
  })

  it('triggers sync on system resume ONLY when project-scoped sync.enabled === true and restarts polling after auth_required recovery', async () => {
    vi.useFakeTimers()
    const project = makeTempProject()
    let failAuth = true

    const { settings, set } = createMockSettings({
      user: {
        'sync.adapter': 'mcp',
        'sync.mcp.serverName': 'composio',
        'sync.mcp.preset': 'composio-google-calendar',
        'sync.pollIntervalSeconds': 10
      },
      project: {
        'sync.enabled': false,
        'sync.linkedCalendars': [
          {
            localCalendarId: 'personal',
            remoteCalendarId: 'primary',
            enabled: true
          }
        ]
      }
    })

    const mcp = createDirectMcpMock({
      callTool: async (_server, toolName) => {
        if (failAuth) {
          const err = new Error('OAuth token expired') as Error & { code?: string }
          err.code = 'MCP_AUTH_REQUIRED'
          throw err
        }
        if (toolName === 'GOOGLECALENDAR_EVENTS_LIST') {
          return {
            content: [{ type: 'text', text: JSON.stringify({ items: [], nextSyncToken: 'tok_ok' }) }]
          }
        }
        return { content: [{ type: 'text', text: JSON.stringify({}) }] }
      }
    })

    const host = createMockMainContext({ projectPath: project, settings, mcp })
    disposers.push(activate(host.ctx))

    // Resume while disabled does nothing
    host.triggerResume()
    await Promise.resolve()
    expect(mcp.callTool).not.toHaveBeenCalled()

    // Enable in project scope -> settings.onChange starts polling
    set('sync.enabled', true, 'project')
    host.triggerResume()
    await vi.waitFor(() => {
      expect(mcp.callTool).toHaveBeenCalled()
    })

    // Auth failure transitions to auth_required and halts polling
    const authStatus = await host.callRpc<CalendarSyncStatusSnapshot>('calendar.getSyncStatus')
    expect(authStatus.state).toBe('auth_required')
    const callsWhilePaused = mcp.callTool.mock.calls.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(mcp.callTool.mock.calls.length).toBe(callsWhilePaused)

    // Recover auth and call calendar.syncNow -> should restart polling automatically!
    failAuth = false
    const recovered = await host.callRpc<CalendarSyncStatusSnapshot>('calendar.syncNow')
    expect(recovered.state).toBe('idle')
    const callsAfterRecover = mcp.callTool.mock.calls.length

    await vi.advanceTimersByTimeAsync(11_000)
    expect(mcp.callTool.mock.calls.length).toBeGreaterThan(callsAfterRecover)
  })

  it('provisions remote calendars via calendar.ensureRemoteCalendar and prunes links + outbox on calendar.deleteCalendar', async () => {
    const project = makeTempProject()
    const { settings, projectMap } = createMockSettings({
      user: {
        'sync.adapter': 'mcp',
        'sync.mcp.serverName': 'composio',
        'sync.mcp.preset': 'composio-google-calendar',
        'sync.pollIntervalSeconds': 0
      },
      project: {
        'sync.enabled': false,
        'sync.linkedCalendars': []
      }
    })
    const mcp = createDirectMcpMock()
    const host = createMockMainContext({ projectPath: project, settings, mcp })
    disposers.push(activate(host.ctx))

    const ensured1 = await host.callRpc<{ id: string; remote?: { remoteCalendarId: string } }>(
      'calendar.ensureRemoteCalendar',
      {
        serverName: 'composio',
        remoteCalendarId: 'team@group.calendar.google.com',
        name: 'Team Calendar',
        color: '#22c55e',
        timezone: 'America/New_York'
      }
    )
    const ensured2 = await host.callRpc<{ id: string }>('calendar.ensureRemoteCalendar', {
      serverName: 'composio',
      remoteCalendarId: 'team@group.calendar.google.com',
      name: 'Team Calendar Renamed'
    })
    expect(ensured2.id).toBe(ensured1.id)

    settings.set(
      'sync.linkedCalendars',
      [
        {
          localCalendarId: ensured1.id,
          remoteCalendarId: 'team@group.calendar.google.com',
          remoteCalendarName: 'Team Calendar',
          enabled: true
        },
        {
          localCalendarId: 'personal',
          remoteCalendarId: 'primary',
          enabled: true
        }
      ],
      'project'
    )

    const syncStateStore = new SyncStateStore(project)
    syncStateStore.enqueueOutbox({
      kind: 'create',
      eventId: 'evt_on_deleted_cal',
      calendarId: ensured1.id,
      remoteCalendarId: 'team@group.calendar.google.com'
    })
    syncStateStore.mutate((state) => {
      state.syncTokens[ensured1.id] = 'tok_team'
      state.lastSyncedAtByCalendar[ensured1.id] = '2026-12-30T10:00:00.000Z'
      state.syncTokens['personal'] = 'tok_personal'
    })

    const deleted = await host.callRpc<{ deleted: boolean }>('calendar.deleteCalendar', {
      id: ensured1.id
    })
    expect(deleted.deleted).toBe(true)

    expect(projectMap.get('sync.linkedCalendars')).toEqual([
      {
        localCalendarId: 'personal',
        remoteCalendarId: 'primary',
        enabled: true
      }
    ])
    const stateAfter = syncStateStore.read()
    expect(stateAfter.outbox).toEqual([])
    expect(stateAfter.syncTokens[ensured1.id]).toBeUndefined()
    expect(stateAfter.lastSyncedAtByCalendar[ensured1.id]).toBeUndefined()
    expect(stateAfter.syncTokens['personal']).toBe('tok_personal')
  })

  it('transitions manual-only sync.enabled from disabled to idle and clears stale auth_required when serverName changes', async () => {
    const project = makeTempProject()
    const { settings, set } = createMockSettings({
      user: {
        'sync.adapter': 'mcp',
        'sync.mcp.serverName': 'server-a',
        'sync.mcp.preset': 'composio-google-calendar',
        'sync.pollIntervalSeconds': 0
      },
      project: {
        'sync.enabled': false,
        'sync.linkedCalendars': [
          {
            localCalendarId: 'personal',
            remoteCalendarId: 'primary',
            enabled: true
          }
        ]
      }
    })
    const mcp = createDirectMcpMock({
      callTool: async () => {
        const err = new Error('OAuth expired on server-a') as Error & { code?: string }
        err.code = 'MCP_AUTH_REQUIRED'
        throw err
      }
    })
    const host = createMockMainContext({ projectPath: project, settings, mcp })
    disposers.push(activate(host.ctx))

    expect((await host.callRpc<CalendarSyncStatusSnapshot>('calendar.getSyncStatus')).state).toBe(
      'disabled'
    )

    // Enable manual-only sync (pollIntervalSeconds === 0) -> immediately idle & emits calendar.syncStatus
    set('sync.enabled', true, 'project')
    const enabledStatus = await host.callRpc<CalendarSyncStatusSnapshot>('calendar.getSyncStatus')
    expect(enabledStatus.state).toBe('idle')
    expect(enabledStatus.enabled).toBe(true)
    expect(
      host.emitted.some(
        (evt) =>
          evt.event === 'calendar.syncStatus' &&
          (evt.payload as CalendarSyncStatusSnapshot)?.state === 'idle'
      )
    ).toBe(true)

    // Manual sync hits auth_required
    const authStatus = await host.callRpc<CalendarSyncStatusSnapshot>('calendar.syncNow')
    expect(authStatus.state).toBe('auth_required')
    expect(authStatus.serverName).toBe('server-a')

    // Changing sync.mcp.serverName clears stale auth_required and emits calendar.syncStatus
    host.emitted.length = 0
    set('sync.mcp.serverName', 'server-b', 'user')
    const switchedStatus = await host.callRpc<CalendarSyncStatusSnapshot>('calendar.getSyncStatus')
    expect(switchedStatus.state).toBe('idle')
    expect(switchedStatus.serverName).toBe('server-b')
    expect(switchedStatus.authLayer).toBeNull()
    expect(switchedStatus.lastError).toBeNull()
    expect(
      host.emitted.some(
        (evt) =>
          evt.event === 'calendar.syncStatus' &&
          (evt.payload as CalendarSyncStatusSnapshot)?.state === 'idle' &&
          (evt.payload as CalendarSyncStatusSnapshot)?.serverName === 'server-b'
      )
    ).toBe(true)
  })
})
