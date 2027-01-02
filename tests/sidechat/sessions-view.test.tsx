// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  PiSessionSearchMatch,
  PiSessionSummary,
  PiStreamEvent
} from '../../src/shared/types'
import SessionsView from '../../src/renderer/sidechat/SessionsView'
import SideChatPanel from '../../src/renderer/sidechat/SideChatPanel'
import {
  formatSessionRelativeTime,
  groupSessionsByDate
} from '../../src/renderer/sidechat/sessionListUtils'
import { usePiChat, type PiChatState } from '../../src/renderer/sidechat/usePiChat'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const MINUTE_MS = 60_000
const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000

function makeSession(overrides: Partial<PiSessionSummary> = {}): PiSessionSummary {
  return {
    id: 'session-1',
    sessionFile: '/tmp/session-1.jsonl',
    title: 'Test chat',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    lastUserMessageAt: 1_700_000_000_000,
    messageCount: 2,
    provider: 'anthropic',
    modelId: 'claude-sonnet-4-5',
    thinkingLevel: 'medium',
    status: 'idle',
    ...overrides
  }
}

function makeChatState(overrides: Partial<PiChatState> = {}): PiChatState {
  const sessions = overrides.sessions ?? [makeSession()]
  const activeSession =
    overrides.activeSession !== undefined ? overrides.activeSession : sessions[0] ?? null
  const activeId = overrides.activeId !== undefined ? overrides.activeId : activeSession?.id ?? null
  const busy = overrides.busy ?? new Set<string>()
  return {
    piEnvironment: {
      agentDir: '/tmp/.pi/agent',
      sdkVersion: '1.10.0',
      trust: { state: 'not_needed', detectedPaths: [] },
      loadedExtensionCount: 0,
      loadedSkillCount: 0,
      loadedPromptCount: 0,
      diagnostics: []
    },
    liveState: null,
    sessions,
    activeId,
    activeSession,
    messages: [],
    queuedSteering: [],
    queuedFollowUp: [],
    streamingText: null,
    streamingThinking: null,
    liveTools: [],
    pendingExtensionDialog: null,
    pendingChatBlockRequest: null,
    extensionNotifications: [],
    extensionStatuses: {},
    extensionWidgets: {},
    extensionCommands: [],
    busy,
    streaming: overrides.streaming ?? (activeId !== null && busy.has(activeId)),
    models: [
      {
        provider: 'anthropic',
        id: 'claude-sonnet-4-5',
        name: 'Claude Sonnet 4.5',
        reasoning: true,
        input: ['text'],
        contextWindow: 200000,
        maxTokens: 8192,
        available: true
      }
    ],
    loading: false,
    error: null,
    voiceProviders: [],
    openSession: vi.fn(),
    startNew: vi.fn(),
    ensureMaterialized: vi.fn(async () => activeSession ?? makeSession()),
    syncSessionMessages: vi.fn(),
    renameSession: vi.fn(async () => undefined),
    deleteSession: vi.fn(async () => undefined),
    send: vi.fn(async () => true),
    abort: vi.fn(async () => undefined),
    removeQueuedFollowUp: vi.fn(async () => null),
    promoteQueuedFollowUp: vi.fn(async () => false),
    respondExtensionDialog: vi.fn(async () => true),
    respondChatBlockRequest: vi.fn(async () => true),
    dismissExtensionNotification: vi.fn(),
    setModel: vi.fn(async () => undefined),
    setThinkingLevel: vi.fn(async () => undefined),
    reloadResources: vi.fn(async () => undefined),
    setProjectTrust: vi.fn(async () => undefined),
    refreshSessions: vi.fn(async () => sessions),
    searchSessions: vi.fn(async () => []),
    setViewedSession: vi.fn(async () => undefined),
    refreshCatalog: vi.fn(async () => undefined),
    clearError: vi.fn(),
    ...overrides
  }
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('sessionListUtils', () => {
  it('formats relative time under 1 month and exact date at or over 1 month', () => {
    const now = new Date(2026, 4, 15, 14, 30, 0).getTime()

    expect(formatSessionRelativeTime(now - 10_000, now).short).toBe('Just now')
    expect(formatSessionRelativeTime(now - 59_999, now).short).toBe('Just now')
    expect(formatSessionRelativeTime(now - MINUTE_MS, now).short).toBe('1m ago')
    expect(formatSessionRelativeTime(now - 42 * MINUTE_MS, now).short).toBe('42m ago')
    expect(formatSessionRelativeTime(now - HOUR_MS, now).short).toBe('1h ago')
    expect(formatSessionRelativeTime(now - 11 * HOUR_MS, now).short).toBe('11h ago')
    expect(formatSessionRelativeTime(now - DAY_MS, now).short).toBe('1d ago')
    expect(formatSessionRelativeTime(now - 29 * DAY_MS, now).short).toBe('29d ago')

    const oldTs = new Date(2026, 0, 10, 9, 0, 0).getTime()
    const formatted = formatSessionRelativeTime(oldTs, now)
    expect(formatted.short).not.toContain('ago')
    expect(formatted.short).not.toBe('Just now')
    expect(formatted.short).toContain('2026')
    expect(formatted.full).toBeTruthy()

    expect(formatSessionRelativeTime(null, now)).toEqual({ short: '', full: '' })
  })

  it('orders sessions by lastUserMessageAt descending and groups into Today, This week, This month, Earlier', () => {
    const now = new Date(2026, 4, 15, 14, 0, 0).getTime()
    const todayRecent = makeSession({
      id: 'today-recent',
      title: 'Today recent',
      createdAt: now - 10 * DAY_MS,
      updatedAt: now - 20 * DAY_MS,
      lastUserMessageAt: now - 30_000
    })
    const todayEmpty = makeSession({
      id: 'today-empty',
      title: 'Today empty',
      createdAt: now - 5 * MINUTE_MS,
      updatedAt: now - 5 * MINUTE_MS,
      lastUserMessageAt: null
    })
    const thisWeek = makeSession({
      id: 'this-week',
      title: 'Three days ago',
      createdAt: now - 3 * DAY_MS,
      updatedAt: now, // updatedAt should NOT override lastUserMessageAt
      lastUserMessageAt: now - 3 * DAY_MS
    })
    const thisMonth = makeSession({
      id: 'this-month',
      title: 'Two weeks ago',
      createdAt: now - 14 * DAY_MS,
      updatedAt: now - 14 * DAY_MS,
      lastUserMessageAt: now - 14 * DAY_MS
    })
    const earlier = makeSession({
      id: 'earlier',
      title: 'Long ago',
      createdAt: now - 60 * DAY_MS,
      updatedAt: now - 60 * DAY_MS,
      lastUserMessageAt: now - 60 * DAY_MS
    })

    const groups = groupSessionsByDate(
      [earlier, thisMonth, todayEmpty, thisWeek, todayRecent],
      now
    )

    expect(groups.map((g) => g.label)).toEqual(['Today', 'This week', 'This month', 'Earlier'])
    expect(groups[0]!.sessions.map((s) => s.id)).toEqual(['today-recent', 'today-empty'])
    expect(groups[1]!.sessions.map((s) => s.id)).toEqual(['this-week'])
    expect(groups[2]!.sessions.map((s) => s.id)).toEqual(['this-month'])
    expect(groups[3]!.sessions.map((s) => s.id)).toEqual(['earlier'])

    // Empty date buckets are omitted.
    const onlyEarlier = groupSessionsByDate([earlier], now)
    expect(onlyEarlier.map((g) => g.label)).toEqual(['Earlier'])
  })
})

describe('SideChatPanel sessions view and navigation', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      }
    )
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('renders back arrow, active chat title, and new session button with no tabs or history UI', () => {
    const session = makeSession({ id: 'session-1', title: 'Quarterly roadmap discussion' })
    const chat = makeChatState({ sessions: [session], activeId: session.id, activeSession: session })

    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
          visible={true}
          width={380}
          textScale={1}
          chat={chat}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    expect(container.querySelector('.sidechat-history-toggle')).toBeNull()
    expect(container.querySelector('.sidechat-history')).toBeNull()
    expect(container.querySelector('.sidechat-tabs')).toBeNull()
    expect(container.querySelector('.sidechat-tab')).toBeNull()
    expect(container.querySelector('.sidechat-tab-close')).toBeNull()

    const header = container.querySelector('.sidechat-header')
    expect(header).not.toBeNull()
    const children = Array.from(header!.children)
    expect(children).toHaveLength(4)

    const backBtn = children[0] as HTMLButtonElement
    const titleEl = children[1] as HTMLSpanElement
    const newBtn = children[2] as HTMLButtonElement
    const moreBtn = children[3] as HTMLButtonElement

    expect(backBtn.classList.contains('sidechat-back')).toBe(true)
    expect(backBtn.getAttribute('aria-label')).toBe('All sessions')
    expect(titleEl.classList.contains('sidechat-title')).toBe(true)
    expect(titleEl.textContent).toBe('Quarterly roadmap discussion')
    expect(titleEl.getAttribute('title')).toBe('Quarterly roadmap discussion')
    expect(newBtn.classList.contains('sidechat-new')).toBe(true)
    expect(newBtn.getAttribute('aria-label')).toBe('Start new chat session')
    expect(moreBtn.classList.contains('sidechat-more')).toBe(true)
    expect(moreBtn.getAttribute('aria-label')).toBe('Session controls & stats')
    expect(chat.setViewedSession).toHaveBeenCalledWith('session-1')

    // Clicking "⋮" opens the session controls & stats popover and clicking again closes it.
    expect(document.querySelector('.sidechat-session-popover')).toBeNull()
    act(() => {
      moreBtn.click()
    })
    const popover = document.querySelector('.sidechat-session-popover')
    expect(popover).not.toBeNull()
    expect(popover!.textContent).toContain('Session Controls')
    expect(popover!.textContent).toContain('Session Stats')
    act(() => {
      moreBtn.click()
    })
    expect(document.querySelector('.sidechat-session-popover')).toBeNull()

    // Clicking "+" starts a new chat directly from the header.
    act(() => {
      newBtn.click()
    })
    expect(chat.startNew).toHaveBeenCalledTimes(1)

    // Clicking back opens Sessions view, refreshes sessions, and clears viewed session.
    act(() => {
      backBtn.click()
    })

    expect(container.querySelector('.sidechat-sessions')).not.toBeNull()
    expect(container.querySelector('.sidechat-header')).toBeNull()
    expect(chat.refreshSessions).toHaveBeenCalledTimes(1)
    expect(chat.setViewedSession).toHaveBeenLastCalledWith(null)
  })

  it('renders date groups, status indicators, relative times, and no inline edit/delete buttons', () => {
    const now = Date.now()
    const sessions: PiSessionSummary[] = [
      makeSession({
        id: 's-working',
        title: 'Working session',
        lastUserMessageAt: now - 15_000,
        status: 'working'
      }),
      makeSession({
        id: 's-awaiting',
        title: 'Needs input',
        lastUserMessageAt: now - 5 * MINUTE_MS,
        status: 'awaiting_input'
      }),
      makeSession({
        id: 's-idle-recent',
        title: 'Recent idle',
        lastUserMessageAt: now - 10 * MINUTE_MS,
        status: 'idle'
      }),
      makeSession({
        id: 's-unread',
        title: 'Unread reply',
        lastUserMessageAt: now - 2 * DAY_MS,
        status: 'unread'
      }),
      makeSession({
        id: 's-idle-old',
        title: 'Old archive',
        lastUserMessageAt: now - 45 * DAY_MS,
        status: 'idle'
      })
    ]
    const chat = makeChatState({ sessions, activeId: 's-working', activeSession: sessions[0]! })

    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
          visible={true}
          width={380}
          textScale={1}
          chat={chat}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    act(() => {
      ;(container.querySelector('.sidechat-back') as HTMLButtonElement).click()
    })

    const groupTitles = Array.from(
      container.querySelectorAll('.sidechat-sessions-group-title')
    ).map((el) => el.textContent)
    expect(groupTitles).toEqual(['Today', 'This week', 'Earlier'])

    const rows = Array.from(container.querySelectorAll('.sidechat-session-row'))
    expect(rows).toHaveLength(5)

    // No session row is highlighted as active/last-opened.
    expect(container.querySelectorAll('.sidechat-session-row.active')).toHaveLength(0)
    expect(container.querySelectorAll('.sidechat-session-row[aria-current]')).toHaveLength(0)

    // No inline edit/delete buttons and no leading status slot preceding the title.
    expect(container.querySelectorAll('.sidechat-session-row button')).toHaveLength(0)
    expect(container.querySelector('.sidechat-session-status-slot')).toBeNull()
    for (const row of rows) {
      const top = row.firstElementChild
      expect(top?.classList.contains('sidechat-session-top')).toBe(true)
      expect(top?.firstElementChild?.classList.contains('sidechat-session-title')).toBe(true)
    }

    // Row 0: working loader on the right replaces time/date
    expect(rows[0]!.querySelector('.sidechat-session-title')?.textContent).toBe('Working session')
    expect(rows[0]!.querySelector('.sidechat-session-spinner')).not.toBeNull()
    expect(rows[0]!.querySelector('[aria-label="Working"]')).not.toBeNull()
    expect(rows[0]!.querySelector('.sidechat-session-time')).toBeNull()
    expect(rows[0]!.querySelector('.sidechat-session-top')?.lastElementChild?.querySelector('.sidechat-session-spinner')).not.toBeNull()

    // Row 1: awaiting input on the right replaces time/date
    expect(rows[1]!.querySelector('.sidechat-session-dot.awaiting')).not.toBeNull()
    expect(rows[1]!.querySelector('[aria-label="Awaiting user input"]')).not.toBeNull()
    expect(rows[1]!.querySelector('.sidechat-session-time')).toBeNull()

    // Row 2: recent idle -> relative time on the right, no status indicator
    expect(rows[2]!.querySelector('.sidechat-session-status')).toBeNull()
    expect(rows[2]!.querySelector('.sidechat-session-time')?.textContent).toBe('10m ago')

    // Row 3: unread on the right replaces time/date
    expect(rows[3]!.querySelector('.sidechat-session-dot.unread')).not.toBeNull()
    expect(rows[3]!.querySelector('[aria-label="Unread"]')).not.toBeNull()
    expect(rows[3]!.querySelector('.sidechat-session-time')).toBeNull()

    // Row 4: old idle -> exact date on the right, no status indicator
    expect(rows[4]!.querySelector('.sidechat-session-status')).toBeNull()
    const exactDate = rows[4]!.querySelector('.sidechat-session-time')?.textContent ?? ''
    expect(exactDate).not.toContain('ago')
    expect(exactDate).not.toBe('Just now')

    // Clicking a session opens it and returns to Chat view.
    act(() => {
      ;(rows[3] as HTMLButtonElement).click()
    })
    expect(chat.openSession).toHaveBeenCalledWith('s-unread')
    expect(container.querySelector('.sidechat-sessions')).toBeNull()
    expect(container.querySelector('.sidechat-header')).not.toBeNull()
  })

  it('supports right-click context menu for inline Rename and confirmed Delete', async () => {
    const now = Date.now()
    const session = makeSession({
      id: 's-1',
      title: 'Original title',
      lastUserMessageAt: now - 10_000,
      status: 'idle'
    })
    const chat = makeChatState({ sessions: [session], activeId: session.id, activeSession: session })

    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
          visible={true}
          width={380}
          textScale={1}
          chat={chat}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    act(() => {
      ;(container.querySelector('.sidechat-back') as HTMLButtonElement).click()
    })

    const row = container.querySelector('.sidechat-session-row') as HTMLButtonElement
    act(() => {
      row.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 140 })
      )
    })

    const menuItems = Array.from(document.body.querySelectorAll('[role="menuitem"]'))
    expect(menuItems.map((el) => el.textContent?.trim())).toEqual(['Rename', 'Delete'])

    // Rename flow
    act(() => {
      ;(menuItems[0] as HTMLButtonElement).click()
    })

    const renameInput = container.querySelector(
      'input.sidechat-session-rename-input'
    ) as HTMLInputElement | null
    expect(renameInput).not.toBeNull()
    expect(renameInput?.value).toBe('Original title')

    await act(async () => {
      setInputValue(renameInput!, 'Renamed chat')
      renameInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(chat.renameSession).toHaveBeenCalledTimes(1)
    expect(chat.renameSession).toHaveBeenCalledWith('s-1', 'Renamed chat')

    // Re-open context menu and choose Delete -> opens ConfirmDialog -> confirms delete.
    const rowAfter = container.querySelector('.sidechat-session-row') as HTMLButtonElement
    act(() => {
      rowAfter.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 140 })
      )
    })

    const deleteItem = Array.from(document.body.querySelectorAll('[role="menuitem"]')).find(
      (el) => el.textContent?.trim() === 'Delete'
    ) as HTMLButtonElement
    act(() => {
      deleteItem.click()
    })

    const confirmBtn = document.body.querySelector('.dialog-confirm') as HTMLButtonElement | null
    expect(confirmBtn).not.toBeNull()
    act(() => {
      confirmBtn!.click()
    })

    expect(chat.deleteSession).toHaveBeenCalledWith('s-1')
    // User stays in Sessions view after deleting from Sessions view.
    expect(container.querySelector('.sidechat-sessions')).not.toBeNull()
  })

  it('searches session titles and contents via backend searchSessions and renders snippets', async () => {
    vi.useFakeTimers()
    const now = Date.now()
    const s1 = makeSession({
      id: 's-1',
      title: 'Project plan',
      lastUserMessageAt: now - 60_000
    })
    const s2 = makeSession({
      id: 's-2',
      title: 'Random notes',
      lastUserMessageAt: now - 120_000
    })
    const searchSessions = vi.fn(async (query: string): Promise<PiSessionSearchMatch[]> => {
      if (query === 'quantum') {
        return [{ sessionId: 's-2', matchedIn: 'content', snippet: '…explaining quantum tunneling in detail…' }]
      }
      return []
    })
    const chat = makeChatState({
      sessions: [s1, s2],
      activeId: s1.id,
      activeSession: s1,
      searchSessions
    })

    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
          visible={true}
          width={380}
          textScale={1}
          chat={chat}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    act(() => {
      ;(container.querySelector('.sidechat-back') as HTMLButtonElement).click()
    })

    const searchInput = container.querySelector(
      'input[aria-label="Search sessions"]'
    ) as HTMLInputElement
    expect(searchInput).not.toBeNull()

    act(() => {
      setInputValue(searchInput, 'quantum')
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })

    expect(searchSessions).toHaveBeenCalledWith('quantum')
    const rows = container.querySelectorAll('.sidechat-session-row')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.querySelector('.sidechat-session-title')?.textContent).toBe('Random notes')
    expect(rows[0]!.querySelector('.sidechat-session-snippet')?.textContent).toContain(
      'quantum tunneling'
    )

    // Non-matching query displays empty search state.
    act(() => {
      setInputValue(searchInput, 'nonexistent-xyz')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(container.querySelectorAll('.sidechat-session-row')).toHaveLength(0)
    expect(container.querySelector('.sidechat-sessions-empty')?.textContent).toContain(
      'nonexistent-xyz'
    )

    // Clear button restores full session list.
    const clearBtn = container.querySelector(
      'button[aria-label="Clear search"]'
    ) as HTMLButtonElement
    act(() => {
      clearBtn.click()
    })
    expect(container.querySelectorAll('.sidechat-session-row')).toHaveLength(2)

    // Escape clears a non-empty query first, then a second Escape exits back to Chat view.
    act(() => {
      setInputValue(searchInput, 'abc')
    })
    act(() => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(searchInput.value).toBe('')
    expect(container.querySelector('.sidechat-sessions')).not.toBeNull()

    act(() => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(container.querySelector('.sidechat-sessions')).toBeNull()
    expect(container.querySelector('.sidechat-header')).not.toBeNull()
  })

  it('re-runs active search on live title/message updates without re-searching on status-only changes', async () => {
    vi.useFakeTimers()
    const now = Date.now()
    const s1 = makeSession({
      id: 's-1',
      title: 'Draft title',
      messageCount: 1,
      lastUserMessageAt: now - 60_000,
      status: 'working'
    })
    let matches: PiSessionSearchMatch[] = []
    const searchSessions = vi.fn(async () => matches)

    const renderPanel = (sessions: PiSessionSummary[]): void => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
          visible={true}
          width={380}
          textScale={1}
          chat={makeChatState({
            sessions,
            activeId: sessions[0]?.id ?? null,
            activeSession: sessions[0] ?? null,
            searchSessions
          })}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    }

    act(() => {
      renderPanel([s1])
    })
    act(() => {
      ;(container.querySelector('.sidechat-back') as HTMLButtonElement).click()
    })

    const searchInput = container.querySelector(
      'input[aria-label="Search sessions"]'
    ) as HTMLInputElement
    act(() => {
      setInputValue(searchInput, 'architecture')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(searchSessions).toHaveBeenCalledTimes(1)
    expect(container.querySelectorAll('.sidechat-session-row')).toHaveLength(0)

    // Status-only transition does NOT trigger a redundant search.
    act(() => {
      renderPanel([{ ...s1, status: 'unread' }])
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(searchSessions).toHaveBeenCalledTimes(1)

    // Background auto-title or new message updates searchable fields -> re-runs active search.
    matches = [{ sessionId: 's-1', matchedIn: 'title' }]
    act(() => {
      renderPanel([{ ...s1, title: 'Architecture notes', messageCount: 2, status: 'unread' }])
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(searchSessions).toHaveBeenCalledTimes(2)
    expect(container.querySelectorAll('.sidechat-session-row')).toHaveLength(1)
    expect(container.querySelector('.sidechat-session-title')?.textContent).toBe(
      'Architecture notes'
    )
  })

  it('animates a session title when it updates live while Sessions view is open', () => {
    vi.useFakeTimers()
    const now = Date.now()
    const initial = makeSession({
      id: 's-live',
      title: 'can you create a new sheet, look up tesla…',
      lastUserMessageAt: now - 5_000,
      status: 'unread'
    })

    const renderPanel = (sessions: PiSessionSummary[]): void => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
          visible={true}
          width={380}
          textScale={1}
          chat={makeChatState({
            sessions,
            activeId: sessions[0]?.id ?? null,
            activeSession: sessions[0] ?? null
          })}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    }

    act(() => {
      renderPanel([initial])
    })
    act(() => {
      ;(container.querySelector('.sidechat-back') as HTMLButtonElement).click()
    })

    // Initial mount must NOT animate.
    let row = container.querySelector('.sidechat-session-row') as HTMLButtonElement
    let titleEl = row.querySelector('.sidechat-session-title') as HTMLSpanElement
    expect(row.classList.contains('title-updated')).toBe(false)
    expect(titleEl.classList.contains('is-updating')).toBe(false)
    expect(titleEl.textContent).toBe('can you create a new sheet, look up tesla…')

    // Live title update arrives while Sessions view is open -> animates smoothly with outgoing snapshot & pure textContent.
    act(() => {
      renderPanel([{ ...initial, title: 'Tesla Stock Research Sheet' }])
    })
    row = container.querySelector('.sidechat-session-row') as HTMLButtonElement
    titleEl = row.querySelector('.sidechat-session-title') as HTMLSpanElement
    expect(row.classList.contains('title-updated')).toBe(true)
    expect(titleEl.classList.contains('is-updating')).toBe(true)
    expect(titleEl.getAttribute('data-outgoing-title')).toBe(
      'can you create a new sheet, look up tesla…'
    )
    expect(titleEl.textContent).toBe('Tesla Stock Research Sheet')
    expect(titleEl.querySelector('.sidechat-session-title-incoming')?.textContent).toBe(
      'Tesla Stock Research Sheet'
    )

    // After the transition completes, animation state is cleaned up.
    act(() => {
      vi.advanceTimersByTime(700)
    })
    expect(row.classList.contains('title-updated')).toBe(false)
    expect(titleEl.classList.contains('is-updating')).toBe(false)
    expect(titleEl.getAttribute('data-outgoing-title')).toBeNull()
    expect(titleEl.textContent).toBe('Tesla Stock Research Sheet')
  })

  it('supports starting a new session, empty state, rename cancel via Escape, and quote returning to Chat view', () => {
    const chat = makeChatState({ sessions: [], activeId: 'draft:1', activeSession: null })

    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
          visible={true}
          width={380}
          textScale={1}
          chat={chat}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    act(() => {
      ;(container.querySelector('.sidechat-back') as HTMLButtonElement).click()
    })

    expect(container.querySelector('.sidechat-sessions-empty')?.textContent).toContain(
      'No sessions yet.'
    )

    // Clicking header "+" button starts a new session and exits to Chat view.
    act(() => {
      ;(container.querySelector('.sidechat-sessions-new') as HTMLButtonElement).click()
    })
    expect(chat.startNew).toHaveBeenCalledTimes(1)
    expect(container.querySelector('.sidechat-sessions')).toBeNull()

    // Go back to Sessions view with one session, cancel rename with Escape, then receive a quote.
    const session = makeSession({ id: 's-1', title: 'Keep me' })
    const populatedChat = makeChatState({
      sessions: [session],
      activeId: session.id,
      activeSession: session
    })

    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
          visible={true}
          width={380}
          textScale={1}
          chat={populatedChat}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    act(() => {
      ;(container.querySelector('.sidechat-back') as HTMLButtonElement).click()
    })

    const row = container.querySelector('.sidechat-session-row') as HTMLButtonElement
    act(() => {
      row.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 80 })
      )
    })
    const renameItem = Array.from(document.body.querySelectorAll('[role="menuitem"]')).find(
      (el) => el.textContent?.trim() === 'Rename'
    ) as HTMLButtonElement
    act(() => {
      renameItem.click()
    })
    const renameInput = container.querySelector(
      'input.sidechat-session-rename-input'
    ) as HTMLInputElement
    act(() => {
      setInputValue(renameInput, 'Discarded title')
      renameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(populatedChat.renameSession).not.toHaveBeenCalled()
    expect(container.querySelector('input.sidechat-session-rename-input')).toBeNull()

    // Receiving a quote from "Ask about this" returns to Chat view automatically.
    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
          visible={true}
          width={380}
          textScale={1}
          chat={populatedChat}
          quote={{ text: 'Quoted passage', source: 'editor' }}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })
    expect(container.querySelector('.sidechat-sessions')).toBeNull()
    expect(container.querySelector('.sidechat-header')).not.toBeNull()
  })
})

describe('usePiChat session status and viewed sync', () => {
  let container: HTMLDivElement
  let root: Root
  let listeners: Set<(event: PiStreamEvent) => void>
  let setViewedSessionMock: ReturnType<typeof vi.fn>
  let sendMessageMock: ReturnType<typeof vi.fn>
  let listSessionsMock: ReturnType<typeof vi.fn>
  let createSessionMock: ReturnType<typeof vi.fn>
  let currentSessions: PiSessionSummary[]
  let latestChat: PiChatState | null = null

  function Harness(): null {
    latestChat = usePiChat('/tmp/project', true)
    return null
  }

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    listeners = new Set()
    latestChat = null
    setViewedSessionMock = vi.fn(async () => undefined)
    sendMessageMock = vi.fn(async () => undefined)

    const s1 = makeSession({ id: 's-1', title: 'First', lastUserMessageAt: 2000, status: 'unread' })
    const s2 = makeSession({ id: 's-2', title: 'Second', lastUserMessageAt: 1000, status: 'idle' })
    currentSessions = [s1, s2]
    listSessionsMock = vi.fn(async () => [...currentSessions])
    createSessionMock = vi.fn(async () =>
      makeSession({ id: 's-new', title: 'New chat', lastUserMessageAt: null, status: 'idle' })
    )

    Object.defineProperty(window, 'piframe', {
      configurable: true,
      value: {
        pi: {
          getEnvironment: vi.fn(async () => ({
            agentDir: '/tmp/.pi/agent',
            sdkVersion: '1.10.0',
            trust: { state: 'not_needed', detectedPaths: [] },
            loadedExtensionCount: 0,
            loadedSkillCount: 0,
            loadedPromptCount: 0,
            diagnostics: []
          })),
          getLiveState: vi.fn(async () => null),
          getPendingExtensionDialog: vi.fn(async () => null),
          getPendingChatBlockRequest: vi.fn(async () => null),
          listCommands: vi.fn(async () => []),
          listSessions: listSessionsMock,
          createSession: createSessionMock,
          getSessionMessages: vi.fn(async () => []),
          deleteSession: vi.fn(async (id: string) => {
            currentSessions = currentSessions.filter((s) => s.id !== id)
          }),
          renameSession: vi.fn(async () => s1),
          searchSessions: vi.fn(async () => []),
          setViewedSession: setViewedSessionMock,
          sendMessage: sendMessageMock,
          abort: vi.fn(async () => undefined),
          listModels: vi.fn(async () => []),
          setModel: vi.fn(async () => s1),
          setThinkingLevel: vi.fn(async () => s1),
          onEvent: (handler: (event: PiStreamEvent) => void) => {
            listeners.add(handler)
            return () => {
              listeners.delete(handler)
            }
          }
        }
      }
    })
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    localStorage.clear()
  })

  it('ignores disk-only updates and stale loads, even when the local branch has the same length', async () => {
    const getMessages = vi.mocked(window.piframe.pi.getSessionMessages)
    const message = { id: 'm1', role: 'user' as const, text: 'first', timestamp: 1 }
    getMessages.mockResolvedValue([message])
    await act(async () => { root.render(<Harness />) })
    await act(async () => latestChat!.openSession('s-1'))
    expect(latestChat!.messages[0]?.text).toBe('first')
    getMessages.mockClear()
    const emit = (event: PiStreamEvent) => listeners.forEach(fn => fn(event))
    await act(async () => emit({ type: 'session_updated', sessionId: 's-1',
      session: { ...currentSessions[0]!, messageCount: 19 } }))
    expect(getMessages).not.toHaveBeenCalled()
    let finish!: () => void
    getMessages.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve([message])
    })).mockResolvedValue([{ ...message, text: 'latest' }])
    const changed = { type: 'transcript_changed' as const, sessionId: 's-1' }
    await act(async () => emit(changed))
    await act(async () => emit(changed))
    await act(async () => finish())
    expect(latestChat!.messages.map(m => m.text)).toEqual(['latest'])
    sendMessageMock.mockRejectedValueOnce(new Error('Could not send'))
    await act(async () => { expect(await latestChat!.send('retry')).toBe(false) })
    expect(latestChat!.messages.map(m => m.text)).toEqual(['latest'])
  })

  it('clears unread optimistically on setViewedSession and reorders on session_updated', async () => {
    await act(async () => {
      root.render(<Harness />)
    })

    expect(latestChat?.sessions[0]?.status).toBe('unread')

    await act(async () => {
      await latestChat!.setViewedSession('s-1')
    })
    expect(setViewedSessionMock).toHaveBeenCalledWith('s-1')
    expect(latestChat?.sessions.find((s) => s.id === 's-1')?.status).toBe('idle')

    // Background session gets a new user message and becomes working -> moves to top & sets busy.
    act(() => {
      for (const fn of listeners) {
        fn({
          sessionId: 's-2',
          type: 'session_updated',
          session: makeSession({
            id: 's-2',
            title: 'Second',
            lastUserMessageAt: 5000,
            status: 'working'
          })
        })
      }
    })

    expect(latestChat?.sessions[0]?.id).toBe('s-2')
    expect(latestChat?.sessions[0]?.status).toBe('working')
    expect(latestChat?.busy.has('s-2')).toBe(true)
  })

  it('cleans up busy state when deleting a working session and prunes missing IDs on refresh', async () => {
    await act(async () => {
      root.render(<Harness />)
    })

    act(() => {
      for (const fn of listeners) {
        fn({ sessionId: 's-1', type: 'agent_start' })
        fn({ sessionId: 's-1', type: 'text_delta', delta: 'Streaming…' })
      }
    })
    expect(latestChat?.busy.has('s-1')).toBe(true)

    await act(async () => {
      await latestChat!.deleteSession('s-1')
    })

    expect(latestChat?.busy.has('s-1')).toBe(false)
    expect(latestChat?.busy.size).toBe(0)
    // Deleting the active session switches to the next most recent remaining session.
    expect(latestChat?.activeId).toBe('s-2')

    // Deleting the final remaining session starts a fresh draft.
    await act(async () => {
      await latestChat!.deleteSession('s-2')
    })
    expect(latestChat?.activeId?.startsWith('draft:')).toBe(true)
  })

  it('preserves background streaming buffers when switching sessions via openSession', async () => {
    await act(async () => {
      root.render(<Harness />)
    })

    expect(latestChat?.activeId).toBe('s-1')

    act(() => {
      for (const fn of listeners) {
        fn({ sessionId: 's-1', type: 'agent_start' })
        fn({ sessionId: 's-1', type: 'text_delta', delta: 'Partial answer' })
      }
    })

    // Switch away to s-2 while s-1 streams in the background.
    await act(async () => {
      latestChat!.openSession('s-2')
    })
    expect(latestChat?.activeId).toBe('s-2')
    expect(latestChat?.streamingText).toBeNull()
    expect(latestChat?.busy.has('s-1')).toBe(true)

    // More deltas arrive for s-1 in background; switching back restores full buffered text.
    act(() => {
      for (const fn of listeners) {
        fn({ sessionId: 's-1', type: 'text_delta', delta: ' continues.' })
      }
    })
    await act(async () => {
      latestChat!.openSession('s-1')
    })
    expect(latestChat?.activeId).toBe('s-1')
    expect(latestChat?.streamingText).toBe('Partial answer continues.')
  })

  it('calls setViewedSession before sendMessage when materializing a draft session', async () => {
    const callOrder: string[] = []
    setViewedSessionMock.mockImplementation(async (id: string | null) => {
      callOrder.push(`setViewedSession:${id}`)
    })
    sendMessageMock.mockImplementation(async (id: string) => {
      callOrder.push(`sendMessage:${id}`)
    })

    await act(async () => {
      root.render(<Harness />)
    })

    act(() => {
      latestChat!.startNew()
    })
    expect(latestChat?.activeId?.startsWith('draft:')).toBe(true)

    await act(async () => {
      const ok = await latestChat!.send('First prompt from draft')
      expect(ok).toBe(true)
    })

    expect(callOrder).toEqual(['setViewedSession:s-new', 'sendMessage:s-new'])
  })

  it('starts secondary windows on a fresh draft, isolates state_changed, blocks owned sessions, and handles session_deleted', async () => {
    function SecondaryHarness(): null {
      latestChat = usePiChat('/project-test', true, { windowId: 2, isSecondaryWindow: true })
      return null
    }

    await act(async () => {
      root.render(<SecondaryHarness />)
    })

    // Secondary window always starts on a fresh draft chat
    expect(latestChat?.activeId?.startsWith('draft:')).toBe(true)
    expect(latestChat?.currentWindowId).toBe(2)

    // Mark s-1 as owned by window 1
    act(() => {
      for (const fn of listeners) {
        fn({
          sessionId: 's-1',
          type: 'session_updated',
          session: makeSession({ id: 's-1', title: 'Owned by W1', status: 'working', ownerWindowId: 1 })
        })
      }
    })

    // Attempt to open s-1 in window 2 is rejected
    const draftIdBefore = latestChat?.activeId
    act(() => {
      latestChat!.openSession('s-1')
    })
    expect(latestChat?.activeId).toBe(draftIdBefore)

    // state_changed from s-1 does not overwrite window 2's liveState
    const liveBefore = latestChat?.liveState
    act(() => {
      for (const fn of listeners) {
        fn({
          sessionId: 's-1',
          type: 'state_changed',
          state: {
            sessionId: 's-1',
            sessionFile: '/project-test/.piframe/sessions/s-1.jsonl',
            sessionName: 'Owned by W1',
            model: null,
            thinkingLevel: 'max',
            availableThinkingLevels: ['max'],
            isStreaming: true,
            isCompacting: false,
            steeringMode: 'one-at-a-time',
            followUpMode: 'one-at-a-time',
            autoCompactionEnabled: true,
            pendingMessageCount: 0
          }
        })
      }
    })
    expect(latestChat?.liveState).toBe(liveBefore)

    // session_deleted removes s-2 from sessions list
    expect(latestChat?.sessions.some((s) => s.id === 's-2')).toBe(true)
    act(() => {
      for (const fn of listeners) {
        fn({ sessionId: 's-2', type: 'session_deleted' })
      }
    })
    expect(latestChat?.sessions.some((s) => s.id === 's-2')).toBe(false)
  })
})

