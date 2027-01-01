/**
 * Local-first, lazy, atomic, path-validated EmailStore for `piframe-email`.
 *
 * All data lives strictly under `<project>/.piframe/extension-data/piframe-email/`:
 * - `.gitignore` (`*\n`, written lazily on first mutation)
 * - `accounts.json`
 * - `messages-index.json`
 * - `messages/<accountId>/<messageId>.json`
 * - `drafts.json`
 *
 * Zero external runtime dependencies (Node built-ins + `../shared/*` only).
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  htmlToPlainText,
  makeSnippet,
  normalizeSubjectForThread,
  parseAddressList,
  parseEmailAddress
} from '../shared/email-utils'
import { getRemoteExplicitFields } from './sync/types'
import {
  ACCOUNT_COLORS,
  type CreateDraftInput,
  type EmailAccountRecord,
  type EmailAccountSyncBinding,
  type EmailAccountView,
  type EmailAddress,
  type EmailAttachmentMeta,
  type EmailDraft,
  type EmailDraftStatus,
  type EmailFolder,
  type EmailMessageDetail,
  type EmailMessageSummary,
  type EmailThreadSummary,
  type EmailViewFilter,
  type UpdateDraftInput
} from '../shared/types'

export const EMAIL_DATA_REL = path.join('.piframe', 'extension-data', 'piframe-email')
export const GITIGNORE_FILE_NAME = '.gitignore'
export const GITIGNORE_CONTENT = '*\n'

const ACCOUNTS_FILE_NAME = 'accounts.json'
const MESSAGES_INDEX_FILE_NAME = 'messages-index.json'
const MESSAGES_DIR_NAME = 'messages'
const DRAFTS_FILE_NAME = 'drafts.json'

const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/
const EMAIL_BASIC_RE = /^[^\s@<>]+@[^\s@<>]+$/
const VIRTUAL_TIMESTAMP = '1970-01-01T00:00:00.000Z'
const DEFAULT_MAX_CACHED = 1000

const VALID_FOLDERS = new Set<EmailFolder>(['inbox', 'sent', 'archive', 'trash'])
const VALID_DRAFT_STATUSES = new Set<EmailDraftStatus>([
  'draft',
  'sending',
  'sent',
  'discarded',
  'failed'
])
const TERMINAL_DRAFT_STATUSES = new Set<EmailDraftStatus>(['sent', 'discarded'])

export class EmailValidationError extends Error {
  readonly code = 'EEMAIL_VALIDATION' as const

  constructor(message: string) {
    super(message)
    this.name = 'EmailValidationError'
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export class EmailNotFoundError extends Error {
  readonly code = 'EEMAIL_NOT_FOUND' as const

  constructor(message: string) {
    super(message)
    this.name = 'EmailNotFoundError'
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export class EmailPathError extends Error {
  readonly code = 'EEMAIL_PATH' as const

  constructor(message: string) {
    super(message)
    this.name = 'EmailPathError'
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export interface CreateAccountInput {
  id?: string
  name: string
  email?: string
  color?: string
  visible?: boolean
  isDefault?: boolean
  signature?: string
}

export type UpdateAccountPatch = Partial<
  Pick<
    EmailAccountRecord,
    'name' | 'email' | 'color' | 'visible' | 'isDefault' | 'signature' | 'resolvedPreset' | 'lastSyncedAt'
  >
>

export interface RemoteMessageUpsertInput {
  id?: string
  threadId?: string
  remoteId: string
  remoteThreadId?: string
  folder?: EmailFolder
  labels?: string[]
  from: EmailAddress | string
  to?: EmailAddress[] | string
  cc?: EmailAddress[] | string
  bcc?: EmailAddress[] | string
  replyTo?: EmailAddress[] | string
  subject?: string
  snippet?: string
  textBody?: string
  htmlBody?: string
  date?: string
  isRead?: boolean
  isStarred?: boolean
  hasAttachments?: boolean
  attachments?: EmailAttachmentMeta[]
  messageIdHeader?: string
  inReplyTo?: string
  references?: string[]
  syncedAt?: string
}

export interface LocalSentMessageInput {
  id?: string
  accountId: string
  threadId?: string
  remoteId?: string
  remoteThreadId?: string
  from?: EmailAddress | string
  to: EmailAddress[] | string
  cc?: EmailAddress[] | string
  bcc?: EmailAddress[] | string
  replyTo?: EmailAddress[] | string
  subject: string
  textBody: string
  htmlBody?: string
  date?: string
  labels?: string[]
  hasAttachments?: boolean
  attachments?: EmailAttachmentMeta[]
  messageIdHeader?: string
  inReplyTo?: string
  references?: string[]
}

export interface MessageListFilter {
  accountId?: string
  accountIds?: string[]
  folder?: EmailViewFilter
  unreadOnly?: boolean
  starredOnly?: boolean
  query?: string
  limit?: number
}

export interface MessageTargetIds {
  messageIds?: string[]
  threadId?: string
  accountId?: string
}

export type DraftUpdatePatch = Omit<UpdateDraftInput, 'id'> & { id?: string }

interface AccountsFilePayload {
  version: 1
  accounts: EmailAccountRecord[]
}

interface MessagesIndexPayload {
  version: 1
  messages: EmailMessageSummary[]
}

interface DraftsFilePayload {
  version: 1
  drafts: EmailDraft[]
}

function getErrnoCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err) {
    const code = (err as { code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

export function resolveRealPathWithClosestAncestor(targetPath: string): string {
  const resolved = path.resolve(targetPath)
  const missingParts: string[] = []
  let current = resolved

  for (;;) {
    try {
      const real = fs.realpathSync(current)
      return missingParts.length === 0 ? real : path.join(real, ...missingParts.reverse())
    } catch (err) {
      const code = getErrnoCode(err)
      if (code === 'ENOENT') {
        try {
          fs.lstatSync(current)
          throw new EmailPathError(`Path contains a dangling symlink: ${targetPath}`)
        } catch (lstatErr) {
          if (lstatErr instanceof EmailPathError) throw lstatErr
          if (getErrnoCode(lstatErr) !== 'ENOENT') {
            throw new EmailPathError(`Invalid path: ${targetPath}`)
          }
        }
        const parent = path.dirname(current)
        if (parent === current) {
          return missingParts.length === 0 ? current : path.join(current, ...missingParts.reverse())
        }
        missingParts.push(path.basename(current))
        current = parent
        continue
      }
      throw new EmailPathError(`Invalid path or symlink target: ${targetPath}`)
    }
  }
}

export function assertInsideRoot(
  rootPath: string,
  candidatePath: string,
  allowEqual = true
): string {
  const rootReal = resolveRealPathWithClosestAncestor(rootPath)
  const targetReal = resolveRealPathWithClosestAncestor(candidatePath)
  const rel = path.relative(rootReal, targetReal)
  const inside = rel === '' ? allowEqual : !rel.startsWith('..') && !path.isAbsolute(rel)
  if (!inside) {
    throw new EmailPathError(`Path escapes allowed directory: ${candidatePath}`)
  }
  return targetReal
}

export function atomicWriteFile(
  rootPath: string,
  targetPath: string,
  content: string
): string {
  assertInsideRoot(rootPath, targetPath, false)
  const dir = path.dirname(targetPath)
  fs.mkdirSync(dir, { recursive: true })
  const targetReal = assertInsideRoot(rootPath, targetPath, false)
  const tmpName = `.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`
  const tmpPath = path.join(path.dirname(targetReal), tmpName)
  try {
    fs.writeFileSync(tmpPath, content, 'utf8')
    fs.renameSync(tmpPath, targetReal)
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath)
    } catch {
      // Best-effort temp file cleanup.
    }
    throw err
  }
  return targetReal
}

export function ensureDataDir(projectPath: string, rootDir: string): void {
  assertInsideRoot(projectPath, rootDir, false)
  fs.mkdirSync(rootDir, { recursive: true })
  const gitignorePath = path.join(rootDir, GITIGNORE_FILE_NAME)
  assertInsideRoot(rootDir, gitignorePath, false)
  if (fs.existsSync(gitignorePath)) {
    const existing = fs.readFileSync(gitignorePath, 'utf8')
    if (existing === GITIGNORE_CONTENT) return
  }
  atomicWriteFile(rootDir, gitignorePath, GITIGNORE_CONTENT)
}

export function assertSafeId(id: unknown, kind: string): string {
  if (typeof id !== 'string' || !SAFE_ID_RE.test(id)) {
    throw new EmailPathError(`Invalid or unsafe ${kind} id`)
  }
  return id
}

function assertValidFolder(folder: unknown): EmailFolder {
  if (typeof folder !== 'string' || !VALID_FOLDERS.has(folder as EmailFolder)) {
    throw new EmailValidationError(`Invalid email folder: ${String(folder)}`)
  }
  return folder as EmailFolder
}

function assertValidDraftStatus(status: unknown): EmailDraftStatus {
  if (typeof status !== 'string' || !VALID_DRAFT_STATUSES.has(status as EmailDraftStatus)) {
    throw new EmailValidationError(`Invalid draft status: ${String(status)}`)
  }
  return status as EmailDraftStatus
}

function normalizeEmailField(value: string | undefined): string {
  if (value === undefined) return ''
  const trimmed = value.trim().toLowerCase()
  if (!trimmed) return ''
  if (!EMAIL_BASIC_RE.test(trimmed)) {
    throw new EmailValidationError(`Invalid email address: "${value}"`)
  }
  return trimmed
}

function normalizeSenderAddress(raw: EmailAddress | string | undefined): EmailAddress {
  if (!raw) return { email: '' }
  if (typeof raw === 'string') {
    const parsed = parseEmailAddress(raw)
    if (parsed) return parsed
    const trimmed = raw.trim()
    return trimmed ? { email: trimmed } : { email: '' }
  }
  const email = typeof raw.email === 'string' ? raw.email.trim().toLowerCase() : ''
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  return name ? { name, email } : { email }
}

function normalizeIsoDate(raw: string | undefined, fallback: string): string {
  if (!raw || typeof raw !== 'string') return fallback
  const ms = Date.parse(raw)
  if (!Number.isFinite(ms)) return fallback
  return new Date(ms).toISOString()
}

function deterministicId(prefix: string, accountId: string, value: string): string {
  const hash = crypto.createHash('sha256').update(`${accountId}:${value}`).digest('hex').slice(0, 16)
  return `${prefix}_${hash}`
}

function humanizeAccountId(accountId: string): string {
  const words = accountId
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
  return words.length > 0 ? words.join(' ') : 'Account'
}

function cloneAddress(addr: EmailAddress): EmailAddress {
  return addr.name ? { name: addr.name, email: addr.email } : { email: addr.email }
}

function cloneAttachments(list?: EmailAttachmentMeta[]): EmailAttachmentMeta[] | undefined {
  return list ? list.map((att) => ({ ...att })) : undefined
}

function cloneAccount(acc: EmailAccountRecord): EmailAccountRecord {
  return { ...acc }
}

function cloneSummary(msg: EmailMessageSummary): EmailMessageSummary {
  return {
    id: msg.id,
    accountId: msg.accountId,
    threadId: msg.threadId,
    ...(msg.remoteId !== undefined ? { remoteId: msg.remoteId } : {}),
    ...(msg.remoteThreadId !== undefined ? { remoteThreadId: msg.remoteThreadId } : {}),
    folder: msg.folder,
    labels: [...msg.labels],
    from: cloneAddress(msg.from),
    to: msg.to.map(cloneAddress),
    ...(msg.cc !== undefined ? { cc: msg.cc.map(cloneAddress) } : {}),
    ...(msg.bcc !== undefined ? { bcc: msg.bcc.map(cloneAddress) } : {}),
    ...(msg.replyTo !== undefined ? { replyTo: msg.replyTo.map(cloneAddress) } : {}),
    subject: msg.subject,
    snippet: msg.snippet,
    date: msg.date,
    isRead: msg.isRead,
    isStarred: msg.isStarred,
    hasAttachments: msg.hasAttachments,
    ...(msg.attachments !== undefined ? { attachments: cloneAttachments(msg.attachments) } : {}),
    ...(msg.syncedAt !== undefined ? { syncedAt: msg.syncedAt } : {}),
    updatedAt: msg.updatedAt
  }
}

function cloneDetail(detail: EmailMessageDetail): EmailMessageDetail {
  return {
    ...cloneSummary(detail),
    textBody: detail.textBody,
    ...(detail.htmlBody !== undefined ? { htmlBody: detail.htmlBody } : {}),
    ...(detail.messageIdHeader !== undefined ? { messageIdHeader: detail.messageIdHeader } : {}),
    ...(detail.inReplyTo !== undefined ? { inReplyTo: detail.inReplyTo } : {}),
    ...(detail.references !== undefined ? { references: [...detail.references] } : {})
  }
}

function cloneDraft(draft: EmailDraft): EmailDraft {
  return {
    ...draft,
    to: draft.to.map(cloneAddress),
    cc: draft.cc.map(cloneAddress),
    bcc: draft.bcc.map(cloneAddress)
  }
}

function addressesEqual(a: EmailAddress[] | undefined, b: EmailAddress[] | undefined): boolean {
  const listA = a ?? []
  const listB = b ?? []
  if (listA.length !== listB.length) return false
  for (let i = 0; i < listA.length; i++) {
    if (listA[i].email !== listB[i].email || (listA[i].name ?? '') !== (listB[i].name ?? '')) {
      return false
    }
  }
  return true
}

function stringArraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function attachmentsEqual(
  a: EmailAttachmentMeta[] | undefined,
  b: EmailAttachmentMeta[] | undefined
): boolean {
  const listA = a ?? []
  const listB = b ?? []
  if (listA.length !== listB.length) return false
  for (let i = 0; i < listA.length; i++) {
    if (
      listA[i].id !== listB[i].id ||
      listA[i].filename !== listB[i].filename ||
      listA[i].mimeType !== listB[i].mimeType ||
      listA[i].size !== listB[i].size
    ) {
      return false
    }
  }
  return true
}

function summariesEquivalent(a: EmailMessageSummary, b: EmailMessageSummary): boolean {
  return (
    a.id === b.id &&
    a.accountId === b.accountId &&
    a.threadId === b.threadId &&
    a.remoteId === b.remoteId &&
    a.remoteThreadId === b.remoteThreadId &&
    a.folder === b.folder &&
    stringArraysEqual(a.labels, b.labels) &&
    a.from.email === b.from.email &&
    (a.from.name ?? '') === (b.from.name ?? '') &&
    addressesEqual(a.to, b.to) &&
    addressesEqual(a.cc, b.cc) &&
    addressesEqual(a.bcc, b.bcc) &&
    addressesEqual(a.replyTo, b.replyTo) &&
    a.subject === b.subject &&
    a.snippet === b.snippet &&
    a.date === b.date &&
    a.isRead === b.isRead &&
    a.isStarred === b.isStarred &&
    a.hasAttachments === b.hasAttachments &&
    attachmentsEqual(a.attachments, b.attachments)
  )
}

function toTimestampMs(iso: string): number {
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : 0
}

function addressMatchesQuery(addr: EmailAddress, needle: string): boolean {
  if (addr.email.toLowerCase().includes(needle)) return true
  if (addr.name && addr.name.toLowerCase().includes(needle)) return true
  return false
}

function summaryMatchesQuery(summary: EmailMessageSummary, needle: string): boolean {
  if (summary.subject.toLowerCase().includes(needle)) return true
  if (summary.snippet.toLowerCase().includes(needle)) return true
  if (addressMatchesQuery(summary.from, needle)) return true
  if (summary.to.some((addr) => addressMatchesQuery(addr, needle))) return true
  if (summary.cc?.some((addr) => addressMatchesQuery(addr, needle))) return true
  if (summary.bcc?.some((addr) => addressMatchesQuery(addr, needle))) return true
  if (summary.labels.some((label) => label.toLowerCase().includes(needle))) return true
  if (summary.attachments?.some((att) => att.filename.toLowerCase().includes(needle))) return true
  return false
}

function matchesFolderFilter(msg: EmailMessageSummary, folder?: EmailViewFilter): boolean {
  if (!folder) return true
  switch (folder) {
    case 'inbox':
      return msg.folder === 'inbox'
    case 'sent':
      return msg.folder === 'sent'
    case 'archive':
      return msg.folder === 'archive'
    case 'trash':
      return msg.folder === 'trash'
    case 'unread':
      return msg.folder !== 'trash' && !msg.isRead
    case 'starred':
      return msg.folder !== 'trash' && msg.isStarred
    case 'drafts':
      return false
  }
}

export class EmailStore {
  readonly projectPath: string
  readonly rootDir: string

  constructor(projectPath: string) {
    if (!projectPath || typeof projectPath !== 'string') {
      throw new EmailPathError('Project path must be a non-empty string')
    }
    this.projectPath = projectPath
    const candidate = path.join(projectPath, EMAIL_DATA_REL)
    assertInsideRoot(projectPath, candidate, false)
    this.rootDir = candidate
  }

  private getAccountsPath(): string {
    const target = path.join(this.rootDir, ACCOUNTS_FILE_NAME)
    assertInsideRoot(this.rootDir, target, false)
    return target
  }

  private getMessagesIndexPath(): string {
    const target = path.join(this.rootDir, MESSAGES_INDEX_FILE_NAME)
    assertInsideRoot(this.rootDir, target, false)
    return target
  }

  private getAccountMessagesDir(accountId: string): string {
    const safeAccountId = assertSafeId(accountId, 'account')
    const target = path.join(this.rootDir, MESSAGES_DIR_NAME, safeAccountId)
    assertInsideRoot(this.rootDir, target, false)
    return target
  }

  private getMessagePath(accountId: string, messageId: string): string {
    const safeAccountId = assertSafeId(accountId, 'account')
    const safeMessageId = assertSafeId(messageId, 'message')
    const target = path.join(this.rootDir, MESSAGES_DIR_NAME, safeAccountId, `${safeMessageId}.json`)
    assertInsideRoot(this.rootDir, target, false)
    return target
  }

  private getDraftsPath(): string {
    const target = path.join(this.rootDir, DRAFTS_FILE_NAME)
    assertInsideRoot(this.rootDir, target, false)
    return target
  }

  private readJsonFile<T>(filePath: string): T | null {
    if (!fs.existsSync(filePath)) return null
    const real = assertInsideRoot(this.rootDir, filePath, false)
    const raw = fs.readFileSync(real, 'utf8')
    try {
      return JSON.parse(raw) as T
    } catch {
      throw new EmailValidationError(`Corrupted JSON file: ${path.basename(filePath)}`)
    }
  }

  private writeJsonFile(filePath: string, data: unknown): void {
    ensureDataDir(this.projectPath, this.rootDir)
    atomicWriteFile(this.rootDir, filePath, `${JSON.stringify(data, null, 2)}\n`)
  }

  private readAccounts(): EmailAccountRecord[] {
    const parsed = this.readJsonFile<Partial<AccountsFilePayload>>(this.getAccountsPath())
    if (!parsed || !Array.isArray(parsed.accounts)) return []
    return parsed.accounts.map(cloneAccount)
  }

  private writeAccounts(accounts: EmailAccountRecord[]): void {
    const payload: AccountsFilePayload = {
      version: 1,
      accounts: accounts.map(cloneAccount)
    }
    this.writeJsonFile(this.getAccountsPath(), payload)
  }

  private readMessageIndex(): EmailMessageSummary[] {
    const parsed = this.readJsonFile<Partial<MessagesIndexPayload>>(this.getMessagesIndexPath())
    if (!parsed || !Array.isArray(parsed.messages)) return []
    const summaries = parsed.messages.map(cloneSummary)
    let repairedAny = false

    // Self-heal summaries previously clobbered by ID-only stubs (empty sender & subject)
    // whenever the intact cached body JSON on disk still holds valid metadata.
    for (let i = 0; i < summaries.length; i++) {
      const msg = summaries[i]
      if (msg.from?.email || msg.subject) continue
      const msgPath = this.getMessagePath(msg.accountId, msg.id)
      if (!fs.existsSync(msgPath)) continue
      try {
        const real = assertInsideRoot(this.rootDir, msgPath, false)
        const bodyDoc = JSON.parse(fs.readFileSync(real, 'utf8')) as Partial<EmailMessageDetail>
        const bodyFrom = normalizeSenderAddress(bodyDoc.from)
        const bodySubject = typeof bodyDoc.subject === 'string' ? bodyDoc.subject : ''
        if (!bodyFrom.email && !bodySubject) continue

        if (bodyFrom.email) msg.from = bodyFrom
        if (bodySubject) msg.subject = bodySubject
        if (typeof bodyDoc.date === 'string' && Number.isFinite(Date.parse(bodyDoc.date))) {
          msg.date = new Date(Date.parse(bodyDoc.date)).toISOString()
        }
        if (msg.to.length === 0 && Array.isArray(bodyDoc.to) && bodyDoc.to.length > 0) {
          msg.to = bodyDoc.to.map(cloneAddress)
        }
        if (msg.labels.length === 0 && Array.isArray(bodyDoc.labels) && bodyDoc.labels.length > 0) {
          msg.labels = [...bodyDoc.labels]
          const upper = new Set(bodyDoc.labels.map((l) => l.toUpperCase()))
          if (typeof bodyDoc.isRead === 'boolean') {
            msg.isRead = bodyDoc.isRead
          } else {
            msg.isRead = !upper.has('UNREAD')
          }
          if (typeof bodyDoc.isStarred === 'boolean') {
            msg.isStarred = bodyDoc.isStarred
          } else {
            msg.isStarred = upper.has('STARRED')
          }
          if (typeof bodyDoc.folder === 'string' && VALID_FOLDERS.has(bodyDoc.folder as EmailFolder)) {
            msg.folder = bodyDoc.folder as EmailFolder
          }
        }
        repairedAny = true
      } catch {
        // Best-effort self-heal; never break index reads on malformed body files.
      }
    }

    if (repairedAny) {
      try {
        this.writeMessageIndex(summaries)
      } catch {
        // Best-effort persistence of repaired index.
      }
    }

    return summaries
  }

  private writeMessageIndex(messages: EmailMessageSummary[]): void {
    const payload: MessagesIndexPayload = {
      version: 1,
      messages: messages.map(cloneSummary)
    }
    this.writeJsonFile(this.getMessagesIndexPath(), payload)
  }

  private readDrafts(): EmailDraft[] {
    const parsed = this.readJsonFile<Partial<DraftsFilePayload>>(this.getDraftsPath())
    if (!parsed || !Array.isArray(parsed.drafts)) return []
    return parsed.drafts.map(cloneDraft)
  }

  private writeDrafts(drafts: EmailDraft[]): void {
    const payload: DraftsFilePayload = {
      version: 1,
      drafts: drafts.map(cloneDraft)
    }
    this.writeJsonFile(this.getDraftsPath(), payload)
  }

  private readMessageDetailInternal(summary: EmailMessageSummary): EmailMessageDetail {
    const msgPath = this.getMessagePath(summary.accountId, summary.id)
    if (!fs.existsSync(msgPath)) {
      return { ...cloneSummary(summary), textBody: '' }
    }
    try {
      const real = assertInsideRoot(this.rootDir, msgPath, false)
      const parsed = JSON.parse(fs.readFileSync(real, 'utf8')) as Partial<EmailMessageDetail>
      return {
        ...cloneSummary(summary),
        textBody: typeof parsed.textBody === 'string' ? parsed.textBody : '',
        ...(typeof parsed.htmlBody === 'string' ? { htmlBody: parsed.htmlBody } : {}),
        ...(typeof parsed.messageIdHeader === 'string'
          ? { messageIdHeader: parsed.messageIdHeader }
          : {}),
        ...(typeof parsed.inReplyTo === 'string' ? { inReplyTo: parsed.inReplyTo } : {}),
        ...(Array.isArray(parsed.references) ? { references: [...parsed.references] } : {})
      }
    } catch (err) {
      if (err instanceof EmailPathError) throw err
      return { ...cloneSummary(summary), textBody: '' }
    }
  }

  private resolveTargetIndices(
    messages: EmailMessageSummary[],
    ids: MessageTargetIds
  ): number[] {
    const messageIdSet = new Set<string>()
    if (ids.messageIds !== undefined) {
      for (const id of ids.messageIds) {
        messageIdSet.add(assertSafeId(id, 'message'))
      }
    }
    const threadId = ids.threadId !== undefined ? assertSafeId(ids.threadId, 'thread') : undefined
    const accountId =
      ids.accountId !== undefined ? assertSafeId(ids.accountId, 'account') : undefined

    if (messageIdSet.size === 0 && threadId === undefined) {
      return []
    }

    const matched: number[] = []
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i]
      if (accountId !== undefined && msg.accountId !== accountId) continue
      const matchMsg = messageIdSet.size > 0 && messageIdSet.has(msg.id)
      const matchThread = threadId !== undefined && msg.threadId === threadId
      if (matchMsg || matchThread) {
        matched.push(i)
      }
    }
    return matched
  }

  // ===========================================================================
  // Accounts
  // ===========================================================================

  listAccounts(bindings?: EmailAccountSyncBinding[]): EmailAccountView[] {
    const persisted = this.readAccounts()
    const unreadByAccount = this.getUnreadCountByAccount()
    const bindingMap = new Map<string, EmailAccountSyncBinding>()

    if (bindings) {
      for (const binding of bindings) {
        assertSafeId(binding.accountId, 'account')
        bindingMap.set(binding.accountId, { ...binding })
      }
    }

    const seen = new Set<string>()
    const views: EmailAccountView[] = []

    for (const acc of persisted) {
      seen.add(acc.id)
      const binding = bindingMap.get(acc.id)
      const resolvedPreset =
        acc.resolvedPreset ?? (binding && binding.preset !== 'auto' ? binding.preset : undefined)
      views.push({
        ...cloneAccount(acc),
        ...(resolvedPreset !== undefined ? { resolvedPreset } : {}),
        ...(binding ? { binding: { ...binding } } : {}),
        unreadCount: unreadByAccount[acc.id] ?? 0
      })
    }

    if (bindings) {
      let stubIdx = 0
      const hasDefault = persisted.some((acc) => acc.isDefault)
      for (const binding of bindings) {
        if (seen.has(binding.accountId)) continue
        seen.add(binding.accountId)
        const colorIndex = (persisted.length + stubIdx) % ACCOUNT_COLORS.length
        const isDefault = !hasDefault && stubIdx === 0
        stubIdx++
        views.push({
          id: binding.accountId,
          name: humanizeAccountId(binding.accountId),
          email: '',
          color: ACCOUNT_COLORS[colorIndex],
          visible: true,
          isDefault,
          ...(binding.preset !== 'auto' ? { resolvedPreset: binding.preset } : {}),
          createdAt: VIRTUAL_TIMESTAMP,
          updatedAt: VIRTUAL_TIMESTAMP,
          binding: { ...binding },
          unreadCount: unreadByAccount[binding.accountId] ?? 0
        })
      }
    }

    return views
  }

  getAccount(id: string, bindings?: EmailAccountSyncBinding[]): EmailAccountView | null {
    const safeId = assertSafeId(id, 'account')
    const found = this.listAccounts(bindings).find((acc) => acc.id === safeId)
    return found ? { ...found, ...(found.binding ? { binding: { ...found.binding } } : {}) } : null
  }

  createAccount(input: CreateAccountInput): EmailAccountRecord {
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (!name) {
      throw new EmailValidationError('Account name must be a non-empty string')
    }
    const id =
      input.id !== undefined
        ? assertSafeId(input.id, 'account')
        : `acc_${crypto.randomBytes(6).toString('hex')}`
    const email = normalizeEmailField(input.email)

    const accounts = this.readAccounts()
    if (accounts.some((acc) => acc.id === id)) {
      throw new EmailValidationError(`Account already exists: ${id}`)
    }

    const makeDefault = input.isDefault === true || (input.isDefault === undefined && accounts.length === 0)
    if (makeDefault) {
      for (const existing of accounts) {
        existing.isDefault = false
      }
    }

    const now = new Date().toISOString()
    const record: EmailAccountRecord = {
      id,
      name,
      email,
      color: input.color?.trim() || ACCOUNT_COLORS[accounts.length % ACCOUNT_COLORS.length],
      visible: input.visible ?? true,
      isDefault: makeDefault,
      ...(input.signature !== undefined ? { signature: input.signature } : {}),
      createdAt: now,
      updatedAt: now
    }

    accounts.push(record)
    this.writeAccounts(accounts)
    return cloneAccount(record)
  }

  updateAccount(id: string, patch: UpdateAccountPatch): EmailAccountRecord {
    const safeId = assertSafeId(id, 'account')
    const accounts = this.readAccounts()
    const idx = accounts.findIndex((acc) => acc.id === safeId)
    if (idx === -1) {
      throw new EmailNotFoundError(`Account not found: ${safeId}`)
    }

    const current = accounts[idx]
    if (patch.name !== undefined) {
      const name = typeof patch.name === 'string' ? patch.name.trim() : ''
      if (!name) {
        throw new EmailValidationError('Account name must be a non-empty string')
      }
      current.name = name
    }
    if (patch.email !== undefined) {
      current.email = normalizeEmailField(patch.email)
    }
    if (patch.color !== undefined) {
      current.color = patch.color.trim() || current.color
    }
    if (patch.visible !== undefined) {
      current.visible = Boolean(patch.visible)
    }
    if (patch.isDefault !== undefined) {
      if (patch.isDefault) {
        for (const other of accounts) {
          other.isDefault = other.id === safeId
        }
      } else {
        current.isDefault = false
      }
    }
    if (patch.signature !== undefined) {
      current.signature = patch.signature
    }
    if (patch.resolvedPreset !== undefined) {
      current.resolvedPreset = patch.resolvedPreset
    }
    if (patch.lastSyncedAt !== undefined) {
      current.lastSyncedAt = patch.lastSyncedAt
    }

    current.updatedAt = new Date().toISOString()
    this.writeAccounts(accounts)
    return cloneAccount(current)
  }

  removeAccount(id: string): { removed: boolean; purgedMessages: number; discardedDrafts: number } {
    const safeId = assertSafeId(id, 'account')
    const accounts = this.readAccounts()
    const accountIdx = accounts.findIndex((acc) => acc.id === safeId)
    const removed = accountIdx !== -1

    if (removed) {
      const wasDefault = accounts[accountIdx].isDefault
      accounts.splice(accountIdx, 1)
      if (wasDefault && accounts.length > 0 && !accounts.some((acc) => acc.isDefault)) {
        accounts[0].isDefault = true
      }
      this.writeAccounts(accounts)
    }

    const msgDir = this.getAccountMessagesDir(safeId)
    if (fs.existsSync(msgDir)) {
      const real = assertInsideRoot(this.rootDir, msgDir, false)
      fs.rmSync(real, { recursive: true, force: true })
    }

    const messages = this.readMessageIndex()
    const remainingMessages = messages.filter((msg) => msg.accountId !== safeId)
    const purgedMessages = messages.length - remainingMessages.length
    if (purgedMessages > 0) {
      this.writeMessageIndex(remainingMessages)
    }

    const drafts = this.readDrafts()
    const now = new Date().toISOString()
    let discardedDrafts = 0
    for (const draft of drafts) {
      if (draft.accountId === safeId && !TERMINAL_DRAFT_STATUSES.has(draft.status)) {
        draft.status = 'discarded'
        draft.lastError = 'Account removed'
        draft.updatedAt = now
        discardedDrafts++
      }
    }
    if (discardedDrafts > 0) {
      this.writeDrafts(drafts)
    }

    return { removed, purgedMessages, discardedDrafts }
  }

  // ===========================================================================
  // Messages & Threads
  // ===========================================================================

  findMessageByRemoteId(accountId: string, remoteId: string): EmailMessageSummary | null {
    const safeAccountId = assertSafeId(accountId, 'account')
    if (!remoteId) return null
    const found = this.readMessageIndex().find(
      (msg) => msg.accountId === safeAccountId && msg.remoteId === remoteId
    )
    return found ? cloneSummary(found) : null
  }

  hasMessageBody(accountId: string, messageId: string): boolean {
    const msgPath = this.getMessagePath(accountId, messageId)
    if (!fs.existsSync(msgPath)) return false
    try {
      const parsed = JSON.parse(fs.readFileSync(msgPath, 'utf8')) as {
        textBody?: unknown
        htmlBody?: unknown
      }
      const text = typeof parsed.textBody === 'string' ? parsed.textBody.trim() : ''
      const html = typeof parsed.htmlBody === 'string' ? parsed.htmlBody.trim() : ''
      // Self-heal previously corrupted hydrations where raw HTML leaked into textBody without htmlBody.
      if (
        !html &&
        /^<(?:!doctype\s+html|html|head|body|table|style|meta)\b/i.test(text)
      ) {
        return false
      }
      return text.length > 0 || html.length > 0
    } catch {
      return false
    }
  }

  upsertRemoteMessage(
    accountId: string,
    remote: RemoteMessageUpsertInput,
    options?: { skipBodyWriteIfExists?: boolean; preserveLocalFlags?: boolean }
  ): { message: EmailMessageSummary; created: boolean; updated: boolean } {
    const safeAccountId = assertSafeId(accountId, 'account')
    const remoteId = typeof remote.remoteId === 'string' ? remote.remoteId.trim() : ''
    if (!remoteId) {
      throw new EmailValidationError('Remote message remoteId must be a non-empty string')
    }

    const messages = this.readMessageIndex()
    let existingIdx = messages.findIndex(
      (msg) => msg.accountId === safeAccountId && msg.remoteId === remoteId
    )
    if (existingIdx === -1 && remote.id !== undefined) {
      const requestedId = assertSafeId(remote.id, 'message')
      existingIdx = messages.findIndex(
        (msg) => msg.accountId === safeAccountId && msg.id === requestedId
      )
    }

    const existing = existingIdx !== -1 ? messages[existingIdx] : null
    const now = new Date().toISOString()
    const id =
      existing?.id ??
      (remote.id !== undefined
        ? assertSafeId(remote.id, 'message')
        : deterministicId('msg', safeAccountId, remoteId))

    const explicit = getRemoteExplicitFields(remote)
    const hasExplicit = (field: string): boolean => explicit === undefined || explicit.has(field)

    const subject =
      remote.subject !== undefined && (!existing || hasExplicit('subject'))
        ? remote.subject
        : existing?.subject ?? ''
    const threadId =
      remote.threadId !== undefined
        ? assertSafeId(remote.threadId, 'thread')
        : existing?.threadId ??
          (remote.remoteThreadId
            ? deterministicId('thr', safeAccountId, remote.remoteThreadId)
            : normalizeSubjectForThread(subject)
              ? deterministicId('thr', safeAccountId, normalizeSubjectForThread(subject))
              : deterministicId('thr', safeAccountId, remoteId))

    const preserveFlags = Boolean(existing && options?.preserveLocalFlags)
    const folder = preserveFlags
      ? existing!.folder
      : remote.folder !== undefined && (!existing || hasExplicit('folder'))
        ? assertValidFolder(remote.folder)
        : existing?.folder ?? 'inbox'
    const labels = preserveFlags
      ? [...existing!.labels]
      : remote.labels !== undefined && (!existing || hasExplicit('labels'))
        ? [...remote.labels]
        : existing
          ? [...existing.labels]
          : []
    const isRead = preserveFlags
      ? existing!.isRead
      : remote.isRead !== undefined && (!existing || hasExplicit('isRead'))
        ? Boolean(remote.isRead)
        : existing?.isRead ?? false
    const isStarred = preserveFlags
      ? existing!.isStarred
      : remote.isStarred !== undefined && (!existing || hasExplicit('isStarred'))
        ? Boolean(remote.isStarred)
        : existing?.isStarred ?? false

    const hasBodyContent = remote.textBody !== undefined || remote.htmlBody !== undefined
    const hasBodySource =
      hasBodyContent ||
      remote.messageIdHeader !== undefined ||
      remote.inReplyTo !== undefined ||
      remote.references !== undefined
    const msgPath = this.getMessagePath(safeAccountId, id)
    const bodyExists = this.hasMessageBody(safeAccountId, id)
    const shouldWriteBody =
      hasBodySource && !(existing && options?.skipBodyWriteIfExists && bodyExists)

    const textBody =
      remote.textBody !== undefined
        ? remote.textBody
        : remote.htmlBody !== undefined
          ? htmlToPlainText(remote.htmlBody)
          : ''
    const hasExplicitSnippet = typeof remote.snippet === 'string' && remote.snippet.trim().length > 0
    const snippet = hasExplicitSnippet
      ? makeSnippet(remote.snippet!)
      : shouldWriteBody && hasBodyContent
        ? makeSnippet(textBody || (remote.htmlBody ? htmlToPlainText(remote.htmlBody) : ''))
        : existing?.snippet ?? ''

    const attachments = cloneAttachments(remote.attachments ?? existing?.attachments)
    const hasAttachments =
      remote.hasAttachments !== undefined
        ? Boolean(remote.hasAttachments)
        : attachments !== undefined && attachments.length > 0

    const cc =
      remote.cc !== undefined
        ? parseAddressList(remote.cc)
        : existing?.cc?.map(cloneAddress)
    const bcc =
      remote.bcc !== undefined
        ? parseAddressList(remote.bcc)
        : existing?.bcc?.map(cloneAddress)
    const replyTo =
      remote.replyTo !== undefined
        ? parseAddressList(remote.replyTo)
        : existing?.replyTo?.map(cloneAddress)

    const incomingFrom = normalizeSenderAddress(remote.from)
    const from =
      existing && (!hasExplicit('from') || (!incomingFrom.email && existing.from.email))
        ? cloneAddress(existing.from)
        : incomingFrom
    const to =
      remote.to !== undefined && (!existing || hasExplicit('to'))
        ? parseAddressList(remote.to)
        : existing?.to.map(cloneAddress) ?? []
    const date =
      !existing || hasExplicit('date')
        ? normalizeIsoDate(remote.date, existing?.date ?? now)
        : existing.date

    const summary: EmailMessageSummary = {
      id,
      accountId: safeAccountId,
      threadId,
      remoteId,
      ...(remote.remoteThreadId ?? existing?.remoteThreadId
        ? { remoteThreadId: remote.remoteThreadId ?? existing?.remoteThreadId }
        : {}),
      folder,
      labels,
      from,
      to,
      ...(cc !== undefined ? { cc } : {}),
      ...(bcc !== undefined ? { bcc } : {}),
      ...(replyTo !== undefined ? { replyTo } : {}),
      subject,
      snippet,
      date,
      isRead,
      isStarred,
      hasAttachments,
      ...(attachments !== undefined ? { attachments } : {}),
      syncedAt: normalizeIsoDate(remote.syncedAt, now),
      updatedAt: existing?.updatedAt ?? now
    }

    const summaryChanged = existing ? !summariesEquivalent(existing, summary) : true

    if (shouldWriteBody) {
      const detail: EmailMessageDetail = {
        ...summary,
        updatedAt: now,
        textBody,
        ...(remote.htmlBody !== undefined ? { htmlBody: remote.htmlBody } : {}),
        ...(remote.messageIdHeader !== undefined
          ? { messageIdHeader: remote.messageIdHeader }
          : {}),
        ...(remote.inReplyTo !== undefined ? { inReplyTo: remote.inReplyTo } : {}),
        ...(remote.references !== undefined ? { references: [...remote.references] } : {})
      }
      this.writeJsonFile(msgPath, detail)
    }

    if (!existing) {
      summary.updatedAt = now
      messages.push(summary)
      this.writeMessageIndex(messages)
      return { message: cloneSummary(summary), created: true, updated: false }
    }

    if (summaryChanged || shouldWriteBody) {
      summary.updatedAt = now
      messages[existingIdx] = summary
      this.writeMessageIndex(messages)
      return { message: cloneSummary(summary), created: false, updated: true }
    }

    return { message: cloneSummary(existing), created: false, updated: false }
  }

  upsertLocalSentMessage(input: LocalSentMessageInput): EmailMessageDetail {
    const safeAccountId = assertSafeId(input.accountId, 'account')
    const to = parseAddressList(input.to)
    if (to.length === 0) {
      throw new EmailValidationError('Sent message must include at least one valid recipient')
    }

    const account = this.readAccounts().find((acc) => acc.id === safeAccountId)
    const from: EmailAddress = input.from
      ? normalizeSenderAddress(input.from)
      : account
        ? account.name
          ? { name: account.name, email: account.email }
          : { email: account.email }
        : { email: '' }

    const now = new Date().toISOString()
    const id =
      input.id !== undefined
        ? assertSafeId(input.id, 'message')
        : `msg_${crypto.randomBytes(8).toString('hex')}`
    const threadId =
      input.threadId !== undefined
        ? assertSafeId(input.threadId, 'thread')
        : input.remoteThreadId
          ? deterministicId('thr', safeAccountId, input.remoteThreadId)
          : `thr_${crypto.randomBytes(8).toString('hex')}`

    const cc = input.cc !== undefined ? parseAddressList(input.cc) : undefined
    const bcc = input.bcc !== undefined ? parseAddressList(input.bcc) : undefined
    const replyTo = input.replyTo !== undefined ? parseAddressList(input.replyTo) : undefined
    const attachments = cloneAttachments(input.attachments)
    const hasAttachments =
      input.hasAttachments !== undefined
        ? Boolean(input.hasAttachments)
        : attachments !== undefined && attachments.length > 0
    const textBody = typeof input.textBody === 'string' ? input.textBody : ''
    const snippet = makeSnippet(textBody || (input.htmlBody ? htmlToPlainText(input.htmlBody) : ''))

    const detail: EmailMessageDetail = {
      id,
      accountId: safeAccountId,
      threadId,
      ...(input.remoteId ? { remoteId: input.remoteId } : {}),
      ...(input.remoteThreadId ? { remoteThreadId: input.remoteThreadId } : {}),
      folder: 'sent',
      labels: input.labels ? [...input.labels] : ['SENT'],
      from,
      to,
      ...(cc !== undefined ? { cc } : {}),
      ...(bcc !== undefined ? { bcc } : {}),
      ...(replyTo !== undefined ? { replyTo } : {}),
      subject: typeof input.subject === 'string' ? input.subject : '',
      snippet,
      date: normalizeIsoDate(input.date, now),
      isRead: true,
      isStarred: false,
      hasAttachments,
      ...(attachments !== undefined ? { attachments } : {}),
      updatedAt: now,
      textBody,
      ...(input.htmlBody !== undefined ? { htmlBody: input.htmlBody } : {}),
      ...(input.messageIdHeader !== undefined ? { messageIdHeader: input.messageIdHeader } : {}),
      ...(input.inReplyTo !== undefined ? { inReplyTo: input.inReplyTo } : {}),
      ...(input.references !== undefined ? { references: [...input.references] } : {})
    }

    const msgPath = this.getMessagePath(safeAccountId, id)
    this.writeJsonFile(msgPath, detail)

    const messages = this.readMessageIndex()
    const summary: EmailMessageSummary = cloneSummary(detail)
    const existingIdx = messages.findIndex((msg) => msg.id === id)
    if (existingIdx !== -1) {
      messages[existingIdx] = summary
    } else {
      messages.push(summary)
    }
    this.writeMessageIndex(messages)
    return cloneDetail(detail)
  }

  listMessages(filter?: MessageListFilter): EmailMessageSummary[] {
    if (filter?.folder === 'drafts') return []
    if (filter?.accountIds && filter.accountIds.length === 0) return []

    const accountFilter =
      filter?.accountId !== undefined ? assertSafeId(filter.accountId, 'account') : undefined
    const accountIdSet = filter?.accountIds
      ? new Set(filter.accountIds.map((id) => assertSafeId(id, 'account')))
      : null
    const needle = filter?.query?.trim().toLowerCase() ?? ''

    const matched: EmailMessageSummary[] = []
    for (const msg of this.readMessageIndex()) {
      if (accountFilter !== undefined && msg.accountId !== accountFilter) continue
      if (accountIdSet !== null && !accountIdSet.has(msg.accountId)) continue
      if (!matchesFolderFilter(msg, filter?.folder)) continue
      if (filter?.unreadOnly && msg.isRead) continue
      if (filter?.starredOnly && !msg.isStarred) continue

      if (needle) {
        if (!summaryMatchesQuery(msg, needle)) {
          const detail = this.readMessageDetailInternal(msg)
          if (!detail.textBody.toLowerCase().includes(needle)) continue
        }
      }
      matched.push(msg)
    }

    matched.sort((a, b) => {
      const diff = toTimestampMs(b.date) - toTimestampMs(a.date)
      return diff !== 0 ? diff : b.id.localeCompare(a.id)
    })

    if (filter?.limit !== undefined && Number.isFinite(filter.limit) && filter.limit >= 0) {
      return matched.slice(0, filter.limit).map(cloneSummary)
    }
    return matched.map(cloneSummary)
  }

  listThreads(filter?: MessageListFilter): EmailThreadSummary[] {
    if (filter?.folder === 'drafts') return []
    const matched = this.listMessages({ ...filter, limit: undefined })
    const groups = new Map<string, EmailMessageSummary[]>()

    for (const msg of matched) {
      const key = `${msg.accountId}\0${msg.threadId}`
      let group = groups.get(key)
      if (!group) {
        group = []
        groups.set(key, group)
      }
      group.push(msg)
    }

    const threads: EmailThreadSummary[] = []
    for (const group of groups.values()) {
      group.sort((a, b) => {
        const diff = toTimestampMs(a.date) - toTimestampMs(b.date)
        return diff !== 0 ? diff : a.id.localeCompare(b.id)
      })
      const latest = group[group.length - 1]
      const participantMap = new Map<string, EmailAddress>()
      const labelSet = new Set<string>()
      let unreadCount = 0
      let isStarred = false
      let hasAttachments = false

      const addParticipant = (addr: EmailAddress) => {
        const key = addr.email.trim().toLowerCase()
        if (!key) return
        const existing = participantMap.get(key)
        if (!existing || (!existing.name && addr.name)) {
          participantMap.set(key, cloneAddress(addr))
        }
      }

      for (const msg of group) {
        addParticipant(msg.from)
        if (msg.folder === 'sent') {
          for (const recipient of msg.to) addParticipant(recipient)
        }
        for (const label of msg.labels) labelSet.add(label)
        if (!msg.isRead) unreadCount++
        if (msg.isStarred) isStarred = true
        if (msg.hasAttachments) hasAttachments = true
      }

      if (participantMap.size === 0) {
        for (const recipient of latest.to) addParticipant(recipient)
      }

      threads.push({
        threadId: latest.threadId,
        accountId: latest.accountId,
        subject: latest.subject || group.find((m) => m.subject)?.subject || '',
        participants: Array.from(participantMap.values()),
        snippet: latest.snippet,
        latestDate: latest.date,
        messageCount: group.length,
        unreadCount,
        isStarred,
        hasAttachments,
        folder: latest.folder,
        labels: Array.from(labelSet),
        messageIds: group.map((m) => m.id)
      })
    }

    threads.sort((a, b) => {
      const diff = toTimestampMs(b.latestDate) - toTimestampMs(a.latestDate)
      return diff !== 0 ? diff : b.threadId.localeCompare(a.threadId)
    })

    if (filter?.limit !== undefined && Number.isFinite(filter.limit) && filter.limit >= 0) {
      return threads.slice(0, filter.limit)
    }
    return threads
  }

  getMessage(id: string): EmailMessageDetail | null {
    const safeId = assertSafeId(id, 'message')
    const summary = this.readMessageIndex().find((msg) => msg.id === safeId)
    if (!summary) return null
    return this.readMessageDetailInternal(summary)
  }

  getThread(threadId: string, accountId?: string): EmailMessageDetail[] {
    const safeThreadId = assertSafeId(threadId, 'thread')
    const safeAccountId =
      accountId !== undefined ? assertSafeId(accountId, 'account') : undefined
    const matched = this.readMessageIndex().filter(
      (msg) =>
        msg.threadId === safeThreadId &&
        (safeAccountId === undefined || msg.accountId === safeAccountId)
    )
    matched.sort((a, b) => {
      const diff = toTimestampMs(a.date) - toTimestampMs(b.date)
      return diff !== 0 ? diff : a.id.localeCompare(b.id)
    })
    return matched.map((summary) => this.readMessageDetailInternal(summary))
  }

  markRead(ids: MessageTargetIds, isRead: boolean): EmailMessageSummary[] {
    const messages = this.readMessageIndex()
    const targetIndices = this.resolveTargetIndices(messages, ids)
    if (targetIndices.length === 0) return []

    const nextRead = Boolean(isRead)
    const now = new Date().toISOString()
    let changed = false
    const updated: EmailMessageSummary[] = []

    for (const idx of targetIndices) {
      const msg = messages[idx]
      if (msg.isRead !== nextRead) {
        msg.isRead = nextRead
        msg.updatedAt = now
        changed = true
      }
      updated.push(cloneSummary(msg))
    }

    if (changed) {
      this.writeMessageIndex(messages)
    }
    return updated
  }

  toggleStar(messageId: string, isStarred: boolean): EmailMessageSummary {
    const safeId = assertSafeId(messageId, 'message')
    const messages = this.readMessageIndex()
    const msg = messages.find((item) => item.id === safeId)
    if (!msg) {
      throw new EmailNotFoundError(`Message not found: ${safeId}`)
    }
    const nextStarred = Boolean(isStarred)
    if (msg.isStarred !== nextStarred) {
      msg.isStarred = nextStarred
      msg.updatedAt = new Date().toISOString()
      this.writeMessageIndex(messages)
    }
    return cloneSummary(msg)
  }

  moveMessages(ids: MessageTargetIds, folder: EmailFolder): EmailMessageSummary[] {
    const targetFolder = assertValidFolder(folder)
    const messages = this.readMessageIndex()
    const targetIndices = this.resolveTargetIndices(messages, ids)
    if (targetIndices.length === 0) return []

    const now = new Date().toISOString()
    let changed = false
    const updated: EmailMessageSummary[] = []

    for (const idx of targetIndices) {
      const msg = messages[idx]
      if (msg.folder !== targetFolder) {
        msg.folder = targetFolder
        msg.updatedAt = now
        changed = true
      }
      updated.push(cloneSummary(msg))
    }

    if (changed) {
      this.writeMessageIndex(messages)
    }
    return updated
  }

  getFolderCounts(visibleAccountIds?: string[]): Record<EmailViewFilter, number> {
    const counts: Record<EmailViewFilter, number> = {
      inbox: 0,
      unread: 0,
      starred: 0,
      sent: 0,
      drafts: 0,
      archive: 0,
      trash: 0
    }
    const visibleSet = visibleAccountIds
      ? new Set(visibleAccountIds.map((id) => assertSafeId(id, 'account')))
      : null

    for (const msg of this.readMessageIndex()) {
      if (visibleSet !== null && !visibleSet.has(msg.accountId)) continue
      if (msg.folder === 'inbox') counts.inbox++
      else if (msg.folder === 'sent') counts.sent++
      else if (msg.folder === 'archive') counts.archive++
      else if (msg.folder === 'trash') counts.trash++

      if (msg.folder !== 'trash' && !msg.isRead) counts.unread++
      if (msg.folder !== 'trash' && msg.isStarred) counts.starred++
    }

    for (const draft of this.readDrafts()) {
      if (visibleSet !== null && !visibleSet.has(draft.accountId)) continue
      if (!TERMINAL_DRAFT_STATUSES.has(draft.status)) counts.drafts++
    }

    return counts
  }

  getUnreadCountByAccount(): Record<string, number> {
    const counts: Record<string, number> = {}
    for (const msg of this.readMessageIndex()) {
      if (msg.folder === 'trash' || msg.isRead) continue
      counts[msg.accountId] = (counts[msg.accountId] ?? 0) + 1
    }
    return counts
  }

  pruneAccountCache(accountId: string, maxCached = DEFAULT_MAX_CACHED): number {
    const safeAccountId = assertSafeId(accountId, 'account')
    if (!Number.isInteger(maxCached) || maxCached < 0) {
      throw new EmailValidationError('maxCached must be a non-negative integer')
    }

    const messages = this.readMessageIndex()
    const accountMessages = messages.filter((msg) => msg.accountId === safeAccountId)
    const excess = accountMessages.length - maxCached
    if (excess <= 0) return 0

    const evictable = accountMessages
      .filter((msg) => !msg.isStarred)
      .sort((a, b) => {
        const diff = toTimestampMs(a.date) - toTimestampMs(b.date)
        return diff !== 0 ? diff : a.id.localeCompare(b.id)
      })
      .slice(0, excess)

    if (evictable.length === 0) return 0

    const evictIds = new Set(evictable.map((msg) => msg.id))
    const remaining = messages.filter(
      (msg) => !(msg.accountId === safeAccountId && evictIds.has(msg.id))
    )

    for (const msg of evictable) {
      const msgPath = this.getMessagePath(safeAccountId, msg.id)
      if (fs.existsSync(msgPath)) {
        const real = assertInsideRoot(this.rootDir, msgPath, false)
        fs.unlinkSync(real)
      }
    }

    this.writeMessageIndex(remaining)
    return evictable.length
  }

  // ===========================================================================
  // Drafts
  // ===========================================================================

  listDrafts(options?: { includeTerminal?: boolean; accountId?: string }): EmailDraft[] {
    const accountFilter =
      options?.accountId !== undefined ? assertSafeId(options.accountId, 'account') : undefined
    const includeTerminal = Boolean(options?.includeTerminal)

    const drafts = this.readDrafts().filter((draft) => {
      if (accountFilter !== undefined && draft.accountId !== accountFilter) return false
      if (!includeTerminal && TERMINAL_DRAFT_STATUSES.has(draft.status)) return false
      return true
    })

    drafts.sort((a, b) => {
      const diff = toTimestampMs(b.updatedAt) - toTimestampMs(a.updatedAt)
      return diff !== 0 ? diff : b.id.localeCompare(a.id)
    })

    return drafts.map(cloneDraft)
  }

  getDraft(id: string): EmailDraft | null {
    const safeId = assertSafeId(id, 'draft')
    const found = this.readDrafts().find((draft) => draft.id === safeId)
    return found ? cloneDraft(found) : null
  }

  createDraft(input: CreateDraftInput): EmailDraft {
    const accounts = this.readAccounts()
    const resolvedAccountId =
      input.accountId !== undefined
        ? assertSafeId(input.accountId, 'account')
        : accounts.find((acc) => acc.isDefault)?.id ?? accounts[0]?.id ?? 'default'

    const replyToMessageId =
      input.replyToMessageId !== undefined
        ? assertSafeId(input.replyToMessageId, 'message')
        : undefined
    const threadId =
      input.threadId !== undefined ? assertSafeId(input.threadId, 'thread') : undefined

    const now = new Date().toISOString()
    const draft: EmailDraft = {
      id: `drf_${crypto.randomBytes(8).toString('hex')}`,
      accountId: resolvedAccountId,
      to: parseAddressList(input.to),
      cc: parseAddressList(input.cc),
      bcc: parseAddressList(input.bcc),
      subject: typeof input.subject === 'string' ? input.subject : '',
      body: typeof input.body === 'string' ? input.body : '',
      ...(replyToMessageId !== undefined ? { replyToMessageId } : {}),
      ...(threadId !== undefined ? { threadId } : {}),
      ...(input.remoteThreadId !== undefined ? { remoteThreadId: input.remoteThreadId } : {}),
      status: 'draft',
      createdAt: now,
      updatedAt: now
    }

    const drafts = this.readDrafts()
    drafts.push(draft)
    this.writeDrafts(drafts)
    return cloneDraft(draft)
  }

  updateDraft(id: string, patch: DraftUpdatePatch): EmailDraft {
    const safeId = assertSafeId(id, 'draft')
    if (patch.id !== undefined && patch.id !== safeId) {
      throw new EmailValidationError('Draft patch id does not match target id')
    }

    const drafts = this.readDrafts()
    const draft = drafts.find((item) => item.id === safeId)
    if (!draft) {
      throw new EmailNotFoundError(`Draft not found: ${safeId}`)
    }
    if (TERMINAL_DRAFT_STATUSES.has(draft.status) || draft.status === 'sending') {
      throw new EmailValidationError(`Cannot edit draft in status "${draft.status}"`)
    }

    if (patch.accountId !== undefined) {
      draft.accountId = assertSafeId(patch.accountId, 'account')
    }
    if (patch.to !== undefined) {
      draft.to = parseAddressList(patch.to)
    }
    if (patch.cc !== undefined) {
      draft.cc = parseAddressList(patch.cc)
    }
    if (patch.bcc !== undefined) {
      draft.bcc = parseAddressList(patch.bcc)
    }
    if (patch.subject !== undefined) {
      if (typeof patch.subject !== 'string') {
        throw new EmailValidationError('Draft subject must be a string')
      }
      draft.subject = patch.subject
    }
    if (patch.body !== undefined) {
      if (typeof patch.body !== 'string') {
        throw new EmailValidationError('Draft body must be a string')
      }
      draft.body = patch.body
    }
    if (patch.replyToMessageId === null) {
      delete draft.replyToMessageId
    } else if (patch.replyToMessageId !== undefined) {
      draft.replyToMessageId = assertSafeId(patch.replyToMessageId, 'message')
    }
    if (patch.threadId === null) {
      delete draft.threadId
    } else if (patch.threadId !== undefined) {
      draft.threadId = assertSafeId(patch.threadId, 'thread')
    }
    if (patch.remoteThreadId === null) {
      delete draft.remoteThreadId
    } else if (patch.remoteThreadId !== undefined) {
      draft.remoteThreadId = patch.remoteThreadId
    }

    draft.updatedAt = new Date().toISOString()
    this.writeDrafts(drafts)
    return cloneDraft(draft)
  }

  setDraftStatus(
    id: string,
    status: EmailDraftStatus,
    extra?: { lastError?: string | null; sentAt?: string; sentMessageId?: string }
  ): EmailDraft {
    const safeId = assertSafeId(id, 'draft')
    const nextStatus = assertValidDraftStatus(status)

    const drafts = this.readDrafts()
    const draft = drafts.find((item) => item.id === safeId)
    if (!draft) {
      throw new EmailNotFoundError(`Draft not found: ${safeId}`)
    }

    draft.status = nextStatus
    if (extra?.lastError === null) {
      delete draft.lastError
    } else if (extra?.lastError !== undefined) {
      draft.lastError = extra.lastError
    }
    if (extra?.sentAt !== undefined) {
      draft.sentAt = extra.sentAt
    }
    if (extra?.sentMessageId !== undefined) {
      draft.sentMessageId = assertSafeId(extra.sentMessageId, 'message')
    }

    draft.updatedAt = new Date().toISOString()
    this.writeDrafts(drafts)
    return cloneDraft(draft)
  }

  deleteDraft(id: string): { deleted: boolean; draft?: EmailDraft } {
    const safeId = assertSafeId(id, 'draft')
    const drafts = this.readDrafts()
    const draft = drafts.find((item) => item.id === safeId)
    if (!draft) {
      return { deleted: false }
    }
    if (draft.status === 'sent' || draft.status === 'sending') {
      throw new EmailValidationError(`Cannot discard draft in status "${draft.status}"`)
    }

    draft.status = 'discarded'
    draft.updatedAt = new Date().toISOString()
    this.writeDrafts(drafts)
    return { deleted: true, draft: cloneDraft(draft) }
  }
}
