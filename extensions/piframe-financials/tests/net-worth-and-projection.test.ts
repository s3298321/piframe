import { describe, expect, it } from 'vitest'
import { computeNetWorth } from '../src/shared/net-worth'
import { computeProjection, seedProjectionFromNetWorth } from '../src/shared/projection'
import {
  createDefaultSettings,
  type CashTransaction,
  type NetWorthState,
  type ProjectionState,
  type SpendingScoreRow,
  type ValuationSnapshot
} from '../src/shared/types'

function makeValuation(cash: number, holdings: number): ValuationSnapshot {
  return {
    retrievedAt: '2026-11-11T21:30:02Z',
    mode: 'close',
    baseCurrency: 'EUR',
    holdingsValuedBase: holdings,
    pricedCount: 9,
    totalHoldingsCount: 9,
    recordedCashBase: cash,
    cashHasMissingFx: false,
    fxDate: '2026-11-11',
    fxUnitsPerEur: { EUR: 1.0, USD: 1.1127 },
    holdings: [],
    cash: [],
    warnings: [],
    statusSummary: 'All 9 holdings priced.'
  }
}

function makeTx(partial: Partial<CashTransaction> & { transactionId: string; date: string; baseAmountMinor: number }): CashTransaction {
  return {
    bank: 'CE',
    account: 'CE-current-EUR',
    operationDate: partial.date,
    description: partial.description ?? 'Test',
    amountMinor: partial.baseAmountMinor,
    currency: 'EUR',
    balanceMinor: null,
    feeMinor: 0,
    sourceCategory: '',
    sourceType: '',
    sourceDetail: '',
    sourceReference: '',
    sourceFile: 'ce.csv',
    sourceRow: 2,
    flow: partial.flow ?? 'Capital payment',
    category: partial.category ?? 'Apartment purchase deposit',
    note: '',
    overrideApplied: false,
    overrideResolved: false,
    transferGroup: '',
    matchStatus: 'Not applicable',
    month: partial.date.slice(0, 7),
    inReport: true,
    reviewReason: '',
    incomeMinor: 0,
    spendingMinor: 0,
    cashWithdrawalMinor: 0,
    unclassifiedOutMinor: 0,
    ...partial
  }
}

