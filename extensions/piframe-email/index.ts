/**
 * Standard Pi extension entry for `piframe-email`.
 *
 * Bundles `EmailStore`, `email-utils`, and `@piframe/navigation` into a single
 * zero-runtime-dependency ESM file (`dist/piframe/pi-extension.mjs`) so it runs
 * identically inside:
 * - `piframe` desktop app (live context, draft cards, UI refresh, sync, and send
 *   via `globalThis.__PIFRAME_EMAIL__`)
 * - vanilla `pi` CLI / TUI (reads/writes `<cwd>/.piframe/extension-data/piframe-email/`)
 */

import {
  createWorkspaceNavigationTool,
  type NavigationToolContext,
  type NavigationToolDefinition,
  type NavigationToolResult
} from '@piframe/navigation'
import type {
  CreateDraftInput,
  EmailAccountView,
  EmailAddress,
  EmailFolder,
  EmailGlobalBridge,
  EmailNavigationPayload,
  EmailOutboxOp,
  EmailViewFilter,
  SendDirectEmailInput
} from './src/shared/types'
import {
  EmailNotFoundError,
  EmailPathError,
  EmailStore,
  EmailValidationError,
  type DraftUpdatePatch,
  type MessageTargetIds
} from './src/main/store'

export type PiToolContext = NavigationToolContext
export type PiToolResult<TDetails = unknown> = NavigationToolResult<TDetails>
export type PiToolDefinition<TParams = any, TDetails = unknown> = NavigationToolDefinition<
  TParams,
  TDetails
>

export interface PiExtensionAPI {
  registerTool: (tool: PiToolDefinition) => void
}

type BridgeMutationOp = Omit<EmailOutboxOp, 'id' | 'createdAt' | 'updatedAt' | 'attempts'> & {
  updatedAt?: string
}

const VALID_FOLDERS = new Set<EmailFolder>(['inbox', 'sent', 'archive', 'trash'])
const VALID_VIEW_FILTERS = new Set<EmailViewFilter>([
  'inbox',
  'unread',
  'starred',
  'sent',
  'drafts',
  'archive',
  'trash'
])
const VALID_ACTIONS = new Set<NonNullable<EmailNavigationPayload['action']>>([
  'open_thread',
  'open_draft',
  'compose',
  'set_folder',
  'search'
])

const DEFAULT_LIST_LIMIT = 30
const MAX_LIST_LIMIT = 100

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
} as const

const REMOTE_READ_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true
} as const

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false
} as const

const EXTERNAL_WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true
} as const

const DESTRUCTIVE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false
} as const

const ADDRESS_LIST_SCHEMA = {
  anyOf: [
    {
      type: 'string',
      description: 'Comma-separated RFC 2822 address list, e.g. "Alice <alice@example.com>, bob@example.com".'
    },
    {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          email: { type: 'string' },
          name: { type: 'string' }
        },
        required: ['email'],
        additionalProperties: false
      }
    }
  ]
}

const TARGET_FIELDS = {
  messageIds: {
    type: 'array',
    items: { type: 'string' },
    description: 'One or more local message IDs ("msg_...").'
  },
  threadId: {
    type: 'string',
    description: 'Thread ID ("thr_...") to update all messages in the thread.'
  },
  accountId: {
    type: 'string',
    description: 'Optional account ID scope when targeting by threadId.'
  }
}

function getEmailBridge(): EmailGlobalBridge | undefined {
  return (globalThis as { __PIFRAME_EMAIL__?: EmailGlobalBridge }).__PIFRAME_EMAIL__
}

function resolveProjectPath(ctx?: PiToolContext): string {
  const bridge = getEmailBridge()
  if (typeof bridge?.projectPath === 'string' && bridge.projectPath.trim().length > 0) {
    return bridge.projectPath
  }
  if (typeof ctx?.cwd === 'string' && ctx.cwd.trim().length > 0) {
    return ctx.cwd
  }
  return process.cwd()
}

function createStore(ctx?: PiToolContext): EmailStore {
  return new EmailStore(resolveProjectPath(ctx))
}

function listKnownAccounts(store: EmailStore): EmailAccountView[] {
  const bridge = getEmailBridge()
  if (typeof bridge?.listAccounts === 'function') {
    try {
      return bridge.listAccounts()
    } catch {
      // Fall back to local store if bridge account lookup fails.
    }
  }
  return store.listAccounts()
}

function findAccountView(store: EmailStore, accountId: string): EmailAccountView | null {
  const accounts = listKnownAccounts(store)
  return accounts.find((acc) => acc.id === accountId) ?? store.getAccount(accountId)
}

function resolveDefaultAccountId(store: EmailStore): string {
  const accounts = listKnownAccounts(store)
  return accounts.find((acc) => acc.isDefault)?.id ?? accounts[0]?.id ?? 'default'
}

function notifyChanged(): void {
  const bridge = getEmailBridge()
  if (typeof bridge?.notifyChanged === 'function') {
    try {
      bridge.notifyChanged()
    } catch {
      // Host notification error must not fail an already-persisted write.
    }
  }
}

