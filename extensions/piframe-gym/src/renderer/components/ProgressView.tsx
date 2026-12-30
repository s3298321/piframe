import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import {
  Badge,
  Banner,
  Button,
  ConfirmDialog,
  Dialog,
  Field,
  FormGrid,
  IconButton,
  Input,
  Select,
  Textarea
} from '@piframe/ui/react'
import { MEASUREMENT_LABELS } from '../../shared/exercise-catalog'
import {
  buildSnapshotMetricOptions,
  convertLength,
  convertWeight,
  formatLocalDateTime,
  isValidRecordedAt
} from '../../shared/gym-calc'
import {
  MEASUREMENT_KEYS,
  type BodyMeasurements,
  type CustomMetricValue,
  type GymSettings,
  type LengthUnit,
  type MeasurementKey,
  type ProgressSnapshot,
  type WeightUnit
} from '../../shared/types'
import type { GymRpcClient } from '../rpc-client'
import { TrendLineChart, type ChartPoint } from './SvgCharts'

interface CustomMetricDraft {
  label: string
  value: string
  unit: string
}

interface SnapshotFormState {
  editingId: string | null
  date: string
  time: string
  weight: string
  bodyFatPct: string
  measurements: Partial<Record<MeasurementKey, string>>
  customMetrics: CustomMetricDraft[]
  notes: string
}

function emptySnapshotForm(): SnapshotFormState {
  const now = formatLocalDateTime()
  return {
    editingId: null,
    date: now.slice(0, 10),
    time: now.slice(11, 16),
    weight: '',
    bodyFatPct: '',
    measurements: {},
    customMetrics: [],
    notes: ''
  }
}

function formFromSnapshot(snap: ProgressSnapshot, settings: GymSettings): SnapshotFormState {
  const date = snap.recordedAt.slice(0, 10)
  const time = snap.recordedAt.length >= 16 ? snap.recordedAt.slice(11, 16) : '08:00'
  const weight =
    snap.weight != null
      ? String(convertWeight(snap.weight, snap.weightUnit ?? settings.weightUnit, settings.weightUnit))
      : ''
  const measurements: Partial<Record<MeasurementKey, string>> = {}
  if (snap.measurements) {
    for (const key of MEASUREMENT_KEYS) {
      const val = snap.measurements[key]
      if (typeof val === 'number' && Number.isFinite(val)) {
        measurements[key] = String(
          convertLength(val, snap.measurements.unit, settings.lengthUnit)
        )
      }
    }
  }
  return {
    editingId: snap.id,
    date,
    time,
    weight,
    bodyFatPct: snap.bodyFatPct != null ? String(snap.bodyFatPct) : '',
    measurements,
    customMetrics: (snap.customMetrics ?? []).map((cm) => ({
      label: cm.label,
      value: String(cm.value),
      unit: cm.unit
    })),
    notes: snap.notes ?? ''
  }
}

function formatSnapshotTimestamp(recordedAt: string): string {
  const datePart = recordedAt.slice(0, 10)
  const timePart = recordedAt.length >= 16 ? recordedAt.slice(11, 16) : ''
  const [y, m, d] = datePart.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  const dateStr = dt.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  })
  return timePart ? `${dateStr} · ${timePart}` : dateStr
}

export interface ProgressViewProps {
  isActive: boolean
  settings: GymSettings
  snapshots: readonly ProgressSnapshot[]
  createSeq: number
  rpcClient: GymRpcClient
  onChanged: () => void
}

