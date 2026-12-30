/**
 * Portfolio holdings reconstruction (1e8 nanounit precision), confirmed snapshot
 * overlay, realized P&L control checks, and direction-aware CFD reconciliation.
 */

import { nanoToNumber, numberToNano, roundMoney } from './money'
import type {
  CfdClosedTrade,
  CfdFee,
  CfdReconciliation,
  CfdSignAuditRow,
  CfdSignAuditSummary,
  HoldingSnapshot,
  InferredPosition,
  InvestmentControl,
  InvestmentControlResult,
  InvestmentEvent,
  MergedHolding
} from './types'

export function reconstructPositions(events: InvestmentEvent[]): InferredPosition[] {
  const buckets = new Map<
    string,
    {
      assetClass: 'Stocks' | 'Crypto'
      instrument: string
      boughtNano: bigint
      soldNano: bigint
      stakingNano: bigint
      firstAcq: string | null
      latestDate: string | null
    }
  >()

  for (const ev of events) {
    if (ev.assetClass === 'CFD' || ev.event === 'Dividend' || ev.event === 'Other broker event') {
      continue
    }
    const sym = ev.symbol || ev.instrument.split(/\s+/).pop() || ev.instrument
    const key = `${ev.assetClass}\0${sym}`
    const b = buckets.get(key) ?? {
      assetClass: ev.assetClass,
      instrument: sym,
      boughtNano: 0n,
      soldNano: 0n,
      stakingNano: 0n,
      firstAcq: null,
      latestDate: null
    }
    const qNano = BigInt(ev.quantityNano)
    if (ev.event === 'Acquisition') {
      b.boughtNano += qNano
      if (!b.firstAcq || ev.date < b.firstAcq) b.firstAcq = ev.date
    } else if (ev.event === 'Sale') {
      b.soldNano += qNano < 0n ? -qNano : qNano
    } else if (ev.event === 'Staking') {
      b.stakingNano += qNano
    }
    if (!b.latestDate || ev.date > b.latestDate) b.latestDate = ev.date
    buckets.set(key, b)
  }

  return Array.from(buckets.values())
    .sort((a, b) =>
      a.assetClass !== b.assetClass
        ? a.assetClass.localeCompare(b.assetClass)
        : a.instrument.localeCompare(b.instrument)
    )
    .map((b) => {
      const netNano = b.boughtNano - b.soldNano + b.stakingNano
      return {
        assetClass: b.assetClass,
        instrument: b.instrument,
        bought: nanoToNumber(b.boughtNano),
        sold: nanoToNumber(b.soldNano),
        stakingUnits: nanoToNumber(b.stakingNano),
        inferredUnits: nanoToNumber(netNano),
        inferredUnitsNano: netNano.toString(),
        firstAcquisitionDate: b.firstAcq,
        latestEventDate: b.latestDate
      }
    })
}

export function mergeHoldings(
  inferred: InferredPosition[],
  events: InvestmentEvent[],
  snapshots: HoldingSnapshot[],
  reportEnd: string
): MergedHolding[] {
  const byKey = new Map<string, MergedHolding>()
  const latestEventDateByInstrument = new Map<string, string>()

  for (const ev of events) {
    if (ev.assetClass === 'CFD' || ev.event === 'Dividend') continue
    const sym = ev.symbol || ev.instrument.split(/\s+/).pop() || ev.instrument
    const prev = latestEventDateByInstrument.get(sym)
    if (!prev || ev.date > prev) latestEventDateByInstrument.set(sym, ev.date)
  }

  for (const pos of inferred) {
    const netNano = BigInt(pos.inferredUnitsNano)
    if (netNano === 0n) continue
    const key = `Revolut\0${pos.instrument}`
    byKey.set(key, {
      account: 'Revolut',
      assetClass: pos.assetClass,
      instrument: pos.instrument,
      units: pos.inferredUnits,
      unitsNano: pos.inferredUnitsNano,
      basis: 'inferred',
      unitsAsOf: pos.latestEventDate || reportEnd || '',
      splitCheckAfter: pos.firstAcquisitionDate || reportEnd || '',
      costBasisBase: null,
      staleSnapshotWarning: null
    })
  }

  const sortedSnapshots = [...snapshots].sort((a, b) => a.asOf.localeCompare(b.asOf))
  for (const snap of sortedSnapshots) {
    const key = `${snap.account}\0${snap.instrument}`
    const existing = byKey.get(key)
    const unitsNano = numberToNano(snap.units)
    const latestBrokerEvent =
      snap.account === 'Revolut' ? latestEventDateByInstrument.get(snap.instrument) : undefined
    const staleWarning =
      latestBrokerEvent && latestBrokerEvent > snap.asOf
        ? `Broker events exist through ${latestBrokerEvent} after confirmed snapshot (${snap.asOf}) — update snapshot to reconcile.`
        : null

    byKey.set(key, {
      account: snap.account,
      assetClass: existing?.assetClass ?? 'Stocks',
      instrument: snap.instrument,
      units: snap.units,
      unitsNano: unitsNano.toString(),
      basis: 'confirmed',
      unitsAsOf: snap.asOf,
      splitCheckAfter: snap.asOf,
      costBasisBase: snap.costBasisBase ?? null,
      staleSnapshotWarning: staleWarning
    })
  }

  return Array.from(byKey.values()).filter((h) => BigInt(h.unitsNano) !== 0n)
}

