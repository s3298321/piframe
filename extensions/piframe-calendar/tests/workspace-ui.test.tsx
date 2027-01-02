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
    projectPath: '/tmp/test-project',
    theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
    textScale: 1,
    project: {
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
  projectPath: string | null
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
    projectPath: options.projectPath,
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
  it('renders glass header pills, view switcher, sidebar, events across Week/Day/Month/Agenda, and EventDialog with DatePicker/TimePicker and no Ask Pi', async () => {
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

    // Transparent floating glass header (no extension title, uses PillBar + glass SegmentedControl)
    const header = container.querySelector('.cal-header')
    expect(header).not.toBeNull()
    expect(header?.querySelector('h1')).toBeNull()
    expect(header?.querySelectorAll('.pf-pill-bar').length).toBeGreaterThanOrEqual(2)
    expect(header?.querySelector('.pf-segmented--glass')).not.toBeNull()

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

    // No Ask Pi buttons anywhere in EventDialog
    expect(findButtonByText(dialog!, 'Ask Pi')).toBeUndefined()

    // Switch to Edit mode and verify @piframe/ui DatePicker & TimePicker (no native datetime-local)
    const editBtn = findButtonByText(dialog!, 'Edit')
    expect(editBtn).toBeDefined()
    await act(async () => {
      editBtn!.click()
    })
    expect(dialog!.querySelector('input[type="datetime-local"]')).toBeNull()
    expect(dialog!.querySelectorAll('.pf-date-trigger').length).toBe(2)
    expect(dialog!.querySelectorAll('.pf-time-trigger').length).toBe(2)
  })

  it('selects 30-minute intervals via click-and-drag (downward, upward, and single click) and opens EventDialog prefilled with that period', async () => {
    const { default: mountWorkspace } = await import('../src/renderer/index')
    const snapshot = makeSnapshot({ events: [], occurrences: [] })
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

    // Each day column has 48 half-hour slots
    const firstCol = container.querySelector<HTMLElement>('.cal-timegrid-col')
    expect(firstCol).not.toBeNull()
    const colDate = firstCol!.dataset.date!
    const slots = firstCol!.querySelectorAll<HTMLButtonElement>('[data-slot-index]')
    expect(slots.length).toBe(48)

    // 1. Click-and-drag downward from 09:30 (slot 19) to 11:00 (slot 22 -> ends at 11:30)
    const slot19 = firstCol!.querySelector<HTMLButtonElement>('[data-slot-index="19"]')!
    const slot22 = firstCol!.querySelector<HTMLButtonElement>('[data-slot-index="22"]')!

    await act(async () => {
      slot19.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    })
    await act(async () => {
      slot22.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }))
    })

    const preview = firstCol!.querySelector('.cal-drag-selection')
    expect(preview).not.toBeNull()
    expect(preview?.textContent).toContain('09:30')
    expect(preview?.textContent).toContain('11:30')

    await act(async () => {
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })

    const dialog = document.body.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    const startTimeBtn = dialog!.querySelector<HTMLButtonElement>('button[aria-label="Start time"]')
    const endTimeBtn = dialog!.querySelector<HTMLButtonElement>('button[aria-label="End time"]')
    expect(startTimeBtn?.textContent).toContain('09:30')
    expect(endTimeBtn?.textContent).toContain('11:30')

    // Close dialog
    await act(async () => {
      findButtonByText(dialog!, 'Cancel')!.click()
    })
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()

    // 2. Drag upward from 14:00 (slot 28) to 13:00 (slot 26 -> 13:00 to 14:30)
    const slot28 = firstCol!.querySelector<HTMLButtonElement>('[data-slot-index="28"]')!
    const slot26 = firstCol!.querySelector<HTMLButtonElement>('[data-slot-index="26"]')!
    await act(async () => {
      slot28.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    })
    await act(async () => {
      slot26.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    await act(async () => {
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })

    const dialog2 = document.body.querySelector('[role="dialog"]')
    expect(dialog2).not.toBeNull()
    expect(dialog2!.querySelector('button[aria-label="Start time"]')?.textContent).toContain('13:00')
    expect(dialog2!.querySelector('button[aria-label="End time"]')?.textContent).toContain('14:30')
    expect(colDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)

    await act(async () => {
      findButtonByText(dialog2!, 'Cancel')!.click()
    })

    // 3. Single click on 15:30 (slot 31 -> 15:30 to 16:00)
    const slot31 = firstCol!.querySelector<HTMLButtonElement>('[data-slot-index="31"]')!
    await act(async () => {
      slot31.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    })
    await act(async () => {
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })

    const dialog3 = document.body.querySelector('[role="dialog"]')
    expect(dialog3).not.toBeNull()
    expect(dialog3!.querySelector('button[aria-label="Start time"]')?.textContent).toContain('15:30')
    expect(dialog3!.querySelector('button[aria-label="End time"]')?.textContent).toContain('16:00')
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

  it('keeps workspace style tag intact when settings tab mounts and unmounts', async () => {
    const { default: mountWorkspace } = await import('../src/renderer/index')
    const { default: mountSettings } = await import('../src/renderer/settings')

    const wsHarness = createMockWorkspaceContext({
      rpcImpl: (method) => {
        if (method === 'calendar.getSnapshot') return makeSnapshot()
        if (method === 'calendar.setActiveContext') return null
        return null
      }
    })
    const settingsContainer = document.createElement('div')
    document.body.appendChild(settingsContainer)
    const stHarness = createMockSettingsContext({
      projectPath: '/tmp/test-project',
      projectTrusted: true,
      rpcImpl: (method) => {
        if (method === 'calendar.listMcpServers') return []
        if (method === 'calendar.getSyncStatus') return DEFAULT_SYNC_STATUS
        if (method === 'calendar.getSyncLogs') return []
        if (method === 'calendar.getSnapshot') return makeSnapshot()
        return null
      }
    })

    let unmountSettings: (() => void) | null = null
    await act(async () => {
      cleanup = mountWorkspace(container, wsHarness.ctx)
      unmountSettings = mountSettings(settingsContainer, stHarness.ctx)
      await flushMicrotasks()
    })

    expect(document.getElementById('piframe-calendar-styles')).not.toBeNull()
    expect(document.getElementById('piframe-calendar-settings-styles')).not.toBeNull()

    act(() => {
      unmountSettings?.()
    })
    settingsContainer.remove()

    expect(document.getElementById('piframe-calendar-styles')).not.toBeNull()
    expect(document.getElementById('piframe-calendar-settings-styles')).toBeNull()
  })

  it('preserves timezone offset suffixes when editing and saving an event', async () => {
    const { default: mountWorkspace } = await import('../src/renderer/index')
    const todayPrefix = makeEvent().start.slice(0, 10)
    const offsetEvent = makeEvent({
      id: 'evt_offset',
      title: 'NYC Call',
      start: `${todayPrefix}T10:00:00-05:00`,
      end: `${todayPrefix}T11:00:00-05:00`
    })

    const harness = createMockWorkspaceContext({
      rpcImpl: (method, params) => {
        if (method === 'calendar.getSnapshot') return makeSnapshot({ events: [offsetEvent] })
        if (method === 'calendar.setActiveContext') return null
        if (method === 'calendar.updateEvent') {
          return { ...offsetEvent, ...(params as Record<string, unknown>) }
        }
        return null
      }
    })

    await act(async () => {
      cleanup = mountWorkspace(container, harness.ctx)
      await flushMicrotasks()
    })

    await act(async () => {
      container.querySelector<HTMLElement>('[data-event-id="evt_offset"]')!.click()
      await flushMicrotasks()
    })
    await act(async () => {
      findButtonByText(document.body.querySelector('[role="dialog"]')!, 'Edit')!.click()
      await flushMicrotasks()
    })

    const titleInput = document.body.querySelector<HTMLInputElement>(
      '[role="dialog"] input[placeholder="Event title"]'
    )!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(titleInput, 'NYC Call Updated')
      titleInput.dispatchEvent(new Event('input', { bubbles: true }))
      await flushMicrotasks()
    })

    await act(async () => {
      findButtonByText(document.body.querySelector('[role="dialog"]')!, 'Save')!.click()
      await flushMicrotasks()
    })

    expect(harness.rpcCall).toHaveBeenCalledWith(
      'calendar.updateEvent',
      expect.objectContaining({
        id: 'evt_offset',
        title: 'NYC Call Updated',
        start: `${todayPrefix}T10:00:00-05:00`,
        end: `${todayPrefix}T11:00:00-05:00`
      })
    )
  })

  it('closes only the nested ConfirmDialog on Escape and keeps EventDialog open', async () => {
    const { default: mountWorkspace } = await import('../src/renderer/index')
    const event = makeEvent({ id: 'evt_esc', title: 'Escape Test' })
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
      container.querySelector<HTMLElement>('[data-event-id="evt_esc"]')!.click()
      await flushMicrotasks()
    })
    await act(async () => {
      findButtonByText(document.body.querySelector('[role="dialog"]')!, 'Delete')!.click()
      await flushMicrotasks()
    })

    expect(document.body.querySelector('[role="alertdialog"]')).not.toBeNull()
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await flushMicrotasks()
    })

    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull()
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('Escape Test')
  })

  it('blocks window shortcuts while a sidebar dialog or SyncStatusPopover is open and surfaces updateCalendar errors', async () => {
    const { default: mountWorkspace } = await import('../src/renderer/index')
    const harness = createMockWorkspaceContext({
      rpcImpl: (method) => {
        if (method === 'calendar.getSnapshot') return makeSnapshot()
        if (method === 'calendar.setActiveContext') return null
        if (method === 'calendar.updateCalendar') throw new Error('Calendar write failed')
        return null
      }
    })

    await act(async () => {
      cleanup = mountWorkspace(container, harness.ctx)
      await flushMicrotasks()
    })

    // Open New Calendar dialog from sidebar
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Add calendar"]')!.click()
      await flushMicrotasks()
    })
    const headingBefore = container.querySelector('.cal-period-label')?.textContent

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '4', bubbles: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      await flushMicrotasks()
    })
    expect(container.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain('Week')
    expect(container.querySelector('.cal-period-label')?.textContent).toBe(headingBefore)

    // Close sidebar dialog and open SyncStatusPopover
    await act(async () => {
      findButtonByText(document.body.querySelector('[role="dialog"]')!, 'Cancel')!.click()
      await flushMicrotasks()
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label^="Sync status:"]')!.click()
      await flushMicrotasks()
    })
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true }))
      await flushMicrotasks()
    })
    expect(container.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain('Week')

    // Close popover and trigger failing updateCalendar toggle
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await flushMicrotasks()
    })
    await act(async () => {
      findButtonByText(container, 'Personal')!.click()
      await flushMicrotasks()
    })
    expect(container.textContent).toContain('Calendar write failed')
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
      projectPath: '/tmp/test-project',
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

  it('disables project-only sync toggle and linked calendars in Global scope and when no project is open, and writes to project scope in trusted This Project', async () => {
    const { default: mountSettings } = await import('../src/renderer/settings')

    // Case A: Trusted project open -> starts on This Project ('project')
    const projectHarness = createMockSettingsContext({
      projectPath: '/tmp/test-project',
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
      cleanup = mountSettings(container, projectHarness.ctx)
      await flushMicrotasks()
    })

    const syncToggleProject = container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Enable two-way sync"]'
    )
    expect(syncToggleProject).not.toBeNull()
    expect(syncToggleProject?.disabled).toBe(false)

    await act(async () => {
      syncToggleProject!.click()
      await flushMicrotasks()
    })
    expect(projectHarness.settingsSet).toHaveBeenCalledWith('sync.enabled', true, 'project')

    // Switch to Global scope -> sync toggle & linked calendar controls disabled with project-only explanation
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
    expect(container.textContent?.toLowerCase()).toContain('project')

    // Unmount and mount with projectPath: null
    act(() => {
      cleanup?.()
      cleanup = null
    })

    const noProjectHarness = createMockSettingsContext({
      projectPath: null,
      projectTrusted: false,
      rpcImpl: (method) => {
        if (method === 'calendar.listMcpServers') return []
        if (method === 'calendar.getSyncStatus') return DEFAULT_SYNC_STATUS
        if (method === 'calendar.getSyncLogs') return []
        return null
      }
    })

    await act(async () => {
      cleanup = mountSettings(container, noProjectHarness.ctx)
      await flushMicrotasks()
    })

    const syncToggleNoProject = container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Enable two-way sync"]'
    )
    expect(syncToggleNoProject?.disabled).toBe(true)
    expect(container.textContent?.toLowerCase()).toContain('project')

    // Unmount and mount with untrusted project (projectPath set, projectTrusted: false)
    act(() => {
      cleanup?.()
      cleanup = null
    })

    const untrustedHarness = createMockSettingsContext({
      projectPath: '/tmp/test-project',
      projectTrusted: false,
      project: {
        'sync.linkedCalendars': [
          {
            localCalendarId: 'personal',
            remoteCalendarId: 'primary',
            remoteCalendarName: 'Untrusted Link',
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
      cleanup = mountSettings(container, untrustedHarness.ctx)
      await flushMicrotasks()
    })

    const syncToggleUntrusted = container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Enable two-way sync"]'
    )
    expect(syncToggleUntrusted?.disabled).toBe(true)
    expect(container.textContent?.toLowerCase()).toContain('trust')
    for (const el of [
      ...Array.from(container.querySelectorAll<HTMLSelectElement>('.cal-link-row select')),
      ...Array.from(container.querySelectorAll<HTMLButtonElement>('.cal-link-row button'))
    ]) {
      expect(el.disabled).toBe(true)
    }
  })

  it('skips redundant settings writes on blur when values are unchanged and blocks unsafe connectUrl schemes', async () => {
    const { default: mountSettings } = await import('../src/renderer/settings')
    const harness = createMockSettingsContext({
      projectPath: '/tmp/test-project',
      projectTrusted: true,
      user: {
        'sync.mcp.serverName': 'bad-server',
        'sync.pollIntervalSeconds': 120,
        'sync.lookbackDays': 90,
        'sync.lookaheadDays': 365,
        'ui.defaultTimezone': 'UTC',
        'ui.defaultEventDurationMinutes': 60,
        'ui.workingHoursStart': 9,
        'ui.workingHoursEnd': 17
      },
      rpcImpl: (method) => {
        if (method === 'calendar.listMcpServers') {
          return [
            {
              name: 'bad-server',
              scope: 'global',
              enabled: true,
              transport: 'http',
              usesOAuth: true,
              hasStoredOAuthCredentials: false
            }
          ]
        }
        if (method === 'calendar.getSyncStatus') return DEFAULT_SYNC_STATUS
        if (method === 'calendar.getSyncLogs') return []
        if (method === 'calendar.getSnapshot') return makeSnapshot()
        if (method === 'calendar.probeSync') {
          return {
            ok: false,
            serverName: 'bad-server',
            detectedPreset: null,
            toolCount: 0,
            matchedTools: {},
            calendars: [],
            needsAuth: true,
            connectUrl: 'javascript:alert(1)',
            error: 'Auth required'
          }
        }
        return null
      }
    })

    await act(async () => {
      cleanup = mountSettings(container, harness.ctx)
      await flushMicrotasks()
    })

    // Blur every text/number input without changing values -> zero settingsSet calls
    const inputs = Array.from(container.querySelectorAll<HTMLInputElement>('input'))
    expect(inputs.length).toBeGreaterThanOrEqual(6)
    await act(async () => {
      for (const input of inputs) {
        input.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
        input.dispatchEvent(new FocusEvent('blur', { bubbles: true }))
      }
      await flushMicrotasks()
    })
    expect(harness.settingsSet).not.toHaveBeenCalled()

    // Probe returns javascript: connectUrl -> must NOT render an anchor
    await act(async () => {
      findButtonByText(container, 'Test & Discover')!.click()
      await flushMicrotasks()
    })
    expect(container.querySelector('a.cal-connect-link')).toBeNull()
  })

  it('auto-provisions a dedicated local calendar instead of colliding on personal when linking a second remote calendar', async () => {
    const { default: mountSettings } = await import('../src/renderer/settings')
    const calendars: CalendarRecord[] = [makeCalendar({ id: 'personal', name: 'Personal' })]
    const ensureCalls: unknown[] = []

    const harness = createMockSettingsContext({
      projectPath: '/tmp/test-project',
      projectTrusted: true,
      user: { 'sync.mcp.serverName': 'composio-gcal' },
      project: {
        'sync.enabled': true,
        'sync.linkedCalendars': [
          {
            localCalendarId: 'personal',
            remoteCalendarId: 'primary',
            remoteCalendarName: 'Primary Calendar',
            enabled: true
          }
        ]
      },
      rpcImpl: (method, params) => {
        if (method === 'calendar.listMcpServers') {
          return [
            {
              name: 'composio-gcal',
              scope: 'global',
              enabled: true,
              transport: 'http',
              usesOAuth: true,
              hasStoredOAuthCredentials: true
            }
          ]
        }
        if (method === 'calendar.getSyncStatus') return DEFAULT_SYNC_STATUS
        if (method === 'calendar.getSyncLogs') return []
        if (method === 'calendar.getSnapshot') return makeSnapshot({ calendars })
        if (method === 'calendar.probeSync') {
          return {
            ok: true,
            serverName: 'composio-gcal',
            detectedPreset: 'composio-google-calendar',
            toolCount: 5,
            matchedTools: {},
            calendars: [
              { id: 'primary', name: 'Primary Calendar', primary: true },
              { id: 'team@group.calendar.google.com', name: 'Team Calendar', color: '#22c55e' }
            ]
          }
        }
        if (method === 'calendar.ensureRemoteCalendar') {
          ensureCalls.push(params)
          const created = makeCalendar({
            id: 'remote_team_calendar',
            name: 'Team Calendar',
            isDefault: false,
            color: '#22c55e'
          })
          calendars.push(created)
          return created
        }
        return null
      }
    })

    await act(async () => {
      cleanup = mountSettings(container, harness.ctx)
      await flushMicrotasks()
    })

    await act(async () => {
      findButtonByText(container, 'Test & Discover')!.click()
      await flushMicrotasks()
    })

    const teamSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Local calendar for Team Calendar"]'
    )
    expect(teamSelect).not.toBeNull()
    const personalOption = Array.from(teamSelect!.options).find((o) => o.value === 'personal')
    expect(personalOption?.disabled).toBe(true)

    const teamRow = teamSelect!.closest('.cal-link-row')!
    const linkBtn = findButtonByText(teamRow, 'Link')
    expect(linkBtn).toBeDefined()

    await act(async () => {
      linkBtn!.click()
      await flushMicrotasks()
    })

    expect(ensureCalls).toHaveLength(1)
    expect(ensureCalls[0]).toMatchObject({
      serverName: 'composio-gcal',
      remoteCalendarId: 'team@group.calendar.google.com',
      name: 'Team Calendar'
    })
    expect(harness.projectMap.get('sync.linkedCalendars')).toEqual([
      {
        localCalendarId: 'personal',
        remoteCalendarId: 'primary',
        remoteCalendarName: 'Primary Calendar',
        enabled: true
      },
      {
        localCalendarId: 'remote_team_calendar',
        remoteCalendarId: 'team@group.calendar.google.com',
        remoteCalendarName: 'Team Calendar',
        enabled: true
      }
    ])
  })

  it('warns in SyncStatusPopover and SettingsApp when sync is enabled with zero linked calendars, and allows enabling saved disabled links', async () => {
    const { default: mountWorkspace } = await import('../src/renderer/index')
    const { default: mountSettings } = await import('../src/renderer/settings')

    const unlinkedStatus: CalendarSyncStatusSnapshot = {
      ...DEFAULT_SYNC_STATUS,
      state: 'idle',
      enabled: true,
      serverName: 'composio',
      linkedCalendarCount: 0,
      lastSyncedAt: null
    }

    const wsHarness = createMockWorkspaceContext({
      rpcImpl: (method) => {
        if (method === 'calendar.getSnapshot') {
          return makeSnapshot({ syncStatus: unlinkedStatus })
        }
        if (method === 'calendar.setActiveContext') return null
        return null
      }
    })

    await act(async () => {
      cleanup = mountWorkspace(container, wsHarness.ctx)
      await flushMicrotasks()
    })

    const syncTrigger = container.querySelector<HTMLButtonElement>('button[aria-label^="Sync status:"]')
    expect(syncTrigger?.getAttribute('aria-label')).toContain('Not linked')

    await act(async () => {
      syncTrigger!.click()
      await flushMicrotasks()
    })

    const popover = document.body.querySelector('.cal-popover')!
    expect(popover.textContent).toContain('Not linked')
    expect(popover.textContent).not.toContain('Synced')
    expect(popover.textContent?.toLowerCase()).toContain('no calendars linked')
    const popoverSyncNow = findButtonByText(popover, 'Sync Now')
    expect(popoverSyncNow?.disabled).toBe(true)

    act(() => {
      cleanup?.()
      cleanup = null
    })

    // Settings tab with sync enabled and a saved disabled link -> warns & offers Link button to enable it
    const settingsHarness = createMockSettingsContext({
      projectPath: '/tmp/test-project',
      projectTrusted: true,
      project: {
        'sync.enabled': true,
        'sync.mcp.serverName': 'composio',
        'sync.linkedCalendars': [
          {
            localCalendarId: 'personal',
            remoteCalendarId: 'primary',
            remoteCalendarName: 'Primary',
            enabled: false
          }
        ]
      },
      rpcImpl: (method) => {
        if (method === 'calendar.listMcpServers') return []
        if (method === 'calendar.getSyncStatus') return unlinkedStatus
        if (method === 'calendar.getSyncLogs') return []
        if (method === 'calendar.getSnapshot') return makeSnapshot()
        return null
      }
    })

    await act(async () => {
      cleanup = mountSettings(container, settingsHarness.ctx)
      await flushMicrotasks()
    })

    expect(container.textContent).toContain('No calendars linked')
    const settingsSyncNow = findButtonByText(container, 'Sync Now')
    expect(settingsSyncNow?.disabled).toBe(true)

    const savedRow = container.querySelector('.cal-link-row')!
    const enableBtn = findButtonByText(savedRow, 'Link')
    expect(enableBtn).toBeDefined()

    await act(async () => {
      enableBtn!.click()
      await flushMicrotasks()
    })

    expect(settingsHarness.projectMap.get('sync.linkedCalendars')).toEqual([
      {
        localCalendarId: 'personal',
        remoteCalendarId: 'primary',
        remoteCalendarName: 'Primary',
        enabled: true
      }
    ])
  })
})

