import { useId, useRef, useState, type FormEvent, type JSX, type KeyboardEvent } from 'react'
import { Banner, Button, IconButton } from '@piframe/ui/react'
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

export interface ComposePaneProps {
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

export function ComposePane({
  accounts,
  defaultAccountId,
  defaultSignature,
  prefill,
  onCreateDraft,
  onUpdateDraft,
  onSendDraft,
  onClose
}: ComposePaneProps): JSX.Element {
  const toId = useId()
  const ccId = useId()
  const bccId = useId()
  const fromId = useId()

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
  const [showCc, setShowCc] = useState(() => Boolean(toAddressString(prefill?.cc)))
  const [showBcc, setShowBcc] = useState(() => Boolean(toAddressString(prefill?.bcc)))
  const [subject, setSubject] = useState(prefill?.subject ?? '')
  const [body, setBody] = useState(initialBody)
  const [draftId, setDraftId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  const ccInputRef = useRef<HTMLInputElement>(null)
  const bccInputRef = useRef<HTMLInputElement>(null)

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

  const submitSend = async (): Promise<void> => {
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

  const handleSend = (event: FormEvent): void => {
    event.preventDefault()
    void submitSend()
  }

  const handleBodyKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault()
      void submitSend()
    }
  }

  return (
    <section
      className="mail-pane mail-compose-pane"
      aria-label={prefill?.isReply ? 'Reply' : 'New Message'}
    >
      <form className="mail-compose-form" onSubmit={handleSend}>
        <div className="mail-reading-header">
          <div className="mail-reading-actions">
            <Button type="submit" variant="primary" size="sm" disabled={sending}>
              <SendGlyph />
              <span>{sending ? 'Sending…' : 'Send'}</span>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={saving || sending}
              onClick={() => void handleSaveDraft()}
            >
              {saving ? 'Saving…' : 'Save Draft'}
            </Button>
          </div>

          <div className="mail-reading-actions">
            <IconButton
              icon="trash"
              variant="danger"
              size="sm"
              aria-label="Discard"
              tooltip="Discard"
              disabled={sending}
              onClick={onClose}
            />
            <IconButton
              icon="close"
              size="sm"
              aria-label="Close"
              tooltip="Close"
              disabled={sending}
              onClick={onClose}
            />
          </div>
        </div>

        <div className="mail-compose-scroll">
          {error && (
            <div className="mail-compose-banners">
              <Banner tone="err">{error}</Banner>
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
                  aria-label="From account"
                  className="mail-compose-select"
                  value={accountId}
                  disabled={sending}
                  onChange={(e) => setAccountId(e.target.value)}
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
                aria-label="To"
                className="mail-compose-input"
                value={toText}
                disabled={sending}
                placeholder="Add recipients"
                autoFocus={!prefill?.isReply}
                onChange={(e) => setToText(e.target.value)}
              />
              {(!showCc || !showBcc) && (
                <div className="mail-compose-cc-toggles">
                  {!showCc && (
                    <button
                      type="button"
                      className="mail-compose-cc-toggle"
                      disabled={sending}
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
                      disabled={sending}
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
                  aria-label="Cc"
                  className="mail-compose-input"
                  value={ccText}
                  disabled={sending}
                  placeholder="Add Cc recipients"
                  onChange={(e) => setCcText(e.target.value)}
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
                  aria-label="Bcc"
                  className="mail-compose-input"
                  value={bccText}
                  disabled={sending}
                  placeholder="Add Bcc recipients"
                  onChange={(e) => setBccText(e.target.value)}
                />
              </div>
            )}

            <div className="mail-compose-row mail-compose-row--subject">
              <input
                type="text"
                aria-label="Subject"
                className="mail-compose-input mail-compose-subject-input"
                value={subject}
                disabled={sending}
                placeholder="Add a subject"
                onChange={(e) => setSubject(e.target.value)}
              />
            </div>
          </div>

          <textarea
            aria-label="Message body"
            className="mail-compose-textarea"
            value={body}
            disabled={sending}
            autoFocus={Boolean(prefill?.isReply)}
            placeholder="Write your message…"
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={handleBodyKeyDown}
          />
        </div>
      </form>
    </section>
  )
}
