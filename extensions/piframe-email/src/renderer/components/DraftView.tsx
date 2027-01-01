import { useEffect, useRef, useState, type JSX } from 'react'
import {
  Badge,
  Banner,
  Button,
  ConfirmDialog,
  Field,
  Input,
  Select,
  StateCard,
  Textarea
} from '@piframe/ui/react'
import { formatAddressList, parseAddressList } from '../../shared/email-utils'
import type { EmailAccountView, EmailDraft, UpdateDraftInput } from '../../shared/types'

export interface DraftViewProps {
  draft: EmailDraft | null
  accounts: EmailAccountView[]
  onSaveDraft: (patch: UpdateDraftInput) => Promise<EmailDraft>
  onSendDraft: (draftId: string) => Promise<unknown>
  onDeleteDraft: (draftId: string) => Promise<void>
  onAskPi: (draft: EmailDraft) => void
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
  onDeleteDraft,
  onAskPi
}: DraftViewProps): JSX.Element {
  const [accountId, setAccountId] = useState('')
  const [toText, setToText] = useState('')
  const [ccText, setCcText] = useState('')
  const [bccText, setBccText] = useState('')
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
      setAccountId(draft.accountId)
      setToText(formatAddressList(draft.to))
      setCcText(formatAddressList(draft.cc))
      setBccText(formatAddressList(draft.bcc))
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

  return (
    <section className="mail-pane mail-draft-pane" aria-label="Draft editor">
      <div className="mail-reading-header">
        <div className="mail-reading-actions">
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
        <Button variant="secondary" size="sm" icon="sparkles" onClick={() => onAskPi(draft)}>
          Ask Pi
        </Button>
      </div>

      <div className="mail-draft-form">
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
                  setAccountId(draft.accountId)
                  setToText(formatAddressList(draft.to))
                  setCcText(formatAddressList(draft.cc))
                  setBccText(formatAddressList(draft.bcc))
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

        {accounts.length > 0 && (
          <Field label="From">
            <Select
              aria-label="Draft account"
              value={accountId}
              disabled={isSending || isTerminal}
              onChange={(e) => markDirty(setAccountId)(e.target.value)}
            >
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name} {acc.email ? `<${acc.email}>` : ''}
                </option>
              ))}
            </Select>
          </Field>
        )}

        <Field label="To">
          <Input
            aria-label="Draft to"
            value={toText}
            disabled={isSending || isTerminal}
            placeholder="name@example.com"
            onChange={(e) => markDirty(setToText)(e.target.value)}
          />
        </Field>

        <div className="mail-dialog-cc-row">
          <Field label="Cc">
            <Input
              aria-label="Draft cc"
              value={ccText}
              disabled={isSending || isTerminal}
              placeholder="Optional"
              onChange={(e) => markDirty(setCcText)(e.target.value)}
            />
          </Field>
          <Field label="Bcc">
            <Input
              aria-label="Draft bcc"
              value={bccText}
              disabled={isSending || isTerminal}
              placeholder="Optional"
              onChange={(e) => markDirty(setBccText)(e.target.value)}
            />
          </Field>
        </div>

        <Field label="Subject">
          <Input
            aria-label="Draft subject"
            value={subject}
            disabled={isSending || isTerminal}
            placeholder="Subject"
            onChange={(e) => markDirty(setSubject)(e.target.value)}
          />
        </Field>

        <Field label="Message">
          <Textarea
            aria-label="Draft body"
            className="mail-draft-body"
            value={body}
            disabled={isSending || isTerminal}
            placeholder="Write your email…"
            onChange={(e) => markDirty(setBody)(e.target.value)}
          />
        </Field>
      </div>

      <div className="mail-draft-footer">
        <Button
          variant="ghost"
          size="sm"
          icon="trash"
          className="mail-btn-danger-ghost"
          disabled={isSending || isTerminal}
          onClick={() => setConfirmDiscard(true)}
        >
          Discard
        </Button>

        <div className="mail-draft-footer-group">
          <Button
            variant="secondary"
            size="sm"
            disabled={saving || isSending || isTerminal}
            onClick={() => void handleSave()}
          >
            {saving ? 'Saving…' : 'Save Draft'}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={isSending || isTerminal}
            onClick={() => void handleSend()}
          >
            {isSending ? 'Sending…' : 'Send'}
          </Button>
        </div>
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