describe('piframe-calendar stylesheet rules', () => {
  it('aligns and spaces the sync status dot inside Button .pf-btn-label without clipping', async () => {
    const { default: mountWorkspace } = await import('../src/renderer/index')
    const errorStatus: CalendarSyncStatusSnapshot = {
      ...DEFAULT_SYNC_STATUS,
      state: 'error',
      enabled: true,
      serverName: 'google-calendar',
      lastError: 'Connection failed'
    }

    const harness = createMockWorkspaceContext({
      rpcImpl: (method) => {
        if (method === 'calendar.getSnapshot') return makeSnapshot({ syncStatus: errorStatus })
        if (method === 'calendar.setActiveContext') return null
        if (method === 'calendar.getSyncStatus') return errorStatus
        return null
      }
    })

    await act(async () => {
      cleanup = mountWorkspace(container, harness.ctx)
      await flushMicrotasks()
    })

    const syncBtn = container.querySelector('.cal-sync-trigger') as HTMLButtonElement | null
    expect(syncBtn).not.toBeNull()
    const labelWrap = syncBtn?.querySelector('.pf-btn-label')
    expect(labelWrap).not.toBeNull()
    expect(labelWrap?.querySelector('.pf-status-dot.pf-status-dot--err')).not.toBeNull()

    const cssPath = path.resolve(import.meta.dirname, '../src/renderer/styles.css')
    const css = fs.readFileSync(cssPath, 'utf8')
    const labelBlock = /\.cal-sync-trigger\s+\.pf-btn-label\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(labelBlock).toContain('display: inline-flex')
    expect(labelBlock).toContain('align-items: center')
    expect(labelBlock).toMatch(/gap:\s*\d+px/)
    expect(labelBlock).toContain('overflow: visible')
  })

  it('enforces unified glass-shell tokens, zero opaque var(--card) slabs, bordered filled buttons, padding-box clip, and :where() resets', () => {
    const cssPath = path.resolve(import.meta.dirname, '../src/renderer/styles.css')
    const css = fs.readFileSync(cssPath, 'utf8')
    expect(css).toContain('--pane-heading-height')
    expect(css).toContain('--glass-card-bg')
    expect(css).toContain('--glass-card-border')
    expect(css).toContain('--sheet-bg')
    expect(css).toContain('--sheet-surface')
    expect(css).not.toMatch(/background:\s*var\(--card\)/)
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(css).toMatch(/border:\s*1px solid var\(--border\)/)
    expect(css).toContain('background-clip: padding-box')
    expect(css).toMatch(/:where\(/)
    expect(css).not.toMatch(/font-weight:\s*550/)
  })
})
