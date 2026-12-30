import { describe, expect, it } from 'vitest'
import {
  buildCfdSignReversalAudit,
  buildInvestmentControlChecks,
  mergeHoldings,
  reconcileCfdSupplement,
  reconstructPositions
} from '../src/shared/portfolio'
import {
  convertViaEcb,
  parseCoinGeckoQuotes,
  parseEcbDailyXml,
  parseYahooChartQuote,
  valuePortfolio
} from '../src/shared/valuation'
import { fetchLiveQuotes } from '../src/main/price-fetcher'
import {
  createDefaultPriceSources,
  type CfdClosedTrade,
  type CfdFee,
  type HoldingSnapshot,
  type InvestmentEvent
} from '../src/shared/types'

function makeEvent(partial: Partial<InvestmentEvent> & { eventId: string; date: string; assetClass: InvestmentEvent['assetClass']; event: InvestmentEvent['event']; instrument: string }): InvestmentEvent {
  return {
    symbol: partial.instrument.split(/\s+/).pop() || partial.instrument,
    quantityNano: '0',
    quantity: 0,
    grossBase: 0,
    soldCostBase: 0,
    gainBase: 0,
    feeBase: 0,
    taxBase: 0,
    netSaleResultBase: 0,
    acquisitionDate: '',
    sourceFile: 'rev.csv',
    sourceRow: 10,
    ...partial
  }
}

