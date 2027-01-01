/**
 * Generic MCP email preset auto-detection, toolkit/tool resolution,
 * Composio account-routing inspection, and schema-driven argument mapping.
 *
 * Security invariants:
 *   - Soft-trash ONLY: automatic matching explicitly rejects hard-delete slugs
 *     (`*_DELETE_MESSAGE`, `*_DELETE_EMAIL`, `*_PERMANENTLY_DELETE*`, etc.).
 *     Only explicit `custom` user mappings may override `trashMessage`.
 *   - Never injects Composio `connectedAccountId` into provider-inner args like `user_id`.
 *
 * Pure TypeScript using `../../shared/*` only (zero runtime dependencies).
 */

import type {
  CustomEmailMcpToolMapping,
  EmailAddress,
  EmailFolder,
  ExtensionMcpToolDescriptor,
  McpEmailPresetId
} from '../../shared/types'

export type EmailOperationKey =
  | 'getProfile'
  | 'listMessages'
  | 'searchMessages'
  | 'getMessage'
  | 'sendEmail'
  | 'replyEmail'
  | 'modifyMessage'
  | 'moveMessage'
  | 'trashMessage'

export const EMAIL_OPERATION_KEYS: readonly EmailOperationKey[] = [
  'getProfile',
  'listMessages',
  'searchMessages',
  'getMessage',
  'sendEmail',
  'replyEmail',
  'modifyMessage',
  'moveMessage',
  'trashMessage'
]

export interface ResolvedEmailPresetTools {
  getProfile: string | null
  listMessages: string | null
  searchMessages: string | null
  getMessage: string | null
  sendEmail: string | null
  replyEmail: string | null
  modifyMessage: string | null
  moveMessage: string | null
  trashMessage: string | null
  metaSearchTool?: string | null
  metaExecuteTool?: string | null
}

export interface EmailActionValues {
  userId?: string
  query?: string
  messageId?: string
  threadId?: string
  pageToken?: string
  maxResults?: number
  skip?: number
  labelIds?: string[]
  includeSpamTrash?: boolean
  includePayload?: boolean
  verbose?: boolean
  idsOnly?: boolean
  folder?: EmailFolder | string
  destinationId?: string
  to?: EmailAddress[]
  cc?: EmailAddress[]
  bcc?: EmailAddress[]
  subject?: string
  body?: string
  inReplyTo?: string
  references?: string[]
  isRead?: boolean
  isStarred?: boolean
  addLabelIds?: string[]
  removeLabelIds?: string[]
  format?: string
  metadataHeaders?: string[]
  filter?: string
  select?: string
  orderBy?: string
}

export interface ComposioAccountRoutingSupport {
  supported: boolean
  itemKey?: 'connected_account_id' | 'account'
  topLevelKey?: 'connected_account_id' | 'account'
}

export const DEFAULT_META_SEARCH_TOOL = 'COMPOSIO_SEARCH_TOOLS'
export const DEFAULT_META_EXECUTE_TOOL = 'COMPOSIO_MULTI_EXECUTE_TOOL'

const GMAIL_TOOL_CANDIDATES: Record<EmailOperationKey, readonly string[]> = {
  getProfile: ['GMAIL_GET_PROFILE'],
  listMessages: ['GMAIL_FETCH_EMAILS', 'GMAIL_LIST_MESSAGES'],
  searchMessages: ['GMAIL_FETCH_EMAILS', 'GMAIL_LIST_MESSAGES'],
  getMessage: ['GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID', 'GMAIL_GET_MESSAGE'],
  sendEmail: ['GMAIL_SEND_EMAIL'],
  replyEmail: ['GMAIL_REPLY_TO_THREAD', 'GMAIL_REPLY_EMAIL'],
  modifyMessage: [
    'GMAIL_MODIFY_MESSAGE_LABELS',
    'GMAIL_ADD_LABEL_TO_EMAIL',
    'GMAIL_BATCH_MODIFY_MESSAGES',
    'GMAIL_MODIFY_THREAD_LABELS'
  ],
  moveMessage: [],
  trashMessage: ['GMAIL_MOVE_TO_TRASH', 'GMAIL_TRASH_MESSAGE']
}

const OUTLOOK_TOOL_CANDIDATES: Record<EmailOperationKey, readonly string[]> = {
  getProfile: ['OUTLOOK_GET_PROFILE', 'OUTLOOK_GET_USER_PROFILE', 'OUTLOOK_GET_ME'],
  listMessages: ['OUTLOOK_LIST_MESSAGES', 'OUTLOOK_GET_MESSAGES', 'OUTLOOK_FETCH_MESSAGES'],
  searchMessages: ['OUTLOOK_SEARCH_MESSAGES', 'OUTLOOK_LIST_MESSAGES'],
  getMessage: ['OUTLOOK_GET_MESSAGE', 'OUTLOOK_FETCH_MESSAGE'],
  sendEmail: ['OUTLOOK_SEND_EMAIL', 'OUTLOOK_SEND_MESSAGE'],
  replyEmail: ['OUTLOOK_REPLY_EMAIL', 'OUTLOOK_REPLY_TO_MESSAGE', 'OUTLOOK_REPLY_MESSAGE'],
  modifyMessage: ['OUTLOOK_UPDATE_MESSAGE', 'OUTLOOK_PATCH_MESSAGE', 'OUTLOOK_MODIFY_MESSAGE'],
  moveMessage: ['OUTLOOK_MOVE_MESSAGE'],
  trashMessage: ['OUTLOOK_MOVE_MESSAGE', 'OUTLOOK_MOVE_TO_TRASH']
}

