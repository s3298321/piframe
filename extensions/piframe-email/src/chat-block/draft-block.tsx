/**
 * Non-blocking interactive chat block for `email_create_draft` and `email_update_draft`.
 * Renders immediately from `ctx.details.draft` (with streaming `ctx.args` fallback),
 * hydrates live state from `email.getDraft`, subscribes to `email.draftChanged` /
 * `email.changed`, guards against double-sends, and supports inline editing.
 */

import { useCallback, useEffect, useId, useRef, useState, type JSX } from 'react'
import { createRoot } from 'react-dom/client'
import { createStyleManager } from '@piframe/ui/core'
import { Badge, Banner, Button, Field, Icon, Input, Select, Textarea } from '@piframe/ui/react'
import {
  formatAddressList,
  formatMessageTimestamp,
  parseAddressList
} from '../shared/email-utils'
import {
  EVENT_EMAIL_CHANGED,
  EVENT_EMAIL_DRAFT_CHANGED,
  EXTENSION_ID,
  type ChatBlockExtensionContext,
  type EmailAccountView,
  type EmailAddress,
  type EmailDraft,
  type EmailDraftStatus
} from '../shared/types'
import blockCss from './styles.css?inline'

const STYLE_ID = 'piframe-email-draft-block-styles'
const blockStyles = createStyleManager(STYLE_ID, blockCss)

interface DraftChangedEventPayload {
  draftId?: string
  status?: EmailDraftStatus
  draft?: EmailDraft
}

interface EmailChangedEventPayload {
  reason?: string
  draftId?: string
}

interface EditFormState {
  accountId: string
  toText: string
  ccText: string
  bccText: string
  subject: string
  body: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeDraft(raw: unknown): EmailDraft | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id.trim()) return null
  const validStatuses = new Set<EmailDraftStatus>([
    'draft',
    'sending',
    'sent',
    'discarded',
    'failed'
  ])
  const status: EmailDraftStatus =
    typeof raw.status === 'string' && validStatuses.has(raw.status as EmailDraftStatus)
      ? (raw.status as EmailDraftStatus)
      : 'draft'
  const to = parseAddressList(raw.to as EmailAddress[] | string | undefined)
  const cc = parseAddressList(raw.cc as EmailAddress[] | string | undefined)
  const bcc = parseAddressList(raw.bcc as EmailAddress[] | string | undefined)
  const nowIso = new Date().toISOString()

  return {
    id: raw.id.trim(),
    accountId: typeof raw.accountId === 'string' ? raw.accountId : '',
    to,
    cc,
    bcc,
    subject: typeof raw.subject === 'string' ? raw.subject : '',
    body: typeof raw.body === 'string' ? raw.body : '',
    ...(typeof raw.replyToMessageId === 'string' ? { replyToMessageId: raw.replyToMessageId } : {}),
    ...(typeof raw.threadId === 'string' ? { threadId: raw.threadId } : {}),
    ...(typeof raw.remoteThreadId === 'string' ? { remoteThreadId: raw.remoteThreadId } : {}),
    status,
    ...(typeof raw.lastError === 'string' ? { lastError: raw.lastError } : {}),
    ...(typeof raw.sentAt === 'string' ? { sentAt: raw.sentAt } : {}),
    ...(typeof raw.sentMessageId === 'string' ? { sentMessageId: raw.sentMessageId } : {}),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : nowIso,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : nowIso
  }
}

function extractInitialDraft(ctx: ChatBlockExtensionContext): EmailDraft | null {
  if (isRecord(ctx.details)) {
    if ('draft' in ctx.details) {
      const parsed = normalizeDraft(ctx.details.draft)
      if (parsed) return parsed
    }
    const direct = normalizeDraft(ctx.details)
    if (direct) return direct
  }

  if (isRecord(ctx.args)) {
    const argsId = typeof ctx.args.id === 'string' ? ctx.args.id.trim() : ''
    const hasPreviewFields =
      ctx.args.to !== undefined ||
      ctx.args.subject !== undefined ||
      ctx.args.body !== undefined ||
      argsId.length > 0
    if (hasPreviewFields) {
      const nowIso = new Date().toISOString()
      return {
        id: argsId,
        accountId: typeof ctx.args.accountId === 'string' ? ctx.args.accountId : '',
        to: parseAddressList(ctx.args.to as EmailAddress[] | string | undefined),
        cc: parseAddressList(ctx.args.cc as EmailAddress[] | string | undefined),
        bcc: parseAddressList(ctx.args.bcc as EmailAddress[] | string | undefined),
        subject: typeof ctx.args.subject === 'string' ? ctx.args.subject : '',
        body: typeof ctx.args.body === 'string' ? ctx.args.body : '',
        status: 'draft',
        createdAt: nowIso,
        updatedAt: nowIso
      }
    }
  }

  return null
}

