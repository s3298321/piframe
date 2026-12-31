import { useEffect, useRef, useState, type JSX, type KeyboardEvent, type MouseEvent } from 'react'
import { Button, IconButton, SearchInput } from '@piframe/ui/react'
import type { JournalEntry } from '../../shared/types'

export function formatJournalTimestamp(iso: string): string {
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) return iso
  try {
    return new Intl.DateTimeFormat(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(parsed))
  } catch {
    return iso
  }
}

export function getJournalPreviewLine(text: string): string {
  const newlineIndex = text.search(/\r?\n/)
  if (newlineIndex === -1) return text
  const firstLine = text.slice(0, newlineIndex).trimEnd()
  return firstLine.length > 0 ? `${firstLine}\u2026` : '\u2026'
}

export function sortJournalNewestFirst(entries: JournalEntry[]): JournalEntry[] {
  return entries
    .map((entry, index) => ({ entry, index, ts: Date.parse(entry.timestamp) }))
    .sort((a, b) => {
      const aFinite = Number.isFinite(a.ts)
      const bFinite = Number.isFinite(b.ts)
      if (aFinite && bFinite && a.ts !== b.ts) return b.ts - a.ts
      return b.index - a.index
    })
    .map((item) => item.entry)
}

export function matchesJournalSearch(entry: JournalEntry, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  if (entry.text.toLowerCase().includes(needle)) return true
  return formatJournalTimestamp(entry.timestamp).toLowerCase().includes(needle)
}

export function formatJournalDateHeading(date: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    }).format(date)
  } catch {
    return date.toISOString().slice(0, 10)
  }
}

function countWords(text: string): number {
  const trimmed = text.trim()
  if (!trimmed) return 0
  return trimmed.split(/\s+/).length
}

export interface JournalEditorProps {
  editingEntry: JournalEntry | null
  value: string
  saving: boolean
  focusSignal?: number
  onChange: (next: string) => void
  onSaveNew: () => Promise<void> | void
}

export function JournalEditor({
  editingEntry,
  value,
  saving,
  focusSignal = 0,
  onChange,
  onSaveNew
}: JournalEditorProps): JSX.Element {
  const isEditing = editingEntry !== null
  const editingEntryId = editingEntry?.id ?? null
  const wordCount = countWords(value)
  const bodyRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0
    }
  }, [editingEntryId])

  useEffect(() => {
    if (focusSignal > 0 && textareaRef.current) {
      if (bodyRef.current) {
        bodyRef.current.scrollTop = 0
      }
      textareaRef.current.focus()
      try {
        textareaRef.current.setSelectionRange(0, 0)
      } catch {
        // Ignore selection errors in unsupported environments.
      }
    }
  }, [focusSignal])

  const handleBodyMouseDown = (event: MouseEvent<HTMLDivElement>): void => {
    const textarea = textareaRef.current
    if (!textarea || event.target === textarea) return
    const body = event.currentTarget
    const rect = body.getBoundingClientRect()
    const clickX = event.clientX - rect.left
    const clickY = event.clientY - rect.top
    if (
      body.clientWidth > 0 &&
      body.clientHeight > 0 &&
      (clickX < body.clientLeft ||
        clickX >= body.clientLeft + body.clientWidth ||
        clickY < body.clientTop ||
        clickY >= body.clientTop + body.clientHeight)
    ) {
      return
    }
    event.preventDefault()
    textarea.focus({ preventScroll: true })
    const end = textarea.value.length
    try {
      textarea.setSelectionRange(end, end)
    } catch {
      // Ignore selection errors in unsupported environments.
    }
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (!isEditing && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      void onSaveNew()
    }
  }

  return (
    <section className="org-journal-editor" aria-label="Journal editor">
      <div className="org-journal-editor-head">
        <div className="org-journal-editor-heading">
          <span className="org-journal-editor-date">
            {isEditing ? formatJournalTimestamp(editingEntry.timestamp) : formatJournalDateHeading()}
          </span>
          <span className="org-journal-editor-mode">
            {isEditing ? (saving ? 'Saving…' : 'Saved') : 'New entry'}
          </span>
        </div>
      </div>

      <div ref={bodyRef} className="org-journal-editor-body" onMouseDown={handleBodyMouseDown}>
        <textarea
          ref={textareaRef}
          className="org-journal-editor-textarea"
          aria-label={isEditing ? 'Edit journal entry' : 'New journal entry'}
          placeholder={isEditing ? 'Edit journal entry...' : 'Start writing...'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        <div className="org-journal-editor-spacer" aria-hidden="true" />
      </div>

      {!isEditing && (
        <div className="org-journal-editor-footer">
          <span className="org-journal-editor-status">
            {wordCount > 0
              ? `${wordCount} ${wordCount === 1 ? 'word' : 'words'}`
              : 'Cmd/Ctrl + Enter to save'}
          </span>

          <div className="org-journal-compose-actions">
            <Button
              variant="primary"
              size="sm"
              icon="save"
              disabled={!value.trim() || saving}
              onClick={() => void onSaveNew()}
            >
              Save
            </Button>
          </div>
        </div>
      )}
    </section>
  )
}