const EMAIL_TOOLKIT_NAME_RE =
  /(?:gmail|outlook|mail|email|imap|smtp|webmail|exchange|office365|m365|microsoft365)/i

const NON_EMAIL_TOOLKIT_RE =
  /^(?:slack|discord|teams|microsoftteams|notion|github|gitlab|jira|linear|asana|trello|googlecalendar|outlookcalendar|calendar|drive|googledrive|onedrive|dropbox|sheets|googlesheets|docs|googledocs|hubspot|salesforce|stripe|shopify|twitter|x|linkedin|whatsapp|telegram|sms|twilio|mailchimp|zendesk|intercom)$/i

const EMAIL_CAPABILITY_SLUG_RE =
  /_(?:SEND_EMAIL|SEND_MAIL|LIST_EMAILS|FETCH_EMAILS|GET_EMAIL|LIST_MAILS|FETCH_MAILS|SEARCH_EMAILS|MOVE_TO_TRASH|GET_MESSAGE|LIST_MESSAGES)$/i

const HARD_DELETE_SLUG_RE =
  /(?:^|_)DELETE_MESSAGES?(?:_|$)|(?:^|_)DELETE_EMAILS?(?:_|$)|(?:^|_)DELETE_MAILS?(?:_|$)|(?:^|_)DELETE_THREADS?(?:_|$)|(?:^|_)PERMANENTLY_DELETE|(?:^|_)PURGE_(?:MESSAGE|EMAIL|MAIL)|(?:^|_)HARD_DELETE/i

const NON_MESSAGE_ENTITY_RE =
  /_(?:DRAFT|DRAFTS|CONTACT|CONTACTS|CALENDAR|EVENT|EVENTS|FILTER|FILTERS|RULE|RULES|VACATION|AUTOREPLY|AUTO_REPLY|ATTACHMENT|ATTACHMENTS|SIGNATURE|ALIAS|SEND_?AS|DELEGATE|WATCH|STOP|SETTING|SETTINGS|FOLDER|FOLDERS|CATEGORY|CATEGORIES|SUBSCRIPTION|MAILBOX_SETTINGS)(?:_|$)/i

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function getSchemaProperties(
  inputSchema: Record<string, unknown> | undefined
): Record<string, Record<string, unknown>> {
  if (!inputSchema || !isPlainObject(inputSchema.properties)) {
    return {}
  }
  const out: Record<string, Record<string, unknown>> = {}
  for (const [key, val] of Object.entries(inputSchema.properties)) {
    out[key] = isPlainObject(val) ? val : {}
  }
  return out
}

function hasProp(props: Record<string, Record<string, unknown>>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(props, key)
}

function pickProp(
  props: Record<string, Record<string, unknown>>,
  candidates: readonly string[],
  customKey?: string
): string | null {
  if (customKey && customKey.trim().length > 0) {
    return customKey.trim()
  }
  for (const candidate of candidates) {
    if (hasProp(props, candidate)) {
      return candidate
    }
  }
  return null
}

function unwrapSchemaVariants(schema: Record<string, unknown> | undefined): Record<string, unknown>[] {
  if (!schema) return []
  const variants: Record<string, unknown>[] = [schema]
  for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
    const union = schema[key]
    if (!Array.isArray(union)) continue
    for (const entry of union) {
      if (isPlainObject(entry) && entry.type !== 'null') {
        variants.push(...unwrapSchemaVariants(entry))
      }
    }
  }
  return variants
}

function isObjectPropertySchema(schema: Record<string, unknown> | undefined): boolean {
  return unwrapSchemaVariants(schema).some(
    (v) => v.type === 'object' || isPlainObject(v.properties)
  )
}

function isArrayPropertySchema(schema: Record<string, unknown> | undefined): boolean {
  return unwrapSchemaVariants(schema).some((v) => v.type === 'array' || isPlainObject(v.items))
}

function getArrayItemSchema(
  schema: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  for (const variant of unwrapSchemaVariants(schema)) {
    if (isPlainObject(variant.items)) return variant.items
  }
  return undefined
}

function isStringPropertySchema(schema: Record<string, unknown> | undefined): boolean {
  const variants = unwrapSchemaVariants(schema)
  if (variants.some((v) => v.type === 'array' || isPlainObject(v.items))) return false
  return variants.some(
    (v) => v.type === 'string' || (Array.isArray(v.type) && v.type.includes('string'))
  )
}

/**
 * Returns true if a tool slug represents an irreversible hard-delete operation
 * that must NEVER be auto-selected by preset or Tool Router matching.
 */
