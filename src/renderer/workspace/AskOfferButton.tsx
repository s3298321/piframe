import type { JSX } from 'react'
import type { ChatQuote } from '@shared/types'

export interface FloatingAskOffer {
  quote: ChatQuote
  x: number
  y: number
  onAttach?: () => void
}

/**
 * Floating "Ask about this" pill button anchored above a text selection.
 * Uses `onMouseDown={e => e.preventDefault()}` so clicking never collapses the selection first.
 */
export function AskOfferButton({
  offer,
  onAttach
}: {
  offer: FloatingAskOffer | null
  onAttach: (quote: ChatQuote) => void
}): JSX.Element | null {
  if (!offer) return null
  const clampedX = Math.min(Math.max(offer.x, 72), Math.max(72, window.innerWidth - 72))
  const clampedY = Math.max(52, offer.y)

  return (
    <button
      type="button"
      className="ask-about"
      style={{ left: clampedX, top: clampedY }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        offer.onAttach?.()
        onAttach(offer.quote)
      }}
    >
      Ask about this
    </button>
  )
}
