import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  Field,
  IconButton,
  Input,
  Select
} from '@piframe/ui/react'
import type {
  SpreadsheetChart,
  SpreadsheetChartGrouping,
  SpreadsheetChartLegendPosition,
  SpreadsheetChartSeries,
  SpreadsheetChartType,
  SpreadsheetWorkbookData
} from '@shared/types'
import {
  CHART_PALETTE_DARK,
  CHART_PALETTE_LIGHT,
  formatRangeRef,
  inferChartFromRange,
  parseRangeRef,
  resolveChartData,
  type AddChartInput,
  type CellRange,
  type UpdateChartPatch
} from '../../core/spreadsheet'
import { ChartSvg } from './ChartSvg'

export interface ChartDialogProps {
  open: boolean
  mode: 'create' | 'edit'
  workbook: SpreadsheetWorkbookData
  activeSheetIndex: number
  initialRange: CellRange
  chart: SpreadsheetChart | null
  theme: 'dark' | 'light'
  onCreate: (input: AddChartInput) => void
  onUpdate: (chartId: string, patch: UpdateChartPatch) => void
  onDelete: (chartId: string) => void
  onClose: () => void
}

const CHART_TYPE_CHOICES: ReadonlyArray<{
  key: string
  label: string
  type: SpreadsheetChartType
  grouping?: SpreadsheetChartGrouping
}> = [
  { key: 'column', label: 'Column', type: 'column', grouping: 'clustered' },
  { key: 'column-stacked', label: 'Stacked Col', type: 'column', grouping: 'stacked' },
  { key: 'bar', label: 'Bar', type: 'bar', grouping: 'clustered' },
  { key: 'line', label: 'Line', type: 'line', grouping: 'standard' },
  { key: 'area', label: 'Area', type: 'area', grouping: 'standard' },
  { key: 'pie', label: 'Pie', type: 'pie' },
  { key: 'doughnut', label: 'Doughnut', type: 'doughnut' },
  { key: 'scatter', label: 'Scatter', type: 'scatter' },
  { key: 'combo', label: 'Combo', type: 'combo', grouping: 'clustered' }
]

const GROUPING_OPTIONS_BY_TYPE: Partial<
  Record<SpreadsheetChartType, ReadonlyArray<{ value: SpreadsheetChartGrouping; label: string }>>
> = {
  column: [
    { value: 'clustered', label: 'Clustered' },
    { value: 'stacked', label: 'Stacked' },
    { value: 'percentStacked', label: '100% Stacked' }
  ],
  bar: [
    { value: 'clustered', label: 'Clustered' },
    { value: 'stacked', label: 'Stacked' },
    { value: 'percentStacked', label: '100% Stacked' }
  ],
  line: [
    { value: 'standard', label: 'Standard' },
    { value: 'stacked', label: 'Stacked' },
    { value: 'percentStacked', label: '100% Stacked' }
  ],
  area: [
    { value: 'standard', label: 'Standard' },
    { value: 'stacked', label: 'Stacked' },
    { value: 'percentStacked', label: '100% Stacked' }
  ]
}

