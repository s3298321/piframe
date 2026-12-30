/**
 * Curated built-in gym exercise catalog (~55 staple strength/hypertrophy exercises)
 * and objective-based profile defaults.
 */

import {
  MUSCLE_GROUPS,
  type EquipmentKind,
  type Exercise,
  type GymProfile,
  type LoadIncrements,
  type LoadMode,
  type MovementPattern,
  type MuscleGroup,
  type TrainingObjective,
  type VolumeLandmarkRange,
  type WeightUnit
} from './types'

export const MUSCLE_LABELS: Record<MuscleGroup, string> = {
  chest: 'Chest',
  back_lats: 'Lats',
  back_upper: 'Upper Back',
  shoulders_front: 'Front Delts',
  shoulders_side: 'Side Delts',
  shoulders_rear: 'Rear Delts',
  biceps: 'Biceps',
  triceps: 'Triceps',
  forearms: 'Forearms',
  quads: 'Quads',
  hamstrings: 'Hamstrings',
  glutes: 'Glutes',
  calves: 'Calves',
  abs: 'Abs'
}

export const EQUIPMENT_LABELS: Record<EquipmentKind, string> = {
  barbell: 'Barbell',
  dumbbell: 'Dumbbell',
  cable: 'Cable',
  machine: 'Machine',
  bodyweight: 'Bodyweight',
  kettlebell: 'Kettlebell',
  ez_bar: 'EZ Bar',
  smith_machine: 'Smith Machine',
  band: 'Band',
  other: 'Other'
}

export const MOVEMENT_LABELS: Record<MovementPattern, string> = {
  horizontal_push: 'Horizontal Push',
  vertical_push: 'Vertical Push',
  horizontal_pull: 'Horizontal Pull',
  vertical_pull: 'Vertical Pull',
  squat: 'Squat',
  hinge: 'Hinge',
  lunge: 'Lunge',
  isolation: 'Isolation',
  core: 'Core',
  carry: 'Carry'
}

export const OBJECTIVE_LABELS: Record<TrainingObjective, string> = {
  hypertrophy: 'Hypertrophy / Mass Gain',
  strength: 'Strength',
  cut: 'Fat Loss / Cut',
  recomp: 'Body Recomposition',
  maintenance: 'General Fitness'
}

export const OBJECTIVE_SHORT_LABELS: Record<TrainingObjective, string> = {
  hypertrophy: 'Mass Gain',
  strength: 'Strength',
  cut: 'Cut',
  recomp: 'Recomp',
  maintenance: 'Maintenance'
}

export function getDefaultLoadIncrements(unit: WeightUnit): LoadIncrements {
  if (unit === 'lb') {
    return {
      barbell: 5,
      dumbbell: 5,
      machine: 5,
      cable: 5,
      other: 5
    }
  }
  return {
    barbell: 2.5,
    dumbbell: 2,
    machine: 2.5,
    cable: 2.5,
    other: 2.5
  }
}

function buildLandmarks(
  large: VolumeLandmarkRange,
  medium: VolumeLandmarkRange,
  small: VolumeLandmarkRange
): Record<MuscleGroup, VolumeLandmarkRange> {
  return {
    chest: { ...large },
    back_lats: { ...large },
    back_upper: { ...large },
    quads: { ...large },
    hamstrings: { ...large },
    glutes: { ...large },
    shoulders_side: { ...medium },
    biceps: { ...medium },
    triceps: { ...medium },
    calves: { ...medium },
    abs: { ...medium },
    shoulders_front: { ...small },
    shoulders_rear: { ...small },
    forearms: { ...small }
  }
}

export interface ObjectivePresetDefaults {
  targetWeeklyWeightChange: number
  weeklySessionsTarget: number
  volumeLandmarks: Record<MuscleGroup, VolumeLandmarkRange>
}

