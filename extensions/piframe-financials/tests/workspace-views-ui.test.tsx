// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FinancialsApp } from '../src/renderer/FinancialsApp'
import {
  EXTENSION_ID,
  createDefaultNetWorthState,
  createDefaultPriceSources,
  createDefaultProjectionState,
  createDefaultQuoteRefreshStatus,
  createDefaultSettings,
  type CashTransaction,
  type FinancialsSnapshot,
  type WorkspaceExtensionContext
} from '../src/shared/types'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeTx(): CashTransaction {
  return {
    transactionId: 'tx-1',
    bank: 'CE',
    account: 'CE-current-EUR',
    date: '2026-10-15',
    operationDate: '2026-10-15',
    description: 'Uber Eats',
    amountMinor: -2450,
    baseAmountMinor: -2450,
    currency: 'EUR',
    balanceMinor: null,
    feeMinor: 0,
    sourceCategory: '',
    sourceType: '',
    sourceDetail: '',
    sourceReference: '',
    sourceFile: 'ce.csv',
    sourceRow: 2,
    flow: 'Expense',
    category: 'Food delivery',
    note: '',
    overrideApplied: false,
    overrideResolved: false,
    transferGroup: '',
    matchStatus: 'Not applicable',
    month: '2026-10',
    inReport: true,
    reviewReason: '',
    incomeMinor: 0,
    spendingMinor: 2450,
    cashWithdrawalMinor: 0,
    unclassifiedOutMinor: 0
  }
}

