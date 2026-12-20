import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import type {
  UserQuestion,
  UserQuestionAnswer,
  UserQuestionAnswers,
  UserQuestionBatch,
  UserQuestionProgress,
  UserQuestionStep
} from '@shared/types'
import { Icon } from '../components/ActionButton'

export interface UserQuestionsProps {
  batch: UserQuestionBatch
  pending: boolean
  disabled: boolean
  progress?: UserQuestionProgress
  saved?: UserQuestionAnswers
  advance?: (step: UserQuestionStep) => Promise<UserQuestionProgress>
  submit?: (response: UserQuestionAnswers, revision: number) => Promise<boolean>
}

function AnswerFields({
  question,
  answer,
  update,
  pick
}: {
  question: UserQuestion
  answer: UserQuestionAnswer
  update: (answer: UserQuestionAnswer) => void
  pick: (answer: UserQuestionAnswer) => void
}): JSX.Element {
  if (question.kind === 'text') {
    return (
      <textarea
        rows={3}
        maxLength={2500}
        aria-label={question.prompt}
        placeholder="Your answer…"
        value={answer.text ?? ''}
        onChange={(event) => update({ id: question.id, text: event.target.value })}
      />
    )
  }

  const multi = question.kind === 'multiple'
  const options = question.options ?? []
  const selected = answer.selected ?? []
  const customSelected = Boolean(answer.text?.trim())

  return (
    <div className="ask-question-options">
      {options.map((option, index) =>
        multi ? (
          <label
            className="ask-question-option"
            key={option.id}
            data-selected={selected.includes(option.id)}
          >
            <input
              type="checkbox"
              checked={selected.includes(option.id)}
              onChange={(event) =>
                update({
                  id: question.id,
                  text: answer.text,
                  selected: event.target.checked
                    ? [...selected, option.id]
                    : selected.filter((id) => id !== option.id)
                })
              }
            />
            <span className="ask-option-mark" aria-hidden="true" />
            <span>{option.label}</span>
          </label>
        ) : (
          <button
            type="button"
            className="ask-question-option"
            key={option.id}
            data-selected={selected.includes(option.id)}
            onClick={() => pick({ id: question.id, selected: [option.id] })}
          >
            <span className="ask-option-number">{index + 1}.</span>
            <span>{option.label}</span>
          </button>
        )
      )}
      <label className="ask-question-option ask-custom-option" data-selected={customSelected}>
        {multi ? (
          <span className="ask-option-mark" aria-hidden="true" />
        ) : (
          <span className="ask-option-number" aria-hidden="true">
            {options.length + 1}.
          </span>
        )}
        <input
          className="ask-custom-input"
          type="text"
          aria-label="Your own answer"
          placeholder="Your own answer…"
          maxLength={2500}
          value={answer.text ?? ''}
          onChange={(event) =>
            update({
              id: question.id,
              text: event.target.value,
              selected: multi ? selected : []
            })
          }
        />
      </label>
    </div>
  )
}

function PreviousQuestionButton({
  disabled,
  onClick
}: {
  disabled: boolean
  onClick: () => void
}): JSX.Element {
  return (
    <button
      type="button"
      className="ask-question-back"
      aria-label="Previous question"
      title="Previous question"
      disabled={disabled}
      onClick={onClick}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="m10 3-5 5 5 5"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  )
}