function notifyDraftChanged(draftId?: string): void {
  const bridge = getEmailBridge()
  if (typeof bridge?.notifyDraftChanged === 'function') {
    try {
      bridge.notifyDraftChanged(draftId)
    } catch {
      // Host notification error must not fail an already-persisted write.
    }
    return
  }
  notifyChanged()
}

function notifyMutation(op: BridgeMutationOp): void {
  const bridge = getEmailBridge()
  if (typeof bridge?.notifyMutation === 'function') {
    try {
      bridge.notifyMutation(op)
    } catch {
      // Host notification error must not fail an already-persisted write.
    }
    return
  }
  notifyChanged()
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new EmailValidationError('Tool parameters must be an object')
  }
  return value as Record<string, unknown>
}

function optionalString(rec: Record<string, unknown>, field: string): string | undefined {
  const value = rec[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new EmailValidationError(`Field "${field}" must be a string`)
  }
  return value
}

function requireString(rec: Record<string, unknown>, field: string): string {
  const value = rec[field]
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new EmailValidationError(`Field "${field}" must be a non-empty string`)
  }
  return value.trim()
}

function requireBoolean(rec: Record<string, unknown>, field: string): boolean {
  const value = rec[field]
  if (typeof value !== 'boolean') {
    throw new EmailValidationError(`Field "${field}" must be a boolean`)
  }
  return value
}

function parseAddressInput(
  rec: Record<string, unknown>,
  field: string
): string | EmailAddress[] | undefined {
  const value = rec[field]
  if (value === undefined) return undefined
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value as EmailAddress[]
  throw new EmailValidationError(`Field "${field}" must be an address string or array`)
}

function parseTarget(rec: Record<string, unknown>): MessageTargetIds {
  const rawMessageIds = rec.messageIds
  let messageIds: string[] | undefined
  if (rawMessageIds !== undefined) {
    if (!Array.isArray(rawMessageIds) || rawMessageIds.some((id) => typeof id !== 'string')) {
      throw new EmailValidationError('Field "messageIds" must be an array of strings')
    }
    messageIds = rawMessageIds.map((id) => id.trim()).filter(Boolean)
  }
  const threadId = optionalString(rec, 'threadId')?.trim()
  const accountId = optionalString(rec, 'accountId')?.trim()
  if ((!messageIds || messageIds.length === 0) && !threadId) {
    throw new EmailValidationError('Provide "messageIds" (non-empty) or "threadId".')
  }
  return {
    ...(messageIds && messageIds.length > 0 ? { messageIds } : {}),
    ...(threadId ? { threadId } : {}),
    ...(accountId ? { accountId } : {})
  }
}

function snapshotPreviousMessages(store: EmailStore, target: MessageTargetIds) {
  const map = new Map<string, { isRead: boolean; folder: EmailFolder }>()
  for (const msg of store.listMessages({
    ...(target.accountId ? { accountId: target.accountId } : {})
  })) {
    map.set(msg.id, { isRead: msg.isRead, folder: msg.folder })
  }
  return map
}

function jsonResult<TDetails>(details: TDetails): PiToolResult<TDetails> {
  return {
    content: [{ type: 'text', text: JSON.stringify(details, null, 2) }],
    details
  }
}

function errorResult(err: unknown): PiToolResult<Record<string, unknown>> {
  if (
    err instanceof EmailValidationError ||
    err instanceof EmailNotFoundError ||
    err instanceof EmailPathError
  ) {
    const details: Record<string, unknown> = {
      error: err.message,
      code: err.code
    }
    return {
      content: [{ type: 'text', text: err.message }],
      details,
      isError: true
    }
  }
  const message = err instanceof Error ? err.message : String(err)
  return {
    content: [{ type: 'text', text: message }],
    details: { error: message },
    isError: true
  }
}

function wrapTool<TParams = Record<string, unknown>, TDetails = unknown>(config: {
  name: string
  label: string
  description: string
  promptSnippet: string
  parameters: Record<string, unknown>
  annotations: NonNullable<PiToolDefinition['annotations']>
  handler: (params: TParams, ctx: PiToolContext) => TDetails | Promise<TDetails>
}): PiToolDefinition<TParams, TDetails> {
  return {
    name: config.name,
    label: config.label,
    description: config.description,
    promptSnippet: config.promptSnippet,
    parameters: config.parameters,
    annotations: { ...config.annotations },
    executionMode: 'sequential',
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        return jsonResult(await config.handler(params, ctx))
      } catch (err) {
        return errorResult(err) as unknown as PiToolResult<TDetails>
      }
    }
  }
}

