import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CalendarStore } from '../src/main/store'
import { CalendarSyncEngine } from '../src/main/sync/engine'
import {
  CalendarSyncAuthRequiredError,
  type CalendarPullChangesParams,
  type CalendarPullChangesResult,
  type CalendarSyncAdapter,
  type CalendarSyncProbeResult,
  type RemoteCalendarInfo,
  type RemoteEventRecord
} from '../src/main/sync/types'
import { SyncStateStore } from '../src/main/sync-state-store'
import type {
  CalendarEvent,
  CalendarSyncSettings,
  CalendarSyncStatusSnapshot
} from '../src/shared/types'

const MS_PER_DAY = 86_400_000
const FIXED_NOW_ISO = '2026-12-30T12:00:00.000Z'
const FIXED_NOW_MS = Date.parse(FIXED_NOW_ISO)

let tmpDirs: string[] = []
let activeEngines: CalendarSyncEngine[] = []

function makeTempProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-cal-engine-'))
  tmpDirs.push(dir)
  return dir
}

function makeConfig(overrides?: Partial<CalendarSyncSettings>): CalendarSyncSettings {
  return {
    enabled: true,
    serverName: 'composio',
    preset: 'composio-google-calendar',
    direction: 'two-way',
    conflictPolicy: 'last-write-wins',
    intervalMinutes: 15,
    lookbackDays: 90,
    lookaheadDays: 365,
    linkedCalendars: [
      {
        localCalendarId: 'work',
        remoteCalendarId: 'primary',
        remoteCalendarName: 'Work Primary',
        enabled: true
      }
    ],
    ...overrides
  }
}

function makeRemoteEvent(overrides?: Partial<RemoteEventRecord>): RemoteEventRecord {
  return {
    remoteId: 'gcal_1',
    calendarId: 'primary',
    title: 'Remote Meeting',
    start: '2026-12-30T14:00:00Z',
    end: '2026-12-30T15:00:00Z',
    allDay: false,
    description: 'Remote agenda',
    status: 'confirmed',
    etag: '"etag-1"',
    htmlLink: 'https://calendar.google.com/event?eid=1',
    updatedAt: '2026-12-30T12:00:00.000Z',
    ...overrides
  }
}

function makeMockAdapter(overrides?: Partial<CalendarSyncAdapter>): CalendarSyncAdapter & {
  probe: ReturnType<typeof vi.fn<CalendarSyncAdapter['probe']>>
  listRemoteCalendars: ReturnType<typeof vi.fn<CalendarSyncAdapter['listRemoteCalendars']>>
  pullChanges: ReturnType<typeof vi.fn<CalendarSyncAdapter['pullChanges']>>
  createEvent: ReturnType<typeof vi.fn<CalendarSyncAdapter['createEvent']>>
  updateEvent: ReturnType<typeof vi.fn<CalendarSyncAdapter['updateEvent']>>
  deleteEvent: ReturnType<typeof vi.fn<CalendarSyncAdapter['deleteEvent']>>
} {
  return {
    providerKey: 'mcp:composio',
    probe: vi.fn<CalendarSyncAdapter['probe']>(
      async (): Promise<CalendarSyncProbeResult> => ({ ok: true })
    ),
    listRemoteCalendars: vi.fn<CalendarSyncAdapter['listRemoteCalendars']>(
      async (): Promise<RemoteCalendarInfo[]> => [{ id: 'primary', name: 'Primary' }]
    ),
    pullChanges: vi.fn<CalendarSyncAdapter['pullChanges']>(
      async (_params: CalendarPullChangesParams): Promise<CalendarPullChangesResult> => ({
        events: [],
        nextSyncToken: 'tok_initial'
      })
    ),
    createEvent: vi.fn<CalendarSyncAdapter['createEvent']>(
      async (remoteCalendarId: string, event: CalendarEvent): Promise<RemoteEventRecord> => ({
        remoteId: `gcal_created_${event.id}`,
        calendarId: remoteCalendarId,
        title: event.title,
        start: event.start,
        end: event.end,
        allDay: event.allDay,
        description: event.description,
        status: event.status ?? 'confirmed',
        etag: '"etag-created-1"',
        htmlLink: `https://calendar.google.com/event?eid=${event.id}`,
        updatedAt: '2026-12-30T12:00:00.000Z'
      })
    ),
    updateEvent: vi.fn<CalendarSyncAdapter['updateEvent']>(
      async (
        remoteCalendarId: string,
        remoteEventId: string,
        event: CalendarEvent
      ): Promise<RemoteEventRecord> => ({
        remoteId: remoteEventId,
        calendarId: remoteCalendarId,
        title: event.title,
        start: event.start,
        end: event.end,
        allDay: event.allDay,
        description: event.description,
        status: event.status ?? 'confirmed',
        etag: '"etag-updated-2"',
        htmlLink: `https://calendar.google.com/event?eid=${remoteEventId}`,
        updatedAt: '2026-12-30T12:05:00.000Z'
      })
    ),
    deleteEvent: vi.fn<CalendarSyncAdapter['deleteEvent']>(async () => {}),
    ...overrides
  } as ReturnType<typeof makeMockAdapter>
}

function setupHarness(options?: {
  config?: CalendarSyncSettings
  adapter?: ReturnType<typeof makeMockAdapter>
  debounceMs?: number
  now?: () => number
}) {
  const project = makeTempProject()
  const store = new CalendarStore(project)
  const syncStateStore = new SyncStateStore(project)
  let config = options?.config ?? makeConfig()
  const adapter = options?.adapter ?? makeMockAdapter()
  const onDataChanged = vi.fn()
  const statuses: CalendarSyncStatusSnapshot[] = []
  const onStatusChanged = vi.fn((status: CalendarSyncStatusSnapshot) => {
    statuses.push(status)
  })
  const createAdapter = vi.fn(() => adapter)

  const engine = new CalendarSyncEngine({
    store,
    syncStateStore,
    getConfig: () => config,
    createAdapter,
    onDataChanged,
    onStatusChanged,
    debounceMs: options?.debounceMs ?? 400,
    now: options?.now ?? (() => FIXED_NOW_MS)
  })
  activeEngines.push(engine)

  return {
    project,
    store,
    syncStateStore,
    adapter,
    engine,
    onDataChanged,
    onStatusChanged,
    statuses,
    createAdapter,
    setConfig: (next: CalendarSyncSettings) => {
      config = next
    }
  }
}

beforeEach(() => {
  tmpDirs = []
  activeEngines = []
  vi.useFakeTimers()
  vi.setSystemTime(FIXED_NOW_MS)
})

