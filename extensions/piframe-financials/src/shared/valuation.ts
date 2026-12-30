/**
 * Market quote parsers & portfolio valuation engine with strict guardrails:
 * - Yahoo Finance chart parser (completed daily bar 15-min guard, split detection,
 *   identity/currency validation, 7-day staleness limit)
 * - CoinGecko explicit token ID parser (2-hour freshness limit)
 * - ECB XML daily FX parser (7-day freshness limit, EUR-pivoted cross-rates)
 * - Missing/invalid/split-flagged valuations remain `null`, never `0`.
 */

import { daysBetweenIso, isValidIsoDate, roundMoney } from './money'
import type {
  CashSnapshot,
  EquityPriceSource,
  ExportedCashBalance,
  LatestQuotesFile,
  MergedHolding,
  ParsedQuote,
  RecordedCashRow,
  SplitEventRecord,
  ValuationSnapshot,
  ValuedHoldingRow
} from './types'

function assertPositiveFinite(value: unknown, label: string): number {
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(`Invalid nonpositive/nonfinite ${label}`)
  }
  return num
}

function isoDateInTimeZone(epochSeconds: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date(epochSeconds * 1000))
  const year = parts.find((p) => p.type === 'year')?.value ?? '1970'
  const month = parts.find((p) => p.type === 'month')?.value ?? '01'
  const day = parts.find((p) => p.type === 'day')?.value ?? '01'
  return `${year}-${month}-${day}`
}

export function parseYahooChartQuote(
  payload: unknown,
  spec: EquityPriceSource,
  mode: 'close' | 'latest',
  now: Date,
  sourceUrl = ''
): ParsedQuote {
  const root = payload as {
    chart?: {
      result?: Array<{
        meta?: {
          symbol?: string
          currency?: string
          exchangeTimezoneName?: string
          regularMarketPrice?: number
          regularMarketTime?: number
          currentTradingPeriod?: { regular?: { end?: number } }
        }
        timestamp?: number[]
        indicators?: { quote?: Array<{ close?: Array<number | null> }> }
        events?: { splits?: Record<string, SplitEventRecord> }
      }>
    }
  }

  const result = root?.chart?.result?.[0]
  const meta = result?.meta
  if (!result || !meta) {
    throw new Error(`Missing chart result for ${spec.symbol}`)
  }
  if (meta.symbol !== spec.symbol || meta.currency !== spec.currency) {
    throw new Error(
      `Quote identity/currency mismatch for ${spec.symbol}: got ${meta.symbol}/${meta.currency}`
    )
  }

  const tz = meta.exchangeTimezoneName || 'UTC'
  const nowSec = now.getTime() / 1000
  let price: number
  let stamp: number
  let quoteKind: string

  if (mode === 'latest') {
    price = assertPositiveFinite(meta.regularMarketPrice, 'regularMarketPrice')
    stamp = assertPositiveFinite(meta.regularMarketTime, 'regularMarketTime')
    quoteKind = 'Latest regular-session quote'
  } else {
    const regularEnd = meta.currentTradingPeriod?.regular?.end
    const sessionDate =
      typeof regularEnd === 'number' ? isoDateInTimeZone(regularEnd, tz) : isoDateInTimeZone(nowSec, tz)
    const timestamps = result.timestamp ?? []
    const closes = result.indicators?.quote?.[0]?.close ?? []
    const candidates: Array<{ t: number; p: number }> = []
    for (let i = 0; i < Math.min(timestamps.length, closes.length); i++) {
      const t = timestamps[i]
      const p = closes[i]
      if (p === null || p === undefined || !Number.isFinite(p) || p <= 0) continue
      const barDate = isoDateInTimeZone(t, tz)
      const sessionCompleted =
        barDate < sessionDate || (typeof regularEnd === 'number' && nowSec >= regularEnd + 900)
      if (sessionCompleted) {
        candidates.push({ t, p })
      }
    }
    if (candidates.length === 0) {
      throw new Error(`No completed daily close bar available for ${spec.symbol}`)
    }
    const chosen = candidates[candidates.length - 1]
    stamp = chosen.t
    price = assertPositiveFinite(chosen.p, 'close price')
    quoteKind = 'Last completed daily close (bar date; not exact closing time)'
  }

  if (stamp > nowSec + 300) {
    throw new Error(`Future quote timestamp for ${spec.symbol}`)
  }
  const ageDays = (nowSec - stamp) / 86_400
  if (ageDays > 7) {
    throw new Error(`Equity quote older than seven days (${ageDays.toFixed(1)}d)`)
  }

  const splitsObj = result.events?.splits ?? {}
  const splits = Object.values(splitsObj).filter(
    (s): s is SplitEventRecord => typeof s === 'object' && s !== null && typeof s.date === 'number'
  )

  return {
    price,
    currency: meta.currency,
    quoteAt: new Date(stamp * 1000).toISOString(),
    quoteKind,
    marketDate: isoDateInTimeZone(stamp, tz),
    sourceUrl,
    sourceName: 'Yahoo Finance',
    ageDays: Math.round(ageDays * 1000) / 1000,
    splits
  }
}

