/**
 * Zero-dependency responsive SVG charts using @piframe/ui semantic CSS variables:
 * - MonthlyCashFlowChart (Income vs. Net Spending line chart)
 * - SpendingStackedBarChart (Necessities / Justifiable / Unjustifiable stacked bars)
 * - ProjectionTrajectoryChart (Tracked Net Worth & Available Cash vs. Reserve Target)
 */

import type { JSX } from 'react'
import { formatMajor, formatMinor } from '../../shared/money'
import type {
  MonthlyCashFlowRow,
  MonthlySpendingGroupRow,
  ProjectionMonthColumn
} from '../../shared/types'

function shortMonthLabel(ym: string): string {
  const [y, m] = ym.split('-')
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const idx = Number(m) - 1
  return `${names[idx] ?? m} ${y.slice(2)}`
}

function niceMax(rawMax: number): number {
  if (rawMax <= 0) return 100
  const exp = Math.pow(10, Math.floor(Math.log10(rawMax)))
  const norm = rawMax / exp
  const step = norm <= 1.5 ? 1.5 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10
  return step * exp
}

export function MonthlyCashFlowChart({
  rows,
  currency
}: {
  rows: MonthlyCashFlowRow[]
  currency: string
}): JSX.Element {
  if (rows.length === 0) {
    return <p className="fin-subtitle">No monthly cash-flow data in the selected window.</p>
  }

  const width = 760
  const height = 220
  const padL = 62
  const padR = 18
  const padT = 16
  const padB = 30
  const plotW = width - padL - padR
  const plotH = height - padT - padB

  const maxVal = niceMax(
    Math.max(
      ...rows.map((r) => Math.max(r.incomeMinor / 100, r.netSpendMinor / 100)),
      100
    )
  )

  const xAt = (i: number) =>
    rows.length === 1 ? padL + plotW / 2 : padL + (i / (rows.length - 1)) * plotW
  const yAt = (val: number) => padT + plotH - (Math.max(0, val) / maxVal) * plotH

  const incomePath = rows
    .map((r, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i).toFixed(1)} ${yAt(r.incomeMinor / 100).toFixed(1)}`)
    .join(' ')
  const spendPath = rows
    .map((r, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i).toFixed(1)} ${yAt(r.netSpendMinor / 100).toFixed(1)}`)
    .join(' ')

  const ticks = [0, 0.25, 0.5, 0.75, 1]
  const labelStride = Math.max(1, Math.ceil(rows.length / 8))

  return (
    <div className="fin-chart-wrap">
      <div className="fin-chart-legend" style={{ marginBottom: 6 }}>
        <span>
          <span className="fin-legend-dot" style={{ background: 'var(--logo-blue)' }} />
          Income
        </span>
        <span>
          <span className="fin-legend-dot" style={{ background: 'var(--err)' }} />
          Net spending
        </span>
      </div>
      <svg
        className="fin-chart-svg"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Monthly income and net spending chart"
      >
        {ticks.map((t) => {
          const val = maxVal * t
          const y = yAt(val)
          return (
            <g key={t}>
              <line x1={padL} x2={width - padR} y1={y} y2={y} className="fin-chart-grid" />
              <text x={padL - 8} y={y + 3} textAnchor="end" className="fin-chart-label">
                {formatMajor(val, currency).replace(/\.00$/, '')}
              </text>
            </g>
          )
        })}

        <path d={incomePath} fill="none" stroke="var(--logo-blue)" strokeWidth="2.2" />
        <path d={spendPath} fill="none" stroke="var(--err)" strokeWidth="2.2" />

        {rows.map((r, i) => (
          <g key={r.month}>
            <circle cx={xAt(i)} cy={yAt(r.incomeMinor / 100)} r="3" fill="var(--logo-blue)">
              <title>{`${shortMonthLabel(r.month)} Income: ${formatMinor(r.incomeMinor, currency)}`}</title>
            </circle>
            <circle cx={xAt(i)} cy={yAt(r.netSpendMinor / 100)} r="3" fill="var(--err)">
              <title>{`${shortMonthLabel(r.month)} Net spend: ${formatMinor(r.netSpendMinor, currency)}`}</title>
            </circle>
            {i % labelStride === 0 || i === rows.length - 1 ? (
              <text x={xAt(i)} y={height - 8} textAnchor="middle" className="fin-chart-label">
                {shortMonthLabel(r.month)}
              </text>
            ) : null}
          </g>
        ))}
      </svg>
    </div>
  )
}

