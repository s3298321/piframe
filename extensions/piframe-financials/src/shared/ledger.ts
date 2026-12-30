/**
 * Ledger reconciliation engine: max-multiplicity deduplication, overlap anomaly
 * detection, deterministic classification + safe regex compilation, durable
 * overrides, 1:1 cross-account transfer matching, review queue, import-time
 * learned overrides, and Overview / Monthly cash-flow summaries.
 */

import crypto from 'node:crypto'
import { daysBetweenIso, endOfMonthIso, enumerateMonths, monthKey } from './money'
import type { ParsedRawFileResult } from './parsers'
import type {
  AccountCoverageMap,
  CashTransaction,
  CategoryBreakdownRow,
  ComparablePeriodSummary,
  ExportedCashBalance,
  FinancialsFlow,
  FinancialsSettings,
  ImportManifestEntry,
  InvestmentControl,
  InvestmentEvent,
  MonthlyCashFlowRow,
  OverviewSummary,
  ProvenanceRecord,
  QualityCheck,
  RawParsedTransaction,
  ReviewQueueItem,
  SpendingGroup,
  TransactionOverride,
  TransferMatch
} from './types'

export interface ReconciledLedgerResult {
  transactions: CashTransaction[]
  investmentEvents: InvestmentEvent[]
  transfers: TransferMatch[]
  reviewQueue: ReviewQueueItem[]
  provenance: ProvenanceRecord[]
  qualityChecks: QualityCheck[]
  investmentControls: InvestmentControl[]
  cashBalances: ExportedCashBalance[]
  manifest: ImportManifestEntry[]
  accountCoverage: AccountCoverageMap
}

interface CompiledMerchantRule {
  regex: RegExp
  category: string
}

interface CompiledAccountRule {
  accountRe: RegExp | null
  descRe: RegExp | null
  srcCatRe: RegExp | null
  direction: 'inflow' | 'outflow' | 'any'
  flow: FinancialsFlow
  category: string
  note: string
}

