// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FinancialsApp } from '../src/renderer/FinancialsApp'
import {
  EVENT_FINANCIALS_CHANGED,
  EXTENSION_ID,
  createDefaultNetWorthState,
  createDefaultPriceSources,
  createDefaultProjectionState,
  createDefaultQuoteRefreshStatus,
  createDefaultSettings,
  type FinancialsSnapshot,
  type WorkspaceExtensionContext
} from '../src/shared/types'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeSnapshot(overrides: Partial<FinancialsSnapshot> = {}): FinancialsSnapshot {
  const settings = createDefaultSettings()
  return {
    initialized: true,
    vaultPath: '/tmp/vault',
    baseCurrency: 'EUR',
    settings,
    overview: {
      reportStart: '2026-09-01',
      reportEnd: '2026-10-31',
      baseCurrency: 'EUR',
      incomeMinor: 570000,
      netSpendingMinor: 250000,
      cashWithdrawalsMinor: 10000,
      unclassifiedOutflowsMinor: 0,
      residualMinor: 310000,
      capitalPaymentsMinor: 0,
      unclassifiedInflowsMinor: 0,
      netInvestmentOutflowMinor: 0,
      transactionCount: 12,
      investmentEventCount: 0,
      matchedTransferPairs: 2,
      matchedTransferVolumeMinor: 40000,
      runningBalanceDiscrepancies: 0,
      fullMonthAvgSpendingMinor: 125000,
      comparablePeriods: []
    },
    monthly: [
      {
        month: '2026-09',
        incomeMinor: 285000,
        netSpendMinor: 120000,
        cashMinor: 5000,
        unknownOutMinor: 0,
        residualMinor: 160000,
        capitalMinor: 0,
        investmentNetOutMinor: 0,
        coverage: 'Full month',
        coverageDetail: 'Full month'
      },
      {
        month: '2026-10',
        incomeMinor: 285000,
        netSpendMinor: 130000,
        cashMinor: 5000,
        unknownOutMinor: 0,
        residualMinor: 150000,
        capitalMinor: 0,
        investmentNetOutMinor: 0,
        coverage: 'Full month',
        coverageDetail: 'Full month'
      }
    ],
    categories: [
      { category: 'Groceries', netMinor: 80000, group: 'Necessities', transactionCount: 6 },
      { category: 'Food delivery', netMinor: 36576, group: 'Unjustifiable', transactionCount: 4 }
    ],
    spendingAnalysis: {
      startDate: '2026-09-01',
      endDate: '2026-10-31',
      necessitiesMinor: 160000,
      justifiableMinor: 19676,
      unjustifiableMinor: 53968,
      yellowPlusRedMinor: 73644,
      totalMinor: 233644,
      monthly: [
        { month: '2026-09', necessitiesMinor: 80000, justifiableMinor: 0, unjustifiableMinor: 0, totalMinor: 80000 },
        { month: '2026-10', necessitiesMinor: 80000, justifiableMinor: 19676, unjustifiableMinor: 53968, totalMinor: 153644 }
      ],
      reductionTargets: [
        { category: 'Food delivery', group: 'Unjustifiable', netMinor: 36576, transactionCount: 4 },
        { category: 'Software and cloud', group: 'Justifiable', netMinor: 19676, transactionCount: 3 }
      ],
      refunds: []
    },
    spendingScores: [
      {
        month: '2026-10',
        score: 6.8,
        redMinor: 53968,
        yellowMinor: 19676,
        necessitiesMinor: 80000,
        coverageStatus: 'Full month',
        coverageLabel: 'Full month · all 2 accounts',
        provisional: false,
        recommendation: '',
        drivers: [{ category: 'Food delivery', group: 'Unjustifiable', netMinor: 36576, count: 4 }]
      }
    ],
    recurringMerchants: [],
    netWorthState: createDefaultNetWorthState(),
    netWorth: {
      baseCurrency: 'EUR',
      status: 'ok',
      pendingReasons: [],
      trackedNetWorth: 28857.21,
      bankAndBrokerCash: 16012.82,
      cashNote: '3 accounts',
      portfolioHoldings: 1894.39,
      portfolioDate: '2026-11-11',
      portfolioNote: '9/9 priced',
      retirementSavings: 4000,
      otherAssets: null,
      propertiesTotal: 6950,
      otherDebts: null,
      nonCashItems: [],
      properties: [],
      additionalAccounts: []
    },
    projectionState: createDefaultProjectionState('2026-11-30'),
    projection: {
      baseCurrency: 'EUR',
      openingHomeEquity: 0,
      openingTrackedWealth: 0,
      provisionsTotal: 0,
      reserveTarget: 5000,
      monthlySurplusAfterCaps: 0,
      targetSpendingScore: 9.6,
      openingGapToMinimum: 5000,
      cashAfterShock: -2000,
      firstInvestmentMonth: null,
      totalPlannedContributions: 0,
      cumulativePrincipalPaid: 0,
      endingHomeEquity: 0,
      endingCash: 0,
      endingTrackedNetWorth: 0,
      stressTestSurplus: null,
      months: []
    },
    valuation: {
      retrievedAt: '2026-11-11T21:30:00Z',
      mode: 'close',
      baseCurrency: 'EUR',
      holdingsValuedBase: 1894.39,
      pricedCount: 9,
      totalHoldingsCount: 9,
      recordedCashBase: 16012.82,
      cashHasMissingFx: false,
      fxDate: '2026-11-11',
      fxUnitsPerEur: { EUR: 1 },
      holdings: [],
      cash: [],
      warnings: [],
      statusSummary: 'All 9 holdings priced.'
    },
    inferredPositions: [],
    holdingSnapshots: [],
    cashSnapshots: [],
    priceSources: createDefaultPriceSources(),
    quoteRefreshStatus: createDefaultQuoteRefreshStatus(),
    investmentControls: [],
    cfdReconciliation: {
      hasDedicatedStatement: false,
      sources: [],
      closedTradesCount: 0,
      longTrades: 0,
      shortTrades: 0,
      matchedOriginalTrades: 0,
      grossPnlUsd: 0,
      feeTotalsUsd: {},
      netPnlUsd: 0,
      grossPnlBaseOriginal: 0,
      netPnlBase: null,
      status: 'No CFD activity recorded.',
      closedTrades: [],
      fees: [],
      signAudit: {
        rows: [],
        reversedCount: 0,
        totalCount: 0,
        saleValueBase: 0,
        purchaseValueBase: 0,
        recapDiffBase: 0,
        reportedGainBase: 0,
        totalGapBase: 0
      }
    },
    investmentEvents: [],
    transfers: [],
    reviewQueue: [],
    manifest: [],
    qualityChecks: [],
    accounts: ['CE-current-EUR', 'Revolut-EUR'],
    allCategories: ['Groceries', 'Food delivery', 'Software and cloud'],
    totalTransactionCount: 12,
    ...overrides
  }
}

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(() => {
  if (root) {
    act(() => root?.unmount())
    root = null
  }
  if (container) {
    container.remove()
    container = null
  }
})

