import { useMemo, useState, type JSX } from 'react'
import type { SpreadsheetChart } from '@shared/types'
import {
  CHART_PALETTE_DARK,
  CHART_PALETTE_LIGHT,
  computeNiceAxisScale,
  type ResolvedChartData,
  type ResolvedChartSeries
} from '../../core/spreadsheet'

export interface ChartSvgProps {
  chart: SpreadsheetChart
  data: ResolvedChartData
  width: number
  height: number
  theme: 'dark' | 'light'
  interactive?: boolean
}

interface HoverTooltipState {
  x: number
  y: number
  seriesName: string
  category: string
  valueText: string
  color: string
}

function formatAxisTick(value: number, percentStacked: boolean): string {
  if (percentStacked) return `${Math.round(value * 100)}%`
  const abs = Math.abs(value)
  if (abs === 0) return '0'
  if (abs >= 1_000_000_000) return `${Number((value / 1_000_000_000).toFixed(1))}B`
  if (abs >= 1_000_000) return `${Number((value / 1_000_000).toFixed(1))}M`
  if (abs >= 10_000) return `${Number((value / 1_000).toFixed(1))}K`
  if (Number.isInteger(value)) return String(value)
  return Number(value.toPrecision(4)).toString()
}

function formatValueLabel(value: number, percentMode = false): string {
  if (percentMode) return `${Math.round(value * 100)}%`
  if (Number.isInteger(value)) return value.toLocaleString()
  return Number(value.toPrecision(5)).toLocaleString()
}

function truncateLabel(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return `${text.slice(0, Math.max(1, maxChars - 1))}…`
}

function buildSmoothPath(points: ReadonlyArray<{ x: number; y: number }>): string {
  if (points.length === 0) return ''
  if (points.length === 1) return `M ${points[0]!.x.toFixed(2)} ${points[0]!.y.toFixed(2)}`
  let d = `M ${points[0]!.x.toFixed(2)} ${points[0]!.y.toFixed(2)}`
  if (points.length === 2) {
    return `${d} L ${points[1]!.x.toFixed(2)} ${points[1]!.y.toFixed(2)}`
  }
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)]!
    const p1 = points[i]!
    const p2 = points[i + 1]!
    const p3 = points[Math.min(points.length - 1, i + 2)]!
    const cp1x = p1.x + (p2.x - p0.x) / 6
    const cp1y = p1.y + (p2.y - p0.y) / 6
    const cp2x = p2.x - (p3.x - p1.x) / 6
    const cp2y = p2.y - (p3.y - p1.y) / 6
    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`
  }
  return d
}

function buildPolylinePath(points: ReadonlyArray<{ x: number; y: number }>, smooth: boolean): string {
  if (points.length === 0) return ''
  if (smooth && points.length >= 3) return buildSmoothPath(points)
  return points
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`)
    .join(' ')
}

function polarToCartesian(cx: number, cy: number, r: number, angleRad: number): { x: number; y: number } {
  return {
    x: cx + r * Math.cos(angleRad),
    y: cy + r * Math.sin(angleRad)
  }
}

function describeSliceArc(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  startAngle: number,
  endAngle: number
): string {
  const sweep = endAngle - startAngle
  const largeArc = sweep > Math.PI ? 1 : 0
  const oStart = polarToCartesian(cx, cy, outerR, startAngle)
  const oEnd = polarToCartesian(cx, cy, outerR, endAngle)
  if (innerR <= 0) {
    return [
      `M ${cx.toFixed(2)} ${cy.toFixed(2)}`,
      `L ${oStart.x.toFixed(2)} ${oStart.y.toFixed(2)}`,
      `A ${outerR.toFixed(2)} ${outerR.toFixed(2)} 0 ${largeArc} 1 ${oEnd.x.toFixed(2)} ${oEnd.y.toFixed(2)}`,
      'Z'
    ].join(' ')
  }
  const iEnd = polarToCartesian(cx, cy, innerR, endAngle)
  const iStart = polarToCartesian(cx, cy, innerR, startAngle)
  return [
    `M ${oStart.x.toFixed(2)} ${oStart.y.toFixed(2)}`,
    `A ${outerR.toFixed(2)} ${outerR.toFixed(2)} 0 ${largeArc} 1 ${oEnd.x.toFixed(2)} ${oEnd.y.toFixed(2)}`,
    `L ${iEnd.x.toFixed(2)} ${iEnd.y.toFixed(2)}`,
    `A ${innerR.toFixed(2)} ${innerR.toFixed(2)} 0 ${largeArc} 0 ${iStart.x.toFixed(2)} ${iStart.y.toFixed(2)}`,
    'Z'
  ].join(' ')
}

