import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type JSX
} from 'react'
import { Banner, Button, DatePicker, PillBar, type IconName } from '@piframe/ui/react'
import { subscribeWorkspaceNavigation } from '@piframe/navigation'
import {
  BUILT_IN_EXERCISES,
  OBJECTIVE_SHORT_LABELS,
  createDefaultProfile
} from '../shared/exercise-catalog'
import { computeBodyWeightTrend, formatLocalDate, isValidCalendarDate } from '../shared/gym-calc'
import type {
  BodyMetricEntry,
  GymNavigationPayload,
  GymSnapshot,
  GymView,
  WorkspaceExtensionContext
} from '../shared/types'
import { BodyCheckinDialog } from './components/BodyCheckinDialog'
import { DayWorkoutView } from './components/DayWorkoutView'
import { ExercisesView } from './components/ExercisesView'
import { GymSheetModal, type GymSheetKind } from './components/GymSheetModal'
import { ProfileDialog } from './components/ProfileDialog'
import { ProgramsView } from './components/ProgramsView'
import { ProgressView } from './components/ProgressView'
import { captureElementOrigin, type PopupOrigin } from './popup-motion'
import { createGymRpcClient } from './rpc-client'

const DEFAULT_PROFILE = createDefaultProfile('hypertrophy', 'kg')
const EMPTY_SNAPSHOT: GymSnapshot = {
  profile: DEFAULT_PROFILE,
  exercises: [...BUILT_IN_EXERCISES],
  programs: [],
  activeProgramId: null,
  workoutDates: [],
  completedWorkoutDates: [],
  metricDates: [],
  latestMetrics: null,
  bodyWeightTrend: computeBodyWeightTrend([], DEFAULT_PROFILE),
  prs: []
}

const VALID_VIEWS = new Set<GymView>(['day', 'programs', 'exercises', 'progress'])

export interface GymAppProps {
  ctx: WorkspaceExtensionContext
}

