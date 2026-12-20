import type { JSX } from 'react'
import { ChatIcon } from './ChatIcon'

export default function ChatToggle({
  open,
  onClick,
  subject = 'vault'
}: {
  open: boolean
  onClick: () => void
  subject?: string
}): JSX.Element {
  const label = open ? 'Close Assistant' : `Open Assistant (${subject})`
  return (
    <button
      type="button"
      className={`ghost chat-chip${open ? ' on' : ''}`}
      aria-pressed={open}
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <ChatIcon size={14} />
      <span>Assistant</span>
    </button>
  )
}