export function isHardDeleteSlug(slug: string): boolean {
  return HARD_DELETE_SLUG_RE.test(slug.toUpperCase())
}

/**
 * Infers whether a toolkit slug represents an email toolkit based on its name
 * and/or discovered inner tool slugs (zero hardcoded vendor allowlist for 3rd-party mailers).
 */
export function isEmailToolkitSlug(
  toolkit: string,
  innerToolSlugs?: Iterable<string>
): boolean {
  const normalized = toolkit.trim().toLowerCase()
  if (!normalized) return false
  if (NON_EMAIL_TOOLKIT_RE.test(normalized)) return false
  if (EMAIL_TOOLKIT_NAME_RE.test(normalized)) return true
  if (innerToolSlugs) {
    const prefix = `${normalized.toUpperCase()}_`
    for (const slug of innerToolSlugs) {
      const upper = slug.toUpperCase()
      if (upper.startsWith(prefix) && EMAIL_CAPABILITY_SLUG_RE.test(upper)) {
        return true
      }
    }
  }
  return false
}

/**
 * Extracts the toolkit prefix from a Composio tool slug (e.g. `ZOHOMAIL_LIST_EMAILS` -> `zohomail`).
 */
export function extractToolkitFromSlug(slug: string): string | null {
  const idx = slug.indexOf('_')
  if (idx <= 0) return null
  return slug.slice(0, idx).toLowerCase()
}

/**
 * Auto-detects the MCP email preset from discovered server tool names.
 * Prefers direct `composio-gmail` (`GMAIL_*`) and `composio-outlook` (`OUTLOOK_*`)
 * over `composio-tool-router` (`COMPOSIO_MULTI_EXECUTE_TOOL`) when both are exposed.
 */
export function detectEmailMcpPreset(tools: ExtensionMcpToolDescriptor[]): McpEmailPresetId | null {
  const names = tools.map((t) => t.name)
  if (names.some((name) => name.startsWith('GMAIL_'))) {
    return 'composio-gmail'
  }
  if (names.some((name) => name.startsWith('OUTLOOK_'))) {
    return 'composio-outlook'
  }
  if (names.includes(DEFAULT_META_EXECUTE_TOOL)) {
    return 'composio-tool-router'
  }
  return null
}

function scoreGenericSlugForOp(op: EmailOperationKey, suffix: string): number {
  const upper = suffix.toUpperCase()
  const full = `_${upper}`

  if (op === 'getProfile') {
    if (/^(?:GET_PROFILE|GET_USER_PROFILE|GET_ME)$/.test(upper)) return 100
    if (/^(?:GET_ACCOUNT_INFO|GET_ACCOUNT|GET_CURRENT_USER|PROFILE|ACCOUNT_INFO)$/.test(upper)) {
      return 85
    }
    if (/(?:^|_)(?:PROFILE|WHOAMI|CURRENT_USER)(?:_|$)/.test(upper)) return 60
    return 0
  }

  if (NON_MESSAGE_ENTITY_RE.test(full)) {
    return 0
  }

  switch (op) {
    case 'listMessages': {
      if (/(?:^|_)(?:BY_ID|BY_MESSAGE_ID|SEARCH|FIND|SEND|REPLY|FORWARD|DELETE|TRASH|MOVE|MODIFY|UPDATE|PATCH|CREATE)(?:_|$)/.test(upper)) {
        return 0
      }
      if (/^(?:LIST|FETCH|GET)_(?:EMAILS|MESSAGES|MAILS)$/.test(upper)) return 100
      if (/^(?:LIST|FETCH|GET)_(?:INBOX|INBOX_EMAILS|INBOX_MESSAGES|MAILBOX)$/.test(upper)) return 90
      if (/(?:LIST|FETCH|GET).*(?:EMAILS|MESSAGES|MAILS)/.test(upper) && !/THREAD/.test(upper)) {
        return 70
      }
      return 0
    }
    case 'searchMessages': {
      if (/^(?:SEARCH|FIND)_(?:EMAILS|MESSAGES|MAILS)$/.test(upper)) return 100
      if (/(?:SEARCH|FIND).*(?:EMAILS|MESSAGES|MAILS|MAIL)/.test(upper) && !/THREAD/.test(upper)) {
        return 80
      }
      return 0
    }
    case 'getMessage': {
      if (/(?:^|_)(?:SEND|REPLY|FORWARD|DELETE|TRASH|MOVE|MODIFY|UPDATE|PATCH|LIST|SEARCH|HEADER|HEADERS|THREAD)(?:_|$)/.test(upper)) {
        return 0
      }
      if (/^(?:FETCH|GET)_MESSAGE_BY_MESSAGE_ID$/.test(upper)) return 100
      if (/^(?:GET|FETCH|READ)_(?:MESSAGE|EMAIL|MAIL)(?:_BY_ID|_DETAILS)?$/.test(upper)) return 95
      if (/(?:GET|FETCH|READ)_(?:MESSAGE|EMAIL|MAIL)_BY_/.test(upper)) return 85
      return 0
    }
    case 'sendEmail': {
      if (/(?:^|_)(?:REPLY|FORWARD|BATCH|BULK|TEST)(?:_|$)/.test(upper)) return 0
      if (/^SEND_(?:EMAIL|MESSAGE|MAIL)$/.test(upper)) return 100
      if (/^SEND_(?:AN_)?(?:EMAIL|MESSAGE|MAIL)(?:_|$)/.test(upper)) return 85
      return 0
    }
    case 'replyEmail': {
      if (/^REPLY_(?:TO_THREAD|TO_MESSAGE|TO_EMAIL|EMAIL|MESSAGE|MAIL)$/.test(upper)) return 100
      if (/(?:^|_)REPLY(?:_TO)?(?:_|$)/.test(upper)) return 75
      return 0
    }
    case 'modifyMessage': {
      if (/(?:^|_)(?:CREATE_LABEL|DELETE_LABEL|LIST_LABELS|GET_LABEL|SEND|REPLY|DELETE|TRASH|MOVE_TO_TRASH)(?:_|$)/.test(upper)) {
        return 0
      }
      if (/^(?:MODIFY_MESSAGE_LABELS|ADD_LABEL_TO_EMAIL|UPDATE_MESSAGE|PATCH_MESSAGE|MODIFY_MESSAGE|MODIFY_EMAIL|UPDATE_EMAIL)$/.test(upper)) {
        return 100
      }
      if (/^(?:MARK_MESSAGE|MARK_EMAIL|MARK_AS_READ|ADD_LABEL|REMOVE_LABEL|MODIFY_THREAD_LABELS)/.test(upper)) {
        return 80
      }
      return 0
    }
    case 'moveMessage': {
      if (/(?:TO_TRASH|TRASH)/.test(upper)) return 0
      if (/^MOVE_(?:MESSAGE|EMAIL|MAIL)$/.test(upper)) return 100
      if (/^MOVE_(?:MESSAGE|EMAIL|MAIL)_/.test(upper)) return 80
      return 0
    }
    case 'trashMessage': {
      if (/^(?:MOVE_TO_TRASH|MOVE_MESSAGE_TO_TRASH|MOVE_EMAIL_TO_TRASH|MOVE_MAIL_TO_TRASH|TRASH_MESSAGE|TRASH_EMAIL|TRASH_MAIL)$/.test(upper)) {
        return 100
      }
      if (/MOVE_.*TRASH|TRASH_(?:MESSAGE|EMAIL|MAIL)/.test(upper)) return 90
      if (/^MOVE_(?:MESSAGE|EMAIL|MAIL)$/.test(upper)) return 50
      return 0
    }
  }
}

