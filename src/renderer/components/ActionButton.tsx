import { forwardRef, type ComponentPropsWithoutRef, type JSX } from 'react'
import {
  Button,
  Icon as UiIcon,
  isIconName,
  type ButtonSize,
  type ButtonVariant,
  type IconName
} from '@piframe/ui/react'

export type ActionIcon = IconName

export function isActionIcon(name: string | undefined): name is ActionIcon {
  return isIconName(name)
}

/** One of the canonical `@piframe/ui` icons on its own. */
export function Icon({
  name,
  className = 'action-button-icon',
  size = 14
}: {
  name: ActionIcon
  className?: string
  size?: number
}): JSX.Element {
  return <UiIcon name={name} size={size} className={className} />
}

type Props = ComponentPropsWithoutRef<'button'> & {
  icon: ActionIcon
  variant?: ButtonVariant
  size?: ButtonSize
}

function resolveVariant(explicit: ButtonVariant | undefined, className: string): {
  variant: ButtonVariant
  restClass: string
} {
  const tokens = className.split(/\s+/).filter(Boolean)
  if (explicit) {
    return { variant: explicit, restClass: tokens.join(' ') }
  }
  const hasSecondary = tokens.includes('secondary')
  const hasGhost = tokens.includes('ghost')
  const hasDanger = tokens.includes('danger')
  let variant: ButtonVariant = 'primary'
  if (hasGhost) variant = 'ghost'
  else if (hasSecondary && hasDanger) variant = 'danger-subtle'
  else if (hasDanger) variant = 'danger'
  else if (hasSecondary) variant = 'secondary'
  const rest = tokens.filter((t) => t !== 'secondary' && t !== 'ghost' && t !== 'danger' && t !== 'primary')
  return { variant, restClass: rest.join(' ') }
}

/** Compact action button backed by `@piframe/ui/react` `<Button />`. */
const ActionButton = forwardRef<HTMLButtonElement, Props>(function ActionButton(
  { icon, variant, size = 'md', className = '', children, ...props },
  ref
): JSX.Element {
  const resolved = resolveVariant(variant, className)
  return (
    <Button
      ref={ref}
      icon={icon}
      variant={resolved.variant}
      size={size}
      className={`action-button ${resolved.restClass}`.trim()}
      {...props}
    >
      {children}
    </Button>
  )
})

export default ActionButton
