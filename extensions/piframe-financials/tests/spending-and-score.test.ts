import { describe, expect, it } from 'vitest'
import {
  attributeRefunds,
  computeRecurringMerchants,
  computeSpendingAnalysis,
  computeSpendingScores,
  resolveSpendingGroup
} from '../src/shared/spending'
import {
  createDefaultSettings,
  type AccountCoverageMap,
  type CashTransaction,
  type RecurringMerchantRule
} from '../src/shared/types'

function makeTx(partial: Partial<CashTransaction> & { transactionId: string; date: string; description: string; baseAmountMinor: number }): CashTransaction {
  return {
    bank: 'TestBank',
    account: 'Main-EUR',
    operationDate: partial.date,
    amountMinor: partial.baseAmountMinor,
    currency: 'EUR',
    balanceMinor: null,
    feeMinor: 0,
    sourceCategory: '',
    sourceType: '',
    sourceDetail: '',
    sourceReference: '',
    sourceFile: 'test.csv',
    sourceRow: 2,
    flow: partial.baseAmountMinor < 0 ? 'Expense' : 'Refund',
    category: 'Uncategorized',
    note: '',
    overrideApplied: false,
    overrideResolved: false,
    transferGroup: '',
    matchStatus: 'Not applicable',
    month: partial.date.slice(0, 7),
    inReport: true,
    reviewReason: '',
    incomeMinor: 0,
    spendingMinor: -partial.baseAmountMinor,
    cashWithdrawalMinor: 0,
    unclassifiedOutMinor: 0,
    ...partial
  }
}

