// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FinancialsApp } from '../src/renderer/FinancialsApp'
import { FinancialsSettingsApp } from '../src/renderer/FinancialsSettingsApp'
import {
  EVENT_FINANCIALS_CHANGED,
  EXTENSION_ID,
  createDefaultNetWorthState,
  createDefaultPriceSources,
  createDefaultProjectionState,
  createDefaultQuoteRefreshStatus,
  createDefaultSettings,
  type FinancialsSnapshot,
  type SettingsTabExtensionContext,
  type WorkspaceExtensionContext
} from '../src/shared/types'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeSnap(): FinancialsSnapshot {
  return {
    initialized: true,
    vaultPath: '/tmp/vault',
    baseCurrency: 'EUR',
    settings: createDefaultSettings(),
    overview: {
      reportStart: '2026-09-01',
      reportEnd: '2026-10-31',
      baseCurrency: 'EUR',
      incomeMinor: 285000,
      netSpendingMinor: 100000,
      cashWithdrawalsMinor: 0,
      unclassifiedOutflowsMinor: 0,
      residualMinor: 185000,
      capitalPaymentsMinor: 0,
      unclassifiedInflowsMinor: 0,
      netInvestmentOutflowMinor: 0,
      transactionCount: 2,
      investmentEventCount: 0,
      matchedTransferPairs: 0,
      matchedTransferVolumeMinor: 0,
      runningBalanceDiscrepancies: 0,
      fullMonthAvgSpendingMinor: 100000,
      comparablePeriods: []
    },
    monthly: [],
    categories: [],
    spendingAnalysis: {
      startDate: '2026-09-01',
      endDate: '2026-10-31',
      necessitiesMinor: 50000,
      justifiableMinor: 10000,
      unjustifiableMinor: 40000,
      yellowPlusRedMinor: 50000,
      totalMinor: 100000,
      monthly: [],
      reductionTargets: [
        { category: 'Food delivery', group: 'Unjustifiable', netMinor: 40000, transactionCount: 2 }
      ],
      refunds: []
    },
    spendingScores: [],
    recurringMerchants: [],
    netWorthState: createDefaultNetWorthState(),
    netWorth: {
      baseCurrency: 'EUR',
      status: 'ok',
      pendingReasons: [],
      trackedNetWorth: 10000,
      bankAndBrokerCash: 10000,
      cashNote: '1 account',
      portfolioHoldings: 0,
      portfolioDate: null,
      portfolioNote: '0/0',
      retirementSavings: null,
      otherAssets: null,
      propertiesTotal: null,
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
      retrievedAt: null,
      mode: null,
      baseCurrency: 'EUR',
      holdingsValuedBase: 0,
      pricedCount: 0,
      totalHoldingsCount: 0,
      recordedCashBase: 10000,
      cashHasMissingFx: false,
      fxDate: null,
      fxUnitsPerEur: { EUR: 1 },
      holdings: [],
      cash: [],
      warnings: [],
      statusSummary: ''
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
      status: '',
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
    accounts: ['CE-current-EUR'],
    allCategories: ['Groceries', 'Food delivery'],
    totalTransactionCount: 2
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

describe('Final review UI Important fixes (#7, #8, #9, #12)', () => {
  it('#12 marks parked tab sections inert, #7 blocks saving invalid Price Sources JSON with inline error, and #9 preserves unsaved Projection edits across external refresh', async () => {
    const snap = makeSnap()
    let emitChanged: (() => void) | null = null
    const rpcCall = vi.fn(async (method: string) => {
      if (method === 'financials.getSnapshot') return snap
      if (method === 'financials.listTransactions') return { total: 0, offset: 0, limit: 100, items: [] }
      if (method === 'financials.getSpendingAnalysis') return snap.spendingAnalysis
      return snap
    })

    const ctx: WorkspaceExtensionContext = {
      kind: 'workspace',
      extensionId: EXTENSION_ID,
      workspaceId: 'financials',
      vaultPath: '/tmp/vault',
      rpc: {
        call: rpcCall as WorkspaceExtensionContext['rpc']['call'],
        onEvent: (cb) => {
          emitChanged = () => cb({ extensionId: EXTENSION_ID, event: EVENT_FINANCIALS_CHANGED })
          return () => {
            emitChanged = null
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

    // #12: Inactive parked tab panels MUST carry `inert` attribute
    const parkedPanels = container.querySelectorAll('section.fin-panel--parked')
    expect(parkedPanels.length).toBe(4)
    for (const panel of Array.from(parkedPanels)) {
      expect(panel.hasAttribute('inert')).toBe(true)
    }

    // #7: Invalid JSON in Settings -> Financials Price Sources shows inline error and does not save
    const settingsContainer = document.createElement('div')
    document.body.appendChild(settingsContainer)
    const settingsRoot = createRoot(settingsContainer)
    const settingsCtx: SettingsTabExtensionContext = {
      kind: 'settingsTab',
      extensionId: EXTENSION_ID,
      tabId: 'financials',
      tabKey: `ext:${EXTENSION_ID}:financials`,
      vaultPath: '/tmp/vault',
      projectTrusted: true,
      rpc: ctx.rpc
    }
    await act(async () => {
      settingsRoot.render(<FinancialsSettingsApp ctx={settingsCtx} />)
    })
    const equitiesArea = settingsContainer.querySelector(
      'textarea[aria-label="Equities JSON"]'
    ) as HTMLTextAreaElement
    expect(equitiesArea).not.toBeNull()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(equitiesArea, '{invalid json')
      equitiesArea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const saveSettingsBtn = Array.from(settingsContainer.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Save Settings')
    )!
    await act(async () => {
      saveSettingsBtn.click()
    })
    expect(settingsContainer.textContent).toMatch(/invalid.*json/i)
    expect(rpcCall).not.toHaveBeenCalledWith('financials.updatePriceSources', expect.anything())
    act(() => settingsRoot.unmount())
    settingsContainer.remove()

    // Go to Net Worth -> Projection -> edit Opening Cash -> fire external financials.changed -> unsaved edit MUST survive!
    const nwBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Net Worth'
    )!
    await act(async () => {
      nwBtn.click()
    })
    const projBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('12-Month Projection')
    )!
    await act(async () => {
      projBtn.click()
    })

    const openingCashInput = Array.from(container.querySelectorAll('.fin-field')).find((f) =>
      f.textContent?.includes('Opening Cash')
    )?.querySelector('input') as HTMLInputElement
    expect(openingCashInput).not.toBeNull()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(openingCashInput, '7777')
      openingCashInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(openingCashInput.value).toBe('7777')

    // Trigger external refresh -> unsaved dirty draft must NOT be clobbered!
    await act(async () => {
      emitChanged?.()
    })
    expect(openingCashInput.value).toBe('7777')

    // #8: SpendingView date range filter invokes financials.getSpendingAnalysis with day precision & updates reductionTargets
    const filteredAnalysis = {
      ...snap.spendingAnalysis,
      startDate: '2026-10-01',
      endDate: '2026-10-15',
      unjustifiableMinor: 12300,
      reductionTargets: [
        { category: 'Shopping and electronics', group: 'Unjustifiable' as const, netMinor: 12300, transactionCount: 1 }
      ]
    }
    rpcCall.mockImplementation(async (method: string) => {
      if (method === 'financials.getSnapshot') return snap
      if (method === 'financials.listTransactions') return { total: 0, offset: 0, limit: 100, items: [] }
      if (method === 'financials.getSpendingAnalysis') return filteredAnalysis
      return snap
    })
    const spendingBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Spending'
    )!
    await act(async () => {
      spendingBtn.click()
    })
    const startDateTrigger = container.querySelector(
      'button[aria-label="Spending start date"]'
    ) as HTMLButtonElement
    expect(startDateTrigger).not.toBeNull()
    await act(async () => {
      startDateTrigger.click()
    })
    const dayBtn = document.querySelector('button[aria-label="2026-09-15"]') as HTMLButtonElement
    expect(dayBtn).not.toBeNull()
    await act(async () => {
      dayBtn.click()
    })
    expect(rpcCall).toHaveBeenCalledWith('financials.getSpendingAnalysis', {
      startDate: '2026-09-15',
      endDate: '2026-10-31'
    })
    expect(container.textContent).toContain('Shopping and electronics')
  })
})
