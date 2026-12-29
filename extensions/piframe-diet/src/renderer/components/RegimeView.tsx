import {
  useCallback,
  useEffect,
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
  DatePicker,
  IconButton,
  LoadingState,
  StateCard,
  type BadgeTone
} from '@piframe/ui/react'
import {
  REGIME_MEAL_SLOTS,
  formatLocalDate,
  isValidCalendarDate,
  shiftCalendarDate
} from '../../shared/regime-calc'
import type {
  BatchDishPortionUsage,
  BatchWithRequirements,
  ChatQuote,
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
import type { DietCreateSignal } from '../DietApp'
import type { DietRpcClient } from '../rpc-client'
import { isWorkspaceInert } from './InventoryItemDialog'
import { RegimeEntryDialog } from './RegimeEntryDialog'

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

const DAY_OFFSETS = [-3, -2, -1, 0, 1, 2, 3] as const

function formatMacroTotals(totals: RegimeMacroTotals): string {
  return `${roundMacro(totals.macros.protein)}g P · ${roundMacro(totals.macros.carbs)}g C · ${roundMacro(totals.macros.fat)}g F · ${totals.kcal} kcal`
}

function formatStripDay(iso: string): { weekday: string; dayNum: string } {
  const [y, m, d] = iso.split('-').map(Number)
  const localDate = new Date(y, m - 1, d)
  return {
    weekday: localDate.toLocaleDateString(undefined, { weekday: 'short' }),
    dayNum: String(d)
  }
}

function formatConsumedTime(iso: string | null): string | null {
  if (!iso) return null
  const dt = new Date(iso)
  if (!Number.isFinite(dt.getTime())) return null
  return dt.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

type ConfirmTarget =
  | { kind: 'delete'; view: RegimeEntryView }
  | { kind: 'undo'; view: RegimeEntryView }

export interface RegimeViewProps {
  isActive: boolean
  selectedDate: string
  onSelectDate: (date: string) => void
  onOpenRecipe: (recipeId: string) => void
  onOpenBatch: (batchId: string) => void
  batches: BatchWithRequirements[]
  recipes: Recipe[]
  inventory: InventoryItem[]
  batchPortionUsage: Record<string, BatchDishPortionUsage>
  regimeDates: string[]
  externalChangeTick: number
  createSignal: DietCreateSignal
  rpcClient: DietRpcClient
  onMutated: () => Promise<void>
  onAskAbout: (quote: ChatQuote) => void
  containerRef: RefObject<HTMLDivElement | null>
}

export function RegimeView({
  isActive,
  selectedDate,
  onSelectDate,
  onOpenRecipe,
  onOpenBatch,
  batches,
  recipes,
  inventory,
  batchPortionUsage,
  regimeDates,
  externalChangeTick,
  createSignal,
  rpcClient,
  onMutated,
  onAskAbout,
  containerRef
}: RegimeViewProps): JSX.Element {
  const [dayView, setDayView] = useState<RegimeDayView | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingEntry, setEditingEntry] = useState<RegimeEntry | null>(null)
  const [dialogSlot, setDialogSlot] = useState<RegimeMealSlot>('lunch')
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget | null>(null)
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set())

  const mountedRef = useRef(true)
  const loadSeqRef = useRef(0)
  const dayViewDateRef = useRef<string | null>(null)
  const selectedDateRef = useRef(selectedDate)
  selectedDateRef.current = selectedDate
  const busyIdsRef = useRef<Set<string>>(new Set())
  const lastCreateSeqRef = useRef(createSignal.seq)
  const [hasActivated, setHasActivated] = useState(isActive)

  const todayIso = formatLocalDate()

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (isActive) {
      setHasActivated(true)
    } else {
      setConfirmTarget(null)
      setDialogOpen(false)
      setEditingEntry(null)
    }
  }, [isActive])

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
    if (!hasActivated) return
    void loadDay(selectedDate)
  }, [hasActivated, selectedDate, externalChangeTick, loadDay])

  useEffect(() => {
    if (createSignal.tab === 'regime' && createSignal.seq > lastCreateSeqRef.current) {
      lastCreateSeqRef.current = createSignal.seq
      setActionError(null)
      setEditingEntry(null)
      setDialogSlot('lunch')
      setDialogOpen(true)
    }
  }, [createSignal])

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

  const stripDays = useMemo(
    () =>
      DAY_OFFSETS.map((offset) => {
        const iso = shiftCalendarDate(selectedDate, offset)
        return {
          iso,
          ...formatStripDay(iso),
          isToday: iso === todayIso,
          isSelected: iso === selectedDate,
          hasEntries: regimeDatesSet.has(iso)
        }
      }),
    [selectedDate, todayIso, regimeDatesSet]
  )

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

  const openAddDialog = (slot: RegimeMealSlot): void => {
    setActionError(null)
    setEditingEntry(null)
    setDialogSlot(slot)
    setDialogOpen(true)
  }

  const openEditDialog = (entry: RegimeEntry): void => {
    setActionError(null)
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

  const handleAskPi = (): void => {
    onAskAbout({
      text: `Let's review and plan my meals for ${selectedDate}.`,
      source: 'extension',
      meta: {
        label: `Regime: ${selectedDate}`,
        context: `Workspace: piframe-diet (Regime tab). Date: ${selectedDate}. Use diet_get_regime_day, diet_list_available_batch_portions, diet_add_regime_entry, and diet_consume_regime_entry to inspect or update meals for this day.`
      }
    })
  }

  return (
    <div className="diet-regime">
      <div className="diet-regime-topbar">
        <div className="diet-regime-date-controls">
          <Button
            variant="secondary"
            size="sm"
            icon="chevronLeft"
            aria-label="Previous day"
            onClick={() => onSelectDate(shiftCalendarDate(selectedDate, -1))}
          >
            Prev
          </Button>
          <DatePicker
            key={isActive ? 'active' : 'parked'}
            ariaLabel="Regime date"
            controlSize="sm"
            value={selectedDate}
            onChange={(next) => {
              if (next && isValidCalendarDate(next)) onSelectDate(next)
            }}
          />
          <Button
            variant="secondary"
            size="sm"
            disabled={selectedDate === todayIso}
            onClick={() => onSelectDate(todayIso)}
          >
            Today
          </Button>
          <Button
            variant="secondary"
            size="sm"
            iconRight="chevronRight"
            aria-label="Next day"
            onClick={() => onSelectDate(shiftCalendarDate(selectedDate, 1))}
          >
            Next
          </Button>
        </div>

        <div className="diet-regime-topbar-actions">
          <Button variant="secondary" size="sm" icon="sparkles" onClick={handleAskPi}>
            Ask Pi
          </Button>
        </div>
      </div>

      <div className="diet-day-strip" role="group" aria-label="Week strip">
        {stripDays.map((day) => {
          const classes = [
            'diet-day-strip-btn',
            day.isToday ? 'is-today' : '',
            day.isSelected ? 'is-selected' : ''
          ]
            .filter(Boolean)
            .join(' ')
          return (
            <button
              key={day.iso}
              type="button"
              data-date={day.iso}
              aria-label={day.iso}
              aria-pressed={day.isSelected}
              className={classes}
              onClick={() => onSelectDate(day.iso)}
            >
              <span className="diet-day-strip-weekday">{day.weekday}</span>
              <span className="diet-day-strip-num">{day.dayNum}</span>
              {day.hasEntries && <span className="diet-day-dot" aria-hidden="true" />}
            </button>
          )
        })}
      </div>

      {(loadError || actionError) && (
        <div className="diet-banner-wrap">
          {loadError && (
            <Banner
              tone="err"
              actions={
                <Button variant="secondary" size="sm" onClick={() => void loadDay(selectedDate)}>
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

      <div className="diet-regime-scroll">
        {loading && !currentDay ? (
          <div className="diet-empty">
            <LoadingState label="Loading meal timeline…" />
          </div>
        ) : currentDay ? (
          <>
            <section className="diet-regime-summary" aria-label="Daily macro totals">
              <div className="diet-regime-summary-card is-consumed">
                <div className="diet-regime-summary-head">
                  <span className="diet-regime-summary-label">Consumed</span>
                  <Badge tone={currentDay.consumedTotals.entryCount > 0 ? 'ok' : 'neutral'}>
                    {currentDay.consumedTotals.entryCount}{' '}
                    {currentDay.consumedTotals.entryCount === 1 ? 'meal' : 'meals'}
                  </Badge>
                </div>
                <div className="diet-regime-summary-value">
                  {formatMacroTotals(currentDay.consumedTotals)}
                </div>
              </div>

              {currentDay.plannedTotals.entryCount > 0 && (
                <div className="diet-regime-summary-card">
                  <div className="diet-regime-summary-head">
                    <span className="diet-regime-summary-label">
                      Full Day (Consumed + Planned)
                    </span>
                    <Badge tone="neutral">
                      {currentDay.plannedTotals.entryCount} planned
                    </Badge>
                  </div>
                  <div className="diet-regime-summary-value">
                    {formatMacroTotals(currentDay.fullDayTotals)}
                  </div>
                </div>
              )}
            </section>

            <div className="diet-regime-slots">
              {REGIME_MEAL_SLOTS.map((slot) => {
                const slotEntries = entriesBySlot[slot]
                const slotTotal = currentDay.slotTotals[slot]
                const hasPlanned = slotTotal.fullDay.entryCount > slotTotal.consumed.entryCount
                return (
                  <section key={slot} className="diet-regime-slot" data-meal-slot={slot}>
                    <div className="diet-regime-slot-head">
                      <div className="diet-regime-slot-title-group">
                        <h3 className="diet-section-title">{SLOT_LABELS[slot]}</h3>
                        <span className="diet-regime-slot-meta">
                          {slotEntries.length === 0
                            ? 'Empty'
                            : hasPlanned
                              ? `${formatMacroTotals(slotTotal.consumed)} consumed · ${formatMacroTotals(slotTotal.fullDay)} total`
                              : formatMacroTotals(slotTotal.consumed)}
                        </span>
                      </div>
                      <Button
                        variant="secondary"
                        size="sm"
                        icon="plus"
                        aria-label={`Add to ${SLOT_LABELS[slot]}`}
                        onClick={() => openAddDialog(slot)}
                      >
                        Add
                      </Button>
                    </div>

                    {slotEntries.length === 0 ? (
                      <p className="diet-regime-slot-empty">
                        No entries planned for {SLOT_LABELS[slot].toLowerCase()}.
                      </p>
                    ) : (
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
                                          variant="primary"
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
                                        variant="secondary"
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
              description="Try reloading this date or add your first meal entry."
              actions={
                <Button variant="primary" icon="plus" onClick={() => openAddDialog('lunch')}>
                  Add Entry
                </Button>
              }
            />
          </div>
        )}
      </div>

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
