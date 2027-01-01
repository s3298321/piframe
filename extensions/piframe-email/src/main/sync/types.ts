/**
 * Pluggable sync adapter contracts for `piframe-email`.
 *
 * `RemoteMessageRecord` aligns directly with `EmailStore.upsertRemoteMessage`.
 * Zero external runtime dependencies (imports `../../shared/types` only).
 */

import type {
  EmailAddress,
  EmailAttachmentMeta,
  EmailFolder,
  EmailProbeResult
} from '../../shared/types'

export type EmailSyncAuthLayer = 'mcp' | 'toolkit'

export class EmailSyncAuthRequiredError extends Error {
  readonly code = 'EMAIL_SYNC_AUTH_REQUIRED' as const
  readonly layer: EmailSyncAuthLayer
  readonly connectUrl?: string

  constructor(
    message: string,
    options: {
      layer: EmailSyncAuthLayer
      connectUrl?: string
      cause?: unknown
    }
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'EmailSyncAuthRequiredError'
    this.layer = options.layer
    if (options.connectUrl) {
      this.connectUrl = options.connectUrl
    }
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export interface RemoteMessageRecord {
  remoteId: string
  remoteThreadId?: string
  folder: EmailFolder
  labels: string[]
  from: EmailAddress
  to: EmailAddress[]
  cc?: EmailAddress[]
  bcc?: EmailAddress[]
  replyTo?: EmailAddress[]
  subject: string
  snippet: string
  date: string
  isRead: boolean
  isStarred: boolean
  hasAttachments: boolean
  attachments?: EmailAttachmentMeta[]
  textBody?: string
  htmlBody?: string
  messageIdHeader?: string
  inReplyTo?: string
  references?: string[]
}

export interface RemoteProfileInfo {
  email?: string
  name?: string
  historyId?: string
}

export interface SendEmailPayload {
  to: EmailAddress[]
  cc?: EmailAddress[]
  bcc?: EmailAddress[]
  subject: string
  body: string
  threadId?: string
  remoteThreadId?: string
  replyToMessageId?: string
  inReplyTo?: string
  references?: string[]
}

export interface SendEmailResult {
  remoteId?: string
  remoteThreadId?: string
  sentAt?: string
}

export interface ModifyMessagePayload {
  isRead?: boolean
  isStarred?: boolean
  folder?: EmailFolder
  addLabels?: string[]
  removeLabels?: string[]
  remoteThreadId?: string
}

export interface EmailPullMessagesParams {
  query?: string
  cursor?: string
  historyId?: string
  maxMessages?: number
  lookbackDays?: number
  includeTrash?: boolean
  hydrateBodies?: boolean
  shouldHydrate?: (record: RemoteMessageRecord) => boolean
}

export const REMOTE_MESSAGE_EXPLICIT_FIELDS = Symbol.for('piframe.email.remoteExplicitFields')

export function markRemoteExplicitFields(
  record: RemoteMessageRecord,
  fields: ReadonlySet<string>
): RemoteMessageRecord {
  Object.defineProperty(record, REMOTE_MESSAGE_EXPLICIT_FIELDS, {
    value: fields,
    enumerable: false,
    configurable: true
  })
  return record
}

export function getRemoteExplicitFields(record: unknown): ReadonlySet<string> | undefined {
  if (!record || typeof record !== 'object') return undefined
  return (record as { [REMOTE_MESSAGE_EXPLICIT_FIELDS]?: ReadonlySet<string> })[
    REMOTE_MESSAGE_EXPLICIT_FIELDS
  ]
}

/**
 * Merges a hydrated `getMessage` detail record onto a list `stub`, preserving
 * populated stub metadata (`folder`, `labels`, `isRead`, `isStarred`, `date`,
 * `subject`, `from`, `to`, `snippet`) whenever the detail payload omitted them.
 */
export function mergeRemoteMessage(
  stub: RemoteMessageRecord,
  detail: RemoteMessageRecord
): RemoteMessageRecord {
  const explicit = (detail as { [REMOTE_MESSAGE_EXPLICIT_FIELDS]?: ReadonlySet<string> })[
    REMOTE_MESSAGE_EXPLICIT_FIELDS
  ]
  const hasExplicit = (field: string): boolean | undefined =>
    explicit ? explicit.has(field) : undefined

  const detailLabelsExplicit = hasExplicit('labels')
  const labels =
    detailLabelsExplicit !== undefined
      ? detailLabelsExplicit
        ? detail.labels
        : stub.labels
      : detail.labels.length > 0
        ? detail.labels
        : stub.labels

  const detailFolderExplicit = hasExplicit('folder')
  const folder =
    detailFolderExplicit !== undefined
      ? detailFolderExplicit
        ? detail.folder
        : stub.folder
      : detail.folder === 'inbox' && stub.folder !== 'inbox' && detail.labels.length === 0
        ? stub.folder
        : detail.folder

  const detailIsReadExplicit = hasExplicit('isRead')
  const isRead =
    detailIsReadExplicit !== undefined
      ? detailIsReadExplicit
        ? detail.isRead
        : stub.isRead
      : detail.isRead === true && stub.isRead === false && detail.labels.length === 0
        ? stub.isRead
        : detail.isRead

  const detailIsStarredExplicit = hasExplicit('isStarred')
  const isStarred =
    detailIsStarredExplicit !== undefined
      ? detailIsStarredExplicit
        ? detail.isStarred
        : stub.isStarred
      : detail.isStarred === false && stub.isStarred === true && detail.labels.length === 0
        ? stub.isStarred
        : detail.isStarred

  const detailDateExplicit = hasExplicit('date')
  const date =
    detailDateExplicit !== undefined
      ? detailDateExplicit
        ? detail.date
        : stub.date
      : detail.date || stub.date

  const detailSubjectExplicit = hasExplicit('subject')
  const subject =
    detailSubjectExplicit !== undefined
      ? detailSubjectExplicit && (detail.subject !== '' || !stub.subject)
        ? detail.subject
        : stub.subject
      : detail.subject || stub.subject

  const from = detail.from?.email ? detail.from : stub.from
  const to = detail.to.length > 0 ? detail.to : stub.to
  const cc = detail.cc && detail.cc.length > 0 ? detail.cc : stub.cc
  const bcc = detail.bcc && detail.bcc.length > 0 ? detail.bcc : stub.bcc
  const replyTo = detail.replyTo && detail.replyTo.length > 0 ? detail.replyTo : stub.replyTo

  const detailSnippetExplicit = hasExplicit('snippet')
  const snippet =
    detailSnippetExplicit && detail.snippet
      ? detail.snippet
      : stub.snippet || detail.snippet

  const attachments =
    detail.attachments && detail.attachments.length > 0 ? detail.attachments : stub.attachments
  const hasAttachments = Boolean(
    detail.hasAttachments || stub.hasAttachments || (attachments?.length ?? 0) > 0
  )

  const merged: RemoteMessageRecord = {
    remoteId: detail.remoteId || stub.remoteId,
    ...(detail.remoteThreadId ?? stub.remoteThreadId
      ? { remoteThreadId: detail.remoteThreadId ?? stub.remoteThreadId }
      : {}),
    folder,
    labels,
    from,
    to,
    ...(cc ? { cc } : {}),
    ...(bcc ? { bcc } : {}),
    ...(replyTo ? { replyTo } : {}),
    subject,
    snippet,
    date,
    isRead,
    isStarred,
    hasAttachments,
    ...(attachments ? { attachments } : {}),
    ...(detail.textBody !== undefined
      ? { textBody: detail.textBody }
      : stub.textBody !== undefined
        ? { textBody: stub.textBody }
        : {}),
    ...(detail.htmlBody !== undefined
      ? { htmlBody: detail.htmlBody }
      : stub.htmlBody !== undefined
        ? { htmlBody: stub.htmlBody }
        : {}),
    ...(detail.messageIdHeader ?? stub.messageIdHeader
      ? { messageIdHeader: detail.messageIdHeader ?? stub.messageIdHeader }
      : {}),
    ...(detail.inReplyTo ?? stub.inReplyTo
      ? { inReplyTo: detail.inReplyTo ?? stub.inReplyTo }
      : {}),
    ...(detail.references ?? stub.references
      ? { references: detail.references ?? stub.references }
      : {})
  }

  const stubExplicit = getRemoteExplicitFields(stub)
  if (stubExplicit || explicit) {
    const union = new Set<string>()
    if (stubExplicit) {
      for (const f of stubExplicit) union.add(f)
    }
    if (explicit) {
      for (const f of explicit) union.add(f)
    }
    markRemoteExplicitFields(merged, union)
  }

  return merged
}

export interface EmailPullMessagesResult {
  messages: RemoteMessageRecord[]
  nextCursor?: string
  nextHistoryId?: string
  nextDeltaLink?: string
  fullSyncRequired?: boolean
}

export interface EmailSyncAdapter {
  readonly providerKey: string
  probe(): Promise<EmailProbeResult>
  getProfile(): Promise<RemoteProfileInfo | null>
  pullMessages(params?: EmailPullMessagesParams): Promise<EmailPullMessagesResult>
  searchMessages(query: string, limit?: number): Promise<RemoteMessageRecord[]>
  getMessage(remoteId: string): Promise<RemoteMessageRecord | null>
  sendEmail(payload: SendEmailPayload): Promise<SendEmailResult>
  modifyMessage(remoteId: string, patch: ModifyMessagePayload): Promise<void>
  trashMessage(remoteId: string): Promise<void>
}