describe('portfolio holdings, CFD reconciliation & guarded live valuation', () => {
  it('reconstructs positions with nanounit precision, merges confirmed snapshots, and flags trades after snapshot', () => {
    const events: InvestmentEvent[] = [
      makeEvent({ eventId: 'e1', date: '2026-01-31', assetClass: 'Crypto', event: 'Acquisition', instrument: 'SOL', quantityNano: '198911700', quantity: 1.989117 }),
      makeEvent({ eventId: 'e2', date: '2026-02-04', assetClass: 'Crypto', event: 'Staking', instrument: 'SOL', quantityNano: '6318800', quantity: 0.063188 }),
      makeEvent({ eventId: 'e3', date: '2026-01-10', assetClass: 'Stocks', event: 'Acquisition', instrument: 'GOOGL', quantityNano: '100000000', quantity: 1 }),
      makeEvent({ eventId: 'e4', date: '2026-06-15', assetClass: 'Stocks', event: 'Acquisition', instrument: 'GOOGL', quantityNano: '100000000', quantity: 1 })
    ]

    const inferred = reconstructPositions(events)
    const sol = inferred.find((p) => p.instrument === 'SOL')!
    expect(sol.inferredUnits).toBeCloseTo(2.052305, 8)
    expect(sol.firstAcquisitionDate).toBe('2026-01-31')

    const snapshots: HoldingSnapshot[] = [
      { asOf: '2026-06-01', account: 'Revolut', instrument: 'GOOGL', units: 1, source: 'User confirmation' },
      { asOf: '2026-11-05', account: 'Boursorama', instrument: 'Airbus', units: 1, source: 'User confirmation' },
      { asOf: '2026-11-05', account: 'Revolut', instrument: 'SOL', units: 0, source: 'Closed confirmation' }
    ]

    const merged = mergeHoldings(inferred, events, snapshots, '2026-11-05')
    // Zero confirmed snapshot supersedes inferred SOL -> omitted from active non-zero holdings
    expect(merged.find((h) => h.instrument === 'SOL')).toBeUndefined()
    // Confirmed GOOGL dated 2026-06-01 stays at 1 unit (not 2) and warns about later 2026-06-15 trade
    const googl = merged.find((h) => h.instrument === 'GOOGL')!
    expect(googl.units).toBe(1)
    expect(googl.basis).toBe('confirmed')
    expect(googl.staleSnapshotWarning).toContain('2026-06-15')
    expect(merged.find((h) => h.instrument === 'Airbus')).toMatchObject({ account: 'Boursorama', units: 1 })
  })

  it('audits CFD sign reversals and reconciles dedicated CFD statement with long/short math and fees', () => {
    const events: InvestmentEvent[] = [
      makeEvent({
        eventId: 'cfd-short-1',
        date: '2026-02-09',
        acquisitionDate: '2026-02-09',
        assetClass: 'CFD',
        event: 'Sale',
        instrument: 'Gold XAU:CFD',
        symbol: 'XAU:CFD',
        quantityNano: '-100000000',
        quantity: -1,
        grossBase: 5324.31,
        soldCostBase: 5051.95,
        gainBase: -272.36,
        rawCloseValueUsd: 5324.31,
        rawOpenValueUsd: 5051.95,
        rawGrossPnlUsd: -272.36,
        sourceRow: 2307
      }),
      makeEvent({
        eventId: 'cfd-long-1',
        date: '2026-02-09',
        acquisitionDate: '2026-02-06',
        assetClass: 'CFD',
        event: 'Sale',
        instrument: 'AMD AMD:CFD',
        symbol: 'AMD:CFD',
        quantityNano: '-100000000',
        quantity: -1,
        grossBase: 210,
        soldCostBase: 187.1,
        gainBase: 22.9,
        rawCloseValueUsd: 210,
        rawOpenValueUsd: 187.1,
        rawGrossPnlUsd: 22.9,
        sourceRow: 2308
      })
    ]

    const audit = buildCfdSignReversalAudit(events)
    expect(audit.reversedCount).toBe(1)
    expect(audit.totalGapBase).toBeCloseTo(-544.72, 2)

    const trades: CfdClosedTrade[] = [
      {
        recordId: 't1',
        dateOpened: '2026-02-09',
        dateClosed: '2026-02-09',
        symbol: 'XAU:CFD',
        securityName: 'Gold',
        direction: 'Sell (Short)',
        quantity: 1,
        leverage: '1:20',
        openPrice: 5051.95,
        closePrice: 5324.31,
        openValueUsd: 5051.95,
        closeValueUsd: 5324.31,
        grossPnlUsd: -272.36,
        currency: 'USD',
        sourceFile: 'cfd.csv',
        sourceRow: 3
      },
      {
        recordId: 't2',
        dateOpened: '2026-02-06',
        dateClosed: '2026-02-09',
        symbol: 'AMD:CFD',
        securityName: 'AMD',
        direction: 'Buy (Long)',
        quantity: 1,
        leverage: '1:5',
        openPrice: 187.1,
        closePrice: 210,
        openValueUsd: 187.1,
        closeValueUsd: 210,
        grossPnlUsd: 22.9,
        currency: 'USD',
        sourceFile: 'cfd.csv',
        sourceRow: 4
      }
    ]
    const fees: CfdFee[] = [
      { recordId: 'f1', date: '2026-02-09', description: 'Trading fee', symbol: 'XAU:CFD', amountUsd: -10.5, currency: 'USD', sourceFile: 'cfd.csv', sourceRow: 10 },
      { recordId: 'f2', date: '2026-02-09', description: 'Overnight fee', symbol: '', amountUsd: -1.5, currency: 'USD', sourceFile: 'cfd.csv', sourceRow: 11 }
    ]

    const rec = reconcileCfdSupplement(events, trades, fees)
    expect(rec.hasDedicatedStatement).toBe(true)
    expect(rec.longTrades).toBe(1)
    expect(rec.shortTrades).toBe(1)
    expect(rec.matchedOriginalTrades).toBe(2)
    expect(rec.grossPnlUsd).toBeCloseTo(-249.46, 2)
    expect(rec.netPnlUsd).toBeCloseTo(-261.46, 2)
    expect(rec.netPnlBase).toBeNull()

    const ctrls = buildInvestmentControlChecks(events, [
      { assetClass: 'CFD', metric: 'Net realized result', sourceValueBase: 295.26, sourceFile: 'rev.csv', sourceRow: 50 }
    ])
    expect(ctrls[0].differenceBase).toBeCloseTo(-544.72, 2)
  })

  it('enforces FX direction, close-mode 15-min bar guard, split withholding, and staleness/currency checks offline', async () => {
    const now = new Date('2026-11-11T18:00:00Z')
    // ECB XML with Nov 11 rates
    const ecbXml = `<?xml version="1.0"?><gesmes:Envelope><Cube><Cube time="2026-11-11"><Cube currency="USD" rate="1.1127"/><Cube currency="CHF" rate="0.9234"/></Cube></Cube></gesmes:Envelope>`
    const fx = parseEcbDailyXml(ecbXml, now)
    expect(fx.fxDate).toBe('2026-11-11')
    // 100 USD -> EUR divides by 1.1127
    expect(convertViaEcb(100, 'USD', 'EUR', fx.unitsPerEur)).toBeCloseTo(100 / 1.1127, 6)
    // 100 CHF -> USD pivots through EUR: 100 * (1.1127 / 0.9234)
    expect(convertViaEcb(100, 'CHF', 'USD', fx.unitsPerEur)).toBeCloseTo((100 * 1.1127) / 0.9234, 6)

    // Yahoo close mode: current US session ends at 21:00 UTC (in progress at 18:00 UTC) -> MUST pick Nov 10 close, not Nov 11 bar!
    const nov10Epoch = Math.floor(new Date('2026-11-10T14:30:00Z').getTime() / 1000)
    const nov11Epoch = Math.floor(new Date('2026-11-11T14:30:00Z').getTime() / 1000)
    const regularEndEpoch = Math.floor(new Date('2026-11-11T21:00:00Z').getTime() / 1000)
    const yahooPayload = {
      chart: {
        result: [
          {
            meta: {
              symbol: 'GOOGL',
              currency: 'USD',
              exchangeTimezoneName: 'America/New_York',
              regularMarketPrice: 295.0,
              regularMarketTime: Math.floor(new Date('2026-11-11T17:55:00Z').getTime() / 1000),
              currentTradingPeriod: { regular: { end: regularEndEpoch } }
            },
            timestamp: [nov10Epoch, nov11Epoch],
            indicators: { quote: [{ close: [290.5, 295.0] }] },
            events: { splits: {} }
          }
        ]
      }
    }
    const qClose = parseYahooChartQuote(
      yahooPayload,
      { symbol: 'GOOGL', currency: 'USD' },
      'close',
      now
    )
    expect(qClose.price).toBe(290.5)
    expect(qClose.marketDate).toBe('2026-11-10')

    // Currency mismatch throws
    expect(() =>
      parseYahooChartQuote(yahooPayload, { symbol: 'GOOGL', currency: 'EUR' }, 'close', now)
    ).toThrow(/mismatch/i)

    // CoinGecko stale crypto (> 2h) flagged as error
    const cg = parseCoinGeckoQuotes(
      {
        solana: { eur: 76.6, last_updated_at: Math.floor(now.getTime() / 1000) - 60 },
        'the-open-network': { eur: 1.058, last_updated_at: Math.floor(now.getTime() / 1000) - 9000 }
      },
      { SOL: 'solana', TON: 'the-open-network' },
      now
    )
    expect(cg.quotes.SOL?.price).toBe(76.6)
    expect(cg.errors.TON).toContain('older than two hours')

    // Split after splitCheckAfter withholds valuation instead of returning 0
    const splitPayload = structuredClone(yahooPayload)
    ;(splitPayload.chart.result[0] as { events: unknown }).events = {
      splits: { s1: { date: nov10Epoch, numerator: 10, denominator: 1, splitRatio: '10:1' } }
    }
    const cfg = createDefaultPriceSources()
    cfg.equities = { GOOGL: { symbol: 'GOOGL', currency: 'USD' } }
    cfg.crypto = { SOL: 'solana' }

    const quotesFile = await fetchLiveQuotes(cfg, 'close', now, async (url) => {
      if (url.includes('yahoo')) return JSON.stringify(splitPayload)
      if (url.includes('coingecko')) {
        return JSON.stringify({ solana: { eur: 76.6, last_updated_at: Math.floor(now.getTime() / 1000) - 30 } })
      }
      return ecbXml
    })

    const val = valuePortfolio({
      holdings: [
        {
          account: 'Revolut',
          assetClass: 'Stocks',
          instrument: 'GOOGL',
          units: 1,
          unitsNano: '100000000',
          basis: 'inferred',
          unitsAsOf: '2026-11-05',
          splitCheckAfter: '2026-01-10',
          costBasisBase: null,
          staleSnapshotWarning: null
        },
        {
          account: 'Revolut',
          assetClass: 'Crypto',
          instrument: 'SOL',
          units: 2,
          unitsNano: '200000000',
          basis: 'inferred',
          unitsAsOf: '2026-11-05',
          splitCheckAfter: '2026-01-31',
          costBasisBase: null,
          staleSnapshotWarning: null
        }
      ],
      cashBalances: [],
      cashSnapshots: [{ asOf: '2026-11-05', account: 'CE', currency: 'EUR', balance: 16002, source: 'User' }],
      quotesFile,
      baseCurrency: 'EUR'
    })

    const googlRow = val.holdings.find((h) => h.instrument === 'GOOGL')!
    const solRow = val.holdings.find((h) => h.instrument === 'SOL')!
    expect(googlRow.valueBase).toBeNull()
    expect(googlRow.status.toLowerCase()).toContain('split')
    expect(solRow.valueBase).toBeCloseTo(153.2, 2)
    expect(val.pricedCount).toBe(1)
    expect(val.totalHoldingsCount).toBe(2)
    expect(val.recordedCashBase).toBe(16002)
  })
})