function extractInitialAccount(ctx: ChatBlockExtensionContext): EmailAccountView | null {
  if (!isRecord(ctx.details) || !isRecord(ctx.details.account)) return null
  const acc = ctx.details.account
  if (typeof acc.id !== 'string' || !acc.id.trim()) return null
  return acc as unknown as EmailAccountView
}

function formatAccountLabel(account: { id: string; name?: string; email?: string }): string {
  const name = account.name?.trim()
  const email = account.email?.trim()
  if (name && email) return `${name} <${email}>`
  return email || name || account.id
}

function resolveFromLabel(
  accountId: string,
  accounts: EmailAccountView[],
  initialAccount: EmailAccountView | null
): string {
  const matched = accounts.find((acc) => acc.id === accountId)
  if (matched) return formatAccountLabel(matched)
  if (initialAccount && (!accountId || initialAccount.id === accountId)) {
    return formatAccountLabel(initialAccount)
  }
  return accountId || 'Default account'
}

function draftToFormState(draft: EmailDraft): EditFormState {
  return {
    accountId: draft.accountId,
    toText: formatAddressList(draft.to),
    ccText: formatAddressList(draft.cc),
    bccText: formatAddressList(draft.bcc),
    subject: draft.subject,
    body: draft.body
  }
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim()
  if (typeof err === 'string' && err.trim()) return err.trim()
  return 'An unexpected error occurred.'
}

function statusBadgeProps(
  status: EmailDraftStatus,
  isSending: boolean
): { tone: 'neutral' | 'ok' | 'warn' | 'err'; label: string } {
  if (isSending || status === 'sending') {
    return { tone: 'warn', label: 'Sending…' }
  }
  switch (status) {
    case 'sent':
      return { tone: 'ok', label: 'Sent' }
    case 'discarded':
      return { tone: 'neutral', label: 'Discarded' }
    case 'failed':
      return { tone: 'err', label: 'Failed' }
    case 'draft':
    default:
      return { tone: 'neutral', label: 'Draft' }
  }
}

