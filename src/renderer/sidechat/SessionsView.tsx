import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { JSX, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
import type { PiSessionSearchMatch, PiSessionStatus, PiSessionSummary } from '@shared/types'
import ActionButton, { Icon } from '../components/ActionButton'
import { ContextMenu, type MenuItem } from '../components/Menu'
import Tooltip from '../components/Tooltip'
import {
  formatSessionRelativeTime,
  groupSessionsByDate,
  sessionOrderTimestamp
} from './sessionListUtils'

export interface SessionsViewProps {
  sessions: PiSessionSummary[]
  currentWindowId?: number | null
  activeSessionId?: string | null
  expandedMode?: boolean
  onSelectSession: (id: string) => void
  onStartNew: () => void
  onRenameSession: (id: string, title: string) => Promise<void>
  onDeleteSession: (session: PiSessionSummary) => void
  onSearchSessions: (query: string) => Promise<PiSessionSearchMatch[]>
  onExitToChat: () => void
}

type SearchState =
  | { kind: 'idle' }
  | { kind: 'loading'; query: string; matches: readonly PiSessionSearchMatch[] }
  | { kind: 'results'; query: string; matches: readonly PiSessionSearchMatch[] }
  | { kind: 'error'; query: string; message: string }

interface SessionContextMenuState {
  session: PiSessionSummary
  point: { x: number; y: number }
}

const SEARCH_DEBOUNCE_MS = 150
const RELATIVE_TICK_MS = 30_000
const TITLE_TRANSITION_MS = 640

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

interface SessionRowItemProps {
  session: PiSessionSummary
  nowMs: number
  snippet?: string
  active?: boolean
  ownedByOther?: boolean
  onSelect: (id: string) => void
  onContextMenu: (session: PiSessionSummary, event: ReactMouseEvent<HTMLButtonElement>) => void
  onKeyDown: (session: PiSessionSummary, event: ReactKeyboardEvent<HTMLButtonElement>) => void
}

function SessionRowItem({
  session,
  nowMs,
  snippet,
  active = false,
  ownedByOther = false,
  onSelect,
  onContextMenu,
  onKeyDown
}: SessionRowItemProps): JSX.Element {
  const displayTitle = session.title || 'New chat'
  const [transition, setTransition] = useState<{ key: number; outgoing: string } | null>(null)
  const prevRef = useRef<{ sessionId: string; title: string }>({
    sessionId: session.id,
    title: displayTitle
  })
  const seqRef = useRef(0)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    const prev = prevRef.current
    prevRef.current = { sessionId: session.id, title: displayTitle }
    if (prev.sessionId !== session.id || prev.title === displayTitle) {
      return
    }
    if (prefersReducedMotion()) {
      return
    }
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
    }
    const nextKey = ++seqRef.current
    setTransition({ key: nextKey, outgoing: prev.title })
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      setTransition((current) => (current && current.key === nextKey ? null : current))
    }, TITLE_TRANSITION_MS)
  }, [session.id, displayTitle])

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
      }
    }
  }, [])

  const orderTs = sessionOrderTimestamp(session)
  const time = session.status === 'idle' ? formatSessionRelativeTime(orderTs, nowMs) : null

  const rowButton = (
    <button
      type="button"
      className={`sidechat-session-row${active ? ' is-active' : ''}${transition ? ' title-updated' : ''}${
        ownedByOther ? ' owned-by-other' : ''
      }`}
      aria-current={active ? 'true' : undefined}
      aria-disabled={ownedByOther ? 'true' : undefined}
      tabIndex={ownedByOther ? -1 : undefined}
      onClick={() => {
        if (!ownedByOther) onSelect(session.id)
      }}
      onContextMenu={(event) => {
        if (ownedByOther) {
          event.preventDefault()
          event.stopPropagation()
          return
        }
        onContextMenu(session, event)
      }}
      onKeyDown={(event) => {
        if (ownedByOther) return
        onKeyDown(session, event)
      }}
    >
      <span className="sidechat-session-top">
        <span
          className={`sidechat-session-title${transition ? ' is-updating' : ''}`}
          title={ownedByOther ? undefined : displayTitle}
          data-outgoing-title={transition ? transition.outgoing : undefined}
        >
          {transition ? (
            <span key={transition.key} className="sidechat-session-title-incoming">
              {displayTitle}
            </span>
          ) : (
            displayTitle
          )}
        </span>
        {session.status !== 'idle' ? (
          <SessionStatusIndicator status={session.status} disableTooltip={ownedByOther} />
        ) : (
          time?.short && (
            <time
              className="sidechat-session-time"
              dateTime={new Date(orderTs).toISOString()}
              title={ownedByOther ? undefined : time.full}
            >
              {time.short}
            </time>
          )
        )}
      </span>
      {snippet && <span className="sidechat-session-snippet">{snippet}</span>}
    </button>
  )

  if (ownedByOther) {
    return (
      <div className="sidechat-session-row-owned-wrap">
        <Tooltip label="Owned by another window">{rowButton}</Tooltip>
      </div>
    )
  }

  return rowButton
}