describe('Net Worth partial balance sheet & 12-Month Projected Net Worth', () => {
  it('computes pre-closing Net Worth with linked escrow, PERO retirement, non-cash CET, and Unreported blank buckets', () => {
    const state: NetWorthState = {
      properties: [
        {
          id: 'apt-1',
          name: 'Apartment',
          plannedContributionTotal: 20000,
          escrowTransactionId: 'f4fc76caafa66fb81b77848e-1',
          escrowPaidManual: null,
          escrowDate: '2026-08-28',
          closingDate: '',
          propertyValue: null,
          valuationDate: '',
          statementLoanBalance: null,
          statementDate: '',
          cashReconciledThrough: '',
          mortgageLedger: [],
          note: ''
        }
      ],
      additionalAccounts: [
        { id: 'pero', name: 'PERO', type: 'retirement', balance: 4000, balanceDate: '2026-11-06', sourceNote: 'Confirmed' },
        { id: 'cet', name: 'CET', type: 'non_cash', balance: 5, unit: 'days', balanceDate: '2026-11-06', sourceNote: 'Leave balance' },
        { id: 'lep', name: 'LEP residual', type: 'asset', balance: null, balanceDate: '', sourceNote: 'Unconfirmed' }
      ]
    }

    const res = computeNetWorth({
      state,
      valuation: makeValuation(16012.82, 1894.39),
      transactions: [makeTx({ transactionId: 'f4fc76caafa66fb81b77848e-1', date: '2026-08-28', baseAmountMinor: -695000 })],
      latestQuotes: null,
      baseCurrency: 'EUR',
      todayIso: '2026-11-11'
    })

    expect(res.status).toBe('ok')
    expect(res.properties[0].stage).toBe('pre_closing')
    expect(res.properties[0].escrowPaid).toBe(6950)
    expect(res.properties[0].remainingPlanned).toBe(13050)
    expect(res.retirementSavings).toBe(4000)
    expect(res.otherAssets).toBeNull() // Unreported
    expect(res.otherDebts).toBeNull() // Unreported
    expect(res.nonCashItems).toEqual([
      expect.objectContaining({ name: 'CET', balance: 5, unit: 'days' })
    ])
    // 16012.82 + 1894.39 + 4000 + 6950 = 28857.21
    expect(res.trackedNetWorth).toBe(28857.21)
  })

  it('enforces post-closing mortgage roll-forward, negative equity support, and Pending inputs guard when cashReconciledThrough is missing/stale', () => {
    const state: NetWorthState = {
      properties: [
        {
          id: 'apt-1',
          name: 'Apartment',
          plannedContributionTotal: 20000,
          escrowTransactionId: null,
          escrowPaidManual: 6950,
          escrowDate: '2026-08-28',
          closingDate: '2026-11-12',
          propertyValue: 137400,
          valuationDate: '2026-11-12',
          statementLoanBalance: 135214,
          statementDate: '2026-11-30',
          cashReconciledThrough: '2026-11-30', // stale relative to 2026-12-12 mortgage movement!
          mortgageLedger: [
            { id: 'm1', postingDate: '2026-12-12', principalRepaid: 271.52, newBorrowing: 0, loanReference: 'CA-1', note: '' },
            { id: 'm2', postingDate: '2027-01-12', principalRepaid: 272.37, newBorrowing: 0, loanReference: 'CA-1', note: 'Future' }
          ],
          note: ''
        }
      ],
      additionalAccounts: []
    }

    const pending = computeNetWorth({
      state,
      valuation: makeValuation(5048.78, 1813.73),
      transactions: [],
      latestQuotes: null,
      baseCurrency: 'EUR',
      todayIso: '2026-12-15'
    })
    expect(pending.status).toBe('pending_inputs')
    expect(pending.trackedNetWorth).toBeNull()
    expect(pending.properties[0].stage).toBe('completed')
    // Only 2026-12-12 counts (2027-01-12 is > todayIso)
    expect(pending.properties[0].mortgageOutstanding).toBeCloseTo(134942.48, 2)
    expect(pending.properties[0].equity).toBeCloseTo(2457.52, 2)

    // Once cashReconciledThrough is updated to 2026-12-15, total finalizes
    state.properties[0].cashReconciledThrough = '2026-12-15'
    const finalized = computeNetWorth({
      state,
      valuation: makeValuation(5048.78, 1813.73),
      transactions: [],
      latestQuotes: null,
      baseCurrency: 'EUR',
      todayIso: '2026-12-15'
    })
    expect(finalized.status).toBe('ok')
    expect(finalized.trackedNetWorth).toBeCloseTo(5048.78 + 1813.73 + 2457.52, 2)
  })

  it('flags FX unavailable when a foreign-currency additional account has no ECB FX rate instead of defaulting to 0', () => {
    const state: NetWorthState = {
      properties: [],
      additionalAccounts: [
        { id: 'usd-sav', name: 'US Savings', type: 'asset', balance: 1000, currency: 'GBP', balanceDate: '2026-11-05', sourceNote: '' }
      ]
    }
    const res = computeNetWorth({
      state,
      valuation: makeValuation(1000, 0),
      transactions: [],
      latestQuotes: null,
      baseCurrency: 'EUR',
      todayIso: '2026-11-11'
    })
    expect(res.status).toBe('fx_unavailable')
    expect(res.trackedNetWorth).toBeNull()
    expect(res.additionalAccounts[0].fxWarning).toContain('FX unavailable')
  })

  it('matches the exact reference 12-month Projection oracle to the cent and evaluates actuals vs targets', () => {
    const projState: ProjectionState = {
      title: 'Dec 2026 – Nov 2027 Plan',
      horizonMonths: 12,
      openingDate: '2026-11-30',
      closingDate: '2026-11-12',
      openingCash: 3997.91,
      openingPortfolio: 1813.73,
      openingRetirement: 4000,
      openingPropertyValue: 137400,
      monthlyIncomeTarget: 2850,
      greenLivingTarget: 500,
      yellowTarget: 150,
      redTarget: 0,
      monthlyInvestmentCeiling: 500,
      annualPortfolioReturnPct: 0,
      reserveMonths: 6,
      minLiquidReserve: 5000,
      stressTestIncome: 2660.72,
      shockAmount: 2000,
      loans: [
        {
          id: 'main',
          name: 'Main loan',
          openingBalance: 121693,
          annualRatePct: 4.0,
          monthlyPI: 642.34,
          firstDebitDate: '2026-12-12',
          insuranceYear1: 13.91,
          insuranceYear2: 14.39
        },
        {
          id: 'second',
          name: 'Second loan',
          openingBalance: 13521,
          annualRatePct: 1.99,
          monthlyPI: 57.24,
          firstDebitDate: '2026-12-12',
          insuranceYear1: 1.54,
          insuranceYear2: 1.58
        }
      ],
      provisions: [
        { id: 'copro', label: 'Copro & works', monthlyAmount: 107.1 },
        { id: 'tax', label: 'Property tax', monthlyAmount: 128.67 },
        { id: 'energy', label: 'Energy', monthlyAmount: 118.33 },
        { id: 'ins', label: 'Home insurance', monthlyAmount: 20 },
        { id: 'maint', label: 'Maintenance', monthlyAmount: 60 }
      ],
      monthOverrides: {},
      actualNetInvestedByMonth: { '2026-12': 0 },
      notes: ''
    }

    const scores: SpendingScoreRow[] = [
      {
        month: '2026-12',
        score: 9.7,
        redMinor: 0,
        yellowMinor: 12000,
        necessitiesMinor: 50000,
        coverageStatus: 'Full month',
        coverageLabel: 'Full month',
        provisional: false,
        recommendation: '',
        drivers: []
      }
    ]

    const txs: CashTransaction[] = [
      makeTx({
        transactionId: 'sal-dec',
        date: '2026-12-28',
        flow: 'Income',
        category: 'Salary',
        baseAmountMinor: 289000
      })
    ]

    const out = computeProjection({
      state: projState,
      transactions: txs,
      spendingScores: scores,
      settings: createDefaultSettings()
    })

    expect(out.provisionsTotal).toBe(434.1)
    expect(out.reserveTarget).toBe(9895)
    expect(out.openingHomeEquity).toBe(2186)
    expect(out.openingTrackedWealth).toBe(11997.64)
    expect(out.monthlySurplusAfterCaps).toBe(1050.87)
    expect(out.targetSpendingScore).toBe(9.6)
    expect(out.firstInvestmentMonth).toBe('2027-05')
    expect(out.months.find((m) => m.month === '2027-05')?.investTarget).toBe(408.13)
    expect(out.months[0].mortgageInclInsurance).toBe(715.03)
    expect(out.months[11].mortgageInclInsurance).toBe(715.55)
    expect(out.totalPlannedContributions).toBe(3408.13)
    expect(out.cumulativePrincipalPaid).toBe(3314.68)
    expect(out.endingHomeEquity).toBe(5500.68)
    expect(out.endingCash).toBe(13199.7)
    expect(out.endingTrackedNetWorth).toBe(27922.24)
    expect(out.stressTestSurplus).toBe(861.59)

    // Actuals vs targets on Dec 2026
    expect(out.months[0].actualYellow).toBe(120)
    expect(out.months[0].actualRed).toBe(0)
    expect(out.months[0].spendingCapCheck).toBe('Within caps')
    expect(out.months[0].actualSalary).toBe(2890)
    expect(out.months[0].salaryTargetCheck).toBe('Met')
    expect(out.months[0].investmentTargetCheck).toBe('Met')

    // Seed helper copies Net Worth balances cleanly
    const seeded = seedProjectionFromNetWorth(
      projState,
      computeNetWorth({
        state: { properties: [], additionalAccounts: [{ id: 'p', name: 'PERO', type: 'retirement', balance: 4500, balanceDate: '2026-11-11', sourceNote: '' }] },
        valuation: makeValuation(5000, 2000),
        transactions: [],
        latestQuotes: null,
        baseCurrency: 'EUR',
        todayIso: '2026-11-11'
      }),
      '2026-11-11'
    )
    expect(seeded.openingCash).toBe(5000)
    expect(seeded.openingPortfolio).toBe(2000)
    expect(seeded.openingRetirement).toBe(4500)
  })
})
