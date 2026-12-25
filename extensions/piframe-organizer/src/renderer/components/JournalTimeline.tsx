import { type JSX, type KeyboardEvent } from 'react'
import { Badge, Button, IconButton } from '@piframe/ui/react'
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
  onChange: (next: string) => void
  onSave: () => Promise<void> | void
  onCancelEdit: () => void
}

export function JournalEditor({
  editingEntry,
  value,
  saving,
  onChange,
  onSave,
  onCancelEdit
}: JournalEditorProps): JSX.Element {
  const isEditing = editingEntry !== null
  const wordCount = countWords(value)

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Escape' && isEditing) {
      event.preventDefault()
      event.stopPropagation()
      onCancelEdit()
      return
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      void onSave()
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
            {isEditing ? 'Editing entry' : 'New entry'}
          </span>
        </div>
      </div>

      <div className="org-journal-editor-body">
        <textarea
          className="org-journal-editor-textarea"
          aria-label={isEditing ? 'Edit journal entry' : 'New journal entry'}
          placeholder={isEditing ? 'Edit journal entry...' : 'Start writing...'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={handleKeyDown}
        />
      </div>

      <div className="org-journal-editor-footer">
        <span className="org-journal-editor-status">
          {wordCount > 0
            ? `${wordCount} ${wordCount === 1 ? 'word' : 'words'}`
            : 'Cmd/Ctrl + Enter to save'}
        </span>

        <div className="org-journal-compose-actions">
          {isEditing && (
            <Button variant="ghost" size="sm" disabled={saving} onClick={onCancelEdit}>
              Cancel
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            icon="save"
            disabled={!value.trim() || saving}
            onClick={() => void onSave()}
          >
            Save
          </Button>
        </div>
      </div>
    </section>
  )
}

export interface JournalHistoryProps {
  entries: JournalEntry[]
  editingId: string | null
  onEdit: (entry: JournalEntry) => void
  onDelete: (entryId: string) => Promise<boolean | void> | boolean | void
}

export function JournalHistory({
  entries,
  editingId,
  onEdit,
  onDelete
}: JournalHistoryProps): JSX.Element {
  const sortedEntries = sortJournalNewestFirst(entries)

  return (
    <section className="org-journal-history" aria-label="Journal entries">
      <div className="org-journal-history-head">
        <span className="org-section-label">Journal Entries</span>
        <Badge variant="pill">{sortedEntries.length}</Badge>
      </div>

      {sortedEntries.length === 0 ? (
        <div className="org-journal-empty">No journal entries yet.</div>
      ) : (
        <div className="org-journal-list">
          {sortedEntries.map((entry) => {
            const isEditing = editingId === entry.id
            return (
              <div
                key={entry.id}
                className={`org-journal-entry${isEditing ? ' is-editing' : ''}`}
              >
                <div className="org-journal-entry-head">
                  <span className="org-journal-entry-time">
                    {formatJournalTimestamp(entry.timestamp)}
                    {entry.updatedAt ? ' (edited)' : ''}
                  </span>
                  <div className="org-journal-entry-actions">
                    <IconButton
                      icon="edit"
                      size="sm"
                      aria-label="Edit entry"
                      disabled={isEditing}
                      onClick={() => onEdit(entry)}
                    />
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
