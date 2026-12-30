import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type RefObject
} from 'react'
import {
  Badge,
  Banner,
  Button,
  ConfirmDialog,
  IconButton,
  LoadingState,
  StateCard,
  type BadgeTone
} from '@piframe/ui/react'
import {
  REGIME_MEAL_SLOTS,
  formatLocalDate,
  shiftCalendarDate
} from '../../shared/regime-calc'
import type {
  BatchDishPortionUsage,
  BatchWithRequirements,
  InventoryItem,
  Recipe,
  RegimeDayView,
  RegimeEntry,
  RegimeEntrySource,
  RegimeEntryView,
  RegimeMacroTotals,
  RegimeMealSlot
} from '../../shared/types'
import { roundMacro } from '../../shared/units'
import type { DietRpcClient } from '../rpc-client'
import { isWorkspaceInert } from './InventoryItemDialog'
import { RegimeEntryDialog } from './RegimeEntryDialog'
import { RegimeInlineComposer } from './RegimeInlineComposer'

const SLOT_LABELS: Record<RegimeMealSlot, string> = {
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  dinner: 'Dinner',
  other: 'Other'
}

const SOURCE_BADGE: Record<RegimeEntrySource, { label: string; tone: BadgeTone }> = {
  batch: { label: 'Batch', tone: 'accent' },
  cookbook: { label: 'Cookbook', tone: 'neutral' },
  inventory: { label: 'Inventory', tone: 'neutral' }
}

const INITIAL_RAIL_RADIUS_DAYS = 30
const EXPAND_RAIL_STEP_DAYS = 30
const AUTO_EXPAND_PADDING_DAYS = 14
const RECENTER_JUMP_THRESHOLD_DAYS = 180
const MAX_RAIL_SPAN_DAYS = 365
const SCROLL_EDGE_THRESHOLD_PX = 160

function daysBetween(startIso: string, endIso: string): number {
  const [sy, sm, sd] = startIso.split('-').map(Number)
  const [ey, em, ed] = endIso.split('-').map(Number)
  const startUtc = Date.UTC(sy, sm - 1, sd)
  const endUtc = Date.UTC(ey, em - 1, ed)
  return Math.round((endUtc - startUtc) / 86_400_000)
}

function formatMacroTotals(totals: RegimeMacroTotals): string {
  return `${roundMacro(totals.macros.protein)}g P · ${roundMacro(totals.macros.carbs)}g C · ${roundMacro(totals.macros.fat)}g F · ${totals.kcal} kcal`
}

function computeProgressPercent(consumed: number, total: number): number {
  if (total <= 0) return 0
  return Math.min(100, Math.max(0, (consumed / total) * 100))
}

function parseIsoParts(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d)
}

function formatRailDay(iso: string): {
  weekday: string
  dayNum: string
  monthKey: string
  monthLabel: string
} {
  const localDate = parseIsoParts(iso)
  const [y, m, d] = iso.split('-')
  return {
    weekday: localDate.toLocaleDateString(undefined, { weekday: 'short' }),
    dayNum: String(Number(d)),
    monthKey: `${y}-${m}`,
    monthLabel: localDate.toLocaleDateString(undefined, {
      month: 'short',
      year: 'numeric'
    })
  }
}

function formatFullDayHeading(iso: string): string {
  const localDate = parseIsoParts(iso)
  return localDate.toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  })
}