export function GymApp({ ctx }: GymAppProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const headerRef = useRef<HTMLElement | null>(null)
  const dayPaneRef = useRef<HTMLDivElement | null>(null)
  const programsPaneRef = useRef<HTMLDivElement | null>(null)
  const exercisesPaneRef = useRef<HTMLDivElement | null>(null)
  const progressPaneRef = useRef<HTMLDivElement | null>(null)
  const programsBtnRef = useRef<HTMLButtonElement | null>(null)
  const exercisesBtnRef = useRef<HTMLButtonElement | null>(null)
  const progressBtnRef = useRef<HTMLButtonElement | null>(null)
  const mountedRef = useRef(true)
  const reloadSeqRef = useRef(0)

  const rpcClient = useMemo(() => createGymRpcClient(ctx.rpc), [ctx.rpc])

  const [openSheet, setOpenSheet] = useState<GymSheetKind | null>(null)
  const [sheetOrigin, setSheetOrigin] = useState<PopupOrigin | null>(null)
  const [sheetOpenSeq, setSheetOpenSeq] = useState(0)
  const [selectedDate, setSelectedDate] = useState<string>(() => formatLocalDate())
  const [scrollToDateSeq, setScrollToDateSeq] = useState(0)
  const [selectedProgramId, setSelectedProgramId] = useState<string | null>(null)
  const [selectedExerciseId, setSelectedExerciseId] = useState<string | null>(null)
  const [profileOpen, setProfileOpen] = useState(false)
  const [quickCheckinOpen, setQuickCheckinOpen] = useState(false)
  const [quickCheckinExisting, setQuickCheckinExisting] = useState<BodyMetricEntry | null>(null)
  const [snapshot, setSnapshot] = useState<GymSnapshot>(EMPTY_SNAPSHOT)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [externalChangeTick, setExternalChangeTick] = useState(0)
  const [createProgramSeq, setCreateProgramSeq] = useState(0)
  const [createExerciseSeq, setCreateExerciseSeq] = useState(0)

  const todayIso = formatLocalDate()

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const reloadSnapshot = useCallback(async (): Promise<void> => {
    const seq = ++reloadSeqRef.current
    try {
      const next = await rpcClient.getSnapshot()
      if (!mountedRef.current || seq !== reloadSeqRef.current) return
      setSnapshot(next)
      setLoadError(null)
    } catch (err) {
      if (!mountedRef.current || seq !== reloadSeqRef.current) return
      setLoadError(err instanceof Error ? err.message : String(err))
    }
  }, [rpcClient])

  useEffect(() => {
    void reloadSnapshot()
  }, [reloadSnapshot])

  useEffect(() => {
    return rpcClient.onChanged(() => {
      if (!mountedRef.current) return
      setExternalChangeTick((prev) => prev + 1)
      void reloadSnapshot()
    })
  }, [rpcClient, reloadSnapshot])

  const getTriggerForSheet = useCallback((kind: GymSheetKind): HTMLButtonElement | null => {
    if (kind === 'programs') return programsBtnRef.current
    if (kind === 'exercises') return exercisesBtnRef.current
    return progressBtnRef.current
  }, [])

  const openSheetFrom = useCallback(
    (kind: GymSheetKind, triggerEl?: HTMLElement | null): void => {
      const sourceEl = triggerEl ?? getTriggerForSheet(kind)
      setSheetOrigin(captureElementOrigin(sourceEl))
      setOpenSheet(kind)
      setSheetOpenSeq((n) => n + 1)
    },
    [getTriggerForSheet]
  )

  const closeSheet = useCallback((): void => {
    setOpenSheet(null)
  }, [])

  const handleJumpToDate = useCallback((date: string): void => {
    setOpenSheet(null)
    setSelectedDate(date)
    setScrollToDateSeq((n) => n + 1)
  }, [])

  useEffect(() => {
    return subscribeWorkspaceNavigation(ctx.navigation, () => ({
      navigate: (payload?: GymNavigationPayload) => {
        if (payload?.view !== undefined && !VALID_VIEWS.has(payload.view)) {
          return { ok: false, error: `Invalid gym view "${String(payload.view)}".` }
        }
        let nextView = payload?.view
        if (payload?.programId !== undefined) {
          setSelectedProgramId(payload.programId ?? null)
          if (!nextView && payload.programId) nextView = 'programs'
        }
        if (payload?.exerciseId !== undefined) {
          setSelectedExerciseId(payload.exerciseId ?? null)
          if (!nextView && payload.exerciseId) nextView = 'exercises'
        }
        if (payload?.date !== undefined) {
          if (!isValidCalendarDate(payload.date)) {
            return { ok: false, error: `Invalid date "${String(payload.date)}".` }
          }
          setSelectedDate(payload.date)
          setScrollToDateSeq((n) => n + 1)
          if (!nextView) nextView = 'day'
        }
        if (nextView === 'day') {
          closeSheet()
        } else if (nextView === 'programs' || nextView === 'exercises' || nextView === 'progress') {
          openSheetFrom(nextView)
        }
        void reloadSnapshot()
        return { ok: true }
      }
    }))
  }, [ctx.navigation, closeSheet, openSheetFrom, reloadSnapshot])

  const activeView: GymView = openSheet ?? 'day'

  useEffect(() => {
    void rpcClient
      .setActiveContext({
        view: activeView,
        selectedDate,
        programId: openSheet === 'programs' ? selectedProgramId : null,
        exerciseId: openSheet === 'exercises' ? selectedExerciseId : null
      })
      .catch(() => {})
  }, [rpcClient, activeView, selectedDate, openSheet, selectedProgramId, selectedExerciseId])

  useLayoutEffect(() => {
    const backgroundRegions: Array<HTMLElement | null> = [headerRef.current, dayPaneRef.current]
    const sheetOpen = openSheet !== null
    for (const el of backgroundRegions) {
      if (!el) continue
      const htmlEl = el as HTMLElement & { inert?: boolean }
      htmlEl.inert = sheetOpen
      if (sheetOpen) el.setAttribute('inert', '')
      else el.removeAttribute('inert')
    }

    const panes: Array<[HTMLDivElement | null, GymSheetKind]> = [
      [programsPaneRef.current, 'programs'],
      [exercisesPaneRef.current, 'exercises'],
      [progressPaneRef.current, 'progress']
    ]
    for (const [el, kind] of panes) {
      if (!el) continue
      const htmlEl = el as HTMLElement & { inert?: boolean }
      const activePane = openSheet === kind
      htmlEl.inert = !activePane
      if (activePane) el.removeAttribute('inert')
      else el.setAttribute('inert', '')
    }
  }, [openSheet])

  const activeProgram = useMemo(
    () => snapshot.programs.find((p) => p.program.id === snapshot.activeProgramId) ?? null,
    [snapshot.programs, snapshot.activeProgramId]
  )

  const goalChipText = useMemo(() => {
    const label = OBJECTIVE_SHORT_LABELS[snapshot.profile.objective]
    const bw = snapshot.bodyWeightTrend.latestWeight
    if (bw != null) {
      return `${label} · ${bw} ${snapshot.profile.weightUnit}`
    }
    return label
  }, [snapshot.profile.objective, snapshot.profile.weightUnit, snapshot.bodyWeightTrend.latestWeight])

  const sheetTitle = useMemo(() => {
    if (openSheet === 'programs') return `Programs (${snapshot.programs.length})`
    if (openSheet === 'exercises') {
      const activeCount = snapshot.exercises.filter((e) => !e.archived).length
      return `Exercises (${activeCount})`
    }
    if (openSheet === 'progress') return 'Progress & Analytics'
    return ''
  }, [openSheet, snapshot.programs.length, snapshot.exercises])

  const sheetPrimaryAction = useMemo(():
    | { label: string; icon?: IconName; onClick: () => void }
    | undefined => {
    if (openSheet === 'programs') {
      return {
        label: 'New Program',
        icon: 'plus',
        onClick: () => setCreateProgramSeq((n) => n + 1)
      }
    }
    if (openSheet === 'exercises') {
      return {
        label: 'New Exercise',
        icon: 'plus',
        onClick: () => setCreateExerciseSeq((n) => n + 1)
      }
    }
    return undefined
  }, [openSheet])

  return (
    <div ref={containerRef} className="gym-root">
      <header
        ref={headerRef}
        className="gym-header"
        aria-hidden={openSheet !== null ? true : undefined}
      >
        <div className="gym-header-left">
          <PillBar className="gym-header-nav-pill" ariaLabel="Date navigation">
            <Button variant="ghost" onClick={() => handleJumpToDate(todayIso)}>
              Today
            </Button>
            <DatePicker
              key={openSheet === null ? 'active' : 'parked'}
              controlSize="sm"
              ariaLabel="Gym date"
              value={selectedDate}
              onChange={(nextDate) => {
                if (nextDate && isValidCalendarDate(nextDate)) {
                  handleJumpToDate(nextDate)
                }
              }}
            />
          </PillBar>
          <button
            type="button"
            className="gym-goal-chip"
            onClick={() => setProfileOpen(true)}
            title="Edit training objective & profile"
          >
            {goalChipText}
          </button>
        </div>

        <PillBar ariaLabel="Gym sections">
          <Button
            ref={programsBtnRef}
            variant="ghost"
            className={`gym-header-pill-btn${openSheet === 'programs' ? ' is-active' : ''}`}
            aria-pressed={openSheet === 'programs'}
            onClick={(e) => openSheetFrom('programs', e.currentTarget)}
          >
            Programs
            {activeProgram && (
              <span
                className="gym-header-badge-dot"
                role="img"
                title={`Active: ${activeProgram.program.name}`}
                aria-label={`Active: ${activeProgram.program.name}`}
              />
            )}
          </Button>
          <Button
            ref={exercisesBtnRef}
            variant="ghost"
            className={`gym-header-pill-btn${openSheet === 'exercises' ? ' is-active' : ''}`}
            aria-pressed={openSheet === 'exercises'}
            onClick={(e) => openSheetFrom('exercises', e.currentTarget)}
          >
            Exercises
          </Button>
          <Button
            ref={progressBtnRef}
            variant="ghost"
            className={`gym-header-pill-btn${openSheet === 'progress' ? ' is-active' : ''}`}
            aria-pressed={openSheet === 'progress'}
            onClick={(e) => openSheetFrom('progress', e.currentTarget)}
          >
            Progress
          </Button>
          <Button
            variant="ghost"
            className="gym-header-pill-btn"
            onClick={() => setProfileOpen(true)}
          >
            Profile
          </Button>
        </PillBar>
      </header>

      {loadError && (
        <div className="gym-banner-wrap">
          <Banner tone="err">{loadError}</Banner>
        </div>
      )}

      <main ref={dayPaneRef} className="gym-main">
        <DayWorkoutView
          selectedDate={selectedDate}
          scrollToDateSeq={scrollToDateSeq}
          profile={snapshot.profile}
          exercises={snapshot.exercises}
          activeProgram={activeProgram}
          workoutDates={snapshot.workoutDates}
          completedWorkoutDates={snapshot.completedWorkoutDates}
          metricDates={snapshot.metricDates}
          bodyWeightTrend={snapshot.bodyWeightTrend}
          externalChangeTick={externalChangeTick}
          rpcClient={rpcClient}
          onSelectDate={(date) => setSelectedDate(date)}
          onOpenExercise={(exerciseId) => {
            setSelectedExerciseId(exerciseId)
            openSheetFrom('exercises')
          }}
          onOpenPrograms={() => openSheetFrom('programs')}
          onChanged={() => void reloadSnapshot()}
        />
      </main>

      <GymSheetModal
        hostRef={containerRef}
        openSheet={openSheet}
        openSeq={sheetOpenSeq}
        origin={sheetOrigin}
        title={sheetTitle}
        primaryAction={sheetPrimaryAction}
        onClose={closeSheet}
      >
        <div
          ref={programsPaneRef}
          className={`gym-sheet-pane${openSheet === 'programs' ? '' : ' is-parked'}`}
          aria-hidden={openSheet !== 'programs' ? 'true' : undefined}
          data-sheet-pane="programs"
        >
          <ProgramsView
            isActive={openSheet === 'programs'}
            programs={snapshot.programs}
            exercises={snapshot.exercises}
            profile={snapshot.profile}
            selectedProgramId={selectedProgramId}
            selectedDate={selectedDate}
            createSeq={createProgramSeq}
            rpcClient={rpcClient}
            onSelectProgram={setSelectedProgramId}
            onStartDayOnDate={handleJumpToDate}
            onChanged={() => void reloadSnapshot()}
          />
        </div>
        <div
          ref={exercisesPaneRef}
          className={`gym-sheet-pane${openSheet === 'exercises' ? '' : ' is-parked'}`}
          aria-hidden={openSheet !== 'exercises' ? 'true' : undefined}
          data-sheet-pane="exercises"
        >
          <ExercisesView
            isActive={openSheet === 'exercises'}
            exercises={snapshot.exercises}
            profile={snapshot.profile}
            selectedExerciseId={selectedExerciseId}
            createSeq={createExerciseSeq}
            externalChangeTick={externalChangeTick}
            rpcClient={rpcClient}
            onSelectExercise={setSelectedExerciseId}
            onJumpToDate={handleJumpToDate}
            onChanged={() => void reloadSnapshot()}
          />
        </div>
        <div
          ref={progressPaneRef}
          className={`gym-sheet-pane${openSheet === 'progress' ? '' : ' is-parked'}`}
          aria-hidden={openSheet !== 'progress' ? 'true' : undefined}
          data-sheet-pane="progress"
        >
          <ProgressView
            isActive={openSheet === 'progress'}
            profile={snapshot.profile}
            exercises={snapshot.exercises}
            selectedDate={selectedDate}
            externalChangeTick={externalChangeTick}
            rpcClient={rpcClient}
            onOpenExercise={(exerciseId) => {
              setSelectedExerciseId(exerciseId)
              openSheetFrom('exercises')
            }}
            onOpenCheckin={async () => {
              try {
                const list = await rpcClient.listBodyMetrics({
                  startDate: selectedDate,
                  endDate: selectedDate
                })
                setQuickCheckinExisting(list[0] ?? null)
              } catch {
                setQuickCheckinExisting(
                  snapshot.latestMetrics?.date === selectedDate ? snapshot.latestMetrics : null
                )
              }
              setQuickCheckinOpen(true)
            }}
            onOpenProfile={() => setProfileOpen(true)}
          />
        </div>
      </GymSheetModal>

      <BodyCheckinDialog
        open={quickCheckinOpen}
        date={selectedDate}
        profile={snapshot.profile}
        existing={quickCheckinExisting}
        onSave={async (input) => {
          await rpcClient.upsertBodyMetrics(input)
          setExternalChangeTick((t) => t + 1)
          await reloadSnapshot()
        }}
        onDelete={async (date) => {
          await rpcClient.deleteBodyMetrics(date)
          setExternalChangeTick((t) => t + 1)
          await reloadSnapshot()
        }}
        onClose={() => setQuickCheckinOpen(false)}
      />

      <ProfileDialog
        open={profileOpen}
        profile={snapshot.profile}
        onSave={async (input) => {
          await rpcClient.updateProfile(input)
          await reloadSnapshot()
        }}
        onClose={() => setProfileOpen(false)}
      />
    </div>
  )
}
