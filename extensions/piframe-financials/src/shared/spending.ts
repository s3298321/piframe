/**
 * Spending analysis engine: configurable Necessities / Justifiable / Unjustifiable
 * classification, purchase-date refund attribution, monthly /10 Spending Score
 * with coverage & category drivers, and recurring merchant tracking.
 */

import { evaluateMonthCoverage } from './ledger'
import { daysBetweenIso, enumerateMonths, round1 } from './money'
import type {
  AccountCoverageMap,
  CashTransaction,
  FinancialsSettings,
  MonthlySpendingGroupRow,
  RecurringMerchantRule,
  RecurringMerchantSummary,
  ReductionTargetRow,
  RefundAttributionRow,
  SpendingAnalysisSummary,
  SpendingGroup,
  SpendingScoreCategoryDriver,
  SpendingScoreNote,
  SpendingScoreRow
} from './types'

function normalizeMerchantName(description: string): string {
  const upper = description.trim().toUpperCase()
  return upper.startsWith('CB ') ? upper.slice(3).trim() : upper
}

export function resolveSpendingGroup(
  merchant: string,
  category: string,
  settings: FinancialsSettings
): SpendingGroup {
  const cfg = settings.spendingGroups
  const catLower = category.trim().toLowerCase()
  if (catLower === cfg.unplannedRequiredCategory.trim().toLowerCase()) {
    return 'Justifiable'
  }
  if (catLower === cfg.unplannedOptionalCategory.trim().toLowerCase()) {
    return 'Unjustifiable'
  }
  const merchantUpper = merchant.trim().toUpperCase()
  if (cfg.necessityMerchants.some((m) => m.trim().toUpperCase() === merchantUpper)) {
    return 'Necessities'
  }
  if (cfg.necessityCategories.some((c) => c.trim().toLowerCase() === catLower)) {
    return 'Necessities'
  }
  if (cfg.justifiableCategories.some((c) => c.trim().toLowerCase() === catLower)) {
    return 'Justifiable'
  }
  return 'Unjustifiable'
}