export interface JournalHistoryProps {
  entries: JournalEntry[]
  editingId: string | null
  onSelect: (entry: JournalEntry) => void
  onNewEntry: () => void
  onDelete: (entryId: string) => Promise<boolean | void> | boolean | void
}

export function JournalHistory({
  entries,
  editingId,
  onSelect,
  onNewEntry,
  onDelete
}: JournalHistoryProps): JSX.Element {
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const searchInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const input = searchInputRef.current
    if (!input) return
    if (searchOpen) {
      input.focus()
      const end = input.value.length
      try {
        input.setSelectionRange(end, end)
      } catch {
        // Ignore selection errors on unsupported input environments.
      }
    } else if (document.activeElement === input) {
      input.blur()
    }
  }, [searchOpen])

  const sortedEntries = sortJournalNewestFirst(entries)
  const trimmedQuery = searchQuery.trim()
  const isFiltering = searchOpen && trimmedQuery.length > 0
  const visibleEntries = isFiltering
    ? sortedEntries.filter((entry) => matchesJournalSearch(entry, trimmedQuery))
    : sortedEntries

  return (
    <section className="org-journal-history" aria-label="Journal entries">
      <div className="org-journal-history-head">
        <span className="org-section-label">Journal Entries</span>
        <div className="org-journal-history-actions">
          <IconButton
            icon="search"
            size="sm"
            active={searchOpen}
            aria-pressed={searchOpen}
            aria-expanded={searchOpen}
            aria-label="Search journal entries"
            tooltip={searchOpen ? 'Close search' : 'Search journal entries'}
            onClick={() => setSearchOpen((open) => !open)}
          />
          <IconButton
            icon="plus"
            size="sm"
            aria-label="New journal entry"
            tooltip="New journal entry"
            onClick={onNewEntry}
          />
        </div>
      </div>

      <div
        className="org-journal-search-shell"
        data-open={String(searchOpen)}
        aria-hidden={!searchOpen || undefined}
        inert={!searchOpen || undefined}
      >
        <div className="org-journal-search-shell-inner">
          <SearchInput
            ref={searchInputRef}
            value={searchQuery}
            onValueChange={setSearchQuery}
            onClear={() => searchInputRef.current?.focus()}
            placeholder="Search journal entries…"
            aria-label="Search journal entries"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                setSearchOpen(false)
              }
            }}
          />
        </div>
      </div>

      {visibleEntries.length === 0 ? (
        <div className="org-journal-empty">
          {isFiltering ? 'No matching journal entries.' : 'No journal entries yet.'}
        </div>
      ) : (
        <div className="org-journal-list">
          {visibleEntries.map((entry) => {
            const isEditing = editingId === entry.id
            return (
              <div
                key={entry.id}
                role="button"
                tabIndex={0}
                aria-pressed={isEditing}
                className={`org-journal-entry${isEditing ? ' is-editing' : ''}`}
                onClick={() => onSelect(entry)}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    onSelect(entry)
                  }
                }}
              >
                <div className="org-journal-entry-head">
                  <span className="org-journal-entry-time">
                    {formatJournalTimestamp(entry.timestamp)}
                    {entry.updatedAt ? ' (edited)' : ''}
                  </span>
                  <div
                    className="org-journal-entry-actions"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <IconButton
                      icon="trash"
                      variant="danger"
                      size="sm"
                      aria-label="Delete entry"
                      onClick={() => void onDelete(entry.id)}
                    />
                  </div>
                </div>
                <p className="org-journal-entry-text">{getJournalPreviewLine(entry.text)}</p>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
