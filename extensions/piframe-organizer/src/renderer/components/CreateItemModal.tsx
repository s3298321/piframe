import { useCallback, useEffect, useRef, type FormEvent, type JSX, type RefObject } from 'react'
import { Banner, Button, Checkbox, DatePicker, Field, Input, Select } from '@piframe/ui/react'
import type {
  OrganizerEntityKind,
  OrganizerPurpose,
  OrganizerStrategicGoal,
  TacticalState
} from '../../shared/types'
import { usePopupOriginMotion, type PopupOrigin } from '../popup-motion'
import { KANBAN_COLUMNS } from './KanbanBoard'

export interface CreateItemModalProps {
  hostRef: RefObject<HTMLElement | null>
  kind: OrganizerEntityKind
  openKey: string
  origin?: PopupOrigin | null
  purposesEnabled: boolean
  strategicGoalsEnabled: boolean
  purposes: OrganizerPurpose[]
  goals: OrganizerStrategicGoal[]
  showArchived: boolean
  privacyAvailable: boolean
  notice: { tone: 'info' | 'warn' | 'err'; text: string } | null
  onDismissNotice: () => void
  title: string
  onTitleChange: (next: string) => void
  parentId: string
  onParentIdChange: (next: string) => void
  state: TacticalState
  onStateChange: (next: TacticalState) => void
  targetDate: string
  onTargetDateChange: (next: string) => void
  isPrivate: boolean
  onPrivateChange: (next: boolean) => void
  submitting: boolean
  onSubmit: () => Promise<boolean>
  onClose: () => void
}

export function CreateItemModal({
  hostRef,
  kind,
  openKey,
  origin,
  purposesEnabled,
  strategicGoalsEnabled,
  purposes,
  goals,
  showArchived,
  privacyAvailable,
  notice,
  onDismissNotice,
  title,
  onTitleChange,
  parentId,
  onParentIdChange,
  state,
  onStateChange,
  targetDate,
  onTargetDateChange,
  isPrivate,
  onPrivateChange,
  submitting,
  onSubmit,
  onClose
}: CreateItemModalProps): JSX.Element {
  const backdropRef = useRef<HTMLDivElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const mountedRef = useRef(true)
  const openKeyRef = useRef(openKey)
  openKeyRef.current = openKey

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const { isClosing, animateClose } = usePopupOriginMotion({
    hostRef,
    backdropRef,
    dialogRef,
    origin,
    openKey
  })

  const requestClose = useCallback((): void => {
    if (isClosing || submitting) return
    animateClose(onClose)
  }, [isClosing, submitting, animateClose, onClose])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (event.defaultPrevented) return
      if (isClosing || submitting) return
      if (hostRef.current?.closest('[inert], [aria-hidden="true"]')) return
      event.preventDefault()
      requestClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [hostRef, isClosing, submitting, requestClose])

  const handleFormSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (isClosing || submitting) return
    const submitOpenKey = openKeyRef.current
    const ok = await onSubmit()
    if (ok && mountedRef.current && openKeyRef.current === submitOpenKey) {
      animateClose(onClose)
    }
  }

  return (
    <div
      ref={backdropRef}
      className={`org-modal-backdrop${isClosing ? ' is-closing' : ''}`}
      role="presentation"
      onPointerDown={(event) => {
        if (isClosing || submitting) return
        if (event.target === event.currentTarget) {
          event.preventDefault()
          requestClose()
        }
      }}
    >
      <div
        ref={dialogRef}
        className="org-create-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`New ${kind}`}
        inert={isClosing || undefined}
      >
        <h2 className="org-create-title">
          {kind === 'purpose'
            ? 'New Purpose'
            : kind === 'goal'
              ? 'New Strategic Goal'
              : 'New Tactical Goal'}
        </h2>
        {notice && (
          <Banner tone={notice.tone} onDismiss={onDismissNotice}>
            {notice.text}
          </Banner>
        )}
        <form className="org-create-form" onSubmit={(event) => void handleFormSubmit(event)}>
          <Field label="Title">
            <Input
              autoFocus
              placeholder="Enter title..."
              value={title}
              onChange={(event) => onTitleChange(event.target.value)}
            />
          </Field>

          {kind === 'goal' && purposesEnabled && (
            <Field label="Purpose (optional)">
              <Select value={parentId} onChange={(event) => onParentIdChange(event.target.value)}>
                <option value="">None</option>
                {purposes
                  .filter((purpose) => purpose.status === 'active' || showArchived)
                  .map((purpose) => (
                    <option key={purpose.id} value={purpose.id}>
                      {purpose.title}
                      {purpose.status === 'archived' ? ' (archived)' : ''}
                    </option>
                  ))}
              </Select>
            </Field>
          )}

          {kind === 'tactical' && (
            <>
              {strategicGoalsEnabled && (
                <Field label="Strategic Goal">
                  <Select
                    value={parentId}
                    onChange={(event) => onParentIdChange(event.target.value)}
                  >
                    <option value="">Standalone</option>
                    {goals
                      .filter((goal) => goal.status === 'active' || showArchived)
                      .map((goal) => (
                        <option key={goal.id} value={goal.id}>
                          {goal.title}
                          {goal.status === 'archived' ? ' (archived)' : ''}
                        </option>
                      ))}
                  </Select>
                </Field>
              )}

              <Field label="State">
                <Select
                  value={state}
                  onChange={(event) => onStateChange(event.target.value as TacticalState)}
                >
                  {KANBAN_COLUMNS.map((col) => (
                    <option key={col.state} value={col.state}>
                      {col.label}
                    </option>
                  ))}
                </Select>
              </Field>
            </>
          )}

          {kind !== 'purpose' && (
            <Field label="Target Date">
              <DatePicker
                aria-label="Target Date"
                value={targetDate}
                onChange={onTargetDateChange}
              />
            </Field>
          )}

          {privacyAvailable && (
            <Checkbox
              label="Private"
              checked={isPrivate}
              onChange={(event) => onPrivateChange(event.target.checked)}
            />
          )}

          <div className="org-create-actions">
            <Button variant="secondary" disabled={submitting} onClick={requestClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={!title.trim() || submitting}>
              Create
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}