function compileRules(settings: FinancialsSettings): {
  merchantRules: CompiledMerchantRule[]
  accountRules: CompiledAccountRule[]
  warnings: string[]
} {
  const merchantRules: CompiledMerchantRule[] = []
  const accountRules: CompiledAccountRule[] = []
  const warnings: string[] = []

  for (const [pattern, category] of settings.merchantRules) {
    try {
      merchantRules.push({ regex: new RegExp(pattern, 'i'), category })
    } catch (err) {
      warnings.push(
        `Invalid merchantRule regex "${pattern}": ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  for (const rule of settings.accountRules) {
    try {
      accountRules.push({
        accountRe: rule.accountPattern ? new RegExp(rule.accountPattern, 'i') : null,
        descRe: rule.descriptionPattern ? new RegExp(rule.descriptionPattern, 'i') : null,
        srcCatRe: rule.sourceCategoryPattern ? new RegExp(rule.sourceCategoryPattern, 'i') : null,
        direction: rule.direction ?? 'any',
        flow: rule.flow,
        category: rule.category,
        note: rule.note ?? ''
      })
    } catch (err) {
      warnings.push(
        `Invalid accountRule "${rule.id}": ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  return { merchantRules, accountRules, warnings }
}

function matchCategory(
  tx: RawParsedTransaction,
  merchantRules: CompiledMerchantRule[],
  sourceCategoryMap: Record<string, string>
): string {
  for (const rule of merchantRules) {
    if (rule.regex.test(tx.description)) {
      return rule.category
    }
  }
  return sourceCategoryMap[tx.sourceCategory] ?? 'Uncategorized'
}

function classifyWithCompiled(
  tx: RawParsedTransaction,
  compiled: ReturnType<typeof compileRules>,
  settings: FinancialsSettings
): { flow: FinancialsFlow; category: string; note: string } {
  const d = tx.description.toLowerCase()
  const a = tx.amountMinor
  const c = tx.sourceCategory
  let flow: FinancialsFlow = a < 0 ? 'Expense' : 'Unclassified inflow'
  let category = matchCategory(tx, compiled.merchantRules, settings.sourceCategoryMap)
  let note = ''

  // User-configured explicit account rules take priority
  for (const rule of compiled.accountRules) {
    if (rule.direction === 'inflow' && a <= 0) continue
    if (rule.direction === 'outflow' && a >= 0) continue
    if (rule.accountRe && !rule.accountRe.test(tx.account)) continue
    if (rule.descRe && !rule.descRe.test(tx.description)) continue
    if (rule.srcCatRe && !rule.srcCatRe.test(tx.sourceCategory)) continue
    return { flow: rule.flow, category: rule.category, note: rule.note }
  }

  if (tx.bank === 'Caisse d’épargne') {
    if (c === 'Salaires') {
      flow = 'Income'
      category = 'Salary'
    } else if (
      d.includes('revolut') ||
      /^(vir\. vers |virement vers )?(m )?sergei kravtsov$/.test(d) ||
      d === 'sergei kravtsov'
    ) {
      flow = 'Internal transfer'
      category = 'Own-account transfer'
    } else if (c === 'Virement interne' || d.includes('xpollens')) {
      flow = 'Internal transfer'
      category = 'Savings / other own account'
    } else if (d.includes('bnp paribas') && tx.sourceDetail.toLowerCase().includes('rachat')) {
      flow = 'Investment transfer'
      category = 'BNP redemption'
      note = 'Confirm product. Redemption proceeds are not salary or investment profit.'
    } else if (d.includes('boursorama')) {
      flow = 'Unclassified outflow'
      category = 'Possible own-account funding'
      note = 'Confirm whether this card payment funded your own Boursorama account.'
    } else if (d.includes('audras')) {
      flow = 'Capital payment'
      category = 'Property deposit (provisional)'
      note = 'Confirm purpose of property-related payment.'
    } else if (
      a > 0 &&
      (['Utilities', 'Bank fees', 'Health', 'Taxes and administration'].includes(category) ||
        d.startsWith('cb '))
    ) {
      flow = 'Refund'
    } else if (a > 0 && d.includes('cse ')) {
      flow = 'Income'
      category = 'Employer benefits'
    } else if (tx.sourceType.toLowerCase().includes('retrait') || c.includes("Retrait d'especes")) {
      flow = 'Cash withdrawal'
      category = 'Uncategorized'
    } else if (c.includes('Virement emis')) {
      flow = 'Unclassified outflow'
      category = 'Transfer purpose unknown'
      note = 'Confirm purpose; excluded from classified spending.'
    }
  } else if (tx.bank === 'Revolut') {
    if (/etoro|binance|digital assets|investissement|margin trading/.test(d)) {
      flow = 'Investment transfer'
      category = 'Broker / crypto funding'
    } else if (d.includes('paiement envoyé par') && !d.includes('kravtsov')) {
      flow = 'Unclassified inflow'
      category = 'Third-party receipt'
      note = 'Confirm sale proceeds, refund or other receipt; not an own-account transfer.'
    } else if (d === 'recharge') {
      flow = 'Unclassified inflow'
      category = 'Possible investment withdrawal'
      note = 'Generic recharge; confirm originating account. Excluded from income.'
    } else if (
      c === 'Rechargez' ||
      d.startsWith('to sergei kravtsov') ||
      d.includes('paiement envoyé par m kravtsov')
    ) {
      flow = 'Internal transfer'
      category = 'Own-account transfer'
    } else if (c === 'Changes') {
      flow = 'FX transfer'
      category = 'Currency exchange'
    } else if (d.includes('cash machine')) {
      flow = 'Cash withdrawal'
      category = 'Uncategorized'
    } else if (d.includes('achievers')) {
      flow = 'Income'
      category = 'Employer benefits'
    } else if (c === 'Remboursement') {
      flow = 'Refund'
    } else if (c === 'Autres' && !d.includes('revpoints') && !d.includes('revolut travel')) {
      flow = a < 0 ? 'Unclassified outflow' : 'Unclassified inflow'
      category = 'Transfer purpose unknown'
    }
  } else {
    // Generic bank defaults
    if (a > 0 && /salary|payroll|salaire|paycheck/i.test(`${tx.description} ${tx.sourceCategory}`)) {
      flow = 'Income'
      category = 'Salary'
    } else if (/atm|cash withdrawal|retrait/i.test(`${tx.description} ${tx.sourceType}`)) {
      flow = 'Cash withdrawal'
      category = 'Uncategorized'
    } else if (a > 0 && /refund|rebate|remboursement/i.test(`${tx.description} ${tx.sourceCategory}`)) {
      flow = 'Refund'
    }
  }

  if (category === 'Uncategorized' && (flow === 'Expense' || flow === 'Refund')) {
    note = note || 'Review merchant category; amount remains included in spending.'
  }

  return { flow, category, note }
}

export function classifyTransaction(
  tx: RawParsedTransaction,
  settings: FinancialsSettings
): { flow: FinancialsFlow; category: string; note: string; configWarnings: string[] } {
  const compiled = compileRules(settings)
  const res = classifyWithCompiled(tx, compiled, settings)
  return { ...res, configWarnings: compiled.warnings }
}

function digest24(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 24)
}

function detectOverlapAnomalies(
  parsedFiles: ParsedRawFileResult[],
  qualityChecks: QualityCheck[]
): Set<string> {
  const anomalousIds = new Set<string>()
  const byAccount = new Map<
    string,
    Array<{ sourceFile: string; minDate: string; maxDate: string; ids: Set<string>; rows: RawParsedTransaction[] }>
  >()

  for (const file of parsedFiles) {
    if (file.role !== 'primary' || file.transactions.length === 0) continue
    const perAcct = new Map<string, RawParsedTransaction[]>()
    for (const tx of file.transactions) {
      const list = perAcct.get(tx.account) ?? []
      list.push(tx)
      perAcct.set(tx.account, list)
    }
    for (const [account, rows] of perAcct.entries()) {
      const sortedDates = rows.map((r) => r.date).sort()
      const entry = {
        sourceFile: file.sourceFile,
        minDate: sortedDates[0],
        maxDate: sortedDates[sortedDates.length - 1],
        ids: new Set(rows.map((r) => r.transactionId)),
        rows
      }
      const list = byAccount.get(account) ?? []
      list.push(entry)
      byAccount.set(account, list)
    }
  }

  for (const [account, files] of byAccount.entries()) {
    if (files.length < 2) continue
    for (let i = 0; i < files.length; i++) {
      for (let j = i + 1; j < files.length; j++) {
        const a = files[i]
        const b = files[j]
        const overlapStart = a.minDate > b.minDate ? a.minDate : b.minDate
        const overlapEnd = a.maxDate < b.maxDate ? a.maxDate : b.maxDate
        if (overlapStart > overlapEnd) continue

        // Strict interior or inclusive overlap rows missing from counterpart file
        for (const [src, other] of [
          [a, b],
          [b, a]
        ] as const) {
          for (const tx of src.rows) {
            if (tx.date > overlapStart && tx.date < overlapEnd && !other.ids.has(tx.transactionId)) {
              if (!anomalousIds.has(tx.transactionId)) {
                anomalousIds.add(tx.transactionId)
                qualityChecks.push({
                  check: `Overlap anomaly ${account}`,
                  sourceFile: src.sourceFile,
                  sourceRow: tx.sourceRow,
                  difference: tx.amountMinor / 100,
                  status: 'Review',
                  note: `Record ${tx.transactionId} (${tx.date} "${tx.description}") falls inside overlap window ${overlapStart}..${overlapEnd} with ${other.sourceFile} but has no matching fingerprint there.`
                })
              }
            }
          }
        }
      }
    }
  }

  return anomalousIds
}

export function reconcileLedger(input: {
  parsedFiles: ParsedRawFileResult[]
  manualTransactions: CashTransaction[]
  overrides: TransactionOverride[]
  settings: FinancialsSettings
}): ReconciledLedgerResult {
  const { parsedFiles, manualTransactions, overrides, settings } = input
  const compiled = compileRules(settings)

  const txMap = new Map<string, CashTransaction>()
  const evMap = new Map<string, InvestmentEvent>()
  const provenance: ProvenanceRecord[] = []
  const qualityChecks: QualityCheck[] = []
  const investmentControls: InvestmentControl[] = []
  const manifest: ImportManifestEntry[] = []
  const latestBalanceByAccount = new Map<string, ExportedCashBalance>()

  for (const w of compiled.warnings) {
    qualityChecks.push({
      check: 'Config regex validation',
      sourceFile: 'config/settings.json',
      sourceRow: 0,
      difference: 0,
      status: 'Review',
      note: w
    })
  }

  // Deterministic ordering by sourceFile
  const sortedFiles = [...parsedFiles].sort((a, b) => a.sourceFile.localeCompare(b.sourceFile))

  for (const file of sortedFiles) {
    manifest.push({
      file: file.sourceFile,
      sha256: file.sha256,
      adapter: file.adapter,
      bank: file.bank,
      encoding: file.encoding,
      role: file.role,
      firstDate: file.firstDate,
      lastDate: file.lastDate,
      cashTransactions: file.transactions.length,
      investmentEvents: file.investmentEvents.length
    })

    for (const qc of file.qualityChecks) qualityChecks.push(qc)
    for (const ctrl of file.investmentControls) investmentControls.push(ctrl)

    for (const cb of file.cashBalances) {
      const prev = latestBalanceByAccount.get(cb.account)
      if (!prev || cb.asOf >= prev.asOf) {
        latestBalanceByAccount.set(cb.account, cb)
      }
    }

    for (const rawTx of file.transactions) {
      provenance.push({
        recordId: rawTx.transactionId,
        sourceFile: file.sourceFile,
        sourceSha256: file.sha256,
        sourceRow: rawTx.sourceRow
      })
      if (!txMap.has(rawTx.transactionId)) {
        const cls = classifyWithCompiled(rawTx, compiled, settings)
        txMap.set(rawTx.transactionId, {
          ...rawTx,
          flow: cls.flow,
          category: cls.category,
          note: cls.note,
          overrideApplied: false,
          overrideResolved: false,
          transferGroup: '',
          matchStatus:
            cls.flow === 'Internal transfer'
              ? 'Counterpart not supplied / not matched'
              : 'Not applicable',
          month: monthKey(rawTx.date),
          inReport: true,
          reviewReason: '',
          incomeMinor: 0,
          spendingMinor: 0,
          cashWithdrawalMinor: 0,
          unclassifiedOutMinor: 0
        })
      }
    }

    for (const ev of file.investmentEvents) {
      provenance.push({
        recordId: ev.eventId,
        sourceFile: file.sourceFile,
        sourceSha256: file.sha256,
        sourceRow: ev.sourceRow
      })
      if (!evMap.has(ev.eventId)) {
        evMap.set(ev.eventId, ev)
      }
    }
  }

  const overlapAnomalyIds = detectOverlapAnomalies(sortedFiles, qualityChecks)

  // Merge manual transactions
  for (const manual of manualTransactions) {
    txMap.set(manual.transactionId, {
      ...manual,
      isManual: true,
      overrideApplied: false,
      overrideResolved: false,
      transferGroup: '',
      matchStatus:
        manual.flow === 'Internal transfer'
          ? 'Counterpart not supplied / not matched'
          : 'Not applicable',
      month: monthKey(manual.date),
      inReport: true,
      reviewReason: '',
      incomeMinor: 0,
      spendingMinor: 0,
      cashWithdrawalMinor: 0,
      unclassifiedOutMinor: 0
    })
  }

  const transactions = Array.from(txMap.values()).sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date)
    if (a.account !== b.account) return a.account.localeCompare(b.account)
    return a.transactionId.localeCompare(b.transactionId)
  })

  // Apply overrides (keyed by transactionId; always win)
  const overrideById = new Map<string, TransactionOverride>()
  for (const o of overrides) {
    if (o.transactionId) overrideById.set(o.transactionId, o)
  }

  for (const tx of transactions) {
    const o = overrideById.get(tx.transactionId)
    if (o) {
      if (o.flow) tx.flow = o.flow
      if (o.category) tx.category = o.category
      if (o.note) tx.note = o.note
      if (o.baseAmountMinorOverride !== undefined && o.baseAmountMinorOverride !== null) {
        tx.baseAmountMinor = o.baseAmountMinorOverride
      }
      tx.overrideApplied = true
      tx.overrideResolved = Boolean(o.resolved)
      tx.matchStatus =
        tx.flow === 'Internal transfer'
          ? 'Counterpart not supplied / not matched'
          : 'Not applicable'
    }
  }

  // 1:1 Cross-account transfer matching (opposite exact amountMinor, same currency, both Internal transfer, within window)
  const transfers: TransferMatch[] = []
  const outflows = transactions.filter(
    (t) => t.flow === 'Internal transfer' && t.amountMinor < 0 && t.currency === settings.baseCurrency
  )
  const inflows = transactions.filter(
    (t) => t.flow === 'Internal transfer' && t.amountMinor > 0 && t.currency === settings.baseCurrency
  )

  for (const outTx of outflows) {
    if (outTx.transferGroup) continue
    const candidates: Array<{ gap: number; id: string; tx: CashTransaction }> = []
    for (const inTx of inflows) {
      if (inTx.transferGroup) continue
      if (inTx.account === outTx.account) continue
      if (inTx.currency !== outTx.currency) continue
      if (outTx.amountMinor !== -inTx.amountMinor) continue
      const gap = Math.abs(daysBetweenIso(outTx.operationDate || outTx.date, inTx.operationDate || inTx.date))
      if (gap <= settings.transferWindowDays) {
        candidates.push({ gap, id: inTx.transactionId, tx: inTx })
      }
    }
    if (candidates.length > 0) {
      candidates.sort((a, b) => (a.gap !== b.gap ? a.gap - b.gap : a.id.localeCompare(b.id)))
      const best = candidates[0]
      const ambiguous = candidates.filter((c) => c.gap === best.gap).length > 1
      const groupId = digest24(outTx.transactionId + best.tx.transactionId)
      const status = ambiguous ? 'Matched; repeated-amount pairing' : 'Matched'
      outTx.transferGroup = groupId
      outTx.matchStatus = status
      best.tx.transferGroup = groupId
      best.tx.matchStatus = status
      transfers.push({
        transferGroup: groupId,
        outTransactionId: outTx.transactionId,
        inTransactionId: best.tx.transactionId,
        outAccount: outTx.account,
        inAccount: best.tx.account,
        outDate: outTx.date,
        inDate: best.tx.date,
        outAmountMinor: outTx.amountMinor,
        inAmountMinor: best.tx.amountMinor,
        currency: outTx.currency,
        dayGap: best.gap,
        method: `Exact opposite ${outTx.currency} amounts + own-account transfer`,
        note: ambiguous ? 'Equal-distance candidates; allocation provisional' : ''
      })
    }
  }

  // Compute account coverage map
  const accountCoverage: AccountCoverageMap = {}
  for (const tx of transactions) {
    const existing = accountCoverage[tx.account]
    const cfg = settings.accounts[tx.account]
    if (!existing) {
      accountCoverage[tx.account] = {
        account: tx.account,
        firstDate: cfg?.coverageStart || tx.date,
        lastDate: cfg?.coverageEnd || tx.date,
        activeFrom: cfg?.activeFrom,
        excluded: Boolean(cfg?.excludeFromCoverage)
      }
    } else {
      if (!cfg?.coverageStart && tx.date < existing.firstDate) existing.firstDate = tx.date
      if (!cfg?.coverageEnd && tx.date > existing.lastDate) existing.lastDate = tx.date
    }
  }

  // Determine effective report window
  const allDates = transactions.map((t) => t.date)
  const reportStart = settings.reportStart || allDates[0] || ''
  const reportEnd = settings.reportEnd || allDates[allDates.length - 1] || ''

  const reviewQueue: ReviewQueueItem[] = []
  for (const tx of transactions) {
    tx.inReport =
      (!reportStart || tx.date >= reportStart) && (!reportEnd || tx.date <= reportEnd)
    const base = tx.baseAmountMinor ?? 0
    tx.incomeMinor = tx.flow === 'Income' && tx.baseAmountMinor !== null ? base : 0
    tx.spendingMinor =
      (tx.flow === 'Expense' || tx.flow === 'Refund') && tx.baseAmountMinor !== null ? -base : 0
    tx.cashWithdrawalMinor =
      tx.flow === 'Cash withdrawal' && tx.baseAmountMinor !== null ? -base : 0
    tx.unclassifiedOutMinor =
      tx.flow === 'Unclassified outflow' && tx.baseAmountMinor !== null ? -base : 0

    const reasons: string[] = []
    if (overlapAnomalyIds.has(tx.transactionId)) {
      reasons.push('Overlap anomaly: record present in only one overlapping export')
    }
    if (tx.baseAmountMinor === null) {
      reasons.push(`Missing ${settings.baseCurrency} equivalent for ${tx.currency} transaction`)
    }
    if (tx.flow === 'Unclassified outflow' || tx.flow === 'Unclassified inflow') {
      reasons.push('Source or purpose not identified')
    }
    if (
      (tx.flow === 'Expense' || tx.flow === 'Refund') &&
      tx.category === 'Uncategorized'
    ) {
      reasons.push('Uncategorized merchant')
    }
    if (
      !settings.reviewRules.omitUnmatchedOwnAccountTransfers &&
      tx.flow === 'Internal transfer' &&
      !tx.transferGroup
    ) {
      reasons.push(tx.matchStatus)
    }
    if (!settings.reviewRules.omitCashWithdrawals && tx.flow === 'Cash withdrawal') {
      reasons.push('Cash destination unknown')
    }

    tx.reviewReason = reasons.join('; ')
    if (reasons.length > 0 && !tx.overrideResolved) {
      reviewQueue.push({
        transactionId: tx.transactionId,
        date: tx.date,
        account: tx.account,
        description: tx.description,
        baseAmountMinor: tx.baseAmountMinor,
        amountMinor: tx.amountMinor,
        currency: tx.currency,
        flow: tx.flow,
        category: tx.category,
        reason: tx.reviewReason,
        note: tx.note
      })
    }
  }

  const investmentEvents = Array.from(evMap.values()).sort((a, b) =>
    a.date !== b.date ? a.date.localeCompare(b.date) : a.eventId.localeCompare(b.eventId)
  )

  return {
    transactions,
    investmentEvents,
    transfers,
    reviewQueue,
    provenance,
    qualityChecks,
    investmentControls,
    cashBalances: Array.from(latestBalanceByAccount.values()).sort((a, b) =>
      a.account.localeCompare(b.account)
    ),
    manifest,
    accountCoverage
  }
}