function matchGenericToolkitTool(
  op: EmailOperationKey,
  toolkit: string,
  slugs: Iterable<string>
): string | null {
  const prefix = `${toolkit.trim().toUpperCase()}_`
  let bestSlug: string | null = null
  let bestScore = 0

  for (const slug of slugs) {
    const upper = slug.toUpperCase()
    if (!upper.startsWith(prefix)) continue
    if (isHardDeleteSlug(upper)) continue

    const suffix = upper.slice(prefix.length)
    const score = scoreGenericSlugForOp(op, suffix)
    if (score > bestScore || (score > 0 && score === bestScore && (!bestSlug || slug < bestSlug))) {
      bestScore = score
      bestSlug = slug
    }
  }

  return bestSlug
}

function resolveToolkitTools(
  toolkit: string,
  availableSlugs: Set<string>
): Omit<ResolvedEmailPresetTools, 'metaSearchTool' | 'metaExecuteTool'> {
  const lower = toolkit.trim().toLowerCase()
  const safeSlugs = new Set([...availableSlugs].filter((slug) => !isHardDeleteSlug(slug)))

  const pick = (op: EmailOperationKey): string | null => {
    if (lower === 'gmail') {
      const direct = GMAIL_TOOL_CANDIDATES[op].find(
        (candidate) => safeSlugs.has(candidate) && !isHardDeleteSlug(candidate)
      )
      if (direct) return direct
    } else if (lower === 'outlook') {
      const direct = OUTLOOK_TOOL_CANDIDATES[op].find(
        (candidate) => safeSlugs.has(candidate) && !isHardDeleteSlug(candidate)
      )
      if (direct) return direct
    }
    return matchGenericToolkitTool(op, lower, safeSlugs)
  }

  const listMessages = pick('listMessages')
  const searchMessages = pick('searchMessages') ?? listMessages

  return {
    getProfile: pick('getProfile'),
    listMessages,
    searchMessages,
    getMessage: pick('getMessage'),
    sendEmail: pick('sendEmail'),
    replyEmail: pick('replyEmail'),
    modifyMessage: pick('modifyMessage'),
    moveMessage: pick('moveMessage'),
    trashMessage: pick('trashMessage')
  }
}

/**
 * Resolves concrete tool names for each email operation under the chosen preset.
 * Hard-delete slugs are unconditionally excluded from all non-`custom` presets.
 */
