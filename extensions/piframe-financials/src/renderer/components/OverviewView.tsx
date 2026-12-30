/**
 * Overview tab: report window date controls, YoY comparable periods,
 * 6 KPI glass cards, Monthly Income vs. Net Spending SVG chart,
 * Monthly cash-flow table, and ranked Spending Categories breakdown.
 */

import { useEffect, useState, type JSX } from 'react'
import { Badge, Button, DatePicker } from '@piframe/ui/react'
import { formatMinor } from '../../shared/money'
import type { FinancialsSnapshot } from '../../shared/types'
import { MonthlyCashFlowChart } from './SvgCharts'

export interface OverviewViewProps {
  snapshot: FinancialsSnapshot
  onUpdateReportWindow: (reportStart: string, reportEnd: string) => Promise<void>
}

export function OverviewView({
  snapshot,
  onUpdateReportWindow
}: OverviewViewProps): JSX.Element {
  const { overview, monthly, categories, baseCurrency } = snapshot
  const [startDate, setStartDate] = useState(overview.reportStart)
  const [endDate, setEndDate] = useState(overview.reportEnd)
  const [edited, setEdited] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!edited) {
      setStartDate(overview.reportStart)
      setEndDate(overview.reportEnd)
    }
  }, [edited, overview.reportStart, overview.reportEnd])

  const dirty = startDate !== overview.reportStart || endDate !== overview.reportEnd
  const maxCatMinor = Math.max(...categories.map((c) => Math.max(0, c.netMinor)), 1)

  const handleApplyWindow = async (): Promise<void> => {
    setSaving(true)
    try {
      await onUpdateReportWindow(startDate, endDate)
      setEdited(false)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className="fin-toolbar-row">
        <div className="fin-inline-group">
          <span className="fin-subtitle">Report window</span>
          <DatePicker
            controlSize="sm"
            value={startDate}
            onChange={(val) => {
              setStartDate(val)
              setEdited(true)
            }}
            aria-label="Report start date"
          />
          <span className="fin-subtitle">to</span>
          <DatePicker
            controlSize="sm"
            value={endDate}
            onChange={(val) => {
              setEndDate(val)
              setEdited(true)
            }}
            aria-label="Report end date"
          />
          {dirty ? (
            <Button variant="primary" size="sm" disabled={saving} onClick={() => void handleApplyWindow()}>
              Apply
            </Button>
          ) : null}
        </div>
        <div className="fin-inline-group">
          <Badge tone="neutral">{overview.transactionCount} transactions</Badge>
          <Badge tone="neutral">{overview.matchedTransferPairs} transfer pairs</Badge>
          <Badge tone={overview.runningBalanceDiscrepancies === 0 ? 'ok' : 'warn'}>
            {overview.runningBalanceDiscrepancies} balance diffs
          </Badge>
        </div>
      </div>

      <div className="fin-kpi-grid">
        <div className="fin-kpi-card">
          <span className="fin-kpi-label">Identified Income</span>
          <span className="fin-kpi-value fin-tone-blue">
            {formatMinor(overview.incomeMinor, baseCurrency)}
          </span>
          <span className="fin-kpi-sub">Salary & employer benefits only</span>
        </div>

        <div className="fin-kpi-card">
          <span className="fin-kpi-label">Spending Net of Refunds</span>
          <span className="fin-kpi-value">
            {formatMinor(overview.netSpendingMinor, baseCurrency)}
          </span>
          <span className="fin-kpi-sub">
            {overview.fullMonthAvgSpendingMinor !== null
              ? `Full-month avg ${formatMinor(overview.fullMonthAvgSpendingMinor, baseCurrency)}`
              : 'No full months yet'}
          </span>
        </div>

        <div className={`fin-kpi-card ${overview.residualMinor >= 0 ? 'fin-kpi-card--ok' : 'fin-kpi-card--err'}`}>
          <span className="fin-kpi-label">Cash-Flow Residual</span>
          <span className="fin-kpi-value">
            {formatMinor(overview.residualMinor, baseCurrency)}
          </span>
          <span className="fin-kpi-sub">Income − spend − cash − unknown (not net worth)</span>
        </div>

        <div className="fin-kpi-card">
          <span className="fin-kpi-label">Cash Withdrawals</span>
          <span className="fin-kpi-value">
            {formatMinor(overview.cashWithdrawalsMinor, baseCurrency)}
          </span>
          <span className="fin-kpi-sub">
            Unclassified out: {formatMinor(overview.unclassifiedOutflowsMinor, baseCurrency)}
          </span>
        </div>

        <div className="fin-kpi-card">
          <span className="fin-kpi-label">Capital Payments</span>
          <span className="fin-kpi-value">
            {formatMinor(overview.capitalPaymentsMinor, baseCurrency)}
          </span>
          <span className="fin-kpi-sub">Excluded from everyday spending</span>
        </div>

        <div className="fin-kpi-card">
          <span className="fin-kpi-label">Net Investment Cash Flow</span>
          <span className="fin-kpi-value">
            {formatMinor(overview.netInvestmentOutflowMinor, baseCurrency)}
          </span>
          <span className="fin-kpi-sub">Funding minus redemptions (not return)</span>
        </div>
      </div>

      {overview.comparablePeriods.length === 2 ? (
        <div className="fin-card">
          <div className="fin-card-header">
            <h3 className="fin-section-title">Comparable Period (YoY)</h3>
            <span className="fin-subtitle">Same completed-month span across consecutive years</span>
          </div>
          <div className="fin-table-wrap">
            <table className="fin-table">
              <thead>
                <tr>
                  <th>Period</th>
                  <th className="fin-num">Income</th>
                  <th className="fin-num">Net Spending</th>
                  <th className="fin-num">Cash + Unknown</th>
                </tr>
              </thead>
              <tbody>
                {overview.comparablePeriods.map((p) => (
                  <tr key={p.label}>
                    <td>{p.label}</td>
                    <td className="fin-num">{formatMinor(p.incomeMinor, baseCurrency)}</td>
                    <td className="fin-num">{formatMinor(p.netSpendMinor, baseCurrency)}</td>
                    <td className="fin-num">{formatMinor(p.cashAndUnknownMinor, baseCurrency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      <div className="fin-card">
        <div className="fin-card-header">
          <h3 className="fin-section-title">Monthly Income vs. Net Spending</h3>
          <span className="fin-subtitle">Transfers, capital payments, and investment funding excluded</span>
        </div>
        <MonthlyCashFlowChart rows={monthly} currency={baseCurrency} />
      </div>

      <div className="fin-split-2">
        <div className="fin-card">
          <div className="fin-card-header">
            <h3 className="fin-section-title">Monthly Cash Flow</h3>
            <span className="fin-subtitle">{monthly.length} months</span>
          </div>
          <div className="fin-table-wrap">
            <table className="fin-table">
              <thead>
                <tr>
                  <th>Month</th>
                  <th className="fin-num">Income</th>
                  <th className="fin-num">Net Spend</th>
                  <th className="fin-num">Cash</th>
                  <th className="fin-num">Residual</th>
                  <th>Coverage</th>
                </tr>
              </thead>
              <tbody>
                {monthly.map((m) => (
                  <tr key={m.month}>
                    <td className="fin-mono">{m.month}</td>
                    <td className="fin-num">{formatMinor(m.incomeMinor, baseCurrency)}</td>
                    <td className="fin-num">{formatMinor(m.netSpendMinor, baseCurrency)}</td>
                    <td className="fin-num">{formatMinor(m.cashMinor, baseCurrency)}</td>
                    <td className={`fin-num ${m.residualMinor < 0 ? 'fin-tone-err' : ''}`}>
                      {formatMinor(m.residualMinor, baseCurrency)}
                    </td>
                    <td>
                      <Badge tone={m.coverage === 'Full month' ? 'ok' : 'warn'}>
                        {m.coverage}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="fin-card">
          <div className="fin-card-header">
            <h3 className="fin-section-title">Spending Categories</h3>
            <span className="fin-subtitle">{categories.length} categories</span>
          </div>
          <div className="fin-table-wrap">
            <table className="fin-table">
              <thead>
                <tr>
                  <th>Category</th>
                  <th>Group</th>
                  <th className="fin-num">Net</th>
                </tr>
              </thead>
              <tbody>
                {categories.map((c) => {
                  const pct = Math.max(0, Math.min(100, (c.netMinor / maxCatMinor) * 100))
                  const barClass =
                    c.group === 'Necessities'
                      ? 'fin-bar-fill--ok'
                      : c.group === 'Justifiable'
                        ? 'fin-bar-fill--warn'
                        : 'fin-bar-fill--err'
                  return (
                    <tr key={c.category}>
                      <td>
                        <div>{c.category}</div>
                        <div className="fin-bar-track" style={{ marginTop: 4 }}>
                          <div className={`fin-bar-fill ${barClass}`} style={{ width: `${pct}%` }} />
                        </div>
                      </td>
                      <td>
                        <Badge
                          tone={
                            c.group === 'Necessities'
                              ? 'ok'
                              : c.group === 'Justifiable'
                                ? 'warn'
                                : 'err'
                          }
                        >
                          {c.group}
                        </Badge>
                      </td>
                      <td className="fin-num">{formatMinor(c.netMinor, baseCurrency)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </>
  )
}
