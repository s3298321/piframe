/**
 * Pure, deterministic strength-training calculations for `piframe-gym`:
 * units, calendar/week boundaries, effective load across all 4 load modes,
 * Epley e1RM, fractional weekly muscle volume, 4 progression engines,
 * dynamic Personal Records, 7-day rolling body weight trend, and measurement deltas.
 */

import {
  MEASUREMENT_KEYS,
  MUSCLE_GROUPS,
  type BodyMetricEntry,
  type BodyWeightPoint,
  type BodyWeightTrendSummary,
  type EquipmentKind,
  type Exercise,
  type ExercisePRRecord,
  type ExercisePRSummary,
  type GymProfile,
  type LengthUnit,
  type MeasurementDeltaItem,
  type MuscleGroup,
  type ProgressionModel,
  type ProgressionSuggestion,
  type SetType,
  type TrainingProgram,
  type VolumeStatus,
  type WeekStartDay,
  type WeeklyMuscleVolumeItem,
  type WeightRateStatus,
  type WeightUnit,
  type WorkoutSession,
  type WorkoutSessionStats,
  type WorkoutSet
} from './types'

export const LB_PER_KG = 2.20462262185
export const CM_PER_IN = 2.54

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

export function round1(n: number): number {
  return Math.round(n * 10) / 10
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100
}

export function roundToStep(value: number, step: number): number {
  if (!Number.isFinite(step) || step <= 0) return round2(value)
  return round2(Math.round(value / step) * step)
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

export function rirToRpe(rir: number): number {
  return round1(Math.max(5, Math.min(10, 10 - rir)))
}

export function rpeToRir(rpe: number): number {
  return round1(Math.max(0, Math.min(5, 10 - rpe)))
}

export function formatLocalDate(date: Date = new Date()): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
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
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() // 0=Sun..6=Sat
}

