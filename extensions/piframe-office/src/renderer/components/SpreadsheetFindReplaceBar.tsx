import type { RefObject } from 'react'
import { Button, IconButton, Input } from '@piframe/ui/react'

export interface SpreadsheetFindReplaceBarProps {
  open: boolean
  replaceExpanded: boolean
  onToggleReplace: () => void
  findQuery: string
  onFindQueryChange: (value: string) => void
  replaceText: string
  onReplaceTextChange: (value: string) => void
  matchCase: boolean
  onToggleMatchCase: () => void
  wholeCell: boolean
  onToggleWholeCell: () => void
  searchFormulas: boolean
  onToggleSearchFormulas: () => void
  matchCount: number
  activeMatchIndex: number
  statusNote: string | null
  onNext: () => void
  onPrev: () => void
  onReplace: () => void
  onReplaceAll: () => void
  onClose: () => void
  findInputRef: RefObject<HTMLInputElement | null>
  replaceInputRef: RefObject<HTMLInputElement | null>
}

export function SpreadsheetFindReplaceBar(props: SpreadsheetFindReplaceBarProps) {
  if (!props.open) return null

  const hasQuery = props.findQuery.length > 0
  const countText = hasQuery
    ? props.matchCount > 0
      ? `${(props.activeMatchIndex % props.matchCount) + 1} / ${props.matchCount}`
      : 'No matches'
    : ''

  return (
    <div
      className="sheet-find-replace-bar sheet-find-bar"
      role="search"
      aria-label="Find and Replace"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          props.onClose()
        }
      }}
    >
      <div className="sheet-find-replace-row">
        <IconButton
          icon={props.replaceExpanded ? 'chevronDown' : 'chevronRight'}
          size="sm"
          aria-label="Toggle replace"
          aria-expanded={props.replaceExpanded}
          tooltip={props.replaceExpanded ? 'Hide Replace' : 'Show Replace'}
          onClick={props.onToggleReplace}
        />
        <Input
          ref={props.findInputRef}
          className="sheet-find-replace-input"
          controlSize="sm"
          type="text"
          aria-label="Find in sheet"
          placeholder="Find in sheet…"
          value={props.findQuery}
          onChange={(event) => props.onFindQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              if (event.shiftKey) props.onPrev()
              else props.onNext()
            }
          }}
        />
        <div className="sheet-find-replace-chips" role="group" aria-label="Find options">
          <button
            type="button"
            className={`sheet-find-chip${props.matchCase ? ' active' : ''}`}
            aria-label="Match case"
            aria-pressed={props.matchCase}
            title="Match case"
            onClick={props.onToggleMatchCase}
          >
            Aa
          </button>
          <button
            type="button"
            className={`sheet-find-chip${props.wholeCell ? ' active' : ''}`}
            aria-label="Match entire cell"
            aria-pressed={props.wholeCell}
            title="Match entire cell contents"
            onClick={props.onToggleWholeCell}
          >
            [ab]
          </button>
          <button
            type="button"
            className={`sheet-find-chip${props.searchFormulas ? ' active' : ''}`}
            aria-label="Search in formulas"
            aria-pressed={props.searchFormulas}
            title="Search and replace inside formulas"
            onClick={props.onToggleSearchFormulas}
          >
            fx
          </button>
        </div>
        <span className="sheet-find-replace-count" aria-live="polite">
          {countText}
        </span>
        <IconButton
          icon="up"
          size="sm"
          aria-label="Previous match"
          tooltip="Previous match (Shift+Enter)"
          disabled={props.matchCount === 0}
          onClick={props.onPrev}
        />
        <IconButton
          icon="down"
          size="sm"
          aria-label="Next match"
          tooltip="Next match (Enter)"
          disabled={props.matchCount === 0}
          onClick={props.onNext}
        />
        <IconButton
          icon="close"
          size="sm"
          aria-label="Close find bar"
          tooltip="Close (Esc)"
          onClick={props.onClose}
        />
      </div>

      {props.replaceExpanded && (
        <div className="sheet-find-replace-row sheet-find-replace-row--replace">
          <span className="sheet-find-replace-spacer" aria-hidden="true" />
          <Input
            ref={props.replaceInputRef}
            className="sheet-find-replace-input"
            controlSize="sm"
            type="text"
            aria-label="Replace with"
            placeholder="Replace with…"
            value={props.replaceText}
            onChange={(event) => props.onReplaceTextChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                props.onReplace()
              }
            }}
          />
          <Button
            variant="secondary"
            size="sm"
            disabled={!hasQuery || props.matchCount === 0}
            onClick={props.onReplace}
          >
            Replace
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={!hasQuery || props.matchCount === 0}
            onClick={props.onReplaceAll}
          >
            Replace All
          </Button>
          {props.statusNote && (
            <span className="sheet-find-replace-note" role="status">
              {props.statusNote}
            </span>
          )}
        </div>
      )}
    </div>
  )
}
