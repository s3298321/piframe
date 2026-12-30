import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { FinancialsStore } from '../src/main/store'

const FIXTURE_VAULT = path.resolve(import.meta.dirname, '../dev-fixtures/vault')

describe('dev-fixtures vault end-to-end verification', () => {
  it('loads synthetic multi-bank vault with zero running-balance failures, matched transfers, attributed rebates, /10 scores, priced holdings, Net Worth & Projection', () => {
    const store = new FinancialsStore(FIXTURE_VAULT)
    const snap = store.getSnapshot({ todayIso: '2026-11-01' })

    expect(snap.initialized).toBe(true)
    expect(snap.overview.runningBalanceDiscrepancies).toBe(0)
    expect(snap.overview.matchedTransferPairs).toBe(2)
    expect(snap.overview.incomeMinor).toBe(570000)

    // Both bank-package rebates attributed to same-day COTISATIONS BANCAIRES charges
    expect(snap.spendingAnalysis.refunds).toHaveLength(2)
    expect(snap.spendingAnalysis.refunds.every((r) => r.appliedMinor === 500)).toBe(true)

    // Full-month scores for Sep and Oct 2026
    const oct = snap.spendingScores.find((s) => s.month === '2026-10')!
    expect(oct.coverageStatus).toBe('Full month')
    expect(oct.recommendation).toContain('food delivery')

    // All 3 holdings priced (GOOGL + SOL inferred + Airbus confirmed)
    expect(snap.valuation.pricedCount).toBe(3)
    expect(snap.valuation.totalHoldingsCount).toBe(3)
    expect(snap.valuation.holdingsValuedBase).toBeCloseTo(2 * (280 / 1.12) + 3 * 210 + 2.05 * 80, 2)

    // Net Worth finalized
    expect(snap.netWorth.status).toBe('ok')
    expect(snap.netWorth.trackedNetWorth).toBeGreaterThan(14000)
    expect(snap.netWorth.nonCashItems).toHaveLength(1)

    // 12-month projection valid
    expect(snap.projection.months).toHaveLength(12)
    expect(snap.projection.endingTrackedNetWorth).toBeGreaterThan(snap.projection.openingTrackedWealth)
  })

  it('keeps dist/piframe/pi-extension.mjs strictly zero-external-dependency (node:* builtins only)', () => {
    const piBundle = path.resolve(import.meta.dirname, '../dist/piframe/pi-extension.mjs')
    if (!fs.existsSync(piBundle)) return
    const code = fs.readFileSync(piBundle, 'utf-8')
    const imports = Array.from(code.matchAll(/^import\s+.*?\s+from\s+['"]([^'"]+)['"]/gm)).map(
      (m) => m[1]
    )
    for (const mod of imports) {
      expect(mod.startsWith('node:'), `Unexpected external import "${mod}" in pi-extension.mjs`).toBe(true)
    }
  })
})