/**
 * Materializes history reuse at import time so rebuilds stay 100% pure:
 * For newly added transactions whose rule classification fell back to
 * Unclassified/Uncategorized, if every existing transaction for
 * `(account, description, sign)` unambiguously agrees on `(flow, category)`,
 * returns an override to persist into `overrides.csv`.
 */
export function computeImportTimeLearnedOverrides(
  existingTransactions: CashTransaction[],
  existingOverrides: TransactionOverride[],
  newlyAddedTransactions: CashTransaction[]
): TransactionOverride[] {
  const existingOverrideIds = new Set(existingOverrides.map((o) => o.transactionId))
  const bySignature = new Map<string, Set<string>>()

  for (const tx of existingTransactions) {
    if (
      tx.flow === 'Unclassified outflow' ||
      tx.flow === 'Unclassified inflow' ||
      ((tx.flow === 'Expense' || tx.flow === 'Refund') && tx.category === 'Uncategorized')
    ) {
      continue
    }
    const sign = tx.amountMinor < 0 ? '-' : '+'
    const sig = `${tx.account}\0${tx.description.trim().toLowerCase()}\0${sign}`
    const set = bySignature.get(sig) ?? new Set<string>()
    set.add(`${tx.flow}\0${tx.category}`)
    bySignature.set(sig, set)
  }

  const learned: TransactionOverride[] = []
  for (const tx of newlyAddedTransactions) {
    if (existingOverrideIds.has(tx.transactionId)) continue
    const needsHelp =
      tx.flow === 'Unclassified outflow' ||
      tx.flow === 'Unclassified inflow' ||
      ((tx.flow === 'Expense' || tx.flow === 'Refund') && tx.category === 'Uncategorized')
    if (!needsHelp) continue

    const sign = tx.amountMinor < 0 ? '-' : '+'
    const sig = `${tx.account}\0${tx.description.trim().toLowerCase()}\0${sign}`
    const candidates = bySignature.get(sig)
    if (!candidates || candidates.size !== 1) continue

    const [flow, category] = Array.from(candidates)[0].split('\0') as [FinancialsFlow, string]
    learned.push({
      transactionId: tx.transactionId,
      flow,
      category,
      note: 'Auto-matched from prior ledger classification',
      resolved: true
    })
  }
  return learned
}