export function parseCoinGeckoQuotes(
  payload: unknown,
  cryptoMap: Record<string, string>,
  now: Date,
  sourceUrl = ''
): { quotes: Record<string, ParsedQuote>; errors: Record<string, string> } {
  const quotes: Record<string, ParsedQuote> = {}
  const errors: Record<string, string> = {}
  const raw = (payload ?? {}) as Record<string, { eur?: number; last_updated_at?: number }>
  const nowSec = now.getTime() / 1000

  for (const [symbol, coinId] of Object.entries(cryptoMap)) {
    const entry = raw[coinId]
    if (!entry || typeof entry !== 'object') {
      errors[symbol] = `CoinGecko response missing coin ID "${coinId}"`
      continue
    }
    const stamp = entry.last_updated_at
    if (typeof stamp !== 'number' || !Number.isFinite(stamp)) {
      errors[symbol] = 'Missing CoinGecko last_updated_at timestamp'
      continue
    }
    const ageSec = nowSec - stamp
    if (ageSec < -300 || ageSec > 7200) {
      errors[symbol] = 'Crypto quote older than two hours or future timestamp'
      continue
    }
    try {
      const price = assertPositiveFinite(entry.eur, `crypto price for ${symbol}`)
      const iso = new Date(stamp * 1000).toISOString()
      quotes[symbol] = {
        price,
        currency: 'EUR',
        quoteAt: iso,
        quoteKind: '24/7 spot snapshot',
        marketDate: iso.slice(0, 10),
        sourceUrl,
        sourceName: 'CoinGecko',
        coinId,
        splits: []
      }
    } catch (err) {
      errors[symbol] = err instanceof Error ? err.message : String(err)
    }
  }

  return { quotes, errors }
}

export function parseEcbDailyXml(
  xml: string,
  now: Date
): { fxDate: string; unitsPerEur: Record<string, number> } {
  const timeMatch = /time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)
  if (!timeMatch) {
    throw new Error('ECB XML missing reference date')
  }
  const fxDate = timeMatch[1]
  const fxUtc = Date.parse(`${fxDate}T00:00:00Z`)
  const nowUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  const ageDays = Math.round((nowUtc - fxUtc) / 86_400_000)
  if (ageDays < 0 || ageDays > 7) {
    throw new Error(`ECB reference date ${fxDate} outside seven-day window`)
  }

  const unitsPerEur: Record<string, number> = { EUR: 1.0 }
  const cubeRe = /currency=['"]([A-Z]{3})['"]\s+rate=['"]([0-9.]+)['"]/g
  let m: RegExpExecArray | null
  while ((m = cubeRe.exec(xml)) !== null) {
    unitsPerEur[m[1]] = assertPositiveFinite(m[2], `ECB rate ${m[1]}`)
  }

  return { fxDate, unitsPerEur }
}

/**
 * Converts `amount` from `fromCurrency` into `baseCurrency` using ECB
 * units-per-EUR rates (`rate(from -> base) = unitsPerEur[base] / unitsPerEur[from]`).
 * Returns `null` if either currency lacks a valid positive ECB rate.
 */