describe('SessionsView window ownership UI', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  it('grays out sessions owned by another window, blocks click/contextmenu, keeps live status, and shows ownership tooltip', () => {
    const now = Date.now()
    const onSelectSession = vi.fn()
    const onDeleteSession = vi.fn()
    const sessions: PiSessionSummary[] = [
      makeSession({
        id: 's-other-working',
        title: 'Running in Window 1',
        lastUserMessageAt: now - 5_000,
        status: 'working',
        ownerWindowId: 1
      }),
      makeSession({
        id: 's-other-awaiting',
        title: 'Waiting in Window 1',
        lastUserMessageAt: now - 10_000,
        status: 'awaiting_input',
        ownerWindowId: 1
      }),
      makeSession({
        id: 's-mine',
        title: 'Owned by this window',
        lastUserMessageAt: now - 15_000,
        status: 'idle',
        ownerWindowId: 2
      }),
      makeSession({
        id: 's-free',
        title: 'Available session',
        lastUserMessageAt: now - 20_000,
        status: 'idle',
        ownerWindowId: null
      })
    ]

    act(() => {
      root.render(
        <SessionsView
          sessions={sessions}
          currentWindowId={2}
          onSelectSession={onSelectSession}
          onStartNew={vi.fn()}
          onRenameSession={vi.fn(async () => undefined)}
          onDeleteSession={onDeleteSession}
          onSearchSessions={vi.fn(async () => [])}
          onExitToChat={vi.fn()}
        />
      )
    })

    const rows = Array.from(container.querySelectorAll<HTMLButtonElement>('.sidechat-session-row'))
    expect(rows).toHaveLength(4)

    const otherWorking = rows[0]!
    const otherAwaiting = rows[1]!
    const mine = rows[2]!
    const free = rows[3]!

    // Owned-by-other rows are grayed out, non-clickable, and still show live status indicators
    expect(otherWorking.classList.contains('owned-by-other')).toBe(true)
    expect(otherWorking.getAttribute('aria-disabled')).toBe('true')
    expect(otherWorking.querySelector('.sidechat-session-status.working')).not.toBeNull()

    expect(otherAwaiting.classList.contains('owned-by-other')).toBe(true)
    expect(otherAwaiting.getAttribute('aria-disabled')).toBe('true')
    expect(otherAwaiting.querySelector('.sidechat-session-status.awaiting')).not.toBeNull()

    // Clicking or right-clicking an owned-by-other row does nothing
    act(() => {
      otherWorking.click()
      otherWorking.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    })
    expect(onSelectSession).not.toHaveBeenCalled()
    expect(document.body.querySelector('[role="menu"]')).toBeNull()

    // Focusing/hovering the owned row trigger reveals the "Owned by another window" tooltip
    act(() => {
      otherWorking.focus()
    })
    expect(document.body.querySelector('[role="tooltip"]')?.textContent).toBe(
      'Owned by another window'
    )

    // Own session and free session remain clickable
    expect(mine.classList.contains('owned-by-other')).toBe(false)
    expect(free.classList.contains('owned-by-other')).toBe(false)
    act(() => {
      mine.click()
      free.click()
    })
    expect(onSelectSession).toHaveBeenCalledWith('s-mine')
    expect(onSelectSession).toHaveBeenCalledWith('s-free')
  })

  it('highlights activeSessionId and blurs search on Escape without exiting in expandedMode', () => {
    const now = Date.now()
    const onExitToChat = vi.fn()
    const sessions: PiSessionSummary[] = [
      makeSession({ id: 's-1', title: 'First thread', lastUserMessageAt: now - 1_000 }),
      makeSession({ id: 's-2', title: 'Second thread', lastUserMessageAt: now - 2_000 })
    ]

    act(() => {
      root.render(
        <SessionsView
          sessions={sessions}
          activeSessionId="s-2"
          expandedMode={true}
          onSelectSession={vi.fn()}
          onStartNew={vi.fn()}
          onRenameSession={vi.fn().mockResolvedValue(undefined)}
          onDeleteSession={vi.fn()}
          onSearchSessions={vi.fn().mockResolvedValue([])}
          onExitToChat={onExitToChat}
        />
      )
    })

    const rows = Array.from(container.querySelectorAll<HTMLButtonElement>('.sidechat-session-row'))
    const first = rows.find((r) => r.textContent?.includes('First thread'))!
    const second = rows.find((r) => r.textContent?.includes('Second thread'))!
    expect(first.classList.contains('is-active')).toBe(false)
    expect(first.getAttribute('aria-current')).toBeNull()
    expect(second.classList.contains('is-active')).toBe(true)
    expect(second.getAttribute('aria-current')).toBe('true')

    const search = container.querySelector<HTMLInputElement>('input[type="search"]')!
    act(() => {
      search.focus()
    })
    expect(document.activeElement).toBe(search)

    act(() => {
      search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onExitToChat).not.toHaveBeenCalled()
    expect(document.activeElement).not.toBe(search)
  })
})
