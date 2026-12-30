import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type JSX
} from 'react'
import {
  Badge,
  Banner,
  Button,
  ConfirmDialog,
  Dialog,
  IconButton,
  Input,
  LoadingState,
  Select
} from '@piframe/ui/react'
import { MUSCLE_LABELS } from '../../shared/exercise-catalog'
import {
  convertWeight,
  daysBetween,
  formatLocalDate,
  getWeekdayUtc,
  rirToRpe,
  round1,
  rpeToRir,
  shiftCalendarDate
} from '../../shared/gym-calc'
import {
  SET_TYPES,
  type BodyWeightTrendSummary,
  type EnrichedWorkoutExercise,
  type EnrichedWorkoutSession,
  type Exercise,
  type GymProfile,
  type ProgramWithVolume,
  type SetType,
  type UncheckedCompleteMode,
  type WorkoutDayView,
  type WorkoutExerciseInput,
  type WorkoutSet
} from '../../shared/types'
import type { GymRpcClient } from '../rpc-client'
import { BodyCheckinDialog } from './BodyCheckinDialog'
import { ExercisePickerDialog } from './ExercisePickerDialog'

const INITIAL_RAIL_RADIUS_DAYS = 30
const EXPAND_RAIL_STEP_DAYS = 30
const AUTO_EXPAND_PADDING_DAYS = 14
const RECENTER_JUMP_THRESHOLD_DAYS = 180
const MAX_RAIL_SPAN_DAYS = 365
const SCROLL_EDGE_THRESHOLD_PX = 160

const SET_TYPE_LABELS: Record<SetType, string> = {
  warmup: 'W',
  working: 'Work',
  drop: 'Drop',
  failure: 'Fail'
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
  const dt = parseIsoParts(iso)
  const [y, m, d] = iso.split('-')
  return {
    weekday: dt.toLocaleDateString(undefined, { weekday: 'short' }),
    dayNum: String(Number(d)),
    monthKey: `${y}-${m}`,
    monthLabel: dt.toLocaleDateString(undefined, { month: 'short', year: 'numeric' })
  }
}

function formatFullDayHeading(iso: string): string {
  return parseIsoParts(iso).toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  })
}

function buildDateRange(startIso: string, endIso: string): string[] {
  const dates: string[] = []
  let current = startIso
  let guard = 0
  while (current <= endIso && guard < 420) {
    dates.push(current)
    current = shiftCalendarDate(current, 1)
    guard += 1
  }
  return dates
}

function isFilledForComplete(set: WorkoutSet, exercise: Exercise | null): boolean {
  const mode = exercise?.loadMode ?? 'external'
  if (mode === 'timed') return typeof set.durationSec === 'number' && set.durationSec > 0
  if (mode === 'bodyweight' || mode === 'assisted') return set.reps > 0
  return set.weight > 0 && set.reps > 0
}

function toExerciseInputs(session: EnrichedWorkoutSession['session']): WorkoutExerciseInput[] {
  return session.exercises.map((e) => ({
    id: e.id,
    exerciseId: e.exerciseId,
    exerciseNameSnapshot: e.exerciseNameSnapshot,
    supersetGroup: e.supersetGroup,
    targetSets: e.targetSets,
    repRangeMin: e.repRangeMin,
    repRangeMax: e.repRangeMax,
    targetRir: e.targetRir,
    restSec: e.restSec,
    notes: e.notes,
    sets: e.sets.map((s) => ({
      id: s.id,
      type: s.type,
      weight: s.weight,
      reps: s.reps,
      durationSec: s.durationSec,
      rir: s.rir,
      completed: s.completed,
      notes: s.notes
    }))
  }))
}

export interface DayWorkoutViewProps {
  selectedDate: string
  scrollToDateSeq: number
  profile: GymProfile
  exercises: readonly Exercise[]
  activeProgram: ProgramWithVolume | null
  workoutDates: readonly string[]
  completedWorkoutDates: readonly string[]
  metricDates: readonly string[]
  bodyWeightTrend: BodyWeightTrendSummary
  externalChangeTick: number
  rpcClient: GymRpcClient
  onSelectDate: (date: string) => void
  onOpenExercise: (exerciseId: string) => void
  onOpenPrograms: () => void
  onChanged: () => void
}