export function evaluateMonthCoverage(
  monthYm: string,
  accountCoverage: AccountCoverageMap,
  todayIso: string
): { status: 'Full month' | 'Partial' | 'In progress'; label: string } {
  const firstDay = `${monthYm}-01`
  const lastDay = endOfMonthIso(firstDay)
  const activeAccounts = Object.values(accountCoverage).filter((a) => {
    if (a.excluded) return false
    if (a.activeFrom && a.activeFrom > lastDay) return false
    return true
  })

  if (activeAccounts.length === 0) {
    return { status: 'Partial', label: 'Partial · no account coverage' }
  }

  const inProgress = lastDay > todayIso
  const covering = activeAccounts.filter((a) => a.firstDate <= firstDay && a.lastDate >= lastDay)
  if (!inProgress && covering.length === activeAccounts.length) {
    return {
      status: 'Full month',
      label:
        activeAccounts.length === 1
          ? `Full month · ${activeAccounts[0].account}`
          : `Full month · all ${activeAccounts.length} accounts`
    }
  }

  if (inProgress) {
    const parts = activeAccounts.map((a) => `${a.account} to ${a.lastDate}`)
    return { status: 'In progress', label: `In progress · ${parts.join(', ')}` }
  }

  const missing = activeAccounts.filter((a) => !(a.firstDate <= firstDay && a.lastDate >= lastDay))
  if (covering.length === 1 && activeAccounts.length > 1) {
    return { status: 'Partial', label: `Partial · ${covering[0].account} only` }
  }
  const detail = missing.map((a) =>
    a.firstDate > firstDay ? `${a.account} from ${a.firstDate}` : `${a.account} to ${a.lastDate}`
  )
  return { status: 'Partial', label: `Partial · ${detail.join(', ')}` }
}

