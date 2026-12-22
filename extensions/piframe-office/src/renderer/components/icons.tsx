import type { JSX, ReactNode } from 'react'

const ICONS = {
  edit: (
    <>
      <path d="m16 3 5 5-12 12-6 1 1-6L16 3Zm-3 3 5 5" />
    </>
  ),
  rectangle: <rect x="3" y="5" width="18" height="14" rx="1" />,
  circle: <circle cx="12" cy="12" r="8" />,
  diagonalArrow: <path d="M4 20 20 4m-9 0h9v9" />,
  undo: <path d="m8 4-5 5 5 5M3 9h10a7 7 0 0 1 7 7v3" />,
  redo: <path d="m16 4 5 5-5 5m5-5h-10a7 7 0 0 0-7 7v3" />,
  resize: <path d="m5 19 14-14m-7 14 7-7" />,
  eraser: (
    <>
      <path d="m7 21-4.3-4.3a2.4 2.4 0 0 1 0-3.4l9.6-9.6a2.4 2.4 0 0 1 3.4 0l5.6 5.6a2.4 2.4 0 0 1 0 3.4L13 21M22 21H7M5 11l9 9" />
    </>
  ),
  warning: (
    <>
      <path d="M12 3 2 20h20L12 3Z" />
      <path d="M12 10v4m0 3h.01" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </>
  ),
  close: <path d="m6 6 12 12M6 18 18 6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  chevronUp: <path d="m18 15-6-6-6 6" />,
  chevronDown: <path d="m6 9 6 6 6-6" />,
  chevronRight: <path d="m9 6 6 6-6 6" />,
  filter: <path d="M3 5h18l-7 8v5l-4 2v-7L3 5Z" />,
  filterOff: (
    <>
      <path d="M3 5h18l-7 8v5l-4 2v-7L3 5Z" />
      <path d="M4 20 20 4" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 11a8 8 0 0 0-14.5-4.5L3 9" />
      <path d="M3 4v5h5" />
      <path d="M4 13a8 8 0 0 0 14.5 4.5L21 15" />
      <path d="M21 20v-5h-5" />
    </>
  ),
  sortAsc: (
    <>
      <path d="M12 19V5" />
      <path d="m7 10 5-5 5 5" />
    </>
  ),
  sortDesc: (
    <>
      <path d="M12 5v14" />
      <path d="m7 14 5 5 5-5" />
    </>
  ),
  more: (
    <>
      <circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none" />
    </>
  ),
  fileText: (
    <>
      <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6Z" />
      <path d="M14 3v6h6M9 13h6M9 17h6" />
    </>
  ),
  check: <path d="m5 12 4 4L19 6" />,
  sparkles: (
    <>
      <path d="M12 5l1.9 5.1L19 12l-5.1 1.9L12 19l-1.9-5.1L5 12l5.1-1.9L12 5Z" />
    </>
  ),
  lock: (
    <>
      <rect x="4" y="10" width="16" height="11" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3" />
    </>
  )
} satisfies Record<string, ReactNode>

export type WorkspaceIconName = keyof typeof ICONS

/** Crisp 24x24 stroke SVG icon matching opencourse-notebook's ActionButton iconography. */
export function WorkspaceIcon({
  name,
  className = 'workspace-icon',
  size = 14
}: {
  name: WorkspaceIconName
  className?: string
  size?: number
}): JSX.Element {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {ICONS[name]}
    </svg>
  )
}
