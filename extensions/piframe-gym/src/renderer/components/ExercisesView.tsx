import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  Field,
  FormGrid,
  IconButton,
  Input,
  LoadingState,
  SearchInput,
  Select,
  Textarea
} from '@piframe/ui/react'
import {
  EQUIPMENT_LABELS,
  MOVEMENT_LABELS,
  MUSCLE_LABELS
} from '../../shared/exercise-catalog'
import {
  EQUIPMENT_KINDS,
  LOAD_MODES,
  MOVEMENT_PATTERNS,
  MUSCLE_GROUPS,
  type EquipmentKind,
  type Exercise,
  type ExerciseHistoryView,
  type GymSettings,
  type LoadMode,
  type MovementPattern,
  type MuscleGroup
} from '../../shared/types'
import type { GymRpcClient } from '../rpc-client'
import {
  ExerciseImage,
  MAX_EXERCISE_IMAGE_BYTES,
  primeExerciseImageCache,
  readFileAsDataUrl,
  resolveUploadFilename
} from './ExerciseImage'
import { TrendLineChart, type ChartPoint } from './SvgCharts'

type ChartMetric = 'weight' | 'e1rm' | 'volume'

interface ExerciseFormState {
  editingId: string | null
  name: string
  primaryMuscle: MuscleGroup
  secondaryMuscles: MuscleGroup[]
  equipment: EquipmentKind
  movementPattern: MovementPattern
  loadMode: LoadMode
  perHand: boolean
  instructions: string
  notes: string
  existingImagePath?: string
  stagedImage: { filename: string; dataUrl: string } | null
  removeImage: boolean
}

function emptyExerciseForm(): ExerciseFormState {
  return {
    editingId: null,
    name: '',
    primaryMuscle: 'chest',
    secondaryMuscles: [],
    equipment: 'barbell',
    movementPattern: 'horizontal_push',
    loadMode: 'external',
    perHand: false,
    instructions: '',
    notes: '',
    existingImagePath: undefined,
    stagedImage: null,
    removeImage: false
  }
}

function formFromExercise(ex: Exercise): ExerciseFormState {
  return {
    editingId: ex.id,
    name: ex.name,
    primaryMuscle: ex.primaryMuscles[0] ?? 'chest',
    secondaryMuscles: [...ex.secondaryMuscles],
    equipment: ex.equipment,
    movementPattern: ex.movementPattern,
    loadMode: ex.loadMode,
    perHand: Boolean(ex.perHand),
    instructions: ex.instructions ?? '',
    notes: ex.notes ?? '',
    existingImagePath: ex.imagePath,
    stagedImage: null,
    removeImage: false
  }
}

export interface ExercisesViewProps {
  isActive: boolean
  exercises: readonly Exercise[]
  settings: GymSettings
  selectedExerciseId: string | null
  createSeq: number
  externalChangeTick: number
  rpcClient: GymRpcClient
  onSelectExercise: (id: string | null) => void
  onJumpToDate: (date: string) => void
  onChanged: () => void
}