export function ProgressView({
  isActive,
  settings,
  snapshots,
  createSeq,
  rpcClient,
  onChanged
}: ProgressViewProps): JSX.Element {
  const prevCreateSeqRef = useRef(createSeq)
  const [selectedMetricKey, setSelectedMetricKey] = useState<string>('')
  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState<SnapshotFormState>(emptySnapshotForm)
  const [dialogError, setDialogError] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<ProgressSnapshot | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const sortedSnapshots = useMemo(
    () =>
      [...snapshots].sort(
        (a, b) =>
          b.recordedAt.localeCompare(a.recordedAt) || b.createdAt.localeCompare(a.createdAt)
      ),
    [snapshots]
  )

  const metricOptions = useMemo(
    () => buildSnapshotMetricOptions(sortedSnapshots, settings),
    [sortedSnapshots, settings]
  )

  const activeMetric = useMemo(
    () => metricOptions.find((m) => m.key === selectedMetricKey) ?? metricOptions[0] ?? null,
    [metricOptions, selectedMetricKey]
  )

  useEffect(() => {
    if (metricOptions.length > 0 && !metricOptions.some((m) => m.key === selectedMetricKey)) {
      setSelectedMetricKey(metricOptions[0].key)
    }
  }, [metricOptions, selectedMetricKey])

  useEffect(() => {
    if (createSeq !== prevCreateSeqRef.current) {
      prevCreateSeqRef.current = createSeq
      setForm(emptySnapshotForm())
      setDialogError(null)
      setFormOpen(true)
    }
  }, [createSeq])

  useEffect(() => {
    if (!isActive) {
      setFormOpen(false)
      setDeleteTarget(null)
    }
  }, [isActive])

  const chartSeries: ChartPoint[] = useMemo(() => {
    if (!activeMetric) return []
    return activeMetric.points.map((pt) => ({
      date: pt.date,
      value: pt.value,
      detail: pt.recordedAt.length >= 16 ? pt.recordedAt.slice(11, 16) : undefined
    }))
  }, [activeMetric])

  const handleUpdateUnits = async (patch: {
    weightUnit?: WeightUnit
    lengthUnit?: LengthUnit
  }): Promise<void> => {
    setError(null)
    try {
      await rpcClient.updateSettings(patch)
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleSaveSnapshot = async (): Promise<void> => {
    const dateStr = form.date.trim()
    const timeStr = form.time.trim()
    const recordedAt = timeStr ? `${dateStr}T${timeStr}` : dateStr
    if (!isValidRecordedAt(recordedAt)) {
      setDialogError('Please enter a valid date and time.')
      return
    }

    const weightRaw = form.weight.trim()
    const weight = weightRaw ? Number(weightRaw) : null
    if (weight !== null && (!Number.isFinite(weight) || weight <= 0)) {
      setDialogError('Weight must be a positive number.')
      return
    }

    const bfRaw = form.bodyFatPct.trim()
    const bodyFatPct = bfRaw ? Number(bfRaw) : null
    if (bodyFatPct !== null && (!Number.isFinite(bodyFatPct) || bodyFatPct <= 0 || bodyFatPct >= 100)) {
      setDialogError('Body fat % must be between 0 and 100.')
      return
    }

    let hasMeasurement = false
    const measurementsPayload: Partial<BodyMeasurements> = { unit: settings.lengthUnit }
    for (const key of MEASUREMENT_KEYS) {
      const raw = (form.measurements[key] ?? '').trim()
      if (!raw) continue
      const num = Number(raw)
      if (!Number.isFinite(num) || num <= 0) {
        setDialogError(`${MEASUREMENT_LABELS[key]} must be a positive number.`)
        return
      }
      measurementsPayload[key] = num
      hasMeasurement = true
    }

    const customMetricsPayload: CustomMetricValue[] = []
    for (const row of form.customMetrics) {
      const label = row.label.trim()
      const valRaw = row.value.trim()
      if (!label && !valRaw) continue
      if (!label) {
        setDialogError('Every custom metric needs a label.')
        return
      }
      const num = Number(valRaw)
      if (!valRaw || !Number.isFinite(num)) {
        setDialogError(`Custom metric "${label}" needs a valid numeric value.`)
        return
      }
      customMetricsPayload.push({
        label,
        value: num,
        unit: row.unit.trim()
      })
    }

    const notes = form.notes.trim() || null
    if (
      weight === null &&
      bodyFatPct === null &&
      !hasMeasurement &&
      customMetricsPayload.length === 0 &&
      notes === null
    ) {
      setDialogError('Record at least one metric or note for this snapshot.')
      return
    }

    setBusy(true)
    setDialogError(null)
    try {
      const payload = {
        recordedAt,
        weight,
        weightUnit: settings.weightUnit,
        bodyFatPct,
        measurements: hasMeasurement ? measurementsPayload : null,
        customMetrics: customMetricsPayload.length > 0 ? customMetricsPayload : null,
        notes
      }
      if (form.editingId) {
        await rpcClient.updateSnapshot(form.editingId, payload)
      } else {
        await rpcClient.createSnapshot(payload)
      }
      setFormOpen(false)
      onChanged()
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="gym-progress-scroll">
      {error && <Banner tone="err">{error}</Banner>}

      {/* Unit Preferences Bar */}
      <div className="gym-surface-card gym-progress-toolbar">
        <div className="gym-progress-units">
          <label className="gym-inline-field">
            <span className="gym-muted">Weight unit</span>
            <Select
              controlSize="sm"
              aria-label="Weight unit"
              value={settings.weightUnit}
              onChange={(e) =>
                void handleUpdateUnits({ weightUnit: e.target.value as WeightUnit })
              }
            >
              <option value="kg">kg</option>
              <option value="lb">lb</option>
            </Select>
          </label>
          <label className="gym-inline-field">
            <span className="gym-muted">Length unit</span>
            <Select
              controlSize="sm"
              aria-label="Length unit"
              value={settings.lengthUnit}
              onChange={(e) =>
                void handleUpdateUnits({ lengthUnit: e.target.value as LengthUnit })
              }
            >
              <option value="cm">cm</option>
              <option value="in">in</option>
            </Select>
          </label>
        </div>
        <Button
          variant="primary"
          size="sm"
          icon="plus"
          onClick={() => {
            setForm(emptySnapshotForm())
            setDialogError(null)
            setFormOpen(true)
          }}
        >
          Record Snapshot
        </Button>
      </div>

      {/* Progress Over Time Chart */}
      <div className="gym-surface-card">
        <div className="gym-section-row">
          <div>
            <span className="gym-section-label">Progress Over Time</span>
            {activeMetric && (
              <div className="gym-progress-metric-summary">
                <span className="gym-kpi-value">
                  {activeMetric.latestValue}
                  {activeMetric.unit ? ` ${activeMetric.unit}` : ''}
                </span>
                {activeMetric.delta !== null ? (
                  <Badge tone={activeMetric.delta === 0 ? 'neutral' : 'accent'}>
                    {activeMetric.delta > 0 ? '+' : ''}
                    {activeMetric.delta}
                    {activeMetric.unit ? ` ${activeMetric.unit}` : ''} since first
                  </Badge>
                ) : (
                  <span className="gym-muted">Baseline snapshot</span>
                )}
              </div>
            )}
          </div>
          {metricOptions.length > 0 && (
            <Select
              controlSize="sm"
              aria-label="Select metric to plot"
              value={activeMetric?.key ?? ''}
              onChange={(e) => setSelectedMetricKey(e.target.value)}
            >
              {metricOptions.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.label}
                  {opt.unit ? ` (${opt.unit})` : ''}
                </option>
              ))}
            </Select>
          )}
        </div>

        <TrendLineChart
          primarySeries={chartSeries}
          unit={activeMetric?.unit ?? ''}
          yLabel={activeMetric?.label ?? 'Metric Progress'}
          emptyLabel="Record snapshots with weight, body volumes, or custom metrics to track progress over time."
        />
      </div>

      {/* Individual Snapshots List */}
      <div className="gym-surface-card">
        <div className="gym-section-row">
          <span className="gym-section-label">Snapshots ({sortedSnapshots.length})</span>
        </div>

        {sortedSnapshots.length === 0 ? (
          <div className="gym-muted-empty">
            No snapshots yet. Click <strong>Record Snapshot</strong> to save your current weight,
            measurements, or custom metrics.
          </div>
        ) : (
          <div className="gym-snapshot-list">
            {sortedSnapshots.map((snap) => {
              const displayWeight =
                snap.weight != null
                  ? convertWeight(
                      snap.weight,
                      snap.weightUnit ?? settings.weightUnit,
                      settings.weightUnit
                    )
                  : null
              const measurementBadges: Array<{ key: MeasurementKey; label: string; val: number }> =
                []
              if (snap.measurements) {
                for (const key of MEASUREMENT_KEYS) {
                  const raw = snap.measurements[key]
                  if (typeof raw === 'number' && Number.isFinite(raw)) {
                    measurementBadges.push({
                      key,
                      label: MEASUREMENT_LABELS[key],
                      val: convertLength(raw, snap.measurements.unit, settings.lengthUnit)
                    })
                  }
                }
              }

              return (
                <article key={snap.id} className="gym-snapshot-card">
                  <div className="gym-snapshot-card-head">
                    <strong className="gym-snapshot-timestamp">
                      {formatSnapshotTimestamp(snap.recordedAt)}
                    </strong>
                    <div className="gym-detail-actions">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setForm(formFromSnapshot(snap, settings))
                          setDialogError(null)
                          setFormOpen(true)
                        }}
                      >
                        Edit
                      </Button>
                      <IconButton
                        icon="trash"
                        size="sm"
                        variant="danger"
                        aria-label={`Delete snapshot ${snap.recordedAt}`}
                        onClick={() => setDeleteTarget(snap)}
                      />
                    </div>
                  </div>

                  <div className="gym-snapshot-metrics">
                    {displayWeight !== null && (
                      <Badge tone="accent">
                        Weight: {displayWeight} {settings.weightUnit}
                      </Badge>
                    )}
                    {snap.bodyFatPct != null && (
                      <Badge tone="neutral">Body Fat: {snap.bodyFatPct}%</Badge>
                    )}
                    {measurementBadges.map((m) => (
                      <Badge key={m.key} tone="neutral">
                        {m.label}: {m.val} {settings.lengthUnit}
                      </Badge>
                    ))}
                    {(snap.customMetrics ?? []).map((cm, idx) => (
                      <Badge key={`${cm.label}-${idx}`} tone="neutral">
                        {cm.label}: {cm.value}
                        {cm.unit ? ` ${cm.unit}` : ''}
                      </Badge>
                    ))}
                  </div>

                  {snap.notes && <p className="gym-session-notes">{snap.notes}</p>}
                </article>
              )
            })}
          </div>
        )}
      </div>

      {/* Add / Edit Snapshot Dialog */}
      <Dialog
        open={formOpen}
        onClose={() => setFormOpen(false)}
        size="md"
        ariaLabel={form.editingId ? 'Edit Progress Snapshot' : 'New Progress Snapshot'}
        className="gym-dialog pf-sheet-controls"
      >
        <h2 className="pf-dialog-title">
          {form.editingId ? 'Edit Snapshot' : 'New Snapshot'}
        </h2>
        {dialogError && <Banner tone="err">{dialogError}</Banner>}

        <div className="gym-dialog-scroll-body">
          <FormGrid className="gym-grid-2">
            <Field label="Date">
              <Input
                type="date"
                name="snapshotDate"
                aria-label="Snapshot date"
                value={form.date}
                onChange={(e) => setForm({ ...form, date: e.target.value })}
              />
            </Field>
            <Field label="Time">
              <Input
                type="time"
                name="snapshotTime"
                aria-label="Snapshot time"
                value={form.time}
                onChange={(e) => setForm({ ...form, time: e.target.value })}
              />
            </Field>
            <Field label={`Weight (${settings.weightUnit})`}>
              <Input
                type="number"
                step="0.1"
                name="snapshotWeight"
                aria-label="Snapshot weight"
                placeholder="e.g. 75.5"
                value={form.weight}
                onChange={(e) => setForm({ ...form, weight: e.target.value })}
              />
            </Field>
            <Field label="Body Fat % (optional)">
              <Input
                type="number"
                step="0.1"
                name="snapshotBodyFat"
                aria-label="Snapshot body fat"
                placeholder="e.g. 14.5"
                value={form.bodyFatPct}
                onChange={(e) => setForm({ ...form, bodyFatPct: e.target.value })}
              />
            </Field>
          </FormGrid>

          <div className="gym-form-section">
            <span className="gym-section-label">
              Body Volumes / Measurements (optional · {settings.lengthUnit})
            </span>
            <FormGrid className="gym-grid-3">
              {MEASUREMENT_KEYS.map((key) => (
                <Field key={key} label={MEASUREMENT_LABELS[key]}>
                  <Input
                    type="number"
                    step="0.1"
                    name={`meas_${key}`}
                    aria-label={MEASUREMENT_LABELS[key]}
                    value={form.measurements[key] ?? ''}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        measurements: {
                          ...form.measurements,
                          [key]: e.target.value
                        }
                      })
                    }
                  />
                </Field>
              ))}
            </FormGrid>
          </div>

          <div className="gym-form-section">
            <div className="gym-section-row">
              <span className="gym-section-label">Custom Metrics (optional)</span>
              <Button
                variant="ghost"
                size="sm"
                icon="plus"
                onClick={() =>
                  setForm((prev) => ({
                    ...prev,
                    customMetrics: [...prev.customMetrics, { label: '', value: '', unit: '' }]
                  }))
                }
              >
                Add Metric
              </Button>
            </div>
            {form.customMetrics.length === 0 ? (
              <span className="gym-muted">
                Add any extra numbers you want to track (e.g. Resting HR, Grip Strength).
              </span>
            ) : (
              <div className="gym-custom-metrics-list">
                {form.customMetrics.map((row, idx) => (
                  <div key={idx} className="gym-custom-metric-row">
                    <Input
                      controlSize="sm"
                      aria-label={`Custom metric ${idx + 1} label`}
                      placeholder="Label (e.g. Resting HR)"
                      value={row.label}
                      onChange={(e) => {
                        const next = [...form.customMetrics]
                        next[idx] = { ...row, label: e.target.value }
                        setForm({ ...form, customMetrics: next })
                      }}
                    />
                    <Input
                      controlSize="sm"
                      type="number"
                      step="0.1"
                      aria-label={`Custom metric ${idx + 1} value`}
                      placeholder="Value"
                      value={row.value}
                      onChange={(e) => {
                        const next = [...form.customMetrics]
                        next[idx] = { ...row, value: e.target.value }
                        setForm({ ...form, customMetrics: next })
                      }}
                    />
                    <Input
                      controlSize="sm"
                      aria-label={`Custom metric ${idx + 1} unit`}
                      placeholder="Unit"
                      value={row.unit}
                      onChange={(e) => {
                        const next = [...form.customMetrics]
                        next[idx] = { ...row, unit: e.target.value }
                        setForm({ ...form, customMetrics: next })
                      }}
                    />
                    <IconButton
                      icon="close"
                      size="sm"
                      aria-label={`Remove custom metric ${idx + 1}`}
                      onClick={() =>
                        setForm({
                          ...form,
                          customMetrics: form.customMetrics.filter((_, i) => i !== idx)
                        })
                      }
                    />
                  </div>
                ))}
              </div>
            )}
          </div>

          <Field label="Notes (optional)">
            <Textarea
              rows={2}
              aria-label="Snapshot notes"
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              placeholder="Morning fasted, post-deload, etc."
            />
          </Field>
        </div>

        <div className="pf-dialog-actions gym-dialog-footer-actions">
          <Button variant="ghost" onClick={() => setFormOpen(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void handleSaveSnapshot()} disabled={busy}>
            Save Snapshot
          </Button>
        </div>
      </Dialog>

      {deleteTarget && (
        <ConfirmDialog
          request={{
            title: 'Delete Snapshot?',
            detail: `Delete progress snapshot from ${formatSnapshotTimestamp(deleteTarget.recordedAt)}? This cannot be undone.`,
            confirmLabel: 'Delete',
            cancelLabel: 'Cancel',
            danger: true
          }}
          onResult={async (confirmed) => {
            const target = deleteTarget
            setDeleteTarget(null)
            if (!confirmed) return
            try {
              await rpcClient.deleteSnapshot(target.id)
              onChanged()
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err))
            }
          }}
        />
      )}
    </div>
  )
}
