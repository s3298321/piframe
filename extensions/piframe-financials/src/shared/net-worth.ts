/**
 * Partial Balance Sheet (Net Worth) engine supporting:
 * - Dated bank/broker cash & priced portfolio holdings from Valuation
 * - Retirement, extra assets, debts, and non-cash time balances
 * - Pre-closing escrow vs. post-closing deed equity & mortgage principal roll-forward
 * - Strict `Pending inputs` & `FX unavailable` guards (never silently substituting 0).
 */

import { isValidIsoDate, roundMoney } from './money'
import { convertViaEcb, isFxDateFresh } from './valuation'
import type {
  CashTransaction,
  ComputedProperty,
  LatestQuotesFile,
  NetWorthComputed,
  NetWorthState,
  ValuationSnapshot
} from './types'

export function computeNetWorth(input: {
  state: NetWorthState
  valuation: ValuationSnapshot | null
  transactions: CashTransaction[]
  latestQuotes: LatestQuotesFile | null
  baseCurrency: string
  todayIso: string
}): NetWorthComputed {
  const { state, valuation, transactions, latestQuotes, baseCurrency, todayIso } = input
  const rawFxDate = latestQuotes?.fxDate ?? valuation?.fxDate ?? null
  const fxFresh = rawFxDate ? isFxDateFresh(rawFxDate, todayIso) : false
  const fxMap = fxFresh
    ? (latestQuotes?.fxUnitsPerEur ?? valuation?.fxUnitsPerEur ?? { EUR: 1.0 })
    : { EUR: 1.0 }
  const txById = new Map<string, CashTransaction>()
  for (const tx of transactions) {
    txById.set(tx.transactionId, tx)
  }

  const pendingReasons: string[] = []
  let hasMissingFx = Boolean(valuation?.cashHasMissingFx)
  if (valuation?.cashHasMissingFx) {
    pendingReasons.push('Cash contains a foreign-currency balance with unavailable ECB FX.')
  }

  const bankAndBrokerCash = valuation?.recordedCashBase ?? null
  const cashNote = valuation
    ? `${valuation.cash.length} dated account(s) in Valuation`
    : 'No dated cash balances recorded yet'
  const portfolioHoldings = valuation?.holdingsValuedBase ?? null
  const portfolioDate = valuation?.retrievedAt ? valuation.retrievedAt.slice(0, 10) : null
  const portfolioNote = valuation
    ? `${valuation.pricedCount} / ${valuation.totalHoldingsCount} holdings priced`
    : 'No portfolio valuation yet'

  let retirementSum = 0
  let hasRetirement = false
  let otherAssetsSum = 0
  let hasOtherAssets = false
  let otherDebtsSum = 0
  let hasOtherDebts = false
  const nonCashItems: NetWorthComputed['nonCashItems'] = []

  const evaluatedAccounts = state.additionalAccounts.map((acc) => {
    if (acc.type === 'non_cash') {
      if (acc.balance !== null && Number.isFinite(acc.balance)) {
        nonCashItems.push({
          id: acc.id,
          name: acc.name,
          balance: acc.balance,
          unit: acc.unit || 'units',
          balanceDate: acc.balanceDate,
          sourceNote: acc.sourceNote
        })
      }
      return { ...acc, baseBalance: null, fxWarning: null }
    }

    if (acc.balance === null || !Number.isFinite(acc.balance)) {
      return { ...acc, baseBalance: null, fxWarning: null }
    }

    const ccy = (acc.currency || baseCurrency).toUpperCase()
    const converted =
      acc.balance === 0 ? 0 : convertViaEcb(acc.balance, ccy, baseCurrency, fxMap)
    if (converted === null) {
      hasMissingFx = true
      const warn = `FX unavailable for ${ccy} -> ${baseCurrency}`
      pendingReasons.push(`${acc.name}: ${warn}`)
      return { ...acc, baseBalance: null, fxWarning: warn }
    }

    const baseRounded = roundMoney(converted)
    if (acc.type === 'retirement') {
      retirementSum += baseRounded
      hasRetirement = true
    } else if (acc.type === 'asset') {
      otherAssetsSum += baseRounded
      hasOtherAssets = true
    } else if (acc.type === 'debt') {
      otherDebtsSum += Math.abs(baseRounded)
      hasOtherDebts = true
    }
    return { ...acc, baseBalance: baseRounded, fxWarning: null }
  })

  // Properties (pre-closing escrow vs. post-closing deed value minus rolled-forward mortgage)
  let propertiesSum = 0
  let hasCountedProperty = false
  let hasPendingProperty = false

  const computedProperties: ComputedProperty[] = state.properties.map((prop) => {
    const isCompleted =
      Boolean(prop.closingDate) && isValidIsoDate(prop.closingDate) && prop.closingDate <= todayIso
    const stage: 'pre_closing' | 'completed' = isCompleted ? 'completed' : 'pre_closing'

    let escrowPaid: number | null = prop.escrowPaidManual
    if (prop.escrowTransactionId) {
      const linked = txById.get(prop.escrowTransactionId)
      if (linked && linked.baseAmountMinor !== null) {
        escrowPaid = roundMoney(-linked.baseAmountMinor / 100)
      }
    }

    const remainingPlanned =
      prop.plannedContributionTotal !== null && escrowPaid !== null
        ? roundMoney(prop.plannedContributionTotal - escrowPaid)
        : null

    const postedMovements = prop.mortgageLedger.filter(
      (m) => isValidIsoDate(m.postingDate) && m.postingDate <= todayIso
    )
    const totalPrincipalLogged = roundMoney(
      postedMovements.reduce((acc, m) => acc + (Number.isFinite(m.principalRepaid) ? m.principalRepaid : 0), 0)
    )

    let principalPaidSince: number | null = null
    let drawdownsSince: number | null = null
    let mortgageOutstanding: number | null = null
    let equity: number | null = null
    let pendingReason: string | null = null

    if (stage === 'pre_closing') {
      const countedValue = escrowPaid
      if (countedValue !== null) {
        propertiesSum += countedValue
        hasCountedProperty = true
      }
      return {
        id: prop.id,
        name: prop.name,
        stage,
        plannedContributionTotal: prop.plannedContributionTotal,
        escrowPaid,
        remainingPlanned,
        propertyValue: prop.propertyValue,
        statementLoanBalance: prop.statementLoanBalance,
        principalPaidSinceStatement: null,
        drawdownsSinceStatement: null,
        mortgageOutstanding: null,
        totalPrincipalLogged,
        equity: null,
        countedValue,
        pendingReason: null,
        raw: prop
      }
    }

    // Completed closing
    const hasStmtDate = Boolean(prop.statementDate) && isValidIsoDate(prop.statementDate)
    const hasValDate = Boolean(prop.valuationDate) && isValidIsoDate(prop.valuationDate)

    if (hasStmtDate) {
      const afterStmt = postedMovements.filter((m) => m.postingDate > prop.statementDate)
      principalPaidSince = roundMoney(afterStmt.reduce((acc, m) => acc + m.principalRepaid, 0))
      drawdownsSince = roundMoney(afterStmt.reduce((acc, m) => acc + m.newBorrowing, 0))
      if (
        prop.statementLoanBalance !== null &&
        prop.statementLoanBalance >= 0 &&
        prop.statementDate >= prop.closingDate &&
        prop.statementDate <= todayIso
      ) {
        const rolled = roundMoney(prop.statementLoanBalance + drawdownsSince - principalPaidSince)
        if (rolled >= 0) {
          mortgageOutstanding = rolled
        }
      }
    }

    if (
      prop.propertyValue !== null &&
      prop.propertyValue > 0 &&
      hasValDate &&
      prop.valuationDate >= prop.closingDate &&
      prop.valuationDate <= todayIso &&
      mortgageOutstanding !== null
    ) {
      equity = roundMoney(prop.propertyValue - mortgageOutstanding)
    }

    const latestMovementDate = postedMovements
      .map((m) => m.postingDate)
      .sort()
      .pop()
    const requiredReconcileFloor = [prop.closingDate, prop.statementDate, latestMovementDate]
      .filter((d): d is string => typeof d === 'string' && isValidIsoDate(d))
      .sort()
      .pop()

    if (equity === null) {
      pendingReason = `${prop.name}: complete closing valuation, statement loan balance, and dates.`
    } else if (
      !prop.cashReconciledThrough ||
      !isValidIsoDate(prop.cashReconciledThrough) ||
      prop.cashReconciledThrough > todayIso ||
      (requiredReconcileFloor && prop.cashReconciledThrough < requiredReconcileFloor)
    ) {
      pendingReason = `${prop.name}: refresh cash balances and set cashReconciledThrough >= ${requiredReconcileFloor ?? prop.closingDate} to avoid double counting.`
    }

    if (pendingReason) {
      hasPendingProperty = true
      pendingReasons.push(pendingReason)
    } else if (equity !== null) {
      propertiesSum += equity
      hasCountedProperty = true
    }

    return {
      id: prop.id,
      name: prop.name,
      stage,
      plannedContributionTotal: prop.plannedContributionTotal,
      escrowPaid,
      remainingPlanned,
      propertyValue: prop.propertyValue,
      statementLoanBalance: prop.statementLoanBalance,
      principalPaidSinceStatement: principalPaidSince,
      drawdownsSinceStatement: drawdownsSince,
      mortgageOutstanding,
      totalPrincipalLogged,
      equity,
      countedValue: equity,
      pendingReason,
      raw: prop
    }
  })

  const status: NetWorthComputed['status'] = hasPendingProperty
    ? 'pending_inputs'
    : hasMissingFx
      ? 'fx_unavailable'
      : 'ok'

  const retirementSavings = hasRetirement ? roundMoney(retirementSum) : null
  const otherAssets = hasOtherAssets ? roundMoney(otherAssetsSum) : null
  const otherDebts = hasOtherDebts ? roundMoney(otherDebtsSum) : null
  const propertiesTotal = hasCountedProperty ? roundMoney(propertiesSum) : null

  let trackedNetWorth: number | null = null
  if (status === 'ok') {
    const anyNumeric =
      bankAndBrokerCash !== null ||
      portfolioHoldings !== null ||
      retirementSavings !== null ||
      otherAssets !== null ||
      propertiesTotal !== null ||
      otherDebts !== null
    if (anyNumeric) {
      trackedNetWorth = roundMoney(
        (bankAndBrokerCash ?? 0) +
          (portfolioHoldings ?? 0) +
          (retirementSavings ?? 0) +
          (otherAssets ?? 0) +
          (propertiesTotal ?? 0) -
          (otherDebts ?? 0)
      )
    }
  }

  return {
    baseCurrency,
    status,
    pendingReasons,
    trackedNetWorth,
    bankAndBrokerCash,
    cashNote,
    portfolioHoldings,
    portfolioDate,
    portfolioNote,
    retirementSavings,
    otherAssets,
    propertiesTotal,
    otherDebts,
    nonCashItems,
    properties: computedProperties,
    additionalAccounts: evaluatedAccounts
  }
}
