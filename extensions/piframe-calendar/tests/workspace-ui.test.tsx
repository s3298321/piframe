// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EVENT_CALENDAR_CHANGED,
  EVENT_CALENDAR_SYNC_STATUS,
  EXTENSION_ID,
  type CalendarEvent,
  type CalendarOccurrence,
  type CalendarRecord,
  type CalendarSnapshot,
  type CalendarSyncSettings,
  type CalendarSyncStatusSnapshot,
  type CalendarUiSettings,
  type ExtensionMcpServerSummary,
  type ExtensionSettingsReadScope,
  type ExtensionSettingsScope,
  type PiframeExtensionSettingsChangedEvent,
  type SettingsTabExtensionContext,
  type WorkspaceExtensionContext
} from '../src/shared/types'

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined
}

const DEFAULT_UI_SETTINGS: CalendarUiSettings = {
  defaultView: 'week',
  weekStartsOn: 1,
  defaultTimezone: 'UTC',
  workingHoursStart: 9,
  workingHoursEnd: 17,
  showWeekNumbers: false,
  defaultEventDurationMinutes: 60,
  timeFormat: '24h'
}

const DEFAULT_SYNC_SETTINGS: CalendarSyncSettings = {
  enabled: false,
  serverName: null,
  preset: 'auto',
  direction: 'two-way',
  conflictPolicy: 'last-write-wins',
  intervalMinutes: 2,
  lookbackDays: 90,
  lookaheadDays: 365,
  linkedCalendars: []
}

const DEFAULT_SYNC_STATUS: CalendarSyncStatusSnapshot = {
  state: 'disabled',
  enabled: false,
  serverName: null,
  resolvedPreset: null,
  lastSyncedAt: null,
  lastError: null,
  authLayer: null,
  connectUrl: null,
  nextRetryAt: null,
  pendingOutboxCount: 0,
  lastSummary: null
}

function makeCalendar(overrides: Partial<CalendarRecord> = {}): CalendarRecord {
  return {
    id: 'personal',
    name: 'Personal',
    color: '#5ea8ff',
    visible: true,
    isDefault: true,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides
  }
}

function makeEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return {
    id: 'evt_standup',
    calendarId: 'personal',
    title: 'Team Standup',
    start: `${y}-${m}-${d}T10:00:00`,
    end: `${y}-${m}-${d}T11:00:00`,
    allDay: false,
    location: 'Room 4B',
    status: 'confirmed',
    description: 'Review **blockers** and sprint progress.',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides
  }
}

function toOccurrence(event: CalendarEvent): CalendarOccurrence {
  const startMs = Date.parse(event.allDay ? `${event.start}T00:00:00Z` : event.start)
  const endMs = Date.parse(event.allDay ? `${event.end}T00:00:00Z` : event.end)
  return {
    occurrenceId: event.id,
    eventId: event.id,
    masterEventId: event.id,
    calendarId: event.calendarId,
    start: event.start,
    end: event.end,
    startMs,
    endMs,
    originalStart: event.start,
    allDay: event.allDay,
    isRecurring: Boolean(event.recurrence?.rrule),
    isException: false,
    event
  }
}