function SavedQuestions({
  batch,
  saved
}: Pick<UserQuestionsProps, 'batch' | 'saved'>): JSX.Element | null {
  const [index, setIndex] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const panelId = useId()
  const question = batch.questions[index]
  if (!question) return null
  const answer = saved?.answers.find((a) => a.id === question.id)
  const labels =
    question.options?.filter((o) => answer?.selected?.includes(o.id)).map((o) => o.label) ?? []
  const text =
    saved?.skip || answer?.skipped
      ? 'Skipped'
      : [...labels, answer?.text].filter(Boolean).join('; ') || 'Unanswered'

  return (
    <div
      className={`ask-questions ask-question-history${expanded ? ' expanded' : ''}`}
      data-ask="none"
    >
      <button
        type="button"
        className="ask-question-history-toggle"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded((value) => !value)}
      >
        <span>
          Questions <span className="ask-question-count">· {batch.questions.length}</span>
        </span>
        <svg className="ask-question-chevron" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
          <path className="chevron-left" d="M3 10H10" />
          <path className="chevron-right" d="M10 10H17" />
        </svg>
      </button>
      <div id={panelId} className="ask-question-history-panel" inert={!expanded} aria-hidden={!expanded}>
        <div className="ask-question-history-content">
          <div className="ask-question-page" key={question.id}>
            <p className="ask-question-position">
              Question {index + 1} of {batch.questions.length}
            </p>
            <p className="ask-question-prompt">{question.prompt}</p>
            <p className="ask-saved-answer">{text}</p>
          </div>
          {batch.questions.length > 1 && (
            <div className="ask-question-actions">
              <PreviousQuestionButton disabled={index === 0} onClick={() => setIndex(index - 1)} />
              <button
                type="button"
                className="action-button ghost"
                disabled={index === batch.questions.length - 1}
                onClick={() => setIndex(index + 1)}
              >
                Next
                <Icon name="chevronRight" />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function QuestionWizard({
  batch,
  progress,
  disabled,
  advance,
  submit
}: UserQuestionsProps): JSX.Element | null {
  const [confirmed, setConfirmed] = useState(progress)
  const latest = (progress?.revision ?? 0) >= (confirmed?.revision ?? 0) ? progress : confirmed
  const revision = latest?.revision ?? 0
  const answers = latest?.answers ?? []
  const [position, setPosition] = useState<{ index: number; revision: number }>()
  const rawIndex = position?.revision === revision ? position.index : answers.length
  const index = Math.min(Math.max(0, rawIndex), Math.max(0, batch.questions.length - 1))
  const question = batch.questions[index]
  const last = index === batch.questions.length - 1
  const [edits, setEdits] = useState<Record<string, UserQuestionAnswer>>({})
  const answer = question ? (edits[question.id] ?? answers[index] ?? { id: question.id }) : { id: '' }
  const canContinue = Boolean(answer.text?.trim()) || Boolean(answer.selected?.length)
  const page = useRef<HTMLFieldSetElement>(null)
  const moving = useRef(false)
  const [changing, setChanging] = useState(false)
  const [error, setError] = useState('')
  const focusNext = useRef(false)

  useLayoutEffect(() => {
    if (focusNext.current) {
      page.current?.querySelector('legend')?.focus({ preventScroll: true })
      focusNext.current = false
    }
  }, [index])

  if (!question) return null

  async function move(action: 'back' | 'answer' | 'skip', chosen = answer): Promise<void> {
    if (moving.current || disabled || !question) return
    moving.current = true
    setChanging(true)
    setError('')
    let fade: Animation | undefined
    try {
      const reducedMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      if (!(last && action !== 'back') && !reducedMotion && typeof page.current?.animate === 'function') {
        fade = page.current.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: 110,
          easing: 'ease-out',
          fill: 'forwards'
        })
        await fade.finished
      }
      if (action === 'back') {
        focusNext.current = true
        setPosition({ index: index - 1, revision })
        return
      }
      const choice: UserQuestionAnswer =
        action === 'skip' ? { id: question.id, skipped: true } : chosen
      if (last) {
        if (!submit) return
        await submit(
          { batchId: batch.id, answers: [...answers.slice(0, index), choice] },
          revision
        )
        return
      }
      if (!advance) return
      focusNext.current = true
      const next = await advance({ batchId: batch.id, revision, answer: choice })
      setConfirmed(next)
      setEdits((current) => {
        const updated = { ...current }
        delete updated[question.id]
        return updated
      })
      setPosition({ index: index + 1, revision: next.revision })
    } catch (failure) {
      focusNext.current = false
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      fade?.cancel()
      moving.current = false
      setChanging(false)
    }
  }

  return (
    <section className="ask-questions" aria-label="Questions" data-ask="none">
      <p className="ask-question-position" aria-live="polite">
        Question {index + 1} of {batch.questions.length}
      </p>
      <fieldset
        ref={page}
        key={question.id}
        className="ask-question-page"
        disabled={disabled || changing}
      >
        <legend className="ask-question-prompt" tabIndex={-1}>
          {question.prompt}
        </legend>
        {question.kind !== 'text' && (
          <p className="ask-question-hint">
            {question.kind === 'multiple' ? 'Choose any that apply.' : 'Choose one.'}
          </p>
        )}
        <AnswerFields
          question={question}
          answer={answer}
          update={(value) => setEdits((current) => ({ ...current, [question.id]: value }))}
          pick={(value) => {
            setEdits((current) => ({ ...current, [question.id]: value }))
            void move('answer', value)
          }}
        />
      </fieldset>
      <div className="ask-question-actions">
        {index > 0 && (
          <PreviousQuestionButton
            disabled={disabled || changing}
            onClick={() => void move('back')}
          />
        )}
        <button
          type="button"
          className="action-button ghost ask-question-skip"
          disabled={disabled || changing}
          onClick={() => void move('skip')}
        >
          Skip
        </button>
        <button
          type="button"
          className="action-button primary"
          disabled={disabled || changing || !canContinue}
          onClick={() => void move('answer')}
        >
          {last ? (
            'Send answers'
          ) : (
            <>
              Next
              <Icon name="chevronRight" />
            </>
          )}
        </button>
      </div>
      {error && (
        <p role="alert" className="ask-question-error">
          {error}
        </p>
      )}
    </section>
  )
}

export default function UserQuestions(props: UserQuestionsProps): JSX.Element | null {
  return props.pending ? (
    <QuestionWizard {...props} />
  ) : (
    <SavedQuestions batch={props.batch} saved={props.saved} />
  )
}