export function resolveEmailPresetTools(
  preset: McpEmailPresetId,
  tools: ExtensionMcpToolDescriptor[],
  options?: {
    toolkit?: string
    customTools?: CustomEmailMcpToolMapping | null
    innerTools?: Map<string, ExtensionMcpToolDescriptor>
  }
): ResolvedEmailPresetTools {
  const names = new Set(tools.map((t) => t.name))
  const customTools = options?.customTools

  if (preset === 'composio-gmail') {
    const safeNames = new Set([...names].filter((name) => !isHardDeleteSlug(name)))
    const match = (op: EmailOperationKey): string | null =>
      GMAIL_TOOL_CANDIDATES[op].find((candidate) => safeNames.has(candidate)) ?? null
    return {
      getProfile: match('getProfile'),
      listMessages: match('listMessages'),
      searchMessages: match('searchMessages'),
      getMessage: match('getMessage'),
      sendEmail: match('sendEmail'),
      replyEmail: match('replyEmail'),
      modifyMessage: match('modifyMessage'),
      moveMessage: match('moveMessage'),
      trashMessage: match('trashMessage')
    }
  }

  if (preset === 'composio-outlook') {
    const safeNames = new Set([...names].filter((name) => !isHardDeleteSlug(name)))
    const match = (op: EmailOperationKey): string | null =>
      OUTLOOK_TOOL_CANDIDATES[op].find((candidate) => safeNames.has(candidate)) ?? null
    return {
      getProfile: match('getProfile'),
      listMessages: match('listMessages'),
      searchMessages: match('searchMessages'),
      getMessage: match('getMessage'),
      sendEmail: match('sendEmail'),
      replyEmail: match('replyEmail'),
      modifyMessage: match('modifyMessage'),
      moveMessage: match('moveMessage'),
      trashMessage: match('trashMessage')
    }
  }

  if (preset === 'composio-tool-router') {
    const innerSlugs = new Set(options?.innerTools ? options.innerTools.keys() : [])
    const chosenToolkit = options?.toolkit?.trim().toLowerCase() || inferDefaultToolkit(innerSlugs)
    const metaSearchTool = names.has(DEFAULT_META_SEARCH_TOOL) ? DEFAULT_META_SEARCH_TOOL : null
    const metaExecuteTool = names.has(DEFAULT_META_EXECUTE_TOOL)
      ? DEFAULT_META_EXECUTE_TOOL
      : null

    if (!chosenToolkit) {
      return {
        getProfile: null,
        listMessages: null,
        searchMessages: null,
        getMessage: null,
        sendEmail: null,
        replyEmail: null,
        modifyMessage: null,
        moveMessage: null,
        trashMessage: null,
        metaSearchTool,
        metaExecuteTool
      }
    }

    const resolved = resolveToolkitTools(chosenToolkit, innerSlugs)
    return {
      ...resolved,
      metaSearchTool,
      metaExecuteTool
    }
  }

  // `custom` preset: honor explicit user-mapped tool names verbatim (including trashMessage).
  const pickCustom = (value: string | undefined): string | null => {
    const trimmed = value?.trim()
    return trimmed && trimmed.length > 0 ? trimmed : null
  }

  return {
    getProfile: pickCustom(customTools?.getProfile),
    listMessages: pickCustom(customTools?.listMessages),
    searchMessages: pickCustom(customTools?.searchMessages),
    getMessage: pickCustom(customTools?.getMessage),
    sendEmail: pickCustom(customTools?.sendEmail),
    replyEmail: pickCustom(customTools?.replyEmail),
    modifyMessage: pickCustom(customTools?.modifyMessage),
    moveMessage: pickCustom(customTools?.moveMessage),
    trashMessage: pickCustom(customTools?.trashMessage)
  }
}

function inferDefaultToolkit(innerSlugs: Set<string>): string | null {
  const discovered = new Set<string>()
  for (const slug of innerSlugs) {
    const toolkit = extractToolkitFromSlug(slug)
    if (toolkit && isEmailToolkitSlug(toolkit, innerSlugs)) {
      discovered.add(toolkit)
    }
  }
  if (discovered.has('gmail')) return 'gmail'
  if (discovered.has('outlook')) return 'outlook'
  return discovered.values().next().value ?? null
}

/**
 * Inspects a Composio execute (or direct tool) JSON Schema to determine whether
 * `connectedAccountId` can be safely passed via Composio-level routing keys
 * (`connected_account_id` or `account`), never provider-inner `user_id`.
 */
export function supportsComposioAccountRouting(
  metaExecuteSchema: Record<string, unknown> | undefined
): ComposioAccountRoutingSupport {
  const topProps = getSchemaProperties(metaExecuteSchema)
  const pickKey = (
    props: Record<string, Record<string, unknown>>
  ): 'connected_account_id' | 'account' | undefined => {
    if (hasProp(props, 'connected_account_id')) return 'connected_account_id'
    if (hasProp(props, 'account')) return 'account'
    return undefined
  }

  const topLevelKey = pickKey(topProps)

  let itemKey: 'connected_account_id' | 'account' | undefined
  if (hasProp(topProps, 'tools')) {
    const itemSchema = getArrayItemSchema(topProps.tools)
    for (const variant of unwrapSchemaVariants(itemSchema)) {
      const itemProps = getSchemaProperties(variant)
      const found = pickKey(itemProps)
      if (found) {
        itemKey = found
        break
      }
    }
  }

  const supported = Boolean(itemKey || topLevelKey)
  return {
    supported,
    ...(itemKey ? { itemKey } : {}),
    ...(topLevelKey ? { topLevelKey } : {})
  }
}

