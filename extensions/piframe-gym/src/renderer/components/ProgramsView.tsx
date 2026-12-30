import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import {
  Badge,
  Banner,
  Button,
  ConfirmDialog,
  DatePicker,
  Dialog,
  Field,
  FormGrid,
  IconButton,
  Input,
  Select,
  Textarea
} from '@piframe/ui/react'
import { MUSCLE_LABELS, OBJECTIVE_LABELS, OBJECTIVE_SHORT_LABELS } from '../../shared/exercise-catalog'
import {
  computeProgramWeeklyVolume,
  getWeekBounds,
  isValidCalendarDate
} from '../../shared/gym-calc'
import {
  PROGRAM_STATUSES,
  PROGRESSION_MODELS,
  TRAINING_OBJECTIVES,
  type Exercise,
  type GymProfile,
  type ProgramDayInput,
  type ProgramStatus,
  type ProgramWithVolume,
  type ProgressionModel,
  type TrainingObjective,
  type TrainingProgram
} from '../../shared/types'
import type { GymRpcClient } from '../rpc-client'
import { ExercisePickerDialog } from './ExercisePickerDialog'

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const PROGRESSION_LABELS: Record<ProgressionModel, string> = {
  double_progression: 'Double Progression',
  linear_load: 'Linear Load',
  rpe_based: 'RIR / RPE Autoregulated',
  custom: 'Custom (Reference Only)'
}

interface ProgramDraft {
  editingId: string | null // null = creating new
  name: string
  description: string
  objective: TrainingObjective
  status: ProgramStatus
  weeksCount: number
  deloadWeek: number | null
  startDate: string
  progressionModel: ProgressionModel
  days: ProgramDayInput[]
}

function makeDraftFromProgram(p: TrainingProgram): ProgramDraft {
  return {
    editingId: p.id,
    name: p.name,
    description: p.description ?? '',
    objective: p.objective,
    status: p.status,
    weeksCount: p.weeksCount,
    deloadWeek: p.deloadWeek,
    startDate: p.startDate ?? '',
    progressionModel: p.progressionModel,
    days: p.days.map((d) => ({
      id: d.id,
      name: d.name,
      weekday: d.weekday ?? null,
      notes: d.notes,
      exercises: d.exercises.map((s) => ({ ...s }))
    }))
  }
}

function makeNewDraft(profile: GymProfile): ProgramDraft {
  return {
    editingId: null,
    name: '',
    description: '',
    objective: profile.objective,
    status: 'draft',
    weeksCount: 6,
    deloadWeek: 6,
    startDate: '',
    progressionModel: 'double_progression',
    days: [
      {
        name: 'Day 1',
        weekday: 1,
        exercises: []
      }
    ]
  }
}

export interface ProgramsViewProps {
  isActive: boolean
  programs: readonly ProgramWithVolume[]
  exercises: readonly Exercise[]
  profile: GymProfile
  selectedProgramId: string | null
  selectedDate: string
  createSeq: number
  rpcClient: GymRpcClient
  onSelectProgram: (id: string | null) => void
  onStartDayOnDate: (date: string) => void
  onChanged: () => void
}

