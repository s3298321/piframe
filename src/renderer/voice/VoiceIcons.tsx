import { useId } from 'react'
import type { JSX } from 'react'

export interface VoiceIconProps {
  size?: number
  className?: string
}

export interface MicIconProps extends VoiceIconProps {
  /** Render the solid filled-capsule variant used in the voice bottom bar. */
  filled?: boolean
}

/** Microphone icon for composer dictation (outline) and voice bottom bar (filled). */
export function MicIcon({ size = 18, filled = false, className }: MicIconProps): JSX.Element {
  return (
    <svg
      viewBox="0 0 20 20"
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
      focusable="false"
      fill="none"
    >
      <rect
        x={filled ? '7.25' : '7.5'}
        y={filled ? '2' : '2.25'}
        width={filled ? '5.5' : '5'}
        height={filled ? '9.8' : '9.5'}
        rx={filled ? '2.75' : '2.5'}
        fill={filled ? 'currentColor' : 'none'}
        stroke={filled ? 'none' : 'currentColor'}
        strokeWidth={filled ? undefined : '1.65'}
      />
      <path
        d="M4.6 9.3a5.4 5.4 0 0 0 10.8 0M10 14.7v2.9M7.3 17.6h5.4"
        stroke="currentColor"
        strokeWidth={filled ? '1.75' : '1.65'}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Muted microphone icon with a crisp diagonal slash. */
export function MicOffIcon({ size = 18, filled = false, className }: MicIconProps): JSX.Element {
  const maskId = useId()
  return (
    <svg
      viewBox="0 0 20 20"
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
      focusable="false"
      fill="none"
    >
      <defs>
        <mask id={maskId}>
          <rect x="0" y="0" width="20" height="20" fill="white" />
          <path d="M2.2 2.2 17.8 17.8" stroke="black" strokeWidth="3.6" strokeLinecap="round" />
        </mask>
      </defs>
      <g mask={`url(#${maskId})`}>
        <rect
          x={filled ? '7.25' : '7.5'}
          y={filled ? '2' : '2.25'}
          width={filled ? '5.5' : '5'}
          height={filled ? '9.8' : '9.5'}
          rx={filled ? '2.75' : '2.5'}
          fill={filled ? 'currentColor' : 'none'}
          stroke={filled ? 'none' : 'currentColor'}
          strokeWidth={filled ? undefined : '1.65'}
        />
        <path
          d="M4.6 9.3a5.4 5.4 0 0 0 10.8 0M10 14.7v2.9M7.3 17.6h5.4"
          stroke="currentColor"
          strokeWidth={filled ? '1.75' : '1.65'}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
      <path
        d="M3.2 3.2 16.8 16.8"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** Solid rounded square stop icon for active dictation, pixel-centered for even circular buttons. */
export function DictationStopIcon({ size = 16, className }: VoiceIconProps): JSX.Element {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <rect x="3" y="3" width="10" height="10" rx="2" fill="currentColor" />
    </svg>
  )
}

/** Circular spinner loader icon for dictation connecting state. */
export function DictationSpinnerIcon({ size = 16, className }: VoiceIconProps): JSX.Element {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      className={className ? `dictation-spinner ${className}` : 'dictation-spinner'}
      aria-hidden="true"
      focusable="false"
    >
      <circle
        cx="8"
        cy="8"
        r="5.5"
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.25"
        strokeWidth="1.8"
      />
      <path
        d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** Vertical audio-wave bars icon for the voice-mode entry button and transition orb. */
export function VoiceModeIcon({ size = 16, className }: VoiceIconProps): JSX.Element {
  return (
    <svg
      viewBox="0 0 20 20"
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
      focusable="false"
      fill="none"
    >
      <path
        d="M3.2 8.2v3.6M6.6 5.4v9.2M10 3.2v13.6M13.4 6.1v7.8M16.8 8.3v3.4"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** Horizontal downward phone handset icon for ending voice mode. */
export function HangUpIcon({ size = 20, className }: VoiceIconProps): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M12 8.2c4.2 0 7.6 1.4 9.6 3.5.6.6.6 1.6 0 2.2l-1.2 1.2c-.6.6-1.5.7-2.2.3l-2.1-1.1c-.5-.3-.8-.8-.8-1.4v-1.2c-1-.3-2.1-.4-3.3-.4s-2.3.1-3.3.4v1.2c0 .6-.3 1.1-.8 1.4l-2.1 1.1c-.7.4-1.6.3-2.2-.3L2.4 13.9c-.6-.6-.6-1.6 0-2.2 2-2.1 5.4-3.5 9.6-3.5Z"
        fill="currentColor"
      />
    </svg>
  )
}