export function getWeekBounds(
  iso: string,
  weekStartsOn: WeekStartDay = 'monday'
): { start: string; end: string } {
  const dow = getWeekdayUtc(iso)
  const offset = weekStartsOn === 'monday' ? (dow === 0 ? -6 : 1 - dow) : -dow
  const start = shiftCalendarDate(iso, offset)
  const end = shiftCalendarDate(start, 6)
  return { start, end }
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
  metrics: readonly BodyMetricEntry[],
  date: string,
  targetUnit: WeightUnit
): number | null {
  const weighIns = metrics
    .filter((m) => typeof m.bodyWeight === 'number' && Number.isFinite(m.bodyWeight) && m.bodyWeight > 0)
    .sort((a, b) => a.date.localeCompare(b.date))
  if (weighIns.length === 0) return null

  let candidate: BodyMetricEntry | null = null
  for (const entry of weighIns) {
    if (entry.date <= date) {
      candidate = entry
    } else {
      break
    }
  }
  if (!candidate) {
    candidate = weighIns[0]
  }
  return convertWeight(candidate.bodyWeight!, candidate.weightUnit ?? targetUnit, targetUnit)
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
    const bw = nearestBodyWeightInTargetUnit !== null && nearestBodyWeightInTargetUnit > 0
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

export function computeRirAdjustedE1RM(
  effectiveLoad: number,
  reps: number,
  rir: number | null | undefined
): number | null {
  if (!Number.isFinite(effectiveLoad) || effectiveLoad <= 0) return null
  if (!Number.isFinite(reps) || reps < 1) return null
  const reserve = typeof rir === 'number' && Number.isFinite(rir) && rir > 0 ? rir : 0
  const effectiveReps = Math.min(15, reps + reserve)
  if (effectiveReps < 1 || reps > 15) return null
  if (effectiveReps === 1) return round1(effectiveLoad)
  return round1(effectiveLoad * (1 + effectiveReps / 30))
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
  const load = computeEffectiveLoad(set, exercise, sessionUnit, targetUnit, nearestBodyWeightInTargetUnit)
  return round1(load * set.reps)
}

function setVolumeWeight(type: SetType): number {
  if (type === 'working' || type === 'failure') return 1
  if (type === 'drop') return 0.5
  return 0
}

export function computeSessionStats(
  session: WorkoutSession,
  exerciseMap: ReadonlyMap<string, Exercise>,
  targetUnit: WeightUnit,
  metrics: readonly BodyMetricEntry[]
): WorkoutSessionStats {
  const nearestBw = findNearestBodyWeight(metrics, session.date, targetUnit)
  let totalSets = 0
  let completedSets = 0
  let workingSets = 0
  let tonnage = 0
  const muscles = new Set<MuscleGroup>()

  for (const entry of session.exercises) {
    const ex = exerciseMap.get(entry.exerciseId)
    let hasWorkingCompleted = false
    for (const set of entry.sets) {
      totalSets += 1
      if (set.completed) completedSets += 1
      if (set.completed && set.type !== 'warmup') {
        workingSets += 1
        hasWorkingCompleted = true
        tonnage += computeSetTonnage(set, ex, session.weightUnit, targetUnit, nearestBw)
      }
    }
    if (hasWorkingCompleted && ex) {
      for (const m of ex.primaryMuscles) muscles.add(m)
    }
  }

  return {
    totalSets,
    completedSets,
    workingSets,
    tonnage: round1(tonnage),
    tonnageUnit: targetUnit,
    musclesHit: MUSCLE_GROUPS.filter((m) => muscles.has(m)),
    prCount: 0
  }
}

function classifyVolume(sets: number, min: number, max: number): VolumeStatus {
  if (sets < min) return 'under'
  if (sets > max) return 'high'
  return 'optimal'
}

export function computeWeeklyMuscleVolume(
  sessions: readonly WorkoutSession[],
  exerciseMap: ReadonlyMap<string, Exercise>,
  profile: GymProfile,
  referenceDate: string
): WeeklyMuscleVolumeItem[] {
  const { start, end } = getWeekBounds(referenceDate, profile.weekStartsOn)
  const direct = new Map<MuscleGroup, number>()
  const indirect = new Map<MuscleGroup, number>()
  for (const m of MUSCLE_GROUPS) {
    direct.set(m, 0)
    indirect.set(m, 0)
  }

  for (const session of sessions) {
    if (session.status !== 'completed') continue
    if (session.date < start || session.date > end) continue

    for (const entry of session.exercises) {
      const ex = exerciseMap.get(entry.exerciseId)
      if (!ex) continue
      let weightedSets = 0
      for (const set of entry.sets) {
        if (!set.completed) continue
        weightedSets += setVolumeWeight(set.type)
      }
      if (weightedSets <= 0) continue

      for (const m of ex.primaryMuscles) {
        direct.set(m, (direct.get(m) ?? 0) + weightedSets)
      }
      for (const m of ex.secondaryMuscles) {
        indirect.set(m, (indirect.get(m) ?? 0) + weightedSets * 0.5)
      }
    }
  }

  return MUSCLE_GROUPS.map((muscle) => {
    const directSets = round2(direct.get(muscle) ?? 0)
    const indirectSets = round2(indirect.get(muscle) ?? 0)
    const sets = round2(directSets + indirectSets)
    const range = profile.volumeLandmarks[muscle] ?? { min: 6, max: 14 }
    return {
      muscle,
      sets,
      directSets,
      indirectSets,
      targetMin: range.min,
      targetMax: range.max,
      status: classifyVolume(sets, range.min, range.max)
    }
  })
}

export function computeProgramWeeklyVolume(
  program: TrainingProgram,
  exerciseMap: ReadonlyMap<string, Exercise>,
  profile: GymProfile
): WeeklyMuscleVolumeItem[] {
  const direct = new Map<MuscleGroup, number>()
  const indirect = new Map<MuscleGroup, number>()
  for (const m of MUSCLE_GROUPS) {
    direct.set(m, 0)
    indirect.set(m, 0)
  }

  for (const day of program.days) {
    for (const slot of day.exercises) {
      const ex = exerciseMap.get(slot.exerciseId)
      if (!ex) continue
      const targetSets = Math.max(0, slot.targetSets)
      for (const m of ex.primaryMuscles) {
        direct.set(m, (direct.get(m) ?? 0) + targetSets)
      }
      for (const m of ex.secondaryMuscles) {
        indirect.set(m, (indirect.get(m) ?? 0) + targetSets * 0.5)
      }
    }
  }

  return MUSCLE_GROUPS.map((muscle) => {
    const directSets = round2(direct.get(muscle) ?? 0)
    const indirectSets = round2(indirect.get(muscle) ?? 0)
    const sets = round2(directSets + indirectSets)
    const range = profile.volumeLandmarks[muscle] ?? { min: 6, max: 14 }
    return {
      muscle,
      sets,
      directSets,
      indirectSets,
      targetMin: range.min,
      targetMax: range.max,
      status: classifyVolume(sets, range.min, range.max)
    }
  })
}

export function computeExercisePRs(
  exerciseId: string,
  allCompletedSessions: readonly WorkoutSession[],
  exerciseMap: ReadonlyMap<string, Exercise>,
  targetUnit: WeightUnit,
  metrics: readonly BodyMetricEntry[]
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

    const nearestBw = findNearestBodyWeight(metrics, session.date, targetUnit)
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
  metrics: readonly BodyMetricEntry[]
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
    const summary = computeExercisePRs(id, allCompletedSessions, exerciseMap, targetUnit, metrics)
    if (summary.totalCompletedSessions > 0) {
      summaries.push(summary)
    }
  }
  return summaries.sort((a, b) => a.exerciseName.localeCompare(b.exerciseName))
}

