/**
 * Inline Pi sidechat block renderer for `propose_flashcards`.
 * Lets the learner preview, approve (Save), or dismiss individual proposed flashcards
 * right inside the chat stream before they are written to `flashcards.json`.
 */
import { useMemo, useState, type JSX } from 'react'
import { createRoot } from 'react-dom/client'
import { createStyleManager } from '@piframe/ui/core'
import { Badge, Banner, Button, Icon } from '@piframe/ui/react'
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
  border-radius: var(--pf-radius-lg);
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
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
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
  border-radius: var(--pf-radius-md);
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
.oc-fc-label + .oc-fc-prose + .oc-fc-label {
  margin-top: 0.35rem;
}
.oc-fc-item-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.2rem;
}
.oc-fc-item-head .oc-fc-label {
  margin-bottom: 0;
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
.oc-fc-btn-selected-save {
  background: var(--ok-bg);
  border-color: var(--ok-border);
  color: var(--ok);
}
.oc-fc-btn-selected-dismiss {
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
`

const blockStyles = createStyleManager(STYLE_ID, BLOCK_CSS)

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
  const [error, setError] = useState<string | null>(null)

  const saveCount = payload.cards.filter((c) => decisions[c.id] === 'save').length

  const submit = async (override?: Record<string, 'save' | 'dismiss'>): Promise<void> => {
    if (submitting || !ctx.respond) return
    setSubmitting(true)
    setError(null)
    try {
      await ctx.respond({ decisions: override ?? decisions })
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="oc-fc-block" role="region" aria-label="Flashcard proposal">
      <div className="oc-fc-head">
        <div>
          <div className="oc-fc-title">
            <Icon name="review" size={14} />
            <span>Proposed Flashcards</span>
          </div>
          <div className="oc-fc-sub">
            {payload.target.kind === 'document' ? 'Document' : 'Course'}: {payload.targetTitle}
          </div>
        </div>
        <Badge>{payload.cards.length} cards</Badge>
      </div>

      {error && (
        <Banner tone="err" onDismiss={() => setError(null)}>
          {error}
        </Banner>
      )}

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
              <div className="oc-fc-label">Answer</div>
              <MemoHtml source={card.answer} />
              <div className="oc-fc-item-actions">
                <Button
                  variant="secondary"
                  size="sm"
                  icon="check"
                  className={state === 'save' ? 'oc-fc-btn-selected-save' : undefined}
                  disabled={submitting}
                  onClick={() => setDecisions((prev) => ({ ...prev, [card.id]: 'save' }))}
                >
                  Save
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  icon="close"
                  className={state === 'dismiss' ? 'oc-fc-btn-selected-dismiss' : undefined}
                  disabled={submitting}
                  onClick={() => setDecisions((prev) => ({ ...prev, [card.id]: 'dismiss' }))}
                >
                  Dismiss
                </Button>
              </div>
            </div>
          )
        })}
      </div>

      <div className="oc-fc-foot">
        <Button
          variant="secondary"
          size="sm"
          disabled={submitting}
          onClick={() => {
            const allDismiss = Object.fromEntries(payload.cards.map((c) => [c.id, 'dismiss' as const]))
            void submit(allDismiss)
          }}
        >
          Dismiss all
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={submitting}
          onClick={() => void submit()}
        >
          {submitting
            ? 'Saving…'
            : saveCount === 0
              ? 'Dismiss all'
              : `Confirm (${saveCount} saved)`}
        </Button>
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
            <Icon name="review" size={14} />
            <span>
              {details.cancelled
                ? 'Flashcard proposal cancelled'
                : `Saved ${details.savedCount ?? 0} flashcard${details.savedCount === 1 ? '' : 's'}`}
            </span>
          </div>
          {details.targetTitle && <div className="oc-fc-sub">{details.targetTitle}</div>}
        </div>
        {details.cancelled && <Badge tone="warn">Cancelled</Badge>}
      </div>
      {cards.length > 0 && (
        <div className="oc-fc-list">
          {cards.map((card) => (
            <div
              key={card.id}
              className={`oc-fc-item ${card.decision === 'saved' ? 'saved' : 'dismissed'}`}
            >
              <div className="oc-fc-item-head">
                <div className="oc-fc-label">Question</div>
                <Badge tone={card.decision === 'saved' ? 'ok' : 'neutral'}>
                  {card.decision === 'saved' ? 'Saved' : 'Dismissed'}
                </Badge>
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
  const removeStyles = blockStyles.acquire()
  const root = createRoot(container)
  root.render(<FlashcardBlockRoot ctx={ctx} />)
  return () => {
    root.unmount()
    removeStyles()
  }
}