export function attributeRefunds(
  transactions: CashTransaction[],
  settings: FinancialsSettings
): {
  adjustedExpenseMinorById: Record<string, number>
  refundLinks: RefundAttributionRow[]
} {
  const debits = transactions.filter(
    (t) => t.flow === 'Expense' && t.baseAmountMinor !== null && t.baseAmountMinor < 0
  )
  const debitById = new Map<string, CashTransaction>()
  const available: Record<string, number> = {}
  for (const d of debits) {
    debitById.set(d.transactionId, d)
    available[d.transactionId] = -(d.baseAmountMinor as number)
  }

  const refunds = transactions
    .filter((t) => t.flow === 'Refund' && t.baseAmountMinor !== null && t.baseAmountMinor > 0)
    .sort((a, b) => (a.date !== b.date ? a.date.localeCompare(b.date) : a.transactionId.localeCompare(b.transactionId)))

  const rebatePairs = settings.rebatePairs.map((p) => ({
    rebate: normalizeMerchantName(p.rebateMerchant),
    charge: normalizeMerchantName(p.chargeMerchant),
    sameDayOnly: p.sameDayOnly
  }))
  const empRules = settings.employerReimbursementRules.map((r) => ({
    payer: normalizeMerchantName(r.payerMerchant),
    category: r.category.trim().toLowerCase(),
    windowDays: r.windowDays
  }))

  const refundLinks: RefundAttributionRow[] = []

  // First pass: apply explicit manual refund links so they reserve capacity first
  const manualCreditIds = new Set<string>()
  for (const credit of refunds) {
    const manualTargetId = settings.manualRefundLinks[credit.transactionId]
    if (!manualTargetId) continue
    const target = debitById.get(manualTargetId)
    if (!target) continue
    manualCreditIds.add(credit.transactionId)
    const creditAmt = credit.baseAmountMinor as number
    const applied = Math.min(available[target.transactionId] ?? 0, creditAmt)
    available[target.transactionId] = Math.max(0, (available[target.transactionId] ?? 0) - applied)
    refundLinks.push({
      creditId: credit.transactionId,
      refundDate: credit.date,
      payer: credit.description,
      creditMinor: creditAmt,
      purchaseDate: target.date,
      purchaseId: target.transactionId,
      appliedMinor: applied,
      basis: 'Manual refund link'
    })
  }

  // Second pass: automatic deterministic matching
  for (const credit of refunds) {
    if (manualCreditIds.has(credit.transactionId)) continue
    const amount = credit.baseAmountMinor as number
    const merchant = normalizeMerchantName(credit.description)
    const rebateRule = rebatePairs.find((p) => p.rebate === merchant)
    const empRule = empRules.find(
      (r) => r.payer === merchant && r.category === credit.category.trim().toLowerCase()
    )

    const candidates: CashTransaction[] = []
    const partialCandidates: CashTransaction[] = []

    for (const debit of debits) {
      const days = daysBetweenIso(debit.date, credit.date)
      if (days < 0 || days > 90) continue
      if (debit.category !== credit.category) continue
      const balance = available[debit.transactionId] ?? 0
      const debitMerchant = normalizeMerchantName(debit.description)
      const originalDebitAmt = -(debit.baseAmountMinor as number)

      if (rebateRule) {
        const dayOk = rebateRule.sameDayOnly ? days === 0 : days <= 90
        if (
          debit.account === credit.account &&
          debitMerchant === rebateRule.charge &&
          dayOk &&
          balance >= amount
        ) {
          candidates.push(debit)
        }
      } else if (empRule) {
        if (days <= empRule.windowDays && balance === amount && originalDebitAmt === amount) {
          candidates.push(debit)
        }
      } else {
        if (
          debitMerchant === merchant &&
          debit.account === credit.account &&
          balance === amount &&
          originalDebitAmt === amount
        ) {
          candidates.push(debit)
        }
        if (
          debitMerchant === merchant &&
          debit.account === credit.account &&
          days > 0 &&
          days <= 90 &&
          balance > amount
        ) {
          partialCandidates.push(debit)
        }
      }
    }

    let isPartial = false
    let pool = candidates
    if (pool.length === 0 && partialCandidates.length === 1) {
      isPartial = true
      pool = partialCandidates
    }

    const signatures = new Set(
      pool.map(
        (r) =>
          `${r.date}\0${r.account}\0${normalizeMerchantName(r.description)}\0${r.category}\0${r.baseAmountMinor}`
      )
    )

    let matched: CashTransaction | null = null
    let reason = 'Awaiting receipt or original charge'
    let applied = 0

    if (signatures.size === 1 && pool.length > 0) {
      matched = [...pool].sort((a, b) => a.transactionId.localeCompare(b.transactionId))[0]
      applied = Math.min(available[matched.transactionId] ?? 0, amount)
      available[matched.transactionId] = Math.max(0, (available[matched.transactionId] ?? 0) - applied)
      reason = rebateRule
        ? 'Same-day bank package rebate'
        : empRule
          ? `Inferred: unique exact ${empRule.category.includes('restaurant') ? 'meal' : 'reimbursement'} amount within ${empRule.windowDays} days`
          : isPartial
            ? 'Inferred: sole eligible same-merchant charge (partial)'
            : 'Same merchant, account, category and exact amount'
    } else if (signatures.size > 1) {
      reason = 'Multiple possible original charges'
    }

    refundLinks.push({
      creditId: credit.transactionId,
      refundDate: credit.date,
      payer: credit.description,
      creditMinor: amount,
      purchaseDate: matched?.date ?? '',
      purchaseId: matched?.transactionId ?? '',
      appliedMinor: applied,
      basis: reason
    })
  }

  refundLinks.sort((a, b) =>
    a.refundDate !== b.refundDate
      ? a.refundDate.localeCompare(b.refundDate)
      : a.creditId.localeCompare(b.creditId)
  )

  return { adjustedExpenseMinorById: available, refundLinks }
}