function searchableSessionsChanged(
  prev: readonly PiSessionSummary[],
  next: readonly PiSessionSummary[]
): boolean {
  if (prev.length !== next.length) return true
  for (let i = 0; i < next.length; i++) {
    const a = prev[i]!
    const b = next[i]!
    if (
      a.id !== b.id ||
      a.title !== b.title ||
      a.messageCount !== b.messageCount ||
      a.lastUserMessageAt !== b.lastUserMessageAt
    ) {
      return true
    }
  }
  return false
}

function SessionStatusIndicator({
  status,
  disableTooltip = false
}: {
  status: PiSessionStatus
  disableTooltip?: boolean
}): JSX.Element | null {
  const wrap = (label: string, el: JSX.Element): JSX.Element =>
    disableTooltip ? el : <Tooltip label={label}>{el}</Tooltip>

  switch (status) {
    case 'working':
      return wrap(
        'Working',
        <span className="sidechat-session-status working" role="status" aria-label="Working">
          <svg
            className="sidechat-session-spinner"
            viewBox="0 0 16 16"
            width="13"
            height="13"
            aria-hidden="true"
          >
            <circle
              className="sidechat-session-spinner-track"
              cx="8"
              cy="8"
              r="5.5"
              fill="none"
              strokeWidth="1.8"
            />
            <path
              className="sidechat-session-spinner-arc"
              d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5"
              fill="none"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
          </svg>
        </span>
      )
    case 'awaiting_input':
      return wrap(
        'Awaiting your input',
        <span
          className="sidechat-session-status awaiting"
          role="status"
          aria-label="Awaiting user input"
        >
          <span className="sidechat-session-dot awaiting" aria-hidden="true" />
        </span>
      )
    case 'unread':
      return wrap(
        'Unread response',
        <span className="sidechat-session-status unread" role="status" aria-label="Unread">
          <span className="sidechat-session-dot unread" aria-hidden="true" />
        </span>
      )
    case 'idle':
      return null
  }
}

function SessionRenameRow({
  initialTitle,
  onCommit,
  onCancel
}: {
  initialTitle: string
  onCommit: (nextTitle: string) => void
  onCancel: () => void
}): JSX.Element {
  const [value, setValue] = useState(initialTitle)
  const submittedRef = useRef(false)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  const commit = (): void => {
    if (submittedRef.current) return
    submittedRef.current = true
    const trimmed = value.trim()
    if (trimmed && trimmed !== initialTitle.trim()) onCommit(trimmed)
    else onCancel()
  }

  return (
    <div className="sidechat-session-row rename" onClick={(event) => event.stopPropagation()}>
      <input
        ref={inputRef}
        type="text"
        className="sidechat-session-rename-input"
        aria-label="Rename session"
        placeholder={initialTitle || 'New chat'}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            commit()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            submittedRef.current = true
            onCancel()
          }
        }}
      />
    </div>
  )
}

