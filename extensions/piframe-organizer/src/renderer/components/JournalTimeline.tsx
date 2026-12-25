import { useMemo, useState, type JSX, type KeyboardEvent } from 'react'
import { Button, IconButton, Textarea } from '@piframe/ui/react'
import type { JournalEntry } from '../../shared/types'

const DEFAULT_VISIBLE_COUNT = 3

function getJournalPreviewLine(text: string): string {
  const newlineIndex = text.search(/\r?\n/)
  if (newlineIndex === -1) return text
  const firstLine = text.slice(0, newlineIndex).trimEnd()
  return firstLine.length > 0 ? `${firstLine}\u2026` : '\u2026'
}

function formatTimestamp(iso: string): string {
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

export interface JournalTimelineProps {
  entries: JournalEntry[]
  onAdd: (text: string) => Promise<boolean | void> | boolean | void
  onUpdate: (entryId: string, text: string) => Promise<boolean | void> | boolean | void
  onDelete: (entryId: string) => Promise<boolean | void> | boolean | void
}

export function JournalTimeline({
  entries,
  onAdd,
  onUpdate,
  onDelete
}: JournalTimelineProps): JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingDraft, setEditingDraft] = useState('')
  const [newText, setNewText] = useState('')
  const [savingNew, setSavingNew] = useState(false)
  const [savingEdit, setSavingEdit] = useState(false)

  const sortedEntries = useMemo(() => {
    return entries
      .map((entry, index) => ({ entry, index, ts: Date.parse(entry.timestamp) }))
      .sort((a, b) => {
        const aFinite = Number.isFinite(a.ts)
        const bFinite = Number.isFinite(b.ts)
        if (aFinite && bFinite && a.ts !== b.ts) return a.ts - b.ts
        return a.index - b.index
      })
      .map((item) => item.entry)
  }, [entries])

  const hiddenCount = Math.max(0, sortedEntries.length - DEFAULT_VISIBLE_COUNT)
  const visibleEntries =
    expanded || hiddenCount === 0
      ? sortedEntries
      : sortedEntries.slice(sortedEntries.length - DEFAULT_VISIBLE_COUNT)

  const startEdit = (entry: JournalEntry): void => {
    setEditingId(entry.id)
    setEditingDraft(entry.text)
  }

  const cancelEdit = (): void => {
    setEditingId(null)
    setEditingDraft('')
  }

  const commitEdit = async (entryId: string): Promise<void> => {
    const trimmed = editingDraft.trim()
    if (!trimmed || savingEdit) return
    setSavingEdit(true)
    try {
      const result = await onUpdate(entryId, trimmed)
      if (result !== false) {
        setEditingId(null)
        setEditingDraft('')
      }
    } catch {
      // Preserve draft when save fails.
    } finally {
      setSavingEdit(false)
    }
  }

  const submitNew = async (): Promise<void> => {
    const trimmed = newText.trim()
    if (!trimmed || savingNew) return
    setSavingNew(true)
    try {
      const result = await onAdd(trimmed)
      if (result !== false) {
        setNewText('')
      }
    } catch {
      // Preserve draft when save fails.
    } finally {
      setSavingNew(false)
    }
  }

  const handleEditKeyDown = (
    event: KeyboardEvent<HTMLTextAreaElement>,
    entryId: string
  ): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      cancelEdit()
      return
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      void commitEdit(entryId)
    }
  }

  const handleNewKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      void submitNew()
    }
  }

  return (
    <section className="org-journal" aria-label="Journal">
      <div className="org-section-label">Journal</div>

      {hiddenCount > 0 && (
        <div className="org-journal-toggle-row">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded
              ? 'Show fewer'
              : `Show ${hiddenCount} earlier ${hiddenCount === 1 ? 'entry' : 'entries'}`}
          </Button>
        </div>
      )}

      {visibleEntries.length === 0 ? (
        <div className="org-journal-empty">No journal entries yet.</div>
      ) : (
        <div className="org-journal-list">
          {visibleEntries.map((entry) => {
            const isEditing = editingId === entry.id
            return (
              <div key={entry.id} className="org-journal-entry">
                <div className="org-journal-entry-head">
                  <span className="org-journal-entry-time">
                    {formatTimestamp(entry.timestamp)}
                    {entry.updatedAt ? ' (edited)' : ''}
                  </span>
                  <div className="org-journal-entry-actions">
                    <IconButton
                      icon="edit"
                      size="sm"
                      aria-label="Edit entry"
                      disabled={isEditing}
                      onClick={() => startEdit(entry)}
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

                {isEditing ? (
                  <div className="org-journal-edit">
                    <Textarea
                      className="org-journal-edit-textarea"
                      aria-label="Edit journal entry"
                      rows={5}
                      value={editingDraft}
                      onChange={(event) => setEditingDraft(event.target.value)}
                      onKeyDown={(event) => handleEditKeyDown(event, entry.id)}
                    />
                    <div className="org-journal-edit-actions">
                      <Button
                        variant="primary"
                        size="sm"
                        icon="save"
                        disabled={!editingDraft.trim() || savingEdit}
                        onClick={() => void commitEdit(entry.id)}
                      >
                        Save
                      </Button>
                      <Button variant="ghost" size="sm" onClick={cancelEdit}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p className="org-journal-entry-text">{getJournalPreviewLine(entry.text)}</p>
                )}
              </div>
            )
          })}
        </div>
      )}

      <div className="org-journal-compose">
        <Textarea
          aria-label="New journal entry"
          placeholder="Add a journal note..."
          rows={4}
          value={newText}
          onChange={(event) => setNewText(event.target.value)}
          onKeyDown={handleNewKeyDown}
        />
        <div className="org-journal-compose-actions">
          <Button
            variant="primary"
            size="sm"
            icon="save"
            disabled={!newText.trim() || savingNew}
            onClick={() => void submitNew()}
          >
            Save
          </Button>
        </div>
      </div>
    </section>
  )
}
