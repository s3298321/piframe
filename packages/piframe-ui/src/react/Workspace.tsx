import { useEffect, useRef, useState, type JSX, type ReactNode } from 'react'
import {
  canStepReadingScale,
  clampReadingScale,
  formatReadingScale,
  parseReadingPercent,
  stepReadingScale
} from '../core/reading-scale.js'
import { IconButton } from './Button.js'
import { Badge } from './Feedback.js'
import { Input } from './Forms.js'
import { Icon } from './Icon.js'
import { Menu, type MenuItem } from './Menu.js'

export interface FilePaneHeaderProps {
  title: ReactNode
  titleTooltip?: string
  badge?: string
  status?: ReactNode
  statusTone?: 'muted' | 'dirty' | 'err'
  center?: ReactNode
  actions?: ReactNode
  menuItems?: MenuItem[]
  menuHeading?: string
  menuLabel?: string
  borderless?: boolean
  className?: string
}

export function FilePaneHeader({
  title,
  titleTooltip,
  badge,
  status,
  statusTone = 'muted',
  center,
  actions,
  menuItems,
  menuHeading,
  menuLabel = 'File options',
  borderless = false,
  className = ''
}: FilePaneHeaderProps): JSX.Element {
  return (
    <header
      className={[
        'pf-pane-header',
        borderless ? 'pf-pane-header--borderless' : '',
        className
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="pf-pane-title-group">
        <h1 className="pf-pane-title" title={titleTooltip ?? (typeof title === 'string' ? title : undefined)}>
          {title}
        </h1>
        {badge && <Badge mono>{badge}</Badge>}
      </div>

      {center}

      <div className="pf-pane-actions">
        {status && (
          <span
            className={`pf-pane-status${
              statusTone !== 'muted' ? ` pf-pane-status--${statusTone}` : ''
            }`}
          >
            {status}
          </span>
        )}
        {actions}
        {menuItems && menuItems.length > 0 && (
          <Menu
            label={<Icon name="moreHorizontal" size={16} />}
            ariaLabel={menuLabel}
            showCaret={false}
            heading={menuHeading}
            className="pf-icon-btn workspace-menu-trigger"
            items={menuItems}
          />
        )}
      </div>
    </header>
  )
}

export function Toolbar({
  nowrap = false,
  ariaLabel,
  className = '',
  children
}: {
  nowrap?: boolean
  ariaLabel?: string
  className?: string
  children: ReactNode
}): JSX.Element {
  return (
    <div
      role="toolbar"
      aria-label={ariaLabel}
      className={['pf-toolbar', nowrap ? 'pf-toolbar--nowrap' : '', className]
        .filter(Boolean)
        .join(' ')}
    >
      {children}
    </div>
  )
}

export function ToolbarGroup({
  className = '',
  children
}: {
  className?: string
  children: ReactNode
}): JSX.Element {
  return <div className={className ? `pf-toolbar-group ${className}` : 'pf-toolbar-group'}>{children}</div>
}

export function ToolbarSeparator(): JSX.Element {
  return <span className="pf-toolbar-sep" aria-hidden="true" />
}

export interface FindBarProps {
  value: string
  onChange: (value: string) => void
  onNext: () => void
  onPrev: () => void
  onClose: () => void
  matchCountText?: string
  placeholder?: string
  variant?: 'inline' | 'floating'
  extra?: ReactNode
  children?: ReactNode
  className?: string
  autoFocus?: boolean
}

export function FindBar({
  value,
  onChange,
  onNext,
  onPrev,
  onClose,
  matchCountText,
  placeholder = 'Find…',
  variant = 'inline',
  extra,
  children,
  className = '',
  autoFocus = true
}: FindBarProps): JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (autoFocus) {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [autoFocus])

  return (
    <div
      className={[
        'pf-find-bar',
        variant === 'floating' ? 'pf-find-bar--floating' : '',
        className
      ]
        .filter(Boolean)
        .join(' ')}
      role="search"
      aria-label="Find in document"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          onClose()
        }
      }}
    >
      <div className="pf-find-bar-row">
        <Input
          ref={inputRef}
          type="search"
          controlSize="sm"
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              if (event.shiftKey) onPrev()
              else onNext()
            }
          }}
        />
        {matchCountText !== undefined && (
          <span className="pf-find-bar-count">{matchCountText}</span>
        )}
        <IconButton
          icon="chevronUp"
          size="sm"
          aria-label="Previous match"
          tooltip="Previous match (Shift+Enter)"
          onClick={onPrev}
        />
        <IconButton
          icon="chevronDown"
          size="sm"
          aria-label="Next match"
          tooltip="Next match (Enter)"
          onClick={onNext}
        />
        {extra}
        <IconButton
          icon="close"
          size="sm"
          aria-label="Close find"
          tooltip="Close (Esc)"
          onClick={onClose}
        />
      </div>
      {children}
    </div>
  )
}

export interface ReadingSizePillProps {
  scale: number
  onChange: (scale: number) => void
  className?: string
}

/** Floating reading text-size pill (A+ / % / A-) matching OpenCourse's dark-chrome pill. */
export function ReadingSizePill({
  scale,
  onChange,
  className = ''
}: ReadingSizePillProps): JSX.Element {
  const safeScale = clampReadingScale(scale)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [editing])

  const commit = (): void => {
    const parsed = parseReadingPercent(draft)
    setEditing(false)
    if (parsed !== null && parsed !== safeScale) {
      onChange(parsed)
    }
  }

  return (
    <div className={className ? `pf-reading-size-strip reading-size-strip ${className}` : 'pf-reading-size-strip reading-size-strip'}>
      <div className="pf-reading-size reading-size" role="group" aria-label="Text size">
        <button
          type="button"
          className="pf-reading-size-larger reading-size-larger"
          aria-label="Increase text size"
          disabled={!canStepReadingScale(safeScale, 1)}
          onClick={() => onChange(stepReadingScale(safeScale, 1))}
        >
          A<span>+</span>
        </button>
        {editing ? (
          <input
            ref={inputRef}
            type="text"
            className="pf-reading-size-field reading-size-field"
            aria-label="Text size percentage"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                commit()
              } else if (event.key === 'Escape') {
                event.preventDefault()
                setEditing(false)
              }
            }}
          />
        ) : (
          <button
            type="button"
            className="pf-reading-size-value reading-size-value"
            aria-label={`Text size ${formatReadingScale(safeScale)} — click to edit`}
            onClick={() => {
              setDraft(String(Math.round(safeScale * 100)))
              setEditing(true)
            }}
          >
            {formatReadingScale(safeScale)}
          </button>
        )}
        <button
          type="button"
          className="pf-reading-size-smaller reading-size-smaller"
          aria-label="Decrease text size"
          disabled={!canStepReadingScale(safeScale, -1)}
          onClick={() => onChange(stepReadingScale(safeScale, -1))}
        >
          A<span>−</span>
        </button>
      </div>
    </div>
  )
}

export interface AskAboutPillProps {
  x: number
  y: number
  label?: string
  onAsk: () => void
  className?: string
}

/** Floating "Ask about this" pill anchored to a text selection. */
export function AskAboutPill({
  x,
  y,
  label = 'Ask about this',
  onAsk,
  className = ''
}: AskAboutPillProps): JSX.Element {
  return (
    <button
      type="button"
      className={className ? `pf-ask-about ask-about ${className}` : 'pf-ask-about ask-about'}
      style={{ left: `${x}px`, top: `${y}px` }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onAsk}
    >
      {label}
    </button>
  )
}