export function ExercisesView({
  isActive,
  exercises,
  settings,
  selectedExerciseId,
  createSeq,
  externalChangeTick,
  rpcClient,
  onSelectExercise,
  onJumpToDate,
  onChanged
}: ExercisesViewProps): JSX.Element {
  const prevCreateSeqRef = useRef(createSeq)
  const historySeqRef = useRef(0)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const [query, setQuery] = useState('')
  const [muscleFilter, setMuscleFilter] = useState<string>('all')
  const [equipmentFilter, setEquipmentFilter] = useState<string>('all')
  const [showArchived, setShowArchived] = useState(false)
  const [chartMetric, setChartMetric] = useState<ChartMetric>('weight')
  const [history, setHistory] = useState<ExerciseHistoryView | null>(null)
  const [loadingHistory, setLoadingHistory] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState<ExerciseFormState>(emptyExerciseForm)
  const [dialogError, setDialogError] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Exercise | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return exercises.filter((ex) => {
      if (!showArchived && ex.archived) return false
      if (muscleFilter !== 'all') {
        const m = muscleFilter as MuscleGroup
        if (!ex.primaryMuscles.includes(m) && !ex.secondaryMuscles.includes(m)) return false
      }
      if (equipmentFilter !== 'all' && ex.equipment !== (equipmentFilter as EquipmentKind)) {
        return false
      }
      if (q && !ex.name.toLowerCase().includes(q) && !ex.equipment.toLowerCase().includes(q)) {
        return false
      }
      return true
    })
  }, [exercises, query, muscleFilter, equipmentFilter, showArchived])

  const activeExercise = useMemo(
    () => exercises.find((e) => e.id === selectedExerciseId) ?? filtered[0] ?? null,
    [exercises, selectedExerciseId, filtered]
  )

  useEffect(() => {
    if (!selectedExerciseId && filtered.length > 0) {
      onSelectExercise(filtered[0].id)
    }
  }, [selectedExerciseId, filtered, onSelectExercise])

  useEffect(() => {
    if (createSeq !== prevCreateSeqRef.current) {
      prevCreateSeqRef.current = createSeq
      setForm(emptyExerciseForm())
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

  useEffect(() => {
    if (!activeExercise || !isActive) return
    const seq = ++historySeqRef.current
    setHistory(null)
    setLoadingHistory(true)
    void rpcClient
      .getExerciseHistory(activeExercise.id)
      .then((res) => {
        if (seq !== historySeqRef.current) return
        setHistory(res)
        setError(null)
        setLoadingHistory(false)
      })
      .catch((err) => {
        if (seq !== historySeqRef.current) return
        setError(err instanceof Error ? err.message : String(err))
        setLoadingHistory(false)
      })
  }, [activeExercise?.id, isActive, externalChangeTick, rpcClient])

  const chartSeries: ChartPoint[] = useMemo(() => {
    if (!history) return []
    if (activeExercise?.loadMode === 'timed') {
      return history.points
        .filter((p) => p.bestDurationSec != null)
        .map((p) => ({
          date: p.date,
          value: p.bestDurationSec!,
          detail: p.sessionTitle
        }))
    }
    if (chartMetric === 'e1rm') {
      return history.points
        .filter((p) => p.topE1RM != null)
        .map((p) => ({
          date: p.date,
          value: p.topE1RM!,
          detail: `${p.topWeight} ${p.weightUnit} top`
        }))
    }
    if (chartMetric === 'weight') {
      return history.points.map((p) => ({
        date: p.date,
        value: p.topWeight,
        detail: `${p.workingSets} sets`
      }))
    }
    return history.points.map((p) => ({
      date: p.date,
      value: p.sessionVolume,
      detail: `${p.workingSets} working sets`
    }))
  }, [history, chartMetric, activeExercise?.loadMode])

  const handlePickImageFile = async (file: File | null | undefined): Promise<void> => {
    if (!file) return
    const filename = resolveUploadFilename(file)
    if (!filename) {
      setDialogError('Unsupported image format. Allowed: PNG, JPEG, WebP, GIF.')
      return
    }
    if (file.size > MAX_EXERCISE_IMAGE_BYTES) {
      setDialogError('Image exceeds the 10 MB size limit.')
      return
    }
    try {
      const dataUrl = await readFileAsDataUrl(file)
      setDialogError(null)
      setForm((prev) => ({
        ...prev,
        stagedImage: { filename, dataUrl },
        removeImage: false
      }))
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleSaveExercise = async (): Promise<void> => {
    const name = form.name.trim()
    if (!name) {
      setDialogError('Exercise name is required.')
      return
    }
    setBusy(true)
    setDialogError(null)
    try {
      const payload = {
        name,
        primaryMuscles: [form.primaryMuscle],
        secondaryMuscles: form.secondaryMuscles.filter((m) => m !== form.primaryMuscle),
        equipment: form.equipment,
        movementPattern: form.movementPattern,
        loadMode: form.loadMode,
        perHand: form.perHand,
        instructions: form.instructions.trim() || undefined,
        notes: form.notes.trim() || undefined
      }
      const saved = form.editingId
        ? await rpcClient.updateExercise(form.editingId, payload)
        : await rpcClient.createExercise(payload)

      if (form.stagedImage) {
        const res = await rpcClient.setExerciseImage(saved.id, {
          filename: form.stagedImage.filename,
          base64: form.stagedImage.dataUrl
        })
        primeExerciseImageCache(res.exercise, form.stagedImage.dataUrl)
      } else if (form.removeImage && form.existingImagePath) {
        await rpcClient.deleteExerciseImage(saved.id)
      }

      setFormOpen(false)
      onSelectExercise(saved.id)
      onChanged()
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="gym-split-layout">
      <aside className="gym-split-sidebar" aria-label="Exercise catalog">
        <SearchInput
          value={query}
          onValueChange={setQuery}
          onClear={() => setQuery('')}
          placeholder="Search exercises..."
          aria-label="Search exercise library"
        />
        <div className="gym-picker-selects">
          <Select
            aria-label="Filter library by muscle"
            value={muscleFilter}
            onChange={(e) => setMuscleFilter(e.target.value)}
          >
            <option value="all">All muscles</option>
            {MUSCLE_GROUPS.map((m) => (
              <option key={m} value={m}>
                {MUSCLE_LABELS[m]}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Filter library by equipment"
            value={equipmentFilter}
            onChange={(e) => setEquipmentFilter(e.target.value)}
          >
            <option value="all">All equipment</option>
            {EQUIPMENT_KINDS.map((eq) => (
              <option key={eq} value={eq}>
                {EQUIPMENT_LABELS[eq]}
              </option>
            ))}
          </Select>
        </div>
        <Checkbox
          label="Show archived"
          checked={showArchived}
          onChange={(e) => setShowArchived(e.target.checked)}
        />

        <div className="gym-sidebar-group">
          {filtered.length === 0 ? (
            <div className="gym-muted-empty">No matching exercises.</div>
          ) : (
            filtered.map((ex) => (
              <button
                key={ex.id}
                type="button"
                className={`gym-sidebar-item${activeExercise?.id === ex.id ? ' is-selected' : ''}`}
                onClick={() => onSelectExercise(ex.id)}
              >
                <div className="gym-sidebar-item-row">
                  <span className="gym-sidebar-item-title">{ex.name}</span>
                  {ex.archived && <Badge tone="warn">Archived</Badge>}
                </div>
                <span className="gym-sidebar-item-meta">
                  {ex.primaryMuscles.map((m) => MUSCLE_LABELS[m]).join(', ')} ·{' '}
                  {EQUIPMENT_LABELS[ex.equipment]}
                </span>
              </button>
            ))
          )}
        </div>
      </aside>

      <div className="gym-split-detail">
        {error && <Banner tone="err">{error}</Banner>}
        {!activeExercise ? (
          <div className="gym-muted-empty">Select an exercise to inspect PRs and history.</div>
        ) : (
          <>
            <div className="gym-detail-header">
              <div>
                <div className="gym-session-title-group">
                  <h3 className="gym-detail-title">{activeExercise.name}</h3>
                  {activeExercise.archived && <Badge tone="warn">Archived</Badge>}
                  {activeExercise.perHand && <Badge tone="neutral">Per Hand</Badge>}
                  {activeExercise.loadMode !== 'external' && (
                    <Badge tone="neutral">{activeExercise.loadMode}</Badge>
                  )}
                </div>
                <div className="gym-muted">
                  {EQUIPMENT_LABELS[activeExercise.equipment]} ·{' '}
                  {MOVEMENT_LABELS[activeExercise.movementPattern]} · Primary:{' '}
                  {activeExercise.primaryMuscles.map((m) => MUSCLE_LABELS[m]).join(', ')}
                  {activeExercise.secondaryMuscles.length > 0
                    ? ` · Secondary: ${activeExercise.secondaryMuscles.map((m) => MUSCLE_LABELS[m]).join(', ')}`
                    : ''}
                </div>
              </div>
              <div className="gym-detail-actions">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setForm(formFromExercise(activeExercise))
                    setDialogError(null)
                    setFormOpen(true)
                  }}
                >
                  Edit
                </Button>
                {activeExercise.archived ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={async () => {
                      try {
                        await rpcClient.updateExercise(activeExercise.id, { archived: false })
                        onChanged()
                      } catch (err) {
                        setError(err instanceof Error ? err.message : String(err))
                      }
                    }}
                  >
                    Restore
                  </Button>
                ) : (
                  <IconButton
                    icon="trash"
                    size="sm"
                    variant="danger"
                    aria-label={`Archive or delete ${activeExercise.name}`}
                    onClick={() => setDeleteTarget(activeExercise)}
                  />
                )}
              </div>
            </div>

            {activeExercise.instructions && (
              <p className="gym-session-notes">{activeExercise.instructions}</p>
            )}

            {activeExercise.imagePath && (
              <div className="gym-exercise-detail-media">
                <ExerciseImage
                  exercise={activeExercise}
                  rpcClient={rpcClient}
                  className="gym-exercise-thumb"
                />
              </div>
            )}

            {loadingHistory && !history ? (
              <LoadingState label="Loading exercise history..." />
            ) : history ? (
              <>
                <div className="gym-kpi-grid">
                  {activeExercise.loadMode === 'timed' ? (
                    <div className="gym-surface-card">
                      <span className="gym-stat-label">Best Duration</span>
                      <span className="gym-kpi-value">
                        {history.prs.bestDurationSec ? `${history.prs.bestDurationSec.value}s` : '—'}
                      </span>
                    </div>
                  ) : (
                    <>
                      <div className="gym-surface-card">
                        <span className="gym-stat-label">
                          {activeExercise.loadMode === 'assisted'
                            ? 'Best Effective Load'
                            : activeExercise.perHand
                              ? 'Best Weight (Per Hand)'
                              : 'Best Weight'}
                        </span>
                        <span className="gym-kpi-value">
                          {history.prs.bestWeight
                            ? `${history.prs.bestWeight.value} ${history.prs.bestWeight.unit}`
                            : '—'}
                        </span>
                        {history.prs.bestWeight && (
                          <span className="gym-muted">
                            {history.prs.bestWeight.weight}×{history.prs.bestWeight.reps} (
                            {history.prs.bestWeight.date})
                          </span>
                        )}
                      </div>
                      <div className="gym-surface-card">
                        <span className="gym-stat-label">Best e1RM</span>
                        <span className="gym-kpi-value">
                          {history.prs.bestE1RM
                            ? `${history.prs.bestE1RM.value} ${history.prs.bestE1RM.unit}`
                            : '—'}
                        </span>
                        {history.prs.bestE1RM && (
                          <span className="gym-muted">
                            {activeExercise.perHand
                              ? `2 × ${history.prs.bestE1RM.weight}`
                              : history.prs.bestE1RM.weight}
                            ×{history.prs.bestE1RM.reps} ({history.prs.bestE1RM.date})
                          </span>
                        )}
                      </div>
                      <div className="gym-surface-card">
                        <span className="gym-stat-label">Best Set Volume</span>
                        <span className="gym-kpi-value">
                          {history.prs.bestSetVolume
                            ? `${history.prs.bestSetVolume.value} ${history.prs.bestSetVolume.unit}`
                            : '—'}
                        </span>
                      </div>
                    </>
                  )}
                  <div className="gym-surface-card">
                    <span className="gym-stat-label">Completed Sessions</span>
                    <span className="gym-kpi-value">{history.prs.totalCompletedSessions}</span>
                    <span className="gym-muted">
                      {history.prs.lastPerformedDate
                        ? `Last: ${history.prs.lastPerformedDate}`
                        : 'Not performed yet'}
                    </span>
                  </div>
                </div>

                <div className="gym-surface-card">
                  <div className="gym-section-row">
                    <span className="gym-section-label">Progression Chart</span>
                    {activeExercise.loadMode !== 'timed' && (
                      <div className="gym-detail-actions">
                        <Button
                          variant={chartMetric === 'weight' ? 'secondary' : 'ghost'}
                          size="sm"
                          onClick={() => setChartMetric('weight')}
                        >
                          Top Weight
                        </Button>
                        <Button
                          variant={chartMetric === 'e1rm' ? 'secondary' : 'ghost'}
                          size="sm"
                          onClick={() => setChartMetric('e1rm')}
                        >
                          e1RM
                        </Button>
                        <Button
                          variant={chartMetric === 'volume' ? 'secondary' : 'ghost'}
                          size="sm"
                          onClick={() => setChartMetric('volume')}
                        >
                          Session Volume
                        </Button>
                      </div>
                    )}
                  </div>
                  <TrendLineChart
                    primarySeries={chartSeries}
                    unit={activeExercise.loadMode === 'timed' ? 'sec' : settings.weightUnit}
                    yLabel={
                      activeExercise.loadMode === 'timed'
                        ? 'Duration'
                        : chartMetric === 'e1rm'
                          ? 'Estimated 1RM'
                          : chartMetric === 'weight'
                            ? 'Top Working Weight'
                            : 'Session Tonnage'
                    }
                    emptyLabel="Complete at least one workout with this exercise to plot progression."
                  />
                </div>

                <div className="gym-surface-card">
                  <span className="gym-section-label">Recent Session History</span>
                  {history.points.length === 0 ? (
                    <span className="gym-muted">No completed sessions logged yet.</span>
                  ) : (
                    <table className="gym-sets-table">
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Session</th>
                          <th>Working Sets</th>
                          <th>Top Weight</th>
                          <th>Top e1RM</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[...history.points].reverse().map((pt) => (
                          <tr key={`${pt.date}-${pt.sessionId}`}>
                            <td>
                              <button
                                type="button"
                                className="gym-exercise-link"
                                onClick={() => onJumpToDate(pt.date)}
                              >
                                {pt.date}
                              </button>
                            </td>
                            <td>{pt.sessionTitle}</td>
                            <td>
                              {pt.sets
                                .filter((s) => s.completed)
                                .map((s) =>
                                  activeExercise.loadMode === 'timed'
                                    ? `${s.durationSec ?? 0}s`
                                    : `${s.weight}×${s.reps}`
                                )
                                .join(', ')}
                            </td>
                            <td>
                              {activeExercise.loadMode === 'timed'
                                ? pt.bestDurationSec != null
                                  ? `${pt.bestDurationSec}s`
                                  : '—'
                                : `${pt.topWeight} ${pt.weightUnit}`}
                            </td>
                            <td>{pt.topE1RM != null ? `${pt.topE1RM} ${pt.weightUnit}` : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </>
            ) : null}
          </>
        )}
      </div>

      <Dialog
        open={formOpen}
        onClose={() => setFormOpen(false)}
        size="md"
        ariaLabel={form.editingId ? 'Edit Exercise' : 'New Exercise'}
        className="gym-dialog pf-sheet-controls"
      >
        <h2 className="pf-dialog-title">{form.editingId ? 'Edit Exercise' : 'New Exercise'}</h2>
        {dialogError && <Banner tone="err">{dialogError}</Banner>}
        <div className="gym-dialog-scroll-body">
          <FormGrid className="gym-grid-2">
            <Field label="Exercise Name">
              <Input
                name="exerciseName"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="Seal Row"
              />
            </Field>
            <Field label="Primary Muscle">
              <Select
                aria-label="Primary muscle"
                value={form.primaryMuscle}
                onChange={(e) =>
                  setForm({ ...form, primaryMuscle: e.target.value as MuscleGroup })
                }
              >
                {MUSCLE_GROUPS.map((m) => (
                  <option key={m} value={m}>
                    {MUSCLE_LABELS[m]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Equipment">
              <Select
                aria-label="Exercise equipment"
                value={form.equipment}
                onChange={(e) =>
                  setForm({ ...form, equipment: e.target.value as EquipmentKind })
                }
              >
                {EQUIPMENT_KINDS.map((eq) => (
                  <option key={eq} value={eq}>
                    {EQUIPMENT_LABELS[eq]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Movement Pattern">
              <Select
                aria-label="Movement pattern"
                value={form.movementPattern}
                onChange={(e) =>
                  setForm({ ...form, movementPattern: e.target.value as MovementPattern })
                }
              >
                {MOVEMENT_PATTERNS.map((mp) => (
                  <option key={mp} value={mp}>
                    {MOVEMENT_LABELS[mp]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Load Mode">
              <Select
                aria-label="Load mode"
                value={form.loadMode}
                onChange={(e) => setForm({ ...form, loadMode: e.target.value as LoadMode })}
              >
                {LOAD_MODES.map((lm) => (
                  <option key={lm} value={lm}>
                    {lm}
                  </option>
                ))}
              </Select>
            </Field>
          </FormGrid>

          <div className="gym-form-section">
            <span className="gym-section-label">Secondary Muscles</span>
            <div className="gym-picker-row-muscles">
              {MUSCLE_GROUPS.filter((m) => m !== form.primaryMuscle).map((m) => {
                const active = form.secondaryMuscles.includes(m)
                return (
                  <Button
                    key={m}
                    variant={active ? 'secondary' : 'ghost'}
                    size="sm"
                    onClick={() =>
                      setForm((prev) => ({
                        ...prev,
                        secondaryMuscles: active
                          ? prev.secondaryMuscles.filter((x) => x !== m)
                          : [...prev.secondaryMuscles, m]
                      }))
                    }
                  >
                    {MUSCLE_LABELS[m]}
                  </Button>
                )
              })}
            </div>
          </div>

          <div className="gym-form-section">
            <Checkbox
              label="Paired per-hand load (e.g. dumbbells — tonnage doubles entered weight)"
              checked={form.perHand}
              onChange={(e) => setForm({ ...form, perHand: e.target.checked })}
            />
          </div>

          <div className="gym-form-section">
            <span className="gym-section-label">Exercise Image (optional)</span>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              aria-label="Upload exercise image"
              className="gym-sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0]
                void handlePickImageFile(file)
                e.target.value = ''
              }}
            />
            <div
              className="gym-image-upload-box"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                const file = Array.from(e.dataTransfer.files).find((f) =>
                  f.type.startsWith('image/')
                )
                void handlePickImageFile(file)
              }}
            >
              {form.stagedImage ? (
                <img
                  src={form.stagedImage.dataUrl}
                  alt="Exercise preview"
                  className="gym-exercise-thumb gym-exercise-thumb--dialog"
                />
              ) : !form.removeImage && form.editingId && form.existingImagePath && activeExercise ? (
                <ExerciseImage
                  exercise={activeExercise}
                  rpcClient={rpcClient}
                  clickable={false}
                  className="gym-exercise-thumb gym-exercise-thumb--dialog"
                />
              ) : (
                <span className="gym-muted">
                  Optional reference photo (PNG, JPEG, WebP, GIF). Shown beside sets during
                  workouts.
                </span>
              )}
              <div className="gym-detail-actions">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                >
                  {form.stagedImage || (!form.removeImage && form.existingImagePath)
                    ? 'Change Image'
                    : 'Upload Image'}
                </Button>
                {(form.stagedImage || (!form.removeImage && form.existingImagePath)) && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setForm((prev) => ({
                        ...prev,
                        stagedImage: null,
                        removeImage: true
                      }))
                    }
                  >
                    Remove Image
                  </Button>
                )}
              </div>
            </div>
          </div>

          <Field label="Form Cues / Instructions">
            <Textarea
              rows={2}
              value={form.instructions}
              onChange={(e) => setForm({ ...form, instructions: e.target.value })}
            />
          </Field>
        </div>
        <div className="pf-dialog-actions gym-dialog-footer-actions">
          <Button variant="ghost" onClick={() => setFormOpen(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void handleSaveExercise()} disabled={busy}>
            Save Exercise
          </Button>
        </div>
      </Dialog>

      {deleteTarget && (
        <ConfirmDialog
          request={{
            title: deleteTarget.isBuiltIn ? 'Archive Exercise?' : 'Delete Exercise?',
            detail: deleteTarget.isBuiltIn
              ? `Archive "${deleteTarget.name}" from pickers? You can restore it anytime.`
              : `Delete "${deleteTarget.name}"? If referenced by past workouts or programs, it will be archived instead.`,
            confirmLabel: deleteTarget.isBuiltIn ? 'Archive' : 'Delete',
            cancelLabel: 'Cancel',
            danger: true
          }}
          onResult={async (confirmed) => {
            const target = deleteTarget
            setDeleteTarget(null)
            if (!confirmed) return
            try {
              await rpcClient.deleteExercise(target.id)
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
