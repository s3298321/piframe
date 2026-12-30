import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { Badge, Banner, Button, LoadingState, type BadgeTone } from '@piframe/ui/react'
import { OBJECTIVE_LABELS } from '../../shared/exercise-catalog'
import { formatLocalDate, shiftCalendarDate } from '../../shared/gym-calc'
import type {
  Exercise,
  GymProfile,
  MeasurementKey,
  ProgressSummary,
  WeightRateStatus
} from '../../shared/types'
import type { GymRpcClient } from '../rpc-client'
import { TrendLineChart, VolumeBarChart, type ChartPoint } from './SvgCharts'

type Timeframe = '30d' | '90d' | '180d' | 'all'

const MEASUREMENT_LABELS: Record<MeasurementKey, string> = {
  neck: 'Neck',
  shoulders: 'Shoulders',
  chest: 'Chest',
  waist: 'Waist',
  hips: 'Hips',
  leftArm: 'Left Arm',
  rightArm: 'Right Arm',
  leftThigh: 'Left Thigh',
  rightThigh: 'Right Thigh',
  leftCalf: 'Left Calf',
  rightCalf: 'Right Calf'
}

const RATE_STATUS_META: Record<WeightRateStatus, { label: string; tone: BadgeTone }> = {
  on_track: { label: 'On Track', tone: 'ok' },
  above_target: { label: 'Above Target', tone: 'warn' },
  below_target: { label: 'Below Target', tone: 'warn' },
  no_target: { label: 'No Rate Target', tone: 'neutral' }
}

export interface ProgressViewProps {
  isActive: boolean
  profile: GymProfile
  exercises: readonly Exercise[]
  selectedDate: string
  externalChangeTick: number
  rpcClient: GymRpcClient
  onOpenExercise: (exerciseId: string) => void
  onOpenCheckin: () => void
  onOpenProfile: () => void
}