export function SpendingStackedBarChart({
  rows,
  currency
}: {
  rows: MonthlySpendingGroupRow[]
  currency: string
}): JSX.Element {
  if (rows.length === 0) {
    return <p className="fin-subtitle">No spending data in the selected date range.</p>
  }

  const width = 760
  const height = 230
  const padL = 62
  const padR = 16
  const padT = 14
  const padB = 30
  const plotW = width - padL - padR
  const plotH = height - padT - padB

  const maxVal = niceMax(Math.max(...rows.map((r) => r.totalMinor / 100), 100))
  const slotW = plotW / rows.length
  const barW = Math.max(6, Math.min(28, slotW * 0.68))
  const yAt = (val: number) => padT + plotH - (Math.max(0, val) / maxVal) * plotH
  const hFor = (val: number) => (Math.max(0, val) / maxVal) * plotH
  const ticks = [0, 0.25, 0.5, 0.75, 1]
  const labelStride = Math.max(1, Math.ceil(rows.length / 8))

  return (
    <div className="fin-chart-wrap">
      <div className="fin-chart-legend" style={{ marginBottom: 6 }}>
        <span>
          <span className="fin-legend-dot" style={{ background: 'var(--ok)' }} />
          Necessities
        </span>
        <span>
          <span className="fin-legend-dot" style={{ background: 'var(--warn)' }} />
          Justifiable
        </span>
        <span>
          <span className="fin-legend-dot" style={{ background: 'var(--err)' }} />
          Unjustifiable
        </span>
      </div>
      <svg
        className="fin-chart-svg"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Monthly stacked spending by group"
      >
        {ticks.map((t) => {
          const val = maxVal * t
          const y = yAt(val)
          return (
            <g key={t}>
              <line x1={padL} x2={width - padR} y1={y} y2={y} className="fin-chart-grid" />
              <text x={padL - 8} y={y + 3} textAnchor="end" className="fin-chart-label">
                {formatMajor(val, currency).replace(/\.00$/, '')}
              </text>
            </g>
          )
        })}

        {rows.map((r, i) => {
          const cx = padL + i * slotW + slotW / 2
          const x = cx - barW / 2
          const nec = r.necessitiesMinor / 100
          const yel = r.justifiableMinor / 100
          const red = r.unjustifiableMinor / 100

          const necH = hFor(nec)
          const yelH = hFor(yel)
          const redH = hFor(red)
          const necY = padT + plotH - necH
          const yelY = necY - yelH
          const redY = yelY - redH

          return (
            <g key={r.month}>
              {necH > 0 ? (
                <rect x={x} y={necY} width={barW} height={necH} fill="var(--ok)" rx="1">
                  <title>{`${shortMonthLabel(r.month)} Necessities: ${formatMinor(r.necessitiesMinor, currency)}`}</title>
                </rect>
              ) : null}
              {yelH > 0 ? (
                <rect x={x} y={yelY} width={barW} height={yelH} fill="var(--warn)" rx="1">
                  <title>{`${shortMonthLabel(r.month)} Justifiable: ${formatMinor(r.justifiableMinor, currency)}`}</title>
                </rect>
              ) : null}
              {redH > 0 ? (
                <rect x={x} y={redY} width={barW} height={redH} fill="var(--err)" rx="1">
                  <title>{`${shortMonthLabel(r.month)} Unjustifiable: ${formatMinor(r.unjustifiableMinor, currency)}`}</title>
                </rect>
              ) : null}
              {i % labelStride === 0 || i === rows.length - 1 ? (
                <text x={cx} y={height - 8} textAnchor="middle" className="fin-chart-label">
                  {shortMonthLabel(r.month)}
                </text>
              ) : null}
            </g>
          )
        })}
      </svg>
    </div>
  )
}