export function getObjectivePresetDefaults(
  objective: TrainingObjective,
  weightUnit: WeightUnit = 'kg'
): ObjectivePresetDefaults {
  switch (objective) {
    case 'hypertrophy':
      return {
        targetWeeklyWeightChange: weightUnit === 'lb' ? 0.5 : 0.25,
        weeklySessionsTarget: 4,
        volumeLandmarks: buildLandmarks(
          { min: 10, max: 18 },
          { min: 6, max: 14 },
          { min: 4, max: 10 }
        )
      }
    case 'strength':
      return {
        targetWeeklyWeightChange: 0,
        weeklySessionsTarget: 4,
        volumeLandmarks: buildLandmarks(
          { min: 8, max: 14 },
          { min: 4, max: 10 },
          { min: 2, max: 8 }
        )
      }
    case 'cut':
      return {
        targetWeeklyWeightChange: weightUnit === 'lb' ? -1.0 : -0.5,
        weeklySessionsTarget: 4,
        volumeLandmarks: buildLandmarks(
          { min: 8, max: 14 },
          { min: 4, max: 10 },
          { min: 2, max: 8 }
        )
      }
    case 'recomp':
      return {
        targetWeeklyWeightChange: 0,
        weeklySessionsTarget: 4,
        volumeLandmarks: buildLandmarks(
          { min: 10, max: 16 },
          { min: 6, max: 12 },
          { min: 4, max: 10 }
        )
      }
    case 'maintenance':
      return {
        targetWeeklyWeightChange: 0,
        weeklySessionsTarget: 3,
        volumeLandmarks: buildLandmarks(
          { min: 6, max: 12 },
          { min: 4, max: 8 },
          { min: 2, max: 6 }
        )
      }
  }
}

export function createDefaultProfile(
  objective: TrainingObjective = 'hypertrophy',
  weightUnit: WeightUnit = 'kg'
): GymProfile {
  const preset = getObjectivePresetDefaults(objective, weightUnit)
  const landmarks = {} as Record<MuscleGroup, VolumeLandmarkRange>
  for (const muscle of MUSCLE_GROUPS) {
    landmarks[muscle] = { ...preset.volumeLandmarks[muscle] }
  }
  return {
    version: 1,
    objective,
    weightUnit,
    lengthUnit: weightUnit === 'lb' ? 'in' : 'cm',
    effortMetric: 'rir',
    targetBodyWeight: null,
    targetWeeklyWeightChange: preset.targetWeeklyWeightChange,
    weeklySessionsTarget: preset.weeklySessionsTarget,
    weekStartsOn: 'monday',
    defaultLoadIncrements: getDefaultLoadIncrements(weightUnit),
    volumeLandmarks: landmarks,
    updatedAt: '2026-01-01T00:00:00.000Z'
  }
}

const CATALOG_TIMESTAMP = '2026-01-01T00:00:00.000Z'

interface BuiltInExerciseSeed {
  id: string
  name: string
  primaryMuscles: MuscleGroup[]
  secondaryMuscles?: MuscleGroup[]
  equipment: EquipmentKind
  movementPattern: MovementPattern
  loadMode?: LoadMode
  perHand?: boolean
  instructions?: string
}

function makeBuiltIn(seed: BuiltInExerciseSeed): Exercise {
  return {
    id: seed.id,
    name: seed.name,
    primaryMuscles: seed.primaryMuscles,
    secondaryMuscles: seed.secondaryMuscles ?? [],
    equipment: seed.equipment,
    movementPattern: seed.movementPattern,
    loadMode: seed.loadMode ?? 'external',
    perHand: seed.perHand,
    instructions: seed.instructions,
    isBuiltIn: true,
    archived: false,
    createdAt: CATALOG_TIMESTAMP,
    updatedAt: CATALOG_TIMESTAMP
  }
}