describe('spending groups, refund attribution, /10 score & recurring monitor', () => {
  it('enforces exact spending group precedence including unplanned overrides before merchant rules', () => {
    const settings = createDefaultSettings()
    settings.spendingGroups.necessityMerchants = ['FONCIA ALPES DAUPHINE', 'YouTube']

    expect(resolveSpendingGroup('FONCIA ALPES DAUPHINE', 'Unplanned - required', settings)).toBe(
      'Justifiable'
    )
    expect(resolveSpendingGroup('YouTube', 'Unplanned - optional', settings)).toBe('Unjustifiable')
    expect(resolveSpendingGroup('youtube', 'Digital subscriptions', settings)).toBe('Necessities')
    expect(resolveSpendingGroup('Random Store', 'Groceries', settings)).toBe('Necessities')
    expect(resolveSpendingGroup('OpenAI', 'Software and cloud', settings)).toBe('Justifiable')
    expect(resolveSpendingGroup('Uber Eats', 'Food delivery', settings)).toBe('Unjustifiable')
  })

  it('attributes cross-month refunds, bank rebates, unique meal reimbursements, sole partials, manual links, and leaves ambiguous unapplied', () => {
    const settings = createDefaultSettings()
    settings.employerReimbursementRules = [
      { payerMerchant: 'SCHNEIDER ELECTRIC IND', category: 'Restaurants and cafes', windowDays: 60 }
    ]
    settings.manualRefundLinks = { 'ref-manual': 'exp-manual' }

    const txs: CashTransaction[] = [
      // Cross-month exact refund (Stych Nov 13 -> Dec 7)
      makeTx({ transactionId: 'exp-stych', date: '2025-11-13', description: 'Stych', category: 'Education', baseAmountMinor: -22475 }),
      makeTx({ transactionId: 'ref-stych', date: '2025-12-07', description: 'Stych', category: 'Education', baseAmountMinor: 22475 }),
      // Same-day bank package rebate
      makeTx({ transactionId: 'exp-fee', date: '2025-12-17', description: 'COTISATIONS BANCAIRES', category: 'Bank fees', baseAmountMinor: -1006 }),
      makeTx({ transactionId: 'ref-fee', date: '2025-12-17', description: 'REMISE COTISATIONS', category: 'Bank fees', baseAmountMinor: 498 }),
      // Unique exact meal reimbursement within 60 days
      makeTx({ transactionId: 'exp-meal', date: '2025-11-30', description: 'Bistro Lyon', category: 'Restaurants and cafes', baseAmountMinor: -11600 }),
      makeTx({ transactionId: 'ref-meal', date: '2025-12-06', description: 'SCHNEIDER ELECTRIC IND', category: 'Restaurants and cafes', baseAmountMinor: 11600 }),
      // Sole eligible partial charge within 90 days
      makeTx({ transactionId: 'exp-partial', date: '2025-12-01', description: 'CB StoreA', category: 'Clothing and equipment', baseAmountMinor: -8000 }),
      makeTx({ transactionId: 'ref-partial', date: '2025-12-10', description: 'StoreA', category: 'Clothing and equipment', baseAmountMinor: 3000 }),
      // Ambiguous candidates -> left unapplied
      makeTx({ transactionId: 'exp-amb-1', date: '2025-12-01', description: 'Amazon', category: 'Shopping and electronics', baseAmountMinor: -199 }),
      makeTx({ transactionId: 'exp-amb-2', date: '2025-12-02', description: 'Amazon', category: 'Shopping and electronics', baseAmountMinor: -199 }),
      makeTx({ transactionId: 'ref-amb', date: '2025-12-05', description: 'Amazon', category: 'Shopping and electronics', baseAmountMinor: 199 }),
      // Manual refund link (floors debit at 0 even if credit > debit)
      makeTx({ transactionId: 'exp-manual', date: '2025-12-03', description: 'Shop X', category: 'Entertainment', baseAmountMinor: -1000 }),
      makeTx({ transactionId: 'ref-manual', date: '2025-12-04', description: 'Manual Payer', category: 'Entertainment', baseAmountMinor: 1500 })
    ]

    const { adjustedExpenseMinorById, refundLinks } = attributeRefunds(txs, settings)

    expect(adjustedExpenseMinorById['exp-stych']).toBe(0)
    expect(adjustedExpenseMinorById['exp-fee']).toBe(508)
    expect(adjustedExpenseMinorById['exp-meal']).toBe(0)
    expect(adjustedExpenseMinorById['exp-partial']).toBe(5000)
    expect(adjustedExpenseMinorById['exp-amb-1']).toBe(199)
    expect(adjustedExpenseMinorById['exp-amb-2']).toBe(199)
    expect(adjustedExpenseMinorById['exp-manual']).toBe(0)

    expect(refundLinks.find((r) => r.creditId === 'ref-fee')?.basis).toBe('Same-day bank package rebate')
    expect(refundLinks.find((r) => r.creditId === 'ref-meal')?.basis).toContain('unique exact')
    expect(refundLinks.find((r) => r.creditId === 'ref-partial')?.basis).toContain('partial')
    expect(refundLinks.find((r) => r.creditId === 'ref-amb')?.purchaseId).toBe('')
    expect(refundLinks.find((r) => r.creditId === 'ref-amb')?.basis).toBe('Multiple possible original charges')
    expect(refundLinks.find((r) => r.creditId === 'ref-manual')?.appliedMinor).toBe(1000)

    // Filtering to Dec 2025 still reflects Nov 13 refund on Nov 13 (not reducing Dec spending)
    const decAnalysis = computeSpendingAnalysis(txs, settings, {
      startDate: '2025-12-01',
      endDate: '2025-12-31'
    })
    expect(decAnalysis.justifiableMinor).toBe(5000)
    expect(decAnalysis.reductionTargets[0]).toMatchObject({
      category: 'Clothing and equipment',
      group: 'Justifiable',
      netMinor: 5000
    })
  })

  it('computes exact monthly /10 Spending Scores, coverage status, activeFrom handling, and drivers', () => {
    const settings = createDefaultSettings()
    const txs: CashTransaction[] = [
      // Oct 2026: Red 539.68, Yellow 196.76 -> 10 - 539.68/200 - 196.76/400 = 6.8097 -> 6.8
      makeTx({ transactionId: 'oct-1', date: '2026-10-10', description: 'Uber Eats', category: 'Food delivery', baseAmountMinor: -36576 }),
      makeTx({ transactionId: 'oct-2', date: '2026-10-12', description: 'Shop', category: 'Shopping and electronics', baseAmountMinor: -17392 }),
      makeTx({ transactionId: 'oct-3', date: '2026-10-15', description: 'OpenAI', category: 'Software and cloud', baseAmountMinor: -19676 }),
      // Feb 2026: Red 2123.17, Yellow 40.03 -> floored at 0.0
      makeTx({ transactionId: 'feb-1', date: '2026-02-10', description: 'Hotel', category: 'Travel and accommodation', baseAmountMinor: -212317 }),
      makeTx({ transactionId: 'feb-2', date: '2026-02-11', description: 'Book', category: 'Books and newsagents', baseAmountMinor: -4003 }),
      // Nov 2026: In progress (today = 2026-11-05)
      makeTx({ transactionId: 'nov-1', date: '2026-11-02', description: 'Carrefour', category: 'Groceries', baseAmountMinor: -5000 })
    ]

    const coverage: AccountCoverageMap = {
      'Main-EUR': { account: 'Main-EUR', firstDate: '2026-01-01', lastDate: '2026-11-05', excluded: false },
      'New-Account': {
        account: 'New-Account',
        firstDate: '2026-10-01',
        lastDate: '2026-11-05',
        activeFrom: '2026-10-01',
        excluded: false
      }
    }

    const scores = computeSpendingScores(
      txs,
      settings,
      coverage,
      { '2026-10': { recommendation: 'Cap delivery at €250' } },
      '2026-11-05'
    )

    const feb = scores.find((s) => s.month === '2026-02')!
    const oct = scores.find((s) => s.month === '2026-10')!
    const nov = scores.find((s) => s.month === '2026-11')!

    expect(feb.score).toBe(0)
    expect(feb.coverageStatus).toBe('Full month') // New-Account activeFrom 2026-10-01 doesn't make Feb partial!
    expect(oct.score).toBe(6.8)
    expect(oct.coverageStatus).toBe('Full month')
    expect(oct.recommendation).toBe('Cap delivery at €250')
    expect(oct.drivers[0]).toMatchObject({ category: 'Food delivery', group: 'Unjustifiable', netMinor: 36576 })
    expect(nov.score).toBe(10)
    expect(nov.coverageStatus).toBe('In progress')
    expect(nov.provisional).toBe(true)
  })

  it('tracks recurring merchants case-insensitively with latest charge metadata', () => {
    const rules: RecurringMerchantRule[] = [
      { id: 'r1', name: 'GEG utilities', aliases: ['GEG', 'GAZ ET ELECTRICITE DE'], cadence: 'Monthly', note: 'Advances' }
    ]
    const txs = [
      makeTx({ transactionId: 't1', date: '2026-09-05', description: 'GAZ ET ELECTRICITE DE', category: 'Utilities', baseAmountMinor: -19900 }),
      makeTx({ transactionId: 't2', date: '2026-10-05', description: 'geg', category: 'Utilities', baseAmountMinor: -3700 })
    ]
    const rec = computeRecurringMerchants(txs, rules)
    expect(rec).toHaveLength(1)
    expect(rec[0]).toMatchObject({
      name: 'GEG utilities',
      chargeCount: 2,
      netMinor: 23600,
      latestDate: '2026-10-05',
      latestMinor: 3700
    })
  })
})
