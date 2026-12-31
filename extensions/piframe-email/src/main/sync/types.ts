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
  htmlBody?: string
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
}

export interface EmailPullMessagesParams {
  query?: string
  cursor?: string
  historyId?: string
  maxMessages?: number
  lookbackDays?: number
  hydrateBodies?: boolean
  shouldHydrate?: (record: RemoteMessageRecord) => boolean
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