export function buildCfdSignReversalAudit(events: InvestmentEvent[]): CfdSignAuditSummary {
  const cfdSales = events.filter((e) => e.assetClass === 'CFD' && e.event === 'Sale')
  const rows: CfdSignAuditRow[] = []
  let reversedCount = 0
  let saleTotal = 0
  let purchaseTotal = 0
  let gainTotal = 0

  for (const ev of cfdSales) {
    const diff = roundMoney(ev.grossBase - ev.soldCostBase)
    const gap = roundMoney(ev.gainBase - diff)
    const reversed = Math.abs(gap) > 0.01
    if (reversed) reversedCount += 1
    saleTotal += ev.grossBase
    purchaseTotal += ev.soldCostBase
    gainTotal += ev.gainBase
    rows.push({
      sourceRow: ev.sourceRow,
      saleDate: ev.date,
      instrument: ev.instrument,
      saleValueBase: roundMoney(ev.grossBase),
      purchaseValueBase: roundMoney(ev.soldCostBase),
      saleMinusPurchaseBase: diff,
      reportedGainBase: roundMoney(ev.gainBase),
      gapBase: gap,
      reversed
    })
  }

  const saleRounded = roundMoney(saleTotal)
  const purchaseRounded = roundMoney(purchaseTotal)
  const recapDiff = roundMoney(saleRounded - purchaseRounded)
  const reportedGain = roundMoney(gainTotal)

  return {
    rows,
    reversedCount,
    totalCount: rows.length,
    saleValueBase: saleRounded,
    purchaseValueBase: purchaseRounded,
    recapDiffBase: recapDiff,
    reportedGainBase: reportedGain,
    totalGapBase: roundMoney(reportedGain - recapDiff)
  }
}

