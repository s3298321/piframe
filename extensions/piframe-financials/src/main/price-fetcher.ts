/**
 * On-demand public market quote fetcher (Yahoo Finance, CoinGecko, ECB FX)
 * using Node 22 built-in `fetch` with injectable `httpGet` for 100% offline tests.
 */

import {
  parseCoinGeckoQuotes,
  parseEcbDailyXml,
  parseYahooChartQuote
} from '../shared/valuation'
import type { LatestQuotesFile, ParsedQuote, PriceSourcesConfig } from '../shared/types'

export type HttpGetFn = (url: string) => Promise<string>

async function defaultHttpGet(url: string): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20_000)
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'PiframeFinancials/1.0' }
    })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${url}`)
    }
    return await res.text()
  } finally {
    clearTimeout(timer)
  }
}

export async function fetchLiveQuotes(
  config: PriceSourcesConfig,
  mode: 'close' | 'latest',
  now: Date = new Date(),
  httpGet: HttpGetFn = defaultHttpGet
): Promise<LatestQuotesFile> {
  const quotes: Record<string, ParsedQuote> = {}
  const errors: Record<string, string> = {}
  const nowEpoch = Math.floor(now.getTime() / 1000)

  // 1. Fetch equities (Yahoo Finance chart endpoint, period1 from 2024-01-01 to catch splits)
  const equityEntries = Object.entries(config.equities)
  await Promise.all(
    equityEntries.map(async ([name, spec]) => {
      const base = config.equityFeed.endsWith('/') ? config.equityFeed : `${config.equityFeed}/`
      const url = `${base}${encodeURIComponent(spec.symbol)}?period1=1704067200&period2=${nowEpoch}&interval=1d&events=splits`
      try {
        const body = await httpGet(url)
        const parsed = JSON.parse(body) as unknown
        quotes[name] = parseYahooChartQuote(parsed, spec, mode, now, url)
      } catch (err) {
        errors[name] = err instanceof Error ? err.message : String(err)
      }
    })
  )

  // 2. Fetch crypto (CoinGecko simple price using explicit token IDs)
  const cryptoEntries = Object.entries(config.crypto)
  if (cryptoEntries.length > 0) {
    const ids = cryptoEntries.map(([, coinId]) => coinId).join(',')
    const params = new URLSearchParams({
      ids,
      vs_currencies: 'eur',
      include_last_updated_at: 'true'
    })
    const url = `${config.cryptoFeed}?${params.toString()}`
    try {
      const body = await httpGet(url)
      const parsed = JSON.parse(body) as unknown
      const cg = parseCoinGeckoQuotes(parsed, config.crypto, now, url)
      Object.assign(quotes, cg.quotes)
      Object.assign(errors, cg.errors)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      for (const [symbol] of cryptoEntries) {
        errors[symbol] = msg
      }
    }
  }

  // 3. Fetch ECB daily reference FX XML
  let fxUnitsPerEur: Record<string, number> = { EUR: 1.0 }
  let fxDate: string | null = null
  try {
    const xml = await httpGet(config.fxFeed)
    const fx = parseEcbDailyXml(xml, now)
    fxUnitsPerEur = fx.unitsPerEur
    fxDate = fx.fxDate
  } catch (err) {
    errors.FX = err instanceof Error ? err.message : String(err)
  }

  return {
    retrievedAt: now.toISOString(),
    mode,
    quotes,
    errors,
    fxUnitsPerEur,
    fxDate,
    fxSource: config.fxFeed
  }
}