describe('FinancialsApp core, Overview, Spending & out-of-order refresh', () => {
  it('renders empty state when uninitialized and Overview + Spending Score editing when populated', async () => {
    const emptySnap = makeSnapshot({ initialized: false, totalTransactionCount: 0 })
    const fullSnap = makeSnapshot()
    let current = emptySnap
    const rpcCall = vi.fn(async (method: string, params?: unknown) => {
      if (method === 'financials.getSnapshot') return current
      if (method === 'financials.setSpendingScoreNote') {
        const p = params as { month: string; recommendation: string }
        fullSnap.spendingScores[0].recommendation = p.recommendation
        return fullSnap
      }
      return { ok: true }
    })

    const ctx: WorkspaceExtensionContext = {
      kind: 'workspace',
      extensionId: EXTENSION_ID,
      workspaceId: 'financials',
      vaultPath: '/tmp/vault',
      rpc: {
        call: rpcCall as WorkspaceExtensionContext['rpc']['call'],
        onEvent: () => () => {}
      },
      settings: {
        getAll: async () => ({}),
        get: async () => undefined,
        set: async () => {},
        delete: async () => {},
        reset: async () => {}
      }
    }

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(<FinancialsApp ctx={ctx} />)
    })

    expect(container.textContent).toContain('Import Bank CSV')

    // Re-render with populated data
    current = fullSnap
    await act(async () => {
      root!.unmount()
      root = createRoot(container!)
      root.render(<FinancialsApp ctx={ctx} />)
    })

    expect(container.textContent).toContain('€5,700.00')
    expect(container.querySelector('svg')).not.toBeNull()

    // Switch to Spending -> Spending Score -> save recommendation
    const spendingBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Spending'
    )!
    await act(async () => {
      spendingBtn.click()
    })
    expect(container.textContent).toContain('Necessities')

    const scoreSubBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Spending Score')
    )!
    await act(async () => {
      scoreSubBtn.click()
    })
    expect(container.textContent).toContain('6.8')

    // Inline click-to-edit UX (matches Organizer action titles): borderless text at rest -> click to edit -> Enter commits
    const recDisplay = container.querySelector(
      '[role="button"][aria-label="Recommendation for 2026-10"]'
    ) as HTMLElement
    expect(recDisplay).not.toBeNull()
    expect(container.querySelector('textarea[aria-label="Recommendation for 2026-10"]')).toBeNull()
    await act(async () => {
      recDisplay.click()
    })
    const textarea = container.querySelector(
      'textarea[aria-label="Recommendation for 2026-10"]'
    ) as HTMLTextAreaElement
    expect(textarea).not.toBeNull()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(textarea, 'Cap delivery at €250')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(rpcCall).toHaveBeenCalledWith('financials.setSpendingScoreNote', {
      month: '2026-10',
      recommendation: 'Cap delivery at €250'
    })
  })

  it('ignores out-of-order stale getSnapshot resolution when a newer financials.changed refresh finishes first', async () => {
    let resolveSlow!: (snap: FinancialsSnapshot) => void
    const slowPromise = new Promise<FinancialsSnapshot>((resolve) => {
      resolveSlow = resolve
    })
    const fastNewerSnap = makeSnapshot({
      overview: { ...makeSnapshot().overview, incomeMinor: 999900 }
    })
    const staleOlderSnap = makeSnapshot({
      overview: { ...makeSnapshot().overview, incomeMinor: 111100 }
    })

    let callIndex = 0
    let eventListener: ((ev: { extensionId: string; event: string }) => void) | null = null

    const ctx: WorkspaceExtensionContext = {
      kind: 'workspace',
      extensionId: EXTENSION_ID,
      workspaceId: 'financials',
      vaultPath: '/tmp/vault',
      rpc: {
        call: (async (method: string) => {
          if (method === 'financials.getSnapshot') {
            callIndex += 1
            return callIndex === 1 ? slowPromise : fastNewerSnap
          }
          return { ok: true }
        }) as WorkspaceExtensionContext['rpc']['call'],
        onEvent: (cb) => {
          eventListener = cb
          return () => {
            eventListener = null
          }
        }
      },
      settings: {
        getAll: async () => ({}),
        get: async () => undefined,
        set: async () => {},
        delete: async () => {},
        reset: async () => {}
      }
    }

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(<FinancialsApp ctx={ctx} />)
    })

    // Fire financials.changed before the first slow getSnapshot settles -> second fast snapshot resolves first
    await act(async () => {
      eventListener?.({ extensionId: EXTENSION_ID, event: EVENT_FINANCIALS_CHANGED })
    })
    expect(container.textContent).toContain('€9,999.00')

    // Now the stale first promise resolves late -> must NOT overwrite €9,999.00!
    await act(async () => {
      resolveSlow(staleOlderSnap)
      await slowPromise
    })
    expect(container.textContent).toContain('€9,999.00')
    expect(container.textContent).not.toContain('€1,111.00')
  })

  it('keeps styles.css 100% Bond/Panda token-only with zero hardcoded color literals', () => {
    const css = fs.readFileSync(
      path.resolve(import.meta.dirname, '../src/renderer/styles.css'),
      'utf-8'
    )
    // Strip comments before checking for hardcoded hex/rgb/hsl color literals
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '')
    expect(stripped).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(stripped).not.toMatch(/\brgba?\s*\(/i)
    expect(stripped).not.toMatch(/\bhsla?\s*\(/i)
    expect(stripped).toContain(':where(.financials-root')
    expect(stripped).toContain('background-clip: padding-box')
  })
})
