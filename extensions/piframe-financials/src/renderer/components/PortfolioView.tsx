/**
 * Portfolio & Valuation view:
 * - On-demand Refresh Close / Refresh Latest market quotes (Yahoo / CoinGecko / ECB FX)
 * - Valued holdings table + Confirmed/Exported Cash balances + quick snapshot add forms
 * - Sub-tabs: Valuation & Cash | Inferred Positions | Realized P&L & CFD | Investment Events
 */

import { useState, type JSX } from 'react'
import { Badge, Banner, Button, Input, SegmentedControl } from '@piframe/ui/react'
import { formatMajor } from '../../shared/money'
import type { CashSnapshot, FinancialsSnapshot, HoldingSnapshot } from '../../shared/types'

export type PortfolioSubview = 'valuation' | 'positions' | 'pnl-cfd' | 'events'

export interface PortfolioViewProps {
  snapshot: FinancialsSnapshot
  refreshing: boolean
  onRefreshPrices: (mode: 'close' | 'latest') => Promise<void>
  onUpsertHoldingSnapshot: (snap: HoldingSnapshot) => Promise<void>
  onUpsertCashSnapshot: (snap: CashSnapshot) => Promise<void>
}

export function PortfolioView({
  snapshot,
  refreshing,
  onRefreshPrices,
  onUpsertHoldingSnapshot,
  onUpsertCashSnapshot
}: PortfolioViewProps): JSX.Element {
  const {
    valuation,
    inferredPositions,
    investmentControls,
    cfdReconciliation,
    investmentEvents,
    baseCurrency
  } = snapshot

  const [subview, setSubview] = useState<PortfolioSubview>('valuation')
  const [newHolding, setNewHolding] = useState({
    account: '',
    instrument: '',
    units: '',
    asOf: new Date().toISOString().slice(0, 10)
  })
  const [newCash, setNewCash] = useState({
    account: '',
    currency: baseCurrency,
    balance: '',
    asOf: new Date().toISOString().slice(0, 10)
  })

  const handleAddHolding = async (): Promise<void> => {
    if (!newHolding.account.trim() || !newHolding.instrument.trim() || newHolding.units === '') return
    await onUpsertHoldingSnapshot({
      asOf: newHolding.asOf,
      account: newHolding.account.trim(),
      instrument: newHolding.instrument.trim(),
      units: Number(newHolding.units),
      source: 'User confirmation'
    })
    setNewHolding({ ...newHolding, instrument: '', units: '' })
  }

  const handleAddCash = async (): Promise<void> => {
    if (!newCash.account.trim() || newCash.balance === '') return
    await onUpsertCashSnapshot({
      asOf: newCash.asOf,
      account: newCash.account.trim(),
      currency: newCash.currency.trim().toUpperCase() || baseCurrency,
      balance: Number(newCash.balance),
      source: 'User confirmation'
    })
    setNewCash({ ...newCash, account: '', balance: '' })
  }

  return (
    <>
      <div className="fin-toolbar-row">
        <SegmentedControl
          ariaLabel="Portfolio subview"
          value={subview}
          onChange={(v) => setSubview(v as PortfolioSubview)}
          options={[
            { value: 'valuation', label: 'Valuation & Cash' },
            { value: 'positions', label: `Inferred (${inferredPositions.length})` },
            { value: 'pnl-cfd', label: 'Realized P&L & CFD' },
            { value: 'events', label: `Events (${investmentEvents.length})` }
          ]}
        />
        <div className="fin-inline-group">
          <Button
            variant="ghost"
            size="sm"
            disabled={refreshing}
            onClick={() => void onRefreshPrices('close')}
          >
            Refresh Close
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={refreshing}
            onClick={() => void onRefreshPrices('latest')}
          >
            Refresh Latest
          </Button>
        </div>
      </div>

      {valuation.warnings.length > 0 ? (
        <Banner tone="warn">{valuation.warnings.join(' · ')}</Banner>
      ) : null}

      <div className="fin-kpi-grid">
        <div className="fin-kpi-card">
          <span className="fin-kpi-label">Holdings Valued</span>
          <span className="fin-kpi-value fin-tone-ok">
            {formatMajor(valuation.holdingsValuedBase, baseCurrency)}
          </span>
          <span className="fin-kpi-sub">
            {valuation.pricedCount} / {valuation.totalHoldingsCount} priced
          </span>
        </div>

        <div className="fin-kpi-card">
          <span className="fin-kpi-label">Recorded Cash</span>
          <span className="fin-kpi-value">
            {formatMajor(valuation.recordedCashBase, baseCurrency)}
          </span>
          <span className="fin-kpi-sub">Dated snapshots & last exported balances</span>
        </div>

        <div className="fin-kpi-card">
          <span className="fin-kpi-label">Quote Snapshot</span>
          <span className="fin-kpi-value" style={{ fontSize: '0.95rem' }}>
            {valuation.retrievedAt ? valuation.retrievedAt.slice(0, 16).replace('T', ' ') : 'None'}
          </span>
          <span className="fin-kpi-sub">
            {valuation.fxDate ? `ECB FX ${valuation.fxDate}` : 'No FX fetched yet'}
          </span>
        </div>
      </div>

      {subview === 'valuation' ? (
        <>
          <div className="fin-card">
            <div className="fin-card-header">
              <h3 className="fin-section-title">Tracked Holdings</h3>
              <span className="fin-subtitle">{valuation.statusSummary}</span>
            </div>
            <div className="fin-table-wrap">
              <table className="fin-table">
                <thead>
                  <tr>
                    <th>Account</th>
                    <th>Instrument</th>
                    <th className="fin-num">Units</th>
                    <th>Basis</th>
                    <th className="fin-num">Price</th>
                    <th className="fin-num">Value ({baseCurrency})</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {valuation.holdings.map((h) => (
                    <tr key={`${h.account}-${h.instrument}`}>
                      <td>{h.account}</td>
                      <td style={{ fontWeight: 500 }}>{h.instrument}</td>
                      <td className="fin-num fin-mono">{h.units}</td>
                      <td>
                        <Badge tone={h.basis === 'confirmed' ? 'ok' : 'neutral'}>
                          {h.basis === 'confirmed' ? 'Confirmed' : 'Inferred'}
                        </Badge>
                      </td>
                      <td className="fin-num">
                        {h.price !== null && h.currency ? formatMajor(h.price, h.currency) : '—'}
                      </td>
                      <td className="fin-num" style={{ fontWeight: 500 }}>
                        {h.valueBase !== null ? formatMajor(h.valueBase, baseCurrency) : 'Unavailable'}
                      </td>
                      <td>
                        <Badge tone={h.hasWarning ? 'warn' : 'ok'}>{h.status}</Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="fin-inline-group" style={{ marginTop: 6 }}>
              <Input
                controlSize="sm"
                placeholder="Account (e.g. Boursorama)"
                value={newHolding.account}
                onChange={(e) => setNewHolding({ ...newHolding, account: e.target.value })}
              />
              <Input
                controlSize="sm"
                placeholder="Instrument (e.g. Airbus)"
                value={newHolding.instrument}
                onChange={(e) => setNewHolding({ ...newHolding, instrument: e.target.value })}
              />
              <Input
                controlSize="sm"
                type="number"
                placeholder="Units"
                value={newHolding.units}
                onChange={(e) => setNewHolding({ ...newHolding, units: e.target.value })}
              />
              <Input
                controlSize="sm"
                placeholder="As of YYYY-MM-DD"
                value={newHolding.asOf}
                onChange={(e) => setNewHolding({ ...newHolding, asOf: e.target.value })}
              />
              <Button variant="secondary" size="sm" onClick={() => void handleAddHolding()}>
                Save Holding Snapshot
              </Button>
            </div>
          </div>

          <div className="fin-card">
            <div className="fin-card-header">
              <h3 className="fin-section-title">Known Cash Balances</h3>
              <span className="fin-subtitle">Carried forward until a new statement or confirmation</span>
            </div>
            <div className="fin-table-wrap">
              <table className="fin-table">
                <thead>
                  <tr>
                    <th>Account</th>
                    <th>As Of</th>
                    <th>Currency</th>
                    <th className="fin-num">Native</th>
                    <th className="fin-num">Value ({baseCurrency})</th>
                    <th>Source</th>
                  </tr>
                </thead>
                <tbody>
                  {valuation.cash.map((c) => (
                    <tr key={c.account}>
                      <td>{c.account}</td>
                      <td className="fin-mono">{c.asOf}</td>
                      <td>{c.currency}</td>
                      <td className="fin-num">{formatMajor(c.nativeBalance, c.currency)}</td>
                      <td className="fin-num">
                        {c.baseBalance !== null ? formatMajor(c.baseBalance, baseCurrency) : 'FX unavailable'}
                      </td>
                      <td className="fin-subtitle">{c.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="fin-inline-group" style={{ marginTop: 6 }}>
              <Input
                controlSize="sm"
                placeholder="Account (e.g. Caisse d'épargne)"
                value={newCash.account}
                onChange={(e) => setNewCash({ ...newCash, account: e.target.value })}
              />
              <Input
                controlSize="sm"
                placeholder="Currency"
                value={newCash.currency}
                onChange={(e) => setNewCash({ ...newCash, currency: e.target.value })}
              />
              <Input
                controlSize="sm"
                type="number"
                placeholder="Balance"
                value={newCash.balance}
                onChange={(e) => setNewCash({ ...newCash, balance: e.target.value })}
              />
              <Input
                controlSize="sm"
                placeholder="As of YYYY-MM-DD"
                value={newCash.asOf}
                onChange={(e) => setNewCash({ ...newCash, asOf: e.target.value })}
              />
              <Button variant="secondary" size="sm" onClick={() => void handleAddCash()}>
                Save Cash Snapshot
              </Button>
            </div>
          </div>
        </>
      ) : null}

      {subview === 'positions' ? (
        <div className="fin-card">
          <h3 className="fin-section-title">Inferred Positions (from Exported Events)</h3>
          <div className="fin-table-wrap">
            <table className="fin-table">
              <thead>
                <tr>
                  <th>Asset Class</th>
                  <th>Instrument</th>
                  <th className="fin-num">Acquired</th>
                  <th className="fin-num">Sold</th>
                  <th className="fin-num">Staking</th>
                  <th className="fin-num">Inferred Units</th>
                </tr>
              </thead>
              <tbody>
                {inferredPositions.map((p) => (
                  <tr key={`${p.assetClass}-${p.instrument}`}>
                    <td>{p.assetClass}</td>
                    <td>{p.instrument}</td>
                    <td className="fin-num fin-mono">{p.bought}</td>
                    <td className="fin-num fin-mono">{p.sold}</td>
                    <td className="fin-num fin-mono">{p.stakingUnits}</td>
                    <td className="fin-num fin-mono" style={{ fontWeight: 600 }}>
                      {p.inferredUnits}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {subview === 'pnl-cfd' ? (
        <>
          <div className="fin-card">
            <h3 className="fin-section-title">Source Summary vs. Detail Controls</h3>
            <div className="fin-table-wrap">
              <table className="fin-table">
                <thead>
                  <tr>
                    <th>Asset Class</th>
                    <th>Metric</th>
                    <th className="fin-num">Source Summary</th>
                    <th className="fin-num">Detail Sum</th>
                    <th className="fin-num">Difference</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {investmentControls.map((c, idx) => (
                    <tr key={`${c.assetClass}-${c.metric}-${idx}`}>
                      <td>{c.assetClass}</td>
                      <td>{c.metric}</td>
                      <td className="fin-num">{formatMajor(c.sourceSummaryBase, baseCurrency)}</td>
                      <td className="fin-num">{formatMajor(c.detailSumBase, baseCurrency)}</td>
                      <td className="fin-num">{formatMajor(c.differenceBase, baseCurrency)}</td>
                      <td>
                        <Badge tone={c.status === 'Reconciled' ? 'ok' : 'warn'}>{c.status}</Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="fin-card">
            <div className="fin-card-header">
              <h3 className="fin-section-title">CFD Reconciliation & Sign-Reversal Audit</h3>
              <Badge tone={cfdReconciliation.hasDedicatedStatement ? 'ok' : 'warn'}>
                {cfdReconciliation.hasDedicatedStatement
                  ? `${cfdReconciliation.longTrades} long / ${cfdReconciliation.shortTrades} short`
                  : 'No dedicated statement'}
              </Badge>
            </div>
            <p className="fin-subtitle">{cfdReconciliation.status}</p>
            {cfdReconciliation.hasDedicatedStatement ? (
              <div className="fin-kpi-grid">
                <div className="fin-kpi-card">
                  <span className="fin-kpi-label">Gross Realized P&L (USD)</span>
                  <span className="fin-kpi-value">{formatMajor(cfdReconciliation.grossPnlUsd, 'USD')}</span>
                </div>
                <div className="fin-kpi-card">
                  <span className="fin-kpi-label">Net Realized P&L (USD)</span>
                  <span className="fin-kpi-value fin-tone-err">
                    {formatMajor(cfdReconciliation.netPnlUsd, 'USD')}
                  </span>
                </div>
                <div className="fin-kpi-card">
                  <span className="fin-kpi-label">Historical Gross ({baseCurrency})</span>
                  <span className="fin-kpi-value">
                    {formatMajor(cfdReconciliation.grossPnlBaseOriginal, baseCurrency)}
                  </span>
                  <span className="fin-kpi-sub">Net {baseCurrency}: Unavailable without dated fee FX</span>
                </div>
              </div>
            ) : null}
          </div>
        </>
      ) : null}

      {subview === 'events' ? (
        <div className="fin-card">
          <h3 className="fin-section-title">Investment Events Ledger</h3>
          <div className="fin-table-wrap">
            <table className="fin-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Class</th>
                  <th>Event</th>
                  <th>Instrument</th>
                  <th className="fin-num">Qty</th>
                  <th className="fin-num">Gross</th>
                  <th className="fin-num">Gain</th>
                  <th className="fin-num">Fees</th>
                </tr>
              </thead>
              <tbody>
                {investmentEvents.slice(0, 200).map((e) => (
                  <tr key={e.eventId}>
                    <td className="fin-mono">{e.date}</td>
                    <td>{e.assetClass}</td>
                    <td>{e.event}</td>
                    <td>{e.instrument}</td>
                    <td className="fin-num fin-mono">{e.quantity}</td>
                    <td className="fin-num">{formatMajor(e.grossBase, baseCurrency)}</td>
                    <td className="fin-num">{formatMajor(e.gainBase, baseCurrency)}</td>
                    <td className="fin-num">{formatMajor(e.feeBase, baseCurrency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </>
  )
}
