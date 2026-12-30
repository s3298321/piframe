import { useState, type JSX } from 'react'

export interface ChartPoint {
  date: string
  value: number
  detail?: string
}

export interface TrendLineChartProps {
  primarySeries: readonly ChartPoint[]
  secondarySeries?: readonly ChartPoint[]
  referenceLine?: { value: number; label: string } | null
  unit: string
  yLabel?: string
  emptyLabel?: string
}

const CHART_W = 640
const CHART_H = 200
const PAD_LEFT = 46
const PAD_RIGHT = 18
const PAD_TOP = 16
const PAD_BOTTOM = 28

export function TrendLineChart({
  primarySeries,
  secondarySeries = [],
  referenceLine = null,
  unit,
  yLabel,
  emptyLabel = 'No data logged yet.'
}: TrendLineChartProps): JSX.Element {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)

  if (primarySeries.length === 0) {
    return <div className="gym-muted-empty">{emptyLabel}</div>
  }

  const allValues: number[] = primarySeries.map((p) => p.value)
  for (const p of secondarySeries) allValues.push(p.value)
  if (referenceLine && Number.isFinite(referenceLine.value)) {
    allValues.push(referenceLine.value)
  }

  let minVal = Math.min(...allValues)
  let maxVal = Math.max(...allValues)
  if (Math.abs(maxVal - minVal) < 0.0001) {
    const pad = Math.max(1, Math.abs(minVal) * 0.1)
    minVal -= pad
    maxVal += pad
  } else {
    const span = maxVal - minVal
    minVal -= span * 0.12
    maxVal += span * 0.12
  }
  const range = Math.max(0.001, maxVal - minVal)

  const plotW = CHART_W - PAD_LEFT - PAD_RIGHT
  const plotH = CHART_H - PAD_TOP - PAD_BOTTOM

  const xForIndex = (idx: number, count: number): number => {
    if (count <= 1) return PAD_LEFT + plotW / 2
    return PAD_LEFT + (idx / (count - 1)) * plotW
  }

  const yForValue = (val: number): number => {
    const ratio = (val - minVal) / range
    return PAD_TOP + plotH - ratio * plotH
  }

  const buildPolyline = (series: readonly ChartPoint[]): string =>
    series
      .map((pt, idx) => `${xForIndex(idx, series.length).toFixed(1)},${yForValue(pt.value).toFixed(1)}`)
      .join(' ')

  const yTicks = [0, 0.5, 1].map((t) => {
    const value = minVal + t * range
    return {
      value: Math.round(value * 10) / 10,
      y: yForValue(value)
    }
  })

  const firstPt = primarySeries[0]
  const lastPt = primarySeries[primarySeries.length - 1]
  const activePoint =
    hoveredIdx !== null && primarySeries[hoveredIdx] ? primarySeries[hoveredIdx] : lastPt

  return (
    <div className="gym-chart-container">
      <div className="gym-chart-readout">
        <span className="gym-muted">{yLabel ?? 'Trend'}</span>
        <span className="gym-chart-readout-val">
          {activePoint.date}:{' '}
          <strong>
            {activePoint.value}
            {unit ? ` ${unit}` : ''}
          </strong>
          {activePoint.detail ? ` (${activePoint.detail})` : ''}
        </span>
      </div>
      <svg
        className="gym-svg-chart"
        viewBox={`0 0 ${CHART_W} ${CHART_H}`}
        role="img"
        aria-label={yLabel ?? 'Progression chart'}
      >
        {yTicks.map((tick, idx) => (
          <g key={idx}>
            <line
              className="gym-chart-grid-line"
              x1={PAD_LEFT}
              x2={CHART_W - PAD_RIGHT}
              y1={tick.y}
              y2={tick.y}
            />
            <text
              className="gym-chart-axis-text"
              x={PAD_LEFT - 6}
              y={tick.y + 3}
              textAnchor="end"
            >
              {tick.value}
            </text>
          </g>
        ))}

        {referenceLine && Number.isFinite(referenceLine.value) && (
          <g>
            <line
              className="gym-chart-ref-line"
              x1={PAD_LEFT}
              x2={CHART_W - PAD_RIGHT}
              y1={yForValue(referenceLine.value)}
              y2={yForValue(referenceLine.value)}
            />
            <text
              className="gym-chart-axis-text"
              x={CHART_W - PAD_RIGHT}
              y={Math.max(PAD_TOP + 10, yForValue(referenceLine.value) - 4)}
              textAnchor="end"
            >
              {referenceLine.label}
            </text>
          </g>
        )}

        {secondarySeries.length > 1 && (
          <polyline className="gym-chart-line-secondary" points={buildPolyline(secondarySeries)} />
        )}
        {secondarySeries.map((pt, idx) => (
          <circle
            key={`sec-${pt.date}-${idx}`}
            className="gym-chart-dot--raw"
            cx={xForIndex(idx, secondarySeries.length)}
            cy={yForValue(pt.value)}
            r={2.4}
          />
        ))}

        {primarySeries.length > 1 && (
          <polyline className="gym-chart-line-primary" points={buildPolyline(primarySeries)} />
        )}
        {primarySeries.map((pt, idx) => (
          <circle
            key={`pri-${pt.date}-${idx}`}
            className="gym-chart-dot"
            cx={xForIndex(idx, primarySeries.length)}
            cy={yForValue(pt.value)}
            r={hoveredIdx === idx ? 4.5 : 3}
            onMouseEnter={() => setHoveredIdx(idx)}
            onMouseLeave={() => setHoveredIdx(null)}
          />
        ))}

        <text className="gym-chart-axis-text" x={PAD_LEFT} y={CHART_H - 6} textAnchor="start">
          {firstPt.date}
        </text>
        {primarySeries.length > 1 && (
          <text
            className="gym-chart-axis-text"
            x={CHART_W - PAD_RIGHT}
            y={CHART_H - 6}
            textAnchor="end"
          >
            {lastPt.date}
          </text>
        )}
      </svg>
    </div>
  )
}
