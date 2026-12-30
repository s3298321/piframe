/**
 * Configurable multi-month Projected Net Worth planner:
 * - Multi-loan monthly amortization with per-loan fixed rate, P&I, debit start date & stepped insurance
 * - Reserve-gated monthly investment contributions
 * - Exact actual-vs-target checks from Spending Score & Ledger Salary
 */

import { addMonthsIso, daysInMonth, endOfMonthIso, round1, roundMoney } from './money'
import type {
  CashTransaction,
  FinancialsSettings,
  NetWorthComputed,
  ProjectionComputed,
  ProjectionMonthColumn,
  ProjectionState,
  SpendingScoreRow
} from './types'

export function computeProjection(input: {
  state: ProjectionState
  transactions: CashTransaction[]
  spendingScores: SpendingScoreRow[]
  settings: FinancialsSettings
}): ProjectionComputed {
  const { state, transactions, spendingScores, settings } = input
  const horizon = Math.max(1, Math.min(60, Math.round(state.horizonMonths || 12)))

  // Month 1 begins on the 1st of the month following openingDate
  const openingDate = state.openingDate || new Date().toISOString().slice(0, 10)
  const openingMonthStart = `${openingDate.slice(0, 7)}-01`
  const firstPlanMonthStart = addMonthsIso(openingMonthStart, 1)

  const closingMonthStart = state.closingDate
    ? `${state.closingDate.slice(0, 7)}-01`
    : openingMonthStart
  const insuranceYear2Start = addMonthsIso(closingMonthStart, 12)

  const provisionsTotal = roundMoney(
    state.provisions.reduce((acc, p) => acc + (Number.isFinite(p.monthlyAmount) ? p.monthlyAmount : 0), 0)
  )
  const openingDebtTotal = roundMoney(
    state.loans.reduce((acc, l) => acc + (Number.isFinite(l.openingBalance) ? l.openingBalance : 0), 0)
  )
  const openingHomeEquity = roundMoney(state.openingPropertyValue - openingDebtTotal)
  const openingTrackedWealth = roundMoney(
    state.openingCash + state.openingPortfolio + state.openingRetirement + openingHomeEquity
  )

  const regularMortgageYear1 = roundMoney(
    state.loans.reduce((acc, l) => acc + l.monthlyPI + l.insuranceYear1, 0)
  )
  const reserveTarget = Math.ceil(
    Math.max(
      state.minLiquidReserve,
      state.reserveMonths * (state.greenLivingTarget + provisionsTotal + regularMortgageYear1)
    )
  )
  const monthlySurplusAfterCaps = roundMoney(
    state.monthlyIncomeTarget -
      state.greenLivingTarget -
      provisionsTotal -
      regularMortgageYear1 -
      state.yellowTarget -
      state.redTarget
  )

  const redUnit = settings.spendingScore.redPenaltyUnit > 0 ? settings.spendingScore.redPenaltyUnit : 200
  const yellowUnit =
    settings.spendingScore.yellowPenaltyUnit > 0 ? settings.spendingScore.yellowPenaltyUnit : 400
  const targetSpendingScore = round1(
    Math.max(0, (settings.spendingScore.maxScore || 10) - state.redTarget / redUnit - state.yellowTarget / yellowUnit)
  )

  // Index actuals by YYYY-MM
  const scoreByMonth = new Map<string, SpendingScoreRow>()
  for (const s of spendingScores) scoreByMonth.set(s.month, s)

  const salaryMinorByMonth = new Map<string, number>()
  const salaryCountByMonth = new Map<string, number>()
  for (const tx of transactions) {
    if (tx.flow === 'Income' && tx.category === 'Salary' && tx.baseAmountMinor !== null) {
      salaryMinorByMonth.set(tx.month, (salaryMinorByMonth.get(tx.month) ?? 0) + tx.baseAmountMinor)
      salaryCountByMonth.set(tx.month, (salaryCountByMonth.get(tx.month) ?? 0) + 1)
    }
  }

  let prevCash = state.openingCash
  let prevPortfolio = state.openingPortfolio
  let prevTrackedWealth = openingTrackedWealth
  let cumulativeInvested = 0
  let cumulativePrincipalPaid = 0
  const loanBalances = new Map<string, number>()
  for (const l of state.loans) {
    loanBalances.set(l.id, l.openingBalance)
  }

  const annualReturnRate = (state.annualPortfolioReturnPct || 0) / 100
  const months: ProjectionMonthColumn[] = []

  for (let i = 0; i < horizon; i++) {
    const monthStart = addMonthsIso(firstPlanMonthStart, i)
    const monthEnd = endOfMonthIso(monthStart)
    const ym = monthStart.slice(0, 7)
    const ov = state.monthOverrides[ym]

    const incomeTarget = roundMoney(ov?.income ?? state.monthlyIncomeTarget)
    const greenTarget = roundMoney(ov?.greenLiving ?? state.greenLivingTarget)
    const yellowTarget = roundMoney(ov?.yellowCap ?? state.yellowTarget)
    const redTarget = roundMoney(ov?.redCap ?? state.redTarget)
    const provMonth = roundMoney(ov?.provisions ?? provisionsTotal)

    // Amortize each loan independently
    let piPaymentTotal = 0
    let insuranceTotal = 0
    let principalThisMonth = 0
    let totalOutstandingAfter = 0
    const loanBalancesSnapshot: Record<string, number> = {}

    for (const loan of state.loans) {
      const prevBal = loanBalances.get(loan.id) ?? 0
      const activeLoan = prevBal > 0
      const rate = (loan.annualRatePct || 0) / 100
      let newBal = prevBal

      if (activeLoan && (!loan.firstDebitDate || monthEnd >= loan.firstDebitDate)) {
        const monthlyInterest = roundMoney((prevBal * rate) / 12)
        const due = Math.min(roundMoney(prevBal + monthlyInterest), loan.monthlyPI)
        piPaymentTotal += due
        newBal = Math.max(0, roundMoney(prevBal + monthlyInterest - due))
        principalThisMonth += roundMoney(prevBal - newBal)
      }

      if (activeLoan) {
        const ins = monthEnd < insuranceYear2Start ? loan.insuranceYear1 : loan.insuranceYear2
        insuranceTotal += ins
      }

      loanBalances.set(loan.id, newBal)
      loanBalancesSnapshot[loan.id] = newBal
      totalOutstandingAfter += newBal
    }

    const mortgageInclInsurance = roundMoney(piPaymentTotal + insuranceTotal)
    const totalSpendingAndDues = roundMoney(
      greenTarget + yellowTarget + redTarget + provMonth + mortgageInclInsurance
    )
    const cashLeftBeforeInvesting = roundMoney(incomeTarget - totalSpendingAndDues)
    const investTarget = roundMoney(
      Math.max(
        0,
        Math.min(
          state.monthlyInvestmentCeiling,
          prevCash + cashLeftBeforeInvesting - reserveTarget,
          cashLeftBeforeInvesting
        )
      )
    )

    const endCash = roundMoney(prevCash + cashLeftBeforeInvesting - investTarget)
    cumulativeInvested = roundMoney(cumulativeInvested + investTarget)
    const growthFactor = Math.pow(1 + annualReturnRate, daysInMonth(ym) / 365)
    const endPortfolio = roundMoney(prevPortfolio * growthFactor + investTarget)
    const endRetirement = roundMoney(state.openingRetirement)

    principalThisMonth = roundMoney(principalThisMonth)
    cumulativePrincipalPaid = roundMoney(cumulativePrincipalPaid + principalThisMonth)
    const mortgageOutstanding = roundMoney(totalOutstandingAfter)
    const homeEquity = roundMoney(state.openingPropertyValue - mortgageOutstanding)
    const trackedNetWorth = roundMoney(endCash + endPortfolio + endRetirement + homeEquity)
    const netWorthGainSinceOpening = roundMoney(trackedNetWorth - openingTrackedWealth)
    const netWorthGainThisMonth = roundMoney(trackedNetWorth - prevTrackedWealth)
    const cashAboveReserve = roundMoney(endCash - reserveTarget)

    // Actuals vs. targets
    const scoreRow = scoreByMonth.get(ym)
    const actualYellow = scoreRow ? roundMoney(scoreRow.yellowMinor / 100) : null
    const actualRed = scoreRow ? roundMoney(scoreRow.redMinor / 100) : null
    let spendingCapCheck: ProjectionMonthColumn['spendingCapCheck'] = null
    if (actualYellow !== null && actualRed !== null && scoreRow) {
      if (actualYellow > yellowTarget || actualRed > redTarget) {
        spendingCapCheck = 'Over cap'
      } else if (scoreRow.coverageStatus === 'Full month') {
        spendingCapCheck = 'Within caps'
      } else {
        spendingCapCheck = 'Partial month'
      }
    }

    const hasSalary = (salaryCountByMonth.get(ym) ?? 0) > 0
    const actualSalary = hasSalary ? roundMoney((salaryMinorByMonth.get(ym) ?? 0) / 100) : null
    const salaryTargetCheck: ProjectionMonthColumn['salaryTargetCheck'] =
      actualSalary === null ? null : actualSalary >= incomeTarget ? 'Met' : 'Below target'

    const rawActInv = state.actualNetInvestedByMonth[ym]
    const actualNetInvested =
      rawActInv !== undefined && rawActInv !== null && Number.isFinite(rawActInv)
        ? roundMoney(rawActInv)
        : null
    const investmentTargetCheck: ProjectionMonthColumn['investmentTargetCheck'] =
      actualNetInvested === null ? null : actualNetInvested >= investTarget ? 'Met' : 'Below target'

    months.push({
      month: ym,
      incomeTarget,
      greenTarget,
      yellowTarget,
      redTarget,
      provisionsTotal: provMonth,
      mortgageInclInsurance,
      totalSpendingAndDues,
      cashLeftBeforeInvesting,
      investTarget,
      endCash,
      cumulativeInvested,
      endPortfolio,
      endRetirement,
      principalPaidThisMonth: principalThisMonth,
      cumulativePrincipalPaid,
      mortgageOutstanding,
      loanBalancesById: loanBalancesSnapshot,
      homeEquity,
      trackedNetWorth,
      netWorthGainSinceOpening,
      netWorthGainThisMonth,
      cashAboveReserve,
      actualYellow,
      actualRed,
      spendingCapCheck,
      actualSalary,
      salaryTargetCheck,
      actualNetInvested,
      investmentTargetCheck
    })

    prevCash = endCash
    prevPortfolio = endPortfolio
    prevTrackedWealth = trackedNetWorth
  }

  const lastMonth = months[months.length - 1]
  const firstInvest = months.find((m) => m.investTarget > 0)
  const stressTestSurplus =
    state.stressTestIncome !== null && Number.isFinite(state.stressTestIncome)
      ? roundMoney(monthlySurplusAfterCaps - state.monthlyIncomeTarget + state.stressTestIncome)
      : null

  return {
    baseCurrency: settings.baseCurrency,
    openingHomeEquity,
    openingTrackedWealth,
    provisionsTotal,
    reserveTarget,
    monthlySurplusAfterCaps,
    targetSpendingScore,
    openingGapToMinimum: roundMoney(Math.max(0, state.minLiquidReserve - state.openingCash)),
    cashAfterShock: roundMoney(state.openingCash - state.shockAmount),
    firstInvestmentMonth: firstInvest?.month ?? null,
    totalPlannedContributions: lastMonth?.cumulativeInvested ?? 0,
    cumulativePrincipalPaid: lastMonth?.cumulativePrincipalPaid ?? 0,
    endingHomeEquity: lastMonth?.homeEquity ?? openingHomeEquity,
    endingCash: lastMonth?.endCash ?? state.openingCash,
    endingTrackedNetWorth: lastMonth?.trackedNetWorth ?? openingTrackedWealth,
    stressTestSurplus,
    months
  }
}

export function seedProjectionFromNetWorth(
  current: ProjectionState,
  netWorth: NetWorthComputed,
  todayIso: string
): ProjectionState {
  const completedProps = netWorth.properties.filter((p) => p.stage === 'completed')
  const propValueSum = completedProps.reduce((acc, p) => acc + (p.propertyValue ?? 0), 0)
  return {
    ...current,
    openingDate: todayIso,
    openingCash: netWorth.bankAndBrokerCash ?? current.openingCash,
    openingPortfolio: netWorth.portfolioHoldings ?? current.openingPortfolio,
    openingRetirement: netWorth.retirementSavings ?? current.openingRetirement,
    openingPropertyValue: propValueSum > 0 ? roundMoney(propValueSum) : current.openingPropertyValue
  }
}