function resolveGroupForCategory(category: string, settings: FinancialsSettings): SpendingGroup {
  const lower = category.trim().toLowerCase()
  if (lower === settings.spendingGroups.unplannedRequiredCategory.toLowerCase()) return 'Justifiable'
  if (lower === settings.spendingGroups.unplannedOptionalCategory.toLowerCase()) return 'Unjustifiable'
  if (settings.spendingGroups.necessityCategories.some((c) => c.toLowerCase() === lower)) {
    return 'Necessities'
  }
  if (settings.spendingGroups.justifiableCategories.some((c) => c.toLowerCase() === lower)) {
    return 'Justifiable'
  }
  return 'Unjustifiable'
}

export function computeOverviewAndMonthly(
  transactions: CashTransaction[],
  settings: FinancialsSettings,
  accountCoverage: AccountCoverageMap,
  todayIso: string,
  meta?: {
    investmentEventCount?: number
    matchedTransferPairs?: number
    matchedTransferVolumeMinor?: number
    runningBalanceDiscrepancies?: number
  }
): {
  overview: OverviewSummary
  monthly: MonthlyCashFlowRow[]
  categories: CategoryBreakdownRow[]
} {
  const allDates = transactions.map((t) => t.date)
  const reportStart = settings.reportStart || allDates[0] || ''
  const reportEnd = settings.reportEnd || allDates[allDates.length - 1] || ''

  const inWindow = transactions.filter(
    (t) => (!reportStart || t.date >= reportStart) && (!reportEnd || t.date <= reportEnd)
  )

  let incomeMinor = 0
  let netSpendingMinor = 0
  let cashWithdrawalsMinor = 0
  let unclassifiedOutflowsMinor = 0
  let capitalPaymentsMinor = 0
  let unclassifiedInflowsMinor = 0
  let netInvestmentOutflowMinor = 0

  const byMonth = new Map<
    string,
    {
      incomeMinor: number
      netSpendMinor: number
      cashMinor: number
      unknownOutMinor: number
      capitalMinor: number
      investmentNetOutMinor: number
    }
  >()

  const catTotals = new Map<string, { netMinor: number; count: number }>()

  for (const m of enumerateMonths(reportStart, reportEnd)) {
    byMonth.set(m, {
      incomeMinor: 0,
      netSpendMinor: 0,
      cashMinor: 0,
      unknownOutMinor: 0,
      capitalMinor: 0,
      investmentNetOutMinor: 0
    })
  }

  for (const tx of inWindow) {
    if (tx.baseAmountMinor === null) continue
    const b = tx.baseAmountMinor
    const m = tx.month
    const bucket = byMonth.get(m) ?? {
      incomeMinor: 0,
      netSpendMinor: 0,
      cashMinor: 0,
      unknownOutMinor: 0,
      capitalMinor: 0,
      investmentNetOutMinor: 0
    }
    byMonth.set(m, bucket)

    if (tx.flow === 'Income') {
      incomeMinor += b
      bucket.incomeMinor += b
    } else if (tx.flow === 'Expense' || tx.flow === 'Refund') {
      netSpendingMinor += -b
      bucket.netSpendMinor += -b
      const prev = catTotals.get(tx.category) ?? { netMinor: 0, count: 0 }
      prev.netMinor += -b
      prev.count += 1
      catTotals.set(tx.category, prev)
    } else if (tx.flow === 'Cash withdrawal') {
      cashWithdrawalsMinor += -b
      bucket.cashMinor += -b
    } else if (tx.flow === 'Unclassified outflow') {
      unclassifiedOutflowsMinor += -b
      bucket.unknownOutMinor += -b
    } else if (tx.flow === 'Capital payment') {
      capitalPaymentsMinor += -b
      bucket.capitalMinor += -b
    } else if (tx.flow === 'Unclassified inflow') {
      unclassifiedInflowsMinor += b
    } else if (tx.flow === 'Investment transfer') {
      netInvestmentOutflowMinor += -b
      bucket.investmentNetOutMinor += -b
    }
  }

  const monthly: MonthlyCashFlowRow[] = Array.from(byMonth.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([m, vals]) => {
      const cov = evaluateMonthCoverage(m, accountCoverage, todayIso)
      const isEndpointPartial =
        (reportStart && `${m}-01` < reportStart) ||
        (reportEnd && endOfMonthIso(`${m}-01`) > reportEnd)
      const isFull = cov.status === 'Full month' && !isEndpointPartial
      return {
        month: m,
        incomeMinor: vals.incomeMinor,
        netSpendMinor: vals.netSpendMinor,
        cashMinor: vals.cashMinor,
        unknownOutMinor: vals.unknownOutMinor,
        residualMinor:
          vals.incomeMinor - vals.netSpendMinor - vals.cashMinor - vals.unknownOutMinor,
        capitalMinor: vals.capitalMinor,
        investmentNetOutMinor: vals.investmentNetOutMinor,
        coverage: isFull ? 'Full month' : 'Partial month',
        coverageDetail: isEndpointPartial && cov.status === 'Full month' ? 'Partial report window' : cov.label
      }
    })

  const fullMonths = monthly.filter((m) => m.coverage === 'Full month')
  const fullMonthAvgSpendingMinor =
    fullMonths.length > 0
      ? Math.round(fullMonths.reduce((acc, m) => acc + m.netSpendMinor, 0) / fullMonths.length)
      : null

  // Comparable YoY periods (latest completed calendar month YTD across last two years)
  const comparablePeriods: ComparablePeriodSummary[] = []
  if (fullMonths.length >= 2) {
    const latestFull = fullMonths[fullMonths.length - 1].month
    const latestYear = Number(latestFull.slice(0, 4))
    const latestMo = Number(latestFull.slice(5, 7))
    const priorYear = latestYear - 1
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    const endLabel = monthNames[latestMo - 1]
    const buildYtd = (year: number): ComparablePeriodSummary => {
      const start = `${year}-01-01`
      const end = endOfMonthIso(`${year}-${String(latestMo).padStart(2, '0')}-01`)
      let inc = 0
      let spend = 0
      let cashUnk = 0
      for (const tx of transactions) {
        if (tx.baseAmountMinor === null || tx.date < start || tx.date > end) continue
        if (tx.flow === 'Income') inc += tx.baseAmountMinor
        else if (tx.flow === 'Expense' || tx.flow === 'Refund') spend += -tx.baseAmountMinor
        else if (tx.flow === 'Cash withdrawal' || tx.flow === 'Unclassified outflow') {
          cashUnk += -tx.baseAmountMinor
        }
      }
      return {
        label: latestMo === 1 ? `Jan ${year}` : `Jan–${endLabel} ${year}`,
        startDate: start,
        endDate: end,
        incomeMinor: inc,
        netSpendMinor: spend,
        cashAndUnknownMinor: cashUnk
      }
    }
    const priorPeriod = buildYtd(priorYear)
    const curPeriod = buildYtd(latestYear)
    if (priorPeriod.netSpendMinor !== 0 || priorPeriod.incomeMinor !== 0) {
      comparablePeriods.push(priorPeriod, curPeriod)
    }
  }

  const categories: CategoryBreakdownRow[] = Array.from(catTotals.entries())
    .map(([category, info]) => ({
      category,
      netMinor: info.netMinor,
      group: resolveGroupForCategory(category, settings),
      transactionCount: info.count
    }))
    .sort((a, b) => b.netMinor - a.netMinor)

  const residualMinor =
    incomeMinor - netSpendingMinor - cashWithdrawalsMinor - unclassifiedOutflowsMinor

  return {
    overview: {
      reportStart,
      reportEnd,
      baseCurrency: settings.baseCurrency,
      incomeMinor,
      netSpendingMinor,
      cashWithdrawalsMinor,
      unclassifiedOutflowsMinor,
      residualMinor,
      capitalPaymentsMinor,
      unclassifiedInflowsMinor,
      netInvestmentOutflowMinor,
      transactionCount: transactions.length,
      investmentEventCount: meta?.investmentEventCount ?? 0,
      matchedTransferPairs: meta?.matchedTransferPairs ?? 0,
      matchedTransferVolumeMinor: meta?.matchedTransferVolumeMinor ?? 0,
      runningBalanceDiscrepancies: meta?.runningBalanceDiscrepancies ?? 0,
      fullMonthAvgSpendingMinor,
      comparablePeriods
    },
    monthly,
    categories
  }
}