export function ProjectionTrajectoryChart({
  months,
  reserveTarget,
  currency
}: {
  months: ProjectionMonthColumn[]
  reserveTarget: number
  currency: string
}): JSX.Element {
  if (months.length === 0) {
    return <p className="fin-subtitle">Configure opening balances to view the projection trajectory.</p>
  }

  const width = 760
  const height = 210
  const padL = 68
  const padR = 18
  const padT = 16
  const padB = 30
  const plotW = width - padL - padR
  const plotH = height - padT - padB

  const allVals = [
    ...months.map((m) => m.trackedNetWorth),
    ...months.map((m) => m.endCash),
    reserveTarget,
    0
  ]
  const minVal = Math.min(0, ...allVals)
  const maxVal = niceMax(Math.max(...allVals, 100))
  const span = Math.max(1, maxVal - minVal)

  const xAt = (i: number) =>
    months.length === 1 ? padL + plotW / 2 : padL + (i / (months.length - 1)) * plotW
  const yAt = (v: number) => padT + plotH - ((v - minVal) / span) * plotH

  const nwPath = months
    .map((m, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i).toFixed(1)} ${yAt(m.trackedNetWorth).toFixed(1)}`)
    .join(' ')
  const cashPath = months
    .map((m, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i).toFixed(1)} ${yAt(m.endCash).toFixed(1)}`)
    .join(' ')

  const ticks = [0, 0.25, 0.5, 0.75, 1]
  const resY = yAt(reserveTarget)

  return (
    <div className="fin-chart-wrap">
      <div className="fin-chart-legend" style={{ marginBottom: 6 }}>
        <span>
          <span className="fin-legend-dot" style={{ background: 'var(--ok)' }} />
          Tracked Net Worth
        </span>
        <span>
          <span className="fin-legend-dot" style={{ background: 'var(--logo-blue)' }} />
          Available Cash
        </span>
        <span>
          <span className="fin-legend-dot" style={{ background: 'var(--warn)' }} />
          Reserve Target ({formatMajor(reserveTarget, currency)})
        </span>
      </div>
      <svg
        className="fin-chart-svg"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Projected net worth and cash reserve trajectory"
      >
        {ticks.map((t) => {
          const val = minVal + span * t
          const y = yAt(val)
          return (
            <g key={t}>
              <line x1={padL} x2={width - padR} y1={y} y2={y} className="fin-chart-grid" />
              <text x={padL - 8} y={y + 3} textAnchor="end" className="fin-chart-label">
                {formatMajor(val, currency).replace(/\.00$/, '')}
              </text>
            </g>
          )
        })}

        <line
          x1={padL}
          x2={width - padR}
          y1={resY}
          y2={resY}
          stroke="var(--warn)"
          strokeDasharray="4 4"
          strokeWidth="1.4"
        />
        <path d={nwPath} fill="none" stroke="var(--ok)" strokeWidth="2.4" />
        <path d={cashPath} fill="none" stroke="var(--logo-blue)" strokeWidth="2" />

        {months.map((m, i) => (
          <g key={m.month}>
            <circle cx={xAt(i)} cy={yAt(m.trackedNetWorth)} r="3.2" fill="var(--ok)">
              <title>{`${shortMonthLabel(m.month)} Tracked NW: ${formatMajor(m.trackedNetWorth, currency)}`}</title>
            </circle>
            <circle cx={xAt(i)} cy={yAt(m.endCash)} r="2.8" fill="var(--logo-blue)">
              <title>{`${shortMonthLabel(m.month)} Cash: ${formatMajor(m.endCash, currency)}`}</title>
            </circle>
            <text x={xAt(i)} y={height - 8} textAnchor="middle" className="fin-chart-label">
              {shortMonthLabel(m.month)}
            </text>
          </g>
        ))}
      </svg>
    </div>
  )
}