function isGraphRecipientArraySchema(schema: Record<string, unknown> | undefined): boolean {
  const itemSchema = getArrayItemSchema(schema)
  if (!itemSchema) return false
  return unwrapSchemaVariants(itemSchema).some((variant) => {
    const itemProps = getSchemaProperties(variant)
    return hasProp(itemProps, 'emailAddress')
  })
}

function isSimpleRecipientObjectArraySchema(schema: Record<string, unknown> | undefined): boolean {
  const itemSchema = getArrayItemSchema(schema)
  if (!itemSchema) return false
  return unwrapSchemaVariants(itemSchema).some((variant) => {
    const itemProps = getSchemaProperties(variant)
    return hasProp(itemProps, 'email') || hasProp(itemProps, 'address')
  })
}

function formatRecipientsForSchema(
  list: EmailAddress[],
  propSchema: Record<string, unknown> | undefined
): unknown {
  if (isGraphRecipientArraySchema(propSchema)) {
    return list.map((addr) => ({
      emailAddress: {
        address: addr.email,
        ...(addr.name ? { name: addr.name } : {})
      }
    }))
  }
  if (isSimpleRecipientObjectArraySchema(propSchema)) {
    const itemSchema = getArrayItemSchema(propSchema)
    const usesAddressKey = unwrapSchemaVariants(itemSchema).some((v) =>
      hasProp(getSchemaProperties(v), 'address')
    )
    return list.map((addr) =>
      usesAddressKey
        ? { address: addr.email, ...(addr.name ? { name: addr.name } : {}) }
        : { email: addr.email, ...(addr.name ? { name: addr.name } : {}) }
    )
  }
  if (isArrayPropertySchema(propSchema)) {
    return list.map((addr) => addr.email)
  }
  return list.map((addr) => addr.email).join(', ')
}

function formatBodyForSchema(
  body: string,
  propSchema: Record<string, unknown> | undefined
): unknown {
  if (isObjectPropertySchema(propSchema)) {
    return {
      contentType: 'Text',
      content: body
    }
  }
  return body
}

/**
 * Builds tool call arguments by matching canonical email fields against the
 * target tool's JSON Schema `properties` (with optional `customArgMap` overrides).
 * Supports Gmail snake_case schemas, Microsoft Graph recipient/body objects,
 * arbitrary Composio 3rd-party mail toolkits, and custom MCP tools.
 */