export function convertViaEcb(
  amount: number,
  fromCurrency: string,
  baseCurrency: string,
  unitsPerEur: Record<string, number>
): number | null {
  const from = fromCurrency.trim().toUpperCase()
  const base = baseCurrency.trim().toUpperCase()
  if (from === base) return amount
  const fromPerEur = unitsPerEur[from]
  const basePerEur = unitsPerEur[base]
  if (!fromPerEur || fromPerEur <= 0 || !basePerEur || basePerEur <= 0) {
    return null
  }
  return (amount / fromPerEur) * basePerEur
}

export function isFxDateFresh(fxDate: string | null | undefined, todayIso?: string): boolean {
  if (!todayIso) return true
  if (!fxDate || !isValidIsoDate(fxDate) || !isValidIsoDate(todayIso)) return false
  const age = daysBetweenIso(fxDate, todayIso)
  return age >= 0 && age <= 7
}

export function valuePortfolio(input: {
  holdings: MergedHolding[]
  cashBalances: ExportedCashBalance[]
  cashSnapshots: CashSnapshot[]
  quotesFile: LatestQuotesFile | null
  baseCurrency: string
  todayIso?: string
}): ValuationSnapshot {
  const { holdings, cashBalances, cashSnapshots, quotesFile, baseCurrency, todayIso } = input
  const fxFresh = quotesFile ? isFxDateFresh(quotesFile.fxDate, todayIso) : false
  const fxMap = quotesFile && fxFresh ? quotesFile.fxUnitsPerEur : { EUR: 1.0 }
  const warnings: string[] = []
  if (quotesFile?.errors?.FX) {
    warnings.push(`FX error: ${quotesFile.errors.FX}`)
  } else if (quotesFile && todayIso && !fxFresh && quotesFile.fxDate) {
    warnings.push(`Cached ECB FX (${quotesFile.fxDate}) is older than 7 days — refresh quotes to re-value foreign currencies.`)
  }

  const valuedHoldings: ValuedHoldingRow[] = []
  let pricedSum = 0
  let pricedCount = 0

  for (const h of holdings) {
    const q = quotesFile?.quotes?.[h.instrument]
    const feedErr = quotesFile?.errors?.[h.instrument]
    const row: ValuedHoldingRow = {
      account: h.account,
      instrument: h.instrument,
      assetClass: h.assetClass,
      units: h.units,
      basis: h.basis,
      unitsAsOf: h.unitsAsOf,
      price: null,
      currency: null,
      basePerUnitCurrency: null,
      valueBase: null,
      costBasisBase: h.costBasisBase,
      quoteAt: '',
      quoteKind: '',
      sourceUrl: '',
      status: feedErr || (quotesFile ? 'Quote unavailable' : 'No quotes fetched yet'),
      hasWarning: true
    }

    if (h.staleSnapshotWarning) {
      warnings.push(`${h.account} ${h.instrument}: ${h.staleSnapshotWarning}`)
    }

    if (q) {
      row.price = q.price
      row.currency = q.currency
      row.quoteAt = q.quoteAt
      row.quoteKind = q.quoteKind
      row.sourceUrl = q.sourceUrl

      // Check for corporate stock splits strictly after splitCheckAfter
      const splitAfter = (q.splits ?? []).find((s) => {
        const splitDate = new Date(s.date * 1000).toISOString().slice(0, 10)
        return Boolean(h.splitCheckAfter) && splitDate > h.splitCheckAfter
      })

      if (splitAfter) {
        const splitDate = new Date(splitAfter.date * 1000).toISOString().slice(0, 10)
        row.status = `Valuation withheld: stock split on ${splitDate} (${splitAfter.splitRatio ?? `${splitAfter.numerator}:${splitAfter.denominator}`}) after quantity basis ${h.splitCheckAfter}`
        row.hasWarning = true
        warnings.push(`${h.account} ${h.instrument}: ${row.status}`)
      } else {
        const unitFx = convertViaEcb(1, q.currency, baseCurrency, fxMap)
        if (unitFx === null) {
          row.status = `FX unavailable for ${q.currency} -> ${baseCurrency}`
          row.hasWarning = true
          warnings.push(`${h.account} ${h.instrument}: ${row.status}`)
        } else {
          row.basePerUnitCurrency = unitFx
          row.valueBase = roundMoney(h.units * q.price * unitFx)
          pricedSum += row.valueBase
          pricedCount += 1
          const notes = [
            h.basis === 'confirmed' ? 'Priced; user confirmed' : 'Priced; inferred from exports'
          ]
          if (h.staleSnapshotWarning) notes.push(h.staleSnapshotWarning)
          row.status = notes.join('; ')
          row.hasWarning = Boolean(h.staleSnapshotWarning)
        }
      }
    }

    valuedHoldings.push(row)
  }

  // Merge cash: latest exported cash balance + confirmed snapshots (confirmed wins when newer or same date)
  const cashByAccount = new Map<string, RecordedCashRow>()
  for (const exp of cashBalances) {
    const baseVal =
      exp.balance === 0
        ? 0
        : convertViaEcb(exp.balance, exp.currency, baseCurrency, fxMap)
    cashByAccount.set(exp.account, {
      account: exp.account,
      asOf: exp.asOf,
      currency: exp.currency,
      nativeBalance: exp.balance,
      baseBalance: baseVal !== null ? roundMoney(baseVal) : null,
      source: exp.note || exp.sourceFile,
      basis: 'exported',
      fxWarning: baseVal === null ? `FX unavailable for ${exp.currency} -> ${baseCurrency}` : null
    })
  }

  const sortedCashSnaps = [...cashSnapshots].sort((a, b) => a.asOf.localeCompare(b.asOf))
  for (const snap of sortedCashSnaps) {
    const existing = cashByAccount.get(snap.account)
    if (existing && existing.asOf > snap.asOf) continue
    const baseVal =
      snap.balance === 0
        ? 0
        : convertViaEcb(snap.balance, snap.currency, baseCurrency, fxMap)
    cashByAccount.set(snap.account, {
      account: snap.account,
      asOf: snap.asOf,
      currency: snap.currency,
      nativeBalance: snap.balance,
      baseBalance: baseVal !== null ? roundMoney(baseVal) : null,
      source: snap.source || 'User confirmation',
      basis: 'confirmed',
      fxWarning: baseVal === null ? `FX unavailable for ${snap.currency} -> ${baseCurrency}` : null
    })
  }

  const cashRows = Array.from(cashByAccount.values()).sort((a, b) =>
    a.account.localeCompare(b.account)
  )
  const cashHasMissingFx = cashRows.some((c) => c.baseBalance === null)
  for (const c of cashRows) {
    if (c.fxWarning) warnings.push(`Cash ${c.account}: ${c.fxWarning}`)
  }

  const recordedCashBase =
    cashRows.length === 0 || cashHasMissingFx
      ? null
      : roundMoney(cashRows.reduce((acc, c) => acc + (c.baseBalance ?? 0), 0))

  const holdingsValuedBase = pricedCount > 0 ? roundMoney(pricedSum) : holdings.length === 0 ? 0 : null
  const statusSummary = !quotesFile
    ? 'No market quotes fetched yet (click Refresh to fetch live prices).'
    : warnings.length === 0 && pricedCount === holdings.length
      ? `All ${pricedCount} configured holdings priced.`
      : `${pricedCount} / ${holdings.length} holdings priced · ${warnings.length} warning(s).`

  return {
    retrievedAt: quotesFile?.retrievedAt ?? null,
    mode: quotesFile?.mode ?? null,
    baseCurrency,
    holdingsValuedBase,
    pricedCount,
    totalHoldingsCount: holdings.length,
    recordedCashBase,
    cashHasMissingFx,
    fxDate: quotesFile?.fxDate ?? null,
    fxUnitsPerEur: fxMap,
    holdings: valuedHoldings,
    cash: cashRows,
    warnings,
    statusSummary
  }
}
