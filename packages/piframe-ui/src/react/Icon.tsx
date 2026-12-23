import { createElement, type JSX } from 'react'
import { ICON_REGISTRY, type IconName } from '../icons/registry.js'

export interface IconProps {
  name: IconName
  size?: number
  className?: string
  strokeWidth?: number
}

/** Crisp 24×24 stroke SVG icon from the canonical `@piframe/ui` registry. */
export function Icon({
  name,
  size = 14,
  className,
  strokeWidth = 1.7
}: IconProps): JSX.Element {
  const shapes = ICON_REGISTRY[name]
  return (
    <svg
      className={className ? `pf-icon ${className}` : 'pf-icon'}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {shapes.map((shape, index) =>
        createElement(shape.tag, { key: index, ...shape.attrs })
      )}
    </svg>
  )
}