export function buildEmailSchemaMappedArgs(
  operation: EmailOperationKey,
  inputSchema: Record<string, unknown> | undefined,
  values: EmailActionValues,
  customArgMap?: Record<string, string>
): Record<string, unknown> {
  const props = getSchemaProperties(inputSchema)
  const hasSchemaProps = Object.keys(props).length > 0
  const args: Record<string, unknown> = {}

  const resolveKey = (
    canonical: string,
    candidates: readonly string[],
    fallback?: string
  ): string | null => {
    const override = customArgMap?.[canonical]
    if (override && override.trim().length > 0) {
      return override.trim()
    }
    if (hasSchemaProps) {
      return pickProp(props, candidates)
    }
    return fallback ?? null
  }

  // Provider-internal user identifier (e.g., Gmail's "me") — NEVER populated with connectedAccountId.
  const userIdKey = hasSchemaProps ? pickProp(props, ['user_id', 'userId'], customArgMap?.userId) : null
  if (userIdKey && values.userId !== undefined) {
    args[userIdKey] = values.userId
  } else if (userIdKey && (operation === 'getProfile' || operation === 'listMessages' || operation === 'searchMessages' || operation === 'getMessage' || operation === 'sendEmail' || operation === 'replyEmail' || operation === 'modifyMessage' || operation === 'trashMessage')) {
    args[userIdKey] = 'me'
  }

  if (operation === 'getProfile') {
    return args
  }

  if (operation === 'listMessages' || operation === 'searchMessages') {
    if (values.query !== undefined) {
      const key = resolveKey(
        'query',
        ['query', 'q', 'search', 'search_query', 'searchQuery', '$search'],
        'query'
      )
      if (key) args[key] = values.query
    }
    if (values.maxResults !== undefined) {
      const key = resolveKey(
        'maxResults',
        ['max_results', 'maxResults', 'limit', 'top', '$top', 'page_size', 'pageSize'],
        'max_results'
      )
      if (key) args[key] = values.maxResults
    }
    if (values.pageToken !== undefined) {
      const key = resolveKey(
        'pageToken',
        ['page_token', 'pageToken', 'cursor', 'next_page_token', 'nextPageToken'],
        'page_token'
      )
      if (key) args[key] = values.pageToken
    }
    if (values.skip !== undefined) {
      const key = resolveKey('skip', ['skip', '$skip', 'offset'])
      if (key) args[key] = values.skip
    }
    if (values.labelIds && values.labelIds.length > 0) {
      const key = resolveKey('labelIds', ['label_ids', 'labelIds', 'labels'])
      if (key) args[key] = values.labelIds
    }
    if (values.includeSpamTrash !== undefined) {
      const key = resolveKey('includeSpamTrash', ['include_spam_trash', 'includeSpamTrash'])
      if (key) args[key] = values.includeSpamTrash
    }
    if (values.includePayload !== undefined && hasSchemaProps) {
      const key = pickProp(props, ['include_payload', 'includePayload'], customArgMap?.includePayload)
      if (key) args[key] = values.includePayload
    }
    if (values.verbose !== undefined && hasSchemaProps) {
      const key = pickProp(props, ['verbose'], customArgMap?.verbose)
      if (key) args[key] = values.verbose
    }
    if (values.idsOnly !== undefined && hasSchemaProps) {
      const key = pickProp(props, ['ids_only', 'idsOnly'], customArgMap?.idsOnly)
      if (key) args[key] = values.idsOnly
    }
    if (values.folder !== undefined) {
      const key = resolveKey('folder', ['folder', 'folder_id', 'folderId'])
      if (key) args[key] = values.folder
    }
    if (values.filter !== undefined) {
      const key = resolveKey('filter', ['filter', '$filter'])
      if (key) args[key] = values.filter
    }
    if (values.select !== undefined) {
      const key = resolveKey('select', ['select', '$select'])
      if (key) args[key] = values.select
    }
    if (values.orderBy !== undefined) {
      const key = resolveKey('orderBy', ['order_by', 'orderby', '$orderby', 'orderBy'])
      if (key) args[key] = values.orderBy
    }
    return args
  }

  if (operation === 'getMessage') {
    if (values.messageId !== undefined) {
      const key = resolveKey(
        'messageId',
        ['message_id', 'messageId', 'id', 'mail_id', 'mailId'],
        'message_id'
      )
      if (key) args[key] = values.messageId
    }
    if (values.format !== undefined) {
      const key = resolveKey('format', ['format'])
      if (key) args[key] = values.format
    }
    if (values.metadataHeaders && values.metadataHeaders.length > 0) {
      const key = resolveKey('metadataHeaders', ['metadata_headers', 'metadataHeaders'])
      if (key) args[key] = values.metadataHeaders
    }
    return args
  }

  if (operation === 'sendEmail' || operation === 'replyEmail') {
    if (operation === 'replyEmail') {
      if (values.threadId !== undefined) {
        const threadKey = resolveKey('threadId', ['thread_id', 'threadId', 'conversation_id', 'conversationId'])
        if (threadKey) args[threadKey] = values.threadId
      }
      if (values.messageId !== undefined) {
        const msgKey = resolveKey('messageId', ['message_id', 'messageId', 'id', 'mail_id', 'mailId'])
        if (msgKey) args[msgKey] = values.messageId
      }
    }

    if (values.to && values.to.length > 0) {
      const toKey = resolveKey(
        'to',
        [
          'recipient_email',
          'recipientEmail',
          'to_recipients',
          'toRecipients',
          'to_emails',
          'toEmails',
          'to',
          'recipients'
        ],
        'to'
      )
      if (toKey) {
        const toSchema = props[toKey]
        const extraKey =
          hasSchemaProps && !customArgMap?.extraRecipients
            ? pickProp(props, ['extra_recipients', 'extraRecipients'])
            : customArgMap?.extraRecipients ?? null
        if (extraKey && values.to.length > 1 && isStringPropertySchema(toSchema)) {
          args[toKey] = values.to[0].email
          args[extraKey] = values.to.slice(1).map((addr) => addr.email)
        } else {
          args[toKey] = formatRecipientsForSchema(values.to, toSchema)
        }
      }
    }

    if (values.cc && values.cc.length > 0) {
      const ccKey = resolveKey(
        'cc',
        ['cc_recipients', 'ccRecipients', 'cc_emails', 'ccEmails', 'cc']
      )
      if (ccKey) {
        args[ccKey] = formatRecipientsForSchema(values.cc, props[ccKey])
      }
    }

    if (values.bcc && values.bcc.length > 0) {
      const bccKey = resolveKey(
        'bcc',
        ['bcc_recipients', 'bccRecipients', 'bcc_emails', 'bccEmails', 'bcc']
      )
      if (bccKey) {
        args[bccKey] = formatRecipientsForSchema(values.bcc, props[bccKey])
      }
    }

    if (values.subject !== undefined) {
      const subjectKey = resolveKey('subject', ['subject', 'Subject', 'title'], 'subject')
      if (subjectKey) {
        args[subjectKey] = values.subject
      }
    }

    if (values.body !== undefined) {
      const bodyCandidates =
        operation === 'replyEmail'
          ? ['message_body', 'messageBody', 'comment', 'body', 'content', 'text_body', 'textBody', 'text']
          : ['body', 'message_body', 'messageBody', 'content', 'text_body', 'textBody', 'text']
      const bodyKey = resolveKey('body', bodyCandidates, 'body')
      if (bodyKey) {
        args[bodyKey] = formatBodyForSchema(values.body, props[bodyKey])
      }
    }

    if (hasSchemaProps) {
      const isHtmlKey = pickProp(props, ['is_html', 'isHtml'], customArgMap?.isHtml)
      if (isHtmlKey) {
        args[isHtmlKey] = false
      }
      if (operation === 'sendEmail') {
        if (values.threadId !== undefined) {
          const threadKey = pickProp(props, ['thread_id', 'threadId'], customArgMap?.threadId)
          if (threadKey) args[threadKey] = values.threadId
        }
        if (values.inReplyTo !== undefined) {
          const replyKey = pickProp(props, ['in_reply_to', 'inReplyTo'], customArgMap?.inReplyTo)
          if (replyKey) args[replyKey] = values.inReplyTo
        }
        if (values.references && values.references.length > 0) {
          const refsKey = pickProp(props, ['references'], customArgMap?.references)
          if (refsKey) {
            args[refsKey] = isArrayPropertySchema(props[refsKey])
              ? values.references
              : values.references.join(' ')
          }
        }
      }
    }
    return args
  }

  if (operation === 'modifyMessage') {
    const msgKey = hasSchemaProps
      ? pickProp(props, ['message_id', 'messageId', 'id', 'mail_id', 'mailId'], customArgMap?.messageId)
      : customArgMap?.messageId ?? 'message_id'
    if (msgKey && values.messageId !== undefined) {
      args[msgKey] = values.messageId
    } else if (hasSchemaProps) {
      const batchKey = pickProp(props, ['ids', 'message_ids', 'messageIds'], customArgMap?.messageIds)
      if (batchKey && values.messageId !== undefined) {
        args[batchKey] = isArrayPropertySchema(props[batchKey])
          ? [values.messageId]
          : values.messageId
      } else {
        const threadKey = pickProp(props, ['thread_id', 'threadId'], customArgMap?.threadId)
        if (threadKey && values.threadId !== undefined) {
          args[threadKey] = values.threadId
        }
      }
    }

    if (values.addLabelIds && values.addLabelIds.length > 0) {
      const key = resolveKey('addLabelIds', [
        'add_label_ids',
        'addLabelIds',
        'labels_to_add',
        'add_labels'
      ])
      if (key) args[key] = values.addLabelIds
    }
    if (values.removeLabelIds && values.removeLabelIds.length > 0) {
      const key = resolveKey('removeLabelIds', [
        'remove_label_ids',
        'removeLabelIds',
        'labels_to_remove',
        'remove_labels'
      ])
      if (key) args[key] = values.removeLabelIds
    }
    if (values.isRead !== undefined) {
      const key = resolveKey('isRead', ['isRead', 'is_read', 'read'])
      if (key) args[key] = values.isRead
    }
    if (values.isStarred !== undefined) {
      const starKey = resolveKey('isStarred', ['isStarred', 'is_starred', 'starred', 'flagged'])
      if (starKey) {
        args[starKey] = values.isStarred
      } else if (hasSchemaProps) {
        const flagKey = pickProp(props, ['flag'], customArgMap?.flag)
        if (flagKey) {
          args[flagKey] = { flagStatus: values.isStarred ? 'flagged' : 'notFlagged' }
        }
      }
    }
    return args
  }

  if (operation === 'moveMessage') {
    if (values.messageId !== undefined) {
      const msgKey = resolveKey(
        'messageId',
        ['message_id', 'messageId', 'id', 'mail_id', 'mailId'],
        'message_id'
      )
      if (msgKey) args[msgKey] = values.messageId
    }
    const dest = values.destinationId ?? values.folder
    if (dest !== undefined) {
      const destKey = resolveKey(
        'destinationId',
        [
          'destination_id',
          'destinationId',
          'destination_folder_id',
          'destinationFolderId',
          'folder_id',
          'folderId',
          'folder',
          'destination'
        ],
        'destination_id'
      )
      if (destKey) args[destKey] = dest
    }
    return args
  }

  // trashMessage (soft-trash only)
  if (values.messageId !== undefined) {
    const msgKey = resolveKey(
      'messageId',
      ['message_id', 'messageId', 'id', 'mail_id', 'mailId'],
      'message_id'
    )
    if (msgKey) args[msgKey] = values.messageId
  }
  const destKey = hasSchemaProps
    ? pickProp(
        props,
        [
          'destination_id',
          'destinationId',
          'destination_folder_id',
          'destinationFolderId',
          'folder_id',
          'folderId',
          'folder',
          'destination'
        ],
        customArgMap?.destinationId
      )
    : customArgMap?.destinationId ?? null
  if (destKey) {
    args[destKey] = values.destinationId ?? values.folder ?? 'deleteditems'
  }
  return args
}
