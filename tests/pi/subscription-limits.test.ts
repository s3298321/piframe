import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PiframeExtensionManager } from '../../src/main/extensions'
import { PiAuthManager, PiSdkService } from '../../src/main/pi'
import {
  decodeJwtAccountId,
  formatWindowLabel,
  openAiSubscriptionAdapter,
  SubscriptionLimitsTracker,
  type SubscriptionLimitAdapter
} from '../../src/main/pi/subscription-limits'
import { ProjectManager } from '../../src/main/project'

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.signature`
}

describe('subscription limits — OpenAI adapter & extensible tracker', () => {
  it('formats standard and custom window durations cleanly', () => {
    expect(formatWindowLabel(18000)).toBe('5h limit')
    expect(formatWindowLabel(604800)).toBe('Weekly limit')
    expect(formatWindowLabel(2592000)).toBe('Monthly limit')
    expect(formatWindowLabel(86400)).toBe('Daily limit')
    expect(formatWindowLabel(7200)).toBe('2h limit')
    expect(formatWindowLabel(undefined, 'Primary limit')).toBe('Primary limit')
  })

  it('decodes chatgpt_account_id from base64url JWT payloads and rejects malformed tokens', () => {
    const token = makeFakeJwt({
      'https://api.openai.com/auth': { chatgpt_account_id: 'acct_abc123' }
    })
    expect(decodeJwtAccountId(token)).toBe('acct_abc123')
    expect(decodeJwtAccountId('not-a-jwt')).toBeNull()
    expect(decodeJwtAccountId(makeFakeJwt({ sub: 'user-1' }))).toBeNull()
  })

  it('parses mixed-case OpenAI x-codex headers, clamps percentages, and normalizes timestamps', () => {
    const now = 1_750_000_000_000
    const parsed = openAiSubscriptionAdapter.parseHeaders!(
      {
        'X-Codex-Primary-Used-Percent': '42.4',
        'X-Codex-Primary-Window-Minutes': '300',
        'X-Codex-Primary-Reset-After-Seconds': '3600',
        'x-codex-secondary-used-percent': '140',
        'x-codex-secondary-window-minutes': '10080',
        'x-codex-secondary-reset-at': '1750500000',
        'X-Codex-Plan-Type': 'plus',
        'x-codex-credits-has-credits': 'true',
        'x-codex-credits-balance': '$12.50'
      },
      'openai-codex',
      now
    )

    expect(parsed).not.toBeNull()
    expect(parsed!.providerId).toBe('openai-codex')
    expect(parsed!.planLabel).toBe('Plus')
    expect(parsed!.source).toBe('headers')
    expect(parsed!.updatedAt).toBe(now)
    expect(parsed!.windows).toEqual([
      {
        id: 'primary',
        label: '5h limit',
        usedPercent: 42,
        windowSeconds: 18000,
        resetAt: now + 3_600_000,
        status: 'ok'
      },
      {
        id: 'secondary',
        label: 'Weekly limit',
        usedPercent: 100,
        windowSeconds: 604800,
        resetAt: 1_750_500_000_000,
        status: 'exceeded'
      }
    ])
    expect(parsed!.credits).toEqual({
      hasCredits: true,
      balance: '$12.50'
    })

    // Clamps negative values, ignores malformed headers, and does not let "0" fall through to Date.parse.
    const clamped = openAiSubscriptionAdapter.parseHeaders!(
      {
        'x-codex-primary-used-percent': '-10',
        'x-codex-primary-reset-at': '0',
        'x-codex-primary-reset-after-seconds': '900',
        'x-codex-secondary-used-percent': 'not-a-number'
      },
      'openai-codex',
      now
    )
    expect(clamped?.windows).toEqual([
      {
        id: 'primary',
        label: '5h limit',
        usedPercent: 0,
        resetAt: now + 900_000,
        status: 'ok'
      }
    ])

    // Returns null when no limit headers are present.
    expect(
      openAiSubscriptionAdapter.parseHeaders!({ 'content-type': 'text/event-stream' }, 'openai', now)
    ).toBeNull()
  })

  it('parses OpenAI stream events containing rate_limits and ignores unrelated events', () => {
    const now = 1_750_000_000_000
    expect(
      openAiSubscriptionAdapter.parseStreamEvent!(
        { type: 'response.output_text.delta', delta: 'hello' },
        'openai-codex',
        now
      )
    ).toBeNull()

    const parsed = openAiSubscriptionAdapter.parseStreamEvent!(
      {
        type: 'codex.rate_limits',
        rate_limits: {
          plan_type: 'pro',
          primary: {
            used_percent: 84,
            window_minutes: 300,
            resets_at: 1_750_010_000
          },
          secondary: {
            used_percent: 15,
            window_minutes: 10080,
            resets_at: 1_750_500_000
          }
        }
      },
      'openai-codex',
      now
    )

    expect(parsed).not.toBeNull()
    expect(parsed!.source).toBe('stream')
    expect(parsed!.planLabel).toBe('Pro')
    expect(parsed!.windows).toEqual([
      {
        id: 'primary',
        label: '5h limit',
        usedPercent: 84,
        windowSeconds: 18000,
        resetAt: 1_750_010_000_000,
        status: 'warning'
      },
      {
        id: 'secondary',
        label: 'Weekly limit',
        usedPercent: 15,
        windowSeconds: 604800,
        resetAt: 1_750_500_000_000,
        status: 'ok'
      }
    ])
  })

  it('fetches OpenAI Codex wham/usage on demand, respects TTL & expired resets, deduplicates, and fails safely', async () => {
    let now = 1_750_000_000_000
    const token = makeFakeJwt({
      'https://api.openai.com/auth': { chatgpt_account_id: 'acct_secret_99' }
    })

    let resolveFetch: ((res: Response) => void) | null = null
    const fetchImpl = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve
        })
    ) as unknown as typeof fetch

    const tracker = new SubscriptionLimitsTracker({
      fetchImpl,
      now: () => now
    })

    expect(tracker.canRefresh('openai-codex', true)).toBe(true)
    expect(tracker.canRefresh('openai-codex', false)).toBe(false)
    expect(tracker.canRefresh('openai', true)).toBe(false)

    // Concurrent refreshes coalesce into one fetch call.
    const p1 = tracker.refresh('openai-codex', { accessToken: token, isUsingOAuth: true })
    const p2 = tracker.refresh('openai-codex', { accessToken: token, isUsingOAuth: true })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!
    expect(url).toBe('https://chatgpt.com/backend-api/wham/usage')
    expect((init as RequestInit).headers).toMatchObject({
      Authorization: `Bearer ${token}`,
      'ChatGPT-Account-Id': 'acct_secret_99'
    })

    resolveFetch!(
      new Response(
        JSON.stringify({
          plan_type: 'plus',
          rate_limit: {
            primary_window: {
              used_percent: 33,
              limit_window_seconds: 18000,
              reset_at: Math.floor((now + 120_000) / 1000)
            },
            secondary_window: {
              used_percent: 12,
              limit_window_seconds: 604800,
              reset_at: Math.floor((now + 500_000_000) / 1000)
            }
          },
          credits: {
            has_credits: false,
            unlimited: false
          }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    )

    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1).toEqual(r2)
    expect(r1!.planLabel).toBe('Plus')
    expect(r1!.windows[0]).toMatchObject({ label: '5h limit', usedPercent: 33 })
    // Security: tokens and account IDs must never appear in the normalized payload.
    const serialized = JSON.stringify(r1)
    expect(serialized).not.toContain(token)
    expect(serialized).not.toContain('acct_secret_99')

    // Within 60s TTL (and resetAt in future), non-forced refresh returns cached result without calling fetch.
    now += 30_000
    const cached = await tracker.refresh('openai-codex', { accessToken: token, isUsingOAuth: true })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(cached).toEqual(r1)

    // After primary window resetAt passes, snapshot is treated as stale even within TTL if expired, and refreshes.
    // On HTTP 500, previous cached snapshot is preserved rather than throwing or wiping data.
    now += 150_000
    ;(fetchImpl as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response('upstream error', { status: 500 })
    )
    const fallback = await tracker.refresh('openai-codex', { accessToken: token, isUsingOAuth: true })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(fallback).toEqual(r1)

    // clear(providerId) removes only that provider's cache.
    tracker.clear('openai-codex')
    expect(tracker.get('openai-codex')).toBeNull()
  })

  it('invalidates in-flight refreshes on clear() and only resolves access tokens lazily on cache misses', async () => {
    let now = 1_750_000_000_000
    const token = makeFakeJwt({
      'https://api.openai.com/auth': { chatgpt_account_id: 'acct_race_1' }
    })

    let resolveFirstFetch: ((res: Response) => void) | null = null
    const fetchImpl = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveFirstFetch = resolve
          })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            plan_type: 'pro',
            rate_limit: {
              primary_window: {
                used_percent: 9,
                limit_window_seconds: 18000,
                reset_at: Math.floor((now + 3_600_000) / 1000)
              }
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      ) as unknown as typeof fetch

    const getAccessToken = vi.fn(async () => token)
    const tracker = new SubscriptionLimitsTracker({
      fetchImpl,
      now: () => now
    })

    // Start refresh #1 and wait until fetch is in flight; before it settles, user logs out (clear).
    const inflight1 = tracker.refresh('openai-codex', { isUsingOAuth: true, getAccessToken })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(resolveFirstFetch).not.toBeNull()
    tracker.clear('openai-codex')

    // Even when refresh #1 resolves with stale data, it must NOT repopulate cache.
    resolveFirstFetch!(
      new Response(
        JSON.stringify({
          plan_type: 'plus',
          rate_limit: {
            primary_window: {
              used_percent: 99,
              limit_window_seconds: 18000,
              reset_at: Math.floor((now + 3_600_000) / 1000)
            }
          }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    )
    const staleResult = await inflight1
    expect(staleResult).toBeNull()
    expect(tracker.get('openai-codex')).toBeNull()

    // New login refresh #2 fetches fresh Pro data.
    const fresh = await tracker.refresh('openai-codex', { isUsingOAuth: true, getAccessToken })
    expect(fresh?.planLabel).toBe('Pro')
    expect(fresh?.windows[0]?.usedPercent).toBe(9)
    expect(getAccessToken).toHaveBeenCalledTimes(2)

    // Subsequent non-forced refresh within TTL must NOT invoke getAccessToken at all.
    now += 10_000
    const cached = await tracker.refresh('openai-codex', { isUsingOAuth: true, getAccessToken })
    expect(cached).toEqual(fresh)
    expect(getAccessToken).toHaveBeenCalledTimes(2)
  })

  it('supports registering additional provider adapters without modifying tracker internals', () => {
    const customAdapter: SubscriptionLimitAdapter = {
      providerIds: ['anthropic'],
      parseHeaders(headers, providerId, now) {
        const u = Number(headers['anthropic-ratelimit-unified-5h-utilization'])
        if (!Number.isFinite(u)) return null
        return {
          providerId,
          windows: [{ id: '5h', label: '5h limit', usedPercent: Math.round(u * 100), status: 'ok' }],
          source: 'headers',
          updatedAt: now
        }
      }
    }

    const tracker = new SubscriptionLimitsTracker({
      adapters: [openAiSubscriptionAdapter, customAdapter],
      now: () => 2000
    })

    const observed = tracker.observeResponse('anthropic', 200, {
      'Anthropic-Ratelimit-Unified-5h-Utilization': '0.57'
    })
    expect(observed?.windows[0]).toMatchObject({ label: '5h limit', usedPercent: 57 })
    expect(tracker.get('anthropic')?.windows[0]?.usedPercent).toBe(57)
    expect(tracker.get('openai-codex')).toBeNull()
  })
})

describe('PiSdkService subscription limits integration', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('wires hidden observer without inflating loadedExtensionCount, refreshes openai-codex limits, and clears on logout', async () => {
    const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'piframe-sub-limits-')))
    tempDirs.push(root)
    const userDataDir = path.join(root, 'userData')
    const projectDir = path.join(root, 'project')
    const agentDir = path.join(root, 'agent')
    mkdirSync(userDataDir, { recursive: true })
    mkdirSync(projectDir, { recursive: true })
    mkdirSync(agentDir, { recursive: true })
    const vm = new ProjectManager({ piframeHomeDir: userDataDir })
    vm.open(projectDir)

    const token = makeFakeJwt({
      'https://api.openai.com/auth': { chatgpt_account_id: 'acct_live_42' }
    })

    const authManager = new PiAuthManager({ agentDir })
    // Seed a stored openai-codex OAuth credential (far-future expiry so no refresh network call).
    writeFileSync(
      authManager.paths.authPath,
      JSON.stringify({
        'openai-codex': {
          type: 'oauth',
          access: token,
          refresh: 'refresh-tok',
          expires: Date.now() + 3_600_000,
          accountId: 'acct_live_42'
        }
      }),
      { mode: 0o600 }
    )
    // Default model set to openai-codex in settings.json.
    writeFileSync(
      path.join(agentDir, 'settings.json'),
      JSON.stringify({ defaultProvider: 'openai-codex', defaultModel: 'gpt-5.1-codex' })
    )

    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          plan_type: 'plus',
          rate_limit: {
            primary_window: {
              used_percent: 48,
              limit_window_seconds: 18000,
              reset_at: Math.floor((Date.now() + 7_200_000) / 1000)
            },
            secondary_window: {
              used_percent: 21,
              limit_window_seconds: 604800,
              reset_at: Math.floor((Date.now() + 400_000_000) / 1000)
            }
          }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    ) as unknown as typeof fetch

    const extensionManager = new PiframeExtensionManager()
    const service = new PiSdkService(vm, {
      authManager,
      extensionManager,
      agentDir,
      fetchImpl
    })

    try {
      const env = await service.getEnvironment()
      // Hidden subscription-limits observer must not inflate user-facing loadedExtensionCount.
      expect(env.loadedExtensionCount).toBe(0)

      const initialLive = await service.getLiveState()
      expect(initialLive?.model?.provider).toBe('openai-codex')
      expect(initialLive?.canRefreshSubscriptionLimits).toBe(true)
      expect(initialLive?.subscriptionLimits).toBeNull()

      const refreshed = await service.refreshSubscriptionLimits('openai-codex', true)
      expect(refreshed).not.toBeNull()
      expect(refreshed!.planLabel).toBe('Plus')
      expect(refreshed!.windows).toHaveLength(2)
      expect(refreshed!.windows[0]).toMatchObject({ label: '5h limit', usedPercent: 48 })
      expect(JSON.stringify(refreshed)).not.toContain(token)

      const updatedLive = await service.getLiveState()
      expect(updatedLive?.subscriptionLimits?.windows[0]?.usedPercent).toBe(48)

      service.clearSubscriptionLimits('openai-codex')
      const clearedLive = await service.getLiveState()
      expect(clearedLive?.subscriptionLimits).toBeNull()
    } finally {
      await service.dispose()
      await extensionManager.dispose()
      await authManager.dispose()
      vm.close()
    }
  })
})