export function computeSpendingAnalysis(
  transactions: CashTransaction[],
  settings: FinancialsSettings,
  range?: { startDate?: string; endDate?: string }
): SpendingAnalysisSummary {
  const { adjustedExpenseMinorById, refundLinks } = attributeRefunds(transactions, settings)

  const allDates = transactions.map((t) => t.date).sort()
  const startDate = range?.startDate || allDates[0] || ''
  const endDate = range?.endDate || allDates[allDates.length - 1] || ''

  const byMonth = new Map<string, [number, number, number]>()
  for (const m of enumerateMonths(startDate, endDate)) {
    byMonth.set(m, [0, 0, 0])
  }

  const targetBuckets = new Map<
    string,
    { category: string; group: 'Justifiable' | 'Unjustifiable'; netMinor: number; count: number }
  >()

  let necessitiesMinor = 0
  let justifiableMinor = 0
  let unjustifiableMinor = 0

  for (const tx of transactions) {
    if (tx.flow !== 'Expense' || tx.baseAmountMinor === null || tx.baseAmountMinor >= 0) continue
    if (startDate && tx.date < startDate) continue
    if (endDate && tx.date > endDate) continue

    const netAmt = adjustedExpenseMinorById[tx.transactionId] ?? 0
    if (netAmt <= 0) continue

    const grp = resolveSpendingGroup(tx.description, tx.category, settings)
    const arr = byMonth.get(tx.month) ?? [0, 0, 0]
    byMonth.set(tx.month, arr)

    if (grp === 'Necessities') {
      arr[0] += netAmt
      necessitiesMinor += netAmt
    } else if (grp === 'Justifiable') {
      arr[1] += netAmt
      justifiableMinor += netAmt
      const key = `Justifiable\0${tx.category}`
      const prev = targetBuckets.get(key) ?? {
        category: tx.category,
        group: 'Justifiable',
        netMinor: 0,
        count: 0
      }
      prev.netMinor += netAmt
      prev.count += 1
      targetBuckets.set(key, prev)
    } else {
      arr[2] += netAmt
      unjustifiableMinor += netAmt
      const key = `Unjustifiable\0${tx.category}`
      const prev = targetBuckets.get(key) ?? {
        category: tx.category,
        group: 'Unjustifiable',
        netMinor: 0,
        count: 0
      }
      prev.netMinor += netAmt
      prev.count += 1
      targetBuckets.set(key, prev)
    }
  }

  const monthly: MonthlySpendingGroupRow[] = Array.from(byMonth.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, [nec, just, unj]]) => ({
      month,
      necessitiesMinor: nec,
      justifiableMinor: just,
      unjustifiableMinor: unj,
      totalMinor: nec + just + unj
    }))

  const reductionTargets: ReductionTargetRow[] = Array.from(targetBuckets.values())
    .map((b) => ({
      category: b.category,
      group: b.group,
      netMinor: b.netMinor,
      transactionCount: b.count
    }))
    .sort((a, b) => b.netMinor - a.netMinor)

  return {
    startDate,
    endDate,
    necessitiesMinor,
    justifiableMinor,
    unjustifiableMinor,
    yellowPlusRedMinor: justifiableMinor + unjustifiableMinor,
    totalMinor: necessitiesMinor + justifiableMinor + unjustifiableMinor,
    monthly,
    reductionTargets,
    refunds: refundLinks
  }
}

