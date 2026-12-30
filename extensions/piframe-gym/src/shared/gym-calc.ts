/**
 * Pure, deterministic strength-training and progress-snapshot calculations
 * for `piframe-gym`.
 */

import { MEASUREMENT_LABELS } from './exercise-catalog'
import {
  MEASUREMENT_KEYS,
  type Exercise,
  type ExercisePRRecord,
  type ExercisePRSummary,
  type GymSettings,
  type LengthUnit,
  type ProgressSnapshot,
  type SnapshotMetricOption,
  type SnapshotMetricSeriesPoint,
  type WeightUnit,
  type WorkoutSession,
  type WorkoutSessionStats,
  type WorkoutSet
} from './types'

export const LB_PER_KG = 2.20462262185
export const CM_PER_IN = 2.54

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const DATETIME_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?$/

export function round1(n: number): number {
  return Math.round(n * 10) / 10
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100
}

export function convertWeight(value: number, from: WeightUnit, to: WeightUnit): number {
  if (!Number.isFinite(value)) return 0
  if (from === to) return value
  return from === 'kg' ? round2(value * LB_PER_KG) : round2(value / LB_PER_KG)
}

export function convertLength(value: number, from: LengthUnit, to: LengthUnit): number {
  if (!Number.isFinite(value)) return 0
  if (from === to) return value
  return from === 'cm' ? round2(value / CM_PER_IN) : round2(value * CM_PER_IN)
}