export function ProgramsView({
  isActive,
  programs,
  exercises,
  profile,
  selectedProgramId,
  selectedDate,
  createSeq,
  rpcClient,
  onSelectProgram,
  onStartDayOnDate,
  onChanged
}: ProgramsViewProps): JSX.Element {
  const prevCreateSeqRef = useRef(createSeq)
  const [draft, setDraft] = useState<ProgramDraft | null>(null)
  const [draftDirty, setDraftDirty] = useState(false)
  const [pendingSwitchProgramId, setPendingSwitchProgramId] = useState<string | null>(null)
  const [pickerDayIndex, setPickerDayIndex] = useState<number | null>(null)
  const [scheduleOpen, setScheduleOpen] = useState(false)
  const [scheduleError, setScheduleError] = useState<string | null>(null)
  const [scheduleWeekStart, setScheduleWeekStart] = useState<string>(
    () => getWeekBounds(selectedDate, profile.weekStartsOn).start
  )
  const [deleteTarget, setDeleteTarget] = useState<TrainingProgram | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [infoMsg, setInfoMsg] = useState<string | null>(null)

  const updateDraft = (next: ProgramDraft): void => {
    setDraft(next)
    setDraftDirty(true)
  }

  const exerciseMap = useMemo(() => new Map(exercises.map((e) => [e.id, e])), [exercises])

  // Auto-select first program when nothing is selected
  useEffect(() => {
    if (!selectedProgramId && programs.length > 0 && !draft) {
      onSelectProgram(programs[0].program.id)
    }
  }, [selectedProgramId, programs, draft, onSelectProgram])

  // Respond to "+ New Program" header trigger
  useEffect(() => {
    if (createSeq !== prevCreateSeqRef.current) {
      prevCreateSeqRef.current = createSeq
      setDraft(makeNewDraft(profile))
      setDraftDirty(false)
      setError(null)
      setInfoMsg(null)
    }
  }, [createSeq, profile])

  // Dismiss transient portaled dialogs if sheet parks (preserving draft!)
  useEffect(() => {
    if (!isActive) {
      setPickerDayIndex(null)
      setScheduleOpen(false)
      setDeleteTarget(null)
      setPendingSwitchProgramId(null)
    }
  }, [isActive])

  const selectedItem = useMemo(
    () => programs.find((p) => p.program.id === selectedProgramId) ?? programs[0] ?? null,
    [programs, selectedProgramId]
  )

  const liveDraftVolume = useMemo(() => {
    if (!draft) return null
    const synthetic: TrainingProgram = {
      version: 1,
      id: draft.editingId ?? 'draft',
      slug: 'draft',
      name: draft.name || 'Draft',
      objective: draft.objective,
      status: draft.status,
      weeksCount: draft.weeksCount,
      deloadWeek: draft.deloadWeek,
      startDate: draft.startDate || null,
      progressionModel: draft.progressionModel,
      days: draft.days.map((d, idx) => ({
        id: d.id ?? `d-${idx}`,
        name: d.name,
        weekday: d.weekday ?? null,
        exercises: d.exercises.map((s, sIdx) => ({
          id: s.id ?? `s-${sIdx}`,
          exerciseId: s.exerciseId,
          targetSets: s.targetSets,
          repRangeMin: s.repRangeMin,
          repRangeMax: s.repRangeMax,
          targetRir: s.targetRir ?? 2,
          restSec: s.restSec ?? 120
        }))
      })),
      createdAt: '',
      updatedAt: ''
    }
    return computeProgramWeeklyVolume(synthetic, exerciseMap, profile)
  }, [draft, exerciseMap, profile])

  const groupedPrograms = useMemo(() => {
    const groups: Array<{ status: ProgramStatus; label: string; items: ProgramWithVolume[] }> = [
      { status: 'active', label: 'Active', items: [] },
      { status: 'draft', label: 'Drafts', items: [] },
      { status: 'completed', label: 'Completed', items: [] },
      { status: 'archived', label: 'Archived', items: [] }
    ]
    for (const item of programs) {
      const g = groups.find((x) => x.status === item.program.status)
      if (g) g.items.push(item)
    }
    return groups.filter((g) => g.items.length > 0)
  }, [programs])

  const handleSaveDraft = async (): Promise<void> => {
    if (!draft) return
    const name = draft.name.trim()
    if (!name) {
      setError('Program name is required.')
      return
    }
    if (draft.startDate && !isValidCalendarDate(draft.startDate)) {
      setError('Start date must be a valid YYYY-MM-DD date.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const payload = {
        name,
        description: draft.description.trim() || undefined,
        objective: draft.objective,
        status: draft.status,
        weeksCount: draft.weeksCount,
        deloadWeek: draft.deloadWeek,
        startDate: draft.startDate.trim() || null,
        progressionModel: draft.progressionModel,
        days: draft.days
      }
      const saved = draft.editingId
        ? await rpcClient.updateProgram(draft.editingId, payload)
        : await rpcClient.createProgram(payload)
      setDraft(null)
      setDraftDirty(false)
      onSelectProgram(saved.program.id)
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleActivate = async (prog: TrainingProgram): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await rpcClient.updateProgram(prog.id, { status: 'active' })
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleDuplicate = async (prog: TrainingProgram): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const created = await rpcClient.createProgram({
        name: `${prog.name} (Copy)`,
        description: prog.description,
        objective: prog.objective,
        status: 'draft',
        weeksCount: prog.weeksCount,
        deloadWeek: prog.deloadWeek,
        startDate: null,
        progressionModel: prog.progressionModel,
        days: prog.days.map((d) => ({
          name: d.name,
          weekday: d.weekday ?? null,
          notes: d.notes,
          exercises: d.exercises.map((s) => ({
            exerciseId: s.exerciseId,
            targetSets: s.targetSets,
            repRangeMin: s.repRangeMin,
            repRangeMax: s.repRangeMax,
            targetRir: s.targetRir,
            restSec: s.restSec,
            supersetGroup: s.supersetGroup,
            progressionIncrement: s.progressionIncrement,
            incrementUnit: s.incrementUnit,
            notes: s.notes
          }))
        }))
      })
      onSelectProgram(created.program.id)
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleStartDay = async (programId: string, dayId: string): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await rpcClient.startProgramWorkout({
        programId,
        programDayId: dayId,
        date: selectedDate,
        status: 'planned'
      })
      onChanged()
      onStartDayOnDate(selectedDate)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const activeVolume = liveDraftVolume ?? selectedItem?.weeklyVolume ?? []
  const visibleVolume = activeVolume.filter((v) => v.sets > 0)

  return (
    <div className="gym-split-layout">
      <aside className="gym-split-sidebar" aria-label="Training programs list">
        {groupedPrograms.length === 0 ? (
          <div className="gym-muted-empty">No programs yet. Click + New Program to create one.</div>
        ) : (
          groupedPrograms.map((group) => (
            <div key={group.status} className="gym-sidebar-group">
              <div className="gym-section-label">{group.label}</div>
              {group.items.map(({ program }) => {
                const selected = !draft && selectedItem?.program.id === program.id
                return (
                  <button
                    key={program.id}
                    type="button"
                    className={`gym-sidebar-item${selected ? ' is-selected' : ''}`}
                    onClick={() => {
                      if (draft && draftDirty) {
                        setPendingSwitchProgramId(program.id)
                        return
                      }
                      setDraft(null)
                      setDraftDirty(false)
                      onSelectProgram(program.id)
                      setInfoMsg(null)
                      setError(null)
                    }}
                  >
                    <div className="gym-sidebar-item-row">
                      <span className="gym-sidebar-item-title">{program.name}</span>
                      {program.status === 'active' && <Badge tone="ok">Active</Badge>}
                    </div>
                    <span className="gym-sidebar-item-meta">
                      {OBJECTIVE_SHORT_LABELS[program.objective]} · {program.days.length} days/wk ·{' '}
                      {program.weeksCount} wks
                    </span>
                  </button>
                )
              })}
            </div>
          ))
        )}
      </aside>

      <div className="gym-split-detail">
        {error && <Banner tone="err">{error}</Banner>}
        {infoMsg && <Banner tone="ok">{infoMsg}</Banner>}

        {draft ? (
          <div className="gym-program-editor">
            <div className="gym-detail-header">
              <h3 className="gym-detail-title">
                {draft.editingId ? 'Edit Program' : 'New Program'}
              </h3>
              <div className="gym-detail-actions">
                <Button variant="ghost" size="sm" onClick={() => setDraft(null)} disabled={busy}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void handleSaveDraft()}
                  disabled={busy}
                >
                  Save Program
                </Button>
              </div>
            </div>

            <div className="gym-surface-card">
              <FormGrid className="gym-grid-2">
                <Field label="Program Name">
                  <Input
                    name="programName"
                    value={draft.name}
                    onChange={(e) => updateDraft({ ...draft, name: e.target.value })}
                    placeholder="Upper / Lower Hypertrophy"
                  />
                </Field>
                <Field label="Objective">
                  <Select
                    aria-label="Program objective"
                    value={draft.objective}
                    onChange={(e) =>
                      updateDraft({ ...draft, objective: e.target.value as TrainingObjective })
                    }
                  >
                    {TRAINING_OBJECTIVES.map((o) => (
                      <option key={o} value={o}>
                        {OBJECTIVE_LABELS[o]}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Progression Model">
                  <Select
                    aria-label="Progression model"
                    value={draft.progressionModel}
                    onChange={(e) =>
                      updateDraft({ ...draft, progressionModel: e.target.value as ProgressionModel })
                    }
                  >
                    {PROGRESSION_MODELS.map((m) => (
                      <option key={m} value={m}>
                        {PROGRESSION_LABELS[m]}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Status">
                  <Select
                    aria-label="Program status"
                    value={draft.status}
                    onChange={(e) =>
                      updateDraft({ ...draft, status: e.target.value as ProgramStatus })
                    }
                  >
                    {PROGRAM_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s[0].toUpperCase() + s.slice(1)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Weeks Count">
                  <Input
                    name="programWeeksCount"
                    type="number"
                    min="1"
                    max="52"
                    value={String(draft.weeksCount)}
                    onChange={(e) => {
                      const nextWeeks = Math.max(1, Math.min(52, Number(e.target.value) || 1))
                      const nextDeload =
                        draft.deloadWeek != null && draft.deloadWeek > nextWeeks
                          ? nextWeeks
                          : draft.deloadWeek
                      updateDraft({
                        ...draft,
                        weeksCount: nextWeeks,
                        deloadWeek: nextDeload
                      })
                    }}
                  />
                </Field>
                <Field label="Deload Week (optional)">
                  <Input
                    name="programDeloadWeek"
                    type="number"
                    min="1"
                    max={String(draft.weeksCount)}
                    value={draft.deloadWeek != null ? String(draft.deloadWeek) : ''}
                    placeholder="None"
                    onChange={(e) => {
                      const raw = e.target.value.trim()
                      updateDraft({
                        ...draft,
                        deloadWeek: raw
                          ? Math.max(1, Math.min(draft.weeksCount, Number(raw) || 1))
                          : null
                      })
                    }}
                  />
                </Field>
                <Field label="Mesocycle Start Date (YYYY-MM-DD, optional)">
                  <Input
                    name="programStartDate"
                    type="text"
                    value={draft.startDate}
                    placeholder="2026-12-07"
                    onChange={(e) => updateDraft({ ...draft, startDate: e.target.value })}
                  />
                </Field>
              </FormGrid>
              <Field label="Description">
                <Textarea
                  rows={2}
                  value={draft.description}
                  onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                  placeholder="Block notes, focus muscles, progression cues..."
                />
              </Field>
            </div>

            {/* Live Weekly Planned Volume Preview */}
            <div className="gym-surface-card">
              <div className="gym-section-label">Weekly Planned Volume (Live Preview)</div>
              {visibleVolume.length === 0 ? (
                <span className="gym-muted">Add exercises to preview weekly fractional sets.</span>
              ) : (
                <div className="gym-vol-list">
                  {visibleVolume.map((item) => {
                    const maxScale = Math.max(item.targetMax * 1.35, item.sets, 12)
                    return (
                      <div key={item.muscle} className="gym-vol-row">
                        <span>{MUSCLE_LABELS[item.muscle]}</span>
                        <div className="gym-vol-bar-track">
                          <div
                            className="gym-vol-target-band"
                            style={{
                              left: `${(item.targetMin / maxScale) * 100}%`,
                              width: `${((item.targetMax - item.targetMin) / maxScale) * 100}%`
                            }}
                          />
                          <div
                            className={`gym-vol-bar-fill gym-vol-bar-fill--${item.status}`}
                            style={{ width: `${Math.min(100, (item.sets / maxScale) * 100)}%` }}
                          />
                        </div>
                        <span className="gym-vol-value">
                          {item.sets} / {item.targetMin}–{item.targetMax}
                        </span>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {/* Editable Days */}
            <div className="gym-section-row">
              <span className="gym-section-label">Training Days ({draft.days.length})</span>
              <Button
                variant="ghost"
                size="sm"
                icon="plus"
                onClick={() =>
                  setDraft({
                    ...draft,
                    days: [
                      ...draft.days,
                      { name: `Day ${draft.days.length + 1}`, weekday: null, exercises: [] }
                    ]
                  })
                }
              >
                Add Day
              </Button>
            </div>

            {draft.days.map((day, dIdx) => (
              <div key={day.id ?? `draft-day-${dIdx}`} className="gym-surface-card">
                <div className="gym-program-day-head">
                  <Input
                    aria-label={`Day ${dIdx + 1} name`}
                    value={day.name}
                    onChange={(e) => {
                      const nextDays = [...draft.days]
                      nextDays[dIdx] = { ...day, name: e.target.value }
                      setDraft({ ...draft, days: nextDays })
                    }}
                  />
                  <Select
                    aria-label={`Day ${dIdx + 1} weekday`}
                    value={day.weekday != null ? String(day.weekday) : ''}
                    onChange={(e) => {
                      const nextDays = [...draft.days]
                      nextDays[dIdx] = {
                        ...day,
                        weekday: e.target.value === '' ? null : Number(e.target.value)
                      }
                      setDraft({ ...draft, days: nextDays })
                    }}
                  >
                    <option value="">Any day</option>
                    {WEEKDAY_NAMES.map((label, wd) => (
                      <option key={label} value={String(wd)}>
                        {label}
                      </option>
                    ))}
                  </Select>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon="plus"
                    onClick={() => setPickerDayIndex(dIdx)}
                  >
                    Add Exercise
                  </Button>
                  <IconButton
                    icon="trash"
                    size="sm"
                    variant="danger"
                    aria-label={`Remove ${day.name}`}
                    onClick={() =>
                      setDraft({
                        ...draft,
                        days: draft.days.filter((_, idx) => idx !== dIdx)
                      })
                    }
                  />
                </div>

                {day.exercises.length === 0 ? (
                  <span className="gym-muted">No exercises in this day yet.</span>
                ) : (
                  <table className="gym-sets-table">
                    <thead>
                      <tr>
                        <th>Exercise</th>
                        <th>Sets</th>
                        <th>Min</th>
                        <th>Max</th>
                        <th>RIR</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {day.exercises.map((slot, sIdx) => (
                        <tr key={slot.id ?? `slot-${sIdx}`}>
                          <td>{exerciseMap.get(slot.exerciseId)?.name ?? slot.exerciseId}</td>
                          <td>
                            <Input
                              controlSize="sm"
                              type="number"
                              min="1"
                              value={String(slot.targetSets)}
                              onChange={(e) => {
                                const nextDays = [...draft.days]
                                const slots = [...day.exercises]
                                slots[sIdx] = {
                                  ...slot,
                                  targetSets: Math.max(1, Number(e.target.value) || 1)
                                }
                                nextDays[dIdx] = { ...day, exercises: slots }
                                setDraft({ ...draft, days: nextDays })
                              }}
                            />
                          </td>
                          <td>
                            <Input
                              controlSize="sm"
                              type="number"
                              min="1"
                              value={String(slot.repRangeMin)}
                              onChange={(e) => {
                                const nextDays = [...draft.days]
                                const slots = [...day.exercises]
                                const min = Math.max(1, Number(e.target.value) || 1)
                                slots[sIdx] = {
                                  ...slot,
                                  repRangeMin: min,
                                  repRangeMax: Math.max(min, slot.repRangeMax)
                                }
                                nextDays[dIdx] = { ...day, exercises: slots }
                                setDraft({ ...draft, days: nextDays })
                              }}
                            />
                          </td>
                          <td>
                            <Input
                              controlSize="sm"
                              type="number"
                              min="1"
                              value={String(slot.repRangeMax)}
                              onChange={(e) => {
                                const nextDays = [...draft.days]
                                const slots = [...day.exercises]
                                slots[sIdx] = {
                                  ...slot,
                                  repRangeMax: Math.max(
                                    slot.repRangeMin,
                                    Number(e.target.value) || slot.repRangeMin
                                  )
                                }
                                nextDays[dIdx] = { ...day, exercises: slots }
                                setDraft({ ...draft, days: nextDays })
                              }}
                            />
                          </td>
                          <td>
                            <Input
                              controlSize="sm"
                              type="number"
                              step="0.5"
                              value={slot.targetRir != null ? String(slot.targetRir) : ''}
                              onChange={(e) => {
                                const nextDays = [...draft.days]
                                const slots = [...day.exercises]
                                const raw = e.target.value.trim()
                                slots[sIdx] = {
                                  ...slot,
                                  targetRir: raw ? Math.max(0, Math.min(5, Number(raw) || 0)) : null
                                }
                                nextDays[dIdx] = { ...day, exercises: slots }
                                setDraft({ ...draft, days: nextDays })
                              }}
                            />
                          </td>
                          <td>
                            <IconButton
                              icon="close"
                              size="sm"
                              aria-label="Remove exercise slot"
                              onClick={() => {
                                const nextDays = [...draft.days]
                                nextDays[dIdx] = {
                                  ...day,
                                  exercises: day.exercises.filter((_, i) => i !== sIdx)
                                }
                                setDraft({ ...draft, days: nextDays })
                              }}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            ))}
          </div>
        ) : selectedItem ? (
          <div className="gym-program-detail">
            <div className="gym-detail-header">
              <div>
                <div className="gym-session-title-group">
                  <h3 className="gym-detail-title">{selectedItem.program.name}</h3>
                  <Badge tone={selectedItem.program.status === 'active' ? 'ok' : 'neutral'}>
                    {selectedItem.program.status}
                  </Badge>
                  <Badge tone="neutral">{OBJECTIVE_SHORT_LABELS[selectedItem.program.objective]}</Badge>
                </div>
                <div className="gym-muted">
                  {PROGRESSION_LABELS[selectedItem.program.progressionModel]} ·{' '}
                  {selectedItem.program.weeksCount} weeks
                  {selectedItem.program.deloadWeek
                    ? ` · Deload Week ${selectedItem.program.deloadWeek}`
                    : ''}
                </div>
              </div>
              <div className="gym-detail-actions">
                {selectedItem.program.status !== 'active' && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => void handleActivate(selectedItem.program)}
                  >
                    Activate
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setScheduleWeekStart(getWeekBounds(selectedDate, profile.weekStartsOn).start)
                    setScheduleError(null)
                    setScheduleOpen(true)
                  }}
                >
                  Schedule Week
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setDraft(makeDraftFromProgram(selectedItem.program))
                    setDraftDirty(false)
                  }}
                >
                  Edit
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => void handleDuplicate(selectedItem.program)}
                >
                  Duplicate
                </Button>
                <IconButton
                  icon="trash"
                  size="sm"
                  variant="danger"
                  aria-label={`Delete ${selectedItem.program.name}`}
                  onClick={() => setDeleteTarget(selectedItem.program)}
                />
              </div>
            </div>

            {selectedItem.program.description && (
              <p className="gym-session-notes">{selectedItem.program.description}</p>
            )}

            {/* Weekly Planned Volume */}
            <div className="gym-surface-card">
              <div className="gym-section-label">Weekly Planned Volume</div>
              {visibleVolume.length === 0 ? (
                <span className="gym-muted">No exercises scheduled in this program yet.</span>
              ) : (
                <div className="gym-vol-list">
                  {visibleVolume.map((item) => {
                    const maxScale = Math.max(item.targetMax * 1.35, item.sets, 12)
                    return (
                      <div key={item.muscle} className="gym-vol-row">
                        <span>{MUSCLE_LABELS[item.muscle]}</span>
                        <div className="gym-vol-bar-track">
                          <div
                            className="gym-vol-target-band"
                            style={{
                              left: `${(item.targetMin / maxScale) * 100}%`,
                              width: `${((item.targetMax - item.targetMin) / maxScale) * 100}%`
                            }}
                          />
                          <div
                            className={`gym-vol-bar-fill gym-vol-bar-fill--${item.status}`}
                            style={{ width: `${Math.min(100, (item.sets / maxScale) * 100)}%` }}
                          />
                        </div>
                        <span className="gym-vol-value">
                          {item.sets} / {item.targetMin}–{item.targetMax}
                        </span>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {/* Days */}
            {selectedItem.program.days.map((day) => (
              <div key={day.id} className="gym-surface-card">
                <div className="gym-section-row">
                  <div className="gym-session-title-group">
                    <strong>{day.name}</strong>
                    {day.weekday != null && (
                      <Badge tone="neutral">{WEEKDAY_NAMES[day.weekday]}</Badge>
                    )}
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => void handleStartDay(selectedItem.program.id, day.id)}
                  >
                    Start on Selected Date ({selectedDate})
                  </Button>
                </div>
                {day.exercises.length === 0 ? (
                  <span className="gym-muted">No exercises in this day.</span>
                ) : (
                  <table className="gym-sets-table">
                    <thead>
                      <tr>
                        <th>Exercise</th>
                        <th>Sets</th>
                        <th>Rep Range</th>
                        <th>Target RIR</th>
                        <th>Rest</th>
                      </tr>
                    </thead>
                    <tbody>
                      {day.exercises.map((slot) => (
                        <tr key={slot.id}>
                          <td>{exerciseMap.get(slot.exerciseId)?.name ?? slot.exerciseId}</td>
                          <td>{slot.targetSets}</td>
                          <td>
                            {slot.repRangeMin}–{slot.repRangeMax}
                          </td>
                          <td>{slot.targetRir != null ? `${slot.targetRir} RIR` : '—'}</td>
                          <td>{slot.restSec != null ? `${slot.restSec}s` : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="gym-muted-empty">Select a program or click + New Program to start.</div>
        )}
      </div>

      <ExercisePickerDialog
        open={pickerDayIndex !== null}
        exercises={exercises}
        onSelect={(ex) => {
          if (pickerDayIndex === null || !draft) return
          const nextDays = [...draft.days]
          const day = nextDays[pickerDayIndex]
          nextDays[pickerDayIndex] = {
            ...day,
            exercises: [
              ...day.exercises,
              {
                exerciseId: ex.id,
                targetSets: 3,
                repRangeMin: ex.loadMode === 'timed' ? 45 : 8,
                repRangeMax: ex.loadMode === 'timed' ? 60 : 12,
                targetRir: 2,
                restSec: 120
              }
            ]
          }
          setDraft({ ...draft, days: nextDays })
        }}
        onClose={() => setPickerDayIndex(null)}
      />

      <Dialog
        open={scheduleOpen && selectedItem !== null}
        onClose={() => setScheduleOpen(false)}
        size="sm"
        ariaLabel="Schedule Program Week"
        className="gym-dialog pf-sheet-controls"
      >
        <h2 className="pf-dialog-title">Schedule Week</h2>
        {scheduleError && <Banner tone="err">{scheduleError}</Banner>}
        <p className="gym-dialog-copy">
          Create planned workouts for all weekday-assigned days of{' '}
          <strong>{selectedItem?.program.name}</strong> starting on:
        </p>
        <Field label="Week Start Date">
          <DatePicker
            value={scheduleWeekStart}
            onChange={(d) => {
              if (d) setScheduleWeekStart(d)
            }}
            aria-label="Schedule week start date"
          />
        </Field>
        <div className="pf-dialog-actions gym-dialog-footer-actions">
          <Button variant="ghost" onClick={() => setScheduleOpen(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={busy || !selectedItem}
            onClick={async () => {
              if (!selectedItem) return
              setBusy(true)
              setScheduleError(null)
              try {
                const res = await rpcClient.scheduleProgramWeek({
                  programId: selectedItem.program.id,
                  weekStartDate: scheduleWeekStart
                })
                setScheduleOpen(false)
                setInfoMsg(
                  `Scheduled ${res.created.length} workout(s)${res.skippedDates.length > 0 ? ` (${res.skippedDates.length} already scheduled)` : ''}.`
                )
                onChanged()
              } catch (err) {
                setScheduleError(err instanceof Error ? err.message : String(err))
              } finally {
                setBusy(false)
              }
            }}
          >
            Confirm Schedule
          </Button>
        </div>
      </Dialog>

      {pendingSwitchProgramId && (
        <ConfirmDialog
          request={{
            title: 'Discard Unsaved Program Changes?',
            detail: 'You have unsaved edits in the current program draft. Switch anyway and discard them?',
            confirmLabel: 'Discard Changes',
            cancelLabel: 'Keep Editing',
            danger: true
          }}
          onResult={(confirmed) => {
            const targetId = pendingSwitchProgramId
            setPendingSwitchProgramId(null)
            if (!confirmed) return
            setDraft(null)
            setDraftDirty(false)
            onSelectProgram(targetId)
            setInfoMsg(null)
            setError(null)
          }}
        />
      )}

      {deleteTarget && (
        <ConfirmDialog
          request={{
            title: 'Delete Program?',
            detail: `Delete "${deleteTarget.name}"? Historical workouts referencing this program will be preserved.`,
            confirmLabel: 'Delete',
            cancelLabel: 'Cancel',
            danger: true
          }}
          onResult={async (confirmed) => {
            const target = deleteTarget
            setDeleteTarget(null)
            if (!confirmed) return
            try {
              await rpcClient.deleteProgram(target.id)
              onSelectProgram(null)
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