function getEquipmentIncrement(equipment: EquipmentKind, profile: GymProfile): number {
  const inc = profile.defaultLoadIncrements
  if (equipment === 'barbell' || equipment === 'ez_bar' || equipment === 'smith_machine') {
    return inc.barbell
  }
  if (equipment === 'dumbbell' || equipment === 'kettlebell') return inc.dumbbell
  if (equipment === 'machine') return inc.machine
  if (equipment === 'cable') return inc.cable
  return inc.other
}

export interface ComputeProgressionParams {
  exercise: Exercise | null | undefined
  previousSets: readonly WorkoutSet[] | null
  previousUnit: WeightUnit | null
  targetUnit: WeightUnit
  repRangeMin?: number
  repRangeMax?: number
  targetRir?: number | null
  progressionModel?: ProgressionModel
  slotIncrement?: number
  slotIncrementUnit?: WeightUnit
  isDeload?: boolean
  profile: GymProfile
}

export function computeProgressionSuggestion(
  params: ComputeProgressionParams
): ProgressionSuggestion {
  const {
    exercise,
    previousSets,
    previousUnit,
    targetUnit,
    repRangeMin = 8,
    repRangeMax = 12,
    targetRir = 2,
    progressionModel = 'double_progression',
    slotIncrement,
    slotIncrementUnit,
    isDeload = false,
    profile
  } = params

  const workingPrev = (previousSets ?? []).filter(
    (s) => s.completed && (s.type === 'working' || s.type === 'failure')
  )

  if (workingPrev.length === 0) {
    const rirLabel = targetRir !== null && targetRir !== undefined ? `${targetRir} RIR` : '2 RIR'
    return {
      action: 'baseline',
      suggestedWeight: null,
      suggestedReps: repRangeMin,
      unit: targetUnit,
      summary: `Start conservative at ${rirLabel} to establish baseline`
    }
  }

  const fromUnit = previousUnit ?? targetUnit
  const convertedWeights = workingPrev.map((s) => convertWeight(s.weight, fromUnit, targetUnit))
  const loadMode = exercise?.loadMode ?? 'external'
  const topWeight =
    loadMode === 'assisted'
      ? round2(Math.min(...convertedWeights))
      : round2(Math.max(...convertedWeights))
  const lastWeight = round2(convertedWeights[convertedWeights.length - 1])

  // Resolve load increment in targetUnit
  let rawIncrement: number
  let incUnit: WeightUnit
  if (typeof slotIncrement === 'number' && slotIncrement > 0) {
    rawIncrement = slotIncrement
    incUnit = slotIncrementUnit ?? profile.weightUnit
  } else if (typeof exercise?.defaultIncrement === 'number' && exercise.defaultIncrement > 0) {
    rawIncrement = exercise.defaultIncrement
    incUnit = exercise.incrementUnit ?? profile.weightUnit
  } else {
    rawIncrement = getEquipmentIncrement(exercise?.equipment ?? 'other', profile)
    incUnit = profile.weightUnit
  }
  const increment = Math.max(0.5, roundToStep(convertWeight(rawIncrement, incUnit, targetUnit), 0.5))

  if (isDeload) {
    if (loadMode === 'timed') {
      const prevDur = Math.max(...workingPrev.map((s) => s.durationSec ?? 0))
      const deloadDur = Math.max(10, Math.round(prevDur * 0.7))
      return {
        action: 'deload',
        suggestedWeight: lastWeight,
        suggestedReps: deloadDur,
        unit: targetUnit,
        summary: `Deload: ~60% sets, ${deloadDur}s holds at 3–4 RIR`
      }
    }
    const deloadWeight =
      loadMode === 'assisted'
        ? roundToStep(topWeight + Math.max(increment * 2, topWeight * 0.25), 0.5)
        : roundToStep(topWeight * 0.85, increment > 0 ? Math.min(increment, 2.5) : 0.5)
    return {
      action: 'deload',
      suggestedWeight: deloadWeight,
      suggestedReps: repRangeMin,
      unit: targetUnit,
      summary:
        loadMode === 'assisted'
          ? `Deload: increase assistance to ${deloadWeight} ${targetUnit} for ~60% sets at 3–4 RIR`
          : `Deload: ~85% load (${deloadWeight} ${targetUnit}) for ~60% sets at 3–4 RIR`
    }
  }

  if (progressionModel === 'custom') {
    const repList = workingPrev
      .map((s) => (loadMode === 'timed' ? `${s.durationSec ?? 0}s` : String(s.reps)))
      .join(', ')
    return {
      action: 'custom',
      suggestedWeight: topWeight,
      suggestedReps: loadMode === 'timed' ? (workingPrev[0].durationSec ?? repRangeMin) : workingPrev[0].reps,
      unit: targetUnit,
      summary: `Prev: ${topWeight} ${targetUnit} × ${repList}`
    }
  }

  if (loadMode === 'timed') {
    const durations = workingPrev.map((s) => s.durationSec ?? 0)
    const minDur = Math.min(...durations)
    const allHitMax = durations.every((d) => d >= repRangeMax)
    if (allHitMax) {
      const nextWeight = round2(topWeight + increment)
      return {
        action: 'increase_load',
        suggestedWeight: nextWeight,
        suggestedReps: repRangeMin,
        unit: targetUnit,
        summary: `Hit ${repRangeMax}s ceiling → try +${increment} ${targetUnit} (${nextWeight} ${targetUnit}) for ${repRangeMin}s`
      }
    }
    const nextDur = Math.min(repRangeMax, minDur + 5)
    return {
      action: 'increase_reps',
      suggestedWeight: topWeight,
      suggestedReps: nextDur,
      unit: targetUnit,
      summary: `Hold ${topWeight} ${targetUnit} → aim for ${nextDur}s`
    }
  }

  const reps = workingPrev.map((s) => s.reps)
  const avgReps = reps.reduce((acc, r) => acc + r, 0) / reps.length
  const minReps = Math.min(...reps)
  const loggedRirs = workingPrev
    .map((s) => s.rir)
    .filter((r): r is number => typeof r === 'number' && Number.isFinite(r))
  const avgRir = loggedRirs.length > 0
    ? loggedRirs.reduce((acc, r) => acc + r, 0) / loggedRirs.length
    : null
  const rirOk =
    avgRir === null || targetRir === null || targetRir === undefined
      ? true
      : avgRir >= targetRir - 0.5

  const nextLoadUp =
    loadMode === 'assisted'
      ? Math.max(0, round2(topWeight - increment))
      : round2(topWeight + increment)
  const loadDeltaText =
    loadMode === 'assisted'
      ? `-${increment} ${targetUnit} assistance (${nextLoadUp} ${targetUnit})`
      : `+${increment} ${targetUnit} (${nextLoadUp} ${targetUnit})`

  if (progressionModel === 'linear_load') {
    const allHitMin = reps.every((r) => r >= repRangeMin)
    if (allHitMin && rirOk) {
      return {
        action: 'increase_load',
        suggestedWeight: nextLoadUp,
        suggestedReps: repRangeMin,
        unit: targetUnit,
        summary: `Hit ${repRangeMin}+ reps → try ${loadDeltaText} × ${repRangeMin}`
      }
    }
    return {
      action: 'hold',
      suggestedWeight: topWeight,
      suggestedReps: repRangeMin,
      unit: targetUnit,
      summary: `Hold ${topWeight} ${targetUnit} until all sets hit ${repRangeMin} reps`
    }
  }

  if (progressionModel === 'rpe_based' && avgRir !== null && targetRir !== null && targetRir !== undefined) {
    if (avgRir >= targetRir + 1) {
      return {
        action: 'increase_load',
        suggestedWeight: nextLoadUp,
        suggestedReps: repRangeMin,
        unit: targetUnit,
        summary: `Avg ${round1(avgRir)} RIR (easier than ${targetRir} target) → try ${loadDeltaText}`
      }
    }
    if (avgRir <= targetRir - 1) {
      const dropLoad = avgRir <= targetRir - 2
      const nextWeight = dropLoad
        ? loadMode === 'assisted'
          ? round2(topWeight + increment)
          : Math.max(0, round2(topWeight - increment))
        : topWeight
      return {
        action: 'hold',
        suggestedWeight: nextWeight,
        suggestedReps: repRangeMin,
        unit: targetUnit,
        summary: dropLoad
          ? `Avg ${round1(avgRir)} RIR (too heavy vs ${targetRir}) → reduce to ${nextWeight} ${targetUnit}`
          : `Avg ${round1(avgRir)} RIR (harder than ${targetRir} target) → hold ${topWeight} ${targetUnit}`
      }
    }
    return {
      action: 'increase_reps',
      suggestedWeight: topWeight,
      suggestedReps: Math.min(repRangeMax, minReps + 1),
      unit: targetUnit,
      summary: `On target (${round1(avgRir)} RIR) → keep ${topWeight} ${targetUnit}, aim +1 rep`
    }
  }

  // Default / double_progression (also fallback for rpe_based when no RIR logged)
  const allHitMax = reps.every((r) => r >= repRangeMax)
  if (allHitMax && rirOk) {
    return {
      action: 'increase_load',
      suggestedWeight: nextLoadUp,
      suggestedReps: repRangeMin,
      unit: targetUnit,
      summary: `Hit ${repRangeMax} rep ceiling → try ${loadDeltaText} × ${repRangeMin}+`
    }
  }

  if (avgReps >= repRangeMin) {
    const targetNextReps = Math.min(repRangeMax, minReps + 1)
    return {
      action: 'increase_reps',
      suggestedWeight: topWeight,
      suggestedReps: targetNextReps,
      unit: targetUnit,
      summary: `Keep ${topWeight} ${targetUnit} → aim for ${targetNextReps} reps on lower sets`
    }
  }

  return {
    action: 'hold',
    suggestedWeight: topWeight,
    suggestedReps: repRangeMin,
    unit: targetUnit,
    summary: `Consolidate ${topWeight} ${targetUnit} until hitting ${repRangeMin} reps cleanly`
  }
}