function makeRichSnapshot(overrides: Partial<FinancialsSnapshot> = {}): FinancialsSnapshot {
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
      incomeMinor: 285000,
      netSpendingMinor: 120000,
      cashWithdrawalsMinor: 0,
      unclassifiedOutflowsMinor: 0,
      residualMinor: 165000,
      capitalPaymentsMinor: 0,
      unclassifiedInflowsMinor: 0,
      netInvestmentOutflowMinor: 0,
      transactionCount: 1,
      investmentEventCount: 1,
      matchedTransferPairs: 1,
      matchedTransferVolumeMinor: 2500,
      runningBalanceDiscrepancies: 0,
      fullMonthAvgSpendingMinor: 120000,
      comparablePeriods: []
    },
    monthly: [],
    categories: [],
    spendingAnalysis: {
      startDate: '2026-09-01',
      endDate: '2026-10-31',
      necessitiesMinor: 0,
      justifiableMinor: 0,
      unjustifiableMinor: 2450,
      yellowPlusRedMinor: 2450,
      totalMinor: 2450,
      monthly: [],
      reductionTargets: [],
      refunds: []
    },
    spendingScores: [],
    recurringMerchants: [],
    netWorthState: createDefaultNetWorthState(),
    netWorth: {
      baseCurrency: 'EUR',
      status: 'pending_inputs',
      pendingReasons: ['Apartment: refresh cash balances and set cashReconciledThrough'],
      trackedNetWorth: null,
      bankAndBrokerCash: 16012.82,
      cashNote: '3 accounts',
      portfolioHoldings: 1894.39,
      portfolioDate: '2026-11-11',
      portfolioNote: '9/9 priced',
      retirementSavings: 4000,
      otherAssets: null,
      propertiesTotal: null,
      otherDebts: null,
      nonCashItems: [{ id: 'cet', name: 'CET', balance: 5, unit: 'days', balanceDate: '2026-11-06', sourceNote: '' }],
      properties: [],
      additionalAccounts: []
    },
    projectionState: {
      ...createDefaultProjectionState('2026-11-30'),
      openingCash: 3997.91,
      monthlyIncomeTarget: 2850
    },
    projection: {
      baseCurrency: 'EUR',
      openingHomeEquity: 2186,
      openingTrackedWealth: 11997.64,
      provisionsTotal: 434.1,
      reserveTarget: 9895,
      monthlySurplusAfterCaps: 1050.87,
      targetSpendingScore: 9.6,
      openingGapToMinimum: 1002.09,
      cashAfterShock: 1997.91,
      firstInvestmentMonth: '2027-05',
      totalPlannedContributions: 3408.13,
      cumulativePrincipalPaid: 3314.68,
      endingHomeEquity: 5500.68,
      endingCash: 13199.7,
      endingTrackedNetWorth: 27922.24,
      stressTestSurplus: 861.59,
      months: [
        {
          month: '2026-12',
          incomeTarget: 2850,
          greenTarget: 500,
          yellowTarget: 150,
          redTarget: 0,
          provisionsTotal: 434.1,
          mortgageInclInsurance: 715.03,
          totalSpendingAndDues: 1799.13,
          cashLeftBeforeInvesting: 1050.87,
          investTarget: 0,
          endCash: 5048.78,
          cumulativeInvested: 0,
          endPortfolio: 1813.73,
          endRetirement: 4000,
          principalPaidThisMonth: 271.52,
          cumulativePrincipalPaid: 271.52,
          mortgageOutstanding: 134942.48,
          loanBalancesById: {},
          homeEquity: 2457.52,
          trackedNetWorth: 13320.03,
          netWorthGainSinceOpening: 1322.39,
          netWorthGainThisMonth: 1322.39,
          cashAboveReserve: -4846.22,
          actualYellow: null,
          actualRed: null,
          spendingCapCheck: null,
          actualSalary: null,
          salaryTargetCheck: null,
          actualNetInvested: null,
          investmentTargetCheck: null
        }
      ]
    },
    valuation: {
      retrievedAt: '2026-11-11T21:30:00Z',
      mode: 'close',
      baseCurrency: 'EUR',
      holdingsValuedBase: 1894.39,
      pricedCount: 1,
      totalHoldingsCount: 1,
      recordedCashBase: 16012.82,
      cashHasMissingFx: false,
      fxDate: '2026-11-11',
      fxUnitsPerEur: { EUR: 1, USD: 1.1127 },
      holdings: [
        {
          account: 'Boursorama',
          instrument: 'Airbus',
          assetClass: 'Stocks',
          units: 1,
          basis: 'confirmed',
          unitsAsOf: '2026-11-05',
          price: 210.7,
          currency: 'EUR',
          basePerUnitCurrency: 1,
          valueBase: 210.7,
          costBasisBase: null,
          quoteAt: '2026-11-11T08:00:00Z',
          quoteKind: 'Last completed daily close',
          sourceUrl: '',
          status: 'Priced; user confirmed',
          hasWarning: false
        }
      ],
      cash: [
        {
          account: 'Caisse d’épargne',
          asOf: '2026-11-05',
          currency: 'EUR',
          nativeBalance: 16002,
          baseBalance: 16002,
          source: 'User confirmation',
          basis: 'confirmed',
          fxWarning: null
        }
      ],
      warnings: [],
      statusSummary: 'All 1 configured holdings priced.'
    },
    inferredPositions: [],
    holdingSnapshots: [],
    cashSnapshots: [],
    priceSources: createDefaultPriceSources(),
    quoteRefreshStatus: createDefaultQuoteRefreshStatus(),
    investmentControls: [],
    cfdReconciliation: {
      hasDedicatedStatement: true,
      sources: [{ file: 'cfd.csv', sha256: 'abc' }],
      closedTradesCount: 19,
      longTrades: 14,
      shortTrades: 5,
      matchedOriginalTrades: 19,
      grossPnlUsd: -506.65,
      feeTotalsUsd: { 'Trading fee': -42.26, 'Overnight fee': -2.4 },
      netPnlUsd: -551.31,
      grossPnlBaseOriginal: -433.54,
      netPnlBase: null,
      status: 'All 19 closed trades (14 long, 5 short) reconciled.',
      closedTrades: [],
      fees: [],
      signAudit: {
        rows: [],
        reversedCount: 5,
        totalCount: 19,
        saleValueBase: 40464.49,
        purchaseValueBase: 40503.53,
        recapDiffBase: -39.04,
        reportedGainBase: -433.54,
        totalGapBase: -394.5
      }
    },
    investmentEvents: [],
    transfers: [
      {
        transferGroup: 'tg-1',
        outTransactionId: 'ce-1',
        inTransactionId: 'rev-1',
        outAccount: 'CE-current-EUR',
        inAccount: 'Revolut-EUR',
        outDate: '2026-10-10',
        inDate: '2026-10-10',
        outAmountMinor: -2500,
        inAmountMinor: 2500,
        currency: 'EUR',
        dayGap: 0,
        method: 'Exact opposite EUR',
        note: ''
      }
    ],
    reviewQueue: [
      {
        transactionId: 'tx-rev-1',
        date: '2026-10-12',
        account: 'CE-current-EUR',
        description: 'UNKNOWN SHOP',
        baseAmountMinor: -1200,
        amountMinor: -1200,
        currency: 'EUR',
        flow: 'Unclassified outflow',
        category: 'Uncategorized',
        reason: 'Source or purpose not identified',
        note: ''
      }
    ],
    manifest: [],
    qualityChecks: [],
    accounts: ['CE-current-EUR', 'Revolut-EUR'],
    allCategories: ['Food delivery', 'Groceries', 'Uncategorized'],
    totalTransactionCount: 1,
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