export function DayWorkoutView({
  selectedDate,
  scrollToDateSeq,
  profile,
  exercises,
  activeProgram,
  workoutDates,
  completedWorkoutDates,
  metricDates,
  bodyWeightTrend,
  externalChangeTick,
  rpcClient,
  onSelectDate,
  onOpenExercise,
  onOpenPrograms,
  onChanged
}: DayWorkoutViewProps): JSX.Element {
  const todayIso = formatLocalDate()
  const railRef = useRef<HTMLDivElement | null>(null)
  const dayReloadSeqRef = useRef(0)
  const mountedRef = useRef(true)
  const pendingScrollDateRef = useRef<string | null>(selectedDate)
  const lastScrollSeqRef = useRef<number>(scrollToDateSeq)
  const scrollAnchorRef = useRef<{ prevHeight: number; prevTop: number } | null>(null)
  const expandingRef = useRef(false)
  const sessionExercisesRef = useRef<Map<string, WorkoutExerciseInput[]>>(new Map())
  const sessionQueueRef = useRef<Map<string, Promise<void>>>(new Map())
  const sessionInFlightRef = useRef<Map<string, number>>(new Map())

  const [rangeStart, setRangeStart] = useState<string>(() =>
    shiftCalendarDate(todayIso, -INITIAL_RAIL_RADIUS_DAYS)
  )
  const [rangeEnd, setRangeEnd] = useState<string>(() =>
    shiftCalendarDate(todayIso, INITIAL_RAIL_RADIUS_DAYS)
  )
  const [dayView, setDayView] = useState<WorkoutDayView | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [checkinOpen, setCheckinOpen] = useState(false)
  const [pickerTargetSessionId, setPickerTargetSessionId] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<{ date: string; id: string; title: string } | null>(
    null
  )
  const [partialCompleteTarget, setPartialCompleteTarget] = useState<{
    session: EnrichedWorkoutSession
    checkedCount: number
    uncheckedFilledCount: number
  } | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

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

  // Track explicit jump requests (Today click, DatePicker, gym_navigate)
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

  const loadDay = useCallback(async (): Promise<void> => {
    const seq = ++dayReloadSeqRef.current
    try {
      const next = await rpcClient.getWorkoutDay(selectedDate)
      if (!mountedRef.current || seq !== dayReloadSeqRef.current) return
      for (const item of next.sessions) {
        if ((sessionInFlightRef.current.get(item.session.id) ?? 0) === 0) {
          sessionExercisesRef.current.set(item.session.id, toExerciseInputs(item.session))
        }
      }
      setDayView(next)
      setError(null)
      setLoading(false)
    } catch (err) {
      if (!mountedRef.current || seq !== dayReloadSeqRef.current) return
      setError(err instanceof Error ? err.message : String(err))
      setLoading(false)
    }
  }, [rpcClient, selectedDate])

  useEffect(() => {
    void loadDay()
  }, [loadDay, externalChangeTick])

  const workoutDateSet = useMemo(() => new Set(workoutDates), [workoutDates])
  const completedDateSet = useMemo(() => new Set(completedWorkoutDates), [completedWorkoutDates])
  const metricDateSet = useMemo(() => new Set(metricDates), [metricDates])

  const groupedDates = useMemo(() => {
    const dates = buildDateRange(rangeStart, rangeEnd)
    const groups: Array<{
      monthKey: string
      monthLabel: string
      days: Array<{ iso: string; weekday: string; dayNum: string }>
    }> = []
    for (const iso of dates) {
      const info = formatRailDay(iso)
      const last = groups[groups.length - 1]
      if (last && last.monthKey === info.monthKey) {
        last.days.push({ iso, weekday: info.weekday, dayNum: info.dayNum })
      } else {
        groups.push({
          monthKey: info.monthKey,
          monthLabel: info.monthLabel,
          days: [{ iso, weekday: info.weekday, dayNum: info.dayNum }]
        })
      }
    }
    return groups
  }, [rangeStart, rangeEnd])

  const handleStartBlankWorkout = async (): Promise<void> => {
    try {
      await rpcClient.createWorkout({
        date: selectedDate,
        title: 'Gym Workout',
        status: 'planned',
        weightUnit: profile.weightUnit,
        exercises: []
      })
      onChanged()
      await loadDay()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleStartProgramDay = async (programId: string, programDayId: string): Promise<void> => {
    try {
      await rpcClient.startProgramWorkout({
        programId,
        programDayId,
        date: selectedDate,
        status: 'planned'
      })
      onChanged()
      await loadDay()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const mutateSessionExercises = async (
    session: EnrichedWorkoutSession['session'],
    updater: (exercises: WorkoutExerciseInput[]) => WorkoutExerciseInput[]
  ): Promise<void> => {
    const current = sessionExercisesRef.current.get(session.id) ?? toExerciseInputs(session)
    const nextExercises = updater(current)
    sessionExercisesRef.current.set(session.id, nextExercises)

    const prevCount = sessionInFlightRef.current.get(session.id) ?? 0
    sessionInFlightRef.current.set(session.id, prevCount + 1)

    const priorChain = sessionQueueRef.current.get(session.id) ?? Promise.resolve()
    const nextChain = priorChain
      .catch(() => {})
      .then(async () => {
        try {
          await rpcClient.updateWorkout(session.date, session.id, { exercises: nextExercises })
          onChanged()
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err))
        } finally {
          const remaining = Math.max(0, (sessionInFlightRef.current.get(session.id) ?? 1) - 1)
          sessionInFlightRef.current.set(session.id, remaining)
          if (remaining === 0) {
            await loadDay()
          }
        }
      })
    sessionQueueRef.current.set(session.id, nextChain)
    await nextChain
  }

  const handleAddExercise = async (session: EnrichedWorkoutSession['session'], ex: Exercise): Promise<void> => {
    const isTimed = ex.loadMode === 'timed'
    await mutateSessionExercises(session, (list) => [
      ...list,
      {
        exerciseId: ex.id,
        exerciseNameSnapshot: ex.name,
        targetSets: 3,
        repRangeMin: isTimed ? 45 : 8,
        repRangeMax: isTimed ? 60 : 12,
        targetRir: 2,
        sets: [
          {
            type: 'working',
            weight: 0,
            reps: isTimed ? 0 : 8,
            durationSec: isTimed ? 45 : null,
            rir: 2,
            completed: false
          }
        ]
      }
    ])
  }

  const handleFillSuggested = async (
    session: EnrichedWorkoutSession['session'],
    item: EnrichedWorkoutExercise
  ): Promise<void> => {
    const { progressionSuggestion, exercise } = item
    const isTimed = exercise?.loadMode === 'timed'
    const weight = progressionSuggestion.suggestedWeight ?? 0
    const repsOrSec = progressionSuggestion.suggestedReps ?? item.entry.repRangeMin ?? 8
    await mutateSessionExercises(session, (list) =>
      list.map((exIn) => {
        if (exIn.id !== item.entry.id) return exIn
        return {
          ...exIn,
          sets: exIn.sets.map((s) => {
            if (s.type === 'warmup' || s.completed) return s
            const existingReps = s.reps ?? 0
            const existingDur = s.durationSec ?? 0
            return {
              ...s,
              weight: (s.weight ?? 0) > 0 ? s.weight : weight,
              reps: isTimed ? 0 : existingReps > 0 ? existingReps : repsOrSec,
              durationSec: isTimed ? (existingDur > 0 ? existingDur : repsOrSec) : null
            }
          })
        }
      })
    )
  }

  const handleRequestComplete = (enriched: EnrichedWorkoutSession): void => {
    let checkedCount = 0
    let uncheckedFilledCount = 0
    for (const exItem of enriched.exercises) {
      for (const s of exItem.entry.sets) {
        if (s.completed) {
          checkedCount += 1
        } else if (isFilledForComplete(s, exItem.exercise)) {
          uncheckedFilledCount += 1
        }
      }
    }
    if (checkedCount > 0 && uncheckedFilledCount > 0) {
      setPartialCompleteTarget({ session: enriched, checkedCount, uncheckedFilledCount })
      return
    }
    void handleConfirmComplete(enriched.session.date, enriched.session.id, 'auto')
  }

  const handleConfirmComplete = async (
    date: string,
    id: string,
    uncheckedMode: UncheckedCompleteMode
  ): Promise<void> => {
    setPartialCompleteTarget(null)
    try {
      await rpcClient.completeWorkout(date, id, { uncheckedMode })
      onChanged()
      await loadDay()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const selectedDow = getWeekdayUtc(selectedDate)
  const dayMetrics = dayView?.metrics ?? null
  const bwDeltaVsAvg =
    dayMetrics?.bodyWeight != null && bodyWeightTrend.latest7dAvg != null
      ? round1(
          convertWeight(
            dayMetrics.bodyWeight,
            dayMetrics.weightUnit ?? profile.weightUnit,
            profile.weightUnit
          ) - bodyWeightTrend.latest7dAvg
        )
      : null

  const pickerSession = useMemo(
    () => dayView?.sessions.find((s) => s.session.id === pickerTargetSessionId)?.session ?? null,
    [dayView, pickerTargetSessionId]
  )

  return (
    <div className="gym-stage">
      <aside
        className="gym-date-rail"
        ref={railRef}
        aria-label="Date timeline"
        onScroll={handleRailScroll}
      >
        <div className="gym-timeline-track">
          {groupedDates.map((group) => (
            <div
              key={group.monthKey}
              className="gym-rail-group"
              role="group"
              aria-label={group.monthLabel}
            >
              <div className="gym-rail-month">{group.monthLabel}</div>
              {group.days.map((day) => {
                const isSelected = day.iso === selectedDate
                const isToday = day.iso === todayIso
                const hasEntries =
                  completedDateSet.has(day.iso) ||
                  workoutDateSet.has(day.iso) ||
                  metricDateSet.has(day.iso)
                const classes = [
                  'gym-day-row',
                  isToday ? 'is-today' : '',
                  isSelected ? 'is-selected' : '',
                  hasEntries ? 'has-entries' : ''
                ]
                  .filter(Boolean)
                  .join(' ')
                return (
                  <button
                    key={day.iso}
                    type="button"
                    data-date={day.iso}
                    aria-label={formatFullDayHeading(day.iso)}
                    aria-pressed={isSelected}
                    className={classes}
                    onClick={() => onSelectDate(day.iso)}
                  >
                    <span
                      className={`gym-day-node${hasEntries ? ' gym-day-dot' : ''}`}
                      aria-hidden="true"
                    />
                    <span className="gym-day-row-left">
                      <span className="gym-day-row-num">{day.dayNum}</span>
                      <span className="gym-day-row-weekday">{day.weekday}</span>
                    </span>
                    {isToday && <span className="gym-day-today-tag">Today</span>}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      </aside>

      <section className="gym-day-pane" aria-label="Selected day workouts">
        <div className="gym-day-heading-row">
          <div className="gym-day-heading-group">
            <h2 className="gym-day-title">{formatFullDayHeading(selectedDate)}</h2>
            {selectedDate === todayIso && <Badge tone="accent">Today</Badge>}
          </div>
          <div className="gym-day-heading-actions">
            <Button variant="ghost" size="sm" icon="plus" onClick={() => void handleStartBlankWorkout()}>
              Blank Workout
            </Button>
          </div>
        </div>

        {error && <Banner tone="err">{error}</Banner>}

        {/* Glass Body & Readiness Strip */}
        <div className="gym-glass-card gym-body-strip">
          <div className="gym-body-strip-info">
            <span className="gym-strip-label">Body & Readiness</span>
            {dayMetrics ? (
              <div className="gym-body-strip-values">
                {dayMetrics.bodyWeight != null && (
                  <span className="gym-body-weight-val">
                    {dayMetrics.bodyWeight} {dayMetrics.weightUnit ?? profile.weightUnit}
                    {bwDeltaVsAvg !== null && (
                      <span className="gym-muted">
                        {' '}
                        ({bwDeltaVsAvg >= 0 ? '+' : ''}
                        {bwDeltaVsAvg} vs 7d avg)
                      </span>
                    )}
                  </span>
                )}
                {dayMetrics.readiness?.sleepHours != null && (
                  <Badge tone="neutral">Sleep {dayMetrics.readiness.sleepHours}h</Badge>
                )}
                {dayMetrics.readiness?.energy != null && (
                  <Badge tone="neutral">Energy {dayMetrics.readiness.energy}/5</Badge>
                )}
                {dayMetrics.readiness?.soreness != null && (
                  <Badge tone="neutral">Soreness {dayMetrics.readiness.soreness}/5</Badge>
                )}
                {dayMetrics.measurements && <Badge tone="accent">Measurements</Badge>}
              </div>
            ) : (
              <span className="gym-muted">No weigh-in or readiness logged for this day.</span>
            )}
          </div>
          <Button variant="ghost" size="sm" onClick={() => setCheckinOpen(true)}>
            {dayMetrics ? 'Edit Check-in' : 'Log Check-in'}
          </Button>
        </div>

        {/* Glass Day Summary Strip */}
        {dayView && dayView.sessions.length > 0 && (
          <div className="gym-glass-card gym-summary-strip">
            {dayView.dayStats.completedSessions > 0 ? (
              <>
                <div className="gym-stat-cell">
                  <span className="gym-stat-label">Working Sets</span>
                  <span className="gym-stat-value">{dayView.dayStats.workingSets}</span>
                </div>
                <div className="gym-stat-cell">
                  <span className="gym-stat-label">Tonnage</span>
                  <span className="gym-stat-value">
                    {dayView.dayStats.tonnage.toLocaleString()} {dayView.dayStats.tonnageUnit}
                  </span>
                </div>
                <div className="gym-stat-cell">
                  <span className="gym-stat-label">Muscles Hit</span>
                  <span className="gym-stat-value gym-stat-muscles">
                    {dayView.dayStats.musclesHit.length > 0
                      ? dayView.dayStats.musclesHit.map((m) => MUSCLE_LABELS[m]).join(', ')
                      : '—'}
                  </span>
                </div>
                {dayView.dayStats.prCount > 0 && (
                  <div className="gym-stat-cell">
                    <span className="gym-stat-label">PRs</span>
                    <Badge tone="accent">{dayView.dayStats.prCount} PR</Badge>
                  </div>
                )}
              </>
            ) : (
              <div className="gym-planned-summary">
                <Badge tone="neutral">Planned</Badge>
                <span className="gym-muted">
                  {dayView.dayStats.plannedCheckedSets} / {dayView.dayStats.plannedTotalSets} sets
                  checked
                </span>
              </div>
            )}
          </div>
        )}

        {loading && !dayView ? (
          <LoadingState label="Loading workouts..." />
        ) : dayView && dayView.sessions.length === 0 ? (
          <div className="gym-glass-card gym-empty-day-card">
            <div className="gym-empty-day-header">
              <div className="gym-empty-day-title">No workouts logged on {selectedDate}</div>
              <div className="gym-muted">
                {activeProgram
                  ? `Start a session from "${activeProgram.program.name}" or create a blank workout.`
                  : 'Create a blank workout or set up a training program in Programs.'}
              </div>
            </div>
            <div className="gym-quickstart-actions">
              {activeProgram?.program.days.map((day) => {
                const isSuggested = day.weekday === selectedDow
                return (
                  <Button
                    key={day.id}
                    variant={isSuggested ? 'primary' : 'ghost'}
                    size="sm"
                    onClick={() => void handleStartProgramDay(activeProgram.program.id, day.id)}
                  >
                    Start {day.name}
                  </Button>
                )
              })}
              <Button variant="ghost" size="sm" icon="plus" onClick={() => void handleStartBlankWorkout()}>
                Blank Workout
              </Button>
              {!activeProgram && (
                <Button variant="ghost" size="sm" onClick={onOpenPrograms}>
                  Open Programs
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div className="gym-sessions-stack">
            {dayView?.sessions.map((enriched) => {
              const { session } = enriched
              const isCompleted = session.status === 'completed'
              return (
                <article key={session.id} className="gym-glass-card gym-session-card">
                  <div className="gym-session-header">
                    <div className="gym-session-title-group">
                      <h2 className="gym-session-title">{session.title}</h2>
                      <Badge tone={isCompleted ? 'ok' : 'neutral'}>
                        {isCompleted ? 'Completed' : 'Planned'}
                      </Badge>
                      {session.mesocycleWeek != null && (
                        <Badge tone="neutral">Week {session.mesocycleWeek}</Badge>
                      )}
                      {session.isDeload && <Badge tone="warn">Deload</Badge>}
                      {session.durationMin != null && (
                        <span className="gym-muted">{session.durationMin} min</span>
                      )}
                    </div>
                    <div className="gym-session-actions">
                      <Button
                        variant="ghost"
                        size="sm"
                        icon="plus"
                        onClick={() => setPickerTargetSessionId(session.id)}
                      >
                        Add Exercise
                      </Button>
                      {isCompleted ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={async () => {
                            try {
                              await rpcClient.reopenWorkout(session.date, session.id)
                              onChanged()
                              await loadDay()
                            } catch (err) {
                              setError(err instanceof Error ? err.message : String(err))
                            }
                          }}
                        >
                          Reopen
                        </Button>
                      ) : (
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => handleRequestComplete(enriched)}
                        >
                          Complete Workout
                        </Button>
                      )}
                      <IconButton
                        icon="trash"
                        size="sm"
                        variant="danger"
                        aria-label={`Delete ${session.title}`}
                        onClick={() =>
                          setDeleteTarget({
                            date: session.date,
                            id: session.id,
                            title: session.title
                          })
                        }
                      />
                    </div>
                  </div>

                  {session.notes && <p className="gym-session-notes">{session.notes}</p>}

                  {enriched.exercises.length === 0 ? (
                    <div className="gym-muted-empty">
                      No exercises added yet. Click <strong>+ Add Exercise</strong> to build this
                      session.
                    </div>
                  ) : (
                    <div className="gym-exercises-list">
                      {enriched.exercises.map((item) => {
                        const { entry, exercise, previousSession, progressionSuggestion, setPrBadges } =
                          item
                        const isTimed = exercise?.loadMode === 'timed'
                        const effortLabel = profile.effortMetric.toUpperCase()
                        return (
                          <div key={entry.id} className="gym-exercise-block">
                            <div className="gym-exercise-header">
                              <div className="gym-exercise-title-col">
                                <div className="gym-exercise-name-row">
                                  <button
                                    type="button"
                                    className="gym-exercise-link"
                                    onClick={() => onOpenExercise(entry.exerciseId)}
                                  >
                                    {exercise?.name ?? entry.exerciseNameSnapshot}
                                  </button>
                                  {exercise?.perHand && (
                                    <Badge tone="neutral">×2 per hand</Badge>
                                  )}
                                  {exercise?.loadMode === 'bodyweight' && (
                                    <Badge tone="neutral">BW+</Badge>
                                  )}
                                  {exercise?.loadMode === 'assisted' && (
                                    <Badge tone="neutral">Assisted</Badge>
                                  )}
                                  {entry.repRangeMin != null && entry.repRangeMax != null && (
                                    <span className="gym-target-chip">
                                      {entry.targetSets ?? entry.sets.length} × {entry.repRangeMin}–
                                      {entry.repRangeMax}
                                      {isTimed ? 's' : ''}
                                      {entry.targetRir != null
                                        ? ` @ ${profile.effortMetric === 'rpe' ? `${rirToRpe(entry.targetRir)} RPE` : `${entry.targetRir} RIR`}`
                                        : ''}
                                    </span>
                                  )}
                                </div>
                                <div className="gym-progression-row">
                                  <span
                                    className={`gym-progression-cue gym-progression-cue--${progressionSuggestion.action}`}
                                  >
                                    {progressionSuggestion.summary}
                                  </span>
                                </div>
                              </div>
                              <div className="gym-exercise-actions">
                                {progressionSuggestion.suggestedWeight !== null && (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => void handleFillSuggested(session, item)}
                                  >
                                    Fill Suggested
                                  </Button>
                                )}
                                <IconButton
                                  icon="trash"
                                  size="sm"
                                  variant="danger"
                                  aria-label={`Remove ${entry.exerciseNameSnapshot}`}
                                  onClick={() =>
                                    void mutateSessionExercises(session, (list) =>
                                      list.filter((e) => e.id !== entry.id)
                                    )
                                  }
                                />
                              </div>
                            </div>

                            <div className="gym-sets-table-wrap">
                              <table className="gym-sets-table">
                                <thead>
                                  <tr>
                                    <th>#</th>
                                    <th>Type</th>
                                    <th>Prev</th>
                                    <th>
                                      {exercise?.loadMode === 'bodyweight'
                                        ? `+${session.weightUnit}`
                                        : exercise?.loadMode === 'assisted'
                                          ? `Assist (${session.weightUnit})`
                                          : `Weight (${session.weightUnit})`}
                                    </th>
                                    <th>{isTimed ? 'Sec' : 'Reps'}</th>
                                    <th>{effortLabel}</th>
                                    <th>Done</th>
                                    <th />
                                  </tr>
                                </thead>
                                <tbody>
                                  {(() => {
                                    const prevWorking = previousSession?.sets.filter(
                                      (s) => s.type !== 'warmup'
                                    )
                                    let workingCursor = 0
                                    return entry.sets.map((set, idx) => {
                                      const prevMatch =
                                        set.type === 'warmup'
                                          ? undefined
                                          : prevWorking?.[workingCursor++]
                                      const prevUnitDiffers =
                                        previousSession != null &&
                                        previousSession.weightUnit !== session.weightUnit
                                      const prBadges = setPrBadges[set.id] ?? []
                                      const effortValue =
                                        set.rir === null
                                          ? ''
                                          : profile.effortMetric === 'rpe'
                                            ? String(rirToRpe(set.rir))
                                            : String(set.rir)

                                      const patchSet = (patch: Partial<WorkoutSet>) =>
                                        void mutateSessionExercises(session, (list) =>
                                          list.map((exIn) =>
                                            exIn.id !== entry.id
                                              ? exIn
                                              : {
                                                  ...exIn,
                                                  sets: exIn.sets.map((s) =>
                                                    s.id === set.id ? { ...s, ...patch } : s
                                                  )
                                                }
                                          )
                                        )

                                      return (
                                        <tr
                                          key={set.id}
                                          className={set.completed ? 'gym-set-row is-done' : 'gym-set-row'}
                                        >
                                          <td className="gym-set-idx">
                                            {idx + 1}
                                            {prBadges.length > 0 && (
                                              <Badge tone="accent">PR</Badge>
                                            )}
                                          </td>
                                          <td>
                                            <Select
                                              controlSize="sm"
                                              aria-label={`Set ${idx + 1} type`}
                                              value={set.type}
                                              onChange={(e) =>
                                                patchSet({ type: e.target.value as SetType })
                                              }
                                            >
                                              {SET_TYPES.map((st) => (
                                                <option key={st} value={st}>
                                                  {SET_TYPE_LABELS[st]}
                                                </option>
                                              ))}
                                            </Select>
                                          </td>
                                          <td className="gym-prev-cell">
                                            {prevMatch
                                              ? isTimed
                                                ? `${prevMatch.durationSec ?? 0}s`
                                                : prevUnitDiffers
                                                  ? `${prevMatch.weight} ${previousSession!.weightUnit}×${prevMatch.reps}`
                                                  : `${prevMatch.weight}×${prevMatch.reps}`
                                              : '—'}
                                          </td>
                                          <td>
                                            <Input
                                              controlSize="sm"
                                              type="number"
                                              step="0.5"
                                              aria-label={`Set ${idx + 1} weight`}
                                              defaultValue={String(set.weight)}
                                              key={`${set.id}-w-${set.weight}`}
                                              placeholder={
                                                progressionSuggestion.suggestedWeight != null
                                                  ? String(progressionSuggestion.suggestedWeight)
                                                  : '0'
                                              }
                                              onBlur={(e) => {
                                                const nextW = Math.max(0, Number(e.target.value) || 0)
                                                if (nextW !== set.weight) {
                                                  patchSet({ weight: nextW })
                                                }
                                              }}
                                            />
                                          </td>
                                          <td>
                                            <Input
                                              controlSize="sm"
                                              type="number"
                                              min="0"
                                              aria-label={
                                                isTimed
                                                  ? `Set ${idx + 1} duration`
                                                  : `Set ${idx + 1} reps`
                                              }
                                              defaultValue={String(
                                                isTimed ? (set.durationSec ?? 0) : set.reps
                                              )}
                                              key={`${set.id}-r-${isTimed ? set.durationSec : set.reps}`}
                                              placeholder={
                                                entry.repRangeMin != null
                                                  ? String(entry.repRangeMin)
                                                  : undefined
                                              }
                                              onBlur={(e) => {
                                                const val = Math.max(
                                                  0,
                                                  Math.round(Number(e.target.value) || 0)
                                                )
                                                if (isTimed) {
                                                  if (val !== (set.durationSec ?? 0)) {
                                                    patchSet({ durationSec: val })
                                                  }
                                                } else if (val !== set.reps) {
                                                  patchSet({ reps: val })
                                                }
                                              }}
                                            />
                                          </td>
                                          <td>
                                            <Input
                                              controlSize="sm"
                                              type="number"
                                              step="0.5"
                                              aria-label={`Set ${idx + 1} ${effortLabel}`}
                                              defaultValue={effortValue}
                                              key={`${set.id}-rir-${set.rir}-${profile.effortMetric}`}
                                              placeholder={profile.effortMetric === 'rpe' ? '8' : '2'}
                                              onBlur={(e) => {
                                                const raw = e.target.value.trim()
                                                if (!raw) {
                                                  if (set.rir !== null) patchSet({ rir: null })
                                                  return
                                                }
                                                const num = Number(raw)
                                                if (!Number.isFinite(num)) return
                                                const nextRir =
                                                  profile.effortMetric === 'rpe'
                                                    ? rpeToRir(num)
                                                    : Math.max(0, Math.min(5, num))
                                                if (nextRir !== set.rir) patchSet({ rir: nextRir })
                                              }}
                                            />
                                          </td>
                                          <td className="gym-check-cell">
                                            <input
                                              type="checkbox"
                                              className="gym-set-check"
                                              aria-label={`Complete set ${idx + 1}`}
                                              checked={set.completed}
                                              onChange={(e) =>
                                                patchSet({ completed: e.target.checked })
                                              }
                                            />
                                          </td>
                                          <td>
                                            <IconButton
                                              icon="close"
                                              size="sm"
                                              aria-label={`Remove set ${idx + 1}`}
                                              onClick={() =>
                                                void mutateSessionExercises(session, (list) =>
                                                  list.map((exIn) =>
                                                    exIn.id !== entry.id
                                                      ? exIn
                                                      : {
                                                          ...exIn,
                                                          sets: exIn.sets.filter(
                                                            (s) => s.id !== set.id
                                                          )
                                                        }
                                                  )
                                                )
                                              }
                                            />
                                          </td>
                                        </tr>
                                      )
                                    })
                                  })()}
                                </tbody>
                              </table>
                            </div>

                            <div className="gym-set-footer-actions">
                              <Button
                                variant="ghost"
                                size="sm"
                                icon="plus"
                                onClick={() =>
                                  void mutateSessionExercises(session, (list) =>
                                    list.map((exIn) => {
                                      if (exIn.id !== entry.id) return exIn
                                      const last = exIn.sets[exIn.sets.length - 1]
                                      return {
                                        ...exIn,
                                        sets: [
                                          ...exIn.sets,
                                          {
                                            type: 'working',
                                            weight: last?.weight ?? 0,
                                            reps: isTimed ? 0 : (last?.reps ?? entry.repRangeMin ?? 8),
                                            durationSec: isTimed
                                              ? (last?.durationSec ?? entry.repRangeMin ?? 45)
                                              : null,
                                            rir: last?.rir ?? entry.targetRir ?? 2,
                                            completed: false
                                          }
                                        ]
                                      }
                                    })
                                  )
                                }
                              >
                                Add Set
                              </Button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </article>
              )
            })}
          </div>
        )}
      </section>

      <BodyCheckinDialog
        open={checkinOpen}
        date={selectedDate}
        profile={profile}
        existing={dayMetrics}
        onSave={async (input) => {
          await rpcClient.upsertBodyMetrics(input)
          onChanged()
          await loadDay()
        }}
        onDelete={async (date) => {
          await rpcClient.deleteBodyMetrics(date)
          onChanged()
          await loadDay()
        }}
        onClose={() => setCheckinOpen(false)}
      />

      <ExercisePickerDialog
        open={pickerSession !== null}
        exercises={exercises}
        onSelect={(ex) => {
          if (pickerSession) {
            void handleAddExercise(pickerSession, ex)
          }
        }}
        onClose={() => setPickerTargetSessionId(null)}
      />

      {deleteTarget && (
        <ConfirmDialog
          request={{
            title: 'Delete Workout?',
            detail: `Delete "${deleteTarget.title}" on ${deleteTarget.date}? This cannot be undone.`,
            confirmLabel: 'Delete',
            cancelLabel: 'Cancel',
            danger: true
          }}
          onResult={async (confirmed) => {
            const target = deleteTarget
            setDeleteTarget(null)
            if (!confirmed) return
            try {
              await rpcClient.deleteWorkout(target.date, target.id)
              onChanged()
              await loadDay()
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err))
            }
          }}
        />
      )}

      <Dialog
        open={partialCompleteTarget !== null}
        onClose={() => setPartialCompleteTarget(null)}
        size="sm"
        ariaLabel="Complete Workout with Unchecked Sets?"
        className="gym-dialog pf-sheet-controls"
      >
        <h2 className="pf-dialog-title">Complete Workout with Unchecked Sets?</h2>
        {partialCompleteTarget && (
          <p className="gym-dialog-copy">
            You have <strong>{partialCompleteTarget.checkedCount}</strong> checked set(s) and{' '}
            <strong>{partialCompleteTarget.uncheckedFilledCount}</strong> unchecked set(s) with
            values entered. How should the unchecked sets be counted?
          </p>
        )}
        <div className="pf-dialog-actions gym-dialog-footer-actions">
          <Button variant="ghost" onClick={() => setPartialCompleteTarget(null)}>
            Cancel
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              if (!partialCompleteTarget) return
              const { date, id } = partialCompleteTarget.session.session
              void handleConfirmComplete(date, id, 'keep_unchecked')
            }}
          >
            Complete checked sets only
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              if (!partialCompleteTarget) return
              const { date, id } = partialCompleteTarget.session.session
              void handleConfirmComplete(date, id, 'complete_filled')
            }}
          >
            Mark all filled sets completed
          </Button>
        </div>
      </Dialog>
    </div>
  )
}