function formatConsumedTime(iso: string | null): string | null {
  if (!iso) return null
  const dt = new Date(iso)
  if (!Number.isFinite(dt.getTime())) return null
  return dt.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

function buildDateRange(startIso: string, endIso: string): string[] {
  const dates: string[] = []
  let current = startIso
  let guard = 0
  while (current <= endIso && guard < 1500) {
    dates.push(current)
    current = shiftCalendarDate(current, 1)
    guard += 1
  }
  return dates
}

type ConfirmTarget =
  | { kind: 'delete'; view: RegimeEntryView }
  | { kind: 'undo'; view: RegimeEntryView }

export interface RegimeViewProps {
  isActive: boolean
  selectedDate: string
  scrollToDateSeq: number
  onSelectDate: (date: string) => void
  onOpenRecipe: (recipeId: string) => void
  onOpenBatch: (batchId: string) => void
  batches: BatchWithRequirements[]
  recipes: Recipe[]
  inventory: InventoryItem[]
  batchPortionUsage: Record<string, BatchDishPortionUsage>
  regimeDates: string[]
  externalChangeTick: number
  rpcClient: DietRpcClient
  onMutated: () => Promise<void>
  containerRef: RefObject<HTMLDivElement | null>
}

export function RegimeView({
  isActive,
  selectedDate,
  scrollToDateSeq,
  onSelectDate,
  onOpenRecipe,
  onOpenBatch,
  batches,
  recipes,
  inventory,
  batchPortionUsage,
  regimeDates,
  externalChangeTick,
  rpcClient,
  onMutated,
  containerRef
}: RegimeViewProps): JSX.Element {
  const todayIso = formatLocalDate()

  const [rangeStart, setRangeStart] = useState<string>(() =>
    shiftCalendarDate(todayIso, -INITIAL_RAIL_RADIUS_DAYS)
  )
  const [rangeEnd, setRangeEnd] = useState<string>(() =>
    shiftCalendarDate(todayIso, INITIAL_RAIL_RADIUS_DAYS)
  )
  const [dayView, setDayView] = useState<RegimeDayView | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [composerSlot, setComposerSlot] = useState<RegimeMealSlot | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingEntry, setEditingEntry] = useState<RegimeEntry | null>(null)
  const [dialogSlot, setDialogSlot] = useState<RegimeMealSlot>('lunch')
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget | null>(null)
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set())

  const railRef = useRef<HTMLElement | null>(null)
  const mountedRef = useRef(true)
  const loadSeqRef = useRef(0)
  const dayViewDateRef = useRef<string | null>(null)
  const selectedDateRef = useRef(selectedDate)
  selectedDateRef.current = selectedDate
  const busyIdsRef = useRef<Set<string>>(new Set())
  const pendingScrollDateRef = useRef<string | null>(selectedDate)
  const lastScrollSeqRef = useRef<number>(scrollToDateSeq)
  const scrollAnchorRef = useRef<{ prevHeight: number; prevTop: number } | null>(null)
  const expandingRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!isActive) {
      setConfirmTarget(null)
      setComposerSlot(null)
      setDialogOpen(false)
      setEditingEntry(null)
    }
  }, [isActive])

  // Auto-expand or re-center the vertical date rail whenever selectedDate jumps outside [rangeStart, rangeEnd]
  useEffect(() => {
    if (selectedDate < rangeStart) {
      const jumpDist = daysBetween(selectedDate, rangeStart)
      const nextStart = shiftCalendarDate(selectedDate, -AUTO_EXPAND_PADDING_DAYS)
      if (
        jumpDist > RECENTER_JUMP_THRESHOLD_DAYS ||
        daysBetween(nextStart, rangeEnd) > MAX_RAIL_SPAN_DAYS
      ) {
        setRangeStart(shiftCalendarDate(selectedDate, -INITIAL_RAIL_RADIUS_DAYS))
        setRangeEnd(shiftCalendarDate(selectedDate, INITIAL_RAIL_RADIUS_DAYS))
      } else {
        setRangeStart(nextStart)
      }
    } else if (selectedDate > rangeEnd) {
      const jumpDist = daysBetween(rangeEnd, selectedDate)
      const nextEnd = shiftCalendarDate(selectedDate, AUTO_EXPAND_PADDING_DAYS)
      if (
        jumpDist > RECENTER_JUMP_THRESHOLD_DAYS ||
        daysBetween(rangeStart, nextEnd) > MAX_RAIL_SPAN_DAYS
      ) {
        setRangeStart(shiftCalendarDate(selectedDate, -INITIAL_RAIL_RADIUS_DAYS))
        setRangeEnd(shiftCalendarDate(selectedDate, INITIAL_RAIL_RADIUS_DAYS))
      } else {
        setRangeEnd(nextEnd)
      }
    }
  }, [selectedDate, rangeStart, rangeEnd])

  // Track explicit jump requests (Today click, DatePicker, diet_navigate)
  useEffect(() => {
    if (scrollToDateSeq !== lastScrollSeqRef.current) {
      lastScrollSeqRef.current = scrollToDateSeq
      pendingScrollDateRef.current = selectedDate
    }
  }, [scrollToDateSeq, selectedDate])

  // Preserve scroll position seamlessly after prepending earlier days or trimming top days
  useLayoutEffect(() => {
    expandingRef.current = false
    const anchor = scrollAnchorRef.current
    if (!anchor) return
    scrollAnchorRef.current = null
    const rail = railRef.current
    if (!rail) return
    const delta = rail.scrollHeight - anchor.prevHeight
    if (delta !== 0) {
      rail.scrollTop = Math.max(0, anchor.prevTop + delta)
    }
  }, [rangeStart, rangeEnd])

  // Scroll the target date row into view once rendered inside the rail
  useEffect(() => {
    const targetDate = pendingScrollDateRef.current
    if (!targetDate) return
    if (targetDate < rangeStart || targetDate > rangeEnd) return
    const rail = railRef.current
    if (!rail) return
    const el = rail.querySelector<HTMLElement>(`[data-date="${targetDate}"]`)
    if (el) {
      pendingScrollDateRef.current = null
      if (typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'center' })
      }
    }
  }, [rangeStart, rangeEnd, scrollToDateSeq, selectedDate])

  const loadDay = useCallback(
    async (date: string): Promise<void> => {
      const seq = ++loadSeqRef.current
      if (dayViewDateRef.current !== date) {
        setLoading(true)
      }
      try {
        const next = await rpcClient.getRegimeDay(date)
        if (
          !mountedRef.current ||
          seq !== loadSeqRef.current ||
          date !== selectedDateRef.current
        ) {
          return
        }
        dayViewDateRef.current = next.date
        setDayView(next)
        setLoadError(null)
        setLoading(false)
      } catch (err) {
        if (
          !mountedRef.current ||
          seq !== loadSeqRef.current ||
          date !== selectedDateRef.current
        ) {
          return
        }
        setLoadError(err instanceof Error ? err.message : String(err))
        setLoading(false)
      }
    },
    [rpcClient]
  )

  useEffect(() => {
    void loadDay(selectedDate)
  }, [selectedDate, externalChangeTick, loadDay])

  const markBusy = (id: string): boolean => {
    if (busyIdsRef.current.has(id)) return false
    busyIdsRef.current.add(id)
    setBusyIds((prev) => {
      const next = new Set(prev)
      next.add(id)
      return next
    })
    return true
  }

  const clearBusy = (id: string): void => {
    busyIdsRef.current.delete(id)
    setBusyIds((prev) => {
      if (!prev.has(id)) return prev
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }

  const regimeDatesSet = useMemo(() => new Set(regimeDates ?? []), [regimeDates])
  const recipeIds = useMemo(() => new Set(recipes.map((r) => r.id)), [recipes])
  const batchIds = useMemo(() => new Set(batches.map((b) => b.batch.id)), [batches])

  const railGroups = useMemo(() => {
    const dates = buildDateRange(rangeStart, rangeEnd)
    const groups: Array<{
      monthKey: string
      monthLabel: string
      days: Array<{
        iso: string
        fullLabel: string
        weekday: string
        dayNum: string
        isToday: boolean
        isSelected: boolean
        hasEntries: boolean
      }>
    }> = []

    for (const iso of dates) {
      const info = formatRailDay(iso)
      let currentGroup = groups[groups.length - 1]
      if (!currentGroup || currentGroup.monthKey !== info.monthKey) {
        currentGroup = {
          monthKey: info.monthKey,
          monthLabel: info.monthLabel,
          days: []
        }
        groups.push(currentGroup)
      }
      currentGroup.days.push({
        iso,
        fullLabel: formatFullDayHeading(iso),
        weekday: info.weekday,
        dayNum: info.dayNum,
        isToday: iso === todayIso,
        isSelected: iso === selectedDate,
        hasEntries: regimeDatesSet.has(iso)
      })
    }

    return groups
  }, [rangeStart, rangeEnd, todayIso, selectedDate, regimeDatesSet])

  const entriesBySlot = useMemo(() => {
    const grouped: Record<RegimeMealSlot, RegimeEntryView[]> = {
      breakfast: [],
      lunch: [],
      dinner: [],
      other: []
    }
    if (dayView && dayView.date === selectedDate) {
      for (const view of dayView.entries) {
        grouped[view.entry.mealSlot].push(view)
      }
    }
    return grouped
  }, [dayView, selectedDate])

  const currentDay = dayView && dayView.date === selectedDate ? dayView : null

  const openInlineComposer = (slot: RegimeMealSlot): void => {
    setActionError(null)
    setDialogOpen(false)
    setEditingEntry(null)
    setComposerSlot(slot)
  }

  const openEditDialog = (entry: RegimeEntry): void => {
    setActionError(null)
    setComposerSlot(null)
    setEditingEntry(entry)
    setDialogSlot(entry.mealSlot)
    setDialogOpen(true)
  }

  const handleSaved = async (): Promise<void> => {
    await Promise.all([onMutated(), loadDay(selectedDateRef.current)])
  }

  const handleConsume = async (view: RegimeEntryView): Promise<void> => {
    const { entry } = view
    if (!view.canConsume || !markBusy(entry.id)) return
    setActionError(null)
    try {
      await rpcClient.consumeRegimeEntry(entry.date, entry.id)
      await Promise.all([onMutated(), loadDay(selectedDateRef.current)])
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      clearBusy(entry.id)
    }
  }

  const handleConfirmResult = async (confirmed: boolean): Promise<void> => {
    const target = confirmTarget
    if (!confirmed) {
      if (isWorkspaceInert(containerRef.current)) return
      setConfirmTarget(null)
      return
    }
    setConfirmTarget(null)
    if (!target) return
    const { entry } = target.view
    if (!markBusy(entry.id)) return
    setActionError(null)
    try {
      if (target.kind === 'delete') {
        await rpcClient.deleteRegimeEntry(entry.date, entry.id)
      } else {
        await rpcClient.unconsumeRegimeEntry(entry.date, entry.id)
      }
      await Promise.all([onMutated(), loadDay(selectedDateRef.current)])
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      clearBusy(entry.id)
    }
  }

  const handleRailScroll = useCallback((): void => {
    const rail = railRef.current
    if (!rail || expandingRef.current) return
    if (rail.scrollHeight <= rail.clientHeight) return

    if (rail.scrollTop < SCROLL_EDGE_THRESHOLD_PX) {
      expandingRef.current = true
      scrollAnchorRef.current = {
        prevHeight: rail.scrollHeight,
        prevTop: rail.scrollTop
      }
      const nextStart = shiftCalendarDate(rangeStart, -EXPAND_RAIL_STEP_DAYS)
      setRangeStart(nextStart)
      if (daysBetween(nextStart, rangeEnd) > MAX_RAIL_SPAN_DAYS) {
        setRangeEnd(shiftCalendarDate(nextStart, MAX_RAIL_SPAN_DAYS))
      }
    } else if (rail.scrollHeight - rail.scrollTop - rail.clientHeight < SCROLL_EDGE_THRESHOLD_PX) {
      expandingRef.current = true
      const nextEnd = shiftCalendarDate(rangeEnd, EXPAND_RAIL_STEP_DAYS)
      setRangeEnd(nextEnd)
      if (daysBetween(rangeStart, nextEnd) > MAX_RAIL_SPAN_DAYS) {
        scrollAnchorRef.current = {
          prevHeight: rail.scrollHeight,
          prevTop: rail.scrollTop
        }
        setRangeStart(shiftCalendarDate(nextEnd, -MAX_RAIL_SPAN_DAYS))
      }
    }
  }, [rangeStart, rangeEnd])

  return (
    <div className="diet-stage">
      <aside
        ref={railRef}
        className="diet-date-rail"
        aria-label="Date timeline"
        onScroll={handleRailScroll}
      >
        <div className="diet-timeline-track">
          {railGroups.map((group) => (
            <div
              key={group.monthKey}
              className="diet-rail-group"
              role="group"
              aria-label={group.monthLabel}
            >
              <div className="diet-rail-month">{group.monthLabel}</div>
              {group.days.map((day) => {
                const classes = [
                  'diet-day-row',
                  day.isToday ? 'is-today' : '',
                  day.isSelected ? 'is-selected' : '',
                  day.hasEntries ? 'has-entries' : ''
                ]
                  .filter(Boolean)
                  .join(' ')
                return (
                  <button
                    key={day.iso}
                    type="button"
                    data-date={day.iso}
                    aria-label={day.fullLabel}
                    aria-pressed={day.isSelected}
                    className={classes}
                    onClick={() => onSelectDate(day.iso)}
                  >
                    <span
                      className={`diet-day-node${day.hasEntries ? ' diet-day-dot' : ''}`}
                      aria-hidden="true"
                    />
                    <span className="diet-day-row-left">
                      <span className="diet-day-row-num">{day.dayNum}</span>
                      <span className="diet-day-row-weekday">{day.weekday}</span>
                    </span>
                    {day.isToday && <span className="diet-day-today-tag">Today</span>}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      </aside>

      <section className="diet-day-pane" aria-label="Selected day meals">
        <div className="diet-day-heading-bar">
          <div className="diet-day-heading-group">
            <h2 className="diet-day-heading">{formatFullDayHeading(selectedDate)}</h2>
            {selectedDate === todayIso && <Badge tone="accent">Today</Badge>}
          </div>
        </div>

        {(loadError || actionError) && (
          <div className="diet-section">
            {loadError && (
              <Banner
                tone="err"
                actions={
                  <Button variant="ghost" size="sm" onClick={() => void loadDay(selectedDate)}>
                    Retry
                  </Button>
                }
              >
                Failed to load Regime day: {loadError}
              </Banner>
            )}
            {actionError && (
              <Banner tone="err" onDismiss={() => setActionError(null)}>
                {actionError}
              </Banner>
            )}
          </div>
        )}

        {loading && !currentDay ? (
          <div className="diet-empty">
            <LoadingState label="Loading meal timeline…" />
          </div>
        ) : currentDay ? (
          <>
            {(() => {
              const consumedCount = currentDay.consumedTotals.entryCount
              const totalCount = currentDay.fullDayTotals.entryCount
              const consumedKcal = currentDay.consumedTotals.kcal
              const targetKcal = currentDay.fullDayTotals.kcal
              const kcalPercent =
                targetKcal > 0
                  ? computeProgressPercent(consumedKcal, targetKcal)
                  : totalCount > 0
                    ? computeProgressPercent(consumedCount, totalCount)
                    : 0
              const roundedPercent = Math.round(kcalPercent)
              const isComplete = totalCount > 0 && consumedCount === totalCount
              const macroBars = [
                {
                  key: 'protein' as const,
                  label: 'Protein',
                  consumed: roundMacro(currentDay.consumedTotals.macros.protein),
                  target: roundMacro(currentDay.fullDayTotals.macros.protein),
                  pct: computeProgressPercent(
                    currentDay.consumedTotals.macros.protein,
                    currentDay.fullDayTotals.macros.protein
                  )
                },
                {
                  key: 'carbs' as const,
                  label: 'Carbs',
                  consumed: roundMacro(currentDay.consumedTotals.macros.carbs),
                  target: roundMacro(currentDay.fullDayTotals.macros.carbs),
                  pct: computeProgressPercent(
                    currentDay.consumedTotals.macros.carbs,
                    currentDay.fullDayTotals.macros.carbs
                  )
                },
                {
                  key: 'fat' as const,
                  label: 'Fat',
                  consumed: roundMacro(currentDay.consumedTotals.macros.fat),
                  target: roundMacro(currentDay.fullDayTotals.macros.fat),
                  pct: computeProgressPercent(
                    currentDay.consumedTotals.macros.fat,
                    currentDay.fullDayTotals.macros.fat
                  )
                }
              ]

              return (
                <section
                  className={`diet-regime-summary${isComplete ? ' is-complete' : ''}`}
                  aria-label="Daily consumption progress"
                >
                  <div className="diet-regime-progress-head">
                    <div className="diet-regime-progress-headline">
                      <span className="diet-regime-summary-label">Consumed</span>
                      <span className="diet-regime-progress-kcal">
                        <strong className="diet-regime-progress-current">{consumedKcal}</strong>
                        <span className="diet-regime-progress-target"> / {targetKcal} kcal</span>
                      </span>
                    </div>
                    <div className="diet-regime-progress-meta">
                      <span
                        className={`diet-regime-progress-pct${isComplete ? ' is-complete' : ''}`}
                      >
                        {roundedPercent}%
                      </span>
                      <Badge tone={consumedCount > 0 ? 'ok' : 'neutral'}>
                        {totalCount === 0
                          ? '0 meals'
                          : `${consumedCount} / ${totalCount} ${totalCount === 1 ? 'meal' : 'meals'}`}
                      </Badge>
                    </div>
                  </div>

                  <div
                    className="diet-regime-progress-track"
                    role="progressbar"
                    aria-label="Daily calories consumed"
                    aria-valuemin={0}
                    aria-valuemax={targetKcal > 0 ? targetKcal : 100}
                    aria-valuenow={targetKcal > 0 ? consumedKcal : roundedPercent}
                    aria-valuetext={`${consumedKcal} of ${targetKcal} kcal (${roundedPercent}%)`}
                  >
                    <div
                      className="diet-regime-progress-fill"
                      style={{ width: `${kcalPercent.toFixed(1)}%` }}
                    />
                  </div>

                  <div className="diet-regime-macro-bars">
                    {macroBars.map((macro) => (
                      <div
                        key={macro.key}
                        className={`diet-regime-macro-item is-${macro.key}`}
                        data-macro={macro.key}
                      >
                        <div className="diet-regime-macro-head">
                          <span className="diet-regime-macro-label">
                            <span className="diet-regime-macro-dot" aria-hidden="true" />
                            {macro.label}
                          </span>
                          <span className="diet-regime-macro-value">
                            <strong>{macro.consumed}</strong>
                            <span className="diet-regime-macro-target"> / {macro.target}g</span>
                          </span>
                        </div>
                        <div
                          className="diet-regime-macro-track"
                          role="progressbar"
                          aria-label={`${macro.label} consumed`}
                          aria-valuemin={0}
                          aria-valuemax={macro.target > 0 ? macro.target : 100}
                          aria-valuenow={macro.target > 0 ? macro.consumed : 0}
                          aria-valuetext={`${macro.consumed}g of ${macro.target}g ${macro.label.toLowerCase()}`}
                        >
                          <div
                            className="diet-regime-macro-fill"
                            style={{ width: `${macro.pct.toFixed(1)}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )
            })()}

            <div className="diet-regime-slots">
              {REGIME_MEAL_SLOTS.map((slot) => {
                const slotEntries = entriesBySlot[slot]
                const slotTotal = currentDay.slotTotals[slot]
                const hasPlanned = slotTotal.fullDay.entryCount > slotTotal.consumed.entryCount
                return (
                  <section key={slot} className="diet-regime-slot" data-meal-slot={slot}>
                    <div className="diet-regime-slot-head">
                      <div className="diet-regime-slot-title-group">
                        <h3 className="diet-regime-slot-label">{SLOT_LABELS[slot]}</h3>
                        <span className="diet-regime-slot-meta">
                          {slotEntries.length === 0
                            ? 'Empty'
                            : hasPlanned
                              ? `${formatMacroTotals(slotTotal.consumed)} consumed · ${formatMacroTotals(slotTotal.fullDay)} total`
                              : formatMacroTotals(slotTotal.consumed)}
                        </span>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon="plus"
                        aria-label={`Add to ${SLOT_LABELS[slot]}`}
                        onClick={() => openInlineComposer(slot)}
                      >
                        Add
                      </Button>
                    </div>

                    {slotEntries.length === 0 && composerSlot !== slot ? (
                      <p className="diet-regime-slot-empty">
                        No entries planned for {SLOT_LABELS[slot].toLowerCase()}.
                      </p>
                    ) : slotEntries.length > 0 ? (
                      <div className="diet-regime-entries">
                        {slotEntries.map((view) => {
                          const { entry } = view
                          const isBusy = busyIds.has(entry.id)
                          const sourceMeta = SOURCE_BADGE[entry.source]
                          const consumedTime = formatConsumedTime(entry.consumedAt)
                          const canOpenRecipe =
                            entry.source === 'cookbook' && recipeIds.has(entry.recipeId)
                          const canOpenBatch =
                            entry.source === 'batch' && batchIds.has(entry.batchId)

                          return (
                            <article
                              key={entry.id}
                              className={`diet-regime-card${entry.status === 'consumed' ? ' is-consumed' : ''}`}
                              data-entry-id={entry.id}
                              data-entry-status={entry.status}
                            >
                              <div className="diet-regime-card-top">
                                <div className="diet-regime-card-info">
                                  <div className="diet-regime-card-title-row">
                                    {canOpenRecipe ? (
                                      <button
                                        type="button"
                                        className="diet-dish-link"
                                        onClick={() =>
                                          entry.source === 'cookbook' &&
                                          onOpenRecipe(entry.recipeId)
                                        }
                                      >
                                        {view.title}
                                      </button>
                                    ) : canOpenBatch ? (
                                      <button
                                        type="button"
                                        className="diet-dish-link"
                                        onClick={() =>
                                          entry.source === 'batch' && onOpenBatch(entry.batchId)
                                        }
                                      >
                                        {view.title}
                                      </button>
                                    ) : (
                                      <span className="diet-dish-title-static">{view.title}</span>
                                    )}
                                    <Badge tone={sourceMeta.tone}>{sourceMeta.label}</Badge>
                                    {entry.status === 'consumed' && (
                                      <Badge tone="ok">
                                        Consumed{consumedTime ? ` · ${consumedTime}` : ''}
                                      </Badge>
                                    )}
                                  </div>
                                  {view.subtitle && (
                                    <span className="diet-regime-card-sub">{view.subtitle}</span>
                                  )}
                                  {entry.notes && (
                                    <span className="diet-item-notes">{entry.notes}</span>
                                  )}
                                </div>

                                <div className="diet-regime-card-right">
                                  <div className="diet-regime-card-macros">
                                    {view.macrosUnavailable ? (
                                      <span className="diet-muted">
                                        Macros unavailable for unit
                                      </span>
                                    ) : (
                                      `${roundMacro(view.macros.protein)}g P · ${roundMacro(view.macros.carbs)}g C · ${roundMacro(view.macros.fat)}g F · ${view.kcal} kcal`
                                    )}
                                  </div>

                                  <div className="diet-row-actions">
                                    {entry.status === 'planned' ? (
                                      <>
                                        <Button
                                          variant="ghost"
                                          size="sm"
                                          disabled={!view.canConsume || isBusy}
                                          onClick={() => void handleConsume(view)}
                                        >
                                          Mark Consumed
                                        </Button>
                                        <IconButton
                                          icon="edit"
                                          size="sm"
                                          aria-label={`Edit ${view.title}`}
                                          tooltip="Edit"
                                          disabled={isBusy}
                                          onClick={() => openEditDialog(entry)}
                                        />
                                        <IconButton
                                          icon="trash"
                                          variant="danger"
                                          size="sm"
                                          aria-label={`Delete ${view.title}`}
                                          tooltip="Delete"
                                          disabled={isBusy}
                                          onClick={() =>
                                            setConfirmTarget({ kind: 'delete', view })
                                          }
                                        />
                                      </>
                                    ) : (
                                      <Button
                                        variant="ghost"
                                        size="sm"
                                        icon="undo"
                                        disabled={isBusy}
                                        onClick={() =>
                                          setConfirmTarget({ kind: 'undo', view })
                                        }
                                      >
                                        Undo
                                      </Button>
                                    )}
                                  </div>
                                </div>
                              </div>

                              {entry.status === 'planned' && view.blockers.length > 0 && (
                                <Banner tone="warn">{view.blockers.join(' ')}</Banner>
                              )}
                            </article>
                          )
                        })}
                      </div>
                    ) : null}

                    {isActive && composerSlot === slot && (
                      <RegimeInlineComposer
                        date={selectedDate}
                        slot={slot}
                        slotLabel={SLOT_LABELS[slot]}
                        batches={batches}
                        recipes={recipes}
                        inventory={inventory}
                        batchPortionUsage={batchPortionUsage}
                        containerRef={containerRef}
                        rpcClient={rpcClient}
                        onClose={() => setComposerSlot(null)}
                        onSaved={handleSaved}
                      />
                    )}
                  </section>
                )
              })}
            </div>
          </>
        ) : (
          <div className="diet-empty">
            <StateCard
              centered
              icon="calendar"
              title="No timeline data available"
              description="Try reloading this date to view your meal slots."
              actions={
                <Button variant="ghost" onClick={() => void loadDay(selectedDate)}>
                  Retry
                </Button>
              }
            />
          </div>
        )}
      </section>

      <RegimeEntryDialog
        open={isActive && dialogOpen}
        entry={editingEntry}
        defaultDate={selectedDate}
        defaultSlot={dialogSlot}
        batches={batches}
        recipes={recipes}
        inventory={inventory}
        batchPortionUsage={batchPortionUsage}
        containerRef={containerRef}
        rpcClient={rpcClient}
        onClose={() => {
          setDialogOpen(false)
          setEditingEntry(null)
        }}
        onSaved={handleSaved}
      />

      {isActive && confirmTarget?.kind === 'delete' && (
        <ConfirmDialog
          request={{
            title: 'Delete regime entry?',
            detail: `Remove "${confirmTarget.view.title}" from ${SLOT_LABELS[confirmTarget.view.entry.mealSlot]} on ${confirmTarget.view.entry.date}?`,
            confirmLabel: 'Delete',
            cancelLabel: 'Cancel',
            danger: true
          }}
          onResult={(confirmed) => void handleConfirmResult(confirmed)}
        />
      )}

      {isActive && confirmTarget?.kind === 'undo' && (
        <ConfirmDialog
          request={{
            title: 'Undo consumed meal?',
            detail:
              confirmTarget.view.entry.source === 'batch'
                ? `Mark "${confirmTarget.view.title}" back as planned? Its batch portions will be returned for consumption.`
                : `Mark "${confirmTarget.view.title}" back as planned? Deducted quantities will be restored to your Inventory.`,
            confirmLabel: 'Undo Consumption',
            cancelLabel: 'Cancel'
          }}
          onResult={(confirmed) => void handleConfirmResult(confirmed)}
        />
      )}
    </div>
  )
}
