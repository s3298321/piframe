import {
  useEffect,
  useRef,
  useState,
  type JSX,
  type PointerEvent as ReactPointerEvent,
  type RefObject
} from 'react'
import { IconButton } from '@piframe/ui/react'
import type {
  SpreadsheetChart,
  SpreadsheetChartAnchor,
  SpreadsheetWorkbookData
} from '@shared/types'
import {
  MIN_CHART_HEIGHT,
  MIN_CHART_WIDTH,
  pixelRectToTwoCellAnchor,
  resolveChartData,
  resolveChartPixelRect,
  type ChartPixelRect
} from '../../core/spreadsheet'
import { ChartSvg } from './ChartSvg'

export interface ChartOverlayProps {
  workbook: SpreadsheetWorkbookData
  sheetIndex: number
  charts: readonly SpreadsheetChart[]
  colOffsets: readonly number[]
  rowOffsets: readonly number[]
  defaultColWidth: number
  defaultRowHeight: number
  theme: 'dark' | 'light'
  selectedChartId: string | null
  editorRootRef: RefObject<HTMLDivElement | null>
  onSelectChart: (chartId: string | null) => void
  onEditChart: (chartId: string) => void
  onDeleteChart: (chartId: string) => void
  onMoveResizeChart: (chartId: string, anchor: SpreadsheetChartAnchor) => void
  onAskAboutChart?: (chart: SpreadsheetChart) => void
}

type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

const RESIZE_HANDLES: readonly ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

interface ActiveDragState {
  chartId: string
  mode: 'move' | ResizeHandle
  startX: number
  startY: number
  startRect: ChartPixelRect
  currentRect: ChartPixelRect
  moved: boolean
}

function applyDragDelta(
  startRect: ChartPixelRect,
  mode: 'move' | ResizeHandle,
  dx: number,
  dy: number
): ChartPixelRect {
  if (mode === 'move') {
    return {
      left: Math.max(0, Math.round(startRect.left + dx)),
      top: Math.max(0, Math.round(startRect.top + dy)),
      width: startRect.width,
      height: startRect.height
    }
  }

  let left = startRect.left
  let top = startRect.top
  let right = startRect.left + startRect.width
  let bottom = startRect.top + startRect.height

  if (mode.includes('e')) {
    right = Math.max(left + MIN_CHART_WIDTH, Math.round(right + dx))
  }
  if (mode.includes('s')) {
    bottom = Math.max(top + MIN_CHART_HEIGHT, Math.round(bottom + dy))
  }
  if (mode.includes('w')) {
    const nextLeft = Math.max(0, Math.min(right - MIN_CHART_WIDTH, Math.round(left + dx)))
    left = nextLeft
  }
  if (mode.includes('n')) {
    const nextTop = Math.max(0, Math.min(bottom - MIN_CHART_HEIGHT, Math.round(top + dy)))
    top = nextTop
  }

  return {
    left,
    top,
    width: Math.max(MIN_CHART_WIDTH, right - left),
    height: Math.max(MIN_CHART_HEIGHT, bottom - top)
  }
}

