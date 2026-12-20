import type { JSX } from 'react'

export interface PiframeLogoProps {
  size?: number
  className?: string
  decorative?: boolean
}

/**
 * 4×4 modular Layered Frames mark for piframe, inspired by Pi's 4×4 tricolor block grid.
 */
export function PiframeLogo({
  size = 20,
  className = '',
  decorative = false
}: PiframeLogoProps): JSX.Element {
  return (
    <svg
      className={className ? `piframe-logo ${className}` : 'piframe-logo'}
      width={size}
      height={size}
      viewBox="0 0 4 4"
      shapeRendering="crispEdges"
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : 'piframe'}
      aria-hidden={decorative ? true : undefined}
    >
      {!decorative && <title>piframe</title>}
      <rect x="0" y="0" width="2" height="1" fill="var(--logo-coral, #f08f88)" />
      <rect x="0" y="1" width="1" height="1" fill="var(--logo-coral, #f08f88)" />
      <rect x="1" y="1" width="2" height="1" fill="var(--logo-blue, #4d9abf)" />
      <rect x="1" y="2" width="1" height="1" fill="var(--logo-blue, #4d9abf)" />
      <rect x="2" y="2" width="2" height="2" fill="var(--logo-yellow, #f1be58)" />
    </svg>
  )
}

export default PiframeLogo
