import { forwardRef, type ComponentPropsWithoutRef, type JSX, type ReactNode } from 'react'
import type { IconName } from '../icons/registry.js'
import { Icon } from './Icon.js'
import { Tooltip } from './Overlays.js'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-subtle'
export type ButtonSize = 'sm' | 'md' | 'lg'

export interface ButtonProps extends Omit<ComponentPropsWithoutRef<'button'>, 'children'> {
  variant?: ButtonVariant
  size?: ButtonSize
  icon?: IconName
  iconRight?: IconName
  iconSize?: number
  active?: boolean
  block?: boolean
  ink?: boolean
  tooltip?: string
  children?: ReactNode
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'primary',
    size = 'md',
    icon,
    iconRight,
    iconSize,
    active = false,
    block = false,
    ink = false,
    tooltip,
    type = 'button',
    className = '',
    children,
    ...rest
  },
  ref
): JSX.Element {
  const resolvedIconSize = iconSize ?? (size === 'sm' ? 13 : size === 'lg' ? 16 : 14)
  const classes = [
    'pf-btn',
    `pf-btn--${variant}`,
    size !== 'md' ? `pf-btn--${size}` : '',
    active ? 'is-active' : '',
    block ? 'pf-btn--block' : '',
    ink ? 'pf-btn--ink' : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

  const button = (
    <button ref={ref} type={type} className={classes} {...rest}>
      {icon && <Icon name={icon} size={resolvedIconSize} />}
      {children !== undefined && children !== null && (
        <span className="pf-btn-label">{children}</span>
      )}
      {iconRight && <Icon name={iconRight} size={resolvedIconSize} />}
    </button>
  )

  return tooltip ? <Tooltip label={tooltip}>{button}</Tooltip> : button
})

export type IconButtonVariant = 'ghost' | 'secondary' | 'danger'
export type IconButtonSize = 'sm' | 'md' | 'lg'

export interface IconButtonProps extends ComponentPropsWithoutRef<'button'> {
  icon?: IconName
  iconSize?: number
  variant?: IconButtonVariant
  size?: IconButtonSize
  pill?: boolean
  active?: boolean
  tooltip?: string
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  {
    icon,
    iconSize,
    variant = 'ghost',
    size = 'md',
    pill = false,
    active = false,
    tooltip,
    type = 'button',
    className = '',
    children,
    ...rest
  },
  ref
): JSX.Element {
  const resolvedIconSize = iconSize ?? (size === 'sm' ? 14 : size === 'lg' ? 17 : 15)
  const classes = [
    'pf-icon-btn',
    variant !== 'ghost' ? `pf-icon-btn--${variant}` : '',
    size !== 'md' ? `pf-icon-btn--${size}` : '',
    pill ? 'pf-icon-btn--pill' : '',
    active ? 'is-active' : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

  const button = (
    <button ref={ref} type={type} className={classes} {...rest}>
      {icon ? <Icon name={icon} size={resolvedIconSize} /> : children}
    </button>
  )

  return tooltip ? <Tooltip label={tooltip}>{button}</Tooltip> : button
})
