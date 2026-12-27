import { useEffect, useRef, type JSX, type ReactNode, type Ref } from 'react'
import { IconButton } from './Button.js'
import { Badge } from './Feedback.js'
import { Input } from './Forms.js'
import { Icon } from './Icon.js'
import { Menu, type MenuItem } from './Menu.js'
import { Tooltip } from './Overlays.js'

export interface FilePaneHeaderProps {
  title: ReactNode
  titleTooltip?: string
  badge?: string
  status?: ReactNode
  statusTone?: 'muted' | 'dirty' | 'err'
  center?: ReactNode
  actions?: ReactNode
  customActionsRef?: Ref<HTMLDivElement>
  menuItems?: MenuItem[]
  menuHeading?: string
  menuLabel?: string
  menuTooltip?: string
  onMenuOpenChange?: (open: boolean) => void
  onClose?: () => void
  closeLabel?: string
  closeTooltip?: string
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
  customActionsRef,
  menuItems,
  menuHeading,
  menuLabel = 'File options',
  menuTooltip,
  onMenuOpenChange,
  onClose,
  closeLabel = 'Close file',
  closeTooltip = 'Close file',
  borderless = false,
  className = ''
}: FilePaneHeaderProps): JSX.Element {
  const menuEl =
    menuItems && menuItems.length > 0 ? (
      <Menu
        label={<Icon name="moreHorizontal" size={16} />}
        ariaLabel={menuLabel}
        showCaret={false}
        heading={menuHeading}
        className="pf-icon-btn workspace-menu-trigger"
        items={menuItems}
        onOpenChange={onMenuOpenChange}
      />
    ) : null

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
        {customActionsRef && <div ref={customActionsRef} className="pf-pane-ext-actions" />}
        {menuEl && (menuTooltip ? <Tooltip label={menuTooltip}>{menuEl}</Tooltip> : menuEl)}
        {onClose && (
          <IconButton
            icon="close"
            size="sm"
            aria-label={closeLabel}
            tooltip={closeTooltip}
            className="workspace-close-btn"
            onClick={onClose}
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

export interface PillBarProps {
  ariaLabel?: string
  className?: string
  children: ReactNode
}

/** 40px floating glass pill action bar matching the chat header and workspace top bars. */
export function PillBar({ ariaLabel, className = '', children }: PillBarProps): JSX.Element {
  return (
    <div
      role={ariaLabel ? 'group' : undefined}
      aria-label={ariaLabel}
      className={className ? `pf-pill-bar ${className}` : 'pf-pill-bar'}
    >
      {children}
    </div>
  )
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
