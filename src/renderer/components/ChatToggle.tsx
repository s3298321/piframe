import type { JSX } from 'react'
import { ChatIcon } from './ChatIcon'

export default function ChatToggle({
  open,
  disabled = false,
  onClick,
  subject = 'project'
}: {
  open: boolean
  disabled?: boolean
  onClick: () => void
  subject?: string
}): JSX.Element {
  const label = disabled
    ? 'Open a file to hide Assistant'
    : open
      ? 'Close Assistant'
      : `Open Assistant (${subject})`
  return (
    <button
      type="button"
      className={`ghost chat-chip${open ? ' on' : ''}${disabled ? ' is-disabled' : ''}`}
      disabled={disabled}
      aria-disabled={disabled || undefined}
      aria-pressed={open}
      aria-label={label}
      title={label}
      onClick={disabled ? undefined : onClick}
    >
      <ChatIcon size={14} />
      <span>Assistant</span>
    </button>
  )
}
