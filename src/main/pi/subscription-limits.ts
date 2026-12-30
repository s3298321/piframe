/**
 * Extensible provider subscription usage limits tracker.
 *
 * Combines passive observation of Pi's `after_provider_response` (HTTP headers)
 * and `provider_stream_event` (WebSocket/SSE frames) with optional on-demand
 * active fetching via provider adapters. Adding a new provider requires only
 * registering a `SubscriptionLimitAdapter` in `DEFAULT_SUBSCRIPTION_LIMIT_ADAPTERS`.
 */

import type { ExtensionAPI, InlineExtension } from '@earendil-works/pi-coding-agent'
import type {
  ProviderSubscriptionLimits,
  SubscriptionCreditsInfo,
  SubscriptionLimitWindow
} from '../../shared/types'

const DEFAULT_CACHE_TTL_MS = 60_000
const DEFAULT_FETCH_TIMEOUT_MS = 8_000
const OPENAI_CODEX_USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage'
const OPENAI_AUTH_JWT_CLAIM = 'https://api.openai.com/auth'

export interface SubscriptionLimitFetchContext {
  providerId: string
  accessToken: string | null
  isUsingOAuth: boolean
  fetchImpl: typeof fetch
  now: number
}

export interface SubscriptionLimitAdapter {
  readonly providerIds: readonly string[]
  parseHeaders?(
    headers: Record<string, string>,
    providerId: string,
    now: number
  ): ProviderSubscriptionLimits | null
  parseStreamEvent?(
    data: unknown,
    providerId: string,
    now: number
  ): ProviderSubscriptionLimits | null
  canRefresh?(providerId: string, isUsingOAuth: boolean): boolean
  fetchLive?(ctx: SubscriptionLimitFetchContext): Promise<ProviderSubscriptionLimits | null>
}

export interface SubscriptionLimitsTrackerOptions {
  adapters?: readonly SubscriptionLimitAdapter[]
  fetchImpl?: typeof fetch
  cacheTtlMs?: number
  now?: () => number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function lowercaseHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === 'string') {
      out[key.toLowerCase()] = value
    }
  }
  return out
}