function makeSnapshot(overrides: Partial<CalendarSnapshot> = {}): CalendarSnapshot {
  const calendars = overrides.calendars ?? [makeCalendar()]
  const events = overrides.events ?? [makeEvent()]
  const occurrences = overrides.occurrences ?? events.map(toOccurrence)
  return {
    calendars,
    events,
    occurrences,
    syncStatus: overrides.syncStatus ?? DEFAULT_SYNC_STATUS,
    uiSettings: overrides.uiSettings ?? DEFAULT_UI_SETTINGS,
    syncSettings: overrides.syncSettings ?? DEFAULT_SYNC_SETTINGS,
    generatedAt: overrides.generatedAt ?? new Date().toISOString()
  }
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createMockWorkspaceContext(options: {
  rpcImpl: (method: string, params?: unknown) => Promise<unknown> | unknown
  settingsInitial?: { user?: Record<string, unknown>; project?: Record<string, unknown> }
}) {
  const eventListeners = new Set<(event: { extensionId: string; event: string; payload?: unknown }) => void>()
  const navListeners = new Set<(command: { action: string; payload?: unknown }) => Promise<unknown> | unknown>()
  const askAbout = vi.fn()
  const openChat = vi.fn()
  const onOpenSettings = vi.fn()
  const onOpenExternal = vi.fn(async () => {})
  const rpcCall = vi.fn(async <T = unknown>(method: string, params?: unknown): Promise<T> => {
    return (await options.rpcImpl(method, params)) as T
  })

  const userMap = new Map<string, unknown>(Object.entries(options.settingsInitial?.user ?? {}))
  const projectMap = new Map<string, unknown>(Object.entries(options.settingsInitial?.project ?? {}))

  const ctx: WorkspaceExtensionContext = {
    kind: 'workspace',
    extensionId: EXTENSION_ID,
    workspaceId: 'calendar',
    vaultPath: '/tmp/test-vault',
    theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
    textScale: 1,
    vault: {
      getTree: async () => [],
      watch: () => () => {}
    },
    rpc: {
      call: rpcCall as WorkspaceExtensionContext['rpc']['call'],
      onEvent(handler) {
        eventListeners.add(handler)
        return () => eventListeners.delete(handler)
      }
    },
    settings: {
      getAll: async (scope: ExtensionSettingsReadScope = 'effective') => {
        if (scope === 'user') return Object.fromEntries(userMap)
        if (scope === 'project') return Object.fromEntries(projectMap)
        return { ...Object.fromEntries(userMap), ...Object.fromEntries(projectMap) }
      },
      get: async <T = unknown>(key: string, scope: ExtensionSettingsReadScope = 'effective') => {
        if (scope === 'user') return userMap.get(key) as T | undefined
        if (scope === 'project') return projectMap.get(key) as T | undefined
        return (projectMap.has(key) ? projectMap.get(key) : userMap.get(key)) as T | undefined
      },
      set: async (key: string, value: unknown, scope: ExtensionSettingsScope = 'project') => {
        ;(scope === 'project' ? projectMap : userMap).set(key, value)
      },
      delete: async (key: string, scope: ExtensionSettingsScope = 'project') => {
        ;(scope === 'project' ? projectMap : userMap).delete(key)
      },
      reset: async (scope: ExtensionSettingsScope = 'project') => {
        ;(scope === 'project' ? projectMap : userMap).clear()
      }
    },
    navigation: {
      onNavigate(handler) {
        navListeners.add(handler)
        return () => navListeners.delete(handler)
      }
    },
    chat: {
      askAbout,
      openChat
    },
    onThemeChange: () => () => {},
    onTextScaleChange: () => () => {},
    onUpdateTextScale: () => {},
    onRevealInFinder: () => {},
    onOpenExternal,
    onSelectFile: () => {},
    onOpenWorkspace: () => {},
    onOpenSettings
  }

  return {
    ctx,
    rpcCall,
    askAbout,
    openChat,
    onOpenSettings,
    onOpenExternal,
    emit(event: string, payload?: unknown) {
      for (const listener of eventListeners) {
        listener({ extensionId: EXTENSION_ID, event, payload })
      }
    },
    async navigate(action: string, payload?: unknown) {
      let last: unknown
      for (const listener of navListeners) {
        last = await listener({ action, payload })
      }
      return last
    }
  }
}

function createMockSettingsContext(options: {
  vaultPath: string | null
  projectTrusted: boolean
  user?: Record<string, unknown>
  project?: Record<string, unknown>
  rpcImpl: (method: string, params?: unknown) => Promise<unknown> | unknown
}) {
  const userMap = new Map<string, unknown>(Object.entries(options.user ?? {}))
  const projectMap = new Map<string, unknown>(Object.entries(options.project ?? {}))
  const changeListeners = new Set<(event: PiframeExtensionSettingsChangedEvent) => void>()

  const settingsSet = vi.fn(
    async (key: string, value: unknown, scope: ExtensionSettingsScope = 'project') => {
      ;(scope === 'project' ? projectMap : userMap).set(key, value)
      for (const listener of changeListeners) {
        listener({ extensionId: EXTENSION_ID, target: 'piframe', scope, key })
      }
    }
  )
  const rpcCall = vi.fn(async <T = unknown>(method: string, params?: unknown): Promise<T> => {
    return (await options.rpcImpl(method, params)) as T
  })

  const ctx: SettingsTabExtensionContext = {
    kind: 'settingsTab',
    extensionId: EXTENSION_ID,
    tabId: 'calendar',
    tabKey: 'ext:piframe-calendar:calendar',
    vaultPath: options.vaultPath,
    projectTrusted: options.projectTrusted,
    theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
    rpc: {
      call: rpcCall as SettingsTabExtensionContext['rpc']['call'],
      onEvent: () => () => {}
    },
    settings: {
      getAll: async (scope: ExtensionSettingsReadScope = 'effective') => {
        if (scope === 'user') return Object.fromEntries(userMap)
        if (scope === 'project') return Object.fromEntries(projectMap)
        return { ...Object.fromEntries(userMap), ...Object.fromEntries(projectMap) }
      },
      get: async <T = unknown>(key: string, scope: ExtensionSettingsReadScope = 'effective') => {
        if (scope === 'user') return userMap.get(key) as T | undefined
        if (scope === 'project') return projectMap.get(key) as T | undefined
        return (projectMap.has(key) ? projectMap.get(key) : userMap.get(key)) as T | undefined
      },
      set: settingsSet,
      delete: async (key: string, scope: ExtensionSettingsScope = 'project') => {
        ;(scope === 'project' ? projectMap : userMap).delete(key)
        for (const listener of changeListeners) {
          listener({ extensionId: EXTENSION_ID, target: 'piframe', scope, key })
        }
      },
      reset: async (scope: ExtensionSettingsScope = 'project') => {
        ;(scope === 'project' ? projectMap : userMap).clear()
        for (const listener of changeListeners) {
          listener({ extensionId: EXTENSION_ID, target: 'piframe', scope })
        }
      },
      onChange(handler) {
        changeListeners.add(handler)
        return () => changeListeners.delete(handler)
      }
    },
    onThemeChange: () => () => {},
    onOpenSettings: () => {},
    onClose: () => {}
  }

  return { ctx, rpcCall, settingsSet, userMap, projectMap }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

function findButtonByText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  const buttons = Array.from(root.querySelectorAll('button'))
  return buttons.find((btn) => btn.textContent?.trim() === text || btn.textContent?.includes(text))
}

let container: HTMLDivElement
let cleanup: (() => void) | null = null

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(() => {
  if (cleanup) {
    act(() => {
      cleanup?.()
    })
    cleanup = null
  }
  container.remove()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('piframe-calendar workspace UI', () => {
  it('renders header, view switcher, sidebar, events across Week/Day/Month/Agenda, and opens EventDialog with Ask Pi quote', async () => {
    const { default: mountWorkspace } = await import('../src/renderer/index')
    const event = makeEvent({ id: 'evt_alpha', title: 'Architecture Review' })
    const snapshot = makeSnapshot({ events: [event] })

    const harness = createMockWorkspaceContext({
      rpcImpl: (method) => {
        if (method === 'calendar.getSnapshot') return snapshot
        if (method === 'calendar.setActiveContext') return null
        if (method === 'calendar.getSyncStatus') return DEFAULT_SYNC_STATUS
        return null
      }
    })

    await act(async () => {
      cleanup = mountWorkspace(container, harness.ctx)
      await flushMicrotasks()
    })

    // Header & title
    const header = container.querySelector('.cal-header')
    expect(header).not.toBeNull()
    expect(header?.textContent).toContain('Calendar')

    // Sidebar with mini calendar & Calendars list
    expect(container.querySelector('.cal-sidebar')).not.toBeNull()
    expect(container.textContent).toContain('Calendars')
    expect(container.textContent).toContain('Personal')

    // Week view (default) renders event
    expect(container.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain('Week')
    expect(container.textContent).toContain('Architecture Review')

    // Switch to Day view
    const dayBtn = container.querySelector<HTMLButtonElement>('[role="radio"][aria-label="Day view"]')
      ?? findButtonByText(container, 'Day')
    expect(dayBtn).toBeDefined()
    await act(async () => {
      dayBtn!.click()
      await flushMicrotasks()
    })
    expect(container.textContent).toContain('Architecture Review')

    // Switch to Month view
    const monthBtn = container.querySelector<HTMLButtonElement>('[role="radio"][aria-label="Month view"]')
      ?? findButtonByText(container, 'Month')
    expect(monthBtn).toBeDefined()
    await act(async () => {
      monthBtn!.click()
      await flushMicrotasks()
    })
    expect(container.textContent).toContain('Architecture Review')

    // Switch to Agenda view
    const agendaBtn = container.querySelector<HTMLButtonElement>('[role="radio"][aria-label="Agenda view"]')
      ?? findButtonByText(container, 'Agenda')
    expect(agendaBtn).toBeDefined()
    await act(async () => {
      agendaBtn!.click()
      await flushMicrotasks()
    })
    expect(container.textContent).toContain('Architecture Review')

    // Click event to open EventDialog
    const eventEl = Array.from(container.querySelectorAll<HTMLElement>('[data-event-id="evt_alpha"]'))[0]
    expect(eventEl).toBeDefined()
    await act(async () => {
      eventEl.click()
      await flushMicrotasks()
    })

    const dialog = document.body.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.textContent).toContain('Architecture Review')

    // Click Ask Pi
    const askPiBtn = findButtonByText(dialog!, 'Ask Pi')
    expect(askPiBtn).toBeDefined()
    await act(async () => {
      askPiBtn!.click()
    })

    expect(harness.askAbout).toHaveBeenCalledTimes(1)
    const quote = harness.askAbout.mock.calls[0][0]
    expect(quote.meta?.label).toContain('Architecture Review')
    const hiddenContext = String(quote.meta?.context ?? '')
    expect(hiddenContext).toContain('evt_alpha')
    expect(hiddenContext).toMatch(/calendar_[a-z_]+/)
  })

  it('keeps snapshot refresh intact when syncStatus arrives mid-flight and updates open EventDialog on calendar.changed', async () => {
    const { default: mountWorkspace } = await import('../src/renderer/index')
    const initialEvent = makeEvent({
      id: 'evt_live',
      title: 'Original Planning',
      updatedAt: '2026-12-30T01:00:00.000Z'
    })
    const updatedEvent = makeEvent({
      id: 'evt_live',
      title: 'Rescheduled Planning',
      start: initialEvent.start.replace('T10:00', 'T14:00'),
      end: initialEvent.end.replace('T11:00', 'T15:00'),
      updatedAt: '2026-12-30T02:00:00.000Z'
    })

    const pendingSnap1 = createDeferred<CalendarSnapshot>()
    const pendingSnap2 = createDeferred<CalendarSnapshot>()
    let snapshotCallCount = 0

    const harness = createMockWorkspaceContext({
      rpcImpl: (method) => {
        if (method === 'calendar.getSnapshot') {
          snapshotCallCount += 1
          if (snapshotCallCount === 1) return pendingSnap1.promise
          if (snapshotCallCount === 2) return pendingSnap2.promise
          return makeSnapshot({ events: [updatedEvent] })
        }
        if (method === 'calendar.setActiveContext') return null
        return null
      }
    })

    await act(async () => {
      cleanup = mountWorkspace(container, harness.ctx)
      await flushMicrotasks()
    })

    // Fast syncStatus arrives while getSnapshot #1 is still pending
    await act(async () => {
      harness.emit(EVENT_CALENDAR_SYNC_STATUS, {
        ...DEFAULT_SYNC_STATUS,
        state: 'syncing',
        enabled: true,
        serverName: 'google-calendar'
      } satisfies CalendarSyncStatusSnapshot)
      await flushMicrotasks()
    })

    // Resolve getSnapshot #1 — status event MUST NOT have bumped snapshotSeq or dropped it
    await act(async () => {
      pendingSnap1.resolve(makeSnapshot({ events: [initialEvent] }))
      await flushMicrotasks()
    })
    expect(container.textContent).toContain('Original Planning')

    // Open EventDialog on evt_live
    const eventEl = container.querySelector<HTMLElement>('[data-event-id="evt_live"]')
    expect(eventEl).not.toBeNull()
    await act(async () => {
      eventEl!.click()
      await flushMicrotasks()
    })

    const dialogBefore = document.body.querySelector('[role="dialog"]')
    expect(dialogBefore?.textContent).toContain('Original Planning')

    // External Pi mutation triggers calendar.changed -> getSnapshot #2
    await act(async () => {
      harness.emit(EVENT_CALENDAR_CHANGED, { reason: 'update' })
      await flushMicrotasks()
    })
    expect(snapshotCallCount).toBe(2)

    // Another fast syncStatus event arrives while getSnapshot #2 is pending
    await act(async () => {
      harness.emit(EVENT_CALENDAR_SYNC_STATUS, {
        ...DEFAULT_SYNC_STATUS,
        state: 'idle',
        enabled: true,
        serverName: 'google-calendar',
        lastSyncedAt: '2026-12-30T02:01:00.000Z'
      } satisfies CalendarSyncStatusSnapshot)
      await flushMicrotasks()
    })

    // Resolve getSnapshot #2 — open EventDialog immediately reflects Pi's updated title & time
    await act(async () => {
      pendingSnap2.resolve(makeSnapshot({ events: [updatedEvent] }))
      await flushMicrotasks()
    })

    const dialogAfter = document.body.querySelector('[role="dialog"]')
    expect(dialogAfter?.textContent).toContain('Rescheduled Planning')
    expect(dialogAfter?.textContent).toContain('14:00')
  })

  it('preserves dirty EventDialog edits and offers Reload when calendar.changed arrives', async () => {
    const { default: mountWorkspace } = await import('../src/renderer/index')
    let currentEvent = makeEvent({
      id: 'evt_dirty',
      title: 'Initial Title',
      updatedAt: '2026-12-30T01:00:00.000Z'
    })

    const harness = createMockWorkspaceContext({
      rpcImpl: (method) => {
        if (method === 'calendar.getSnapshot') return makeSnapshot({ events: [currentEvent] })
        if (method === 'calendar.setActiveContext') return null
        return null
      }
    })

    await act(async () => {
      cleanup = mountWorkspace(container, harness.ctx)
      await flushMicrotasks()
    })

    const eventEl = container.querySelector<HTMLElement>('[data-event-id="evt_dirty"]')
    await act(async () => {
      eventEl!.click()
      await flushMicrotasks()
    })

    const editBtn = findButtonByText(document.body.querySelector('[role="dialog"]')!, 'Edit')
    await act(async () => {
      editBtn!.click()
      await flushMicrotasks()
    })

    const titleInput = document.body.querySelector<HTMLInputElement>(
      '[role="dialog"] input[placeholder="Event title"]'
    )
    expect(titleInput).not.toBeNull()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(titleInput, 'My Unsaved Draft')
      titleInput!.dispatchEvent(new Event('input', { bubbles: true }))
      titleInput!.dispatchEvent(new Event('change', { bubbles: true }))
      await flushMicrotasks()
    })

    currentEvent = makeEvent({
      id: 'evt_dirty',
      title: 'Updated By Pi',
      updatedAt: '2026-12-30T02:00:00.000Z'
    })
    await act(async () => {
      harness.emit(EVENT_CALENDAR_CHANGED, { reason: 'update' })
      await flushMicrotasks()
    })

    const dialog = document.body.querySelector('[role="dialog"]')!
    expect(titleInput!.value).toBe('My Unsaved Draft')
    expect(dialog.textContent).toContain('updated externally')

    const reloadBtn = findButtonByText(dialog, 'Reload')
    expect(reloadBtn).toBeDefined()
    await act(async () => {
      reloadBtn!.click()
      await flushMicrotasks()
    })
    expect(titleInput!.value).toBe('Updated By Pi')
  })

  it('ignores keyboard shortcuts when wrapped inside a parked [inert] container', async () => {
    const { default: mountWorkspace } = await import('../src/renderer/index')
    const wrapper = document.createElement('div')
    wrapper.setAttribute('inert', '')
    const inner = document.createElement('div')
    wrapper.appendChild(inner)
    container.appendChild(wrapper)

    const harness = createMockWorkspaceContext({
      rpcImpl: (method) => {
        if (method === 'calendar.getSnapshot') return makeSnapshot()
        if (method === 'calendar.setActiveContext') return null
        return null
      }
    })

    await act(async () => {
      cleanup = mountWorkspace(inner, harness.ctx)
      await flushMicrotasks()
    })

    const headingBefore = inner.querySelector('.cal-period-label')?.textContent

    await act(async () => {
      for (const key of ['n', 't', 'ArrowRight', '1', '2', '3', '4']) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
      }
      await flushMicrotasks()
    })

    // No dialog opened
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    // View remained Week
    expect(inner.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain('Week')
    // Period heading did not shift
    expect(inner.querySelector('.cal-period-label')?.textContent).toBe(headingBefore)
  })

  it('handles calendar_navigate commands to switch views, jump date, and open events', async () => {
    const { default: mountWorkspace } = await import('../src/renderer/index')
    const event = makeEvent({ id: 'evt_nav', title: 'Board Sync' })
    const harness = createMockWorkspaceContext({
      rpcImpl: (method) => {
        if (method === 'calendar.getSnapshot') return makeSnapshot({ events: [event] })
        if (method === 'calendar.setActiveContext') return null
        return null
      }
    })

    await act(async () => {
      cleanup = mountWorkspace(container, harness.ctx)
      await flushMicrotasks()
    })

    await act(async () => {
      await harness.navigate('navigate', { view: 'agenda', eventId: 'evt_nav', action: 'open_event' })
      await flushMicrotasks()
    })

    expect(container.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain('Agenda')
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('Board Sync')
  })
})

describe('piframe-calendar settings tab', () => {
  it('stays static on open (lists MCP servers without probing) and probes only on Test & Discover click', async () => {
    const { default: mountSettings } = await import('../src/renderer/settings')
    const servers: ExtensionMcpServerSummary[] = [
      {
        name: 'composio-gcal',
        scope: 'global',
        enabled: true,
        transport: 'http',
        usesOAuth: true,
        hasStoredOAuthCredentials: true
      }
    ]
    const harness = createMockSettingsContext({
      vaultPath: '/tmp/test-vault',
      projectTrusted: true,
      user: { 'sync.mcp.serverName': 'composio-gcal' },
      rpcImpl: (method) => {
        if (method === 'calendar.listMcpServers') return servers
        if (method === 'calendar.getSyncStatus') return DEFAULT_SYNC_STATUS
        if (method === 'calendar.getSyncLogs') return []
        if (method === 'calendar.getSnapshot') return makeSnapshot()
        if (method === 'calendar.probeSync') {
          return {
            ok: true,
            serverName: 'composio-gcal',
            detectedPreset: 'composio-google-calendar',
            toolCount: 5,
            matchedTools: {
              listCalendars: 'GOOGLECALENDAR_LIST_CALENDARS',
              listEvents: 'GOOGLECALENDAR_EVENTS_LIST',
              createEvent: 'GOOGLECALENDAR_CREATE_EVENT',
              updateEvent: 'GOOGLECALENDAR_PATCH_EVENT',
              deleteEvent: 'GOOGLECALENDAR_DELETE_EVENT'
            },
            calendars: [{ id: 'primary', name: 'Primary Calendar', primary: true }]
          }
        }
        return null
      }
    })

    await act(async () => {
      cleanup = mountSettings(container, harness.ctx)
      await flushMicrotasks()
    })

    expect(harness.rpcCall).toHaveBeenCalledWith('calendar.listMcpServers')
    expect(harness.rpcCall).not.toHaveBeenCalledWith('calendar.probeSync', expect.anything())

    const probeBtn = findButtonByText(container, 'Test & Discover')
    expect(probeBtn).toBeDefined()
    await act(async () => {
      probeBtn!.click()
      await flushMicrotasks()
    })

    expect(harness.rpcCall).toHaveBeenCalledWith(
      'calendar.probeSync',
      expect.objectContaining({ serverName: 'composio-gcal' })
    )
    expect(container.textContent).toContain('Primary Calendar')
  })

  it('disables vault-only sync toggle and linked calendars in Global scope and when no vault is open, and writes to project scope in trusted This Vault', async () => {
    const { default: mountSettings } = await import('../src/renderer/settings')

    // Case A: Trusted vault open -> starts on This Vault ('project')
    const vaultHarness = createMockSettingsContext({
      vaultPath: '/tmp/test-vault',
      projectTrusted: true,
      project: {
        'sync.linkedCalendars': [
          {
            localCalendarId: 'personal',
            remoteCalendarId: 'primary',
            remoteCalendarName: 'Work Primary',
            enabled: true
          }
        ]
      },
      rpcImpl: (method) => {
        if (method === 'calendar.listMcpServers') return []
        if (method === 'calendar.getSyncStatus') return DEFAULT_SYNC_STATUS
        if (method === 'calendar.getSyncLogs') return []
        if (method === 'calendar.getSnapshot') return makeSnapshot()
        return null
      }
    })

    await act(async () => {
      cleanup = mountSettings(container, vaultHarness.ctx)
      await flushMicrotasks()
    })

    const syncToggleVault = container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Enable two-way sync"]'
    )
    expect(syncToggleVault).not.toBeNull()
    expect(syncToggleVault?.disabled).toBe(false)

    await act(async () => {
      syncToggleVault!.click()
      await flushMicrotasks()
    })
    expect(vaultHarness.settingsSet).toHaveBeenCalledWith('sync.enabled', true, 'project')

    // Switch to Global scope -> sync toggle & linked calendar controls disabled with vault-only explanation
    const globalScopeBtn = findButtonByText(container, 'Global')
    expect(globalScopeBtn).toBeDefined()
    await act(async () => {
      globalScopeBtn!.click()
      await flushMicrotasks()
    })

    const syncToggleGlobal = container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Enable two-way sync"]'
    )
    expect(syncToggleGlobal?.disabled).toBe(true)
    const linkSelectsGlobal = Array.from(container.querySelectorAll<HTMLSelectElement>('.cal-link-row select'))
    const linkButtonsGlobal = Array.from(container.querySelectorAll<HTMLButtonElement>('.cal-link-row button'))
    for (const el of [...linkSelectsGlobal, ...linkButtonsGlobal]) {
      expect(el.disabled).toBe(true)
    }
    expect(container.textContent?.toLowerCase()).toContain('vault')

    // Unmount and mount with vaultPath: null
    act(() => {
      cleanup?.()
      cleanup = null
    })

    const noVaultHarness = createMockSettingsContext({
      vaultPath: null,
      projectTrusted: false,
      rpcImpl: (method) => {
        if (method === 'calendar.listMcpServers') return []
        if (method === 'calendar.getSyncStatus') return DEFAULT_SYNC_STATUS
        if (method === 'calendar.getSyncLogs') return []
        return null
      }
    })

    await act(async () => {
      cleanup = mountSettings(container, noVaultHarness.ctx)
      await flushMicrotasks()
    })

    const syncToggleNoVault = container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Enable two-way sync"]'
    )
    expect(syncToggleNoVault?.disabled).toBe(true)
    expect(container.textContent?.toLowerCase()).toContain('vault')
  })
})

describe('piframe-calendar stylesheet rules', () => {
  it('enforces pane heading height, bordered filled buttons, padding-box clip, and :where() resets', () => {
    const cssPath = path.resolve(import.meta.dirname, '../src/renderer/styles.css')
    const css = fs.readFileSync(cssPath, 'utf8')
    expect(css).toContain('--pane-heading-height')
    expect(css).toMatch(/border:\s*1px solid var\(--border\)/)
    expect(css).toContain('background-clip: padding-box')
    expect(css).toMatch(/:where\(/)
    expect(css).not.toMatch(/font-weight:\s*550/)
  })
})
