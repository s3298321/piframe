import type { JSX, ReactNode } from 'react'
import { Button } from './Button.js'
import { Switch } from './Forms.js'

export function SettingsStack({
  className = '',
  children
}: {
  className?: string
  children: ReactNode
}): JSX.Element {
  return (
    <div className={className ? `pf-settings-stack ${className}` : 'pf-settings-stack'}>
      {children}
    </div>
  )
}

export interface SettingsHeaderProps {
  title: ReactNode
  lead?: ReactNode
  actions?: ReactNode
  className?: string
}

export function SettingsHeader({
  title,
  lead,
  actions,
  className = ''
}: SettingsHeaderProps): JSX.Element {
  return (
    <div className={className ? `pf-settings-header ${className}` : 'pf-settings-header'}>
      <div className="pf-settings-header-text">
        <h3>{title}</h3>
        {lead && <p className="pf-settings-lead">{lead}</p>}
      </div>
      {actions}
    </div>
  )
}

export interface SettingsScopeSwitchProps<T extends string = 'project' | 'user'> {
  value: T
  onChange: (scope: T) => void
  projectScopeValue?: T
  globalScopeValue?: T
  projectLabel?: string
  globalLabel?: string
  ariaLabel?: string
  disabled?: boolean
  projectDisabled?: boolean
}

export function SettingsScopeSwitch<T extends string = 'project' | 'user'>({
  value,
  onChange,
  projectScopeValue = 'project' as T,
  globalScopeValue = 'user' as T,
  projectLabel = 'This Project',
  globalLabel = 'Global',
  ariaLabel = 'Settings scope',
  disabled = false,
  projectDisabled = false
}: SettingsScopeSwitchProps<T>): JSX.Element {
  return (
    <div className="pf-settings-scope-switch" role="group" aria-label={ariaLabel}>
      <Button
        icon="folder"
        variant={value === projectScopeValue ? 'primary' : 'secondary'}
        aria-pressed={value === projectScopeValue}
        disabled={disabled || projectDisabled}
        onClick={() => onChange(projectScopeValue)}
      >
        {projectLabel}
      </Button>
      <Button
        icon="globe"
        variant={value === globalScopeValue ? 'primary' : 'secondary'}
        aria-pressed={value === globalScopeValue}
        disabled={disabled}
        onClick={() => onChange(globalScopeValue)}
      >
        {globalLabel}
      </Button>
    </div>
  )
}

export interface SettingsCardProps {
  tone?: 'default' | 'ok' | 'err'
  disabled?: boolean
  className?: string
  children: ReactNode
}

export function SettingsCard({
  tone = 'default',
  disabled = false,
  className = '',
  children
}: SettingsCardProps): JSX.Element {
  const classes = [
    'pf-settings-card',
    'settings-card',
    tone === 'ok' ? 'pf-settings-card--ok' : '',
    tone === 'err' ? 'pf-settings-card--err' : '',
    disabled ? 'pf-settings-card--disabled' : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

  return <div className={classes}>{children}</div>
}

export interface SettingsSectionProps {
  className?: string
  children: ReactNode
}

export function SettingsSection({
  className = '',
  children
}: SettingsSectionProps): JSX.Element {
  return (
    <div className={className ? `pf-settings-section ${className}` : 'pf-settings-section'}>
      {children}
    </div>
  )
}

export interface SettingsRowProps {
  title: ReactNode
  description?: ReactNode
  align?: 'center' | 'top'
  className?: string
  children?: ReactNode
}

export function SettingsRow({
  title,
  description,
  align = 'center',
  className = '',
  children
}: SettingsRowProps): JSX.Element {
  return (
    <div
      className={[
        'pf-settings-row',
        align === 'top' ? 'pf-settings-row--top' : '',
        className
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="pf-settings-row-info">
        <div className="pf-settings-row-title">{title}</div>
        {description && <p className="pf-settings-row-desc">{description}</p>}
      </div>
      {children && <div className="pf-settings-row-actions">{children}</div>}
    </div>
  )
}

export interface SettingsToggleRowProps {
  title: ReactNode
  description?: ReactNode
  checked: boolean
  disabled?: boolean
  ariaLabel?: string
  onCheckedChange: (checked: boolean) => void
}

export function SettingsToggleRow({
  title,
  description,
  checked,
  disabled = false,
  ariaLabel,
  onCheckedChange
}: SettingsToggleRowProps): JSX.Element {
  return (
    <div className="pf-settings-toggle-row">
      <div className="pf-settings-row-info">
        <div className="pf-settings-row-title">{title}</div>
        {description && <p className="pf-settings-row-desc">{description}</p>}
      </div>
      <Switch
        checked={checked}
        disabled={disabled}
        aria-label={ariaLabel ?? (typeof title === 'string' ? title : undefined)}
        onCheckedChange={onCheckedChange}
      />
    </div>
  )
}

export function SettingsDivider({ className = '' }: { className?: string }): JSX.Element {
  return <div className={className ? `pf-settings-divider ${className}` : 'pf-settings-divider'} />
}