export function computeSpendingScores(
  transactions: CashTransaction[],
  settings: FinancialsSettings,
  accountCoverage: AccountCoverageMap,
  notesByMonth: Record<string, SpendingScoreNote>,
  todayIso: string
): SpendingScoreRow[] {
  if (transactions.length === 0) return []
  const { adjustedExpenseMinorById } = attributeRefunds(transactions, settings)

  const dates = transactions.map((t) => t.date).sort()
  const months = enumerateMonths(dates[0], dates[dates.length - 1])

  const totals = new Map<string, { nec: number; yel: number; red: number }>()
  const driverMaps = new Map<
    string,
    Map<string, { category: string; group: 'Justifiable' | 'Unjustifiable'; netMinor: number; count: number }>
  >()

  for (const m of months) {
    totals.set(m, { nec: 0, yel: 0, red: 0 })
    driverMaps.set(m, new Map())
  }

  for (const tx of transactions) {
    if (tx.flow !== 'Expense' || tx.baseAmountMinor === null || tx.baseAmountMinor >= 0) continue
    const netAmt = adjustedExpenseMinorById[tx.transactionId] ?? 0
    if (netAmt <= 0) continue

    const bucket = totals.get(tx.month)
    const dMap = driverMaps.get(tx.month)
    if (!bucket || !dMap) continue

    const grp = resolveSpendingGroup(tx.description, tx.category, settings)
    if (grp === 'Necessities') {
      bucket.nec += netAmt
    } else if (grp === 'Justifiable') {
      bucket.yel += netAmt
      const key = `Justifiable\0${tx.category}`
      const prev = dMap.get(key) ?? { category: tx.category, group: 'Justifiable', netMinor: 0, count: 0 }
      prev.netMinor += netAmt
      prev.count += 1
      dMap.set(key, prev)
    } else {
      bucket.red += netAmt
      const key = `Unjustifiable\0${tx.category}`
      const prev = dMap.get(key) ?? { category: tx.category, group: 'Unjustifiable', netMinor: 0, count: 0 }
      prev.netMinor += netAmt
      prev.count += 1
      dMap.set(key, prev)
    }
  }

  const maxScore = settings.spendingScore.maxScore || 10
  const redUnit = settings.spendingScore.redPenaltyUnit > 0 ? settings.spendingScore.redPenaltyUnit : 200
  const yellowUnit = settings.spendingScore.yellowPenaltyUnit > 0 ? settings.spendingScore.yellowPenaltyUnit : 400

  return months.map((month) => {
    const t = totals.get(month) ?? { nec: 0, yel: 0, red: 0 }
    const rawScore = maxScore - t.red / 100 / redUnit - t.yel / 100 / yellowUnit
    const score = round1(Math.max(0, rawScore))
    const cov = evaluateMonthCoverage(month, accountCoverage, todayIso)
    const drivers: SpendingScoreCategoryDriver[] = Array.from(driverMaps.get(month)?.values() ?? []).sort(
      (a, b) => b.netMinor - a.netMinor
    )
    return {
      month,
      score,
      redMinor: t.red,
      yellowMinor: t.yel,
      necessitiesMinor: t.nec,
      coverageStatus: cov.status,
      coverageLabel: cov.label,
      provisional: cov.status !== 'Full month',
      recommendation: notesByMonth[month]?.recommendation ?? '',
      drivers
    }
  })
}

export function computeRecurringMerchants(
  transactions: CashTransaction[],
  rules: RecurringMerchantRule[]
): RecurringMerchantSummary[] {
  return rules.map((rule) => {
    const aliasSet = new Set(rule.aliases.map((a) => a.trim().toLowerCase()).filter(Boolean))
    let chargeCount = 0
    let netMinor = 0
    let latestDate: string | null = null
    let latestMinor: number | null = null

    for (const tx of transactions) {
      if (tx.flow !== 'Expense' && tx.flow !== 'Refund') continue
      if (tx.baseAmountMinor === null) continue
      const desc = tx.description.trim().toLowerCase()
      if (!aliasSet.has(desc)) continue
      chargeCount += 1
      netMinor += -tx.baseAmountMinor
      if (!latestDate || tx.date >= latestDate) {
        latestDate = tx.date
        latestMinor = -tx.baseAmountMinor
      }
    }

    return {
      id: rule.id,
      name: rule.name,
      aliases: rule.aliases,
      cadence: rule.cadence,
      note: rule.note,
      chargeCount,
      netMinor,
      latestDate,
      latestMinor
    }
  })
}
