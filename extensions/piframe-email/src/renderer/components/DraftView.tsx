import { useEffect, useId, useRef, useState, type JSX, type KeyboardEvent } from 'react'
import { Badge, Banner, Button, ConfirmDialog, IconButton, StateCard } from '@piframe/ui/react'
import { formatAddressList, parseAddressList } from '../../shared/email-utils'
import type { EmailAccountView, EmailDraft, UpdateDraftInput } from '../../shared/types'

export interface DraftViewProps {
  draft: EmailDraft | null
  accounts: EmailAccountView[]
  onSaveDraft: (patch: UpdateDraftInput) => Promise<EmailDraft>
  onSendDraft: (draftId: string) => Promise<unknown>
  onDeleteDraft: (draftId: string) => Promise<void>
}

function SendGlyph(): JSX.Element {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M22 2 11 13" />
      <path d="M22 2 15 22l-4-9-9-4 20-7Z" />
    </svg>
  )
}

function draftKey(draft: EmailDraft): string {
  return JSON.stringify([
    draft.id,
    draft.updatedAt,
    draft.status,
    draft.accountId,
    draft.to,
    draft.cc,
    draft.bcc,
    draft.subject,
    draft.body,
    draft.lastError ?? ''
  ])
}

export function DraftView({
  draft,
  accounts,
  onSaveDraft,
  onSendDraft,
  onDeleteDraft
}: DraftViewProps): JSX.Element {
  const fromId = useId()
  const toId = useId()
  const ccId = useId()
  const bccId = useId()

  const [accountId, setAccountId] = useState('')
  const [toText, setToText] = useState('')
  const [ccText, setCcText] = useState('')
  const [bccText, setBccText] = useState('')
  const [showCc, setShowCc] = useState(false)
  const [showBcc, setShowBcc] = useState(false)
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [sending, setSending] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [externalUpdated, setExternalUpdated] = useState(false)

  const sendingRef = useRef(false)
  const loadedDraftIdRef = useRef<string | null>(null)
  const loadedKeyRef = useRef<string>('')
  const ccInputRef = useRef<HTMLInputElement>(null)
  const bccInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!draft) {
      loadedDraftIdRef.current = null
      loadedKeyRef.current = ''
      setDirty(false)
      setExternalUpdated(false)
      setFormError(null)
      return
    }
    const nextKey = draftKey(draft)
    const isSameDraft = loadedDraftIdRef.current === draft.id
    if (isSameDraft && dirty && nextKey !== loadedKeyRef.current) {
      setExternalUpdated(true)
      return
    }
    if (!isSameDraft || nextKey !== loadedKeyRef.current) {
      const ccStr = formatAddressList(draft.cc)
      const bccStr = formatAddressList(draft.bcc)
      setAccountId(draft.accountId)
      setToText(formatAddressList(draft.to))
      setCcText(ccStr)
      setBccText(bccStr)
      setShowCc(Boolean(ccStr))
      setShowBcc(Boolean(bccStr))
      setSubject(draft.subject)
      setBody(draft.body)
      setDirty(false)
      setExternalUpdated(false)
      setFormError(null)
      loadedDraftIdRef.current = draft.id
      loadedKeyRef.current = nextKey
    }
  }, [draft, dirty])

  if (!draft) {
    return (
      <section className="mail-pane mail-draft-pane" aria-label="Draft editor">
        <StateCard
          centered
          icon="fileText"
          title="Select a draft"
          description="Pick a draft from the list to edit, review, or send it."
        />
      </section>
    )
  }

  const isSending = sending || draft.status === 'sending'
  const isTerminal = draft.status === 'sent' || draft.status === 'discarded'
  const statusTone =
    draft.status === 'failed'
      ? 'err'
      : draft.status === 'sent'
        ? 'ok'
        : isSending
          ? 'accent'
          : 'neutral'

  const handleSave = async (): Promise<boolean> => {
    const to = parseAddressList(toText)
    const cc = parseAddressList(ccText)
    const bcc = parseAddressList(bccText)
    setSaving(true)
    setFormError(null)
    try {
      const updated = await onSaveDraft({
        id: draft.id,
        accountId,
        to,
        cc,
        bcc,
        subject,
        body
      })
      loadedKeyRef.current = draftKey(updated)
      setDirty(false)
      setExternalUpdated(false)
      return true
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      setSaving(false)
    }
  }

  const handleSend = async (): Promise<void> => {
    if (sendingRef.current || isSending || isTerminal) return
    const to = parseAddressList(toText)
    if (to.length === 0) {
      setFormError('Enter at least one valid recipient in To.')
      return
    }
    sendingRef.current = true
    setSending(true)
    setFormError(null)
    try {
      if (dirty) {
        const saved = await handleSave()
        if (!saved) return
      }
      await onSendDraft(draft.id)
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  const markDirty = (setter: (value: string) => void) => (value: string) => {
    setter(value)
    setDirty(true)
  }

  const handleBodyKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault()
      void handleSend()
    }
  }

  return (
    <section className="mail-pane mail-draft-pane" aria-label="Draft editor">
      <div className="mail-reading-header">
        <div className="mail-reading-actions">
          <Button
            variant="primary"
            size="sm"
            disabled={isSending || isTerminal}
            onClick={() => void handleSend()}
          >
            <SendGlyph />
            <span>{isSending ? 'Sending…' : 'Send'}</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={saving || isSending || isTerminal}
            onClick={() => void handleSave()}
          >
            {saving ? 'Saving…' : 'Save Draft'}
          </Button>
          <Badge tone={statusTone}>
            {draft.status === 'sending'
              ? 'Sending…'
              : draft.status === 'sent'
                ? 'Sent'
                : draft.status === 'failed'
                  ? 'Failed'
                  : draft.status === 'discarded'
                    ? 'Discarded'
                    : dirty
                      ? 'Unsaved changes'
                      : 'Draft'}
          </Badge>
        </div>

        <div className="mail-reading-actions">
          <IconButton
            icon="trash"
            variant="danger"
            size="sm"
            aria-label="Discard"
            tooltip="Discard draft"
            disabled={isSending || isTerminal}
            onClick={() => setConfirmDiscard(true)}
          />
        </div>
      </div>

      <div className="mail-compose-scroll">
        {(draft.lastError || formError || externalUpdated) && (
          <div className="mail-compose-banners">
            {draft.lastError && <Banner tone="err">{draft.lastError}</Banner>}
            {formError && <Banner tone="err">{formError}</Banner>}
            {externalUpdated && (
              <Banner
                tone="info"
                actions={
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const ccStr = formatAddressList(draft.cc)
                      const bccStr = formatAddressList(draft.bcc)
                      setAccountId(draft.accountId)
                      setToText(formatAddressList(draft.to))
                      setCcText(ccStr)
                      setBccText(bccStr)
                      setShowCc(Boolean(ccStr))
                      setShowBcc(Boolean(bccStr))
                      setSubject(draft.subject)
                      setBody(draft.body)
                      loadedKeyRef.current = draftKey(draft)
                      setDirty(false)
                      setExternalUpdated(false)
                    }}
                  >
                    Reload
                  </Button>
                }
              >
                This draft was updated externally.
              </Banner>
            )}
          </div>
        )}

        <div className="mail-compose-fields">
          {accounts.length > 0 && (
            <div className="mail-compose-row">
              <label className="mail-compose-pill" htmlFor={fromId}>
                From
              </label>
              <select
                id={fromId}
                aria-label="Draft account"
                className="mail-compose-select"
                value={accountId}
                disabled={isSending || isTerminal}
                onChange={(e) => markDirty(setAccountId)(e.target.value)}
              >
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name} {acc.email ? `<${acc.email}>` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="mail-compose-row">
            <label className="mail-compose-pill" htmlFor={toId}>
              To
            </label>
            <input
              id={toId}
              type="text"
              aria-label="Draft to"
              className="mail-compose-input"
              value={toText}
              disabled={isSending || isTerminal}
              placeholder="Add recipients"
              onChange={(e) => markDirty(setToText)(e.target.value)}
            />
            {(!showCc || !showBcc) && (
              <div className="mail-compose-cc-toggles">
                {!showCc && (
                  <button
                    type="button"
                    className="mail-compose-cc-toggle"
                    disabled={isSending || isTerminal}
                    onClick={() => {
                      setShowCc(true)
                      requestAnimationFrame(() => ccInputRef.current?.focus())
                    }}
                  >
                    Cc
                  </button>
                )}
                {!showBcc && (
                  <button
                    type="button"
                    className="mail-compose-cc-toggle"
                    disabled={isSending || isTerminal}
                    onClick={() => {
                      setShowBcc(true)
                      requestAnimationFrame(() => bccInputRef.current?.focus())
                    }}
                  >
                    Bcc
                  </button>
                )}
              </div>
            )}
          </div>

          {showCc && (
            <div className="mail-compose-row">
              <label className="mail-compose-pill" htmlFor={ccId}>
                Cc
              </label>
              <input
                ref={ccInputRef}
                id={ccId}
                type="text"
                aria-label="Draft cc"
                className="mail-compose-input"
                value={ccText}
                disabled={isSending || isTerminal}
                placeholder="Add Cc recipients"
                onChange={(e) => markDirty(setCcText)(e.target.value)}
              />
            </div>
          )}

          {showBcc && (
            <div className="mail-compose-row">
              <label className="mail-compose-pill" htmlFor={bccId}>
                Bcc
              </label>
              <input
                ref={bccInputRef}
                id={bccId}
                type="text"
                aria-label="Draft bcc"
                className="mail-compose-input"
                value={bccText}
                disabled={isSending || isTerminal}
                placeholder="Add Bcc recipients"
                onChange={(e) => markDirty(setBccText)(e.target.value)}
              />
            </div>
          )}

          <div className="mail-compose-row mail-compose-row--subject">
            <input
              type="text"
              aria-label="Draft subject"
              className="mail-compose-input mail-compose-subject-input"
              value={subject}
              disabled={isSending || isTerminal}
              placeholder="Add a subject"
              onChange={(e) => markDirty(setSubject)(e.target.value)}
            />
          </div>
        </div>

        <textarea
          aria-label="Draft body"
          className="mail-compose-textarea"
          value={body}
          disabled={isSending || isTerminal}
          placeholder="Write your email…"
          onChange={(e) => markDirty(setBody)(e.target.value)}
          onKeyDown={handleBodyKeyDown}
        />
      </div>

      {confirmDiscard && (
        <ConfirmDialog
          request={{
            title: 'Discard draft?',
            detail: 'This draft will be permanently removed from this project.',
            confirmLabel: 'Discard',
            cancelLabel: 'Cancel',
            danger: true
          }}
          onResult={(confirmed) => {
            setConfirmDiscard(false)
            if (confirmed) {
              void onDeleteDraft(draft.id)
            }
          }}
        />
      )}
    </section>
  )
}
