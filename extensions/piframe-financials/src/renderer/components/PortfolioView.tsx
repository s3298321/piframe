/**
 * Portfolio & Valuation view:
 * - On-demand Refresh Close / Refresh Latest market quotes (Yahoo / CoinGecko / ECB FX)
 * - Valued holdings table + Confirmed/Exported Cash balances with borderless "+ Add" popups
 * - Sub-tabs: Valuation & Cash | Inferred Positions | Realized P&L & CFD | Investment Events
 */

import { useEffect, useRef, useState, type JSX } from 'react'
import { Badge, Banner, Button, DatePicker, Input, SegmentedControl } from '@piframe/ui/react'
import { formatMajor } from '../../shared/money'
import type { CashSnapshot, FinancialsSnapshot, HoldingSnapshot } from '../../shared/types'
import { captureElementOrigin, usePopupOriginMotion, type PopupOrigin } from '../popup-motion'

export type PortfolioSubview = 'valuation' | 'positions' | 'pnl-cfd' | 'events'

export interface PortfolioViewProps {
  snapshot: FinancialsSnapshot
  refreshing: boolean
  onRefreshPrices: (mode: 'close' | 'latest') => Promise<void>
  onUpsertHoldingSnapshot: (snap: HoldingSnapshot) => Promise<void>
  onUpsertCashSnapshot: (snap: CashSnapshot) => Promise<void>
}

interface SnapshotPopupProps {
  kind: 'holding' | 'cash'
  baseCurrency: string
  origin: PopupOrigin | null
  onSaveHolding: (snap: HoldingSnapshot) => Promise<void>
  onSaveCash: (snap: CashSnapshot) => Promise<void>
  onClose: () => void
}

