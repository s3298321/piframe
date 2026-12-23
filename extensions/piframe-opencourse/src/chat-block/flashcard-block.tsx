/**
 * Inline Pi sidechat block renderer for `propose_flashcards`.
 * Lets the learner preview, approve (Save), or dismiss individual proposed flashcards
 * right inside the chat stream before they are written to `flashcards.json`.
 */
import { useMemo, useState, type JSX } from 'react'
import { createRoot } from 'react-dom/client'
import type { ChatBlockContext, FlashcardProposalPayload } from '../shared/types'
import { renderMarkdown } from '../core/markdown'

interface CompletedProposalDetails {
  target?: { kind: 'course' | 'document'; id: string }
  targetTitle?: string
  cards?: Array<{ id: string; question: string; answer: string; decision?: 'saved' | 'dismissed' }>
  savedCount?: number
  dismissedCount?: number
  cancelled?: boolean
}

const STYLE_ID = 'piframe-opencourse-flashcard-block-css'
const BLOCK_CSS = `
.oc-fc-block {
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--card);
  padding: 0.75rem 0.85rem;
  color: var(--fg);
  font-size: 0.9rem;
}
.oc-fc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.6rem;
}
.oc-fc-title {
  font-weight: 600;
  font-size: 0.9rem;
}
.oc-fc-sub {
  color: var(--muted);
  font-size: 0.78rem;
}
.oc-fc-list {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.oc-fc-item {
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  padding: 0.55rem 0.7rem;
  transition: opacity 0.15s ease, border-color 0.15s ease;
}
.oc-fc-item.dismissed {
  opacity: 0.55;
}
.oc-fc-item.saved {
  border-color: var(--ok-border);
}
.oc-fc-label {
  font-size: 0.7rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
  margin-bottom: 0.15rem;
}
.oc-fc-prose p {
  margin: 0.2rem 0;
}
.oc-fc-item-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.4rem;
  margin-top: 0.45rem;
}
.oc-fc-btn {
  border: 1px solid var(--border);
  background: var(--chip-bg);
  color: var(--fg);
  border-radius: 6px;
  padding: 0.25rem 0.6rem;
  font-size: 0.78rem;
  cursor: pointer;
}
.oc-fc-btn:hover:not(:disabled) {
  border-color: var(--accent);
}
.oc-fc-btn.primary {
  background: var(--accent);
  color: var(--accent-fg);
  border-color: transparent;
}
.oc-fc-btn.selected-save {
  background: var(--ok-bg);
  border-color: var(--ok-border);
  color: var(--ok);
}
.oc-fc-btn.selected-dismiss {
  background: var(--err-bg);
  border-color: var(--err-border);
  color: var(--err);
}
.oc-fc-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-top: 0.7rem;
  padding-top: 0.55rem;
  border-top: 1px solid var(--border);
}
.oc-fc-badge {
  font-size: 0.75rem;
  padding: 0.15rem 0.45rem;
  border-radius: 999px;
  border: 1px solid var(--border);
}
.oc-fc-badge.saved {
  background: var(--ok-bg);
  border-color: var(--ok-border);
  color: var(--ok);
}
.oc-fc-badge.dismissed {
  color: var(--muted);
}
`

function ensureBlockStyles(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return
  const style = doc.createElement('style')
  style.id = STYLE_ID
  style.textContent = BLOCK_CSS
  doc.head.appendChild(style)
}

function MemoHtml({ source }: { source: string }): JSX.Element {
  const html = useMemo(() => ({ __html: renderMarkdown(source) }), [source])
  return <div className="oc-fc-prose" dangerouslySetInnerHTML={html} />
}