export function ChartDialog({
  open,
  mode,
  workbook,
  activeSheetIndex,
  initialRange,
  chart,
  theme,
  onCreate,
  onUpdate,
  onDelete,
  onClose
}: ChartDialogProps): JSX.Element | null {
  const prevOpenRef = useRef(false)
  const [draftType, setDraftType] = useState<SpreadsheetChartType>('column')
  const [draftGrouping, setDraftGrouping] = useState<SpreadsheetChartGrouping | undefined>('clustered')
  const [draftTitle, setDraftTitle] = useState('')
  const [draftRange, setDraftRange] = useState('')
  const [draftSeriesInRows, setDraftSeriesInRows] = useState(false)
  const [draftLegend, setDraftLegend] = useState<SpreadsheetChartLegendPosition>('bottom')
  const [draftXAxisTitle, setDraftXAxisTitle] = useState('')
  const [draftYAxisTitle, setDraftYAxisTitle] = useState('')
  const [draftGridlines, setDraftGridlines] = useState(true)
  const [draftDataLabels, setDraftDataLabels] = useState(false)
  const [draftPlotVisibleOnly, setDraftPlotVisibleOnly] = useState(true)
  const [draftSeries, setDraftSeries] = useState<SpreadsheetChartSeries[]>([])
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    const justOpened = open && !prevOpenRef.current
    prevOpenRef.current = open
    if (!justOpened) return

    setFormError(null)
    if (mode === 'edit' && chart) {
      setDraftType(chart.type)
      setDraftGrouping(chart.grouping)
      setDraftTitle(chart.title ?? '')
      setDraftRange('')
      setDraftSeriesInRows(false)
      setDraftLegend(chart.legendPosition ?? 'none')
      setDraftXAxisTitle(chart.xAxisTitle ?? '')
      setDraftYAxisTitle(chart.yAxisTitle ?? '')
      setDraftGridlines(chart.showGridlines !== false)
      setDraftDataLabels(chart.showDataLabels === true)
      setDraftPlotVisibleOnly(chart.plotVisibleOnly !== false)
      setDraftSeries(chart.series.map((s) => ({ ...s })))
    } else {
      setDraftType('column')
      setDraftGrouping('clustered')
      setDraftTitle('')
      setDraftRange(formatRangeRef(initialRange))
      setDraftSeriesInRows(false)
      setDraftLegend('bottom')
      setDraftXAxisTitle('')
      setDraftYAxisTitle('')
      setDraftGridlines(true)
      setDraftDataLabels(false)
      setDraftPlotVisibleOnly(true)
      setDraftSeries([])
    }
  }, [open, mode, chart, initialRange])

  const isEdit = mode === 'edit' && chart !== null
  const palette = theme === 'light' ? CHART_PALETTE_LIGHT : CHART_PALETTE_DARK

  const previewChart = useMemo<SpreadsheetChart>(() => {
    const parsedRange = !isEdit ? parseRangeRef(draftRange.trim()) : null
    const inferred =
      !isEdit && parsedRange
        ? inferChartFromRange(workbook, activeSheetIndex, parsedRange, {
            type: draftType,
            grouping: draftGrouping,
            seriesInRows: draftSeriesInRows,
            title: draftTitle || undefined
          })
        : null
    const series = isEdit ? draftSeries : (inferred?.series ?? [])
    return {
      id: chart?.id ?? 'preview',
      type: draftType,
      ...(draftGrouping ? { grouping: draftGrouping } : {}),
      ...(draftTitle.trim() ? { title: draftTitle.trim() } : {}),
      anchor: chart?.anchor ??
        inferred?.anchor ?? {
          fromCol: 1,
          fromRow: 1,
          fromColOffPx: 0,
          fromRowOffPx: 0,
          toCol: 6,
          toRow: 13,
          toColOffPx: 0,
          toRowOffPx: 0
        },
      series,
      legendPosition: draftLegend,
      ...(draftXAxisTitle.trim() ? { xAxisTitle: draftXAxisTitle.trim() } : {}),
      ...(draftYAxisTitle.trim() ? { yAxisTitle: draftYAxisTitle.trim() } : {}),
      showGridlines: draftGridlines,
      showDataLabels: draftDataLabels,
      plotVisibleOnly: draftPlotVisibleOnly
    }
  }, [
    isEdit,
    draftRange,
    workbook,
    activeSheetIndex,
    draftType,
    draftGrouping,
    draftSeriesInRows,
    draftTitle,
    draftSeries,
    chart,
    draftLegend,
    draftXAxisTitle,
    draftYAxisTitle,
    draftGridlines,
    draftDataLabels,
    draftPlotVisibleOnly
  ])

  const previewData = useMemo(
    () => resolveChartData(workbook, activeSheetIndex, previewChart, theme),
    [workbook, activeSheetIndex, previewChart, theme]
  )

  if (!open) return null

  const groupingOptions = GROUPING_OPTIONS_BY_TYPE[draftType]

  const selectTypePreset = (
    nextType: SpreadsheetChartType,
    nextGrouping?: SpreadsheetChartGrouping
  ): void => {
    setDraftType(nextType)
    setDraftGrouping(nextGrouping)
    if (isEdit && nextType === 'combo') {
      setDraftSeries((prev) =>
        prev.map((s, idx) => ({
          ...s,
          chartType: s.chartType ?? (prev.length >= 2 && idx === prev.length - 1 ? 'line' : 'column')
        }))
      )
    }
  }

  const updateSeriesField = (
    idx: number,
    patch: Partial<SpreadsheetChartSeries>
  ): void => {
    setDraftSeries((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)))
  }

  const addEmptySeries = (): void => {
    setDraftSeries((prev) => [
      ...prev,
      {
        id: `s-${Date.now()}-${prev.length + 1}`,
        name: `Series ${prev.length + 1}`,
        ...(prev[0]?.categoriesFormula ? { categoriesFormula: prev[0].categoriesFormula } : {}),
        ...(draftType === 'combo' ? { chartType: 'line' as const } : {})
      }
    ])
  }

  const removeSeries = (idx: number): void => {
    setDraftSeries((prev) => prev.filter((_, i) => i !== idx))
  }

  const handleSubmit = (): void => {
    if (isEdit) {
      if (draftSeries.length === 0) {
        setFormError('Add at least one data series.')
        return
      }
      onUpdate(chart.id, {
        type: draftType,
        grouping: draftGrouping,
        title: draftTitle.trim(),
        series: draftSeries,
        legendPosition: draftLegend,
        xAxisTitle: draftXAxisTitle.trim(),
        yAxisTitle: draftYAxisTitle.trim(),
        showGridlines: draftGridlines,
        showDataLabels: draftDataLabels,
        plotVisibleOnly: draftPlotVisibleOnly
      })
      onClose()
      return
    }

    const parsedRange = parseRangeRef(draftRange.trim())
    if (!parsedRange) {
      setFormError('Enter a valid A1 data range (e.g. A1:C10).')
      return
    }
    onCreate({
      type: draftType,
      ...(draftGrouping ? { grouping: draftGrouping } : {}),
      ...(draftTitle.trim() ? { title: draftTitle.trim() } : {}),
      dataRange: parsedRange,
      seriesInRows: draftSeriesInRows,
      legendPosition: draftLegend,
      ...(draftXAxisTitle.trim() ? { xAxisTitle: draftXAxisTitle.trim() } : {}),
      ...(draftYAxisTitle.trim() ? { yAxisTitle: draftYAxisTitle.trim() } : {}),
      showGridlines: draftGridlines,
      showDataLabels: draftDataLabels,
      plotVisibleOnly: draftPlotVisibleOnly
    })
    onClose()
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      ariaLabel={isEdit ? 'Edit Chart' : 'Insert Chart'}
      className="sheet-chart-dialog"
    >
      <div className="sheet-dv-dialog-header">
        <h3 className="pf-dialog-title sheet-dv-dialog-title">
          {isEdit ? 'Edit Chart' : 'Insert Chart'}
        </h3>
        {isEdit && <Badge tone="neutral">{chart.id}</Badge>}
      </div>

      <div className="sheet-chart-dialog-body">
        {formError && (
          <div className="sheet-name-manager-error" role="alert">
            {formError}
          </div>
        )}

        <div className="sheet-chart-preview-box">
          <ChartSvg
            chart={previewChart}
            data={previewData}
            width={440}
            height={190}
            theme={theme}
            interactive={false}
          />
        </div>

        <div className="sheet-chart-type-grid" role="group" aria-label="Chart type">
          {CHART_TYPE_CHOICES.map((opt) => {
            const active =
              draftType === opt.type &&
              (opt.grouping === undefined ||
                draftGrouping === opt.grouping ||
                (opt.key === 'column' && draftGrouping === 'percentStacked'))
            return (
              <button
                key={opt.key}
                type="button"
                className={`sheet-chart-type-btn${active ? ' selected' : ''}`}
                aria-pressed={active}
                onClick={() => selectTypePreset(opt.type, opt.grouping)}
              >
                {opt.label}
              </button>
            )
          })}
        </div>

        <div className="sheet-chart-dialog-row">
          <Field label="Chart Title" htmlFor="piframe-chart-title">
            <Input
              id="piframe-chart-title"
              controlSize="sm"
              aria-label="Chart title"
              placeholder="Optional title…"
              value={draftTitle}
              onChange={(event) => setDraftTitle(event.target.value)}
            />
          </Field>

          {!isEdit ? (
            <Field label="Data Range" htmlFor="piframe-chart-range">
              <Input
                id="piframe-chart-range"
                controlSize="sm"
                mono
                aria-label="Data range"
                value={draftRange}
                onChange={(event) => {
                  setDraftRange(event.target.value)
                  if (formError) setFormError(null)
                }}
              />
            </Field>
          ) : (
            <Field label="Legend" htmlFor="piframe-chart-legend">
              <Select
                id="piframe-chart-legend"
                controlSize="sm"
                aria-label="Legend position"
                value={draftLegend}
                onChange={(event) =>
                  setDraftLegend(event.target.value as SpreadsheetChartLegendPosition)
                }
              >
                <option value="bottom">Bottom</option>
                <option value="top">Top</option>
                <option value="left">Left</option>
                <option value="right">Right</option>
                <option value="none">None</option>
              </Select>
            </Field>
          )}
        </div>

        <div className="sheet-chart-dialog-row">
          {!isEdit && (
            <Field label="Legend" htmlFor="piframe-chart-legend-create">
              <Select
                id="piframe-chart-legend-create"
                controlSize="sm"
                aria-label="Legend position"
                value={draftLegend}
                onChange={(event) =>
                  setDraftLegend(event.target.value as SpreadsheetChartLegendPosition)
                }
              >
                <option value="bottom">Bottom</option>
                <option value="top">Top</option>
                <option value="left">Left</option>
                <option value="right">Right</option>
                <option value="none">None</option>
              </Select>
            </Field>
          )}

          {groupingOptions && (
            <Field label="Grouping" htmlFor="piframe-chart-grouping">
              <Select
                id="piframe-chart-grouping"
                controlSize="sm"
                aria-label="Chart grouping"
                value={draftGrouping ?? groupingOptions[0]!.value}
                onChange={(event) =>
                  setDraftGrouping(event.target.value as SpreadsheetChartGrouping)
                }
              >
                {groupingOptions.map((g) => (
                  <option key={g.value} value={g.value}>
                    {g.label}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>

        {draftType !== 'pie' && draftType !== 'doughnut' && (
          <div className="sheet-chart-dialog-row">
            <Field label="X Axis Title" htmlFor="piframe-chart-xtitle">
              <Input
                id="piframe-chart-xtitle"
                controlSize="sm"
                aria-label="X axis title"
                placeholder="Optional…"
                value={draftXAxisTitle}
                onChange={(event) => setDraftXAxisTitle(event.target.value)}
              />
            </Field>
            <Field label="Y Axis Title" htmlFor="piframe-chart-ytitle">
              <Input
                id="piframe-chart-ytitle"
                controlSize="sm"
                aria-label="Y axis title"
                placeholder="Optional…"
                value={draftYAxisTitle}
                onChange={(event) => setDraftYAxisTitle(event.target.value)}
              />
            </Field>
          </div>
        )}

        <div className="sheet-table-dialog-checks">
          {!isEdit && (
            <Checkbox
              checked={draftSeriesInRows}
              onChange={(event) => setDraftSeriesInRows(event.target.checked)}
              label="Series in rows"
            />
          )}
          {draftType !== 'pie' && draftType !== 'doughnut' && (
            <Checkbox
              checked={draftGridlines}
              onChange={(event) => setDraftGridlines(event.target.checked)}
              label="Gridlines"
            />
          )}
          <Checkbox
            checked={draftDataLabels}
            onChange={(event) => setDraftDataLabels(event.target.checked)}
            label="Data Labels"
          />
          <Checkbox
            checked={draftPlotVisibleOnly}
            onChange={(event) => setDraftPlotVisibleOnly(event.target.checked)}
            label="Plot visible cells only"
          />
        </div>

        {isEdit && (
          <div className="sheet-chart-series-section">
            <div className="sheet-chart-series-header">
              <span className="sheet-table-style-label">Data Series ({draftSeries.length})</span>
              <Button variant="secondary" size="sm" icon="plus" onClick={addEmptySeries}>
                Add Series
              </Button>
            </div>
            <div className="sheet-chart-series-list">
              {draftSeries.map((s, idx) => (
                <div
                  key={s.id}
                  className={`sheet-chart-series-item${draftType === 'combo' ? ' combo' : ''}`}
                >
                  <input
                    type="color"
                    className="sheet-chart-series-color"
                    aria-label={`Series ${idx + 1} color`}
                    value={s.color || palette[idx % palette.length]!}
                    onChange={(event) => updateSeriesField(idx, { color: event.target.value })}
                  />
                  <Input
                    controlSize="sm"
                    aria-label={`Series ${idx + 1} name`}
                    placeholder="Name"
                    value={
                      s.name !== undefined
                        ? s.name
                        : s.nameFormula
                          ? `=${s.nameFormula}`
                          : ''
                    }
                    onChange={(event) => {
                      const val = event.target.value
                      if (val.startsWith('=')) {
                        updateSeriesField(idx, { name: undefined, nameFormula: val.slice(1) })
                      } else {
                        updateSeriesField(idx, { name: val, nameFormula: undefined })
                      }
                    }}
                  />
                  {draftType === 'scatter' ? (
                    <Input
                      controlSize="sm"
                      mono
                      aria-label={`Series ${idx + 1} X values`}
                      placeholder="X range"
                      value={s.xValuesFormula ?? ''}
                      onChange={(event) =>
                        updateSeriesField(idx, { xValuesFormula: event.target.value })
                      }
                    />
                  ) : (
                    <Input
                      controlSize="sm"
                      mono
                      aria-label={`Series ${idx + 1} categories`}
                      placeholder="Categories range"
                      value={s.categoriesFormula ?? ''}
                      onChange={(event) =>
                        updateSeriesField(idx, { categoriesFormula: event.target.value })
                      }
                    />
                  )}
                  <Input
                    controlSize="sm"
                    mono
                    aria-label={`Series ${idx + 1} values`}
                    placeholder="Values range"
                    value={s.valuesFormula ?? ''}
                    onChange={(event) =>
                      updateSeriesField(idx, { valuesFormula: event.target.value })
                    }
                  />
                  {draftType === 'combo' && (
                    <Select
                      controlSize="sm"
                      aria-label={`Series ${idx + 1} type`}
                      value={s.chartType ?? 'column'}
                      onChange={(event) =>
                        updateSeriesField(idx, {
                          chartType: event.target.value as 'column' | 'line' | 'area'
                        })
                      }
                    >
                      <option value="column">Col</option>
                      <option value="line">Line</option>
                      <option value="area">Area</option>
                    </Select>
                  )}
                  <IconButton
                    icon="trash"
                    size="sm"
                    aria-label={`Remove series ${idx + 1}`}
                    disabled={draftSeries.length <= 1}
                    onClick={() => removeSeries(idx)}
                  />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="sheet-table-dialog-footer">
        <div className="sheet-table-dialog-footer-left">
          {isEdit && (
            <Button
              variant="danger"
              size="sm"
              onClick={() => {
                onDelete(chart.id)
                onClose()
              }}
            >
              Delete Chart
            </Button>
          )}
        </div>
        <div className="sheet-table-dialog-footer-right">
          <Button variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" size="sm" onClick={handleSubmit}>
            {isEdit ? 'Save' : 'Insert Chart'}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