function PortfolioSnapshotPopup({
  kind,
  baseCurrency,
  origin,
  onSaveHolding,
  onSaveCash,
  onClose
}: SnapshotPopupProps): JSX.Element {
  const backdropRef = useRef<HTMLDivElement | null>(null)
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const { animateClose } = usePopupOriginMotion({
    backdropRef,
    dialogRef,
    origin,
    openKey: `portfolio-${kind}`
  })

  const todayIso = new Date().toISOString().slice(0, 10)
  const [account, setAccount] = useState('')
  const [instrument, setInstrument] = useState('')
  const [units, setUnits] = useState('')
  const [costBasis, setCostBasis] = useState('')
  const [currency, setCurrency] = useState(baseCurrency)
  const [balance, setBalance] = useState('')
  const [asOf, setAsOf] = useState(todayIso)
  const [saving, setSaving] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const handleClose = (): void => animateClose(onClose)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (backdropRef.current?.closest('[inert]')) return
      e.preventDefault()
      e.stopPropagation()
      handleClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const handleSubmit = async (): Promise<void> => {
    setErrorMsg(null)
    if (!account.trim()) {
      setErrorMsg('Account is required.')
      return
    }
    if (kind === 'holding') {
      if (!instrument.trim()) {
        setErrorMsg('Instrument is required.')
        return
      }
      const parsedUnits = Number(units)
      if (units.trim() === '' || !Number.isFinite(parsedUnits)) {
        setErrorMsg('Enter a valid finite number of units (0 marks a position closed).')
        return
      }
      const parsedCost = costBasis.trim() === '' ? null : Number(costBasis)
      if (parsedCost !== null && !Number.isFinite(parsedCost)) {
        setErrorMsg('Cost basis must be a valid number.')
        return
      }
      setSaving(true)
      try {
        await onSaveHolding({
          asOf,
          account: account.trim(),
          instrument: instrument.trim(),
          units: parsedUnits,
          costBasisBase: parsedCost,
          source: 'User confirmation'
        })
        handleClose()
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err))
      } finally {
        setSaving(false)
      }
      return
    }

    const parsedBalance = Number(balance)
    if (balance.trim() === '' || !Number.isFinite(parsedBalance)) {
      setErrorMsg('Enter a valid finite cash balance.')
      return
    }
    setSaving(true)
    try {
      await onSaveCash({
        asOf,
        account: account.trim(),
        currency: currency.trim().toUpperCase() || baseCurrency,
        balance: parsedBalance,
        source: 'User confirmation'
      })
      handleClose()
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      ref={backdropRef}
      className="fin-sheet-backdrop fin-sheet-backdrop--fixed"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose()
      }}
    >
      <div
        ref={dialogRef}
        className="fin-sheet-dialog fin-sheet-dialog--compact"
        role="dialog"
        aria-label={kind === 'holding' ? 'Add Holding Snapshot' : 'Add Cash Balance'}
      >
        <div className="fin-sheet-header">
          <h3 className="fin-section-title">
            {kind === 'holding' ? 'Add Holding Snapshot' : 'Add Cash Balance'}
          </h3>
          <Button variant="ghost" size="sm" onClick={handleClose}>
            Close
          </Button>
        </div>

        <div className="fin-sheet-body">
          {errorMsg ? <Banner tone="err">{errorMsg}</Banner> : null}

          <div className="fin-sheet-inset">
            <p className="fin-subtitle">
              {kind === 'holding'
                ? 'Record a dated user-confirmed position. Enter 0 units to mark a holding closed.'
                : 'Record a dated user-confirmed cash balance for an account.'}
            </p>
            <div className="fin-form-grid">
              <div className="fin-field">
                <label>Account</label>
                <Input
                  controlSize="sm"
                  aria-label="Snapshot account"
                  placeholder={kind === 'holding' ? 'e.g. Boursorama, Revolut' : 'e.g. Caisse d’épargne'}
                  value={account}
                  onChange={(e) => setAccount(e.target.value)}
                />
              </div>

              {kind === 'holding' ? (
                <>
                  <div className="fin-field">
                    <label>Instrument</label>
                    <Input
                      controlSize="sm"
                      aria-label="Snapshot instrument"
                      placeholder="e.g. Airbus, SOL"
                      value={instrument}
                      onChange={(e) => setInstrument(e.target.value)}
                    />
                  </div>
                  <div className="fin-field">
                    <label>Units</label>
                    <Input
                      controlSize="sm"
                      type="number"
                      aria-label="Snapshot units"
                      placeholder="0 = closed"
                      value={units}
                      onChange={(e) => setUnits(e.target.value)}
                    />
                  </div>
                  <div className="fin-field">
                    <label>Cost Basis ({baseCurrency}, optional)</label>
                    <Input
                      controlSize="sm"
                      type="number"
                      aria-label="Snapshot cost basis"
                      placeholder="Optional"
                      value={costBasis}
                      onChange={(e) => setCostBasis(e.target.value)}
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="fin-field">
                    <label>Currency</label>
                    <Input
                      controlSize="sm"
                      aria-label="Snapshot currency"
                      placeholder={baseCurrency}
                      value={currency}
                      onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                    />
                  </div>
                  <div className="fin-field">
                    <label>Balance</label>
                    <Input
                      controlSize="sm"
                      type="number"
                      aria-label="Snapshot balance"
                      placeholder="0.00"
                      value={balance}
                      onChange={(e) => setBalance(e.target.value)}
                    />
                  </div>
                </>
              )}

              <div className="fin-field">
                <label>As Of</label>
                <DatePicker value={asOf} onChange={setAsOf} aria-label="Snapshot as of date" />
              </div>
            </div>

            <div className="fin-inline-group" style={{ justifyContent: 'flex-end', marginTop: 4 }}>
              <Button variant="ghost" size="sm" onClick={handleClose}>
                Cancel
              </Button>
              <Button variant="primary" size="sm" disabled={saving} onClick={() => void handleSubmit()}>
                {saving ? 'Saving…' : kind === 'holding' ? 'Save Holding' : 'Save Balance'}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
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
  const [popupKind, setPopupKind] = useState<'holding' | 'cash' | null>(null)
  const [popupOrigin, setPopupOrigin] = useState<PopupOrigin | null>(null)

  const openPopup = (kind: 'holding' | 'cash', el: HTMLElement | null): void => {
    setPopupOrigin(captureElementOrigin(el))
    setPopupKind(kind)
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
          <div className="fin-card-section">
            <div className="fin-card-section-bar">
              <div className="fin-inline-group">
                <h3 className="fin-section-title">Tracked Holdings</h3>
                <span className="fin-subtitle">{valuation.statusSummary}</span>
              </div>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Add holding"
                onClick={(e) => openPopup('holding', e.currentTarget)}
              >
                + Add
              </Button>
            </div>
            <div className="fin-card">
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
            </div>
          </div>

          <div className="fin-card-section">
            <div className="fin-card-section-bar">
              <div className="fin-inline-group">
                <h3 className="fin-section-title">Known Cash Balances</h3>
                <span className="fin-subtitle">Carried forward until a new statement or confirmation</span>
              </div>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Add cash balance"
                onClick={(e) => openPopup('cash', e.currentTarget)}
              >
                + Add
              </Button>
            </div>
            <div className="fin-card">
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
            </div>
          </div>
        </>
      ) : null}

      {popupKind ? (
        <PortfolioSnapshotPopup
          kind={popupKind}
          baseCurrency={baseCurrency}
          origin={popupOrigin}
          onSaveHolding={onUpsertHoldingSnapshot}
          onSaveCash={onUpsertCashSnapshot}
          onClose={() => setPopupKind(null)}
        />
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