/** Full-pane Sessions manager view with title+content search, date grouping, live statuses, and context menu. */
export default function SessionsView({
  sessions,
  currentWindowId = null,
  activeSessionId = null,
  expandedMode = false,
  onSelectSession,
  onStartNew,
  onRenameSession,
  onDeleteSession,
  onSearchSessions,
  onExitToChat
}: SessionsViewProps): JSX.Element {
  const [query, setQuery] = useState('')
  const [searchState, setSearchState] = useState<SearchState>({ kind: 'idle' })
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [contextMenu, setContextMenu] = useState<SessionContextMenuState | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [searchRevision, setSearchRevision] = useState(0)

  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const searchSeqRef = useRef(0)
  const prevSearchableRef = useRef<readonly PiSessionSummary[]>(sessions)

  // Re-run active search only when searchable session fields change (ignoring status-only transitions).
  useEffect(() => {
    if (!searchableSessionsChanged(prevSearchableRef.current, sessions)) return
    prevSearchableRef.current = sessions
    setSearchRevision((r) => r + 1)
  }, [sessions])

  // Tick relative timestamps while Sessions view is open.
  useEffect(() => {
    setNowMs(Date.now())
    const timer = window.setInterval(() => {
      setNowMs(Date.now())
    }, RELATIVE_TICK_MS)
    return () => window.clearInterval(timer)
  }, [])

  // Debounced full-text (title + content) search via backend IPC.
  useEffect(() => {
    const trimmed = query.trim()
    const seq = ++searchSeqRef.current
    if (!trimmed) {
      setSearchState({ kind: 'idle' })
      return
    }

    setSearchState((current) => ({
      kind: 'loading',
      query: trimmed,
      matches: current.kind === 'results' || current.kind === 'loading' ? current.matches : []
    }))

    const timer = window.setTimeout(() => {
      void onSearchSessions(trimmed)
        .then((matches) => {
          if (searchSeqRef.current !== seq) return
          setSearchState({ kind: 'results', query: trimmed, matches })
        })
        .catch((err: unknown) => {
          if (searchSeqRef.current !== seq) return
          const message = err instanceof Error ? err.message : 'Search failed'
          setSearchState({ kind: 'error', query: trimmed, message })
        })
    }, SEARCH_DEBOUNCE_MS)

    return () => {
      window.clearTimeout(timer)
      searchSeqRef.current += 1
    }
  }, [query, onSearchSessions, searchRevision])

  const trimmedQuery = query.trim()

  const { visibleSessions, matchById } = useMemo(() => {
    if (!trimmedQuery || searchState.kind === 'idle') {
      return {
        visibleSessions: sessions,
        matchById: new Map<string, PiSessionSearchMatch>()
      }
    }
    if (searchState.kind === 'error') {
      return {
        visibleSessions: [] as PiSessionSummary[],
        matchById: new Map<string, PiSessionSearchMatch>()
      }
    }
    const byId = new Map(sessions.map((session) => [session.id, session]))
    const matchMap = new Map<string, PiSessionSearchMatch>()
    const matched: PiSessionSummary[] = []
    for (const match of searchState.matches) {
      const session = byId.get(match.sessionId)
      if (!session) continue
      matchMap.set(match.sessionId, match)
      matched.push(session)
    }
    return { visibleSessions: matched, matchById: matchMap }
  }, [trimmedQuery, searchState, sessions])

  const groups = useMemo(
    () => groupSessionsByDate(visibleSessions, nowMs),
    [visibleSessions, nowMs]
  )

  const closeContextMenu = useCallback((): void => {
    setContextMenu(null)
  }, [])

  const openContextMenuForRow = useCallback(
    (session: PiSessionSummary, event: ReactMouseEvent<HTMLButtonElement>): void => {
      event.preventDefault()
      event.stopPropagation()
      setContextMenu({ session, point: { x: event.clientX, y: event.clientY } })
    },
    []
  )

  const handleRowKeyDown = useCallback(
    (session: PiSessionSummary, event: ReactKeyboardEvent<HTMLButtonElement>): void => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault()
        const box = event.currentTarget.getBoundingClientRect()
        setContextMenu({
          session,
          point: { x: box.left + Math.min(24, box.width / 2), y: box.bottom }
        })
      }
    },
    []
  )

  const contextMenuItems = useMemo<MenuItem[]>(() => {
    if (!contextMenu) return []
    const target = contextMenu.session
    return [
      {
        id: 'rename',
        label: 'Rename',
        icon: <Icon name="edit" />,
        onSelect: () => setRenamingId(target.id)
      },
      {
        id: 'delete',
        label: 'Delete',
        icon: <Icon name="trash" />,
        danger: true,
        onSelect: () => onDeleteSession(target)
      }
    ]
  }, [contextMenu, onDeleteSession])

  const showNoMatches =
    trimmedQuery.length > 0 &&
    searchState.kind === 'results' &&
    groups.length === 0

  const showEmpty = trimmedQuery.length === 0 && sessions.length === 0

  return (
    <div className="sidechat-sessions">
      <div className="sidechat-sessions-header">
        <div className="sidechat-sessions-search">
          <Icon name="search" className="sidechat-sessions-search-icon" />
          <input
            ref={searchInputRef}
            type="search"
            value={query}
            placeholder="Search sessions…"
            aria-label="Search sessions"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                if (query) setQuery('')
                else if (expandedMode) event.currentTarget.blur()
                else onExitToChat()
              }
            }}
          />
          {query && (
            <button
              type="button"
              className="sidechat-sessions-search-clear"
              title="Clear search"
              aria-label="Clear search"
              onClick={() => {
                setQuery('')
                searchInputRef.current?.focus()
              }}
            >
              <Icon name="close" />
            </button>
          )}
        </div>

        <button
          type="button"
          className="sidechat-sessions-new"
          title="New session"
          aria-label="Start new chat session"
          onClick={onStartNew}
        >
          <Icon name="plus" />
        </button>
      </div>

      <div className="sidechat-sessions-list" role="region" aria-label="Chat sessions">
        {searchState.kind === 'error' && (
          <div className="sidechat-error" role="alert">
            {searchState.message}
          </div>
        )}

        {showEmpty && (
          <div className="sidechat-sessions-empty">
            <p>No sessions yet.</p>
            <ActionButton icon="plus" className="secondary" onClick={onStartNew}>
              New session
            </ActionButton>
          </div>
        )}

        {showNoMatches && (
          <div className="sidechat-sessions-empty">
            <p>No sessions matching “{trimmedQuery}”.</p>
          </div>
        )}

        {groups.map((group) => (
          <section
            key={group.key}
            className="sidechat-sessions-group"
            aria-label={group.label}
          >
            <h3 className="sidechat-sessions-group-title">{group.label}</h3>
            <div className="sidechat-sessions-group-items">
              {group.sessions.map((session) => {
                const ownedByOther =
                  session.ownerWindowId != null &&
                  currentWindowId != null &&
                  session.ownerWindowId !== currentWindowId

                if (renamingId === session.id && !ownedByOther) {
                  return (
                    <SessionRenameRow
                      key={session.id}
                      initialTitle={session.title}
                      onCommit={(nextTitle) => {
                        setRenamingId(null)
                        void onRenameSession(session.id, nextTitle)
                      }}
                      onCancel={() => setRenamingId(null)}
                    />
                  )
                }

                const match = matchById.get(session.id)
                const snippet =
                  match && (match.matchedIn === 'content' || match.matchedIn === 'both')
                    ? match.snippet
                    : undefined

                return (
                  <SessionRowItem
                    key={session.id}
                    session={session}
                    nowMs={nowMs}
                    snippet={snippet}
                    active={activeSessionId !== null && session.id === activeSessionId}
                    ownedByOther={ownedByOther}
                    onSelect={onSelectSession}
                    onContextMenu={openContextMenuForRow}
                    onKeyDown={handleRowKeyDown}
                  />
                )
              })}
            </div>
          </section>
        ))}
      </div>

      <ContextMenu
        point={contextMenu?.point ?? null}
        items={contextMenuItems}
        onClose={closeContextMenu}
      />
    </div>
  )
}