function createNavigateTool(): PiToolDefinition {
  return createWorkspaceNavigationTool<
    Record<string, unknown>,
    'navigate',
    EmailNavigationPayload,
    EmailNavigationPayload
  >({
    name: 'email_navigate',
    label: 'Navigate Email Workspace',
    description:
      'Open the Email workspace in piframe and switch folders, open a thread or draft, open Compose (with optional prefill), or run a search.',
    promptSnippet: 'Open the Email workspace to a folder, thread, draft, search, or Compose dialog',
    parameters: {
      type: 'object',
      properties: {
        folder: {
          type: 'string',
          enum: ['inbox', 'unread', 'starred', 'sent', 'drafts', 'archive', 'trash'],
          description: 'Target folder or virtual view.'
        },
        accountId: {
          type: 'string',
          description: 'Optional account ID to focus.'
        },
        threadId: {
          type: 'string',
          description: 'Local thread ID ("thr_...") to open.'
        },
        messageId: {
          type: 'string',
          description: 'Optional local message ID ("msg_...") to highlight.'
        },
        draftId: {
          type: 'string',
          description: 'Local draft ID ("drf_...") to open.'
        },
        searchQuery: {
          type: 'string',
          description: 'Search query to populate in the workspace search bar.'
        },
        action: {
          type: 'string',
          enum: ['open_thread', 'open_draft', 'compose', 'set_folder', 'search'],
          description: 'Explicit navigation action.'
        },
        prefill: {
          type: 'object',
          description: 'Optional draft fields to prefill when action is "compose".'
        }
      },
      additionalProperties: false
    },
    extensionId: 'piframe-email',
    workspaceId: 'email',
    extensionLabel: 'Email',
    prepare(params, ctx) {
      try {
        const rec = asRecord(params ?? {})

        let folder: EmailViewFilter | undefined
        if (rec.folder !== undefined) {
          if (typeof rec.folder !== 'string' || !VALID_VIEW_FILTERS.has(rec.folder as EmailViewFilter)) {
            const error =
              'Invalid "folder" parameter: expected "inbox", "unread", "starred", "sent", "drafts", "archive", or "trash".'
            return { error, details: { error, code: 'EEMAIL_VALIDATION' } }
          }
          folder = rec.folder as EmailViewFilter
        }

        let action: EmailNavigationPayload['action']
        if (rec.action !== undefined) {
          if (
            typeof rec.action !== 'string' ||
            !VALID_ACTIONS.has(rec.action as NonNullable<EmailNavigationPayload['action']>)
          ) {
            const error =
              'Invalid "action" parameter: expected "open_thread", "open_draft", "compose", "set_folder", or "search".'
            return { error, details: { error, code: 'EEMAIL_VALIDATION' } }
          }
          action = rec.action as EmailNavigationPayload['action']
        }

        const store = createStore(ctx)
        const accountId = optionalString(rec, 'accountId')?.trim() || undefined

        let threadId: string | undefined
        if (rec.threadId !== undefined) {
          const trimmed = requireString(rec, 'threadId')
          if (store.getThread(trimmed, accountId).length === 0) {
            const error = `Thread not found: "${trimmed}"`
            return { error, details: { error, code: 'EEMAIL_NOT_FOUND' } }
          }
          threadId = trimmed
        }

        let messageId: string | undefined
        if (rec.messageId !== undefined) {
          const trimmed = requireString(rec, 'messageId')
          if (!store.getMessage(trimmed)) {
            const error = `Message not found: "${trimmed}"`
            return { error, details: { error, code: 'EEMAIL_NOT_FOUND' } }
          }
          messageId = trimmed
        }

        let draftId: string | undefined
        if (rec.draftId !== undefined) {
          const trimmed = requireString(rec, 'draftId')
          if (!store.getDraft(trimmed)) {
            const error = `Draft not found: "${trimmed}"`
            return { error, details: { error, code: 'EEMAIL_NOT_FOUND' } }
          }
          draftId = trimmed
        }

        const searchQuery = optionalString(rec, 'searchQuery')
        const prefill =
          rec.prefill !== undefined &&
          rec.prefill !== null &&
          typeof rec.prefill === 'object' &&
          !Array.isArray(rec.prefill)
            ? (rec.prefill as Partial<CreateDraftInput>)
            : undefined

        if (!action) {
          if (draftId) action = 'open_draft'
          else if (threadId || messageId) action = 'open_thread'
          else if (prefill) action = 'compose'
          else if (searchQuery !== undefined) action = 'search'
          else if (folder) action = 'set_folder'
        }

        const payload: EmailNavigationPayload = {
          ...(folder !== undefined ? { folder } : {}),
          ...(accountId !== undefined ? { accountId } : {}),
          ...(threadId !== undefined ? { threadId } : {}),
          ...(messageId !== undefined ? { messageId } : {}),
          ...(draftId !== undefined ? { draftId } : {}),
          ...(searchQuery !== undefined ? { searchQuery } : {}),
          ...(action !== undefined ? { action } : {}),
          ...(prefill !== undefined ? { prefill } : {})
        }

        return {
          action: 'navigate',
          payload,
          summary: `Navigated Email workspace${folder ? ` to ${folder}` : ''}${threadId ? ` (thread ${threadId})` : ''}${draftId ? ` (draft ${draftId})` : ''}.`,
          details: payload
        }
      } catch (err) {
        const res = errorResult(err)
        return {
          error: res.content[0].text,
          details: res.details
        }
      }
    }
  })
}