describe('Net Worth, Projection, Portfolio, Ledger & Import/Rules sheets UI', () => {
  it('renders Net Worth Pending inputs, switches to Projection & saves, refreshes Portfolio quotes, edits Ledger inline, and respects parked [inert] Escape guard', async () => {
    const snap = makeRichSnapshot()
    const rpcCall = vi.fn(async (method: string) => {
      if (method === 'financials.getSnapshot') return snap
      if (method === 'financials.listTransactions') {
        return { total: 1, offset: 0, limit: 200, items: [makeTx()] }
      }
      if (method === 'financials.refreshPrices') return { valuation: snap.valuation, snapshot: snap }
      if (
        method === 'financials.setTransactionOverride' ||
        method === 'financials.updateProjection' ||
        method === 'financials.updateSettings' ||
        method === 'financials.upsertHoldingSnapshot' ||
        method === 'financials.upsertCashSnapshot'
      ) {
        return snap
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

    // 1. Net Worth tab -> sees Pending inputs banner + switches to 12-Month Projection -> saves
    const clickButton = async (labelIncludes: string) => {
      const btn = Array.from(container!.querySelectorAll('button')).find((b) =>
        b.textContent?.includes(labelIncludes)
      )
      expect(btn, `Expected button containing "${labelIncludes}"`).toBeTruthy()
      await act(async () => {
        btn!.click()
      })
    }

    await clickButton('Net Worth')
    expect(container.textContent).toContain('Pending inputs')
    expect(container.textContent).toContain('5') // CET non-cash item

    await clickButton('12-Month Projection')
    expect(container.textContent).toContain('€27,922.24')
    await clickButton('Save Projection')
    expect(rpcCall).toHaveBeenCalledWith('financials.updateProjection', expect.any(Object))

    // 2. Portfolio tab -> sees Airbus holding, CFD reconciliation, triggers Refresh Close, and opens + Add popups above cards
    await clickButton('Portfolio')
    expect(container.textContent).toContain('Airbus')
    await clickButton('Refresh Close')
    expect(rpcCall).toHaveBeenCalledWith('financials.refreshPrices', { mode: 'close' })

    const addHoldingBtn = container.querySelector('button[aria-label="Add holding"]') as HTMLButtonElement
    expect(addHoldingBtn).not.toBeNull()
    expect(addHoldingBtn.textContent?.trim()).toBe('+ Add')
    await act(async () => {
      addHoldingBtn.click()
    })
    expect(container.querySelector('[role="dialog"][aria-label="Add Holding Snapshot"]')).not.toBeNull()
    const accInput = container.querySelector('input[aria-label="Snapshot account"]') as HTMLInputElement
    const instInput = container.querySelector('input[aria-label="Snapshot instrument"]') as HTMLInputElement
    const unitsInput = container.querySelector('input[aria-label="Snapshot units"]') as HTMLInputElement
    const setVal = (el: HTMLInputElement, val: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(el, val)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await act(async () => {
      setVal(accInput, 'Boursorama')
      setVal(instInput, 'NVDA')
      setVal(unitsInput, '2')
    })
    await clickButton('Save Holding')
    expect(rpcCall).toHaveBeenCalledWith(
      'financials.upsertHoldingSnapshot',
      expect.objectContaining({ account: 'Boursorama', instrument: 'NVDA', units: 2 })
    )

    const addCashBtn = container.querySelector('button[aria-label="Add cash balance"]') as HTMLButtonElement
    expect(addCashBtn).not.toBeNull()
    expect(addCashBtn.textContent?.trim()).toBe('+ Add')
    await act(async () => {
      addCashBtn.click()
    })
    const cashDialog = container.querySelector(
      '[role="dialog"][aria-label="Add Cash Balance"]'
    )!
    expect(cashDialog).not.toBeNull()
    const closeCashBtn = Array.from(cashDialog.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Close'
    )!
    await act(async () => {
      closeCashBtn.click()
    })
    expect(container.querySelector('[role="dialog"][aria-label="Add Cash Balance"]')).toBeNull()

    // 3. Ledger tab -> sees Uber Eats transaction, edits Flow inline, resolves review queue item
    await clickButton('Ledger')
    expect(container.textContent).toContain('Uber Eats')
    const flowSelect = container.querySelector('select[aria-label="Flow for tx-1"]') as HTMLSelectElement
    expect(flowSelect).not.toBeNull()
    await act(async () => {
      flowSelect.value = 'Internal transfer'
      flowSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(rpcCall).toHaveBeenCalledWith(
      'financials.setTransactionOverride',
      expect.objectContaining({ transactionId: 'tx-1', flow: 'Internal transfer' })
    )

    await clickButton('Review Queue')
    expect(container.textContent).toContain('UNKNOWN SHOP')
    // Review Queue category MUST be a dropdown (<select>), not free-text input
    const reviewCatSelect = container.querySelector(
      'select[aria-label="Review category for tx-rev-1"]'
    ) as HTMLSelectElement
    expect(reviewCatSelect).not.toBeNull()
    await clickButton('Transfers')
    expect(container.textContent).toContain('CE-current-EUR')

    // 4. Top-right corner leaves only + Import (Rules & Refresh Quotes live in Settings)
    const headerRightBtns = Array.from(
      container.querySelectorAll('.fin-header-right button')
    ).map((b) => b.textContent?.trim())
    expect(headerRightBtns).toEqual(['+ Import'])

    // 5. Import sheet -> when container is parked inside [inert], Escape must NOT close the sheet
    await clickButton('+ Import')
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    container.setAttribute('inert', '')
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()

    // When unparked, Escape closes the sheet
    container.removeAttribute('inert')
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })
})