export function computeBodyWeightTrend(
  metrics: readonly BodyMetricEntry[],
  profile: GymProfile
): BodyWeightTrendSummary {
  const unit = profile.weightUnit
  const weighIns = metrics
    .filter((m) => typeof m.bodyWeight === 'number' && Number.isFinite(m.bodyWeight) && m.bodyWeight > 0)
    .map((m) => ({
      date: m.date,
      weight: round2(convertWeight(m.bodyWeight!, m.weightUnit ?? unit, unit))
    }))
    .sort((a, b) => a.date.localeCompare(b.date))

  if (weighIns.length === 0) {
    return {
      unit,
      latestWeight: null,
      latestDate: null,
      latest7dAvg: null,
      weeklyRate: null,
      targetBodyWeight: profile.targetBodyWeight,
      targetWeeklyWeightChange: profile.targetWeeklyWeightChange,
      status: 'no_target',
      points: []
    }
  }

  const points: BodyWeightPoint[] = weighIns.map((pt, idx) => {
    const windowStart = shiftCalendarDate(pt.date, -6)
    let sum = 0
    let count = 0
    for (let j = idx; j >= 0; j -= 1) {
      if (weighIns[j].date < windowStart) break
      sum += weighIns[j].weight
      count += 1
    }
    return {
      date: pt.date,
      weight: pt.weight,
      rolling7dAvg: round2(sum / Math.max(1, count))
    }
  })

  const latest = points[points.length - 1]

  // Compute weekly rate over the last 28 days via ordinary least squares on rolling7dAvg
  // (or direct delta when only 2 points exist spanning >= 5 days).
  let weeklyRate: number | null = null
  const recentWindowStart = shiftCalendarDate(latest.date, -28)
  const recent = points.filter((p) => p.date >= recentWindowStart)
  if (recent.length >= 2) {
    const spanDays = daysBetween(recent[0].date, latest.date)
    if (spanDays >= 5) {
      if (recent.length >= 3) {
        const xs = recent.map((p) => daysBetween(recent[0].date, p.date))
        const ys = recent.map((p) => p.rolling7dAvg)
        const meanX = xs.reduce((a, b) => a + b, 0) / xs.length
        const meanY = ys.reduce((a, b) => a + b, 0) / ys.length
        let num = 0
        let den = 0
        for (let i = 0; i < xs.length; i += 1) {
          num += (xs[i] - meanX) * (ys[i] - meanY)
          den += (xs[i] - meanX) * (xs[i] - meanX)
        }
        if (den > 0) {
          weeklyRate = round2((num / den) * 7)
        }
      } else {
        weeklyRate = round2(((latest.rolling7dAvg - recent[0].rolling7dAvg) / spanDays) * 7)
      }
    }
  }

  let status: WeightRateStatus = 'no_target'
  const targetRate = profile.targetWeeklyWeightChange
  if (targetRate !== null && targetRate !== undefined && weeklyRate !== null) {
    const tolerance = unit === 'lb' ? 0.25 : 0.12
    if (Math.abs(weeklyRate - targetRate) <= tolerance) {
      status = 'on_track'
    } else if (weeklyRate > targetRate + tolerance) {
      status = 'above_target'
    } else {
      status = 'below_target'
    }
  }

  return {
    unit,
    latestWeight: latest.weight,
    latestDate: latest.date,
    latest7dAvg: latest.rolling7dAvg,
    weeklyRate,
    targetBodyWeight: profile.targetBodyWeight,
    targetWeeklyWeightChange: profile.targetWeeklyWeightChange,
    status,
    points
  }
}

export function computeMeasurementDeltas(
  metrics: readonly BodyMetricEntry[],
  targetUnit: LengthUnit
): MeasurementDeltaItem[] {
  const sorted = [...metrics]
    .filter((m) => m.measurements != null)
    .sort((a, b) => a.date.localeCompare(b.date))
  if (sorted.length === 0) return []

  const items: MeasurementDeltaItem[] = []
  for (const key of MEASUREMENT_KEYS) {
    const series: Array<{ date: string; value: number }> = []
    for (const entry of sorted) {
      const m = entry.measurements
      if (!m) continue
      const raw = m[key]
      if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
        series.push({
          date: entry.date,
          value: round2(convertLength(raw, m.unit, targetUnit))
        })
      }
    }
    if (series.length === 0) continue
    const latest = series[series.length - 1]
    const baseline = series.length >= 2 ? series[0] : null
    items.push({
      key,
      unit: targetUnit,
      latestValue: latest.value,
      latestDate: latest.date,
      baselineValue: baseline ? baseline.value : null,
      baselineDate: baseline ? baseline.date : null,
      delta: baseline ? round2(latest.value - baseline.value) : null
    })
  }
  return items
}
