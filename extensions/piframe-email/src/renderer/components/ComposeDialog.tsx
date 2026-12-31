import { useRef, useState, type FormEvent, type JSX } from 'react'
import {
  Banner,
  Button,
  Dialog,
  Field,
  IconButton,
  Input,
  Select,
  Textarea
} from '@piframe/ui/react'
import { formatAddressList, parseAddressList } from '../../shared/email-utils'
import type {
  CreateDraftInput,
  EmailAccountView,
  EmailDraft,
  UpdateDraftInput
} from '../../shared/types'

export interface ComposePrefill extends Partial<CreateDraftInput> {
  isReply?: boolean
}

export interface ComposeDialogProps {
  accounts: EmailAccountView[]
  defaultAccountId: string
  defaultSignature: string
  prefill?: ComposePrefill
  onCreateDraft: (input: CreateDraftInput) => Promise<EmailDraft>
  onUpdateDraft: (patch: UpdateDraftInput) => Promise<EmailDraft>
  onSendDraft: (draftId: string) => Promise<unknown>
  onClose: () => void
}

function toAddressString(raw: CreateDraftInput['to'] | undefined): string {
  if (!raw) return ''
  if (typeof raw === 'string') return raw
  return formatAddressList(raw)
}

export function ComposeDialog({
  accounts,
  defaultAccountId,
  defaultSignature,
  prefill,
  onCreateDraft,
  onUpdateDraft,
  onSendDraft,
  onClose
}: ComposeDialogProps): JSX.Element {
  const initialAccountId = prefill?.accountId || defaultAccountId || accounts[0]?.id || 'default'
  const initialAccount = accounts.find((acc) => acc.id === initialAccountId)
  const initialSig = initialAccount?.signature || defaultSignature
  const initialBody =
    prefill?.body !== undefined
      ? prefill.body
      : initialSig
        ? `\n\n${initialSig}`
        : ''

  const [accountId, setAccountId] = useState(initialAccountId)
  const [toText, setToText] = useState(() => toAddressString(prefill?.to))
  const [ccText, setCcText] = useState(() => toAddressString(prefill?.cc))
  const [bccText, setBccText] = useState(() => toAddressString(prefill?.bcc))
  const [showCcBcc, setShowCcBcc] = useState(() => Boolean(prefill?.cc || prefill?.bcc))
  const [subject, setSubject] = useState(prefill?.subject ?? '')
  const [body, setBody] = useState(initialBody)
  const [draftId, setDraftId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)

  const persistDraft = async (): Promise<EmailDraft> => {
    const to = parseAddressList(toText)
    const cc = parseAddressList(ccText)
    const bcc = parseAddressList(bccText)
    if (draftId) {
      return await onUpdateDraft({
        id: draftId,
        accountId,
        to,
        cc,
        bcc,
        subject,
        body
      })
    }
    const created = await onCreateDraft({
      accountId,
      to,
      cc,
      bcc,
      subject,
      body,
      ...(prefill?.replyToMessageId ? { replyToMessageId: prefill.replyToMessageId } : {}),
      ...(prefill?.threadId ? { threadId: prefill.threadId } : {}),
      ...(prefill?.remoteThreadId ? { remoteThreadId: prefill.remoteThreadId } : {})
    })
    setDraftId(created.id)
    return created
  }

  const handleSaveDraft = async (): Promise<void> => {
    if (saving || sending) return
    setSaving(true)
    setError(null)
    try {
      await persistDraft()
      onClose()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const handleSend = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (sendingRef.current || sending) return
    const to = parseAddressList(toText)
    if (to.length === 0) {
      setError('Enter at least one valid recipient in To.')
      return
    }
    sendingRef.current = true
    setSending(true)
    setError(null)
    try {
      const saved = await persistDraft()
      await onSendDraft(saved.id)
      onClose()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  return (
    <Dialog
      className="mail-dialog pf-sheet-controls"
      ariaLabel={prefill?.isReply ? 'Reply' : 'New Message'}
      onClose={onClose}
    >
      <form className="mail-dialog-form" onSubmit={(e) => void handleSend(e)}>
        <div className="mail-dialog-head">
          <h2 className="mail-dialog-title">{prefill?.isReply ? 'Reply' : 'New Message'}</h2>
          <IconButton icon="close" size="sm" aria-label="Close" onClick={onClose} />
        </div>

        {error && <Banner tone="err">{error}</Banner>}

        {accounts.length > 0 && (
          <Field label="From">
            <Select
              aria-label="From account"
              value={accountId}
              disabled={sending}
              onChange={(e) => setAccountId(e.target.value)}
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
            aria-label="To"
            value={toText}
            disabled={sending}
            placeholder="name@example.com"
            autoFocus={!prefill?.isReply}
            onChange={(e) => setToText(e.target.value)}
          />
        </Field>

        {!showCcBcc ? (
          <div>
            <Button variant="ghost" size="sm" onClick={() => setShowCcBcc(true)}>
              Add Cc / Bcc
            </Button>
          </div>
        ) : (
          <div className="mail-dialog-cc-row">
            <Field label="Cc">
              <Input
                aria-label="Cc"
                value={ccText}
                disabled={sending}
                placeholder="Optional"
                onChange={(e) => setCcText(e.target.value)}
              />
            </Field>
            <Field label="Bcc">
              <Input
                aria-label="Bcc"
                value={bccText}
                disabled={sending}
                placeholder="Optional"
                onChange={(e) => setBccText(e.target.value)}
              />
            </Field>
          </div>
        )}

        <Field label="Subject">
          <Input
            aria-label="Subject"
            value={subject}
            disabled={sending}
            placeholder="Subject"
            onChange={(e) => setSubject(e.target.value)}
          />
        </Field>

        <Field label="Message">
          <Textarea
            aria-label="Message body"
            className="mail-compose-body"
            value={body}
            disabled={sending}
            autoFocus={Boolean(prefill?.isReply)}
            placeholder="Write your message…"
            onChange={(e) => setBody(e.target.value)}
          />
        </Field>

        <div className="mail-dialog-footer">
          <Button variant="ghost" size="sm" disabled={sending} onClick={onClose}>
            Cancel
          </Button>
          <div className="mail-dialog-footer-group">
            <Button
              variant="secondary"
              size="sm"
              disabled={saving || sending}
              onClick={() => void handleSaveDraft()}
            >
              {saving ? 'Saving…' : 'Save Draft'}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={sending}>
              {sending ? 'Sending…' : 'Send'}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  )
}
