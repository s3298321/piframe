// @vitest-environment jsdom
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FinancialsStore } from '../src/main/store'
import { FinancialsApp } from '../src/renderer/FinancialsApp'
import { FinancialsSettingsApp } from '../src/renderer/FinancialsSettingsApp'
import { isScheduledQuoteRefreshDue } from '../src/shared/schedule'
import {
  EVENT_FINANCIALS_CHANGED,
  EXTENSION_ID,
  createDefaultNetWorthState,
  createDefaultPriceSources,
  createDefaultProjectionState,
  createDefaultQuoteRefreshSchedule,
  createDefaultQuoteRefreshStatus,
  createDefaultSettings,
  type FinancialsSnapshot,
  type SettingsTabExtensionContext,
  type WorkspaceExtensionContext
} from '../src/shared/types'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-fin-sched-'))
  tempDirs.push(dir)
  return dir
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
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeSnap(overrides: Partial<FinancialsSnapshot> = {}): FinancialsSnapshot {
  return {
    initialized: true,
    vaultPath: '/tmp/vault',
    baseCurrency: 'EUR',
    settings: createDefaultSettings(),
    overview: {
      reportStart: '2026-10-01',
      reportEnd: '2026-10-31',
      baseCurrency: 'EUR',
      incomeMinor: 300000,
      netSpendingMinor: 100000,
      cashWithdrawalsMinor: 0,
      unclassifiedOutflowsMinor: 0,
      residualMinor: 200000,
      capitalPaymentsMinor: 0,
      unclassifiedInflowsMinor: 0,
      netInvestmentOutflowMinor: 0,
      transactionCount: 1,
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
      startDate: '2026-10-01',
      endDate: '2026-10-31',
      necessitiesMinor: 0,
      justifiableMinor: 0,
      unjustifiableMinor: 0,
      yellowPlusRedMinor: 0,
      totalMinor: 0,
      monthly: [],
      reductionTargets: [],
      refunds: []
    },
    spendingScores: [],
    recurringMerchants: [],
    netWorthState: createDefaultNetWorthState(),
    netWorth: {
      baseCurrency: 'EUR',
      status: 'ok',
      pendingReasons: [],
      trackedNetWorth: 1000,
      bankAndBrokerCash: 1000,
      cashNote: '',
      portfolioHoldings: 0,
      portfolioDate: null,
      portfolioNote: '',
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
      recordedCashBase: 1000,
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
    reviewQueue: [
      {
        transactionId: 'rev-1',
        date: '2026-10-15',
        account: 'CE-current-EUR',
        description: 'MYSTERY MERCHANT',
        baseAmountMinor: -1500,
        amountMinor: -1500,
        currency: 'EUR',
        flow: 'Unclassified outflow',
        category: 'Uncategorized',
        reason: 'Source or purpose not identified',
        note: ''
      }
    ],
    manifest: [],
    qualityChecks: [],
    accounts: ['CE-current-EUR'],
    allCategories: ['Custom Pets', 'Groceries', 'Uncategorized'],
    totalTransactionCount: 1,
    ...overrides
  }
}

describe('Daily 20:00 CET quote refresh schedule & error persistence', () => {
  it('defaults to 20:00 Europe/Paris (CET/CEST) and fires once per day at or after the scheduled time', () => {
    const schedule = createDefaultQuoteRefreshSchedule()
    expect(schedule).toEqual({
      enabled: true,
      time: '20:00',
      timezone: 'Europe/Paris',
      mode: 'close'
    })

    const status = createDefaultQuoteRefreshStatus()
    // 2026-12-30 18:59 UTC = 19:59 CET -> NOT due
    expect(
      isScheduledQuoteRefreshDue(schedule, status, new Date('2026-12-30T18:59:00Z')).due
    ).toBe(false)

    // 2026-12-30 19:00 UTC = 20:00 CET -> DUE
    const at20 = isScheduledQuoteRefreshDue(schedule, status, new Date('2026-12-30T19:00:00Z'))
    expect(at20.due).toBe(true)
    expect(at20.slotDate).toBe('2026-12-30')

    // Already ran for 2026-12-30 -> NOT due again on same day
    const ranToday = { ...status, lastScheduledSlot: '2026-12-30' }
    expect(
      isScheduledQuoteRefreshDue(schedule, ranToday, new Date('2026-12-30T21:30:00Z')).due
    ).toBe(false)

    // Next day at 20:00 CET -> DUE
    expect(
      isScheduledQuoteRefreshDue(schedule, ranToday, new Date('2026-12-31T19:00:00Z')).due
    ).toBe(true)

    // Disabled -> never due
    expect(
      isScheduledQuoteRefreshDue({ ...schedule, enabled: false }, status, new Date('2026-12-30T19:05:00Z')).due
    ).toBe(false)
  })

  it('persists lastError on failed scheduled refresh and clears it on the next successful attempt', async () => {
    const vault = makeTempDir()
    let shouldFail = true
    const mockHttpGet = async (): Promise<string> => {
      if (shouldFail) throw new Error('Network offline')
      return `<gesmes:Envelope><Cube><Cube time="2026-12-30"><Cube currency="USD" rate="1.10"/></Cube></Cube></gesmes:Envelope>`
    }
    const store = new FinancialsStore(vault, mockHttpGet)
    store.updateSettings({ categories: ['Groceries', 'Custom Pets', 'Uncategorized'] })

    // Run at 20:00 CET -> fails (ECB XML fetch fails -> recorded in quotesFile.errors)
    const r1 = await store.runScheduledQuoteRefreshIfDue(new Date('2026-12-30T19:00:00Z'))
    expect(r1.ran).toBe(true)
    expect(r1.ok).toBe(false)
    const snapAfterFail = store.getSnapshot({ todayIso: '2026-12-30' })
    expect(snapAfterFail.quoteRefreshStatus.lastError).toMatch(/Network offline/i)
    expect(snapAfterFail.allCategories).toContain('Custom Pets')

    // Next day at 20:00 CET with network restored -> succeeds and clears lastError
    shouldFail = false
    const r2 = await store.runScheduledQuoteRefreshIfDue(new Date('2026-12-31T19:00:00Z'))
    expect(r2.ran).toBe(true)
    expect(r2.ok).toBe(true)
    const snapAfterSuccess = store.getSnapshot({ todayIso: '2026-12-31' })
    expect(snapAfterSuccess.quoteRefreshStatus.lastError).toBeNull()
    expect(snapAfterSuccess.quoteRefreshStatus.lastSuccessAt).toBe('2026-12-31T19:00:00.000Z')
  })
})

describe('Settings tab, top-row quote error, Import-only top-right & Review dropdown', () => {
  it('shows quote failure in top row until cleared, leaves only + Import on top-right, and renders Review & Manual categories as dropdowns', async () => {
    let currentSnap = makeSnap({
      quoteRefreshStatus: {
        lastAttemptAt: '2026-12-30T19:00:00Z',
        lastSuccessAt: null,
        lastScheduledSlot: '2026-12-30',
        lastError: 'Quote refresh failed (ECB FX: Network offline)'
      }
    })
    let emitChanged: (() => void) | null = null
    const rpcCall = vi.fn(async (method: string) => {
      if (method === 'financials.getSnapshot') return currentSnap
      if (method === 'financials.listTransactions') return { total: 0, offset: 0, limit: 100, items: [] }
      return currentSnap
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

    // Top-right corner has ONLY + Import button
    const topRightButtons = Array.from(
      container.querySelectorAll('.fin-header-right button')
    ).map((b) => b.textContent?.trim())
    expect(topRightButtons).toEqual(['+ Import'])

    // Top row displays persistent quote refresh error
    const errEl = container.querySelector('.fin-header .fin-quote-error')
    expect(errEl).not.toBeNull()
    expect(errEl!.textContent).toContain('Network offline')

    // Ledger -> Review Queue & Add Manual both use <select> dropdowns populated from settings categories
    const ledgerBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Ledger')
    )!
    await act(async () => {
      ledgerBtn.click()
    })
    const addManualBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('+ Add Manual')
    )!
    await act(async () => {
      addManualBtn.click()
    })
    const manualCatSelect = container.querySelector(
      'select[aria-label="Manual transaction category"]'
    ) as HTMLSelectElement
    expect(manualCatSelect).not.toBeNull()
    expect(Array.from(manualCatSelect.options).map((o) => o.value)).toContain('Custom Pets')

    const reviewBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Review Queue')
    )!
    await act(async () => {
      reviewBtn.click()
    })
    const reviewCatSelect = container.querySelector(
      'select[aria-label="Review category for rev-1"]'
    ) as HTMLSelectElement
    expect(reviewCatSelect).not.toBeNull()
    expect(Array.from(reviewCatSelect.options).map((o) => o.value)).toContain('Custom Pets')

    // Next successful refresh clears lastError -> top-row error disappears
    currentSnap = makeSnap({
      quoteRefreshStatus: {
        lastAttemptAt: '2026-12-31T19:00:00Z',
        lastSuccessAt: '2026-12-31T19:00:00Z',
        lastScheduledSlot: '2026-12-31',
        lastError: null
      }
    })
    await act(async () => {
      emitChanged?.()
    })
    expect(container.querySelector('.fin-header .fin-quote-error')).toBeNull()
  })

  it('FinancialsSettingsApp edits categories and quote schedule and persists via financials.updateSettings', async () => {
    const snap = makeSnap()
    const rpcCall = vi.fn(async (method: string) => {
      if (method === 'financials.getSnapshot') return snap
      if (method === 'financials.updateSettings') return snap
      return snap
    })
    const ctx: SettingsTabExtensionContext = {
      kind: 'settingsTab',
      extensionId: EXTENSION_ID,
      tabId: 'financials',
      tabKey: `ext:${EXTENSION_ID}:financials`,
      vaultPath: '/tmp/vault',
      projectTrusted: true,
      rpc: {
        call: rpcCall as SettingsTabExtensionContext['rpc']['call'],
        onEvent: () => () => {}
      }
    }

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(<FinancialsSettingsApp ctx={ctx} />)
    })

    // Add a new category
    const catInput = container.querySelector(
      'input[aria-label="New category name"]'
    ) as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(catInput, 'Hobbies')
      catInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const addBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Add Category'
    )!
    await act(async () => {
      addBtn.click()
    })

    // Change quote refresh time from 20:00 to 21:30
    const timeInput = container.querySelector(
      'input[aria-label="Quote refresh time"]'
    ) as HTMLInputElement
    expect(timeInput.value).toBe('20:00')
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(timeInput, '21:30')
      timeInput.dispatchEvent(new Event('input', { bubbles: true }))
    })

    // Save Settings
    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Save Settings')
    )!
    await act(async () => {
      saveBtn.click()
    })

    expect(rpcCall).toHaveBeenCalledWith(
      'financials.updateSettings',
      expect.objectContaining({
        categories: expect.arrayContaining(['Hobbies']),
        quoteRefreshSchedule: expect.objectContaining({
          enabled: true,
          time: '21:30',
          timezone: 'Europe/Paris'
        })
      })
    )
  })
})