export function reconcileCfdSupplement(
  events: InvestmentEvent[],
  trades: CfdClosedTrade[],
  fees: CfdFee[],
  sources: Array<{ file: string; sha256: string }> = []
): CfdReconciliation {
  const signAudit = buildCfdSignReversalAudit(events)
  if (trades.length === 0 && fees.length === 0) {
    return {
      hasDedicatedStatement: false,
      sources: [],
      closedTradesCount: 0,
      longTrades: 0,
      shortTrades: 0,
      matchedOriginalTrades: 0,
      grossPnlUsd: 0,
      feeTotalsUsd: {},
      netPnlUsd: 0,
      grossPnlBaseOriginal: signAudit.reportedGainBase,
      netPnlBase: null,
      status:
        signAudit.reversedCount > 0
          ? `${signAudit.reversedCount} sign-reversed CFD sales detected; attach dedicated CFD statement to confirm short directions and net fees.`
          : signAudit.totalCount > 0
            ? 'No dedicated CFD statement attached.'
            : 'No CFD activity recorded.',
      closedTrades: [],
      fees: [],
      signAudit
    }
  }

  const cfdSales = events.filter((e) => e.assetClass === 'CFD' && e.event === 'Sale')
  const matchedEventIds = new Set<string>()
  const reconciledTrades: CfdClosedTrade[] = []
  let longTrades = 0
  let shortTrades = 0
  let grossPnlUsd = 0
  let grossPnlBaseOriginal = 0
  let mathErrors = 0

  for (const t of trades) {
    if (t.direction === 'Buy (Long)') longTrades += 1
    else shortTrades += 1

    const expected =
      t.direction === 'Buy (Long)'
        ? t.closeValueUsd - t.openValueUsd
        : t.openValueUsd - t.closeValueUsd
    if (Math.abs(expected - t.grossPnlUsd) > 0.02) {
      mathErrors += 1
    }
    grossPnlUsd += t.grossPnlUsd

    const candidate = cfdSales.find((ev) => {
      if (matchedEventIds.has(ev.eventId)) return false
      if (ev.date !== t.dateClosed || ev.acquisitionDate !== t.dateOpened) return false
      if (!ev.instrument.endsWith(t.symbol) && ev.symbol !== t.symbol) return false
      if (Math.abs(Math.abs(ev.quantity) - t.quantity) > 1e-6) return false
      if (
        ev.rawCloseValueUsd !== null &&
        ev.rawCloseValueUsd !== undefined &&
        Math.abs(ev.rawCloseValueUsd - t.closeValueUsd) > 0.02
      ) {
        return false
      }
      if (
        ev.rawOpenValueUsd !== null &&
        ev.rawOpenValueUsd !== undefined &&
        Math.abs(ev.rawOpenValueUsd - t.openValueUsd) > 0.02
      ) {
        return false
      }
      if (
        ev.rawGrossPnlUsd !== null &&
        ev.rawGrossPnlUsd !== undefined &&
        Math.abs(ev.rawGrossPnlUsd - t.grossPnlUsd) > 0.02
      ) {
        return false
      }
      return true
    })

    if (candidate) {
      matchedEventIds.add(candidate.eventId)
      grossPnlBaseOriginal += candidate.gainBase
      reconciledTrades.push({
        ...t,
        matchedEventId: candidate.eventId,
        originalSourceRow: candidate.sourceRow,
        grossPnlBaseFromOriginal: candidate.gainBase
      })
    } else {
      reconciledTrades.push({ ...t })
    }
  }

  const feeTotalsUsd: Record<string, number> = {}
  let totalFeesUsd = 0
  for (const fee of fees) {
    feeTotalsUsd[fee.description] = roundMoney((feeTotalsUsd[fee.description] ?? 0) + fee.amountUsd)
    totalFeesUsd += fee.amountUsd
  }

  const grossRounded = roundMoney(grossPnlUsd)
  const netPnlUsd = roundMoney(grossRounded + totalFeesUsd)

  const statusParts: string[] = []
  if (matchedEventIds.size === reconciledTrades.length && mathErrors === 0) {
    statusParts.push(
      `All ${reconciledTrades.length} closed trades (${longTrades} long, ${shortTrades} short) reconciled.`
    )
  } else {
    statusParts.push(
      `${matchedEventIds.size} / ${reconciledTrades.length} closed trades matched to original export.`
    )
    if (mathErrors > 0) statusParts.push(`${mathErrors} direction math discrepancy flagged.`)
  }
  statusParts.push(
    'USD net result includes listed trading and overnight fees. Base-currency net result unavailable without dated fee FX equivalents.'
  )

  return {
    hasDedicatedStatement: true,
    sources,
    closedTradesCount: reconciledTrades.length,
    longTrades,
    shortTrades,
    matchedOriginalTrades: matchedEventIds.size,
    grossPnlUsd: grossRounded,
    feeTotalsUsd,
    netPnlUsd,
    grossPnlBaseOriginal: roundMoney(grossPnlBaseOriginal),
    netPnlBase: null,
    status: statusParts.join(' '),
    closedTrades: reconciledTrades,
    fees,
    signAudit
  }
}

export function buildInvestmentControlChecks(
  events: InvestmentEvent[],
  controls: InvestmentControl[]
): InvestmentControlResult[] {
  return controls.map((ctrl) => {
    let detailSum = 0
    if (ctrl.metric === 'Staking rewards') {
      detailSum = events
        .filter((e) => e.assetClass === ctrl.assetClass && e.event === 'Staking')
        .reduce((acc, e) => acc + e.grossBase, 0)
    } else if (ctrl.assetClass === 'CFD') {
      detailSum = events
        .filter((e) => e.assetClass === 'CFD' && e.event === 'Sale')
        .reduce((acc, e) => acc + e.gainBase, 0)
    } else {
      detailSum = events
        .filter((e) => e.assetClass === ctrl.assetClass && e.event === 'Sale')
        .reduce((acc, e) => acc + e.netSaleResultBase, 0)
    }

    const detailRounded = roundMoney(detailSum)
    const sourceRounded = roundMoney(ctrl.sourceValueBase)
    const diff = roundMoney(detailRounded - sourceRounded)
    const status =
      Math.abs(diff) <= 0.02
        ? 'Reconciled'
        : ctrl.assetClass === 'CFD'
          ? 'Direction-agnostic recap gap; inspect CFD audit / dedicated statement'
          : 'Discrepancy — review events'

    return {
      assetClass: ctrl.assetClass,
      metric: ctrl.metric,
      sourceSummaryBase: sourceRounded,
      detailSumBase: detailRounded,
      differenceBase: diff,
      status
    }
  })
}