function PendingProposalView({
  payload,
  ctx
}: {
  payload: FlashcardProposalPayload
  ctx: ChatBlockContext
}): JSX.Element {
  const [decisions, setDecisions] = useState<Record<string, 'save' | 'dismiss'>>(() =>
    Object.fromEntries(payload.cards.map((c) => [c.id, 'save' as const]))
  )
  const [submitting, setSubmitting] = useState(false)

  const saveCount = payload.cards.filter((c) => decisions[c.id] === 'save').length

  const submit = async (override?: Record<string, 'save' | 'dismiss'>): Promise<void> => {
    if (submitting || !ctx.respond) return
    setSubmitting(true)
    try {
      await ctx.respond({ decisions: override ?? decisions })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="oc-fc-block" role="region" aria-label="Flashcard proposal">
      <div className="oc-fc-head">
        <div>
          <div className="oc-fc-title">Proposed Flashcards</div>
          <div className="oc-fc-sub">
            {payload.target.kind === 'document' ? 'Document' : 'Course'}: {payload.targetTitle}
          </div>
        </div>
        <span className="oc-fc-sub">{payload.cards.length} cards</span>
      </div>

      <div className="oc-fc-list">
        {payload.cards.map((card) => {
          const state = decisions[card.id] ?? 'save'
          return (
            <div
              key={card.id}
              className={`oc-fc-item ${state === 'save' ? 'saved' : 'dismissed'}`}
            >
              <div className="oc-fc-label">Question</div>
              <MemoHtml source={card.question} />
              <div className="oc-fc-label" style={{ marginTop: '0.35rem' }}>
                Answer
              </div>
              <MemoHtml source={card.answer} />
              <div className="oc-fc-item-actions">
                <button
                  type="button"
                  className={`oc-fc-btn${state === 'save' ? ' selected-save' : ''}`}
                  disabled={submitting}
                  onClick={() => setDecisions((prev) => ({ ...prev, [card.id]: 'save' }))}
                >
                  Save
                </button>
                <button
                  type="button"
                  className={`oc-fc-btn${state === 'dismiss' ? ' selected-dismiss' : ''}`}
                  disabled={submitting}
                  onClick={() => setDecisions((prev) => ({ ...prev, [card.id]: 'dismiss' }))}
                >
                  Dismiss
                </button>
              </div>
            </div>
          )
        })}
      </div>

      <div className="oc-fc-foot">
        <button
          type="button"
          className="oc-fc-btn"
          disabled={submitting}
          onClick={() => {
            const allDismiss = Object.fromEntries(payload.cards.map((c) => [c.id, 'dismiss' as const]))
            void submit(allDismiss)
          }}
        >
          Dismiss all
        </button>
        <button
          type="button"
          className="oc-fc-btn primary"
          disabled={submitting}
          onClick={() => void submit()}
        >
          {submitting
            ? 'Saving…'
            : saveCount === 0
              ? 'Dismiss all'
              : `Confirm (${saveCount} saved)`}
        </button>
      </div>
    </div>
  )
}

function CompletedProposalView({ details }: { details: CompletedProposalDetails }): JSX.Element {
  const cards = details.cards ?? []
  return (
    <div className="oc-fc-block" role="region" aria-label="Flashcard proposal summary">
      <div className="oc-fc-head">
        <div>
          <div className="oc-fc-title">
            {details.cancelled
              ? 'Flashcard proposal cancelled'
              : `Saved ${details.savedCount ?? 0} flashcard${details.savedCount === 1 ? '' : 's'}`}
          </div>
          {details.targetTitle && <div className="oc-fc-sub">{details.targetTitle}</div>}
        </div>
      </div>
      {cards.length > 0 && (
        <div className="oc-fc-list">
          {cards.map((card) => (
            <div
              key={card.id}
              className={`oc-fc-item ${card.decision === 'saved' ? 'saved' : 'dismissed'}`}
            >
              <div className="oc-fc-head" style={{ marginBottom: '0.2rem' }}>
                <div className="oc-fc-label" style={{ marginBottom: 0 }}>
                  Question
                </div>
                <span className={`oc-fc-badge ${card.decision === 'saved' ? 'saved' : 'dismissed'}`}>
                  {card.decision === 'saved' ? 'Saved' : 'Dismissed'}
                </span>
              </div>
              <MemoHtml source={card.question} />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function FlashcardBlockRoot({ ctx }: { ctx: ChatBlockContext }): JSX.Element {
  if (ctx.mode === 'pending' && ctx.request?.payload) {
    return (
      <PendingProposalView
        payload={ctx.request.payload as FlashcardProposalPayload}
        ctx={ctx}
      />
    )
  }
  const details = (ctx.details ?? {}) as CompletedProposalDetails
  return <CompletedProposalView details={details} />
}

export default function mount(container: HTMLElement, ctx: ChatBlockContext): () => void {
  ensureBlockStyles(container.ownerDocument)
  const root = createRoot(container)
  root.render(<FlashcardBlockRoot ctx={ctx} />)
  return () => {
    root.unmount()
  }
}
