import { useEffect, useState, type JSX } from 'react'
import { Banner, Button, Dialog, Field, FormGrid, Input, Textarea } from '@piframe/ui/react'
import {
  MEASUREMENT_KEYS,
  type BodyMeasurements,
  type BodyMetricEntry,
  type GymProfile,
  type MeasurementKey,
  type UpsertBodyMetricsInput
} from '../../shared/types'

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

export interface BodyCheckinDialogProps {
  open: boolean
  date: string
  profile: GymProfile
  existing: BodyMetricEntry | null
  onSave: (input: UpsertBodyMetricsInput) => Promise<void>
  onDelete?: (date: string) => Promise<void>
  onClose: () => void
}

function numToStr(n: number | null | undefined): string {
  return typeof n === 'number' && Number.isFinite(n) ? String(n) : ''
}

function parseOptionalPos(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const val = Number(trimmed)
  return Number.isFinite(val) && val > 0 ? val : NaN
}

export function BodyCheckinDialog({
  open,
  date,
  profile,
  existing,
  onSave,
  onDelete,
  onClose
}: BodyCheckinDialogProps): JSX.Element {
  const [bodyWeight, setBodyWeight] = useState('')
  const [bodyFatPct, setBodyFatPct] = useState('')
  const [sleepHours, setSleepHours] = useState('')
  const [energy, setEnergy] = useState('')
  const [soreness, setSoreness] = useState('')
  const [motivation, setMotivation] = useState('')
  const [measurements, setMeasurements] = useState<Record<MeasurementKey, string>>(() =>
    Object.fromEntries(MEASUREMENT_KEYS.map((k) => [k, ''])) as Record<MeasurementKey, string>
  )
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setBodyWeight(numToStr(existing?.bodyWeight))
    setBodyFatPct(numToStr(existing?.bodyFatPct))
    setSleepHours(numToStr(existing?.readiness?.sleepHours))
    setEnergy(numToStr(existing?.readiness?.energy))
    setSoreness(numToStr(existing?.readiness?.soreness))
    setMotivation(numToStr(existing?.readiness?.motivation))
    const nextMeas = {} as Record<MeasurementKey, string>
    for (const k of MEASUREMENT_KEYS) {
      nextMeas[k] = numToStr(existing?.measurements?.[k])
    }
    setMeasurements(nextMeas)
    setNotes(existing?.notes ?? '')
    setError(null)
  }, [open, date, existing])

  const handleSubmit = async (): Promise<void> => {
    const bw = parseOptionalPos(bodyWeight)
    if (Number.isNaN(bw)) {
      setError('Body weight must be a positive number.')
      return
    }
    const bf = parseOptionalPos(bodyFatPct)
    if (Number.isNaN(bf)) {
      setError('Body fat % must be a positive number.')
      return
    }

    const sleep = sleepHours.trim() ? Number(sleepHours) : null
    if (sleep !== null && (!Number.isFinite(sleep) || sleep < 0 || sleep > 24)) {
      setError('Sleep hours must be between 0 and 24.')
      return
    }

    const parseRating = (raw: string, label: string): number | null | 'err' => {
      if (!raw.trim()) return null
      const v = Number(raw)
      if (!Number.isInteger(v) || v < 1 || v > 5) {
        setError(`${label} must be an integer 1–5.`)
        return 'err'
      }
      return v
    }

    const en = parseRating(energy, 'Energy')
    if (en === 'err') return
    const sor = parseRating(soreness, 'Soreness')
    if (sor === 'err') return
    const mot = parseRating(motivation, 'Motivation')
    if (mot === 'err') return

    const measObj: Partial<BodyMeasurements> = { unit: profile.lengthUnit }
    let hasAnyMeas = false
    for (const key of MEASUREMENT_KEYS) {
      const val = parseOptionalPos(measurements[key])
      if (Number.isNaN(val)) {
        setError(`${MEASUREMENT_LABELS[key]} must be a positive number.`)
        return
      }
      if (val !== null) hasAnyMeas = true
      measObj[key] = val
    }

    setSaving(true)
    setError(null)
    try {
      const hasReadiness = sleep !== null || en !== null || sor !== null || mot !== null
      const trimmedNotes = notes.trim()
      await onSave({
        date,
        bodyWeight: bw,
        weightUnit: profile.weightUnit,
        bodyFatPct: bf,
        readiness: hasReadiness
          ? { sleepHours: sleep, energy: en, soreness: sor, motivation: mot }
          : existing?.readiness
            ? null
            : undefined,
        measurements: hasAnyMeas ? measObj : existing?.measurements ? null : undefined,
        notes: trimmedNotes ? trimmedNotes : existing?.notes ? null : undefined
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
      size="md"
      ariaLabel={`Body & Readiness Check-in · ${date}`}
      className="gym-dialog pf-sheet-controls"
    >
      <h2 className="pf-dialog-title">Body &amp; Readiness Check-in · {date}</h2>
      {error && <Banner tone="err">{error}</Banner>}

      <div className="gym-dialog-scroll-body">
        <div className="gym-form-section">
          <div className="gym-section-label">Weight &amp; Composition</div>
          <FormGrid className="gym-grid-2">
            <Field label={`Body Weight (${profile.weightUnit})`}>
              <Input
                name="bodyWeight"
                type="number"
                step="0.05"
                value={bodyWeight}
                onChange={(e) => setBodyWeight(e.target.value)}
                placeholder={profile.weightUnit === 'kg' ? '74.5' : '164.0'}
              />
            </Field>
            <Field label="Body Fat % (optional)">
              <Input
                name="bodyFatPct"
                type="number"
                step="0.1"
                value={bodyFatPct}
                onChange={(e) => setBodyFatPct(e.target.value)}
                placeholder="14.5"
              />
            </Field>
          </FormGrid>
        </div>

        <div className="gym-form-section">
          <div className="gym-section-label">Readiness</div>
          <FormGrid className="gym-grid-2">
            <Field label="Sleep (hrs)">
              <Input
                name="sleepHours"
                type="number"
                step="0.5"
                value={sleepHours}
                onChange={(e) => setSleepHours(e.target.value)}
                placeholder="8.0"
              />
            </Field>
            <Field label="Energy (1–5)">
              <Input
                name="energy"
                type="number"
                min="1"
                max="5"
                value={energy}
                onChange={(e) => setEnergy(e.target.value)}
                placeholder="4"
              />
            </Field>
            <Field label="Soreness (1 fresh – 5 very sore)">
              <Input
                name="soreness"
                type="number"
                min="1"
                max="5"
                value={soreness}
                onChange={(e) => setSoreness(e.target.value)}
                placeholder="2"
              />
            </Field>
            <Field label="Motivation (1–5)">
              <Input
                name="motivation"
                type="number"
                min="1"
                max="5"
                value={motivation}
                onChange={(e) => setMotivation(e.target.value)}
                placeholder="4"
              />
            </Field>
          </FormGrid>
        </div>

        <div className="gym-form-section">
          <div className="gym-section-label">Circumference Measurements ({profile.lengthUnit})</div>
          <FormGrid className="gym-grid-3">
            {MEASUREMENT_KEYS.map((key) => (
              <Field key={key} label={MEASUREMENT_LABELS[key]}>
                <Input
                  name={`meas-${key}`}
                  type="number"
                  step="0.1"
                  value={measurements[key]}
                  onChange={(e) =>
                    setMeasurements((prev) => ({ ...prev, [key]: e.target.value }))
                  }
                />
              </Field>
            ))}
          </FormGrid>
        </div>

        <Field label="Notes">
          <Textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Morning fasted weigh-in, recovery notes..."
          />
        </Field>
      </div>

      <div className="pf-dialog-actions gym-dialog-footer-row">
        <div>
          {existing && onDelete && (
            <Button
              variant="danger"
              size="sm"
              disabled={saving}
              onClick={async () => {
                setSaving(true)
                setError(null)
                try {
                  await onDelete(date)
                  onClose()
                } catch (err) {
                  setError(err instanceof Error ? err.message : String(err))
                } finally {
                  setSaving(false)
                }
              }}
            >
              Delete Check-in
            </Button>
          )}
        </div>
        <div className="gym-dialog-footer-actions">
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void handleSubmit()} disabled={saving}>
            Save Check-in
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
