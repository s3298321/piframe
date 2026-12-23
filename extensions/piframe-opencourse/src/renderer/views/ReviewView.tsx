import { useEffect, useRef, useState, type JSX } from 'react'
import { Badge, Banner, Button, Icon, Kbd } from '@piframe/ui/react'
import type { ReviewAnswer, ReviewRating, ReviewSession } from '../../shared/types'
import { Html } from '../components/Html'
import { ratingLabels } from '../review-display'
import type { Screen } from '../routes'
import type { OpenCourseClient } from '../rpc-client'

const ratings: ReviewRating[] = ['again', 'hard', 'good', 'easy']

export function ReviewView({
  initialSession,
  from,
  client,
  navigate
}: {
  initialSession: ReviewSession
  from?: Screen
  client: OpenCourseClient
  navigate: (screen: Screen) => void
}): JSX.Element {
  const [session, setSession] = useState(initialSession)
  const [answer, setAnswer] = useState<ReviewAnswer | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const working = useRef(false)
  const mountedSession = useRef<string | null>(null)
  const primary = useRef<HTMLButtonElement>(null)
  const answerHeading = useRef<HTMLHeadingElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const summaryHeading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    const id = initialSession.id
    mountedSession.current = id
    return () => {
      mountedSession.current = null
      queueMicrotask(() => {
        if (mountedSession.current !== id) void client.endReview(id).catch(() => undefined)
      })
    }
  }, [client, initialSession.id])

  useEffect(() => {
    if (busy) return
    if (!session.card) summaryHeading.current?.focus()
    else if (answer) answerHeading.current?.focus()
    else {
      if (content.current) content.current.scrollTop = 0
      primary.current?.focus({ preventScroll: true })
    }
  }, [session.card?.id, answer, busy])

  const reveal = async (): Promise<void> => {
    if (working.current || !session.card || answer) return
    working.current = true
    setBusy(true)
    setError('')
    try {
      const result = await client.revealReviewAnswer(session.id, session.card.id)
      if (mountedSession.current === session.id) setAnswer(result)
    } catch (err) {
      if (mountedSession.current === session.id) setError((err as Error).message)
    } finally {
      working.current = false
      if (mountedSession.current === session.id) setBusy(false)
    }
  }

  const rate = async (rating: ReviewRating): Promise<void> => {
    if (working.current || !session.card || !answer) return
    working.current = true
    setBusy(true)
    setError('')
    try {
      const next = await client.rateReviewCard(session.id, session.card.id, rating)
      if (mountedSession.current === session.id) {
        setSession(next)
        setAnswer(null)
      }
    } catch (err) {
      if (mountedSession.current === session.id) setError((err as Error).message)
    } finally {
      working.current = false
      if (mountedSession.current === session.id) setBusy(false)
    }
  }

  const exit = (): void => {
    if (working.current) return
    navigate(
      from ??
        (session.target.kind === 'document'
          ? { name: 'documentOverview', documentId: session.target.id }
          : { name: 'course', courseId: session.courseId })
    )
  }

  useEffect(() => {
    const key = (event: KeyboardEvent): void => {
      if (
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        (event.target instanceof HTMLElement &&
          event.target.closest('input, textarea, select, [contenteditable="true"]'))
      ) {
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        exit()
      } else if (event.code === 'Space' && session.card && !answer) {
        event.preventDefault()
        void reveal()
      } else if (answer && ['1', '2', '3', '4'].includes(event.key)) {
        event.preventDefault()
        void rate(ratings[Number(event.key) - 1]!)
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [session, answer])

  return (
    <section className="review-screen" aria-label="Flashcard review" aria-busy={busy}>
      <header className="review-header">
        <div className="review-heading">
          <span className="review-emblem">
            <Icon name="review" />
          </span>
          <div>
            <span className="review-label">Flashcard review</span>
            <strong>{session.title}</strong>
          </div>
        </div>
        <Button
          icon={session.card ? 'close' : 'left'}
          variant="ghost"
          className="review-exit"
          disabled={busy}
          onClick={exit}
        >
          {session.card
            ? 'End review'
            : session.target.kind === 'document'
              ? 'Back to document'
              : 'Back to course'}
        </Button>
      </header>

      <div className="review-progress">
        <div className="review-progress-meta">
          <span role="status">
            {session.reviewed} / {session.total} reviewed
          </span>
        </div>
        <div
          className="review-progress-track"
          role="progressbar"
          aria-label="Review progress"
          aria-valuemin={0}
          aria-valuemax={session.total}
          aria-valuenow={session.reviewed}
        >
          <span style={{ width: `${session.total ? (session.reviewed / session.total) * 100 : 0}%` }} />
        </div>
      </div>

      {error && (
        <Banner tone="err" className="review-error" onDismiss={() => setError('')}>
          {error} Your saved ratings are retained.
        </Banner>
      )}

      <div className="review-content scroll" ref={content}>
        {session.card ? (
          <article
            className={`review-card${answer ? ' is-revealed' : ''}`}
            key={session.card.id}
            aria-label={`Card ${session.reviewed + 1} of ${session.total}`}
          >
            <div className="review-card-meta">
              <span>{session.card.sourceLabel ?? session.card.lessonTitle}</span>
              <span className="review-card-number">
                Card {session.reviewed + 1} of {session.total}
              </span>
            </div>
            <div className="review-question">
              <div className="review-question-label">
                <span className="review-label">Question</span>
                {session.card.early && <Badge tone="warn">Early review</Badge>}
              </div>
              <Html className="prose" lesson source={session.card.question} />
              {session.card.image && (
                <img
                  className="review-image"
                  src={session.card.image.src}
                  alt={session.card.image.alt ?? ''}
                />
              )}
            </div>
            {answer && (
              <div className="review-answer">
                <h2 className="review-label" ref={answerHeading} tabIndex={-1}>
                  Answer
                </h2>
                <Html className="prose" lesson source={answer.answer} />
              </div>
            )}
          </article>
        ) : (
          <div className="review-complete">
            <div className="review-complete-icon">
              <Icon name="check" />
            </div>
            <h1 ref={summaryHeading} tabIndex={-1}>
              Review complete
            </h1>
            <div className="review-result-counts">
              {ratings.map((rating) => (
                <div className={`rating-${rating}`} key={rating}>
                  <strong>{session.ratings[rating]}</strong>
                  <span>{ratingLabels[rating]}</span>
                </div>
              ))}
            </div>
            <Button icon="left" variant="primary" onClick={exit}>
              {session.target.kind === 'document' ? 'Back to document' : 'Back to course'}
            </Button>
          </div>
        )}
      </div>

      {session.card && (
        <footer className="review-controls">
          {answer ? (
            <div className="review-rating-panel">
              <div className="review-ratings">
                {ratings.map((rating, index) => (
                  <button
                    key={rating}
                    type="button"
                    className={`secondary rating-${rating}`}
                    disabled={busy}
                    aria-label={ratingLabels[rating]}
                    aria-keyshortcuts={String(index + 1)}
                    onClick={() => void rate(rating)}
                  >
                    <strong>
                      <span className="review-rating-name">
                        <span className="review-rating-dot" />
                        {ratingLabels[rating]}
                      </span>
                      <Kbd>{index + 1}</Kbd>
                    </strong>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="review-reveal">
              <Button
                icon="eye"
                variant="primary"
                size="lg"
                ref={primary}
                disabled={busy}
                aria-keyshortcuts="Space"
                onClick={() => void reveal()}
              >
                <span className="review-reveal-inner">
                  <span>{busy ? 'Revealing…' : 'Reveal answer'}</span>
                  <Kbd aria-hidden="true">Space</Kbd>
                </span>
              </Button>
            </div>
          )}
          <div className="review-shortcuts">
            <span>
              <Kbd>{answer ? '1–4' : 'Space'}</Kbd> {answer ? 'to rate' : 'to reveal'}
            </span>
            <span>
              <Kbd>Esc</Kbd> to end review
            </span>
          </div>
        </footer>
      )}
    </section>
  )
}
