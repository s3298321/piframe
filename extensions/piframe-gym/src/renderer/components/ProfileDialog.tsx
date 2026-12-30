import { useEffect, useState, type JSX } from 'react'
import { Banner, Button, Dialog, Field, FormGrid, Input, Select, Textarea } from '@piframe/ui/react'
import {
  MUSCLE_LABELS,
  OBJECTIVE_LABELS,
  getDefaultLoadIncrements,
  getObjectivePresetDefaults
} from '../../shared/exercise-catalog'
import {
  MUSCLE_GROUPS,
  TRAINING_OBJECTIVES,
  type EffortMetric,
  type GymProfile,
  type LengthUnit,
  type LoadIncrements,
  type MuscleGroup,
  type TrainingObjective,
  type UpdateProfileInput,
  type VolumeLandmarkRange,
  type WeekStartDay,
  type WeightUnit
} from '../../shared/types'

export interface ProfileDialogProps {
  open: boolean
  profile: GymProfile
  onSave: (input: UpdateProfileInput) => Promise<void>
  onClose: () => void
}

export function ProfileDialog({
  open,
  profile,
  onSave,
  onClose
}: ProfileDialogProps): JSX.Element {
  const [objective, setObjective] = useState<TrainingObjective>(profile.objective)
  const [weightUnit, setWeightUnit] = useState<WeightUnit>(profile.weightUnit)
  const [lengthUnit, setLengthUnit] = useState<LengthUnit>(profile.lengthUnit)
  const [effortMetric, setEffortMetric] = useState<EffortMetric>(profile.effortMetric)
  const [weekStartsOn, setWeekStartsOn] = useState<WeekStartDay>(profile.weekStartsOn)
  const [targetBodyWeight, setTargetBodyWeight] = useState('')
  const [targetWeeklyChange, setTargetWeeklyChange] = useState('')
  const [weeklySessionsTarget, setWeeklySessionsTarget] = useState('4')
  const [increments, setIncrements] = useState<LoadIncrements>(profile.defaultLoadIncrements)
  const [incrementsTouched, setIncrementsTouched] = useState(false)
  const [landmarks, setLandmarks] = useState<Record<MuscleGroup, VolumeLandmarkRange>>(
    profile.volumeLandmarks
  )
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setObjective(profile.objective)
    setWeightUnit(profile.weightUnit)
    setLengthUnit(profile.lengthUnit)
    setEffortMetric(profile.effortMetric)
    setWeekStartsOn(profile.weekStartsOn)
    setTargetBodyWeight(profile.targetBodyWeight != null ? String(profile.targetBodyWeight) : '')
    setTargetWeeklyChange(
      profile.targetWeeklyWeightChange != null ? String(profile.targetWeeklyWeightChange) : ''
    )
    setWeeklySessionsTarget(String(profile.weeklySessionsTarget))
    setIncrements({ ...profile.defaultLoadIncrements })
    setIncrementsTouched(false)
    const nextLm = {} as Record<MuscleGroup, VolumeLandmarkRange>
    for (const m of MUSCLE_GROUPS) {
      nextLm[m] = { ...profile.volumeLandmarks[m] }
    }
    setLandmarks(nextLm)
    setNotes(profile.notes ?? '')
    setError(null)
  }, [open, profile])

  const applyPreset = (): void => {
    const preset = getObjectivePresetDefaults(objective, weightUnit)
    setTargetWeeklyChange(String(preset.targetWeeklyWeightChange))
    setWeeklySessionsTarget(String(preset.weeklySessionsTarget))
    setLandmarks({ ...preset.volumeLandmarks })
  }

  const handleSave = async (): Promise<void> => {
    const tbw = targetBodyWeight.trim() ? Number(targetBodyWeight) : null
    if (tbw !== null && (!Number.isFinite(tbw) || tbw <= 0)) {
      setError('Target body weight must be > 0.')
      return
    }
    const twc = targetWeeklyChange.trim() ? Number(targetWeeklyChange) : null
    if (twc !== null && !Number.isFinite(twc)) {
      setError('Weekly weight change must be a valid number.')
      return
    }
    const sessions = Number(weeklySessionsTarget)
    if (!Number.isInteger(sessions) || sessions < 1 || sessions > 14) {
      setError('Weekly sessions target must be 1–14.')
      return
    }

    setSaving(true)
    setError(null)
    try {
      const unitChanged = weightUnit !== profile.weightUnit
      await onSave({
        objective,
        weightUnit,
        lengthUnit,
        effortMetric,
        weekStartsOn,
        targetBodyWeight: unitChanged && targetBodyWeight === String(profile.targetBodyWeight ?? '')
          ? undefined
          : tbw,
        targetWeeklyWeightChange:
          unitChanged && targetWeeklyChange === String(profile.targetWeeklyWeightChange ?? '')
            ? undefined
            : twc,
        weeklySessionsTarget: sessions,
        defaultLoadIncrements: unitChanged && !incrementsTouched ? undefined : increments,
        volumeLandmarks: landmarks,
        notes
      })
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      ariaLabel="Training Profile & Goal"
      className="gym-dialog pf-sheet-controls"
    >
      <h2 className="pf-dialog-title">Training Profile &amp; Goal</h2>
      {error && <Banner tone="err">{error}</Banner>}

      <div className="gym-dialog-scroll-body">
        <div className="gym-form-section">
          <div className="gym-section-row">
            <span className="gym-section-label">Objective &amp; Targets</span>
            <Button variant="ghost" size="sm" onClick={applyPreset}>
              Apply Preset Defaults
            </Button>
          </div>
          <FormGrid className="gym-grid-2">
            <Field label="Training Objective">
              <Select
                aria-label="Training Objective"
                value={objective}
                onChange={(e) => setObjective(e.target.value as TrainingObjective)}
              >
                {TRAINING_OBJECTIVES.map((obj) => (
                  <option key={obj} value={obj}>
                    {OBJECTIVE_LABELS[obj]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Weekly Sessions Target">
              <Input
                type="number"
                min="1"
                max="14"
                value={weeklySessionsTarget}
                onChange={(e) => setWeeklySessionsTarget(e.target.value)}
              />
            </Field>
            <Field label={`Target Body Weight (${weightUnit})`}>
              <Input
                type="number"
                step="0.1"
                value={targetBodyWeight}
                onChange={(e) => setTargetBodyWeight(e.target.value)}
                placeholder="Optional"
              />
            </Field>
            <Field label={`Target Weekly Rate (${weightUnit}/wk)`}>
              <Input
                type="number"
                step="0.05"
                value={targetWeeklyChange}
                onChange={(e) => setTargetWeeklyChange(e.target.value)}
                placeholder="+0.25"
              />
            </Field>
          </FormGrid>
        </div>

        <div className="gym-form-section">
          <div className="gym-section-label">Units &amp; Effort Scale</div>
          <FormGrid className="gym-grid-2">
            <Field label="Weight Unit">
              <Select
                aria-label="Weight Unit"
                value={weightUnit}
                onChange={(e) => {
                  const next = e.target.value as WeightUnit
                  setWeightUnit(next)
                  setIncrements(getDefaultLoadIncrements(next))
                  setIncrementsTouched(false)
                }}
              >
                <option value="kg">Kilograms (kg)</option>
                <option value="lb">Pounds (lb)</option>
              </Select>
            </Field>
            <Field label="Measurement Unit">
              <Select
                aria-label="Measurement Unit"
                value={lengthUnit}
                onChange={(e) => setLengthUnit(e.target.value as LengthUnit)}
              >
                <option value="cm">Centimeters (cm)</option>
                <option value="in">Inches (in)</option>
              </Select>
            </Field>
            <Field label="Effort Scale">
              <Select
                aria-label="Effort Scale"
                value={effortMetric}
                onChange={(e) => setEffortMetric(e.target.value as EffortMetric)}
              >
                <option value="rir">RIR (Reps in Reserve, 0–5)</option>
                <option value="rpe">RPE (Rate of Perceived Exertion, 5–10)</option>
              </Select>
            </Field>
            <Field label="Week Starts On">
              <Select
                aria-label="Week Starts On"
                value={weekStartsOn}
                onChange={(e) => setWeekStartsOn(e.target.value as WeekStartDay)}
              >
                <option value="monday">Monday</option>
                <option value="sunday">Sunday</option>
              </Select>
            </Field>
          </FormGrid>
        </div>

        <div className="gym-form-section">
          <div className="gym-section-label">Default Load Increments ({weightUnit})</div>
          <FormGrid className="gym-grid-3">
            {(['barbell', 'dumbbell', 'machine', 'cable', 'other'] as const).map((k) => (
              <Field key={k} label={k[0].toUpperCase() + k.slice(1)}>
                <Input
                  type="number"
                  step="0.5"
                  aria-label={`${k[0].toUpperCase() + k.slice(1)} increment`}
                  value={String(increments[k])}
                  onChange={(e) => {
                    const v = Number(e.target.value)
                    if (Number.isFinite(v) && v >= 0) {
                      setIncrements((prev) => ({ ...prev, [k]: v }))
                      setIncrementsTouched(true)
                    }
                  }}
                />
              </Field>
            ))}
          </FormGrid>
        </div>

        <div className="gym-form-section">
          <div className="gym-section-label">Weekly Volume Landmarks (Effective Sets / Week)</div>
          <div className="gym-landmarks-grid">
            {MUSCLE_GROUPS.map((m) => (
              <div key={m} className="gym-landmark-row">
                <span className="gym-landmark-name">{MUSCLE_LABELS[m]}</span>
                <div className="gym-landmark-inputs">
                  <Input
                    controlSize="sm"
                    type="number"
                    min="0"
                    aria-label={`${MUSCLE_LABELS[m]} min sets`}
                    value={String(landmarks[m].min)}
                    onChange={(e) => {
                      const min = Math.max(0, Number(e.target.value) || 0)
                      setLandmarks((prev) => ({
                        ...prev,
                        [m]: { min, max: Math.max(min, prev[m].max) }
                      }))
                    }}
                  />
                  <span className="gym-muted">–</span>
                  <Input
                    controlSize="sm"
                    type="number"
                    min="0"
                    aria-label={`${MUSCLE_LABELS[m]} max sets`}
                    value={String(landmarks[m].max)}
                    onChange={(e) => {
                      const max = Math.max(0, Number(e.target.value) || 0)
                      setLandmarks((prev) => ({
                        ...prev,
                        [m]: { min: Math.min(prev[m].min, max), max }
                      }))
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        <Field label="Training Notes">
          <Textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Injuries, focus muscles, nutrition phase..."
          />
        </Field>
      </div>

      <div className="pf-dialog-actions gym-dialog-footer-actions">
        <Button variant="ghost" onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button variant="primary" onClick={() => void handleSave()} disabled={saving}>
          Save Profile
        </Button>
      </div>
    </Dialog>
  )
}