export function ProgressView({
  isActive,
  profile,
  exercises,
  selectedDate,
  externalChangeTick,
  rpcClient,
  onOpenExercise,
  onOpenCheckin,
  onOpenProfile
}: ProgressViewProps): JSX.Element {
  const loadSeqRef = useRef(0)
  const [referenceDate, setReferenceDate] = useState<string>(selectedDate)
  const [timeframe, setTimeframe] = useState<Timeframe>('30d')
  const [showAllPRs, setShowAllPRs] = useState(false)
  const [summary, setSummary] = useState<ProgressSummary | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const exerciseMap = useMemo(() => new Map(exercises.map((e) => [e.id, e])), [exercises])

  useEffect(() => {
    setReferenceDate(selectedDate)
  }, [selectedDate])

  useEffect(() => {
    if (!isActive) return
    const seq = ++loadSeqRef.current
    setLoading(true)
    void rpcClient
      .getProgressSummary(referenceDate)
      .then((res) => {
        if (seq !== loadSeqRef.current) return
        setSummary(res)
        setError(null)
        setLoading(false)
      })
      .catch((err) => {
        if (seq !== loadSeqRef.current) return
        setError(err instanceof Error ? err.message : String(err))
        setLoading(false)
      })
  }, [isActive, referenceDate, externalChangeTick, rpcClient])

  const filteredWeightPoints = useMemo(() => {
    if (!summary) return []
    const pts = summary.bodyWeightTrend.points
    if (timeframe === 'all' || pts.length === 0) return pts
    const days = timeframe === '30d' ? 30 : timeframe === '90d' ? 90 : 180
    const cutoff = shiftCalendarDate(pts[pts.length - 1].date, -days)
    return pts.filter((p) => p.date >= cutoff)
  }, [summary, timeframe])

  const avgSeries: ChartPoint[] = useMemo(
    () =>
      filteredWeightPoints.map((p) => ({
        date: p.date,
        value: p.rolling7dAvg,
        detail: `scale ${p.weight} ${summary?.weightUnit ?? profile.weightUnit}`
      })),
    [filteredWeightPoints, summary?.weightUnit, profile.weightUnit]
  )

  const rawSeries: ChartPoint[] = useMemo(
    () =>
      filteredWeightPoints.map((p) => ({
        date: p.date,
        value: p.weight
      })),
    [filteredWeightPoints]
  )

  if (loading && !summary) {
    return (
      <div className="gym-progress-scroll">
        <LoadingState label="Loading progress analytics..." />
      </div>
    )
  }

  if (!summary) {
    return (
      <div className="gym-progress-scroll">
        {error ? <Banner tone="err">{error}</Banner> : <div className="gym-muted-empty">No analytics yet.</div>}
      </div>
    )
  }

  const bw = summary.bodyWeightTrend
  const rateMeta = RATE_STATUS_META[bw.status]
  const todayIso = formatLocalDate()

  return (
    <div className="gym-progress-scroll">
      {error && <Banner tone="err">{error}</Banner>}

      {/* Goal & KPI Row */}
      <div className="gym-kpi-grid">
        <div className="gym-surface-card">
          <div className="gym-section-row">
            <span className="gym-stat-label">Objective</span>
            <Button variant="ghost" size="sm" onClick={onOpenProfile}>
              Edit
            </Button>
          </div>
          <span className="gym-kpi-value">{OBJECTIVE_LABELS[summary.objective]}</span>
          {bw.targetBodyWeight != null && (
            <span className="gym-muted">
              Target: {bw.targetBodyWeight} {summary.weightUnit}
            </span>
          )}
        </div>

        <div className="gym-surface-card">
          <span className="gym-stat-label">Body Weight (7d Avg)</span>
          <span className="gym-kpi-value">
            {bw.latestWeight != null ? `${bw.latestWeight} ${bw.unit}` : '—'}
          </span>
          <span className="gym-muted">
            {bw.latest7dAvg != null ? `7d avg: ${bw.latest7dAvg} ${bw.unit}` : 'Log daily weigh-ins'}
          </span>
        </div>

        <div className="gym-surface-card">
          <div className="gym-section-row">
            <span className="gym-stat-label">Weekly Rate</span>
            <Badge tone={rateMeta.tone}>{rateMeta.label}</Badge>
          </div>
          <span className="gym-kpi-value">
            {bw.weeklyRate != null
              ? `${bw.weeklyRate >= 0 ? '+' : ''}${bw.weeklyRate} ${bw.unit}/wk`
              : '—'}
          </span>
          <span className="gym-muted">
            {bw.targetWeeklyWeightChange != null
              ? `Target: ${bw.targetWeeklyWeightChange >= 0 ? '+' : ''}${bw.targetWeeklyWeightChange} ${bw.unit}/wk`
              : 'No target rate set'}
          </span>
        </div>

        <div className="gym-surface-card">
          <span className="gym-stat-label">This Week</span>
          <span className="gym-kpi-value">
            {summary.sessionsCompletedThisWeek} / {summary.weeklySessionsTarget} sessions
          </span>
          <span className="gym-muted">
            {summary.activeProgram
              ? `${summary.activeProgram.name}${summary.activeProgram.currentWeek ? ` · Wk ${summary.activeProgram.currentWeek}/${summary.activeProgram.weeksCount}` : ''}`
              : 'No active program'}
          </span>
        </div>
      </div>

      {/* Body Weight & Rolling Trend Chart */}
      <div className="gym-surface-card">
        <div className="gym-section-row">
          <span className="gym-section-label">Body Weight &amp; 7-Day Rolling Trend</span>
          <div className="gym-detail-actions">
            {(['30d', '90d', '180d', 'all'] as const).map((tf) => (
              <Button
                key={tf}
                variant={timeframe === tf ? 'secondary' : 'ghost'}
                size="sm"
                onClick={() => setTimeframe(tf)}
              >
                {tf === 'all' ? 'All' : tf}
              </Button>
            ))}
          </div>
        </div>
        <TrendLineChart
          primarySeries={avgSeries}
          secondarySeries={rawSeries}
          referenceLine={
            bw.targetBodyWeight != null
              ? { value: bw.targetBodyWeight, label: `Target ${bw.targetBodyWeight} ${bw.unit}` }
              : null
          }
          unit={bw.unit}
          yLabel="7-day rolling average"
          emptyLabel="Log body weight check-ins to track your 7-day rolling trend."
        />
      </div>

      <div className="gym-analytics-grid">
        {/* Weekly Effective Muscle Volume */}
        <div className="gym-surface-card">
          <div className="gym-section-row">
            <div>
              <span className="gym-section-label">Weekly Effective Muscle Volume</span>
              <div className="gym-muted">
                {summary.weekStart} – {summary.weekEnd} (1.0× primary, 0.5× secondary)
              </div>
            </div>
            <div className="gym-detail-actions">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setReferenceDate((d) => shiftCalendarDate(d, -7))}
              >
                Prev Week
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setReferenceDate(todayIso)}
              >
                This Week
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setReferenceDate((d) => shiftCalendarDate(d, 7))}
              >
                Next Week
              </Button>
            </div>
          </div>
          <VolumeBarChart items={summary.weeklyVolume} />
        </div>

        {/* Measurements & PRs Column */}
        <div className="gym-program-detail">
          <div className="gym-surface-card">
            <div className="gym-section-row">
              <span className="gym-section-label">Body Measurements ({summary.lengthUnit})</span>
              <Button variant="ghost" size="sm" icon="plus" onClick={onOpenCheckin}>
                Log Measurements
              </Button>
            </div>
            {summary.measurementDeltas.length === 0 ? (
              <span className="gym-muted">
                No circumference measurements logged yet. Record chest, waist, arms, or thighs to
                track lean mass vs. fat gain.
              </span>
            ) : (
              <table className="gym-sets-table">
                <thead>
                  <tr>
                    <th>Site</th>
                    <th>Latest</th>
                    <th>Change</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.measurementDeltas.map((m) => (
                    <tr key={m.key}>
                      <td>{MEASUREMENT_LABELS[m.key]}</td>
                      <td>
                        {m.latestValue} {m.unit}
                      </td>
                      <td>
                        {m.delta != null ? (
                          <Badge tone={m.delta > 0 ? 'accent' : 'neutral'}>
                            {m.delta >= 0 ? '+' : ''}
                            {m.delta} {m.unit}
                          </Badge>
                        ) : (
                          <span className="gym-muted">Baseline</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {summary.recentPRs.length > 0 && (
            <div className="gym-surface-card">
              <span className="gym-section-label">Recent PRs (Last 30 Days)</span>
              <table className="gym-sets-table">
                <thead>
                  <tr>
                    <th>Exercise</th>
                    <th>PR</th>
                    <th>Date</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.recentPRs.slice(0, 6).map((r) => (
                    <tr key={`${r.exerciseId}-${r.kind}-${r.date}`}>
                      <td>
                        <button
                          type="button"
                          className="gym-exercise-link"
                          onClick={() => onOpenExercise(r.exerciseId)}
                        >
                          {r.exerciseName}
                        </button>
                      </td>
                      <td>
                        {r.value} {r.unit} ({r.detail})
                      </td>
                      <td className="gym-muted">{r.date}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="gym-surface-card">
            <div className="gym-section-row">
              <span className="gym-section-label">Personal Records &amp; Top Lifts</span>
              {summary.allPRs.length > 12 && (
                <Button variant="ghost" size="sm" onClick={() => setShowAllPRs((v) => !v)}>
                  {showAllPRs ? 'Show Top 12' : `Show All (${summary.allPRs.length})`}
                </Button>
              )}
            </div>
            {summary.allPRs.length === 0 ? (
              <span className="gym-muted">Complete workouts to populate your PR leaderboard.</span>
            ) : (
              <table className="gym-sets-table">
                <thead>
                  <tr>
                    <th>Exercise</th>
                    <th>Best e1RM / Hold</th>
                    <th>Date</th>
                  </tr>
                </thead>
                <tbody>
                  {[...summary.allPRs]
                    .sort((a, b) =>
                      (b.lastPerformedDate ?? '').localeCompare(a.lastPerformedDate ?? '') ||
                      a.exerciseName.localeCompare(b.exerciseName)
                    )
                    .slice(0, showAllPRs ? undefined : 12)
                    .map((pr) => {
                      const exMeta = exerciseMap.get(pr.exerciseId)
                      return (
                        <tr key={pr.exerciseId}>
                          <td>
                            <button
                              type="button"
                              className="gym-exercise-link"
                              onClick={() => onOpenExercise(pr.exerciseId)}
                            >
                              {pr.exerciseName}
                            </button>
                          </td>
                          <td>
                            {pr.bestE1RM
                              ? `${pr.bestE1RM.value} ${pr.bestE1RM.unit} (${exMeta?.perHand ? `2 × ${pr.bestE1RM.weight}` : pr.bestE1RM.weight}×${pr.bestE1RM.reps})`
                              : pr.bestDurationSec
                                ? `${pr.bestDurationSec.value}s`
                                : '—'}
                          </td>
                          <td className="gym-muted">
                            {pr.bestE1RM?.date ??
                              pr.bestDurationSec?.date ??
                              pr.lastPerformedDate ??
                              '—'}
                          </td>
                        </tr>
                      )
                    })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
