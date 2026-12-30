/**
 * Spending tab with 4 sub-views:
 * - Analysis: date-filtered Necessities / Justifiable / Unjustifiable stacked chart + reduction targets
 * - Spending Score: monthly /10 scorecard with coverage badges & inline-editable recommendations
 * - Recurring: configured recurring merchants with cadence, latest charge & notes
 * - Refund Audit: every Refund credit, attribution basis, purchase link & manual link override
 */

import { useMemo, useState, type JSX } from 'react'
import { Badge, Button, DatePicker, Input, SegmentedControl } from '@piframe/ui/react'
import { formatMinor } from '../../shared/money'
import type { FinancialsSnapshot } from '../../shared/types'
import { SpendingStackedBarChart } from './SvgCharts'

export type SpendingSubview = 'analysis' | 'score' | 'recurring' | 'refunds'

export interface SpendingViewProps {
  snapshot: FinancialsSnapshot
  subview: SpendingSubview
  onSubviewChange: (next: SpendingSubview) => void
  onSaveScoreNote: (month: string, recommendation: string) => Promise<void>
  onLinkRefundManual: (creditId: string, purchaseId: string) => Promise<void>
}

export function SpendingView({
  snapshot,
  subview,
  onSubviewChange,
  onSaveScoreNote,
  onLinkRefundManual
}: SpendingViewProps): JSX.Element {
  const { spendingAnalysis, spendingScores, recurringMerchants, baseCurrency, settings } = snapshot
  const [filterStart, setFilterStart] = useState(spendingAnalysis.startDate)
  const [filterEnd, setFilterEnd] = useState(spendingAnalysis.endDate)
  const [draftNotes, setDraftNotes] = useState<Record<string, string>>({})
  const [savingMonth, setSavingMonth] = useState<string | null>(null)
  const [linkDrafts, setLinkDrafts] = useState<Record<string, string>>({})

  // Filter monthly bars client-side when the user narrows the date window
  const filteredMonthly = useMemo(() => {
    const startYm = filterStart ? filterStart.slice(0, 7) : ''
    const endYm = filterEnd ? filterEnd.slice(0, 7) : ''
    return spendingAnalysis.monthly.filter(
      (m) => (!startYm || m.month >= startYm) && (!endYm || m.month <= endYm)
    )
  }, [spendingAnalysis.monthly, filterStart, filterEnd])

  const filteredTotals = useMemo(() => {
    let nec = 0
    let yel = 0
    let red = 0
    for (const m of filteredMonthly) {
      nec += m.necessitiesMinor
      yel += m.justifiableMinor
      red += m.unjustifiableMinor
    }
    return { nec, yel, red, yelRed: yel + red, total: nec + yel + red }
  }, [filteredMonthly])

  const handleSaveNote = async (month: string, currentVal: string): Promise<void> => {
    setSavingMonth(month)
    try {
      await onSaveScoreNote(month, currentVal)
    } finally {
      setSavingMonth(null)
    }
  }

  return (
    <>
      <div className="fin-toolbar-row">
        <SegmentedControl
          ariaLabel="Spending subview"
          value={subview}
          onChange={(v) => onSubviewChange(v as SpendingSubview)}
          options={[
            { value: 'analysis', label: 'Analysis' },
            { value: 'score', label: 'Spending Score' },
            { value: 'recurring', label: `Recurring (${recurringMerchants.length})` },
            { value: 'refunds', label: `Refund Audit (${spendingAnalysis.refunds.length})` }
          ]}
        />
        {subview === 'analysis' ? (
          <div className="fin-inline-group">
            <DatePicker value={filterStart} onChange={setFilterStart} aria-label="Spending start date" />
            <span className="fin-subtitle">to</span>
            <DatePicker value={filterEnd} onChange={setFilterEnd} aria-label="Spending end date" />
          </div>
        ) : null}
      </div>

      {subview === 'analysis' ? (
        <>
          <div className="fin-kpi-grid">
            <div className="fin-kpi-card fin-kpi-card--ok">
              <span className="fin-kpi-label">Necessities</span>
              <span className="fin-kpi-value fin-tone-ok">
                {formatMinor(filteredTotals.nec, baseCurrency)}
              </span>
              <span className="fin-kpi-sub">Essential merchants & categories</span>
            </div>
            <div className="fin-kpi-card fin-kpi-card--warn">
              <span className="fin-kpi-label">Justifiable</span>
              <span className="fin-kpi-value fin-tone-warn">
                {formatMinor(filteredTotals.yel, baseCurrency)}
              </span>
              <span className="fin-kpi-sub">Yellow categories + unplanned required</span>
            </div>
            <div className="fin-kpi-card fin-kpi-card--err">
              <span className="fin-kpi-label">Unjustifiable</span>
              <span className="fin-kpi-value fin-tone-err">
                {formatMinor(filteredTotals.red, baseCurrency)}
              </span>
              <span className="fin-kpi-sub">Red reduction targets + unplanned optional</span>
            </div>
            <div className="fin-kpi-card">
              <span className="fin-kpi-label">Yellow + Red</span>
              <span className="fin-kpi-value">
                {formatMinor(filteredTotals.yelRed, baseCurrency)}
              </span>
              <span className="fin-kpi-sub">
                Total: {formatMinor(filteredTotals.total, baseCurrency)}
              </span>
            </div>
          </div>

          <div className="fin-card">
            <div className="fin-card-header">
              <h3 className="fin-section-title">Monthly Net Spending by Group</h3>
              <span className="fin-subtitle">
                Purchase-date basis · matched refunds reduce the original purchase
              </span>
            </div>
            <SpendingStackedBarChart rows={filteredMonthly} currency={baseCurrency} />
          </div>

          <div className="fin-split-2">
            <div className="fin-card">
              <div className="fin-card-header">
                <h3 className="fin-section-title">Monthly Breakdown</h3>
                <span className="fin-subtitle">{filteredMonthly.length} months</span>
              </div>
              <div className="fin-table-wrap">
                <table className="fin-table">
                  <thead>
                    <tr>
                      <th>Month</th>
                      <th className="fin-num">Necessities</th>
                      <th className="fin-num">Justifiable</th>
                      <th className="fin-num">Unjustifiable</th>
                      <th className="fin-num">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredMonthly.map((m) => (
                      <tr key={m.month}>
                        <td className="fin-mono">{m.month}</td>
                        <td className="fin-num fin-tone-ok">
                          {formatMinor(m.necessitiesMinor, baseCurrency)}
                        </td>
                        <td className="fin-num fin-tone-warn">
                          {formatMinor(m.justifiableMinor, baseCurrency)}
                        </td>
                        <td className="fin-num fin-tone-err">
                          {formatMinor(m.unjustifiableMinor, baseCurrency)}
                        </td>
                        <td className="fin-num">{formatMinor(m.totalMinor, baseCurrency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="fin-card">
              <div className="fin-card-header">
                <h3 className="fin-section-title">Ranked Reduction Targets</h3>
                <span className="fin-subtitle">Yellow & Red categories sorted by net spend</span>
              </div>
              <div className="fin-table-wrap">
                <table className="fin-table">
                  <thead>
                    <tr>
                      <th>Category</th>
                      <th>Group</th>
                      <th className="fin-num">Net Spend</th>
                    </tr>
                  </thead>
                  <tbody>
                    {spendingAnalysis.reductionTargets.map((t) => (
                      <tr key={`${t.group}-${t.category}`}>
                        <td>{t.category}</td>
                        <td>
                          <Badge tone={t.group === 'Justifiable' ? 'warn' : 'err'}>
                            {t.group}
                          </Badge>
                        </td>
                        <td className="fin-num">{formatMinor(t.netMinor, baseCurrency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      ) : null}

      {subview === 'score' ? (
        <div className="fin-card">
          <div className="fin-card-header">
            <h3 className="fin-section-title">Monthly Spending Score (/{settings.spendingScore.maxScore})</h3>
            <span className="fin-subtitle">
              Start at {settings.spendingScore.maxScore} · deduct 1 pt per{' '}
              {settings.spendingScore.redPenaltyUnit} {baseCurrency} red or{' '}
              {settings.spendingScore.yellowPenaltyUnit} {baseCurrency} yellow · floor at 0
            </span>
          </div>
          <div className="fin-table-wrap">
            <table className="fin-table">
              <thead>
                <tr>
                  <th>Month</th>
                  <th className="fin-num">Score</th>
                  <th className="fin-num">Red</th>
                  <th className="fin-num">Yellow</th>
                  <th>Coverage</th>
                  <th>Next-Month Recommendations</th>
                </tr>
              </thead>
              <tbody>
                {[...spendingScores].reverse().map((row) => {
                  const val = draftNotes[row.month] ?? row.recommendation
                  const isDirty = draftNotes[row.month] !== undefined && draftNotes[row.month] !== row.recommendation
                  const scoreTone = row.score >= 7.5 ? 'fin-tone-ok' : row.score >= 5 ? 'fin-tone-warn' : 'fin-tone-err'
                  return (
                    <tr key={row.month}>
                      <td className="fin-mono">{row.month}</td>
                      <td className={`fin-num ${scoreTone}`} style={{ fontWeight: 600 }}>
                        {row.score.toFixed(1)}
                      </td>
                      <td className="fin-num fin-tone-err">{formatMinor(row.redMinor, baseCurrency)}</td>
                      <td className="fin-num fin-tone-warn">{formatMinor(row.yellowMinor, baseCurrency)}</td>
                      <td>
                        <Badge tone={row.provisional ? 'warn' : 'ok'}>
                          {row.coverageLabel}
                        </Badge>
                      </td>
                      <td style={{ minWidth: 280 }}>
                        <div className="fin-inline-group" style={{ alignItems: 'flex-start' }}>
                          <textarea
                            className="fin-textarea"
                            aria-label={`Recommendation for ${row.month}`}
                            value={val}
                            placeholder={
                              row.drivers[0]
                                ? `Top driver: ${row.drivers[0].category} (${formatMinor(row.drivers[0].netMinor, baseCurrency)})`
                                : 'Add next-month action or ask Pi...'
                            }
                            onChange={(e) =>
                              setDraftNotes((prev) => ({ ...prev, [row.month]: e.target.value }))
                            }
                          />
                          {isDirty || row.recommendation === '' ? (
                            <Button
                              variant={isDirty ? 'primary' : 'ghost'}
                              size="sm"
                              disabled={savingMonth === row.month}
                              onClick={() => void handleSaveNote(row.month, val)}
                            >
                              Save
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {subview === 'recurring' ? (
        <div className="fin-card">
          <div className="fin-card-header">
            <h3 className="fin-section-title">Recurring Merchants</h3>
            <span className="fin-subtitle">Configure merchant aliases in Rules</span>
          </div>
          {recurringMerchants.length === 0 ? (
            <p className="fin-subtitle">No recurring merchant rules configured yet.</p>
          ) : (
            <div className="fin-table-wrap">
              <table className="fin-table">
                <thead>
                  <tr>
                    <th>Merchant</th>
                    <th>Cadence</th>
                    <th className="fin-num">Charges</th>
                    <th className="fin-num">Total Net</th>
                    <th>Latest</th>
                    <th>Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {recurringMerchants.map((r) => (
                    <tr key={r.id}>
                      <td>{r.name}</td>
                      <td>{r.cadence}</td>
                      <td className="fin-num">{r.chargeCount}</td>
                      <td className="fin-num">{formatMinor(r.netMinor, baseCurrency)}</td>
                      <td className="fin-mono">
                        {r.latestDate
                          ? `${r.latestDate} (${formatMinor(r.latestMinor, baseCurrency)})`
                          : '—'}
                      </td>
                      <td className="fin-subtitle">{r.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {subview === 'refunds' ? (
        <div className="fin-card">
          <div className="fin-card-header">
            <h3 className="fin-section-title">Refund-to-Purchase Attribution Audit</h3>
            <span className="fin-subtitle">
              Unmatched credits never reduce unrelated spending · paste an expense ID to link manually
            </span>
          </div>
          <div className="fin-table-wrap">
            <table className="fin-table">
              <thead>
                <tr>
                  <th>Refund Date</th>
                  <th>Payer</th>
                  <th className="fin-num">Credit</th>
                  <th>Purchase Date</th>
                  <th>Basis</th>
                  <th className="fin-num">Applied</th>
                  <th>Manual Link</th>
                </tr>
              </thead>
              <tbody>
                {spendingAnalysis.refunds.map((ref) => {
                  const draft = linkDrafts[ref.creditId] ?? ref.purchaseId
                  return (
                    <tr key={ref.creditId}>
                      <td className="fin-mono">{ref.refundDate}</td>
                      <td>{ref.payer}</td>
                      <td className="fin-num">{formatMinor(ref.creditMinor, baseCurrency)}</td>
                      <td className="fin-mono">{ref.purchaseDate || '—'}</td>
                      <td>
                        <Badge tone={ref.appliedMinor > 0 ? 'ok' : 'warn'}>{ref.basis}</Badge>
                      </td>
                      <td className="fin-num">{formatMinor(ref.appliedMinor, baseCurrency)}</td>
                      <td>
                        <div className="fin-inline-group">
                          <Input
                            controlSize="sm"
                            placeholder="Expense transaction ID"
                            value={draft}
                            onChange={(e) =>
                              setLinkDrafts((prev) => ({ ...prev, [ref.creditId]: e.target.value }))
                            }
                          />
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => void onLinkRefundManual(ref.creditId, draft.trim())}
                          >
                            Link
                          </Button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </>
  )
}
