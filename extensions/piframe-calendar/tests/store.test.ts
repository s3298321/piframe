import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  CalendarNotFoundError,
  CalendarPathError,
  CalendarStore,
  CalendarValidationError
} from '../src/main/store'
import { SyncStateStore } from '../src/main/sync-state-store'

let tmpDirs: string[] = []

function makeTempProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-cal-store-'))
  tmpDirs.push(dir)
  return dir
}

beforeEach(() => {
  tmpDirs = []
})

afterEach(() => {
  for (const dir of tmpDirs) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('CalendarStore', () => {
  it('returns virtual personal calendar and empty events without creating .pi or .piframe files on empty project', () => {
    const project = makeTempProject()
    const store = new CalendarStore(project)

    const calendars = store.listCalendars()
    expect(calendars).toHaveLength(1)
    expect(calendars[0]).toMatchObject({
      id: 'personal',
      name: 'Personal',
      isDefault: true,
      visible: true
    })

    expect(store.listEvents({ start: '2026-12-01', end: '2027-01-01' })).toEqual([])
    expect(store.listRawEvents()).toEqual([])
    expect(store.getEvent('evt_missing')).toBeNull()
    expect(store.getEventContentHash('evt_missing')).toBeNull()
    expect(store.listTombstones()).toEqual([])

    expect(fs.existsSync(path.join(project, '.pi'))).toBe(false)
    expect(fs.existsSync(path.join(project, '.piframe'))).toBe(false)
  })

  it('creates an event in YYYY-MM bucket and moves file atomically when start month changes', () => {
    const project = makeTempProject()
    const store = new CalendarStore(project)

    const created = store.createEvent({
      id: 'evt_alpha',
      calendarId: 'personal',
      title: 'Year End Planning!',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:00:00Z',
      location: 'Room A',
      description: 'Review Q1 milestones.'
    })

    const expectedRelOld =
      '.pi/piframe-extension-data/piframe-calendar/events/2026-12/year-end-planning--evt_alpha.md'
    const absOld = path.join(project, expectedRelOld)
    expect(created.filePath).toBe(expectedRelOld)
    expect(fs.existsSync(absOld)).toBe(true)

    const updated = store.updateEvent('evt_alpha', {
      start: '2027-01-05T14:00:00Z',
      end: '2027-01-05T15:00:00Z'
    })

    const expectedRelNew =
      '.pi/piframe-extension-data/piframe-calendar/events/2027-01/year-end-planning--evt_alpha.md'
    const absNew = path.join(project, expectedRelNew)
    expect(updated.filePath).toBe(expectedRelNew)
    expect(fs.existsSync(absNew)).toBe(true)
    expect(fs.existsSync(absOld)).toBe(false)

    const loaded = store.getEvent('evt_alpha')
    expect(loaded).not.toBeNull()
    expect(loaded?.start).toBe('2027-01-05T14:00:00Z')
    expect(loaded?.description).toBe('Review Q1 milestones.')
  })

  it('picks up external disk edits on next read and updates content hash', () => {
    const project = makeTempProject()
    const store = new CalendarStore(project)

    const created = store.createEvent({
      id: 'evt_disk_edit',
      calendarId: 'personal',
      title: 'Disk Edit Test',
      start: '2026-12-30T09:00:00Z',
      end: '2026-12-30T10:00:00Z',
      description: 'Initial notes'
    })

    const hashBefore = store.getEventContentHash('evt_disk_edit')
    expect(hashBefore).toMatch(/^[0-9a-f]{64}$/)

    const absPath = path.join(project, created.filePath!)
    const raw = fs.readFileSync(absPath, 'utf8')
    const editedRaw = raw.replace('Initial notes', 'Edited externally in vim')
    fs.writeFileSync(absPath, editedRaw, 'utf8')

    const hashAfter = store.getEventContentHash('evt_disk_edit')
    expect(hashAfter).toBe(crypto.createHash('sha256').update(editedRaw, 'utf8').digest('hex'))
    expect(hashAfter).not.toBe(hashBefore)

    const eventAfter = store.getEvent('evt_disk_edit')
    expect(eventAfter?.description).toBe('Edited externally in vim')

    const listed = store.listEvents({ start: '2026-12-29', end: '2026-12-31' })
    expect(listed).toHaveLength(1)
    expect(listed[0].event.description).toBe('Edited externally in vim')
  })

  it('saveSyncedRemoteMeta persists remote and htmlLink without bumping updatedAt', () => {
    const project = makeTempProject()
    const store = new CalendarStore(project)

    const created = store.createEvent({
      id: 'evt_sync_meta',
      calendarId: 'personal',
      title: 'Sync Meta Test',
      start: '2026-12-30T12:00:00Z',
      end: '2026-12-30T13:00:00Z'
    })
    const originalUpdatedAt = created.updatedAt

    const saved = store.saveSyncedRemoteMeta(
      'evt_sync_meta',
      {
        provider: 'composio-google-calendar',
        serverName: 'composio',
        calendarId: 'primary',
        eventId: 'gcal_999',
        etag: '"etag-1"',
        syncedAt: '2026-12-30T12:05:00.000Z'
      },
      'https://calendar.google.com/event?eid=999'
    )

    expect(saved.updatedAt).toBe(originalUpdatedAt)
    expect(saved.remote).toEqual({
      provider: 'composio-google-calendar',
      serverName: 'composio',
      calendarId: 'primary',
      eventId: 'gcal_999',
      etag: '"etag-1"',
      htmlLink: 'https://calendar.google.com/event?eid=999',
      syncedAt: '2026-12-30T12:05:00.000Z'
    })

    const reloaded = store.getEvent('evt_sync_meta')
    expect(reloaded?.updatedAt).toBe(originalUpdatedAt)
    expect(reloaded?.remote?.htmlLink).toBe('https://calendar.google.com/event?eid=999')
  })

  it('writes tombstones only for explicit recordTombstone deletes of synced events and removes tombstones.json when empty', () => {
    const project = makeTempProject()
    const store = new CalendarStore(project)

    const syncedEvent = store.createEvent({
      id: 'evt_synced_del',
      calendarId: 'personal',
      title: 'Synced Event',
      start: '2026-12-30T14:00:00Z',
      end: '2026-12-30T15:00:00Z',
      remote: {
        serverName: 'composio',
        calendarId: 'primary',
        eventId: 'gcal_del_1'
      }
    })
    const localOnlyEvent = store.createEvent({
      id: 'evt_local_del',
      calendarId: 'personal',
      title: 'Local Only Event',
      start: '2026-12-30T16:00:00Z',
      end: '2026-12-30T17:00:00Z'
    })
    const externalRmEvent = store.createEvent({
      id: 'evt_external_rm',
      calendarId: 'personal',
      title: 'External Unlink',
      start: '2026-12-30T18:00:00Z',
      end: '2026-12-30T19:00:00Z',
      remote: {
        serverName: 'composio',
        calendarId: 'primary',
        eventId: 'gcal_ext_rm'
      }
    })

    // External unlink creates NO tombstone
    fs.unlinkSync(path.join(project, externalRmEvent.filePath!))
    expect(store.getEvent('evt_external_rm')).toBeNull()
    expect(store.listTombstones()).toEqual([])

    // Local-only delete with recordTombstone creates NO tombstone
    store.deleteEvent(localOnlyEvent.id, { recordTombstone: true })
    expect(store.listTombstones()).toEqual([])

    const tombstonesPath = path.join(
      project,
      '.pi/piframe-extension-data/piframe-calendar/tombstones.json'
    )
    expect(fs.existsSync(tombstonesPath)).toBe(false)

    // Explicit delete of synced event writes tombstones.json
    const delRes = store.deleteEvent(syncedEvent.id, { recordTombstone: true })
    expect(delRes.deleted).toBe(true)
    expect(fs.existsSync(tombstonesPath)).toBe(true)

    const tombstones = store.listTombstones()
    expect(tombstones).toHaveLength(1)
    expect(tombstones[0]).toMatchObject({
      id: 'evt_synced_del',
      calendarId: 'personal',
      remote: {
        serverName: 'composio',
        calendarId: 'primary',
        eventId: 'gcal_del_1'
      }
    })

    store.removeTombstones(['evt_synced_del'])
    expect(store.listTombstones()).toEqual([])
    expect(fs.existsSync(tombstonesPath)).toBe(false)
  })

  it('rejects path traversal IDs and escaping symlinks with CalendarPathError', () => {
    const project = makeTempProject()
    const outsideDir = makeTempProject()
    const outsideFile = path.join(outsideDir, 'secret.md')
    fs.writeFileSync(
      outsideFile,
      '---\nid: secret\ncalendarId: personal\ntitle: Secret\nstart: "2026-12-30"\nend: "2026-12-31"\nallDay: true\n---\n',
      'utf8'
    )

    const store = new CalendarStore(project)

    expect(() => store.getEvent('../etc/passwd')).toThrow(CalendarPathError)
    expect(() => store.getEvent('foo/bar')).toThrow(CalendarPathError)
    expect(() => store.getEvent('..\\evil')).toThrow(CalendarPathError)
    expect(() =>
      store.createEvent({
        id: '../escape',
        calendarId: 'personal',
        title: 'Bad',
        start: '2026-12-30',
        end: '2026-12-31',
        allDay: true
      })
    ).toThrow(CalendarPathError)
    expect(() => store.deleteCalendar('../personal')).toThrow(CalendarPathError)

    // Escaping symlink inside events/YYYY-MM/
    const bucketDir = path.join(
      project,
      '.pi/piframe-extension-data/piframe-calendar/events/2026-12'
    )
    fs.mkdirSync(bucketDir, { recursive: true })
    fs.symlinkSync(outsideFile, path.join(bucketDir, 'escape--secret.md'))
    expect(() => store.listRawEvents()).toThrow(CalendarPathError)

    // Escaping calendar data root symlink
    const project2 = makeTempProject()
    fs.mkdirSync(path.join(project2, '.pi/piframe-extension-data'), { recursive: true })
    fs.symlinkSync(
      outsideDir,
      path.join(project2, '.pi/piframe-extension-data/piframe-calendar')
    )
    const store2 = new CalendarStore(project2)
    expect(() => store2.listCalendars()).toThrow(CalendarPathError)
  })

  it('supports calendar CRUD, upsertRemoteCalendar, recurrence expansion, and upsertFromRemote', () => {
    const project = makeTempProject()
    const store = new CalendarStore(project)

    const work = store.createCalendar({
      id: 'work',
      name: 'Work',
      color: '#10b981',
      timezone: 'America/New_York'
    })
    expect(work.id).toBe('work')

    const updatedWork = store.updateCalendar('work', {
      name: 'Work Team',
      visible: false
    })
    expect(updatedWork.name).toBe('Work Team')
    expect(updatedWork.visible).toBe(false)

    const remoteCal = store.upsertRemoteCalendar({
      providerKey: 'mcp:composio',
      remoteCalendarId: 'team@group.calendar.google.com',
      name: 'Team Remote',
      color: '#8b5cf6',
      timeZone: 'Europe/Berlin'
    })
    expect(remoteCal.remote?.serverName).toBe('composio')
    expect(remoteCal.remote?.remoteCalendarId).toBe('team@group.calendar.google.com')
    expect(remoteCal.timezone).toBe('Europe/Berlin')

    // Idempotent update via upsertRemoteCalendar
    const remoteCal2 = store.upsertRemoteCalendar({
      providerKey: 'mcp:composio',
      remoteCalendarId: 'team@group.calendar.google.com',
      name: 'Team Remote Renamed'
    })
    expect(remoteCal2.id).toBe(remoteCal.id)
    expect(remoteCal2.name).toBe('Team Remote Renamed')

    // Recurring master event + query expansion
    store.createEvent({
      id: 'evt_standup',
      calendarId: 'work',
      title: 'Daily Standup',
      start: '2026-12-28T09:00:00Z',
      end: '2026-12-28T09:15:00Z',
      recurrence: {
        rrule: 'FREQ=DAILY;COUNT=4',
        exdates: ['2026-12-30T09:00:00Z']
      }
    })
    const occurrences = store.listEvents({
      calendarId: 'work',
      start: '2026-12-28',
      end: '2027-01-02',
      query: 'standup'
    })
    expect(occurrences.map((o) => o.start)).toEqual([
      '2026-12-28T09:00:00Z',
      '2026-12-29T09:00:00Z',
      '2026-12-31T09:00:00Z'
    ])

    // upsertFromRemote creates and then updates without duplicating
    const firstPull = store.upsertFromRemote(remoteCal.id, {
      remoteId: 'gcal_remote_1',
      calendarId: 'team@group.calendar.google.com',
      title: 'Remote Kickoff',
      start: '2026-12-30T15:00:00Z',
      end: '2026-12-30T16:00:00Z',
      allDay: false,
      etag: '"v1"',
      updatedAt: '2026-12-30T01:00:00Z'
    })
    expect(firstPull.created).toBe(true)

    const secondPull = store.upsertFromRemote(remoteCal.id, {
      remoteId: 'gcal_remote_1',
      calendarId: 'team@group.calendar.google.com',
      title: 'Remote Kickoff Updated',
      start: '2026-12-30T15:00:00Z',
      end: '2026-12-30T16:00:00Z',
      allDay: false,
      etag: '"v2"',
      updatedAt: '2026-12-30T02:00:00Z'
    })
    expect(secondPull.created).toBe(false)
    expect(secondPull.event.id).toBe(firstPull.event.id)
    expect(secondPull.event.title).toBe('Remote Kickoff Updated')

    // Deleting calendar removes its events
    const deletedWork = store.deleteCalendar('work')
    expect(deletedWork).toEqual({ deleted: true, deletedEventCount: 1 })
    expect(store.getEvent('evt_standup')).toBeNull()

    expect(() =>
      store.createEvent({
        calendarId: 'nonexistent',
        title: 'Invalid',
        start: '2026-12-30',
        end: '2026-12-31',
        allDay: true
      })
    ).toThrow(CalendarNotFoundError)

    expect(() =>
      store.createEvent({
        calendarId: 'personal',
        title: 'Bad RRULE',
        start: '2026-12-30',
        end: '2026-12-31',
        allDay: true,
        recurrence: { rrule: 'FREQ=INVALID' }
      })
    ).toThrow(CalendarValidationError)
  })
})

describe('SyncStateStore', () => {
  it('reads empty state lazily without creating .piframe files, then writes .gitignore on first mutation', () => {
    const project = makeTempProject()
    const syncStore = new SyncStateStore(project)

    const empty = syncStore.read()
    expect(empty).toEqual({
      version: 1,
      syncTokens: {},
      lastSyncedAtByCalendar: {},
      outbox: [],
      tombstones: [],
      log: []
    })
    expect(fs.existsSync(path.join(project, '.piframe'))).toBe(false)

    syncStore.mutate((state) => {
      state.syncTokens['personal'] = 'tok_123'
    })

    const dataDir = path.join(project, '.piframe/extension-data/piframe-calendar')
    const gitignorePath = path.join(dataDir, '.gitignore')
    const statePath = path.join(dataDir, 'sync-state.json')
    expect(fs.existsSync(gitignorePath)).toBe(true)
    expect(fs.readFileSync(gitignorePath, 'utf8')).toContain('*')
    expect(fs.readFileSync(gitignorePath, 'utf8')).toContain('!.gitignore')
    expect(fs.existsSync(statePath)).toBe(true)
    expect(syncStore.read().syncTokens['personal']).toBe('tok_123')
  })

  it('coalesces outbox operations (create+update->create, create+delete->drop, update+update->update, update+delete->delete)', () => {
    const project = makeTempProject()
    const syncStore = new SyncStateStore(project)

    // create + update -> create
    const op1 = syncStore.enqueueOutbox({
      kind: 'create',
      eventId: 'evt_1',
      calendarId: 'personal',
      remoteCalendarId: 'primary',
      payload: { title: 'Initial' }
    })
    expect(op1?.kind).toBe('create')

    const op1Updated = syncStore.enqueueOutbox({
      kind: 'update',
      eventId: 'evt_1',
      calendarId: 'personal',
      remoteCalendarId: 'primary',
      payload: { title: 'Updated' }
    })
    expect(op1Updated?.kind).toBe('create')
    expect(op1Updated?.payload?.title).toBe('Updated')
    expect(syncStore.read().outbox).toHaveLength(1)

    // create + delete -> drop
    const dropped = syncStore.enqueueOutbox({
      kind: 'delete',
      eventId: 'evt_1',
      calendarId: 'personal',
      remoteCalendarId: 'primary'
    })
    expect(dropped).toBeNull()
    expect(syncStore.read().outbox).toHaveLength(0)

    // update + update -> update, then update + delete -> delete
    syncStore.enqueueOutbox({
      kind: 'update',
      eventId: 'evt_2',
      calendarId: 'personal',
      remoteCalendarId: 'primary',
      remoteEventId: 'gcal_2',
      payload: { title: 'Edit 1' }
    })
    const op2Updated = syncStore.enqueueOutbox({
      kind: 'update',
      eventId: 'evt_2',
      calendarId: 'personal',
      remoteCalendarId: 'primary',
      remoteEventId: 'gcal_2',
      payload: { location: 'Room 2' }
    })
    expect(op2Updated?.kind).toBe('update')
    expect(op2Updated?.payload).toEqual({ title: 'Edit 1', location: 'Room 2' })

    const op2Deleted = syncStore.enqueueOutbox({
      kind: 'delete',
      eventId: 'evt_2',
      calendarId: 'personal',
      remoteCalendarId: 'primary',
      remoteEventId: 'gcal_2'
    })
    expect(op2Deleted?.kind).toBe('delete')
    expect(op2Deleted?.remoteEventId).toBe('gcal_2')
    expect(syncStore.read().outbox).toHaveLength(1)
  })

  it('caps appendLog at 50 entries', () => {
    const project = makeTempProject()
    const syncStore = new SyncStateStore(project)

    for (let i = 1; i <= 60; i += 1) {
      syncStore.appendLog({
        level: 'info',
        action: 'sync',
        message: `Entry ${i}`
      })
    }

    const log = syncStore.read().log
    expect(log).toHaveLength(50)
    expect(log[0].message).toBe('Entry 11')
    expect(log[49].message).toBe('Entry 60')
  })

  it('rejects escaping symlinks under .piframe with CalendarPathError', () => {
    const project = makeTempProject()
    const outsideDir = makeTempProject()
    fs.mkdirSync(path.join(project, '.piframe/extension-data'), { recursive: true })
    fs.symlinkSync(
      outsideDir,
      path.join(project, '.piframe/extension-data/piframe-calendar')
    )
    const syncStore = new SyncStateStore(project)
    expect(() => syncStore.read()).toThrow(CalendarPathError)
  })
})

describe('CalendarStore edge cases', () => {
  it('preserves unknown frontmatter keys across updateEvent and saveSyncedRemoteMeta', () => {
    const project = makeTempProject()
    const store = new CalendarStore(project)

    const created = store.createEvent({
      id: 'evt_extra_fm',
      calendarId: 'personal',
      title: 'Custom Frontmatter',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:00:00Z',
      extraFrontmatter: {
        customTag: 'vip',
        priority: 1
      }
    })

    store.updateEvent(created.id, { location: 'Room 101' })
    store.saveSyncedRemoteMeta(created.id, {
      serverName: 'composio',
      calendarId: 'primary',
      eventId: 'gcal_extra_1'
    })

    const raw = fs.readFileSync(path.join(project, created.filePath!), 'utf8')
    expect(raw).toContain('customTag: vip')
    expect(raw).toContain('priority: 1')
    expect(raw).toContain('location: Room 101')
    expect(raw).toContain('eventId: gcal_extra_1')
  })

  it('replaces recurring occurrences with detached exceptions and supports expandRecurrence: false', () => {
    const project = makeTempProject()
    const store = new CalendarStore(project)

    store.createEvent({
      id: 'evt_series',
      calendarId: 'personal',
      title: 'Weekly Review',
      start: '2026-12-07T10:00:00Z',
      end: '2026-12-07T11:00:00Z',
      recurrence: { rrule: 'FREQ=WEEKLY;COUNT=3' }
    })

    store.createEvent({
      id: 'evt_series_ex',
      calendarId: 'personal',
      title: 'Weekly Review (Moved)',
      start: '2026-12-14T15:00:00Z',
      end: '2026-12-14T16:00:00Z',
      recurringEventId: 'evt_series',
      originalStartTime: '2026-12-14T10:00:00Z'
    })

    const expanded = store.listEvents({
      start: '2026-12-01',
      end: '2026-12-31'
    })
    expect(expanded.map((o) => o.start)).toEqual([
      '2026-12-07T10:00:00Z',
      '2026-12-14T15:00:00Z',
      '2026-12-21T10:00:00Z'
    ])
    expect(expanded[1].isException).toBe(true)

    const unexpanded = store.listEvents({
      start: '2026-12-01',
      end: '2026-12-31',
      expandRecurrence: false
    })
    expect(unexpanded).toHaveLength(2)
  })

  it('finds and deletes an event even when its markdown file was manually renamed on disk', () => {
    const project = makeTempProject()
    const store = new CalendarStore(project)

    const created = store.createEvent({
      id: 'evt_renamed_file',
      calendarId: 'personal',
      title: 'Original Filename',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:00:00Z'
    })

    const oldAbs = path.join(project, created.filePath!)
    const manualAbs = path.join(path.dirname(oldAbs), 'custom-user-filename.md')
    fs.renameSync(oldAbs, manualAbs)

    const loaded = store.getEvent('evt_renamed_file')
    expect(loaded?.title).toBe('Original Filename')
    expect(loaded?.filePath).toBe(
      '.pi/piframe-extension-data/piframe-calendar/events/2026-12/custom-user-filename.md'
    )

    const deleted = store.deleteEvent('evt_renamed_file')
    expect(deleted.deleted).toBe(true)
    expect(fs.existsSync(manualAbs)).toBe(false)
  })
})