function parseFiniteNumber(raw: unknown): number | undefined {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : undefined
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return undefined
    const n = Number(trimmed)
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

function clampPercent(raw: number): number {
  return Math.max(0, Math.min(100, Math.round(raw)))
}

function normalizeResetAt(raw: unknown): number | undefined {
  const num = parseFiniteNumber(raw)
  if (num !== undefined) {
    if (num <= 0) return undefined
    // Unix seconds (< 1e12) -> epoch milliseconds.
    return num < 1e12 ? Math.round(num * 1000) : Math.round(num)
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return undefined
}

function classifyWindowStatus(usedPercent: number): SubscriptionLimitWindow['status'] {
  if (usedPercent >= 100) return 'exceeded'
  if (usedPercent >= 80) return 'warning'
  return 'ok'
}

function normalizePlanLabel(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  return trimmed
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ')
}

/** Converts a provider window duration in seconds into a concise human label. */
export function formatWindowLabel(windowSeconds?: number, fallback = 'Usage limit'): string {
  if (windowSeconds === undefined || !Number.isFinite(windowSeconds) || windowSeconds <= 0) {
    return fallback
  }
  const minutes = Math.round(windowSeconds / 60)
  const hours = windowSeconds / 3600
  const days = windowSeconds / 86400

  if (days >= 27 && days <= 32) return 'Monthly limit'
  if (days >= 6.5 && days <= 7.5) return 'Weekly limit'
  if (Math.abs(days - 1) < 0.05) return 'Daily limit'
  if (days > 1 && Number.isInteger(Math.round(days)) && Math.abs(days - Math.round(days)) < 0.05) {
    return `${Math.round(days)}d limit`
  }
  if (hours >= 1 && Math.abs(hours - Math.round(hours)) < 0.05) {
    return `${Math.round(hours)}h limit`
  }
  if (minutes >= 1) {
    return `${minutes}m limit`
  }
  return fallback
}

/** Extracts `chatgpt_account_id` from an OpenAI OAuth JWT access token without external deps. */
export function decodeJwtAccountId(token: string): string | null {
  const parts = token.split('.')
  if (parts.length !== 3 || !parts[1]) return null
  try {
    const raw = Buffer.from(parts[1], 'base64url').toString('utf8')
    const payload = JSON.parse(raw) as unknown
    if (!isRecord(payload)) return null
    const authClaim = payload[OPENAI_AUTH_JWT_CLAIM]
    if (!isRecord(authClaim)) return null
    const accountId = authClaim.chatgpt_account_id
    return typeof accountId === 'string' && accountId.trim().length > 0 ? accountId.trim() : null
  } catch {
    return null
  }
}

function buildCodexWindow(params: {
  id: string
  fallbackLabel: string
  usedPercentRaw: unknown
  windowSecondsRaw?: unknown
  windowMinutesRaw?: unknown
  resetAtRaw?: unknown
  resetAfterSecondsRaw?: unknown
  now: number
}): SubscriptionLimitWindow | null {
  const rawPct = parseFiniteNumber(params.usedPercentRaw)
  if (rawPct === undefined) return null
  const usedPercent = clampPercent(rawPct)

  const windowSeconds =
    parseFiniteNumber(params.windowSecondsRaw) ??
    (() => {
      const mins = parseFiniteNumber(params.windowMinutesRaw)
      return mins !== undefined && mins > 0 ? Math.round(mins * 60) : undefined
    })()

  const resetAt =
    normalizeResetAt(params.resetAtRaw) ??
    (() => {
      const afterSec = parseFiniteNumber(params.resetAfterSecondsRaw)
      return afterSec !== undefined && afterSec >= 0
        ? params.now + Math.round(afterSec * 1000)
        : undefined
    })()

  return {
    id: params.id,
    label: formatWindowLabel(windowSeconds, params.fallbackLabel),
    usedPercent,
    ...(windowSeconds !== undefined ? { windowSeconds } : {}),
    ...(resetAt !== undefined ? { resetAt } : {}),
    status: classifyWindowStatus(usedPercent)
  }
}

function parseCodexCreditsFromHeaders(headers: Record<string, string>): SubscriptionCreditsInfo | undefined {
  const hasRaw = headers['x-codex-credits-has-credits']
  const unlimitedRaw = headers['x-codex-credits-unlimited']
  const balanceRaw = headers['x-codex-credits-balance']?.trim()
  if (hasRaw === undefined && unlimitedRaw === undefined && !balanceRaw) return undefined
  const hasCredits = hasRaw === 'true' || unlimitedRaw === 'true' || Boolean(balanceRaw)
  const unlimited = unlimitedRaw === 'true' ? true : undefined
  return {
    hasCredits,
    ...(unlimited !== undefined ? { unlimited } : {}),
    ...(balanceRaw ? { balance: balanceRaw } : {})
  }
}

function parseCodexCreditsFromObject(raw: unknown): SubscriptionCreditsInfo | undefined {
  if (!isRecord(raw)) return undefined
  const hasCredits = Boolean(raw.has_credits)
  const unlimited = typeof raw.unlimited === 'boolean' ? raw.unlimited : undefined
  const balance =
    typeof raw.balance === 'string' && raw.balance.trim()
      ? raw.balance.trim()
      : typeof raw.balance === 'number' && Number.isFinite(raw.balance)
        ? String(raw.balance)
        : undefined
  if (!hasCredits && !unlimited && !balance) return undefined
  return {
    hasCredits,
    ...(unlimited !== undefined ? { unlimited } : {}),
    ...(balance ? { balance } : {})
  }
}

function parseCodexRateLimitObject(
  raw: Record<string, unknown>,
  providerId: string,
  source: 'stream' | 'api',
  now: number,
  topLevelPlan?: unknown,
  topLevelCredits?: unknown
): ProviderSubscriptionLimits | null {
  const rateLimit = isRecord(raw.rate_limit)
    ? raw.rate_limit
    : isRecord(raw.rate_limits)
      ? raw.rate_limits
      : raw

  const primaryRaw = isRecord(rateLimit.primary_window)
    ? rateLimit.primary_window
    : isRecord(rateLimit.primary)
      ? rateLimit.primary
      : null
  const secondaryRaw = isRecord(rateLimit.secondary_window)
    ? rateLimit.secondary_window
    : isRecord(rateLimit.secondary)
      ? rateLimit.secondary
      : null

  const windows: SubscriptionLimitWindow[] = []
  if (primaryRaw) {
    const w = buildCodexWindow({
      id: 'primary',
      fallbackLabel: '5h limit',
      usedPercentRaw: primaryRaw.used_percent,
      windowSecondsRaw: primaryRaw.limit_window_seconds ?? primaryRaw.window_seconds,
      windowMinutesRaw: primaryRaw.window_minutes,
      resetAtRaw: primaryRaw.reset_at ?? primaryRaw.resets_at,
      resetAfterSecondsRaw: primaryRaw.reset_after_seconds,
      now
    })
    if (w) windows.push(w)
  }
  if (secondaryRaw) {
    const w = buildCodexWindow({
      id: 'secondary',
      fallbackLabel: 'Weekly limit',
      usedPercentRaw: secondaryRaw.used_percent,
      windowSecondsRaw: secondaryRaw.limit_window_seconds ?? secondaryRaw.window_seconds,
      windowMinutesRaw: secondaryRaw.window_minutes,
      resetAtRaw: secondaryRaw.reset_at ?? secondaryRaw.resets_at,
      resetAfterSecondsRaw: secondaryRaw.reset_after_seconds,
      now
    })
    if (w) windows.push(w)
  }

  if (windows.length === 0) return null

  const planLabel = normalizePlanLabel(topLevelPlan ?? rateLimit.plan_type ?? raw.plan_type)
  const credits = parseCodexCreditsFromObject(topLevelCredits ?? rateLimit.credits ?? raw.credits)

  return {
    providerId,
    ...(planLabel ? { planLabel } : {}),
    windows,
    ...(credits ? { credits } : {}),
    source,
    updatedAt: now
  }
}

export const openAiSubscriptionAdapter: SubscriptionLimitAdapter = {
  providerIds: ['openai-codex', 'openai'],

  parseHeaders(rawHeaders, providerId, now) {
    const headers = lowercaseHeaders(rawHeaders)
    const windows: SubscriptionLimitWindow[] = []

    const primary = buildCodexWindow({
      id: 'primary',
      fallbackLabel: '5h limit',
      usedPercentRaw: headers['x-codex-primary-used-percent'],
      windowSecondsRaw: headers['x-codex-primary-window-seconds'],
      windowMinutesRaw: headers['x-codex-primary-window-minutes'],
      resetAtRaw: headers['x-codex-primary-reset-at'],
      resetAfterSecondsRaw: headers['x-codex-primary-reset-after-seconds'],
      now
    })
    if (primary) windows.push(primary)

    const secondary = buildCodexWindow({
      id: 'secondary',
      fallbackLabel: 'Weekly limit',
      usedPercentRaw: headers['x-codex-secondary-used-percent'],
      windowSecondsRaw: headers['x-codex-secondary-window-seconds'],
      windowMinutesRaw: headers['x-codex-secondary-window-minutes'],
      resetAtRaw: headers['x-codex-secondary-reset-at'],
      resetAfterSecondsRaw: headers['x-codex-secondary-reset-after-seconds'],
      now
    })
    if (secondary) windows.push(secondary)

    if (windows.length === 0) return null

    const planLabel = normalizePlanLabel(headers['x-codex-plan-type'])
    const credits = parseCodexCreditsFromHeaders(headers)

    return {
      providerId,
      ...(planLabel ? { planLabel } : {}),
      windows,
      ...(credits ? { credits } : {}),
      source: 'headers',
      updatedAt: now
    }
  },

  parseStreamEvent(data, providerId, now) {
    if (!isRecord(data)) return null
    if (isRecord(data.rate_limits) || isRecord(data.rate_limit)) {
      return parseCodexRateLimitObject(data, providerId, 'stream', now, data.plan_type, data.credits)
    }
    if (isRecord(data.response) && (isRecord(data.response.rate_limits) || isRecord(data.response.rate_limit))) {
      return parseCodexRateLimitObject(
        data.response,
        providerId,
        'stream',
        now,
        data.response.plan_type,
        data.response.credits
      )
    }
    return null
  },

  canRefresh(providerId, isUsingOAuth) {
    return providerId === 'openai-codex' && isUsingOAuth
  },

  async fetchLive(ctx) {
    if (ctx.providerId !== 'openai-codex' || !ctx.isUsingOAuth || !ctx.accessToken) {
      return null
    }
    const accountId = decodeJwtAccountId(ctx.accessToken)
    if (!accountId) return null

    const response = await ctx.fetchImpl(OPENAI_CODEX_USAGE_URL, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${ctx.accessToken}`,
        'ChatGPT-Account-Id': accountId,
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS)
    })

    if (!response.ok) return null
    const body = (await response.json().catch(() => null)) as unknown
    if (!isRecord(body)) return null
    return parseCodexRateLimitObject(body, ctx.providerId, 'api', ctx.now, body.plan_type, body.credits)
  }
}

export const DEFAULT_SUBSCRIPTION_LIMIT_ADAPTERS: readonly SubscriptionLimitAdapter[] = [
  openAiSubscriptionAdapter
]

export class SubscriptionLimitsTracker {
  private readonly adaptersByProvider = new Map<string, SubscriptionLimitAdapter>()
  private readonly cache = new Map<string, ProviderSubscriptionLimits>()
  private readonly inFlight = new Map<string, Promise<ProviderSubscriptionLimits | null>>()
  private readonly epochs = new Map<string, number>()
  private globalEpoch = 0
  private readonly fetchImpl: typeof fetch
  private readonly cacheTtlMs: number
  private readonly now: () => number

  constructor(options: SubscriptionLimitsTrackerOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
    this.now = options.now ?? (() => Date.now())
    for (const adapter of options.adapters ?? DEFAULT_SUBSCRIPTION_LIMIT_ADAPTERS) {
      this.registerAdapter(adapter)
    }
  }

  registerAdapter(adapter: SubscriptionLimitAdapter): void {
    for (const providerId of adapter.providerIds) {
      this.adaptersByProvider.set(providerId, adapter)
    }
  }

  get(providerId: string): ProviderSubscriptionLimits | null {
    return this.cache.get(providerId) ?? null
  }

  canRefresh(providerId: string, isUsingOAuth: boolean): boolean {
    const adapter = this.adaptersByProvider.get(providerId)
    if (!adapter?.fetchLive) return false
    return adapter.canRefresh ? adapter.canRefresh(providerId, isUsingOAuth) : true
  }

  observeResponse(
    providerId: string | undefined,
    _status: number,
    headers: Record<string, string>
  ): ProviderSubscriptionLimits | null {
    if (!providerId) return null
    const adapter = this.adaptersByProvider.get(providerId)
    if (!adapter?.parseHeaders) return null
    const parsed = adapter.parseHeaders(lowercaseHeaders(headers), providerId, this.now())
    if (!parsed) return null
    this.cache.set(providerId, parsed)
    return parsed
  }

  observeStreamEvent(
    providerId: string | undefined,
    data: unknown
  ): ProviderSubscriptionLimits | null {
    if (!providerId) return null
    const adapter = this.adaptersByProvider.get(providerId)
    if (!adapter?.parseStreamEvent) return null
    const parsed = adapter.parseStreamEvent(data, providerId, this.now())
    if (!parsed) return null
    this.cache.set(providerId, parsed)
    return parsed
  }

  private isFresh(entry: ProviderSubscriptionLimits, now: number): boolean {
    if (now - entry.updatedAt >= this.cacheTtlMs) return false
    for (const w of entry.windows) {
      if (w.resetAt !== undefined && w.resetAt <= now) {
        return false
      }
    }
    return true
  }

  private getEpoch(providerId: string): number {
    return this.globalEpoch + (this.epochs.get(providerId) ?? 0)
  }

  async refresh(
    providerId: string,
    auth: {
      accessToken?: string | null
      getAccessToken?: () => Promise<string | null>
      isUsingOAuth: boolean
    },
    options?: {
      force?: boolean
      onFresh?: (limits: ProviderSubscriptionLimits) => void
    }
  ): Promise<ProviderSubscriptionLimits | null> {
    const adapter = this.adaptersByProvider.get(providerId)
    const cached = this.cache.get(providerId) ?? null
    if (!adapter?.fetchLive || (adapter.canRefresh && !adapter.canRefresh(providerId, auth.isUsingOAuth))) {
      return cached
    }

    const now = this.now()
    if (!options?.force && cached && this.isFresh(cached, now)) {
      return cached
    }

    const pending = this.inFlight.get(providerId)
    if (pending) return pending

    const startEpoch = this.getEpoch(providerId)
    const run = async (): Promise<ProviderSubscriptionLimits | null> => {
      const accessToken = auth.getAccessToken
        ? await auth.getAccessToken().catch(() => null)
        : (auth.accessToken ?? null)
      if (this.getEpoch(providerId) !== startEpoch) return null

      const fresh = await adapter.fetchLive!({
        providerId,
        accessToken,
        isUsingOAuth: auth.isUsingOAuth,
        fetchImpl: this.fetchImpl,
        now
      })
      if (this.getEpoch(providerId) !== startEpoch) return null

      if (fresh) {
        this.cache.set(providerId, fresh)
        options?.onFresh?.(fresh)
        return fresh
      }
      return this.cache.get(providerId) ?? null
    }

    const request = run()
      .catch(() => (this.getEpoch(providerId) === startEpoch ? (this.cache.get(providerId) ?? null) : null))
      .finally(() => {
        if (this.inFlight.get(providerId) === request) {
          this.inFlight.delete(providerId)
        }
      })

    this.inFlight.set(providerId, request)
    return request
  }

  clear(providerId?: string): void {
    if (providerId) {
      this.epochs.set(providerId, (this.epochs.get(providerId) ?? 0) + 1)
      this.cache.delete(providerId)
      this.inFlight.delete(providerId)
    } else {
      this.globalEpoch += 1
      this.cache.clear()
      this.inFlight.clear()
    }
  }
}

/**
 * Hidden inline Pi extension that passively observes provider HTTP responses and
 * stream events to capture subscription rate-limit snapshots with zero extra requests.
 */
export function createSubscriptionLimitsObserverExtension(
  tracker: SubscriptionLimitsTracker,
  onUpdated?: (limits: ProviderSubscriptionLimits) => void
): InlineExtension {
  return {
    name: 'subscription-limits',
    hidden: true,
    factory: (pi: ExtensionAPI) => {
      pi.on('after_provider_response', (event, ctx) => {
        const providerId = ctx.model?.provider
        const updated = tracker.observeResponse(providerId, event.status, event.headers)
        if (updated) onUpdated?.(updated)
      })
      pi.on('provider_stream_event', (event) => {
        const updated = tracker.observeStreamEvent(event.provider, event.data)
        if (updated) onUpdated?.(updated)
      })
    }
  }
}