export function formatLocalDate(date: Date = new Date()): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function formatLocalDateTime(date: Date = new Date()): string {
  const d = formatLocalDate(date)
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${d}T${hh}:${mm}`
}

export function isValidCalendarDate(iso: string): boolean {
  const match = DATE_RE.exec(iso)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const dt = new Date(Date.UTC(year, month - 1, day))
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  )
}

export function isValidRecordedAt(iso: string): boolean {
  if (typeof iso !== 'string') return false
  const trimmed = iso.trim()
  if (isValidCalendarDate(trimmed)) return true
  const match = DATETIME_RE.exec(trimmed)
  if (!match) return false
  if (!isValidCalendarDate(match[1])) return false
  const [hh, mm] = match[2].split(':').map(Number)
  return hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59
}

export function extractDateFromRecordedAt(recordedAt: string): string {
  return recordedAt.slice(0, 10)
}

export function shiftCalendarDate(iso: string, deltaDays: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays))
  const ny = dt.getUTCFullYear()
  const nm = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const nd = String(dt.getUTCDate()).padStart(2, '0')
  return `${ny}-${nm}-${nd}`
}

export function daysBetween(startIso: string, endIso: string): number {
  const [sy, sm, sd] = startIso.split('-').map(Number)
  const [ey, em, ed] = endIso.split('-').map(Number)
  return Math.round((Date.UTC(ey, em - 1, ed) - Date.UTC(sy, sm - 1, sd)) / 86_400_000)
}

export function getWeekdayUtc(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

export function slugify(input: string): string {
  const cleaned = input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned.length > 0 ? cleaned.slice(0, 64) : 'item'
}

export function findNearestBodyWeight(
  snapshots: readonly ProgressSnapshot[],
  date: string,
  targetUnit: WeightUnit
): number | null {
  const weighIns = snapshots
    .filter((s) => typeof s.weight === 'number' && Number.isFinite(s.weight) && s.weight > 0)
    .sort((a, b) => a.recordedAt.localeCompare(b.recordedAt))
  if (weighIns.length === 0) return null

  let candidate: ProgressSnapshot | null = null
  for (const snap of weighIns) {
    if (extractDateFromRecordedAt(snap.recordedAt) <= date) {
      candidate = snap
    } else {
      break
    }
  }
  if (!candidate) candidate = weighIns[0]
  return convertWeight(candidate.weight!, candidate.weightUnit ?? targetUnit, targetUnit)
}

export function computeEffectiveLoad(
  set: Pick<WorkoutSet, 'weight'>,
  exercise: Pick<Exercise, 'loadMode' | 'perHand'> | null | undefined,
  sessionUnit: WeightUnit,
  targetUnit: WeightUnit,
  nearestBodyWeightInTargetUnit: number | null
): number {
  const rawWeight = Math.max(0, convertWeight(set.weight, sessionUnit, targetUnit))
  const loadMode = exercise?.loadMode ?? 'external'
  if (loadMode === 'timed') return round2(rawWeight)
  if (loadMode === 'bodyweight') {
    const bw =
      nearestBodyWeightInTargetUnit !== null && nearestBodyWeightInTargetUnit > 0
        ? nearestBodyWeightInTargetUnit
        : 0
    return round2(bw + rawWeight)
  }
  if (loadMode === 'assisted') {
    if (nearestBodyWeightInTargetUnit === null || nearestBodyWeightInTargetUnit <= 0) return 0
    return round2(Math.max(0, nearestBodyWeightInTargetUnit - rawWeight))
  }
  return round2(exercise?.perHand ? rawWeight * 2 : rawWeight)
}

export function computeE1RM(effectiveLoad: number, reps: number): number | null {
  if (!Number.isFinite(effectiveLoad) || effectiveLoad <= 0) return null
  if (!Number.isFinite(reps) || reps < 1 || reps > 15) return null
  if (reps === 1) return round1(effectiveLoad)
  return round1(effectiveLoad * (1 + reps / 30))
}

export function computeSetTonnage(
  set: Pick<WorkoutSet, 'weight' | 'reps' | 'type' | 'completed'>,
  exercise: Pick<Exercise, 'loadMode' | 'perHand'> | null | undefined,
  sessionUnit: WeightUnit,
  targetUnit: WeightUnit,
  nearestBodyWeightInTargetUnit: number | null
): number {
  if (!set.completed || set.type === 'warmup') return 0
  if ((exercise?.loadMode ?? 'external') === 'timed') return 0
  if (!Number.isFinite(set.reps) || set.reps <= 0) return 0
  const load = computeEffectiveLoad(
    set,
    exercise,
    sessionUnit,
    targetUnit,
    nearestBodyWeightInTargetUnit
  )
  return round1(load * set.reps)
}

export function computeSessionStats(
  session: WorkoutSession,
  exerciseMap: ReadonlyMap<string, Exercise>,
  targetUnit: WeightUnit,
  snapshots: readonly ProgressSnapshot[]
): WorkoutSessionStats {
  const nearestBw = findNearestBodyWeight(snapshots, session.date, targetUnit)
  let totalSets = 0
  let completedSets = 0
  let workingSets = 0
  let tonnage = 0

  for (const entry of session.exercises) {
    const ex = exerciseMap.get(entry.exerciseId)
    for (const set of entry.sets) {
      totalSets += 1
      if (set.completed) completedSets += 1
      if (set.completed && set.type !== 'warmup') {
        workingSets += 1
        tonnage += computeSetTonnage(set, ex, session.weightUnit, targetUnit, nearestBw)
      }
    }
  }

  return {
    totalSets,
    completedSets,
    workingSets,
    tonnage: round1(tonnage),
    tonnageUnit: targetUnit,
    prCount: 0
  }
}

export function computeExercisePRs(
  exerciseId: string,
  allCompletedSessions: readonly WorkoutSession[],
  exerciseMap: ReadonlyMap<string, Exercise>,
  targetUnit: WeightUnit,
  snapshots: readonly ProgressSnapshot[]
): ExercisePRSummary {
  const ex = exerciseMap.get(exerciseId)
  let exerciseName = ex?.name ?? exerciseId
  let bestE1RM: ExercisePRRecord | null = null
  let bestWeight: ExercisePRRecord | null = null
  let bestSetVolume: ExercisePRRecord | null = null
  let bestDurationSec: ExercisePRRecord | null = null
  let totalCompletedSessions = 0
  let lastPerformedDate: string | null = null

  const sorted = [...allCompletedSessions]
    .filter((s) => s.status === 'completed')
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt))

  for (const session of sorted) {
    const matchingEntries = session.exercises.filter((e) => e.exerciseId === exerciseId)
    if (matchingEntries.length === 0) continue

    const nearestBw = findNearestBodyWeight(snapshots, session.date, targetUnit)
    let sessionHadCompletedSet = false

    for (const entry of matchingEntries) {
      if (!ex && entry.exerciseNameSnapshot) {
        exerciseName = entry.exerciseNameSnapshot
      }
      for (const set of entry.sets) {
        if (!set.completed) continue
        if (set.type !== 'working' && set.type !== 'failure') continue
        sessionHadCompletedSet = true

        const loadMode = ex?.loadMode ?? 'external'
        if (loadMode === 'timed') {
          const dur = set.durationSec ?? 0
          if (dur > 0 && (!bestDurationSec || dur > bestDurationSec.value)) {
            bestDurationSec = {
              value: dur,
              unit: 'sec',
              date: session.date,
              sessionId: session.id,
              weight: round2(convertWeight(set.weight, session.weightUnit, targetUnit)),
              reps: 0,
              durationSec: dur
            }
          }
          continue
        }

        const effectiveLoad = computeEffectiveLoad(
          set,
          ex,
          session.weightUnit,
          targetUnit,
          nearestBw
        )
        const displayWeight = round2(convertWeight(set.weight, session.weightUnit, targetUnit))

        const e1rm = computeE1RM(effectiveLoad, set.reps)
        if (e1rm !== null && (!bestE1RM || e1rm > bestE1RM.value)) {
          bestE1RM = {
            value: e1rm,
            unit: targetUnit,
            date: session.date,
            sessionId: session.id,
            weight: displayWeight,
            reps: set.reps
          }
        }

        if (set.reps >= 1 && effectiveLoad > 0) {
          const weightScore = loadMode === 'assisted' ? effectiveLoad : displayWeight
          if (weightScore > 0 && (!bestWeight || weightScore > bestWeight.value)) {
            bestWeight = {
              value: round2(weightScore),
              unit: targetUnit,
              date: session.date,
              sessionId: session.id,
              weight: displayWeight,
              reps: set.reps
            }
          }

          const vol = round1(effectiveLoad * set.reps)
          if (vol > 0 && (!bestSetVolume || vol > bestSetVolume.value)) {
            bestSetVolume = {
              value: vol,
              unit: targetUnit,
              date: session.date,
              sessionId: session.id,
              weight: displayWeight,
              reps: set.reps
            }
          }
        }
      }
    }

    if (sessionHadCompletedSet) {
      totalCompletedSessions += 1
      if (!lastPerformedDate || session.date > lastPerformedDate) {
        lastPerformedDate = session.date
      }
    }
  }

  return {
    exerciseId,
    exerciseName,
    bestE1RM,
    bestWeight,
    bestSetVolume,
    bestDurationSec,
    totalCompletedSessions,
    lastPerformedDate
  }
}

export function computeAllExercisePRs(
  allCompletedSessions: readonly WorkoutSession[],
  exerciseMap: ReadonlyMap<string, Exercise>,
  targetUnit: WeightUnit,
  snapshots: readonly ProgressSnapshot[]
): ExercisePRSummary[] {
  const ids = new Set<string>()
  for (const session of allCompletedSessions) {
    if (session.status !== 'completed') continue
    for (const entry of session.exercises) {
      ids.add(entry.exerciseId)
    }
  }
  const summaries: ExercisePRSummary[] = []
  for (const id of ids) {
    const summary = computeExercisePRs(id, allCompletedSessions, exerciseMap, targetUnit, snapshots)
    if (summary.totalCompletedSessions > 0) {
      summaries.push(summary)
    }
  }
  return summaries.sort((a, b) => a.exerciseName.localeCompare(b.exerciseName))
}

export function buildSnapshotMetricOptions(
  snapshots: readonly ProgressSnapshot[],
  settings: GymSettings
): SnapshotMetricOption[] {
  const sorted = [...snapshots].sort((a, b) => a.recordedAt.localeCompare(b.recordedAt))
  const options: SnapshotMetricOption[] = []

  const pushSeries = (
    key: string,
    label: string,
    unit: string,
    points: SnapshotMetricSeriesPoint[]
  ): void => {
    if (points.length === 0) return
    const first = points[0]
    const last = points[points.length - 1]
    options.push({
      key,
      label,
      unit,
      latestValue: last.value,
      delta: points.length >= 2 ? round2(last.value - first.value) : null,
      points
    })
  }

  // Weight
  const weightPoints: SnapshotMetricSeriesPoint[] = []
  for (const snap of sorted) {
    if (typeof snap.weight === 'number' && Number.isFinite(snap.weight) && snap.weight > 0) {
      weightPoints.push({
        snapshotId: snap.id,
        recordedAt: snap.recordedAt,
        date: extractDateFromRecordedAt(snap.recordedAt),
        value: round2(convertWeight(snap.weight, snap.weightUnit ?? settings.weightUnit, settings.weightUnit))
      })
    }
  }
  pushSeries('weight', 'Weight', settings.weightUnit, weightPoints)

  // Body Fat %
  const bfPoints: SnapshotMetricSeriesPoint[] = []
  for (const snap of sorted) {
    if (typeof snap.bodyFatPct === 'number' && Number.isFinite(snap.bodyFatPct) && snap.bodyFatPct > 0) {
      bfPoints.push({
        snapshotId: snap.id,
        recordedAt: snap.recordedAt,
        date: extractDateFromRecordedAt(snap.recordedAt),
        value: round1(snap.bodyFatPct)
      })
    }
  }
  pushSeries('bodyFatPct', 'Body Fat %', '%', bfPoints)

  // Body Measurements / Volumes
  for (const key of MEASUREMENT_KEYS) {
    const pts: SnapshotMetricSeriesPoint[] = []
    for (const snap of sorted) {
      const m = snap.measurements
      const raw = m?.[key]
      if (m && typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
        pts.push({
          snapshotId: snap.id,
          recordedAt: snap.recordedAt,
          date: extractDateFromRecordedAt(snap.recordedAt),
          value: round2(convertLength(raw, m.unit, settings.lengthUnit))
        })
      }
    }
    pushSeries(`meas:${key}`, MEASUREMENT_LABELS[key], settings.lengthUnit, pts)
  }

  // Custom metrics (grouped by normalized label)
  const customMap = new Map<
    string,
    { label: string; unit: string; points: SnapshotMetricSeriesPoint[] }
  >()
  for (const snap of sorted) {
    for (const cm of snap.customMetrics ?? []) {
      const norm = cm.label.trim().toLowerCase()
      if (!norm || !Number.isFinite(cm.value)) continue
      let bucket = customMap.get(norm)
      if (!bucket) {
        bucket = { label: cm.label.trim(), unit: cm.unit.trim(), points: [] }
        customMap.set(norm, bucket)
      }
      bucket.points.push({
        snapshotId: snap.id,
        recordedAt: snap.recordedAt,
        date: extractDateFromRecordedAt(snap.recordedAt),
        value: round2(cm.value)
      })
    }
  }
  for (const [norm, bucket] of customMap) {
    pushSeries(`custom:${norm}`, bucket.label, bucket.unit, bucket.points)
  }

  return options
}