export function EmailDraftBlock({ ctx }: { ctx: ChatBlockExtensionContext }): JSX.Element {
  const idPrefix = useId()
  const initialAccount = extractInitialAccount(ctx)
  const [draft, setDraft] = useState<EmailDraft | null>(() => extractInitialDraft(ctx))
  const [accounts, setAccounts] = useState<EmailAccountView[]>(() =>
    initialAccount ? [initialAccount] : []
  )
  const [isEditing, setIsEditing] = useState(false)
  const [editForm, setEditForm] = useState<EditFormState | null>(null)
  const [isSending, setIsSending] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [isDiscarding, setIsDiscarding] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [dismissedDraftError, setDismissedDraftError] = useState<string | null>(null)

  const sendingRef = useRef(false)
  const savingRef = useRef(false)
  const discardingRef = useRef(false)
  const mountedRef = useRef(true)
  const draftVersionRef = useRef(0)
  const draftIdRef = useRef<string>(draft?.id ?? '')
  draftIdRef.current = draft?.id ?? ''

  const persistedDraftId = draft?.id ?? ''

  const applyLiveDraft = useCallback((nextDraft: EmailDraft): void => {
    draftVersionRef.current += 1
    setDraft(nextDraft)
    if (nextDraft.status !== 'draft' && nextDraft.status !== 'failed') {
      setIsEditing(false)
      setEditForm(null)
    }
    if (nextDraft.status === 'sent' || nextDraft.status === 'discarded') {
      setActionError(null)
      setDismissedDraftError(null)
    } else if (nextDraft.status === 'failed' && nextDraft.lastError) {
      setActionError(null)
      setDismissedDraftError(null)
    }
  }, [])

  const refreshAccounts = useCallback(async (): Promise<void> => {
    try {
      const result = await ctx.rpc.call<EmailAccountView[]>('email.listAccounts')
      if (!mountedRef.current || !Array.isArray(result)) return
      setAccounts(result)
    } catch {
      // Keep previously displayed account metadata if listing fails transiently.
    }
  }, [ctx.rpc])

  const fetchLatestDraft = useCallback(
    async (targetId: string, versionAtStart: number): Promise<void> => {
      if (!targetId) return
      try {
        const latest = await ctx.rpc.call<EmailDraft | null>('email.getDraft', { id: targetId })
        if (!mountedRef.current || draftVersionRef.current !== versionAtStart) return
        if (latest === null) {
          setDraft((prev) => {
            if (!prev || prev.id !== targetId) return prev
            return { ...prev, status: 'discarded' }
          })
          setIsEditing(false)
          setEditForm(null)
          return
        }
        const normalized = normalizeDraft(latest)
        if (!normalized) return
        setDraft(normalized)
        if (normalized.status !== 'draft' && normalized.status !== 'failed') {
          setIsEditing(false)
          setEditForm(null)
        }
      } catch {
        // Keep rendering the optimistic/details preview if hydration fails transiently.
      }
    },
    [ctx.rpc]
  )

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Sync if host swaps ctx.details from streaming args to completed tool result.
  useEffect(() => {
    const nextInitial = extractInitialDraft(ctx)
    if (!nextInitial) return
    setDraft((prev) => {
      if (!prev) return nextInitial
      if (!prev.id && nextInitial.id) return nextInitial
      return prev
    })
  }, [ctx.details, ctx.args])

  // Initial live hydration on mount (and whenever a persisted draft ID appears).
  useEffect(() => {
    if (!persistedDraftId) return
    const versionAtStart = draftVersionRef.current
    void fetchLatestDraft(persistedDraftId, versionAtStart)
    void refreshAccounts()
  }, [persistedDraftId, fetchLatestDraft, refreshAccounts])

  // Subscribe to live backend events so Pi tool edits and workspace actions update immediately.
  useEffect(() => {
    const unsubscribe = ctx.rpc.onEvent((evt) => {
      if (evt.extensionId && evt.extensionId !== EXTENSION_ID) return
      const currentId = draftIdRef.current

      if (evt.event === EVENT_EMAIL_DRAFT_CHANGED) {
        if (!currentId) return
        const payload = (evt.payload ?? {}) as DraftChangedEventPayload
        if (payload.draftId !== undefined && payload.draftId !== currentId) return

        if (payload.draft) {
          const normalized = normalizeDraft(payload.draft)
          if (
            normalized &&
            normalized.id === currentId &&
            (!payload.draftId || payload.draftId === currentId)
          ) {
            applyLiveDraft(normalized)
          }
          return
        }

        if (payload.draftId === currentId) {
          draftVersionRef.current += 1
          const versionAtStart = draftVersionRef.current
          void fetchLatestDraft(currentId, versionAtStart)
        }
        return
      }

      if (evt.event === EVENT_EMAIL_CHANGED) {
        const payload = (evt.payload ?? {}) as EmailChangedEventPayload
        if (
          payload.reason === 'draft_changed' &&
          (!payload.draftId || payload.draftId === currentId)
        ) {
          return
        }
        void refreshAccounts()
      }
    })
    return unsubscribe
  }, [ctx.rpc, applyLiveDraft, fetchLatestDraft, refreshAccounts])

  if (!draft) {
    return (
      <div className="em-db-card" role="region" aria-label="Email draft preview">
        <div className="em-db-head">
          <div className="em-db-head-left">
            <Icon name="mail" size={14} />
            <span className="em-db-title">Email Draft</span>
          </div>
          {ctx.status === 'running' && <Badge tone="warn">Drafting…</Badge>}
        </div>
        <div className="em-db-placeholder">
          {ctx.status === 'running' ? 'Preparing email draft…' : 'Email draft unavailable.'}
        </div>
      </div>
    )
  }

  const hasPersistedId = draft.id.length > 0
  const isTerminal = draft.status === 'sent' || draft.status === 'discarded'
  const isBusy = isSending || isSaving || isDiscarding || draft.status === 'sending'
  const canEdit = hasPersistedId && (draft.status === 'draft' || draft.status === 'failed')
  const canSend = canEdit && !isEditing && !isBusy
  const badge = statusBadgeProps(draft.status, isSending)

  const draftLevelError =
    draft.status === 'failed' && draft.lastError && draft.lastError !== dismissedDraftError
      ? draft.lastError
      : null
  const visibleError = actionError ?? draftLevelError

  const sentTimestamp =
    draft.status === 'sent'
      ? formatMessageTimestamp(draft.sentAt ?? draft.updatedAt)
      : ''

  const fromLabel = resolveFromLabel(draft.accountId, accounts, initialAccount)
  const cardClasses = [
    'em-db-card',
    draft.status === 'sent' ? 'em-db-card--sent' : '',
    draft.status === 'failed' ? 'em-db-card--failed' : '',
    draft.status === 'discarded' ? 'em-db-card--discarded' : ''
  ]
    .filter(Boolean)
    .join(' ')

  const handleStartEdit = (): void => {
    if (!canEdit || isBusy) return
    setActionError(null)
    setEditForm(draftToFormState(draft))
    setIsEditing(true)
  }

  const handleCancelEdit = (): void => {
    setActionError(null)
    setEditForm(null)
    setIsEditing(false)
  }

  const handleSaveEdit = async (): Promise<void> => {
    if (!editForm || !hasPersistedId || savingRef.current || sendingRef.current) return
    const to = parseAddressList(editForm.toText)
    if (to.length === 0) {
      setActionError('Please enter at least one valid recipient in To.')
      return
    }
    const cc = parseAddressList(editForm.ccText)
    const bcc = parseAddressList(editForm.bccText)

    savingRef.current = true
    setIsSaving(true)
    setActionError(null)
    draftVersionRef.current += 1

    try {
      const updated = await ctx.rpc.call<EmailDraft>('email.updateDraft', {
        id: draft.id,
        accountId: editForm.accountId,
        to,
        cc,
        bcc,
        subject: editForm.subject,
        body: editForm.body
      })
      if (!mountedRef.current) return
      const normalized = normalizeDraft(updated) ?? {
        ...draft,
        accountId: editForm.accountId,
        to,
        cc,
        bcc,
        subject: editForm.subject,
        body: editForm.body
      }
      applyLiveDraft(normalized)
      setIsEditing(false)
      setEditForm(null)
    } catch (err) {
      if (!mountedRef.current) return
      setActionError(formatErrorMessage(err))
    } finally {
      savingRef.current = false
      if (mountedRef.current) {
        setIsSaving(false)
      }
    }
  }

  const handlePreviewAccountChange = async (nextAccountId: string): Promise<void> => {
    if (!canEdit || isBusy || nextAccountId === draft.accountId || savingRef.current) return
    savingRef.current = true
    setIsSaving(true)
    setActionError(null)
    draftVersionRef.current += 1

    try {
      const updated = await ctx.rpc.call<EmailDraft>('email.updateDraft', {
        id: draft.id,
        accountId: nextAccountId
      })
      if (!mountedRef.current) return
      const normalized = normalizeDraft(updated) ?? { ...draft, accountId: nextAccountId }
      applyLiveDraft(normalized)
    } catch (err) {
      if (!mountedRef.current) return
      setActionError(formatErrorMessage(err))
    } finally {
      savingRef.current = false
      if (mountedRef.current) {
        setIsSaving(false)
      }
    }
  }

  const handleSend = async (): Promise<void> => {
    if (
      !hasPersistedId ||
      sendingRef.current ||
      savingRef.current ||
      discardingRef.current ||
      isEditing ||
      (draft.status !== 'draft' && draft.status !== 'failed')
    ) {
      return
    }

    sendingRef.current = true
    setIsSending(true)
    setActionError(null)
    setDismissedDraftError(null)
    draftVersionRef.current += 1

    try {
      const result = await ctx.rpc.call<{ draft?: EmailDraft } | EmailDraft>('email.sendDraft', {
        id: draft.id
      })
      if (!mountedRef.current) return

      let nextDraft: EmailDraft | null = null
      if (isRecord(result) && 'draft' in result) {
        nextDraft = normalizeDraft(result.draft)
      } else {
        nextDraft = normalizeDraft(result)
      }
      applyLiveDraft(
        nextDraft ?? {
          ...draft,
          status: 'sent',
          sentAt: new Date().toISOString()
        }
      )
    } catch (err) {
      if (!mountedRef.current) return
      setActionError(formatErrorMessage(err))
    } finally {
      sendingRef.current = false
      if (mountedRef.current) {
        setIsSending(false)
      }
    }
  }

  const handleDiscard = async (): Promise<void> => {
    if (!canEdit || discardingRef.current || sendingRef.current || savingRef.current) return
    discardingRef.current = true
    setIsDiscarding(true)
    setActionError(null)
    draftVersionRef.current += 1

    try {
      const result = await ctx.rpc.call<{ deleted?: boolean; draft?: EmailDraft }>(
        'email.deleteDraft',
        { id: draft.id }
      )
      if (!mountedRef.current) return
      const nextDraft = normalizeDraft(result?.draft) ?? {
        ...draft,
        status: 'discarded' as const,
        updatedAt: new Date().toISOString()
      }
      applyLiveDraft(nextDraft)
    } catch (err) {
      if (!mountedRef.current) return
      setActionError(formatErrorMessage(err))
    } finally {
      discardingRef.current = false
      if (mountedRef.current) {
        setIsDiscarding(false)
      }
    }
  }

  const handleOpenInMail = async (): Promise<void> => {
    if (!hasPersistedId) return
    setActionError(null)
    try {
      const res = await ctx.rpc.call<{ ok?: boolean; error?: string }>('email.openInWorkspace', {
        action: 'open_draft',
        draftId: draft.id
      })
      if (!mountedRef.current) return
      if (res && res.ok === false) {
        setActionError(res.error || 'Could not open draft in Email workspace.')
      }
    } catch (err) {
      if (!mountedRef.current) return
      setActionError(formatErrorMessage(err))
    }
  }

  const handleDismissError = (): void => {
    setActionError(null)
    if (draft.lastError) {
      setDismissedDraftError(draft.lastError)
    }
  }

  return (
    <div className={cardClasses} role="region" aria-label="Email draft preview">
      <div className="em-db-head">
        <div className="em-db-head-left">
          <Icon name="mail" size={14} />
          <span className="em-db-title">{draft.subject || '(No subject)'}</span>
        </div>
        <div className="em-db-head-right">
          {sentTimestamp && <span className="em-db-timestamp">Sent {sentTimestamp}</span>}
          <Badge tone={badge.tone}>{badge.label}</Badge>
        </div>
      </div>

      {visibleError && (
        <div className="em-db-banner-wrap">
          <Banner
            tone="err"
            onDismiss={handleDismissError}
            actions={
              canSend ? (
                <Button
                  variant="secondary"
                  size="sm"
                  icon="refresh"
                  onClick={() => void handleSend()}
                >
                  Retry
                </Button>
              ) : undefined
            }
          >
            {visibleError}
          </Banner>
        </div>
      )}

      {isEditing && editForm ? (
        <div className="em-db-form">
          <Field label="From" htmlFor={`${idPrefix}-from`}>
            {accounts.length > 1 ? (
              <Select
                id={`${idPrefix}-from`}
                aria-label="From"
                value={editForm.accountId}
                disabled={isSaving}
                onChange={(e) => setEditForm({ ...editForm, accountId: e.target.value })}
              >
                {!accounts.some((acc) => acc.id === editForm.accountId) && editForm.accountId && (
                  <option value={editForm.accountId}>
                    {resolveFromLabel(editForm.accountId, accounts, initialAccount)}
                  </option>
                )}
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {formatAccountLabel(acc)}
                  </option>
                ))}
              </Select>
            ) : (
              <div className="em-db-form-readonly">{fromLabel}</div>
            )}
          </Field>

          <Field label="To" htmlFor={`${idPrefix}-to`}>
            <Input
              id={`${idPrefix}-to`}
              aria-label="To"
              value={editForm.toText}
              placeholder="alice@example.com, bob@example.com"
              disabled={isSaving}
              onChange={(e) => setEditForm({ ...editForm, toText: e.target.value })}
            />
          </Field>

          <Field label="Cc" htmlFor={`${idPrefix}-cc`}>
            <Input
              id={`${idPrefix}-cc`}
              aria-label="Cc"
              value={editForm.ccText}
              placeholder="Optional Cc recipients"
              disabled={isSaving}
              onChange={(e) => setEditForm({ ...editForm, ccText: e.target.value })}
            />
          </Field>

          <Field label="Bcc" htmlFor={`${idPrefix}-bcc`}>
            <Input
              id={`${idPrefix}-bcc`}
              aria-label="Bcc"
              value={editForm.bccText}
              placeholder="Optional Bcc recipients"
              disabled={isSaving}
              onChange={(e) => setEditForm({ ...editForm, bccText: e.target.value })}
            />
          </Field>

          <Field label="Subject" htmlFor={`${idPrefix}-subject`}>
            <Input
              id={`${idPrefix}-subject`}
              aria-label="Subject"
              value={editForm.subject}
              disabled={isSaving}
              onChange={(e) => setEditForm({ ...editForm, subject: e.target.value })}
            />
          </Field>

          <Field label="Body" htmlFor={`${idPrefix}-body`}>
            <Textarea
              id={`${idPrefix}-body`}
              aria-label="Body"
              rows={6}
              className="em-db-form-textarea"
              value={editForm.body}
              disabled={isSaving}
              onChange={(e) => setEditForm({ ...editForm, body: e.target.value })}
            />
          </Field>
        </div>
      ) : (
        <>
          <dl className="em-db-meta">
            <dt className="em-db-meta-label">From</dt>
            <dd className="em-db-meta-value">
              {accounts.length > 1 && canEdit ? (
                <Select
                  aria-label="From account"
                  className="em-db-from-select"
                  value={draft.accountId}
                  disabled={isBusy}
                  onChange={(e) => void handlePreviewAccountChange(e.target.value)}
                >
                  {!accounts.some((acc) => acc.id === draft.accountId) && draft.accountId && (
                    <option value={draft.accountId}>{fromLabel}</option>
                  )}
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {formatAccountLabel(acc)}
                    </option>
                  ))}
                </Select>
              ) : (
                fromLabel
              )}
            </dd>

            <dt className="em-db-meta-label">To</dt>
            <dd className="em-db-meta-value">
              {draft.to.length > 0 ? formatAddressList(draft.to) : '(No recipients)'}
            </dd>

            {draft.cc.length > 0 && (
              <>
                <dt className="em-db-meta-label">Cc</dt>
                <dd className="em-db-meta-value">{formatAddressList(draft.cc)}</dd>
              </>
            )}

            {draft.bcc.length > 0 && (
              <>
                <dt className="em-db-meta-label">Bcc</dt>
                <dd className="em-db-meta-value">{formatAddressList(draft.bcc)}</dd>
              </>
            )}

            <dt className="em-db-meta-label">Subject</dt>
            <dd className="em-db-meta-value em-db-meta-subject">
              {draft.subject || '(No subject)'}
            </dd>
          </dl>

          <div className="em-db-body">
            {draft.body ? draft.body : <span className="em-db-body-empty">(Empty body)</span>}
          </div>
        </>
      )}

      <div className="em-db-foot">
        <div className="em-db-foot-left">
          {!isEditing && hasPersistedId && draft.status !== 'discarded' && (
            <Button
              variant="ghost"
              icon="externalLink"
              disabled={isDiscarding}
              onClick={() => void handleOpenInMail()}
            >
              Open in Mail
            </Button>
          )}
          {!isEditing && canEdit && (
            <Button
              variant="ghost"
              icon="trash"
              className="em-db-danger-ghost"
              disabled={isBusy}
              onClick={() => void handleDiscard()}
            >
              {isDiscarding ? 'Discarding…' : 'Discard'}
            </Button>
          )}
          {isTerminal && draft.status === 'discarded' && (
            <span className="em-db-foot-status">Draft discarded</span>
          )}
        </div>

        <div className="em-db-foot-right">
          {isEditing ? (
            <>
              <Button variant="secondary" disabled={isSaving} onClick={handleCancelEdit}>
                Cancel
              </Button>
              <Button
                variant="primary"
                icon="check"
                disabled={isSaving}
                onClick={() => void handleSaveEdit()}
              >
                {isSaving ? 'Saving…' : 'Save'}
              </Button>
            </>
          ) : (
            <>
              {canEdit && (
                <Button
                  variant="secondary"
                  icon="edit"
                  disabled={isBusy}
                  onClick={handleStartEdit}
                >
                  Edit
                </Button>
              )}
              {!isTerminal && (
                <Button
                  variant="primary"
                  icon={isSending || draft.status === 'sending' ? undefined : 'diagonalArrow'}
                  disabled={!hasPersistedId || isBusy}
                  onClick={() => void handleSend()}
                >
                  {isSending || draft.status === 'sending'
                    ? 'Sending…'
                    : draft.status === 'failed'
                      ? 'Retry Send'
                      : 'Send'}
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export default function mount(container: HTMLElement, ctx: ChatBlockExtensionContext): () => void {
  const releaseStyles = blockStyles.acquire()
  const root = createRoot(container)
  root.render(<EmailDraftBlock ctx={ctx} />)
  return () => {
    root.unmount()
    releaseStyles()
  }
}