export function createEmailTools(): PiToolDefinition[] {
  return [
    wrapTool({
      name: 'email_list_accounts',
      label: 'List Email Accounts',
      description:
        'List connected and local email accounts with id, name, email address, default flag, visibility, sync status, and unread count.',
      promptSnippet: 'List available email accounts to pick the right accountId',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(_params, ctx) {
        const accounts = listKnownAccounts(createStore(ctx))
        return { count: accounts.length, accounts }
      }
    }),

    wrapTool({
      name: 'email_list_messages',
      label: 'List Cached Emails',
      description:
        'Query locally cached emails or threads across metadata and full cached textBody. Defaults to groupByThread=true and limit=30 (max 100).',
      promptSnippet: 'Search and list cached emails or threads by folder, flags, account, or query',
      parameters: {
        type: 'object',
        properties: {
          accountId: { type: 'string', description: 'Optional account ID filter.' },
          folder: {
            type: 'string',
            enum: ['inbox', 'unread', 'starred', 'sent', 'drafts', 'archive', 'trash'],
            description: 'Optional folder or virtual view filter.'
          },
          unreadOnly: { type: 'boolean', description: 'Only return unread messages/threads.' },
          starredOnly: { type: 'boolean', description: 'Only return starred messages/threads.' },
          query: {
            type: 'string',
            description: 'Case-insensitive substring search across metadata and cached message bodies.'
          },
          limit: {
            type: 'number',
            description: 'Maximum items to return (default 30, max 100).'
          },
          groupByThread: {
            type: 'boolean',
            description: 'Return thread summaries instead of individual messages (default true).'
          }
        },
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const accountId = optionalString(rec, 'accountId')?.trim() || undefined
        let folder: EmailViewFilter | undefined
        if (rec.folder !== undefined) {
          if (typeof rec.folder !== 'string' || !VALID_VIEW_FILTERS.has(rec.folder as EmailViewFilter)) {
            throw new EmailValidationError(
              'Field "folder" must be one of "inbox", "unread", "starred", "sent", "drafts", "archive", or "trash".'
            )
          }
          folder = rec.folder as EmailViewFilter
        }
        const unreadOnly = rec.unreadOnly === true
        const starredOnly = rec.starredOnly === true
        const query = optionalString(rec, 'query')
        const rawLimit =
          typeof rec.limit === 'number' && Number.isFinite(rec.limit)
            ? Math.floor(rec.limit)
            : DEFAULT_LIST_LIMIT
        const limit = Math.max(1, Math.min(MAX_LIST_LIMIT, rawLimit))
        const groupByThread = rec.groupByThread !== false
        const store = createStore(ctx)

        if (groupByThread) {
          const threads = store.listThreads({
            ...(accountId ? { accountId } : {}),
            ...(folder ? { folder } : {}),
            ...(unreadOnly ? { unreadOnly: true } : {}),
            ...(starredOnly ? { starredOnly: true } : {}),
            ...(query !== undefined ? { query } : {}),
            limit
          })
          return { count: threads.length, groupByThread: true, threads }
        }

        const messages = store.listMessages({
          ...(accountId ? { accountId } : {}),
          ...(folder ? { folder } : {}),
          ...(unreadOnly ? { unreadOnly: true } : {}),
          ...(starredOnly ? { starredOnly: true } : {}),
          ...(query !== undefined ? { query } : {}),
          limit
        })
        return { count: messages.length, groupByThread: false, messages }
      }
    }),

    {
      name: 'email_search_remote',
      label: 'Search Remote Emails',
      description:
        'Search connected remote email account(s) via MCP for older emails outside the local sync cache, hydrating and caching matches locally without changing sync cursors.',
      promptSnippet: 'Search remote mail servers for older emails not yet in the local cache',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query string.' },
          accountId: { type: 'string', description: 'Optional account ID to search.' },
          limit: { type: 'number', description: 'Maximum results to return.' }
        },
        required: ['query'],
        additionalProperties: false
      },
      annotations: { ...REMOTE_READ_ANNOTATIONS },
      executionMode: 'sequential',
      async execute(_toolCallId, params) {
        try {
          const rec = asRecord(params ?? {})
          const query = requireString(rec, 'query')
          const accountId = optionalString(rec, 'accountId')?.trim() || undefined
          const limit =
            typeof rec.limit === 'number' && Number.isFinite(rec.limit) && rec.limit > 0
              ? Math.floor(rec.limit)
              : undefined
          const bridge = getEmailBridge()
          if (typeof bridge?.searchRemote !== 'function') {
            const error =
              'Remote email search requires the piframe desktop app with an enabled email sync account. Use email_list_messages to search the local cache.'
            return {
              content: [{ type: 'text', text: error }],
              details: { error, mode: 'cli' as const },
              isError: true
            }
          }
          const messages = await bridge.searchRemote({
            query,
            ...(accountId ? { accountId } : {}),
            ...(limit !== undefined ? { limit } : {})
          })
          return jsonResult({ count: messages.length, query, messages })
        } catch (err) {
          return errorResult(err)
        }
      }
    },

    wrapTool({
      name: 'email_get_message',
      label: 'Get Email Message',
      description:
        'Read full details for a single email message by ID including textBody, headers, attachments, labels, and folder.',
      promptSnippet: 'Read full body and metadata for an email message by ID',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Message ID ("msg_...").' }
        },
        required: ['id'],
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const id = requireString(rec, 'id')
        const message = createStore(ctx).getMessage(id)
        if (!message) {
          throw new EmailNotFoundError(`Message "${id}" not found`)
        }
        return message
      }
    }),

    wrapTool({
      name: 'email_get_thread',
      label: 'Get Email Thread',
      description: 'Read all messages in an email thread chronologically by threadId.',
      promptSnippet: 'Read an entire email conversation chronologically by threadId',
      parameters: {
        type: 'object',
        properties: {
          threadId: { type: 'string', description: 'Thread ID ("thr_...").' },
          accountId: { type: 'string', description: 'Optional account ID scope.' }
        },
        required: ['threadId'],
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const threadId = requireString(rec, 'threadId')
        const accountId = optionalString(rec, 'accountId')?.trim() || undefined
        const messages = createStore(ctx).getThread(threadId, accountId)
        if (messages.length === 0) {
          throw new EmailNotFoundError(`Thread "${threadId}" not found`)
        }
        return { threadId, count: messages.length, messages }
      }
    }),

    wrapTool({
      name: 'email_list_drafts',
      label: 'List Email Drafts',
      description: 'List active local email drafts (status "draft" or "failed").',
      promptSnippet: 'List active local email drafts',
      parameters: {
        type: 'object',
        properties: {
          accountId: { type: 'string', description: 'Optional account ID filter.' },
          includeTerminal: {
            type: 'boolean',
            description: 'Include sent and discarded drafts (default false).'
          }
        },
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const accountId = optionalString(rec, 'accountId')?.trim() || undefined
        const drafts = createStore(ctx).listDrafts({
          includeTerminal: rec.includeTerminal === true,
          ...(accountId ? { accountId } : {})
        })
        return { count: drafts.length, drafts }
      }
    }),

    wrapTool({
      name: 'email_get_draft',
      label: 'Get Email Draft',
      description: 'Read a single email draft by ID including its live status.',
      promptSnippet: 'Inspect an email draft and its live send status',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Draft ID ("drf_...").' }
        },
        required: ['id'],
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const id = requireString(rec, 'id')
        const draft = createStore(ctx).getDraft(id)
        if (!draft) {
          throw new EmailNotFoundError(`Draft "${id}" not found`)
        }
        return draft
      }
    }),

    wrapTool({
      name: 'email_create_draft',
      label: 'Create Email Draft',
      description:
        'Create a local email draft and render the interactive Email Draft Preview card in chat so the user can review, edit, or click Send. Default choice whenever asked to draft, write, or reply to an email.',
      promptSnippet: 'Create a local email draft with an interactive preview card in chat',
      parameters: {
        type: 'object',
        properties: {
          accountId: {
            type: 'string',
            description: 'Target sender account ID (defaults to replied message account or default account).'
          },
          to: ADDRESS_LIST_SCHEMA,
          cc: ADDRESS_LIST_SCHEMA,
          bcc: ADDRESS_LIST_SCHEMA,
          subject: { type: 'string', description: 'Email subject line.' },
          body: { type: 'string', description: 'Plain-text email body.' },
          replyToMessageId: {
            type: 'string',
            description: 'Optional local message ID being replied to.'
          },
          threadId: { type: 'string', description: 'Optional local thread ID.' },
          remoteThreadId: { type: 'string', description: 'Optional provider thread ID.' }
        },
        required: ['to', 'subject', 'body'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const store = createStore(ctx)
        const replyToMessageId = optionalString(rec, 'replyToMessageId')?.trim() || undefined
        const replied = replyToMessageId ? store.getMessage(replyToMessageId) : null
        const accountId =
          optionalString(rec, 'accountId')?.trim() ||
          replied?.accountId ||
          resolveDefaultAccountId(store)

        const threadId = optionalString(rec, 'threadId')?.trim() || replied?.threadId
        const remoteThreadId =
          optionalString(rec, 'remoteThreadId')?.trim() || replied?.remoteThreadId

        const draft = store.createDraft({
          accountId,
          to: parseAddressInput(rec, 'to') ?? [],
          ...(rec.cc !== undefined ? { cc: parseAddressInput(rec, 'cc') } : {}),
          ...(rec.bcc !== undefined ? { bcc: parseAddressInput(rec, 'bcc') } : {}),
          subject: typeof rec.subject === 'string' ? rec.subject : '',
          body: typeof rec.body === 'string' ? rec.body : '',
          ...(replyToMessageId ? { replyToMessageId } : {}),
          ...(threadId ? { threadId } : {}),
          ...(remoteThreadId ? { remoteThreadId } : {})
        })
        const account = findAccountView(store, draft.accountId)
        notifyDraftChanged(draft.id)
        return { draft, account }
      }
    }),

    wrapTool({
      name: 'email_update_draft',
      label: 'Update Email Draft',
      description:
        'Update fields on an existing email draft and refresh all rendered Draft Preview cards and workspace views immediately.',
      promptSnippet: 'Revise an existing email draft',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Draft ID ("drf_...").' },
          accountId: { type: 'string' },
          to: ADDRESS_LIST_SCHEMA,
          cc: ADDRESS_LIST_SCHEMA,
          bcc: ADDRESS_LIST_SCHEMA,
          subject: { type: 'string' },
          body: { type: 'string' },
          replyToMessageId: { type: ['string', 'null'] },
          threadId: { type: ['string', 'null'] },
          remoteThreadId: { type: ['string', 'null'] }
        },
        required: ['id'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const id = requireString(rec, 'id')
        const { id: _id, ...rest } = rec
        const patch: DraftUpdatePatch = {
          ...(rest as DraftUpdatePatch),
          ...(rec.to !== undefined ? { to: parseAddressInput(rec, 'to') } : {}),
          ...(rec.cc !== undefined ? { cc: parseAddressInput(rec, 'cc') } : {}),
          ...(rec.bcc !== undefined ? { bcc: parseAddressInput(rec, 'bcc') } : {})
        }
        const store = createStore(ctx)
        const draft = store.updateDraft(id, patch)
        const account = findAccountView(store, draft.accountId)
        notifyDraftChanged(draft.id)
        return { draft, account }
      }
    }),

    wrapTool({
      name: 'email_delete_draft',
      label: 'Delete Email Draft',
      description: 'Discard/delete a local email draft by ID.',
      promptSnippet: 'Discard an email draft by ID',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Draft ID ("drf_...").' }
        },
        required: ['id'],
        additionalProperties: false
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const id = requireString(rec, 'id')
        const result = createStore(ctx).deleteDraft(id)
        if (result.deleted) {
          notifyDraftChanged(id)
        }
        return result
      }
    }),

    {
      name: 'email_send',
      label: 'Send Email',
      description:
        'Immediately send an email via an enabled MCP account inside piframe—either by draftId OR directly with to, subject, body (and optional cc, bcc, accountId, replyToMessageId, threadId). Use ONLY when the user explicitly asks to send right away; otherwise prefer email_create_draft.',
      promptSnippet: 'Send a draft or new email immediately when explicitly instructed to send',
      parameters: {
        type: 'object',
        properties: {
          draftId: {
            type: 'string',
            description: 'Existing draft ID ("drf_...") to send.'
          },
          accountId: { type: 'string', description: 'Sender account ID.' },
          to: ADDRESS_LIST_SCHEMA,
          cc: ADDRESS_LIST_SCHEMA,
          bcc: ADDRESS_LIST_SCHEMA,
          subject: { type: 'string', description: 'Email subject line.' },
          body: { type: 'string', description: 'Plain-text email body.' },
          replyToMessageId: { type: 'string' },
          threadId: { type: 'string' },
          remoteThreadId: { type: 'string' }
        },
        additionalProperties: false
      },
      annotations: { ...EXTERNAL_WRITE_ANNOTATIONS },
      executionMode: 'sequential',
      async execute(_toolCallId, params) {
        try {
          const rec = asRecord(params ?? {})
          const draftId = optionalString(rec, 'draftId')?.trim() || undefined
          const bridge = getEmailBridge()

          if (draftId) {
            if (typeof bridge?.sendDraft !== 'function') {
              const error =
                'Sending emails requires the piframe desktop app with an enabled email sync account. Your draft remains saved locally and was NOT sent.'
              return {
                content: [{ type: 'text', text: error }],
                details: { sent: false, mode: 'cli' as const, draftId, error },
                isError: true
              }
            }
            const draft = await bridge.sendDraft(draftId)
            return jsonResult({ sent: true, mode: 'piframe' as const, draft })
          }

          if (typeof bridge?.sendDirect !== 'function') {
            const error =
              'Sending emails requires the piframe desktop app with an enabled email sync account. Nothing was sent.'
            return {
              content: [{ type: 'text', text: error }],
              details: { sent: false, mode: 'cli' as const, error },
              isError: true
            }
          }

          const to = parseAddressInput(rec, 'to')
          if (!to || (Array.isArray(to) && to.length === 0) || (typeof to === 'string' && !to.trim())) {
            throw new EmailValidationError('Provide either "draftId" or a non-empty "to" recipient.')
          }
          const directInput: SendDirectEmailInput = {
            ...(optionalString(rec, 'accountId')?.trim()
              ? { accountId: optionalString(rec, 'accountId')!.trim() }
              : {}),
            to,
            ...(rec.cc !== undefined ? { cc: parseAddressInput(rec, 'cc') } : {}),
            ...(rec.bcc !== undefined ? { bcc: parseAddressInput(rec, 'bcc') } : {}),
            subject: typeof rec.subject === 'string' ? rec.subject : '',
            body: typeof rec.body === 'string' ? rec.body : '',
            ...(optionalString(rec, 'replyToMessageId')?.trim()
              ? { replyToMessageId: optionalString(rec, 'replyToMessageId')!.trim() }
              : {}),
            ...(optionalString(rec, 'threadId')?.trim()
              ? { threadId: optionalString(rec, 'threadId')!.trim() }
              : {}),
            ...(optionalString(rec, 'remoteThreadId')?.trim()
              ? { remoteThreadId: optionalString(rec, 'remoteThreadId')!.trim() }
              : {})
          }
          const result = await bridge.sendDirect(directInput)
          if ('status' in result) {
            return jsonResult({ sent: true, mode: 'piframe' as const, draft: result })
          }
          return jsonResult({ sent: true, mode: 'piframe' as const, message: result })
        } catch (err) {
          return errorResult(err)
        }
      }
    },

    wrapTool({
      name: 'email_mark_read',
      label: 'Mark Email Read/Unread',
      description: 'Mark one or more messages or an entire thread as read or unread (queues remote sync).',
      promptSnippet: 'Mark messages or a thread read or unread',
      parameters: {
        type: 'object',
        properties: {
          ...TARGET_FIELDS,
          isRead: { type: 'boolean', description: 'True to mark read, false to mark unread.' }
        },
        required: ['isRead'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const target = parseTarget(rec)
        const isRead = requireBoolean(rec, 'isRead')
        const store = createStore(ctx)
        const prevMap = snapshotPreviousMessages(store, target)
        const updated = store.markRead(target, isRead)
        for (const msg of updated) {
          if (prevMap.get(msg.id)?.isRead === msg.isRead) continue
          if (msg.remoteId) {
            notifyMutation({
              kind: 'markRead',
              accountId: msg.accountId,
              messageId: msg.id,
              remoteId: msg.remoteId,
              ...(msg.remoteThreadId ? { remoteThreadId: msg.remoteThreadId } : {}),
              payload: { isRead: msg.isRead }
            })
          } else {
            notifyChanged()
          }
        }
        return { count: updated.length, messages: updated }
      }
    }),

    wrapTool({
      name: 'email_toggle_star',
      label: 'Toggle Email Star',
      description: 'Star or unstar a single email message by ID (queues remote sync).',
      promptSnippet: 'Star or unstar an email message',
      parameters: {
        type: 'object',
        properties: {
          messageId: { type: 'string', description: 'Message ID ("msg_...").' },
          isStarred: { type: 'boolean', description: 'True to star, false to unstar.' }
        },
        required: ['messageId', 'isStarred'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const messageId = requireString(rec, 'messageId')
        const isStarred = requireBoolean(rec, 'isStarred')
        const store = createStore(ctx)
        const prev = store.getMessage(messageId)
        if (!prev) {
          throw new EmailNotFoundError(`Message "${messageId}" not found`)
        }
        const updated = store.toggleStar(messageId, isStarred)
        if (prev.isStarred !== updated.isStarred) {
          if (updated.remoteId) {
            notifyMutation({
              kind: 'toggleStar',
              accountId: updated.accountId,
              messageId: updated.id,
              remoteId: updated.remoteId,
              ...(updated.remoteThreadId ? { remoteThreadId: updated.remoteThreadId } : {}),
              payload: { isStarred: updated.isStarred }
            })
          } else {
            notifyChanged()
          }
        }
        return updated
      }
    }),

    wrapTool({
      name: 'email_archive',
      label: 'Archive Email',
      description: 'Move message(s) or a thread to Archive (queues remote sync).',
      promptSnippet: 'Archive email message(s) or a thread',
      parameters: {
        type: 'object',
        properties: {
          ...TARGET_FIELDS
        },
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const target = parseTarget(rec)
        const store = createStore(ctx)
        const prevMap = snapshotPreviousMessages(store, target)
        const updated = store.moveMessages(target, 'archive')
        for (const msg of updated) {
          const previousFolder = prevMap.get(msg.id)?.folder
          if (previousFolder === 'archive') continue
          if (msg.remoteId) {
            notifyMutation({
              kind: 'moveFolder',
              accountId: msg.accountId,
              messageId: msg.id,
              remoteId: msg.remoteId,
              ...(msg.remoteThreadId ? { remoteThreadId: msg.remoteThreadId } : {}),
              payload: {
                folder: 'archive',
                ...(previousFolder ? { previousFolder } : {})
              }
            })
          } else {
            notifyChanged()
          }
        }
        return { count: updated.length, messages: updated }
      }
    }),

    wrapTool({
      name: 'email_trash',
      label: 'Trash Email',
      description:
        'Soft-trash message(s) or a thread (moves to Trash / Deleted Items; never permanently deletes).',
      promptSnippet: 'Move email message(s) or a thread to Trash (soft-trash)',
      parameters: {
        type: 'object',
        properties: {
          ...TARGET_FIELDS
        },
        additionalProperties: false
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const target = parseTarget(rec)
        const store = createStore(ctx)
        const prevMap = snapshotPreviousMessages(store, target)
        const updated = store.moveMessages(target, 'trash')
        for (const msg of updated) {
          const previousFolder = prevMap.get(msg.id)?.folder
          if (previousFolder === 'trash') continue
          if (msg.remoteId) {
            notifyMutation({
              kind: 'trash',
              accountId: msg.accountId,
              messageId: msg.id,
              remoteId: msg.remoteId,
              ...(msg.remoteThreadId ? { remoteThreadId: msg.remoteThreadId } : {}),
              payload: {
                folder: 'trash',
                ...(previousFolder ? { previousFolder } : {})
              }
            })
          } else {
            notifyChanged()
          }
        }
        return { count: updated.length, messages: updated }
      }
    }),

    wrapTool({
      name: 'email_move',
      label: 'Move Email Folder',
      description:
        'Move message(s) or a thread to "inbox", "archive", or "trash" (supports unarchiving and restoring from Trash; queues remote sync).',
      promptSnippet: 'Move email message(s) or a thread between inbox, archive, and trash',
      parameters: {
        type: 'object',
        properties: {
          ...TARGET_FIELDS,
          folder: {
            type: 'string',
            enum: ['inbox', 'archive', 'trash'],
            description: 'Destination folder.'
          }
        },
        required: ['folder'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const target = parseTarget(rec)
        const rawFolder = rec.folder
        if (
          typeof rawFolder !== 'string' ||
          !VALID_FOLDERS.has(rawFolder as EmailFolder) ||
          rawFolder === 'sent'
        ) {
          throw new EmailValidationError(
            'Field "folder" must be "inbox", "archive", or "trash".'
          )
        }
        const folder = rawFolder as EmailFolder
        const store = createStore(ctx)
        const prevMap = snapshotPreviousMessages(store, target)
        const updated = store.moveMessages(target, folder)
        for (const msg of updated) {
          const previousFolder = prevMap.get(msg.id)?.folder
          if (previousFolder === folder) continue
          if (msg.remoteId) {
            notifyMutation({
              kind: folder === 'trash' ? 'trash' : 'moveFolder',
              accountId: msg.accountId,
              messageId: msg.id,
              remoteId: msg.remoteId,
              ...(msg.remoteThreadId ? { remoteThreadId: msg.remoteThreadId } : {}),
              payload: {
                folder,
                ...(previousFolder ? { previousFolder } : {})
              }
            })
          } else {
            notifyChanged()
          }
        }
        return { count: updated.length, messages: updated }
      }
    }),

    wrapTool({
      name: 'email_get_active_context',
      label: 'Get Active Email Context',
      description:
        'Return the active Email workspace folder, selected accounts, thread/message/draft IDs, subject, sender, and search query in piframe, or { available: false, mode: "cli" } outside piframe.',
      promptSnippet: 'Inspect which email thread, draft, or folder the user currently has open',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler() {
        const bridge = getEmailBridge()
        if (!bridge || typeof bridge.getActiveContext !== 'function') {
          return { available: false, mode: 'cli' as const }
        }
        const active = bridge.getActiveContext()
        if (!active) {
          return { available: false, mode: 'piframe' as const }
        }
        return {
          available: true,
          mode: 'piframe' as const,
          ...active
        }
      }
    }),

    wrapTool({
      name: 'email_sync_now',
      label: 'Sync Email Now',
      description:
        'Trigger an immediate sync across all enabled email accounts (or a specific accountId) inside piframe. In standalone pi CLI mode, returns an informational message.',
      promptSnippet: 'Trigger immediate email sync for connected account(s)',
      parameters: {
        type: 'object',
        properties: {
          accountId: { type: 'string', description: 'Optional account ID to sync.' }
        },
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      async handler(params) {
        const rec = asRecord(params ?? {})
        const accountId = optionalString(rec, 'accountId')?.trim() || undefined
        const bridge = getEmailBridge()
        if (typeof bridge?.syncNow === 'function') {
          return await bridge.syncNow(accountId)
        }
        return {
          synced: false,
          mode: 'cli' as const,
          message:
            'Local email drafts and changes are saved in your project. Automatic MCP email sync runs inside piframe desktop when sync is enabled for this project.'
        }
      }
    }),

    createNavigateTool()
  ]
}

export default function piframeEmailExtension(pi: PiExtensionAPI): void {
  if (typeof pi?.registerTool === 'function') {
    for (const tool of createEmailTools()) {
      pi.registerTool(tool)
    }
  }
}