export function ChartOverlay({
  workbook,
  sheetIndex,
  charts,
  colOffsets,
  rowOffsets,
  defaultColWidth,
  defaultRowHeight,
  theme,
  selectedChartId,
  editorRootRef,
  onSelectChart,
  onEditChart,
  onDeleteChart,
  onMoveResizeChart,
  onAskAboutChart
}: ChartOverlayProps): JSX.Element | null {
  const [dragState, setDragState] = useState<ActiveDragState | null>(null)
  const dragRef = useRef<ActiveDragState | null>(null)
  dragRef.current = dragState

  const colOffsetsRef = useRef(colOffsets)
  colOffsetsRef.current = colOffsets
  const rowOffsetsRef = useRef(rowOffsets)
  rowOffsetsRef.current = rowOffsets
  const onMoveResizeRef = useRef(onMoveResizeChart)
  onMoveResizeRef.current = onMoveResizeChart

  useEffect(() => {
    if (!dragState) return
    const onPointerMove = (event: PointerEvent): void => {
      if (editorRootRef.current?.closest('[inert]')) return
      const cur = dragRef.current
      if (!cur) return
      const dx = event.clientX - cur.startX
      const dy = event.clientY - cur.startY
      if (!cur.moved && Math.hypot(dx, dy) < 2) return
      const nextRect = applyDragDelta(cur.startRect, cur.mode, dx, dy)
      const next: ActiveDragState = { ...cur, currentRect: nextRect, moved: true }
      dragRef.current = next
      setDragState(next)
    }

    const onPointerUp = (): void => {
      const cur = dragRef.current
      dragRef.current = null
      setDragState(null)
      if (editorRootRef.current?.closest('[inert]')) return
      if (!cur || !cur.moved) return
      const nextAnchor = pixelRectToTwoCellAnchor(
        cur.currentRect,
        colOffsetsRef.current,
        rowOffsetsRef.current,
        defaultColWidth,
        defaultRowHeight
      )
      onMoveResizeRef.current(cur.chartId, nextAnchor)
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
    }
  }, [Boolean(dragState), editorRootRef, defaultColWidth, defaultRowHeight])

  if (charts.length === 0) return null

  const startDrag = (
    event: ReactPointerEvent<HTMLElement>,
    chart: SpreadsheetChart,
    rect: ChartPixelRect,
    mode: 'move' | ResizeHandle
  ): void => {
    if (event.button !== 0) return
    if ((event.target as HTMLElement | null)?.closest('.sheet-chart-actions')) return
    if (mode !== 'move') event.preventDefault()
    event.stopPropagation()
    onSelectChart(chart.id)
    const next: ActiveDragState = {
      chartId: chart.id,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      startRect: rect,
      currentRect: rect,
      moved: false
    }
    dragRef.current = next
    setDragState(next)
  }

  return (
    <div className="sheet-charts-layer" aria-label="Embedded charts">
      {charts.map((chart) => {
        const baseRect = resolveChartPixelRect(
          chart.anchor,
          colOffsets,
          rowOffsets,
          defaultColWidth,
          defaultRowHeight
        )
        const rect = dragState?.chartId === chart.id ? dragState.currentRect : baseRect
        const selected = selectedChartId === chart.id
        const resolvedData = resolveChartData(workbook, sheetIndex, chart, theme)

        return (
          <div
            key={chart.id}
            data-chart-id={chart.id}
            className={`sheet-chart-card${selected ? ' selected' : ''}${
              dragState?.chartId === chart.id ? ' dragging' : ''
            }`}
            style={{
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height
            }}
            onMouseDown={(event) => {
              event.stopPropagation()
              onSelectChart(chart.id)
            }}
            onPointerDown={(event) => startDrag(event, chart, rect, 'move')}
            onDoubleClick={(event) => {
              event.stopPropagation()
              onEditChart(chart.id)
            }}
          >
            <ChartSvg
              chart={chart}
              data={resolvedData}
              width={rect.width - 2}
              height={rect.height - 2}
              theme={theme}
              interactive={!dragState}
            />

            {selected && (
              <>
                <div
                  className="sheet-chart-actions"
                  onMouseDown={(event) => event.stopPropagation()}
                  onPointerDown={(event) => event.stopPropagation()}
                >
                  <IconButton
                    icon="edit"
                    size="sm"
                    aria-label="Edit chart"
                    tooltip="Edit chart"
                    onClick={() => onEditChart(chart.id)}
                  />
                  {onAskAboutChart && (
                    <IconButton
                      icon="sparkles"
                      size="sm"
                      aria-label="Ask about chart"
                      tooltip="Ask about chart in chat"
                      onClick={() => onAskAboutChart(chart)}
                    />
                  )}
                  <IconButton
                    icon="trash"
                    size="sm"
                    aria-label="Delete chart"
                    tooltip="Delete chart"
                    onClick={() => onDeleteChart(chart.id)}
                  />
                </div>

                {RESIZE_HANDLES.map((handle) => (
                  <div
                    key={handle}
                    className={`sheet-chart-handle sheet-chart-handle-${handle}`}
                    data-handle={handle}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => startDrag(event, chart, rect, handle)}
                  />
                ))}
              </>
            )}
          </div>
        )
      })}
    </div>
  )
}
