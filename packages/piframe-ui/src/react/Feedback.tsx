import { useId, useState, type ComponentPropsWithoutRef, type JSX, type ReactNode } from 'react'
import type { IconName } from '../icons/registry.js'
import { Icon } from './Icon.js'
import { IconButton } from './Button.js'

export type FeedbackTone = 'info' | 'ok' | 'warn' | 'err'

export interface BannerProps {
  tone?: FeedbackTone
  variant?: 'card' | 'bar'
  icon?: IconName | false
  actions?: ReactNode
  onDismiss?: () => void
  className?: string
  role?: 'status' | 'alert'
  children: ReactNode
}

const DEFAULT_BANNER_ICON: Record<FeedbackTone, IconName> = {
  info: 'info',
  ok: 'check',
  warn: 'warning',
  err: 'warning'
}

export function Banner({
  tone = 'info',
  variant = 'card',
  icon,
  actions,
  onDismiss,
  className = '',
  role,
  children
}: BannerProps): JSX.Element {
  const resolvedRole = role ?? (tone === 'err' ? 'alert' : 'status')
  const iconName = icon === false ? null : (icon ?? DEFAULT_BANNER_ICON[tone])
  const classes = [
    'pf-banner',
    `pf-banner--${tone}`,
    variant === 'bar' ? 'pf-banner--bar' : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={classes} role={resolvedRole}>
      <div className="pf-banner-main">
        {iconName && <Icon name={iconName} size={14} />}
        <span>{children}</span>
      </div>
      {(actions || onDismiss) && (
        <div className="pf-banner-actions">
          {actions}
          {onDismiss && (
            <IconButton
              icon="close"
              size="sm"
              aria-label="Dismiss"
              onClick={onDismiss}
            />
          )}
        </div>
      )}
    </div>
  )
}

export type BadgeTone = 'neutral' | 'accent' | 'ok' | 'warn' | 'err' | 'context'

export interface BadgeProps {
  tone?: BadgeTone
  variant?: 'pill' | 'tag'
  mono?: boolean
  className?: string
  title?: string
  onClick?: () => void
  children: ReactNode
}

export function Badge({
  tone = 'neutral',
  variant = 'pill',
  mono = false,
  className = '',
  title,
  onClick,
  children
}: BadgeProps): JSX.Element {
  const classes = [
    'pf-badge',
    tone !== 'neutral' ? `pf-badge--${tone}` : '',
    variant === 'tag' ? 'pf-badge--tag' : '',
    mono ? 'pf-badge--mono' : '',
    onClick ? 'pf-badge--interactive' : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

  if (onClick) {
    return (
      <button type="button" className={classes} title={title} onClick={onClick}>
        {children}
      </button>
    )
  }

  return (
    <span className={classes} title={title}>
      {children}
    </span>
  )
}

export type StatusDotTone = 'muted' | 'ok' | 'warn' | 'err' | 'unread' | 'context'

export interface StatusDotProps {
  tone?: StatusDotTone
  outline?: boolean
  pulse?: boolean
  className?: string
  title?: string
}

export function StatusDot({
  tone = 'muted',
  outline = false,
  pulse = false,
  className = '',
  title
}: StatusDotProps): JSX.Element {
  const classes = [
    'pf-status-dot',
    tone !== 'muted' ? `pf-status-dot--${tone}` : '',
    outline ? 'pf-status-dot--outline' : '',
    pulse ? 'pf-status-dot--pulse' : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

  return <span className={classes} title={title} aria-hidden={title ? undefined : true} />
}

export interface StateCardProps {
  icon?: IconName
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  centered?: boolean
  className?: string
}

export function StateCard({
  icon,
  title,
  description,
  actions,
  centered = false,
  className = ''
}: StateCardProps): JSX.Element {
  const card = (
    <div className={className ? `pf-state-card ${className}` : 'pf-state-card'}>
      {icon && <Icon name={icon} size={28} className="pf-state-card-icon" />}
      <h2 className="pf-state-card-title">{title}</h2>
      {description && <p className="pf-state-card-body">{description}</p>}
      {actions && <div className="pf-state-card-actions">{actions}</div>}
    </div>
  )
  return centered ? <div className="pf-state-wrap">{card}</div> : card
}

export function Spinner({
  size = 15,
  className = ''
}: {
  size?: number
  className?: string
}): JSX.Element {
  return (
    <svg
      className={className ? `pf-spinner ${className}` : 'pf-spinner'}
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
    >
      <circle
        className="pf-spinner-track"
        cx="8"
        cy="8"
        r="6"
        strokeWidth="1.75"
      />
      <path
        className="pf-spinner-arc"
        d="M8 2a6 6 0 0 1 6 6"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function LoadingState({
  label = 'Loading…',
  className = ''
}: {
  label?: string
  className?: string
}): JSX.Element {
  return (
    <div className={className ? `pf-loading ${className}` : 'pf-loading'} role="status">
      <Spinner size={15} />
      <span>{label}</span>
    </div>
  )
}

export interface DisclosureProps {
  title: string
  className?: string
  defaultExpanded?: boolean
  children: ReactNode
}

export function Disclosure({
  title,
  className = '',
  defaultExpanded = false,
  children
}: DisclosureProps): JSX.Element {
  const [expanded, setExpanded] = useState(defaultExpanded)
  const panelId = useId()
  return (
    <div
      className={`pf-disclosure settings-disclosure${className ? ` ${className}` : ''}${
        expanded ? ' expanded' : ''
      }`}
    >
      <button
        type="button"
        className="pf-disclosure-toggle"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded((value) => !value)}
      >
        <span>{title}</span>
        <svg
          className="pf-disclosure-chevron"
          viewBox="0 0 20 20"
          aria-hidden="true"
          focusable="false"
        >
          <path className="chevron-left" d="M3 10H10" />
          <path className="chevron-right" d="M10 10H17" />
        </svg>
      </button>
      <div
        id={panelId}
        className="pf-disclosure-panel"
        inert={!expanded}
        aria-hidden={!expanded}
      >
        <div className="pf-disclosure-content">{children}</div>
      </div>
    </div>
  )
}

export function Kbd({
  className = '',
  children,
  ...rest
}: ComponentPropsWithoutRef<'kbd'>): JSX.Element {
  return (
    <kbd className={className ? `pf-kbd ${className}` : 'pf-kbd'} {...rest}>
      {children}
    </kbd>
  )
}