afterEach(() => {
  for (const engine of activeEngines) {
    engine.dispose()
  }
  vi.useRealTimers()
  for (const dir of tmpDirs) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('CalendarSyncEngine', () => {
  it('debounces local create, pushes to adapter, saves remote metadata + hash, and avoids echo loops', async () => {
    const h = setupHarness({ debounceMs: 400 })
    h.store.createCalendar({ id: 'work', name: 'Work' })
    const created = h.store.createEvent({
      id: 'evt_local_1',
      calendarId: 'work',
      title: 'Design Review',
      start: '2026-12-30T16:00:00Z',
      end: '2026-12-30T17:00:00Z',
      description: 'Walk through wireframes'
    })

    h.engine.handleLocalMutation({
      localCalendarId: 'work',
      localEventId: created.id,
      action: 'create'
    })

    // Outbox is queued immediately, push has not fired before 400ms debounce.
    expect(h.syncStateStore.read().outbox).toHaveLength(1)
    expect(h.syncStateStore.read().outbox[0]).toMatchObject({
      kind: 'create',
      eventId: 'evt_local_1',
      calendarId: 'work',
      remoteCalendarId: 'primary'
    })
    expect(h.adapter.createEvent).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(400)

    expect(h.adapter.createEvent).toHaveBeenCalledTimes(1)
    expect(h.adapter.createEvent).toHaveBeenCalledWith(
      'primary',
      expect.objectContaining({ id: 'evt_local_1', title: 'Design Review' })
    )

    const saved = h.store.getEvent('evt_local_1')
    expect(saved?.updatedAt).toBe(created.updatedAt)
    expect(saved?.remote).toMatchObject({
      serverName: 'composio',
      calendarId: 'primary',
      eventId: 'gcal_created_evt_local_1',
      etag: '"etag-created-1"',
      htmlLink: 'https://calendar.google.com/event?eid=evt_local_1'
    })

    const stateAfter = h.syncStateStore.read()
    expect(stateAfter.outbox).toHaveLength(0)
    const diskHash = h.store.getEventContentHash('evt_local_1')
    expect(diskHash).toMatch(/^[0-9a-f]{64}$/)
    expect(stateAfter.syncedEventHashes?.['evt_local_1']).toBe(diskHash)
    expect(h.onDataChanged).toHaveBeenCalled()

    // Simulate echo notification or follow-up sync — must NOT trigger a second push.
    h.engine.handleLocalMutation({
      localCalendarId: 'work',
      localEventId: 'evt_local_1',
      action: 'update'
    })
    await vi.advanceTimersByTimeAsync(1_000)
    await h.engine.syncNow()

    expect(h.adapter.createEvent).toHaveBeenCalledTimes(1)
    expect(h.adapter.updateEvent).not.toHaveBeenCalled()
  })

  it('performs incremental syncToken pull (create/update/cancelled delete) and re-bootstraps on fullSyncRequired', async () => {
    const adapter = makeMockAdapter()
    const h = setupHarness({ adapter })
    h.store.createCalendar({ id: 'work', name: 'Work' })

    // 1. Initial bootstrap pull
    adapter.pullChanges.mockResolvedValueOnce({
      events: [
        makeRemoteEvent({
          remoteId: 'gcal_a',
          title: 'Alpha Initial',
          etag: '"a1"',
          updatedAt: '2026-12-30T10:00:00.000Z'
        }),
        makeRemoteEvent({
          remoteId: 'gcal_b',
          title: 'Beta To Cancel',
          etag: '"b1"',
          updatedAt: '2026-12-30T10:00:00.000Z'
        })
      ],
      nextSyncToken: 'tok_v1'
    })

    await h.engine.syncNow()

    const expectedMin = new Date(FIXED_NOW_MS - 90 * MS_PER_DAY).toISOString()
    const expectedMax = new Date(FIXED_NOW_MS + 365 * MS_PER_DAY).toISOString()
    expect(adapter.pullChanges).toHaveBeenNthCalledWith(1, {
      remoteCalendarId: 'primary',
      timeMin: expectedMin,
      timeMax: expectedMax
    })
    expect(h.store.listRawEvents('work')).toHaveLength(2)
    expect(h.syncStateStore.read().syncTokens['work']).toBe('tok_v1')
    expect(h.onDataChanged).toHaveBeenCalled()

    // 2. Delta pull with syncToken: update gcal_a, cancel gcal_b, create gcal_c
    h.onDataChanged.mockClear()
    adapter.pullChanges.mockResolvedValueOnce({
      events: [
        makeRemoteEvent({
          remoteId: 'gcal_a',
          title: 'Alpha Updated',
          etag: '"a2"',
          updatedAt: '2026-12-30T12:10:00.000Z'
        }),
        makeRemoteEvent({
          remoteId: 'gcal_b',
          title: 'Beta To Cancel',
          status: 'cancelled',
          updatedAt: '2026-12-30T12:10:00.000Z'
        }),
        makeRemoteEvent({
          remoteId: 'gcal_c',
          title: 'Gamma Created',
          etag: '"c1"',
          updatedAt: '2026-12-30T12:10:00.000Z'
        })
      ],
      nextSyncToken: 'tok_v2'
    })

    await h.engine.syncNow()

    expect(adapter.pullChanges).toHaveBeenNthCalledWith(2, {
      remoteCalendarId: 'primary',
      syncToken: 'tok_v1'
    })
    const afterDelta = h.store.listRawEvents('work')
    expect(afterDelta.map((e) => e.title).sort()).toEqual(['Alpha Updated', 'Gamma Created'])
    expect(h.store.listTombstones()).toEqual([])
    expect(h.syncStateStore.read().syncTokens['work']).toBe('tok_v2')
    expect(h.onDataChanged).toHaveBeenCalled()

    // 3. fullSyncRequired clears syncToken and re-runs bounded window bootstrap
    adapter.pullChanges
      .mockResolvedValueOnce({
        events: [],
        fullSyncRequired: true
      })
      .mockResolvedValueOnce({
        events: [
          makeRemoteEvent({
            remoteId: 'gcal_c',
            title: 'Gamma Fresh',
            etag: '"c2"',
            updatedAt: '2026-12-30T12:20:00.000Z'
          })
        ],
        nextSyncToken: 'tok_v3'
      })

    await h.engine.syncNow()

    expect(adapter.pullChanges).toHaveBeenNthCalledWith(3, {
      remoteCalendarId: 'primary',
      syncToken: 'tok_v2'
    })
    expect(adapter.pullChanges).toHaveBeenNthCalledWith(4, {
      remoteCalendarId: 'primary',
      timeMin: expectedMin,
      timeMax: expectedMax
    })
    expect(h.syncStateStore.read().syncTokens['work']).toBe('tok_v3')
    const gamma = h.store.listRawEvents('work').find((e) => e.remote?.eventId === 'gcal_c')
    expect(gamma?.title).toBe('Gamma Fresh')
  })

  it('falls back to updatedMin = lastSyncedAt - 60s when adapter returns no nextSyncToken', async () => {
    const adapter = makeMockAdapter()
    let currentNow = Date.parse('2026-12-30T12:00:00.000Z')
    const h = setupHarness({ adapter, now: () => currentNow })
    h.store.createCalendar({ id: 'work', name: 'Work' })

    adapter.pullChanges.mockResolvedValueOnce({ events: [] })
    await h.engine.syncNow()
    expect(h.syncStateStore.read().syncTokens['work']).toBeUndefined()
    expect(h.syncStateStore.read().lastSyncedAtByCalendar['work']).toBe(
      '2026-12-30T12:00:00.000Z'
    )

    currentNow = Date.parse('2026-12-30T12:15:00.000Z')
    adapter.pullChanges.mockResolvedValueOnce({ events: [] })
    await h.engine.syncNow()

    expect(adapter.pullChanges).toHaveBeenNthCalledWith(2, {
      remoteCalendarId: 'primary',
      updatedMin: '2026-12-30T11:59:00.000Z'
    })
  })

  it('resolves conflicts according to last-write-wins, prefer-remote, and prefer-local and logs level conflict', async () => {
    const cases: Array<{
      policy: 'last-write-wins' | 'prefer-remote' | 'prefer-local'
      localTime: string
      remoteTime: string
      expectedTitle: string
      expectRemotePush: boolean
    }> = [
      {
        policy: 'last-write-wins',
        localTime: '2026-12-30T12:10:00.000Z',
        remoteTime: '2026-12-30T12:20:00.000Z',
        expectedTitle: 'Remote Newer',
        expectRemotePush: false
      },
      {
        policy: 'last-write-wins',
        localTime: '2026-12-30T12:30:00.000Z',
        remoteTime: '2026-12-30T12:20:00.000Z',
        expectedTitle: 'Local Edit',
        expectRemotePush: true
      },
      {
        policy: 'prefer-remote',
        localTime: '2026-12-30T12:40:00.000Z',
        remoteTime: '2026-12-30T12:20:00.000Z',
        expectedTitle: 'Remote Newer',
        expectRemotePush: false
      },
      {
        policy: 'prefer-local',
        localTime: '2026-12-30T12:05:00.000Z',
        remoteTime: '2026-12-30T12:20:00.000Z',
        expectedTitle: 'Local Edit',
        expectRemotePush: true
      }
    ]

    for (const c of cases) {
      const adapter = makeMockAdapter()
      const h = setupHarness({
        adapter,
        config: makeConfig({ conflictPolicy: c.policy })
      })
      h.store.createCalendar({ id: 'work', name: 'Work' })

      vi.setSystemTime(Date.parse('2026-12-30T12:00:00.000Z'))
      const created = h.store.createEvent({
        id: 'evt_conflict',
        calendarId: 'work',
        title: 'Base Title',
        start: '2026-12-30T15:00:00Z',
        end: '2026-12-30T16:00:00Z',
        remote: {
          serverName: 'composio',
          calendarId: 'primary',
          eventId: 'gcal_conflict',
          etag: '"v1"',
          updatedAt: '2026-12-30T12:00:00.000Z'
        }
      })
      const baseHash = h.store.getEventContentHash(created.id)!
      h.syncStateStore.mutate((state) => {
        state.syncTokens['work'] = 'tok_base'
        state.syncedEventHashes = { [created.id]: baseHash }
      })

      vi.setSystemTime(Date.parse(c.localTime))
      h.store.updateEvent(created.id, { title: 'Local Edit' })

      adapter.pullChanges.mockResolvedValueOnce({
        events: [
          makeRemoteEvent({
            remoteId: 'gcal_conflict',
            title: 'Remote Newer',
            etag: '"v2"',
            updatedAt: c.remoteTime
          })
        ],
        nextSyncToken: 'tok_after'
      })

      const status = await h.engine.syncNow()

      expect(status.lastSummary?.conflicts).toBe(1)
      expect(h.store.getEvent(created.id)?.title).toBe(c.expectedTitle)
      expect(adapter.updateEvent).toHaveBeenCalledTimes(c.expectRemotePush ? 1 : 0)

      const conflictLogs = h.syncStateStore.read().log.filter((entry) => entry.level === 'conflict')
      expect(conflictLogs).toHaveLength(1)
      expect(conflictLogs[0].details).toMatchObject({ policy: c.policy })
    }
  })

  it('reconciles offline hash edits and tombstones, and never deletes remotely when local .md is unlinked without tombstone', async () => {
    const adapter = makeMockAdapter()
    const h = setupHarness({ adapter })
    h.store.createCalendar({ id: 'work', name: 'Work' })

    const editedExternally = h.store.createEvent({
      id: 'evt_ext_edit',
      calendarId: 'work',
      title: 'External Edit Event',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:00:00Z',
      description: 'Original body',
      remote: {
        serverName: 'composio',
        calendarId: 'primary',
        eventId: 'gcal_ext_edit',
        etag: '"e1"',
        updatedAt: '2026-12-30T09:00:00.000Z'
      }
    })
    const tombstoned = h.store.createEvent({
      id: 'evt_tombstone',
      calendarId: 'work',
      title: 'Explicit Delete Event',
      start: '2026-12-30T12:00:00Z',
      end: '2026-12-30T13:00:00Z',
      remote: {
        serverName: 'composio',
        calendarId: 'primary',
        eventId: 'gcal_tombstone',
        etag: '"t1"',
        updatedAt: '2026-12-30T09:00:00.000Z'
      }
    })
    const unlinkedWithoutTombstone = h.store.createEvent({
      id: 'evt_raw_unlink',
      calendarId: 'work',
      title: 'Raw Unlink Event',
      start: '2026-12-30T14:00:00Z',
      end: '2026-12-30T15:00:00Z',
      remote: {
        serverName: 'composio',
        calendarId: 'primary',
        eventId: 'gcal_raw_unlink',
        etag: '"u1"',
        updatedAt: '2026-12-30T09:00:00.000Z'
      }
    })
    const newOffline = h.store.createEvent({
      id: 'evt_offline_new',
      calendarId: 'work',
      title: 'Offline Created',
      start: '2026-12-30T16:00:00Z',
      end: '2026-12-30T17:00:00Z'
    })

    // Record baseline synced hashes for the 3 already-synced events.
    h.syncStateStore.mutate((state) => {
      state.syncedEventHashes = {
        [editedExternally.id]: h.store.getEventContentHash(editedExternally.id)!,
        [tombstoned.id]: h.store.getEventContentHash(tombstoned.id)!,
        [unlinkedWithoutTombstone.id]: h.store.getEventContentHash(unlinkedWithoutTombstone.id)!
      }
    })

    // (a) Edit markdown file externally WITHOUT changing updatedAt
    const absEdited = path.join(h.project, editedExternally.filePath!)
    const rawEdited = fs.readFileSync(absEdited, 'utf8')
    const updatedRaw = rawEdited.replace('Original body', 'Edited externally without bumping updatedAt')
    fs.writeFileSync(absEdited, updatedRaw, 'utf8')
    expect(h.store.getEvent(editedExternally.id)?.updatedAt).toBe(editedExternally.updatedAt)

    // (b) Explicit tombstone delete
    h.store.deleteEvent(tombstoned.id, { recordTombstone: true })
    expect(h.store.listTombstones()).toHaveLength(1)

    // (c) Direct filesystem unlink without tombstone
    fs.unlinkSync(path.join(h.project, unlinkedWithoutTombstone.filePath!))
    expect(h.store.getEvent(unlinkedWithoutTombstone.id)).toBeNull()

    await h.engine.syncNow()

    expect(adapter.updateEvent).toHaveBeenCalledTimes(1)
    expect(adapter.updateEvent).toHaveBeenCalledWith(
      'primary',
      'gcal_ext_edit',
      expect.objectContaining({
        id: editedExternally.id,
        description: 'Edited externally without bumping updatedAt'
      })
    )
    expect(adapter.createEvent).toHaveBeenCalledTimes(1)
    expect(adapter.createEvent).toHaveBeenCalledWith(
      'primary',
      expect.objectContaining({ id: newOffline.id, title: 'Offline Created' })
    )
    expect(adapter.deleteEvent).toHaveBeenCalledTimes(1)
    expect(adapter.deleteEvent).toHaveBeenCalledWith('primary', 'gcal_tombstone')
    expect(adapter.deleteEvent).not.toHaveBeenCalledWith('primary', 'gcal_raw_unlink')
    expect(h.store.listTombstones()).toEqual([])
    expect(h.syncStateStore.read().outbox).toEqual([])

    const diskHash = h.store.getEventContentHash(editedExternally.id)!
    expect(diskHash).toBe(
      h.syncStateStore.read().syncedEventHashes?.[editedExternally.id]
    )
  })

  it('pauses polling and preserves outbox on mcp and toolkit auth_required errors', async () => {
    for (const errCase of [
      new CalendarSyncAuthRequiredError('MCP OAuth expired', { layer: 'mcp' }),
      new CalendarSyncAuthRequiredError('Google Calendar not connected', {
        layer: 'toolkit',
        connectUrl: 'https://app.composio.dev/connect?id=abc'
      })
    ]) {
      const adapter = makeMockAdapter()
      adapter.pullChanges.mockRejectedValueOnce(errCase)
      const h = setupHarness({ adapter })
      h.store.createCalendar({ id: 'work', name: 'Work' })
      const ev = h.store.createEvent({
        id: 'evt_auth_keep',
        calendarId: 'work',
        title: 'Keep Me',
        start: '2026-12-30T10:00:00Z',
        end: '2026-12-30T11:00:00Z'
      })
      h.engine.startPolling()
      h.engine.handleLocalMutation({
        localCalendarId: 'work',
        localEventId: ev.id,
        action: 'create'
      })

      const status = await h.engine.syncNow()

      expect(status.state).toBe('auth_required')
      expect(status.authLayer).toBe(errCase.layer)
      expect(status.connectUrl).toBe(errCase.connectUrl ?? null)
      expect(status.lastError).toContain(errCase.message)
      expect(status.pendingOutboxCount).toBe(1)
      expect(h.syncStateStore.read().outbox).toHaveLength(1)

      // Polling and retries must stay stopped even after long waits.
      adapter.pullChanges.mockClear()
      await vi.advanceTimersByTimeAsync(60 * 60_000)
      expect(adapter.pullChanges).not.toHaveBeenCalled()
      expect(adapter.createEvent).not.toHaveBeenCalled()
    }
  })

  it('retains outbox with exponential backoff (30s -> 60s -> 120s -> 300s -> 300s) on transient errors', async () => {
    const adapter = makeMockAdapter()
    adapter.pullChanges.mockRejectedValue(new Error('Network unreachable'))
    let currentNow = FIXED_NOW_MS
    const h = setupHarness({ adapter, now: () => currentNow })
    h.store.createCalendar({ id: 'work', name: 'Work' })
    const ev = h.store.createEvent({
      id: 'evt_retry',
      calendarId: 'work',
      title: 'Retry Event',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:00:00Z'
    })
    h.syncStateStore.enqueueOutbox({
      kind: 'create',
      eventId: ev.id,
      calendarId: 'work',
      remoteCalendarId: 'primary'
    })

    const expectedDelaysSec = [30, 60, 120, 300, 300]
    for (const expectedSec of expectedDelaysSec) {
      const status = await h.engine.syncNow()
      expect(status.state).toBe('error')
      expect(status.lastError).toBe('Network unreachable')
      expect(status.pendingOutboxCount).toBe(1)
      expect(h.syncStateStore.read().outbox).toHaveLength(1)
      expect(status.nextRetryAt).toBe(
        new Date(currentNow + expectedSec * 1000).toISOString()
      )
      currentNow += 1000
    }

    // Verify automatic timer retries after the last scheduled 300s backoff.
    adapter.pullChanges.mockClear()
    await vi.advanceTimersByTimeAsync(299_000)
    expect(adapter.pullChanges).not.toHaveBeenCalled()
    adapter.pullChanges.mockResolvedValueOnce({ events: [], nextSyncToken: 'tok_recovered' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(adapter.pullChanges).toHaveBeenCalledTimes(1)
    expect(h.engine.getStatus().state).toBe('idle')
    expect(h.syncStateStore.read().outbox).toHaveLength(0)
  })

  it('enforces direction gates: pull-only never pushes and push-only never pulls', async () => {
    const adapter = makeMockAdapter()
    const h = setupHarness({
      adapter,
      config: makeConfig({
        linkedCalendars: [
          {
            localCalendarId: 'holidays',
            remoteCalendarId: 'en.usa#holiday@group.v.calendar.google.com',
            enabled: true,
            direction: 'pull-only'
          },
          {
            localCalendarId: 'outbox_only',
            remoteCalendarId: 'outbound@group.calendar.google.com',
            enabled: true,
            direction: 'push-only'
          }
        ]
      })
    })
    h.store.createCalendar({ id: 'holidays', name: 'Holidays' })
    h.store.createCalendar({ id: 'outbox_only', name: 'Outbound' })

    const holidayLocal = h.store.createEvent({
      id: 'evt_holiday_local',
      calendarId: 'holidays',
      title: 'Local Note On Pull-Only',
      start: '2026-12-30',
      end: '2026-12-31',
      allDay: true
    })
    const outboundLocal = h.store.createEvent({
      id: 'evt_outbound_local',
      calendarId: 'outbox_only',
      title: 'Outbound Only',
      start: '2026-12-30T18:00:00Z',
      end: '2026-12-30T19:00:00Z'
    })

    // Local mutation on pull-only must not enqueue or push.
    h.engine.handleLocalMutation({
      localCalendarId: 'holidays',
      localEventId: holidayLocal.id,
      action: 'create'
    })
    expect(h.syncStateStore.read().outbox).toHaveLength(0)

    adapter.pullChanges.mockResolvedValueOnce({
      events: [
        makeRemoteEvent({
          remoteId: 'gcal_holiday_1',
          calendarId: 'en.usa#holiday@group.v.calendar.google.com',
          title: 'New Year Eve',
          start: '2026-12-31',
          end: '2027-01-01',
          allDay: true
        })
      ],
      nextSyncToken: 'tok_hol_1'
    })

    await h.engine.syncNow()

    expect(adapter.pullChanges).toHaveBeenCalledTimes(1)
    expect(adapter.pullChanges).toHaveBeenCalledWith(
      expect.objectContaining({
        remoteCalendarId: 'en.usa#holiday@group.v.calendar.google.com'
      })
    )
    expect(adapter.createEvent).toHaveBeenCalledTimes(1)
    expect(adapter.createEvent).toHaveBeenCalledWith(
      'outbound@group.calendar.google.com',
      expect.objectContaining({ id: outboundLocal.id })
    )
  })

  it('serializes overlapping syncNow calls without running concurrent adapter cycles', async () => {
    let activeCalls = 0
    let maxActiveCalls = 0
    let resolvePull!: (value: CalendarPullChangesResult) => void
    const adapter = makeMockAdapter({
      pullChanges: vi.fn(async () => {
        activeCalls += 1
        maxActiveCalls = Math.max(maxActiveCalls, activeCalls)
        try {
          return await new Promise<CalendarPullChangesResult>((resolve) => {
            resolvePull = resolve
          })
        } finally {
          activeCalls -= 1
        }
      })
    })
    const h = setupHarness({ adapter })
    h.store.createCalendar({ id: 'work', name: 'Work' })

    const p1 = h.engine.syncNow()
    const p2 = h.engine.syncNow()

    // Give microtasks a tick so pullChanges starts.
    await Promise.resolve()
    expect(adapter.pullChanges).toHaveBeenCalledTimes(1)
    expect(h.engine.getStatus().state).toBe('syncing')

    resolvePull({ events: [], nextSyncToken: 'tok_single_flight' })
    const [s1, s2] = await Promise.all([p1, p2])

    expect(maxActiveCalls).toBe(1)
    expect(adapter.pullChanges).toHaveBeenCalledTimes(1)
    expect(s1.state).toBe('idle')
    expect(s2.state).toBe('idle')
  })

  it('stays completely inert and writes no project files when sync is disabled', async () => {
    const h = setupHarness({ config: makeConfig({ enabled: false }) })

    expect(h.engine.getStatus().state).toBe('disabled')
    h.engine.startPolling()
    h.engine.handleLocalMutation({
      localCalendarId: 'work',
      localEventId: 'evt_disabled',
      action: 'create'
    })
    const status = await h.engine.syncNow()
    await vi.advanceTimersByTimeAsync(60 * 60_000)

    expect(status.state).toBe('disabled')
    expect(h.createAdapter).not.toHaveBeenCalled()
    expect(fs.existsSync(path.join(h.project, '.pi'))).toBe(false)
    expect(fs.existsSync(path.join(h.project, '.piframe'))).toBe(false)
  })

  it('preserves tombstones when remote delete fails transiently', async () => {
    const adapter = makeMockAdapter()
    const h = setupHarness({ adapter })
    h.store.createCalendar({ id: 'work', name: 'Work' })

    const delEvent = h.store.createEvent({
      id: 'evt_fail_del',
      calendarId: 'work',
      title: 'Fail Delete',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:00:00Z',
      remote: { serverName: 'composio', calendarId: 'primary', eventId: 'gcal_fail_del' }
    })
    h.store.deleteEvent(delEvent.id, { recordTombstone: true })
    adapter.deleteEvent.mockRejectedValueOnce(new Error('503 Service Unavailable'))

    const failedStatus = await h.engine.syncNow()
    expect(failedStatus.state).toBe('error')
    expect(h.store.listTombstones()).toHaveLength(1)
    expect(h.syncStateStore.read().outbox).toHaveLength(1)

    // Next sync succeeds and removes tombstone.
    await h.engine.syncNow()
    expect(h.store.listTombstones()).toEqual([])
    expect(h.syncStateStore.read().outbox).toEqual([])
  })

  it('keeps concurrent local edits made during an in-flight create and converts follow-up push to update', async () => {
    let resolveCreate!: (value: RemoteEventRecord) => void
    const adapter = makeMockAdapter({
      createEvent: vi.fn(
        async () =>
          await new Promise<RemoteEventRecord>((resolve) => {
            resolveCreate = resolve
          })
      )
    })
    const h = setupHarness({ adapter })
    h.store.createCalendar({ id: 'work', name: 'Work' })
    const created = h.store.createEvent({
      id: 'evt_concurrent_create',
      calendarId: 'work',
      title: 'Initial Draft',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:00:00Z'
    })

    const syncPromise = h.engine.syncNow()
    // Wait until createEvent is actually in flight.
    await vi.waitFor(() => {
      expect(adapter.createEvent).toHaveBeenCalledTimes(1)
    })

    // Advance time slightly so coalesced outbox updatedAt differs from the snapshot taken pre-push.
    vi.setSystemTime(FIXED_NOW_MS + 5_000)
    h.store.updateEvent(created.id, { title: 'Edited Mid-Push' })
    h.engine.handleLocalMutation({
      localCalendarId: 'work',
      localEventId: created.id,
      action: 'update'
    })

    resolveCreate(
      makeRemoteEvent({
        remoteId: 'gcal_new_concurrent',
        title: 'Initial Draft'
      })
    )
    await syncPromise

    expect(adapter.createEvent).toHaveBeenCalledTimes(1)
    expect(adapter.updateEvent).toHaveBeenCalledTimes(1)
    expect(adapter.updateEvent).toHaveBeenCalledWith(
      'primary',
      'gcal_new_concurrent',
      expect.objectContaining({ id: created.id, title: 'Edited Mid-Push' })
    )
    expect(h.syncStateStore.read().outbox).toEqual([])
  })

  it('ignores unchanged remote events re-returned by updatedMin fallback instead of raising false conflicts', async () => {
    const adapter = makeMockAdapter()
    const h = setupHarness({
      adapter,
      config: makeConfig({ conflictPolicy: 'prefer-remote' })
    })
    h.store.createCalendar({ id: 'work', name: 'Work' })

    const ev = h.store.createEvent({
      id: 'evt_overlap',
      calendarId: 'work',
      title: 'Original Title',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:00:00Z',
      remote: {
        serverName: 'composio',
        calendarId: 'primary',
        eventId: 'gcal_overlap',
        etag: '"v1"',
        updatedAt: '2026-12-30T11:59:30.000Z'
      }
    })
    h.syncStateStore.mutate((state) => {
      state.lastSyncedAtByCalendar['work'] = '2026-12-30T12:00:00.000Z'
      state.syncedEventHashes = { [ev.id]: h.store.getEventContentHash(ev.id)! }
    })

    h.store.updateEvent(ev.id, { title: 'My Fresh Local Edit' })

    adapter.pullChanges.mockResolvedValueOnce({
      events: [
        makeRemoteEvent({
          remoteId: 'gcal_overlap',
          title: 'Original Title',
          etag: '"v1"',
          updatedAt: '2026-12-30T11:59:30.000Z'
        })
      ]
    })

    const status = await h.engine.syncNow()

    expect(status.lastSummary?.conflicts).toBe(0)
    expect(h.store.getEvent(ev.id)?.title).toBe('My Fresh Local Edit')
    expect(adapter.updateEvent).toHaveBeenCalledTimes(1)
    expect(h.syncStateStore.read().log.filter((l) => l.level === 'conflict')).toHaveLength(0)
  })

  it('resolves conflicts between local tombstone deletion and remote update', async () => {
    const adapter = makeMockAdapter()
    const h = setupHarness({
      adapter,
      config: makeConfig({ conflictPolicy: 'prefer-remote' })
    })
    h.store.createCalendar({ id: 'work', name: 'Work' })

    const ev = h.store.createEvent({
      id: 'evt_del_vs_upd',
      calendarId: 'work',
      title: 'Before Delete',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:00:00Z',
      remote: {
        serverName: 'composio',
        calendarId: 'primary',
        eventId: 'gcal_del_vs_upd',
        etag: '"v1"',
        updatedAt: '2026-12-30T10:00:00.000Z'
      }
    })
    h.store.deleteEvent(ev.id, { recordTombstone: true })

    adapter.pullChanges.mockResolvedValueOnce({
      events: [
        makeRemoteEvent({
          remoteId: 'gcal_del_vs_upd',
          title: 'Restored By Remote',
          etag: '"v2"',
          updatedAt: '2026-12-30T12:10:00.000Z'
        })
      ],
      nextSyncToken: 'tok_after_conflict'
    })

    const status = await h.engine.syncNow()

    expect(status.lastSummary?.conflicts).toBe(1)
    expect(adapter.deleteEvent).not.toHaveBeenCalled()
    expect(h.store.listTombstones()).toEqual([])
    expect(h.syncStateStore.read().outbox).toEqual([])
    expect(h.store.listRawEvents('work').map((e) => e.title)).toEqual(['Restored By Remote'])
    expect(h.syncStateStore.read().log.filter((l) => l.level === 'conflict')).toHaveLength(1)
  })

  it('orders pulled master events before detached exceptions so local recurringEventId links resolve', async () => {
    const adapter = makeMockAdapter()
    const h = setupHarness({ adapter })
    h.store.createCalendar({ id: 'work', name: 'Work' })

    adapter.pullChanges.mockResolvedValueOnce({
      events: [
        makeRemoteEvent({
          remoteId: 'gcal_series_ex',
          title: 'Standup (Moved)',
          start: '2026-12-31T11:00:00Z',
          end: '2026-12-31T11:30:00Z',
          recurringEventId: 'gcal_series_master',
          originalStartTime: '2026-12-31T09:00:00Z'
        }),
        makeRemoteEvent({
          remoteId: 'gcal_series_master',
          title: 'Standup',
          start: '2026-12-30T09:00:00Z',
          end: '2026-12-30T09:30:00Z',
          recurrence: { rrule: 'FREQ=DAILY;COUNT=3' }
        })
      ],
      nextSyncToken: 'tok_series'
    })

    await h.engine.syncNow()

    const events = h.store.listRawEvents('work')
    const master = events.find((e) => e.remote?.eventId === 'gcal_series_master')
    const exception = events.find((e) => e.remote?.eventId === 'gcal_series_ex')
    expect(master).toBeDefined()
    expect(exception?.recurringEventId).toBe(master?.id)
  })

  it('queues debounced delete from tombstone when handleLocalMutation omits remoteEventId', async () => {
    const adapter = makeMockAdapter()
    const h = setupHarness({ adapter, debounceMs: 250 })
    h.store.createCalendar({ id: 'work', name: 'Work' })

    const ev = h.store.createEvent({
      id: 'evt_tomb_debounce',
      calendarId: 'work',
      title: 'Delete Via Debounce',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:00:00Z',
      remote: { serverName: 'composio', calendarId: 'primary', eventId: 'gcal_tomb_debounce' }
    })
    h.store.deleteEvent(ev.id, { recordTombstone: true })

    h.engine.handleLocalMutation({
      localCalendarId: 'work',
      localEventId: ev.id,
      action: 'delete'
    })
    expect(h.syncStateStore.read().outbox).toHaveLength(1)
    expect(h.syncStateStore.read().outbox[0]).toMatchObject({
      kind: 'delete',
      eventId: ev.id,
      remoteEventId: 'gcal_tomb_debounce'
    })

    await vi.advanceTimersByTimeAsync(250)
    expect(adapter.deleteEvent).toHaveBeenCalledWith('primary', 'gcal_tomb_debounce')
    expect(h.store.listTombstones()).toEqual([])
    expect(h.syncStateStore.read().outbox).toEqual([])
  })

  it('detects same-second remote conflicts when etag changes even if updatedAt matches', async () => {
    const adapter = makeMockAdapter()
    const h = setupHarness({
      adapter,
      config: makeConfig({ conflictPolicy: 'prefer-remote' })
    })
    h.store.createCalendar({ id: 'work', name: 'Work' })

    const ev = h.store.createEvent({
      id: 'evt_same_sec_etag',
      calendarId: 'work',
      title: 'Original',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:00:00Z',
      remote: {
        serverName: 'composio',
        calendarId: 'primary',
        eventId: 'gcal_same_sec',
        etag: '"v1"',
        updatedAt: '2026-12-30T12:00:00.000Z'
      }
    })
    h.syncStateStore.mutate((state) => {
      state.syncTokens['work'] = 'tok_1'
      state.syncedEventHashes = { [ev.id]: h.store.getEventContentHash(ev.id)! }
    })
    h.store.updateEvent(ev.id, { title: 'Local Change' })

    adapter.pullChanges.mockResolvedValueOnce({
      events: [
        makeRemoteEvent({
          remoteId: 'gcal_same_sec',
          title: 'Remote Same-Second Change',
          etag: '"v2"',
          updatedAt: '2026-12-30T12:00:00.000Z'
        })
      ],
      nextSyncToken: 'tok_2'
    })

    const status = await h.engine.syncNow()

    expect(status.lastSummary?.conflicts).toBe(1)
    expect(h.store.getEvent(ev.id)?.title).toBe('Remote Same-Second Change')
    expect(adapter.updateEvent).not.toHaveBeenCalled()
  })

  it('ignores unchanged deleted events re-returned by updatedMin fallback under prefer-remote without conflict or resurrection', async () => {
    const adapter = makeMockAdapter()
    const h = setupHarness({
      adapter,
      config: makeConfig({ conflictPolicy: 'prefer-remote' })
    })
    h.store.createCalendar({ id: 'work', name: 'Work' })

    const ev = h.store.createEvent({
      id: 'evt_tomb_overlap',
      calendarId: 'work',
      title: 'Deleted Locally',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:00:00Z',
      remote: {
        serverName: 'composio',
        calendarId: 'primary',
        eventId: 'gcal_tomb_overlap',
        etag: '"v1"',
        updatedAt: '2026-12-30T11:59:30.000Z'
      }
    })
    h.syncStateStore.mutate((state) => {
      state.lastSyncedAtByCalendar['work'] = '2026-12-30T12:00:00.000Z'
    })
    h.store.deleteEvent(ev.id, { recordTombstone: true })

    adapter.pullChanges.mockResolvedValueOnce({
      events: [
        makeRemoteEvent({
          remoteId: 'gcal_tomb_overlap',
          title: 'Deleted Locally',
          etag: '"v1"',
          updatedAt: '2026-12-30T11:59:30.000Z'
        })
      ]
    })

    const status = await h.engine.syncNow()

    expect(status.state).toBe('idle')
    expect(status.lastSummary?.conflicts).toBe(0)
    expect(h.store.listRawEvents('work')).toEqual([])
    expect(h.syncStateStore.read().log.filter((l) => l.level === 'conflict')).toHaveLength(0)
    expect(adapter.deleteEvent).toHaveBeenCalledTimes(1)
    expect(adapter.deleteEvent).toHaveBeenCalledWith('primary', 'gcal_tomb_overlap')
    expect(h.store.listTombstones()).toEqual([])
    expect(h.syncStateStore.read().outbox).toEqual([])
  })

  it('deletes the remote event directly without re-entering pullPhase when deleted locally while createEvent is in flight, even if pull echoes it back on retry', async () => {
    let resolveCreate!: (value: RemoteEventRecord) => void
    let createdRemote: RemoteEventRecord | null = null
    const adapter = makeMockAdapter({
      pullChanges: vi.fn(async () => ({
        events: createdRemote ? [createdRemote] : [],
        nextSyncToken: 'tok_after_create'
      })),
      createEvent: vi.fn(
        async () =>
          await new Promise<RemoteEventRecord>((resolve) => {
            resolveCreate = resolve
          })
      )
    })
    const h = setupHarness({
      adapter,
      config: makeConfig({ conflictPolicy: 'prefer-remote' })
    })
    h.store.createCalendar({ id: 'work', name: 'Work' })
    const created = h.store.createEvent({
      id: 'evt_del_during_create',
      calendarId: 'work',
      title: 'Deleted Mid-Create',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:00:00Z'
    })

    const syncPromise = h.engine.syncNow()
    await vi.waitFor(() => {
      expect(adapter.createEvent).toHaveBeenCalledTimes(1)
    })

    h.store.deleteEvent(created.id, { recordTombstone: true })
    h.engine.handleLocalMutation({
      localCalendarId: 'work',
      localEventId: created.id,
      action: 'delete'
    })

    createdRemote = makeRemoteEvent({
      remoteId: 'gcal_orphaned_guard',
      title: 'Deleted Mid-Create',
      etag: '"c1"',
      updatedAt: '2026-12-30T12:00:00.000Z'
    })
    resolveCreate(createdRemote)
    const status = await syncPromise

    expect(status.state).toBe('idle')
    expect(status.lastError).toBeNull()
    expect(adapter.pullChanges).toHaveBeenCalledTimes(1)
    expect(adapter.deleteEvent).toHaveBeenCalledTimes(1)
    expect(adapter.deleteEvent).toHaveBeenCalledWith('primary', 'gcal_orphaned_guard')
    expect(h.store.listRawEvents('work')).toEqual([])
    expect(h.syncStateStore.read().outbox).toEqual([])

    // Also verify transient delete failure + retry where pullChanges echoes the newly created event.
    let resolveCreate2!: (value: RemoteEventRecord) => void
    let createdRemote2: RemoteEventRecord | null = null
    const adapter2 = makeMockAdapter({
      pullChanges: vi.fn(async () => ({
        events: createdRemote2 ? [createdRemote2] : [],
        nextSyncToken: 'tok_retry_create'
      })),
      createEvent: vi.fn(
        async () =>
          await new Promise<RemoteEventRecord>((resolve) => {
            resolveCreate2 = resolve
          })
      ),
      deleteEvent: vi
        .fn<CalendarSyncAdapter['deleteEvent']>()
        .mockRejectedValueOnce(new Error('503 temporary'))
        .mockResolvedValueOnce(undefined)
    })
    const h2 = setupHarness({
      adapter: adapter2,
      config: makeConfig({ conflictPolicy: 'prefer-remote' })
    })
    h2.store.createCalendar({ id: 'work', name: 'Work' })
    const created2 = h2.store.createEvent({
      id: 'evt_del_during_create_retry',
      calendarId: 'work',
      title: 'Deleted Mid-Create Retry',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:00:00Z'
    })

    const sync2 = h2.engine.syncNow()
    await vi.waitFor(() => {
      expect(adapter2.createEvent).toHaveBeenCalledTimes(1)
    })
    h2.store.deleteEvent(created2.id, { recordTombstone: true })
    h2.engine.handleLocalMutation({
      localCalendarId: 'work',
      localEventId: created2.id,
      action: 'delete'
    })
    createdRemote2 = makeRemoteEvent({
      remoteId: 'gcal_create_retry_del',
      title: 'Deleted Mid-Create Retry',
      etag: '"c1"',
      updatedAt: '2026-12-30T12:00:00.000Z'
    })
    resolveCreate2(createdRemote2)
    const errStatus = await sync2
    expect(errStatus.state).toBe('error')
    expect(h2.syncStateStore.read().outbox).toHaveLength(1)

    const retryStatus = await h2.engine.syncNow()
    expect(retryStatus.state).toBe('idle')
    expect(h2.store.listRawEvents('work')).toEqual([])
    expect(adapter2.deleteEvent).toHaveBeenCalledTimes(2)
    expect(h2.syncStateStore.read().outbox).toEqual([])
  })

  it('runs coalesced delete directly without re-entering pullPhase when deleted locally while updateEvent is in flight, even under prefer-remote with echoed bumped etag', async () => {
    let resolveUpdate!: (value: RemoteEventRecord) => void
    let updatedRemote: RemoteEventRecord | null = null
    const adapter = makeMockAdapter({
      pullChanges: vi.fn(async () => ({
        events: updatedRemote ? [updatedRemote] : [],
        nextSyncToken: 'tok_after_update'
      })),
      updateEvent: vi.fn(
        async () =>
          await new Promise<RemoteEventRecord>((resolve) => {
            resolveUpdate = resolve
          })
      )
    })
    const h = setupHarness({
      adapter,
      config: makeConfig({ conflictPolicy: 'prefer-remote' })
    })
    h.store.createCalendar({ id: 'work', name: 'Work' })
    const ev = h.store.createEvent({
      id: 'evt_del_during_update',
      calendarId: 'work',
      title: 'Initial',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:00:00Z',
      remote: {
        serverName: 'composio',
        calendarId: 'primary',
        eventId: 'gcal_del_during_update',
        etag: '"v1"',
        updatedAt: '2026-12-30T09:00:00.000Z'
      }
    })
    h.store.updateEvent(ev.id, { title: 'Updated Before Delete' })

    const syncPromise = h.engine.syncNow()
    await vi.waitFor(() => {
      expect(adapter.updateEvent).toHaveBeenCalledTimes(1)
    })

    h.store.deleteEvent(ev.id, { recordTombstone: true })
    h.engine.handleLocalMutation({
      localCalendarId: 'work',
      localEventId: ev.id,
      action: 'delete'
    })

    updatedRemote = makeRemoteEvent({
      remoteId: 'gcal_del_during_update',
      title: 'Updated Before Delete',
      etag: '"v2"',
      updatedAt: '2026-12-30T12:00:00.000Z'
    })
    resolveUpdate(updatedRemote)
    const status = await syncPromise

    expect(status.state).toBe('idle')
    expect(status.lastError).toBeNull()
    expect(status.nextRetryAt).toBeNull()
    expect(adapter.pullChanges).toHaveBeenCalledTimes(1)
    expect(adapter.deleteEvent).toHaveBeenCalledTimes(1)
    expect(adapter.deleteEvent).toHaveBeenCalledWith('primary', 'gcal_del_during_update')
    expect(h.store.listRawEvents('work')).toEqual([])
    expect(h.store.listTombstones()).toEqual([])
    expect(h.syncStateStore.read().outbox).toEqual([])
    expect(h.syncStateStore.read().log.filter((l) => l.level === 'conflict')).toHaveLength(0)

    // Also verify transient delete failure + retry where pullChanges echoes the bumped v2 update.
    let resolveUpdate2!: (value: RemoteEventRecord) => void
    let updatedRemote2: RemoteEventRecord | null = null
    const adapter2 = makeMockAdapter({
      pullChanges: vi.fn(async () => ({
        events: updatedRemote2 ? [updatedRemote2] : [],
        nextSyncToken: 'tok_retry_update'
      })),
      updateEvent: vi.fn(
        async () =>
          await new Promise<RemoteEventRecord>((resolve) => {
            resolveUpdate2 = resolve
          })
      ),
      deleteEvent: vi
        .fn<CalendarSyncAdapter['deleteEvent']>()
        .mockRejectedValueOnce(new Error('503 temporary'))
        .mockResolvedValueOnce(undefined)
    })
    const h2 = setupHarness({
      adapter: adapter2,
      config: makeConfig({ conflictPolicy: 'prefer-remote' })
    })
    h2.store.createCalendar({ id: 'work', name: 'Work' })
    const ev2 = h2.store.createEvent({
      id: 'evt_del_during_update_retry',
      calendarId: 'work',
      title: 'Initial 2',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:00:00Z',
      remote: {
        serverName: 'composio',
        calendarId: 'primary',
        eventId: 'gcal_update_retry_del',
        etag: '"v1"',
        updatedAt: '2026-12-30T09:00:00.000Z'
      }
    })
    h2.store.updateEvent(ev2.id, { title: 'Updated Before Delete 2' })

    const sync2 = h2.engine.syncNow()
    await vi.waitFor(() => {
      expect(adapter2.updateEvent).toHaveBeenCalledTimes(1)
    })
    h2.store.deleteEvent(ev2.id, { recordTombstone: true })
    h2.engine.handleLocalMutation({
      localCalendarId: 'work',
      localEventId: ev2.id,
      action: 'delete'
    })
    updatedRemote2 = makeRemoteEvent({
      remoteId: 'gcal_update_retry_del',
      title: 'Updated Before Delete 2',
      etag: '"v2"',
      updatedAt: '2026-12-30T12:00:00.000Z'
    })
    resolveUpdate2(updatedRemote2)
    const errStatus2 = await sync2
    expect(errStatus2.state).toBe('error')
    expect(h2.store.listTombstones()).toHaveLength(1)
    expect(h2.syncStateStore.read().outbox).toHaveLength(1)

    const retryStatus2 = await h2.engine.syncNow()
    expect(retryStatus2.state).toBe('idle')
    expect(h2.store.listRawEvents('work')).toEqual([])
    expect(h2.store.listTombstones()).toEqual([])
    expect(h2.syncStateStore.read().outbox).toEqual([])
    expect(h2.syncStateStore.read().log.filter((l) => l.level === 'conflict')).toHaveLength(0)
    expect(adapter2.deleteEvent).toHaveBeenCalledTimes(2)
  })

  it('pushes external markdown edits made while createEvent or updateEvent is in flight instead of swallowing them', async () => {
    // Subcase 1: external edit during createEvent
    let resolveCreate!: (value: RemoteEventRecord) => void
    const adapter1 = makeMockAdapter({
      createEvent: vi.fn(
        async () =>
          await new Promise<RemoteEventRecord>((resolve) => {
            resolveCreate = resolve
          })
      )
    })
    const h1 = setupHarness({ adapter: adapter1 })
    h1.store.createCalendar({ id: 'work', name: 'Work' })
    const created = h1.store.createEvent({
      id: 'evt_ext_mid_create',
      calendarId: 'work',
      title: 'Draft Body',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:00:00Z',
      description: 'Original body'
    })

    const sync1 = h1.engine.syncNow()
    await vi.waitFor(() => {
      expect(adapter1.createEvent).toHaveBeenCalledTimes(1)
    })

    const absPath1 = path.join(h1.project, created.filePath!)
    fs.writeFileSync(
      absPath1,
      fs.readFileSync(absPath1, 'utf8').replace('Original body', 'External edit during create'),
      'utf8'
    )

    resolveCreate(
      makeRemoteEvent({
        remoteId: 'gcal_ext_mid_create',
        title: 'Draft Body',
        description: 'Original body',
        etag: '"c1"',
        updatedAt: '2026-12-30T12:00:00.000Z'
      })
    )
    const status1 = await sync1

    expect(status1.state).toBe('idle')
    expect(adapter1.createEvent).toHaveBeenCalledTimes(1)
    expect(adapter1.updateEvent).toHaveBeenCalledTimes(1)
    expect(adapter1.updateEvent).toHaveBeenCalledWith(
      'primary',
      'gcal_ext_mid_create',
      expect.objectContaining({ description: 'External edit during create' })
    )
    expect(h1.syncStateStore.read().outbox).toEqual([])
    expect(h1.syncStateStore.read().syncedEventHashes?.[created.id]).toBe(
      h1.store.getEventContentHash(created.id)
    )

    // Subcase 2: external edit during updateEvent
    let resolveUpdate!: (value: RemoteEventRecord) => void
    let updateCall = 0
    const adapter2 = makeMockAdapter({
      updateEvent: vi.fn(async (remoteCalendarId: string, remoteEventId: string, event: CalendarEvent) => {
        updateCall += 1
        if (updateCall === 1) {
          return await new Promise<RemoteEventRecord>((resolve) => {
            resolveUpdate = resolve
          })
        }
        return makeRemoteEvent({
          remoteId: remoteEventId,
          calendarId: remoteCalendarId,
          title: event.title,
          description: event.description,
          etag: '"u3"',
          updatedAt: '2026-12-30T12:02:00.000Z'
        })
      })
    })
    const h2 = setupHarness({ adapter: adapter2 })
    h2.store.createCalendar({ id: 'work', name: 'Work' })
    const existing = h2.store.createEvent({
      id: 'evt_ext_mid_update',
      calendarId: 'work',
      title: 'Existing',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:00:00Z',
      description: 'Version 1',
      remote: {
        serverName: 'composio',
        calendarId: 'primary',
        eventId: 'gcal_ext_mid_update',
        etag: '"u1"',
        updatedAt: '2026-12-30T09:00:00.000Z'
      }
    })
    h2.syncStateStore.mutate((state) => {
      state.syncedEventHashes = { [existing.id]: h2.store.getEventContentHash(existing.id)! }
    })
    const absPath2 = path.join(h2.project, existing.filePath!)
    fs.writeFileSync(
      absPath2,
      fs.readFileSync(absPath2, 'utf8').replace('Version 1', 'Version 2'),
      'utf8'
    )

    const sync2 = h2.engine.syncNow()
    await vi.waitFor(() => {
      expect(adapter2.updateEvent).toHaveBeenCalledTimes(1)
    })

    fs.writeFileSync(
      absPath2,
      fs.readFileSync(absPath2, 'utf8').replace('Version 2', 'Version 3 external mid-update'),
      'utf8'
    )

    resolveUpdate(
      makeRemoteEvent({
        remoteId: 'gcal_ext_mid_update',
        title: 'Existing',
        description: 'Version 2',
        etag: '"u2"',
        updatedAt: '2026-12-30T12:01:00.000Z'
      })
    )
    const status2 = await sync2

    expect(status2.state).toBe('idle')
    expect(adapter2.updateEvent).toHaveBeenCalledTimes(2)
    expect(adapter2.updateEvent).toHaveBeenNthCalledWith(
      2,
      'primary',
      'gcal_ext_mid_update',
      expect.objectContaining({ description: 'Version 3 external mid-update' })
    )
    expect(h2.syncStateStore.read().outbox).toEqual([])
    expect(h2.syncStateStore.read().syncedEventHashes?.[existing.id]).toBe(
      h2.store.getEventContentHash(existing.id)
    )
  })

  it('skips duplicate active localCalendarId links with a warning log so cursors are never overwritten', async () => {
    const adapter = makeMockAdapter()
    const h = setupHarness({
      adapter,
      config: makeConfig({
        linkedCalendars: [
          {
            localCalendarId: 'work',
            remoteCalendarId: 'primary',
            enabled: true
          },
          {
            localCalendarId: 'work',
            remoteCalendarId: 'secondary@group.calendar.google.com',
            enabled: true
          }
        ]
      })
    })
    h.store.createCalendar({ id: 'work', name: 'Work' })

    adapter.pullChanges.mockResolvedValueOnce({
      events: [],
      nextSyncToken: 'tok_primary_only'
    })

    const status = await h.engine.syncNow()

    expect(status.state).toBe('idle')
    expect(adapter.pullChanges).toHaveBeenCalledTimes(1)
    expect(adapter.pullChanges).toHaveBeenCalledWith(
      expect.objectContaining({ remoteCalendarId: 'primary' })
    )
    expect(h.syncStateStore.read().syncTokens['work']).toBe('tok_primary_only')
    expect(
      h.syncStateStore
        .read()
        .log.some(
          (entry) =>
            entry.level === 'warning' && entry.action === 'duplicate_local_calendar_link'
        )
    ).toBe(true)
  })

  it('skips a missing local calendar in pullPhase with a warning log instead of entering error backoff', async () => {
    const adapter = makeMockAdapter()
    const h = setupHarness({
      adapter,
      config: makeConfig({
        linkedCalendars: [
          {
            localCalendarId: 'deleted_cal',
            remoteCalendarId: 'primary',
            enabled: true
          }
        ]
      })
    })

    const status = await h.engine.syncNow()

    expect(status.state).toBe('idle')
    expect(status.lastError).toBeNull()
    expect(adapter.pullChanges).not.toHaveBeenCalled()
    expect(
      h.syncStateStore
        .read()
        .log.some(
          (entry) =>
            entry.level === 'warning' &&
            entry.action === 'missing_local_calendar' &&
            entry.calendarId === 'deleted_cal'
        )
    ).toBe(true)
  })

  it('handles unreadable sync-state.json without unhandled promise rejections', async () => {
    const adapter = makeMockAdapter()
    const h = setupHarness({ adapter })
    h.store.createCalendar({ id: 'work', name: 'Work' })

    const syncDir = path.join(h.project, '.piframe', 'extension-data', 'piframe-calendar')
    fs.mkdirSync(syncDir, { recursive: true })
    fs.writeFileSync(path.join(syncDir, 'sync-state.json'), '{not valid json', 'utf8')

    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      const status = await h.engine.syncNow()
      await Promise.resolve()
      await Promise.resolve()

      expect(status.state).toBe('error')
      expect(status.lastError).toContain('Corrupted sync-state.json')
      expect(unhandled).toEqual([])
      expect(adapter.pullChanges).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('re-creates remotely when local edit wins conflict against remote status=cancelled', async () => {
    const adapter = makeMockAdapter()
    const h = setupHarness({
      adapter,
      config: makeConfig({ conflictPolicy: 'prefer-local' })
    })
    h.store.createCalendar({ id: 'work', name: 'Work' })

    const ev = h.store.createEvent({
      id: 'evt_recreate',
      calendarId: 'work',
      title: 'Base Event',
      start: '2026-12-30T15:00:00Z',
      end: '2026-12-30T16:00:00Z',
      remote: {
        serverName: 'composio',
        calendarId: 'primary',
        eventId: 'gcal_deleted_id',
        etag: '"v1"',
        updatedAt: '2026-12-30T10:00:00.000Z'
      }
    })
    const baseHash = h.store.getEventContentHash(ev.id)!
    h.syncStateStore.mutate((state) => {
      state.syncTokens['work'] = 'tok_base'
      state.syncedEventHashes = { [ev.id]: baseHash }
    })

    h.store.updateEvent(ev.id, { title: 'Resurrected Local Edit' })

    adapter.pullChanges.mockResolvedValueOnce({
      events: [
        makeRemoteEvent({
          remoteId: 'gcal_deleted_id',
          title: 'Base Event',
          status: 'cancelled',
          etag: '"v2"',
          updatedAt: '2026-12-30T12:10:00.000Z'
        })
      ],
      nextSyncToken: 'tok_after_cancel'
    })
    adapter.createEvent.mockResolvedValueOnce(
      makeRemoteEvent({
        remoteId: 'gcal_recreated_id',
        title: 'Resurrected Local Edit',
        etag: '"v_new"',
        updatedAt: '2026-12-30T12:11:00.000Z'
      })
    )

    const status = await h.engine.syncNow()

    expect(status.state).toBe('idle')
    expect(status.lastSummary?.conflicts).toBe(1)
    expect(adapter.updateEvent).not.toHaveBeenCalled()
    expect(adapter.createEvent).toHaveBeenCalledTimes(1)
    expect(adapter.createEvent).toHaveBeenCalledWith(
      'primary',
      expect.objectContaining({
        id: ev.id,
        title: 'Resurrected Local Edit'
      })
    )
    expect(adapter.createEvent.mock.calls[0][1].remote).toBeUndefined()
    expect(h.store.getEvent(ev.id)?.remote?.eventId).toBe('gcal_recreated_id')
    expect(h.syncStateStore.read().outbox).toEqual([])
  })

  it('does not report a fresh lastSyncedAt or zeroed summary when sync runs with zero linked calendars, and logs a warning on manual sync', async () => {
    const adapter = makeMockAdapter()
    const h = setupHarness({
      adapter,
      config: makeConfig({ linkedCalendars: [] })
    })

    expect(h.engine.getStatus().linkedCalendarCount).toBe(0)
    expect(h.engine.getStatus().lastSyncedAt).toBeNull()

    const status = await h.engine.syncNow()

    expect(status.state).toBe('idle')
    expect(status.enabled).toBe(true)
    expect(status.linkedCalendarCount).toBe(0)
    expect(status.lastSyncedAt).toBeNull()
    expect(status.lastSummary).toBeNull()
    expect(adapter.pullChanges).not.toHaveBeenCalled()
    expect(
      h.syncStateStore
        .read()
        .log.some((entry) => entry.level === 'warning' && entry.action === 'no_linked_calendars')
    ).toBe(true)
  })
})