export function ChartSvg({
  chart,
  data,
  width,
  height,
  theme,
  interactive = true
}: ChartSvgProps): JSX.Element {
  const [tooltip, setTooltip] = useState<HoverTooltipState | null>(null)
  const safeW = Math.max(160, Math.round(width))
  const safeH = Math.max(120, Math.round(height))
  const palette = theme === 'light' ? CHART_PALETTE_LIGHT : CHART_PALETTE_DARK
  const textColor = theme === 'light' ? '#1f2328' : '#e4e4e7'
  const mutedColor = theme === 'light' ? '#57606a' : '#a1a1aa'
  const gridColor = theme === 'light' ? 'rgba(31,35,40,0.10)' : 'rgba(255,255,255,0.10)'
  const axisColor = theme === 'light' ? 'rgba(31,35,40,0.26)' : 'rgba(255,255,255,0.24)'
  const sliceStroke = theme === 'light' ? '#ffffff' : '#18181b'

  const showTitle = Boolean(chart.title && chart.title.trim().length > 0)
  const isPieLike = chart.type === 'pie' || chart.type === 'doughnut'
  const legendPos = chart.legendPosition ?? 'none'
  const legendItems = useMemo(() => {
    if (legendPos === 'none') return []
    if (isPieLike) {
      const firstSeries = data.series[0]
      if (!firstSeries) return []
      return data.categories.map((cat, idx) => ({
        label: cat || `Slice ${idx + 1}`,
        color: palette[idx % palette.length]!
      }))
    }
    return data.series.map((s) => ({ label: s.name, color: s.color }))
  }, [legendPos, isPieLike, data.categories, data.series, palette])

  // Unsupported / Error / Empty placeholder states
  if (chart.unsupportedType) {
    return (
      <div className="sheet-chart-placeholder" style={{ width: safeW, height: safeH }}>
        {chart.title && <div className="sheet-chart-placeholder-title">{chart.title}</div>}
        <div className="sheet-chart-placeholder-body">
          Unsupported chart type: {chart.unsupportedType} — preserved on save
        </div>
      </div>
    )
  }

  if (data.hasFormulaError) {
    return (
      <div className="sheet-chart-placeholder" style={{ width: safeW, height: safeH }}>
        {chart.title && <div className="sheet-chart-placeholder-title">{chart.title}</div>}
        <div className="sheet-chart-placeholder-body">Invalid chart data reference</div>
      </div>
    )
  }

  if (!data.hasNumericData) {
    return (
      <div className="sheet-chart-placeholder" style={{ width: safeW, height: safeH }}>
        {chart.title && <div className="sheet-chart-placeholder-title">{chart.title}</div>}
        <div className="sheet-chart-placeholder-body">No numeric data in range</div>
      </div>
    )
  }

  const showLegend = legendPos !== 'none' && legendItems.length > 0
  const showGridlines = chart.showGridlines !== false && !isPieLike
  const showDataLabels = chart.showDataLabels === true

  // Layout boxes
  const titleH = showTitle ? 26 : 6
  const legendTopH = showLegend && legendPos === 'top' ? 22 : 0
  const legendBottomH = showLegend && legendPos === 'bottom' ? 24 : 0
  const legendSideW = showLegend && (legendPos === 'left' || legendPos === 'right') ? Math.min(110, Math.round(safeW * 0.28)) : 0
  const legendLeftW = legendPos === 'left' ? legendSideW : 0
  const legendRightW = legendPos === 'right' ? legendSideW : 0

  const yAxisTitleW = !isPieLike && chart.yAxisTitle ? 16 : 0
  const xAxisTitleH = !isPieLike && chart.xAxisTitle ? 16 : 0
  const yTickLabelW = isPieLike ? 12 : chart.type === 'bar' ? 60 : 44
  const xTickLabelH = isPieLike ? 10 : 24

  const plotLeft = 10 + legendLeftW + yAxisTitleW + yTickLabelW
  const plotRight = safeW - 14 - legendRightW
  const plotTop = titleH + legendTopH + 8
  const plotBottom = safeH - 10 - legendBottomH - xAxisTitleH - xTickLabelH
  const plotW = Math.max(40, plotRight - plotLeft)
  const plotH = Math.max(40, plotBottom - plotTop)

  const handleEnter = (item: HoverTooltipState): void => {
    if (!interactive) return
    setTooltip(item)
  }
  const handleLeave = (): void => {
    if (!interactive) return
    setTooltip(null)
  }

  const renderLegend = (): JSX.Element | null => {
    if (!showLegend) return null
    const maxItems = legendPos === 'left' || legendPos === 'right' ? 8 : 6
    const shown = legendItems.slice(0, maxItems)
    if (legendPos === 'top' || legendPos === 'bottom') {
      const y = legendPos === 'top' ? titleH + 12 : safeH - 10
      const itemW = Math.min(100, (safeW - 24) / Math.max(1, shown.length))
      const totalW = itemW * shown.length
      const startX = (safeW - totalW) / 2
      return (
        <g className="sheet-chart-legend">
          {shown.map((item, i) => {
            const x = startX + i * itemW
            return (
              <g key={`${item.label}-${i}`} transform={`translate(${x.toFixed(1)}, ${y.toFixed(1)})`}>
                <rect x={0} y={-8} width={9} height={9} rx={2} fill={item.color} />
                <text x={13} y={0} fontSize={10.5} fill={mutedColor}>
                  {truncateLabel(item.label, Math.max(5, Math.floor((itemW - 18) / 6)))}
                </text>
              </g>
            )
          })}
        </g>
      )
    }
    const x = legendPos === 'left' ? 8 : safeW - legendRightW + 6
    const startY = plotTop + 10
    return (
      <g className="sheet-chart-legend">
        {shown.map((item, i) => (
          <g key={`${item.label}-${i}`} transform={`translate(${x.toFixed(1)}, ${(startY + i * 18).toFixed(1)})`}>
            <rect x={0} y={-8} width={9} height={9} rx={2} fill={item.color} />
            <text x={13} y={0} fontSize={10.5} fill={mutedColor}>
              {truncateLabel(item.label, 12)}
            </text>
          </g>
        ))}
      </g>
    )
  }

  const renderPlot = (): JSX.Element | null => {
    // 1. PIE / DOUGHNUT
    if (isPieLike) {
      const firstSeries = data.series[0]
      if (!firstSeries) return null
      const slices: Array<{ idx: number; label: string; value: number; color: string }> = []
      let total = 0
      for (let i = 0; i < firstSeries.values.length; i++) {
        const v = firstSeries.values[i]
        if (v !== null && v > 0) {
          total += v
          slices.push({
            idx: i,
            label: data.categories[i] || `Slice ${i + 1}`,
            value: v,
            color: palette[i % palette.length]!
          })
        }
      }
      if (total <= 0 || slices.length === 0) return null

      const cx = plotLeft + plotW / 2
      const cy = plotTop + plotH / 2
      const outerR = Math.max(20, Math.min(plotW, plotH) * 0.45)
      const innerR = chart.type === 'doughnut' ? outerR * 0.55 : 0

      if (slices.length === 1) {
        const only = slices[0]!
        return (
          <g>
            <circle
              data-pie-slice="0"
              cx={cx}
              cy={cy}
              r={outerR}
              fill={only.color}
              stroke={sliceStroke}
              strokeWidth={1.5}
              onMouseEnter={() =>
                handleEnter({
                  x: cx,
                  y: cy - outerR * 0.5,
                  seriesName: firstSeries.name,
                  category: only.label,
                  valueText: `${formatValueLabel(only.value)} (100%)`,
                  color: only.color
                })
              }
              onMouseLeave={handleLeave}
            />
            {innerR > 0 && <circle cx={cx} cy={cy} r={innerR} fill={sliceStroke} />}
            {showDataLabels && (
              <text x={cx} y={cy} textAnchor="middle" dominantBaseline="central" fontSize={11} fontWeight={600} fill={textColor}>
                100%
              </text>
            )}
          </g>
        )
      }

      let curAngle = -Math.PI / 2
      return (
        <g>
          {slices.map((s) => {
            const frac = s.value / total
            const sweep = frac * Math.PI * 2
            const nextAngle = curAngle + sweep
            const midAngle = (curAngle + nextAngle) / 2
            const pathD = describeSliceArc(cx, cy, outerR, innerR, curAngle, nextAngle)
            const labelPos = polarToCartesian(cx, cy, innerR > 0 ? (outerR + innerR) / 2 : outerR * 0.65, midAngle)
            const pctStr = `${Math.round(frac * 100)}%`
            curAngle = nextAngle
            return (
              <g key={`slice-${s.idx}`}>
                <path
                  data-pie-slice={s.idx}
                  d={pathD}
                  fill={s.color}
                  stroke={sliceStroke}
                  strokeWidth={1.5}
                  onMouseEnter={() =>
                    handleEnter({
                      x: labelPos.x,
                      y: labelPos.y,
                      seriesName: firstSeries.name,
                      category: s.label,
                      valueText: `${formatValueLabel(s.value)} (${pctStr})`,
                      color: s.color
                    })
                  }
                  onMouseLeave={handleLeave}
                />
                {showDataLabels && frac >= 0.05 && (
                  <text
                    x={labelPos.x}
                    y={labelPos.y}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={10}
                    fontWeight={600}
                    fill="#ffffff"
                    pointerEvents="none"
                  >
                    {pctStr}
                  </text>
                )}
              </g>
            )
          })}
        </g>
      )
    }

    // 2. SCATTER (XY)
    if (chart.type === 'scatter') {
      let minX = Infinity
      let maxX = -Infinity
      let minY = Infinity
      let maxY = -Infinity
      for (const s of data.series) {
        const xs = s.xValues ?? []
        for (let i = 0; i < s.values.length; i++) {
          const xv = s.xValues !== undefined ? xs[i] : i + 1
          const yv = s.values[i]
          if (xv !== null && xv !== undefined && yv !== null && yv !== undefined) {
            if (xv < minX) minX = xv
            if (xv > maxX) maxX = xv
            if (yv < minY) minY = yv
            if (yv > maxY) maxY = yv
          }
        }
      }
      if (!Number.isFinite(minX)) return null
      const xScale = computeNiceAxisScale(minX, maxX, { zeroBaseline: false, targetTicks: 5 })
      const yScale = computeNiceAxisScale(minY, maxY, { zeroBaseline: false, targetTicks: 5 })
      const mapX = (x: number): number =>
        plotLeft + ((x - xScale.min) / Math.max(1e-12, xScale.max - xScale.min)) * plotW
      const mapY = (y: number): number =>
        plotBottom - ((y - yScale.min) / Math.max(1e-12, yScale.max - yScale.min)) * plotH

      return (
        <g>
          {/* Gridlines & Axes */}
          {yScale.ticks.map((t) => {
            const y = mapY(t)
            return (
              <g key={`yg-${t}`}>
                {showGridlines && <line x1={plotLeft} y1={y} x2={plotRight} y2={y} stroke={gridColor} />}
                <text x={plotLeft - 6} y={y + 3.5} textAnchor="end" fontSize={10} fill={mutedColor}>
                  {formatAxisTick(t, false)}
                </text>
              </g>
            )
          })}
          {xScale.ticks.map((t) => {
            const x = mapX(t)
            return (
              <g key={`xg-${t}`}>
                {showGridlines && <line x1={x} y1={plotTop} x2={x} y2={plotBottom} stroke={gridColor} />}
                <text x={x} y={plotBottom + 14} textAnchor="middle" fontSize={10} fill={mutedColor}>
                  {formatAxisTick(t, false)}
                </text>
              </g>
            )
          })}
          <line x1={plotLeft} y1={plotBottom} x2={plotRight} y2={plotBottom} stroke={axisColor} />
          <line x1={plotLeft} y1={plotTop} x2={plotLeft} y2={plotBottom} stroke={axisColor} />

          {data.series.map((s, sIdx) => {
            const xs = s.xValues ?? []
            const pts: Array<{ x: number; y: number; rawX: number; rawY: number; idx: number }> = []
            for (let i = 0; i < s.values.length; i++) {
              const xv = s.xValues !== undefined ? xs[i] : i + 1
              const yv = s.values[i]
              if (xv !== null && xv !== undefined && yv !== null && yv !== undefined) {
                pts.push({ x: mapX(xv), y: mapY(yv), rawX: xv, rawY: yv, idx: i })
              }
            }
            return (
              <g key={s.id}>
                {s.smooth && pts.length >= 2 && (
                  <path
                    data-series-line={sIdx}
                    d={buildPolylinePath(pts, true)}
                    fill="none"
                    stroke={s.color}
                    strokeWidth={2}
                  />
                )}
                {pts.map((pt) => (
                  <circle
                    key={`pt-${sIdx}-${pt.idx}`}
                    data-series-index={sIdx}
                    cx={pt.x}
                    cy={pt.y}
                    r={4}
                    fill={s.color}
                    stroke={sliceStroke}
                    strokeWidth={1}
                    onMouseEnter={() =>
                      handleEnter({
                        x: pt.x,
                        y: pt.y - 8,
                        seriesName: s.name,
                        category: `X: ${formatValueLabel(pt.rawX)}`,
                        valueText: `Y: ${formatValueLabel(pt.rawY)}`,
                        color: s.color
                      })
                    }
                    onMouseLeave={handleLeave}
                  />
                ))}
              </g>
            )
          })}
        </g>
      )
    }

    // 3. CATEGORY CHARTS: Column, Bar, Line, Area, Combo
    const catCount = Math.max(
      data.categories.length,
      ...data.series.map((s) => s.values.length)
    )
    if (catCount === 0) return null

    const grouping = chart.grouping ?? (chart.type === 'line' || chart.type === 'area' ? 'standard' : 'clustered')
    const isStacked = (grouping === 'stacked' || grouping === 'percentStacked') && chart.type !== 'combo'
    const isPercent = grouping === 'percentStacked' && chart.type !== 'combo'
    const isHorizontalBar = chart.type === 'bar'

    // Compute value domain
    let minVal = Infinity
    let maxVal = -Infinity
    const catTotals = Array<number>(catCount).fill(0)
    if (isStacked) {
      for (let i = 0; i < catCount; i++) {
        let posSum = 0
        let negSum = 0
        let absSum = 0
        for (const s of data.series) {
          const v = s.values[i]
          if (v !== null && v !== undefined) {
            if (v >= 0) posSum += v
            else negSum += v
            absSum += Math.abs(v)
          }
        }
        catTotals[i] = absSum
        if (posSum > maxVal) maxVal = posSum
        if (negSum < minVal) minVal = negSum
      }
    } else {
      for (const s of data.series) {
        for (const v of s.values) {
          if (v !== null && v !== undefined) {
            if (v < minVal) minVal = v
            if (v > maxVal) maxVal = v
          }
        }
      }
    }
    if (!Number.isFinite(minVal)) {
      minVal = 0
      maxVal = 1
    }

    const zeroBaseline = chart.type !== 'line'
    const vScale = computeNiceAxisScale(minVal, maxVal, {
      zeroBaseline,
      percentStacked: isPercent,
      targetTicks: 5
    })
    const vSpan = Math.max(1e-12, vScale.max - vScale.min)
    const mapValY = (v: number): number => plotBottom - ((v - vScale.min) / vSpan) * plotH
    const mapValX = (v: number): number => plotLeft + ((v - vScale.min) / vSpan) * plotW
    const zeroY = Math.min(plotBottom, Math.max(plotTop, mapValY(0)))
    const zeroX = Math.min(plotRight, Math.max(plotLeft, mapValX(0)))

    const slotSize = (isHorizontalBar ? plotH : plotW) / catCount
    const catStepSkip = Math.max(1, Math.ceil((catCount * 46) / Math.max(1, isHorizontalBar ? plotH : plotW)))

    // Helper for rendering column/bar series
    const renderBars = (barSeriesList: Array<{ s: ResolvedChartSeries; sIdx: number }>): JSX.Element[] => {
      const elems: JSX.Element[] = []
      const groupPad = Math.min(12, slotSize * 0.2)
      const usableSlot = Math.max(4, slotSize - groupPad)

      if (isStacked) {
        const barThick = Math.min(48, usableSlot)
        const centerOffset = (slotSize - barThick) / 2
        for (let ci = 0; ci < catCount; ci++) {
          let posAcc = 0
          let negAcc = 0
          const denom = isPercent ? Math.max(1e-12, catTotals[ci] ?? 1) : 1
          for (const { s, sIdx } of barSeriesList) {
            const rawV = s.values[ci]
            if (rawV === null || rawV === undefined) continue
            const v = isPercent ? rawV / denom : rawV
            const base = v >= 0 ? posAcc : negAcc
            const top = base + v
            if (v >= 0) posAcc = top
            else negAcc = top

            if (isHorizontalBar) {
              const x0 = mapValX(Math.min(base, top))
              const x1 = mapValX(Math.max(base, top))
              const y = plotTop + ci * slotSize + centerOffset
              const w = Math.max(1, x1 - x0)
              elems.push(
                <rect
                  key={`b-${sIdx}-${ci}`}
                  data-series-index={sIdx}
                  x={x0}
                  y={y}
                  width={w}
                  height={barThick}
                  rx={1.5}
                  fill={s.color}
                  onMouseEnter={() =>
                    handleEnter({
                      x: x0 + w / 2,
                      y: y - 4,
                      seriesName: s.name,
                      category: data.categories[ci] || String(ci + 1),
                      valueText: isPercent ? formatValueLabel(v, true) : formatValueLabel(rawV),
                      color: s.color
                    })
                  }
                  onMouseLeave={handleLeave}
                />
              )
            } else {
              const y0 = mapValY(Math.max(base, top))
              const y1 = mapValY(Math.min(base, top))
              const x = plotLeft + ci * slotSize + centerOffset
              const h = Math.max(1, y1 - y0)
              elems.push(
                <rect
                  key={`b-${sIdx}-${ci}`}
                  data-series-index={sIdx}
                  x={x}
                  y={y0}
                  width={barThick}
                  height={h}
                  rx={1.5}
                  fill={s.color}
                  onMouseEnter={() =>
                    handleEnter({
                      x: x + barThick / 2,
                      y: y0 - 4,
                      seriesName: s.name,
                      category: data.categories[ci] || String(ci + 1),
                      valueText: isPercent ? formatValueLabel(v, true) : formatValueLabel(rawV),
                      color: s.color
                    })
                  }
                  onMouseLeave={handleLeave}
                />
              )
            }
          }
        }
        return elems
      }

      // Clustered bars/columns
      const nBarSeries = Math.max(1, barSeriesList.length)
      const gap = nBarSeries > 1 ? 2 : 0
      const barThick = Math.max(2, Math.min(40, (usableSlot - gap * (nBarSeries - 1)) / nBarSeries))
      const totalGroupW = barThick * nBarSeries + gap * (nBarSeries - 1)
      const groupOffset = (slotSize - totalGroupW) / 2

      barSeriesList.forEach(({ s, sIdx }, bPos) => {
        for (let ci = 0; ci < catCount; ci++) {
          const rawV = s.values[ci]
          if (rawV === null || rawV === undefined) continue
          if (isHorizontalBar) {
            const valX = mapValX(rawV)
            const x = Math.min(zeroX, valX)
            const w = Math.max(1, Math.abs(valX - zeroX))
            const y = plotTop + ci * slotSize + groupOffset + bPos * (barThick + gap)
            elems.push(
              <g key={`b-${sIdx}-${ci}`}>
                <rect
                  data-series-index={sIdx}
                  x={x}
                  y={y}
                  width={w}
                  height={barThick}
                  rx={2}
                  fill={s.color}
                  onMouseEnter={() =>
                    handleEnter({
                      x: valX,
                      y: y - 4,
                      seriesName: s.name,
                      category: data.categories[ci] || String(ci + 1),
                      valueText: formatValueLabel(rawV),
                      color: s.color
                    })
                  }
                  onMouseLeave={handleLeave}
                />
                {showDataLabels && (
                  <text
                    x={rawV >= 0 ? valX + 4 : valX - 4}
                    y={y + barThick / 2 + 3}
                    textAnchor={rawV >= 0 ? 'start' : 'end'}
                    fontSize={9.5}
                    fill={mutedColor}
                    pointerEvents="none"
                  >
                    {formatAxisTick(rawV, false)}
                  </text>
                )}
              </g>
            )
          } else {
            const valY = mapValY(rawV)
            const y = Math.min(zeroY, valY)
            const h = Math.max(1, Math.abs(valY - zeroY))
            const x = plotLeft + ci * slotSize + groupOffset + bPos * (barThick + gap)
            elems.push(
              <g key={`b-${sIdx}-${ci}`}>
                <rect
                  data-series-index={sIdx}
                  x={x}
                  y={y}
                  width={barThick}
                  height={h}
                  rx={2}
                  fill={s.color}
                  onMouseEnter={() =>
                    handleEnter({
                      x: x + barThick / 2,
                      y: y - 4,
                      seriesName: s.name,
                      category: data.categories[ci] || String(ci + 1),
                      valueText: formatValueLabel(rawV),
                      color: s.color
                    })
                  }
                  onMouseLeave={handleLeave}
                />
                {showDataLabels && (
                  <text
                    x={x + barThick / 2}
                    y={rawV >= 0 ? y - 4 : y + h + 11}
                    textAnchor="middle"
                    fontSize={9.5}
                    fill={mutedColor}
                    pointerEvents="none"
                  >
                    {formatAxisTick(rawV, false)}
                  </text>
                )}
              </g>
            )
          }
        }
      })
      return elems
    }

    // Helper for rendering line/area series (splitting segments across null gaps!)
    const renderLinesAndAreas = (
      seriesList: Array<{ s: ResolvedChartSeries; sIdx: number }>,
      isAreaMode: boolean
    ): JSX.Element[] => {
      const elems: JSX.Element[] = []
      const prevTopY = Array<number>(catCount).fill(zeroY)
      const accVals = Array<number>(catCount).fill(0)

      for (const { s, sIdx } of seriesList) {
        type Pt = { x: number; y: number; baseY: number; ci: number; rawV: number; displayV: number }
        const segments: Pt[][] = []
        let currentSeg: Pt[] = []

        for (let ci = 0; ci < catCount; ci++) {
          const rawV = s.values[ci]
          if (rawV === null || rawV === undefined) {
            if (currentSeg.length > 0) {
              segments.push(currentSeg)
              currentSeg = []
            }
            continue
          }
          const x = plotLeft + (ci + 0.5) * slotSize
          const denom = isPercent ? Math.max(1e-12, catTotals[ci] ?? 1) : 1
          const scaledV = isPercent ? rawV / denom : rawV
          let y: number
          let baseY = zeroY
          if (isStacked) {
            baseY = prevTopY[ci]!
            accVals[ci] = accVals[ci]! + scaledV
            y = mapValY(accVals[ci]!)
            prevTopY[ci] = y
          } else {
            y = mapValY(scaledV)
          }
          currentSeg.push({ x, y, baseY, ci, rawV, displayV: scaledV })
        }
        if (currentSeg.length > 0) segments.push(currentSeg)

        const lineD = segments.map((seg) => buildPolylinePath(seg, s.smooth)).join(' ')
        if (isAreaMode && segments.length > 0) {
          const areaD = segments
            .map((seg) => {
              const topPath = buildPolylinePath(seg, s.smooth)
              const revBase = seg
                .slice()
                .reverse()
                .map((p) => `L ${p.x.toFixed(2)} ${p.baseY.toFixed(2)}`)
                .join(' ')
              return `${topPath} ${revBase} Z`
            })
            .join(' ')
          elems.push(
            <path
              key={`area-${sIdx}`}
              data-series-area={sIdx}
              d={areaD}
              fill={s.color}
              fillOpacity={0.28}
            />
          )
        }
        if (lineD) {
          elems.push(
            <path
              key={`line-${sIdx}`}
              data-series-line={sIdx}
              d={lineD}
              fill="none"
              stroke={s.color}
              strokeWidth={2.2}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          )
        }

        // Render interactive markers (visible when showMarkers, or invisible hit targets for tooltip!)
        for (const seg of segments) {
          for (const pt of seg) {
            elems.push(
              <g key={`mk-${sIdx}-${pt.ci}`}>
                <circle
                  data-series-index={sIdx}
                  cx={pt.x}
                  cy={pt.y}
                  r={s.showMarkers ? 3.8 : 5}
                  fill={s.showMarkers ? s.color : 'transparent'}
                  stroke={s.showMarkers ? sliceStroke : 'none'}
                  strokeWidth={1.2}
                  onMouseEnter={() =>
                    handleEnter({
                      x: pt.x,
                      y: pt.y - 8,
                      seriesName: s.name,
                      category: data.categories[pt.ci] || String(pt.ci + 1),
                      valueText: isPercent ? formatValueLabel(pt.displayV, true) : formatValueLabel(pt.rawV),
                      color: s.color
                    })
                  }
                  onMouseLeave={handleLeave}
                />
                {showDataLabels && (
                  <text
                    x={pt.x}
                    y={pt.y - 7}
                    textAnchor="middle"
                    fontSize={9.5}
                    fill={mutedColor}
                    pointerEvents="none"
                  >
                    {formatAxisTick(isPercent ? pt.displayV : pt.rawV, isPercent)}
                  </text>
                )}
              </g>
            )
          }
        }
      }
      return elems
    }

    const barSeries = data.series
      .map((s, sIdx) => ({ s, sIdx }))
      .filter(({ s }) => s.chartType === 'column' || s.chartType === 'bar')
    const areaSeries = data.series
      .map((s, sIdx) => ({ s, sIdx }))
      .filter(({ s }) => s.chartType === 'area')
    const lineSeries = data.series
      .map((s, sIdx) => ({ s, sIdx }))
      .filter(({ s }) => s.chartType === 'line')

    return (
      <g>
        {/* Gridlines & Value Axis Ticks */}
        {vScale.ticks.map((t) => {
          if (isHorizontalBar) {
            const x = mapValX(t)
            return (
              <g key={`vt-${t}`}>
                {showGridlines && <line x1={x} y1={plotTop} x2={x} y2={plotBottom} stroke={gridColor} />}
                <text x={x} y={plotBottom + 14} textAnchor="middle" fontSize={10} fill={mutedColor}>
                  {formatAxisTick(t, isPercent)}
                </text>
              </g>
            )
          }
          const y = mapValY(t)
          return (
            <g key={`vt-${t}`}>
              {showGridlines && <line x1={plotLeft} y1={y} x2={plotRight} y2={y} stroke={gridColor} />}
              <text x={plotLeft - 6} y={y + 3.5} textAnchor="end" fontSize={10} fill={mutedColor}>
                {formatAxisTick(t, isPercent)}
              </text>
            </g>
          )
        })}

        {/* Category Axis Labels */}
        {Array.from({ length: catCount }, (_, ci) => {
          if (ci % catStepSkip !== 0) return null
          const label = data.categories[ci] || String(ci + 1)
          if (isHorizontalBar) {
            const y = plotTop + (ci + 0.5) * slotSize + 3.5
            return (
              <text key={`cat-${ci}`} x={plotLeft - 6} y={y} textAnchor="end" fontSize={10} fill={mutedColor}>
                {truncateLabel(label, 9)}
              </text>
            )
          }
          const x = plotLeft + (ci + 0.5) * slotSize
          return (
            <text key={`cat-${ci}`} x={x} y={plotBottom + 14} textAnchor="middle" fontSize={10} fill={mutedColor}>
              {truncateLabel(label, Math.max(4, Math.floor((slotSize * catStepSkip) / 6.5)))}
            </text>
          )
        })}

        {/* Axis lines */}
        <line x1={plotLeft} y1={plotBottom} x2={plotRight} y2={plotBottom} stroke={axisColor} />
        <line x1={plotLeft} y1={plotTop} x2={plotLeft} y2={plotBottom} stroke={axisColor} />
        {!isHorizontalBar && vScale.min < 0 && vScale.max > 0 && (
          <line x1={plotLeft} y1={zeroY} x2={plotRight} y2={zeroY} stroke={axisColor} strokeWidth={1.2} />
        )}
        {isHorizontalBar && vScale.min < 0 && vScale.max > 0 && (
          <line x1={zeroX} y1={plotTop} x2={zeroX} y2={plotBottom} stroke={axisColor} strokeWidth={1.2} />
        )}

        {/* Series layers: Bars -> Areas -> Lines */}
        {barSeries.length > 0 && renderBars(barSeries)}
        {areaSeries.length > 0 && renderLinesAndAreas(areaSeries, true)}
        {lineSeries.length > 0 && renderLinesAndAreas(lineSeries, false)}
      </g>
    )
  }

  return (
    <div className="sheet-chart-svg-wrap" style={{ width: safeW, height: safeH }}>
      <svg
        role="img"
        aria-label={chart.title || `${chart.type} chart`}
        width={safeW}
        height={safeH}
        viewBox={`0 0 ${safeW} ${safeH}`}
        className="sheet-chart-svg"
      >
        {showTitle && (
          <text
            x={safeW / 2}
            y={18}
            textAnchor="middle"
            fontSize={12.5}
            fontWeight={600}
            fill={textColor}
          >
            {truncateLabel(chart.title!, Math.max(12, Math.floor((safeW - 24) / 7)))}
          </text>
        )}

        {renderPlot()}
        {renderLegend()}

        {!isPieLike &&
          (() => {
            const bottomAxisTitle = chart.type === 'bar' ? chart.yAxisTitle : chart.xAxisTitle
            const leftAxisTitle = chart.type === 'bar' ? chart.xAxisTitle : chart.yAxisTitle
            return (
              <>
                {bottomAxisTitle && (
                  <text
                    x={plotLeft + plotW / 2}
                    y={safeH - legendBottomH - 4}
                    textAnchor="middle"
                    fontSize={10.5}
                    fontWeight={500}
                    fill={mutedColor}
                  >
                    {bottomAxisTitle}
                  </text>
                )}
                {leftAxisTitle && (
                  <text
                    x={12 + legendLeftW}
                    y={plotTop + plotH / 2}
                    textAnchor="middle"
                    fontSize={10.5}
                    fontWeight={500}
                    fill={mutedColor}
                    transform={`rotate(-90 ${12 + legendLeftW} ${plotTop + plotH / 2})`}
                  >
                    {leftAxisTitle}
                  </text>
                )}
              </>
            )
          })()}
      </svg>

      {tooltip && (
        <div
          className="sheet-chart-tooltip"
          style={{
            left: Math.min(safeW - 130, Math.max(8, tooltip.x + 8)),
            top: Math.max(8, tooltip.y - 38)
          }}
        >
          <span className="sheet-chart-tooltip-swatch" style={{ backgroundColor: tooltip.color }} />
          <div className="sheet-chart-tooltip-text">
            <div className="sheet-chart-tooltip-series">{tooltip.seriesName}</div>
            <div className="sheet-chart-tooltip-val">
              {tooltip.category}: <strong>{tooltip.valueText}</strong>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
