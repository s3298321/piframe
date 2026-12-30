/**
 * 12-Month Projected Net Worth planner:
 * - Editable Opening, Loans, Budget/Reserve & Caps assumptions + "Seed from Net Worth"
 * - Stability Checks KPI cards & SVG trajectory chart
 * - Horizontal month-by-month matrix with Targets, Projected Balances & Actuals vs Targets
 */

import { useEffect, useState, type JSX } from 'react'
import { Badge, Button, Input } from '@piframe/ui/react'
import { formatMajor } from '../../shared/money'
import { seedProjectionFromNetWorth } from '../../shared/projection'
import type { FinancialsSnapshot, ProjectionState } from '../../shared/types'
import { ProjectionTrajectoryChart } from './SvgCharts'

export interface ProjectionViewProps {
  snapshot: FinancialsSnapshot
  onSaveProjection: (next: ProjectionState) => Promise<void>
}

export function ProjectionView({
  snapshot,
  onSaveProjection
}: ProjectionViewProps): JSX.Element {
  const { projection, projectionState, netWorth, baseCurrency } = snapshot
  const [draft, setDraft] = useState<ProjectionState>(projectionState)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!dirty) {
      setDraft(projectionState)
    }
  }, [projectionState, dirty])

  const patchDraft = (patch: Partial<ProjectionState>): void => {
    setDirty(true)
    setDraft((prev) => ({ ...prev, ...patch }))
  }

  const updateDraft = (updater: (prev: ProjectionState) => ProjectionState): void => {
    setDirty(true)
    setDraft(updater)
  }

  const handleSave = async (): Promise<void> => {
    setSaving(true)
    try {
      await onSaveProjection(draft)
      setDirty(false)
    } finally {
      setSaving(false)
    }
  }

  const handleSeedFromNetWorth = (): void => {
    updateDraft((prev) =>
      seedProjectionFromNetWorth(prev, netWorth, new Date().toISOString().slice(0, 10))
    )
  }

  return (
    <>
      <div className="fin-kpi-grid">
        <div className="fin-kpi-card fin-kpi-card--ok">
          <span className="fin-kpi-label">End Tracked Net Worth</span>
          <span className="fin-kpi-value fin-tone-ok">
            {formatMajor(projection.endingTrackedNetWorth, baseCurrency)}
          </span>
          <span className="fin-kpi-sub">
            Opening: {formatMajor(projection.openingTrackedWealth, baseCurrency)}
          </span>
        </div>

        <div className="fin-kpi-card">
          <span className="fin-kpi-label">Reserve Target</span>
          <span className="fin-kpi-value">
            {formatMajor(projection.reserveTarget, baseCurrency)}
          </span>
          <span className="fin-kpi-sub">
            Opening gap to min: {formatMajor(projection.openingGapToMinimum, baseCurrency)}
          </span>
        </div>

        <div className="fin-kpi-card">
          <span className="fin-kpi-label">First Investment Month</span>
          <span className="fin-kpi-value fin-tone-blue">
            {projection.firstInvestmentMonth ?? 'Beyond horizon'}
          </span>
          <span className="fin-kpi-sub">
            Total contributions: {formatMajor(projection.totalPlannedContributions, baseCurrency)}
          </span>
        </div>

        <div className="fin-kpi-card">
          <span className="fin-kpi-label">Monthly Surplus After Caps</span>
          <span className="fin-kpi-value">
            {formatMajor(projection.monthlySurplusAfterCaps, baseCurrency)}
          </span>
          <span className="fin-kpi-sub">
            Target score: {projection.targetSpendingScore.toFixed(1)} / 10
          </span>
        </div>

        <div className="fin-kpi-card">
          <span className="fin-kpi-label">Cash After Shock</span>
          <span className={`fin-kpi-value ${projection.cashAfterShock < 0 ? 'fin-tone-err' : ''}`}>
            {formatMajor(projection.cashAfterShock, baseCurrency)}
          </span>
          <span className="fin-kpi-sub">
            {projection.stressTestSurplus !== null
              ? `Stress surplus: ${formatMajor(projection.stressTestSurplus, baseCurrency)}`
              : `Principal paid: ${formatMajor(projection.cumulativePrincipalPaid, baseCurrency)}`}
          </span>
        </div>
      </div>

      <div className="fin-card">
        <div className="fin-card-header">
          <h3 className="fin-section-title">Scenario Assumptions</h3>
          <div className="fin-inline-group">
            <Button variant="ghost" size="sm" onClick={handleSeedFromNetWorth}>
              Seed from Net Worth
            </Button>
            <Button variant="primary" size="sm" disabled={saving} onClick={() => void handleSave()}>
              {saving ? 'Saving…' : 'Save Projection'}
            </Button>
          </div>
        </div>

        <div className="fin-form-grid">
          <div className="fin-field">
            <label>Opening Date</label>
            <Input
              controlSize="sm"
              value={draft.openingDate}
              onChange={(e) => patchDraft({ openingDate: e.target.value })}
            />
          </div>
          <div className="fin-field">
            <label>Horizon (Months)</label>
            <Input
              controlSize="sm"
              type="number"
              value={draft.horizonMonths}
              onChange={(e) => patchDraft({ horizonMonths: Number(e.target.value) || 12 })}
            />
          </div>
          <div className="fin-field">
            <label>Opening Cash</label>
            <Input
              controlSize="sm"
              type="number"
              value={draft.openingCash}
              onChange={(e) => patchDraft({ openingCash: Number(e.target.value) || 0 })}
            />
          </div>
          <div className="fin-field">
            <label>Opening Portfolio</label>
            <Input
              controlSize="sm"
              type="number"
              value={draft.openingPortfolio}
              onChange={(e) => patchDraft({ openingPortfolio: Number(e.target.value) || 0 })}
            />
          </div>
          <div className="fin-field">
            <label>Opening Retirement</label>
            <Input
              controlSize="sm"
              type="number"
              value={draft.openingRetirement}
              onChange={(e) => patchDraft({ openingRetirement: Number(e.target.value) || 0 })}
            />
          </div>
          <div className="fin-field">
            <label>Monthly Take-Home Target</label>
            <Input
              controlSize="sm"
              type="number"
              value={draft.monthlyIncomeTarget}
              onChange={(e) =>
                patchDraft({ monthlyIncomeTarget: Number(e.target.value) || 0 })
              }
            />
          </div>
          <div className="fin-field">
            <label>Green Living Target</label>
            <Input
              controlSize="sm"
              type="number"
              value={draft.greenLivingTarget}
              onChange={(e) => patchDraft({ greenLivingTarget: Number(e.target.value) || 0 })}
            />
          </div>
          <div className="fin-field">
            <label>Yellow Cap</label>
            <Input
              controlSize="sm"
              type="number"
              value={draft.yellowTarget}
              onChange={(e) => patchDraft({ yellowTarget: Number(e.target.value) || 0 })}
            />
          </div>
          <div className="fin-field">
            <label>Red Cap</label>
            <Input
              controlSize="sm"
              type="number"
              value={draft.redTarget}
              onChange={(e) => patchDraft({ redTarget: Number(e.target.value) || 0 })}
            />
          </div>
          <div className="fin-field">
            <label>Monthly Invest Ceiling</label>
            <Input
              controlSize="sm"
              type="number"
              value={draft.monthlyInvestmentCeiling}
              onChange={(e) =>
                patchDraft({ monthlyInvestmentCeiling: Number(e.target.value) || 0 })
              }
            />
          </div>
          <div className="fin-field">
            <label>Reserve Months</label>
            <Input
              controlSize="sm"
              type="number"
              value={draft.reserveMonths}
              onChange={(e) => patchDraft({ reserveMonths: Number(e.target.value) || 0 })}
            />
          </div>
          <div className="fin-field">
            <label>Min Liquid Reserve</label>
            <Input
              controlSize="sm"
              type="number"
              value={draft.minLiquidReserve}
              onChange={(e) => patchDraft({ minLiquidReserve: Number(e.target.value) || 0 })}
            />
          </div>
        </div>
      </div>

      <div className="fin-card">
        <div className="fin-card-header">
          <h3 className="fin-section-title">Projected Trajectory</h3>
          <span className="fin-subtitle">
            Reserve-gated investing activates once available cash clears the reserve target
          </span>
        </div>
        <ProjectionTrajectoryChart
          months={projection.months}
          reserveTarget={projection.reserveTarget}
          currency={baseCurrency}
        />
      </div>

      <div className="fin-card">
        <div className="fin-card-header">
          <h3 className="fin-section-title">Monthly Plan Matrix</h3>
          <span className="fin-subtitle">
            Enter verified monthly net investments in the Actuals section and click Save Projection
          </span>
        </div>
        <div className="fin-table-wrap">
          <table className="fin-table fin-table-matrix">
            <thead>
              <tr>
                <th>Metric</th>
                {projection.months.map((m) => (
                  <th key={m.month} className="fin-num fin-mono">
                    {m.month}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>TARGET · Take-home salary ≥</td>
                {projection.months.map((m) => (
                  <td key={m.month} className="fin-num fin-tone-blue">
                    {formatMajor(m.incomeTarget, baseCurrency)}
                  </td>
                ))}
              </tr>
              <tr>
                <td>TARGET · Green living ≤</td>
                {projection.months.map((m) => (
                  <td key={m.month} className="fin-num fin-tone-ok">
                    {formatMajor(m.greenTarget, baseCurrency)}
                  </td>
                ))}
              </tr>
              <tr>
                <td>TARGET · Yellow / Red ≤</td>
                {projection.months.map((m) => (
                  <td key={m.month} className="fin-num fin-tone-warn">
                    {formatMajor(m.yellowTarget, baseCurrency)} / {formatMajor(m.redTarget, baseCurrency)}
                  </td>
                ))}
              </tr>
              <tr>
                <td>Provisions + Mortgage</td>
                {projection.months.map((m) => (
                  <td key={m.month} className="fin-num">
                    {formatMajor(m.provisionsTotal + m.mortgageInclInsurance, baseCurrency)}
                  </td>
                ))}
              </tr>
              <tr>
                <td>TARGET · Amount to invest</td>
                {projection.months.map((m) => (
                  <td key={m.month} className="fin-num fin-tone-blue" style={{ fontWeight: 600 }}>
                    {formatMajor(m.investTarget, baseCurrency)}
                  </td>
                ))}
              </tr>
              <tr>
                <td>Available cash (month-end)</td>
                {projection.months.map((m) => (
                  <td key={m.month} className="fin-num">
                    {formatMajor(m.endCash, baseCurrency)}
                  </td>
                ))}
              </tr>
              <tr>
                <td>Investment portfolio</td>
                {projection.months.map((m) => (
                  <td key={m.month} className="fin-num">
                    {formatMajor(m.endPortfolio, baseCurrency)}
                  </td>
                ))}
              </tr>
              <tr>
                <td>Home equity</td>
                {projection.months.map((m) => (
                  <td key={m.month} className="fin-num">
                    {formatMajor(m.homeEquity, baseCurrency)}
                  </td>
                ))}
              </tr>
              <tr>
                <td style={{ fontWeight: 600 }}>Tracked net worth</td>
                {projection.months.map((m) => (
                  <td key={m.month} className="fin-num fin-tone-ok" style={{ fontWeight: 600 }}>
                    {formatMajor(m.trackedNetWorth, baseCurrency)}
                  </td>
                ))}
              </tr>
              <tr>
                <td>Spending cap check (actual)</td>
                {projection.months.map((m) => (
                  <td key={m.month} className="fin-num">
                    {m.spendingCapCheck ? (
                      <Badge
                        tone={
                          m.spendingCapCheck === 'Within caps'
                            ? 'ok'
                            : m.spendingCapCheck === 'Over cap'
                              ? 'err'
                              : 'warn'
                        }
                      >
                        {m.spendingCapCheck}
                      </Badge>
                    ) : (
                      '—'
                    )}
                  </td>
                ))}
              </tr>
              <tr>
                <td>Salary check (actual)</td>
                {projection.months.map((m) => (
                  <td key={m.month} className="fin-num">
                    {m.salaryTargetCheck ? (
                      <Badge tone={m.salaryTargetCheck === 'Met' ? 'ok' : 'warn'}>
                        {m.salaryTargetCheck}
                      </Badge>
                    ) : (
                      '—'
                    )}
                  </td>
                ))}
              </tr>
              <tr>
                <td>Actual net invested</td>
                {projection.months.map((m) => (
                  <td key={m.month} className="fin-num">
                    <Input
                      controlSize="sm"
                      type="number"
                      aria-label={`Actual invested ${m.month}`}
                      value={draft.actualNetInvestedByMonth[m.month] ?? ''}
                      placeholder="—"
                      onChange={(e) =>
                        updateDraft((prev) => ({
                          ...prev,
                          actualNetInvestedByMonth: {
                            ...prev.actualNetInvestedByMonth,
                            [m.month]: e.target.value === '' ? null : Number(e.target.value)
                          }
                        }))
                      }
                    />
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </>
  )
}