const RAW_CATALOG: BuiltInExerciseSeed[] = [
  // Chest
  {
    id: 'barbell-bench-press',
    name: 'Barbell Bench Press',
    primaryMuscles: ['chest'],
    secondaryMuscles: ['shoulders_front', 'triceps'],
    equipment: 'barbell',
    movementPattern: 'horizontal_push',
    instructions: 'Retract scapulae, lower controlled to mid/lower chest, drive evenly.'
  },
  {
    id: 'incline-dumbbell-press',
    name: 'Incline Dumbbell Press',
    primaryMuscles: ['chest'],
    secondaryMuscles: ['shoulders_front', 'triceps'],
    equipment: 'dumbbell',
    movementPattern: 'horizontal_push',
    perHand: true,
    instructions: 'Set bench to 25–30°, deep stretch at bottom, press without clanking.'
  },
  {
    id: 'incline-barbell-press',
    name: 'Incline Barbell Press',
    primaryMuscles: ['chest'],
    secondaryMuscles: ['shoulders_front', 'triceps'],
    equipment: 'barbell',
    movementPattern: 'horizontal_push'
  },
  {
    id: 'dumbbell-bench-press',
    name: 'Dumbbell Bench Press',
    primaryMuscles: ['chest'],
    secondaryMuscles: ['shoulders_front', 'triceps'],
    equipment: 'dumbbell',
    movementPattern: 'horizontal_push',
    perHand: true
  },
  {
    id: 'machine-chest-press',
    name: 'Machine Chest Press',
    primaryMuscles: ['chest'],
    secondaryMuscles: ['shoulders_front', 'triceps'],
    equipment: 'machine',
    movementPattern: 'horizontal_push'
  },
  {
    id: 'weighted-dip',
    name: 'Weighted Dip',
    primaryMuscles: ['chest', 'triceps'],
    secondaryMuscles: ['shoulders_front'],
    equipment: 'bodyweight',
    movementPattern: 'horizontal_push',
    loadMode: 'bodyweight',
    instructions: 'Slight forward torso lean for chest emphasis; control descent to 90°+.'
  },
  {
    id: 'assisted-dip',
    name: 'Assisted Dip',
    primaryMuscles: ['chest', 'triceps'],
    secondaryMuscles: ['shoulders_front'],
    equipment: 'machine',
    movementPattern: 'horizontal_push',
    loadMode: 'assisted'
  },
  {
    id: 'cable-fly',
    name: 'Cable Chest Fly',
    primaryMuscles: ['chest'],
    secondaryMuscles: ['shoulders_front'],
    equipment: 'cable',
    movementPattern: 'isolation'
  },
  {
    id: 'pec-deck-fly',
    name: 'Pec Deck Machine Fly',
    primaryMuscles: ['chest'],
    secondaryMuscles: [],
    equipment: 'machine',
    movementPattern: 'isolation'
  },
  {
    id: 'push-up',
    name: 'Push-Up',
    primaryMuscles: ['chest'],
    secondaryMuscles: ['shoulders_front', 'triceps', 'abs'],
    equipment: 'bodyweight',
    movementPattern: 'horizontal_push',
    loadMode: 'bodyweight'
  },

  // Back — Lats & Upper Back
  {
    id: 'pull-up',
    name: 'Pull-Up',
    primaryMuscles: ['back_lats'],
    secondaryMuscles: ['back_upper', 'biceps', 'forearms'],
    equipment: 'bodyweight',
    movementPattern: 'vertical_pull',
    loadMode: 'bodyweight',
    instructions: 'Full dead hang stretch at bottom, drive elbows down toward hips.'
  },
  {
    id: 'chin-up',
    name: 'Chin-Up',
    primaryMuscles: ['back_lats', 'biceps'],
    secondaryMuscles: ['back_upper', 'forearms'],
    equipment: 'bodyweight',
    movementPattern: 'vertical_pull',
    loadMode: 'bodyweight'
  },
  {
    id: 'assisted-pull-up',
    name: 'Assisted Pull-Up',
    primaryMuscles: ['back_lats'],
    secondaryMuscles: ['back_upper', 'biceps'],
    equipment: 'machine',
    movementPattern: 'vertical_pull',
    loadMode: 'assisted'
  },
  {
    id: 'lat-pulldown',
    name: 'Lat Pulldown',
    primaryMuscles: ['back_lats'],
    secondaryMuscles: ['back_upper', 'biceps', 'forearms'],
    equipment: 'cable',
    movementPattern: 'vertical_pull'
  },
  {
    id: 'neutral-grip-pulldown',
    name: 'Neutral-Grip Lat Pulldown',
    primaryMuscles: ['back_lats'],
    secondaryMuscles: ['biceps', 'back_upper'],
    equipment: 'cable',
    movementPattern: 'vertical_pull'
  },
  {
    id: 'barbell-row',
    name: 'Barbell Bent-Over Row',
    primaryMuscles: ['back_upper', 'back_lats'],
    secondaryMuscles: ['shoulders_rear', 'biceps', 'forearms'],
    equipment: 'barbell',
    movementPattern: 'horizontal_pull'
  },
  {
    id: 'chest-supported-row',
    name: 'Chest-Supported Machine Row',
    primaryMuscles: ['back_upper'],
    secondaryMuscles: ['back_lats', 'shoulders_rear', 'biceps'],
    equipment: 'machine',
    movementPattern: 'horizontal_pull'
  },
  {
    id: 'seated-cable-row',
    name: 'Seated Cable Row',
    primaryMuscles: ['back_upper', 'back_lats'],
    secondaryMuscles: ['shoulders_rear', 'biceps'],
    equipment: 'cable',
    movementPattern: 'horizontal_pull'
  },
  {
    id: 'single-arm-dumbbell-row',
    name: 'Single-Arm Dumbbell Row',
    primaryMuscles: ['back_lats', 'back_upper'],
    secondaryMuscles: ['biceps', 'shoulders_rear', 'forearms'],
    equipment: 'dumbbell',
    movementPattern: 'horizontal_pull'
  },
  {
    id: 'straight-arm-pulldown',
    name: 'Straight-Arm Cable Pulldown',
    primaryMuscles: ['back_lats'],
    secondaryMuscles: ['triceps', 'abs'],
    equipment: 'cable',
    movementPattern: 'isolation'
  },

  // Shoulders
  {
    id: 'overhead-barbell-press',
    name: 'Barbell Overhead Press',
    primaryMuscles: ['shoulders_front'],
    secondaryMuscles: ['shoulders_side', 'triceps', 'abs'],
    equipment: 'barbell',
    movementPattern: 'vertical_push'
  },
  {
    id: 'seated-dumbbell-shoulder-press',
    name: 'Seated Dumbbell Shoulder Press',
    primaryMuscles: ['shoulders_front'],
    secondaryMuscles: ['shoulders_side', 'triceps'],
    equipment: 'dumbbell',
    movementPattern: 'vertical_push',
    perHand: true
  },
  {
    id: 'machine-shoulder-press',
    name: 'Machine Shoulder Press',
    primaryMuscles: ['shoulders_front'],
    secondaryMuscles: ['shoulders_side', 'triceps'],
    equipment: 'machine',
    movementPattern: 'vertical_push'
  },
  {
    id: 'dumbbell-lateral-raise',
    name: 'Dumbbell Lateral Raise',
    primaryMuscles: ['shoulders_side'],
    secondaryMuscles: ['back_upper'],
    equipment: 'dumbbell',
    movementPattern: 'isolation',
    perHand: true,
    instructions: 'Raise slightly forward in scapular plane; control eccentric.'
  },
  {
    id: 'cable-lateral-raise',
    name: 'Cable Lateral Raise',
    primaryMuscles: ['shoulders_side'],
    secondaryMuscles: [],
    equipment: 'cable',
    movementPattern: 'isolation'
  },
  {
    id: 'face-pull',
    name: 'Cable Face Pull',
    primaryMuscles: ['shoulders_rear'],
    secondaryMuscles: ['back_upper'],
    equipment: 'cable',
    movementPattern: 'horizontal_pull'
  },
  {
    id: 'reverse-pec-deck',
    name: 'Reverse Pec Deck Fly',
    primaryMuscles: ['shoulders_rear'],
    secondaryMuscles: ['back_upper'],
    equipment: 'machine',
    movementPattern: 'isolation'
  },
  {
    id: 'rear-delt-dumbbell-fly',
    name: 'Rear Delt Dumbbell Fly',
    primaryMuscles: ['shoulders_rear'],
    secondaryMuscles: ['back_upper'],
    equipment: 'dumbbell',
    movementPattern: 'isolation',
    perHand: true
  },

  // Arms — Biceps, Triceps & Forearms
  {
    id: 'barbell-curl',
    name: 'Barbell Biceps Curl',
    primaryMuscles: ['biceps'],
    secondaryMuscles: ['forearms'],
    equipment: 'barbell',
    movementPattern: 'isolation'
  },
  {
    id: 'ez-bar-curl',
    name: 'EZ-Bar Curl',
    primaryMuscles: ['biceps'],
    secondaryMuscles: ['forearms'],
    equipment: 'ez_bar',
    movementPattern: 'isolation'
  },
  {
    id: 'incline-dumbbell-curl',
    name: 'Incline Dumbbell Curl',
    primaryMuscles: ['biceps'],
    secondaryMuscles: ['forearms'],
    equipment: 'dumbbell',
    movementPattern: 'isolation',
    perHand: true
  },
  {
    id: 'hammer-curl',
    name: 'Dumbbell Hammer Curl',
    primaryMuscles: ['biceps', 'forearms'],
    secondaryMuscles: [],
    equipment: 'dumbbell',
    movementPattern: 'isolation',
    perHand: true
  },
  {
    id: 'cable-biceps-curl',
    name: 'Cable Biceps Curl',
    primaryMuscles: ['biceps'],
    secondaryMuscles: ['forearms'],
    equipment: 'cable',
    movementPattern: 'isolation'
  },
  {
    id: 'preacher-curl',
    name: 'Preacher Curl',
    primaryMuscles: ['biceps'],
    secondaryMuscles: ['forearms'],
    equipment: 'machine',
    movementPattern: 'isolation'
  },
  {
    id: 'cable-triceps-pushdown',
    name: 'Cable Triceps Pushdown',
    primaryMuscles: ['triceps'],
    secondaryMuscles: [],
    equipment: 'cable',
    movementPattern: 'isolation'
  },
  {
    id: 'overhead-cable-triceps-extension',
    name: 'Overhead Cable Triceps Extension',
    primaryMuscles: ['triceps'],
    secondaryMuscles: [],
    equipment: 'cable',
    movementPattern: 'isolation'
  },
  {
    id: 'ez-bar-skullcrusher',
    name: 'EZ-Bar Skullcrusher',
    primaryMuscles: ['triceps'],
    secondaryMuscles: [],
    equipment: 'ez_bar',
    movementPattern: 'isolation'
  },
  {
    id: 'close-grip-bench-press',
    name: 'Close-Grip Bench Press',
    primaryMuscles: ['triceps'],
    secondaryMuscles: ['chest', 'shoulders_front'],
    equipment: 'barbell',
    movementPattern: 'horizontal_push'
  },
  {
    id: 'wrist-curl',
    name: 'Dumbbell Wrist Curl',
    primaryMuscles: ['forearms'],
    secondaryMuscles: [],
    equipment: 'dumbbell',
    movementPattern: 'isolation',
    perHand: true
  },
  {
    id: 'farmers-walk',
    name: 'Dumbbell Farmers Carry',
    primaryMuscles: ['forearms'],
    secondaryMuscles: ['back_upper', 'abs'],
    equipment: 'dumbbell',
    movementPattern: 'carry',
    loadMode: 'timed',
    perHand: true
  },

  // Lower Body — Quads, Hamstrings, Glutes, Calves
  {
    id: 'barbell-back-squat',
    name: 'Barbell Back Squat',
    primaryMuscles: ['quads', 'glutes'],
    secondaryMuscles: ['hamstrings', 'abs'],
    equipment: 'barbell',
    movementPattern: 'squat',
    instructions: 'Brace core, descend to parallel or below, drive knees out.'
  },
  {
    id: 'front-squat',
    name: 'Barbell Front Squat',
    primaryMuscles: ['quads'],
    secondaryMuscles: ['glutes', 'abs', 'back_upper'],
    equipment: 'barbell',
    movementPattern: 'squat'
  },
  {
    id: 'hack-squat',
    name: 'Hack Squat Machine',
    primaryMuscles: ['quads'],
    secondaryMuscles: ['glutes'],
    equipment: 'machine',
    movementPattern: 'squat'
  },
  {
    id: 'leg-press',
    name: '45° Leg Press',
    primaryMuscles: ['quads', 'glutes'],
    secondaryMuscles: ['hamstrings'],
    equipment: 'machine',
    movementPattern: 'squat'
  },
  {
    id: 'bulgarian-split-squat',
    name: 'Bulgarian Split Squat',
    primaryMuscles: ['quads', 'glutes'],
    secondaryMuscles: ['hamstrings'],
    equipment: 'dumbbell',
    movementPattern: 'lunge',
    perHand: true
  },
  {
    id: 'leg-extension',
    name: 'Leg Extension Machine',
    primaryMuscles: ['quads'],
    secondaryMuscles: [],
    equipment: 'machine',
    movementPattern: 'isolation'
  },
  {
    id: 'romanian-deadlift',
    name: 'Barbell Romanian Deadlift',
    primaryMuscles: ['hamstrings', 'glutes'],
    secondaryMuscles: ['back_upper', 'forearms'],
    equipment: 'barbell',
    movementPattern: 'hinge',
    instructions: 'Soft knees, push hips straight back until deep hamstring stretch.'
  },
  {
    id: 'conventional-deadlift',
    name: 'Conventional Barbell Deadlift',
    primaryMuscles: ['hamstrings', 'glutes', 'back_upper'],
    secondaryMuscles: ['quads', 'forearms', 'abs'],
    equipment: 'barbell',
    movementPattern: 'hinge'
  },
  {
    id: 'lying-leg-curl',
    name: 'Lying Leg Curl',
    primaryMuscles: ['hamstrings'],
    secondaryMuscles: ['calves'],
    equipment: 'machine',
    movementPattern: 'isolation'
  },
  {
    id: 'seated-leg-curl',
    name: 'Seated Leg Curl',
    primaryMuscles: ['hamstrings'],
    secondaryMuscles: [],
    equipment: 'machine',
    movementPattern: 'isolation'
  },
  {
    id: 'barbell-hip-thrust',
    name: 'Barbell Hip Thrust',
    primaryMuscles: ['glutes'],
    secondaryMuscles: ['hamstrings', 'quads'],
    equipment: 'barbell',
    movementPattern: 'hinge'
  },
  {
    id: 'standing-calf-raise',
    name: 'Standing Calf Raise',
    primaryMuscles: ['calves'],
    secondaryMuscles: [],
    equipment: 'machine',
    movementPattern: 'isolation',
    instructions: 'Pause 1–2s in full bottom stretch on every rep.'
  },
  {
    id: 'seated-calf-raise',
    name: 'Seated Calf Raise',
    primaryMuscles: ['calves'],
    secondaryMuscles: [],
    equipment: 'machine',
    movementPattern: 'isolation'
  },

  // Core
  {
    id: 'hanging-leg-raise',
    name: 'Hanging Leg Raise',
    primaryMuscles: ['abs'],
    secondaryMuscles: ['forearms'],
    equipment: 'bodyweight',
    movementPattern: 'core',
    loadMode: 'bodyweight'
  },
  {
    id: 'cable-crunch',
    name: 'Kneeling Cable Crunch',
    primaryMuscles: ['abs'],
    secondaryMuscles: [],
    equipment: 'cable',
    movementPattern: 'core'
  },
  {
    id: 'plank',
    name: 'Forearm Plank',
    primaryMuscles: ['abs'],
    secondaryMuscles: ['shoulders_front'],
    equipment: 'bodyweight',
    movementPattern: 'core',
    loadMode: 'timed'
  },
  {
    id: 'dead-hang',
    name: 'Dead Hang',
    primaryMuscles: ['forearms'],
    secondaryMuscles: ['back_lats'],
    equipment: 'bodyweight',
    movementPattern: 'carry',
    loadMode: 'timed'
  }
]

export const BUILT_IN_EXERCISES: readonly Exercise[] = RAW_CATALOG.map(makeBuiltIn)
