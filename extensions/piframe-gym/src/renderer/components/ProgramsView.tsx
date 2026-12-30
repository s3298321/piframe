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
import { EQUIPMENT_LABELS, MUSCLE_LABELS } from '../../shared/exercise-catalog'
import { getWeekdayUtc, shiftCalendarDate } from '../../shared/gym-calc'
import {
  PROGRAM_STATUSES,
  type Exercise,
  type ProgramDayInput,
  type ProgramStatus,
  type TrainingProgram
} from '../../shared/types'
import type { GymRpcClient } from '../rpc-client'
import { ExercisePickerDialog } from './ExercisePickerDialog'

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function getMondayOfWeek(dateIso: string): string {
  const dow = getWeekdayUtc(dateIso)
  const diff = dow === 0 ? -6 : 1 - dow
  return shiftCalendarDate(dateIso, diff)
}

interface ProgramDraft {
  editingId: string | null // null = creating new
  name: string
  description: string
  status: ProgramStatus
  days: ProgramDayInput[]
}

function makeDraftFromProgram(p: TrainingProgram): ProgramDraft {
  return {
    editingId: p.id,
    name: p.name,
    description: p.description ?? '',
    status: p.status,
    days: p.days.map((d) => ({
      id: d.id,
      name: d.name,
      weekday: d.weekday ?? null,
      notes: d.notes,
      exercises: d.exercises.map((s) => ({
        id: s.id,
        exerciseId: s.exerciseId,
        notes: s.notes
      }))
    }))
  }
}

function makeNewDraft(): ProgramDraft {
  return {
    editingId: null,
    name: '',
    description: '',
    status: 'draft',
    days: [
      {
        name: 'Workout 1',
        weekday: 1,
        exercises: []
      }
    ]
  }
}

export interface ProgramsViewProps {
  isActive: boolean
  programs: readonly TrainingProgram[]
  exercises: readonly Exercise[]
  selectedProgramId: string | null
  selectedDate: string
  createSeq: number
  rpcClient: GymRpcClient
  onSelectProgram: (id: string | null) => void
  onOpenExercise: (exerciseId: string) => void
  onStartDayOnDate: (date: string) => void
  onChanged: () => void
}

export function ProgramsView({
  isActive,
  programs,
  exercises,
  selectedProgramId,
  selectedDate,
  createSeq,
  rpcClient,
  onSelectProgram,
  onOpenExercise,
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
  const [scheduleWeekStart, setScheduleWeekStart] = useState<string>(() =>
    getMondayOfWeek(selectedDate)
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
      onSelectProgram(programs[0].id)
    }
  }, [selectedProgramId, programs, draft, onSelectProgram])

  // Respond to "+ New Program" header trigger
  useEffect(() => {
    if (createSeq !== prevCreateSeqRef.current) {
      prevCreateSeqRef.current = createSeq
      setDraft(makeNewDraft())
      setDraftDirty(false)
      setError(null)
      setInfoMsg(null)
    }
  }, [createSeq])

  // Dismiss transient portaled dialogs if sheet parks (preserving draft!)
  useEffect(() => {
    if (!isActive) {
      setPickerDayIndex(null)
      setScheduleOpen(false)
      setDeleteTarget(null)
      setPendingSwitchProgramId(null)
    }
  }, [isActive])

  const selectedProgram = useMemo(
    () => programs.find((p) => p.id === selectedProgramId) ?? programs[0] ?? null,
    [programs, selectedProgramId]
  )

  const groupedPrograms = useMemo(() => {
    const groups: Array<{ status: ProgramStatus; label: string; items: TrainingProgram[] }> = [
      { status: 'active', label: 'Active', items: [] },
      { status: 'draft', label: 'Drafts', items: [] },
      { status: 'archived', label: 'Archived', items: [] }
    ]
    for (const program of programs) {
      const g = groups.find((x) => x.status === program.status)
      if (g) g.items.push(program)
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
    setBusy(true)
    setError(null)
    try {
      const payload = {
        name,
        description: draft.description.trim() || undefined,
        status: draft.status,
        days: draft.days
      }
      const saved = draft.editingId
        ? await rpcClient.updateProgram(draft.editingId, payload)
        : await rpcClient.createProgram(payload)
      setDraft(null)
      setDraftDirty(false)
      onSelectProgram(saved.id)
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
        status: 'draft',
        days: prog.days.map((d) => ({
          name: d.name,
          weekday: d.weekday ?? null,
          notes: d.notes,
          exercises: d.exercises.map((s) => ({
            exerciseId: s.exerciseId,
            notes: s.notes
          }))
        }))
      })
      onSelectProgram(created.id)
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

  const moveSlot = (dayIdx: number, slotIdx: number, delta: -1 | 1): void => {
    if (!draft) return
    const day = draft.days[dayIdx]
    const targetIdx = slotIdx + delta
    if (targetIdx < 0 || targetIdx >= day.exercises.length) return
    const nextSlots = [...day.exercises]
    const [moved] = nextSlots.splice(slotIdx, 1)
    nextSlots.splice(targetIdx, 0, moved)
    const nextDays = [...draft.days]
    nextDays[dayIdx] = { ...day, exercises: nextSlots }
    updateDraft({ ...draft, days: nextDays })
  }

  return (
    <div className="gym-split-layout">
      <aside className="gym-split-sidebar" aria-label="Training programs list">
        {groupedPrograms.length === 0 ? (
          <div className="gym-muted-empty">No programs yet. Click + New Program to create one.</div>
        ) : (
          groupedPrograms.map((group) => (
            <div key={group.status} className="gym-sidebar-group">
              <div className="gym-section-label">{group.label}</div>
              {group.items.map((program) => {
                const selected = !draft && selectedProgram?.id === program.id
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
                      {program.days.length} {program.days.length === 1 ? 'workout' : 'workouts'}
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
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setDraft(null)
                    setDraftDirty(false)
                  }}
                  disabled={busy}
                >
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
                    placeholder="Upper / Lower"
                  />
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
              </FormGrid>
              <Field label="Description">
                <Textarea
                  rows={2}
                  value={draft.description}
                  onChange={(e) => updateDraft({ ...draft, description: e.target.value })}
                  placeholder="Optional notes about this split or focus..."
                />
              </Field>
            </div>

            {/* Editable Workouts */}
            <div className="gym-section-row">
              <span className="gym-section-label">Workouts ({draft.days.length})</span>
              <Button
                variant="ghost"
                size="sm"
                icon="plus"
                onClick={() =>
                  updateDraft({
                    ...draft,
                    days: [
                      ...draft.days,
                      { name: `Workout ${draft.days.length + 1}`, weekday: null, exercises: [] }
                    ]
                  })
                }
              >
                Add Workout
              </Button>
            </div>

            {draft.days.map((day, dIdx) => (
              <div key={day.id ?? `draft-day-${dIdx}`} className="gym-surface-card">
                <div className="gym-program-day-head">
                  <Input
                    aria-label={`Workout ${dIdx + 1} name`}
                    value={day.name}
                    onChange={(e) => {
                      const nextDays = [...draft.days]
                      nextDays[dIdx] = { ...day, name: e.target.value }
                      updateDraft({ ...draft, days: nextDays })
                    }}
                  />
                  <Select
                    aria-label={`Workout ${dIdx + 1} weekday`}
                    value={day.weekday != null ? String(day.weekday) : ''}
                    onChange={(e) => {
                      const nextDays = [...draft.days]
                      nextDays[dIdx] = {
                        ...day,
                        weekday: e.target.value === '' ? null : Number(e.target.value)
                      }
                      updateDraft({ ...draft, days: nextDays })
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
                      updateDraft({
                        ...draft,
                        days: draft.days.filter((_, idx) => idx !== dIdx)
                      })
                    }
                  />
                </div>

                {day.exercises.length === 0 ? (
                  <span className="gym-muted">No exercises in this workout yet.</span>
                ) : (
                  <table className="gym-sets-table">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Exercise</th>
                        <th>Notes</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {day.exercises.map((slot, sIdx) => {
                        const ex = exerciseMap.get(slot.exerciseId)
                        return (
                          <tr key={slot.id ?? `slot-${sIdx}`}>
                            <td className="gym-set-idx">{sIdx + 1}</td>
                            <td>
                              <div className="gym-program-ex-cell">
                                <span>{ex?.name ?? slot.exerciseId}</span>
                                {ex && (
                                  <span className="gym-muted">
                                    {EQUIPMENT_LABELS[ex.equipment]}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td>
                              <Input
                                controlSize="sm"
                                aria-label={`Exercise ${sIdx + 1} notes`}
                                value={slot.notes ?? ''}
                                placeholder="Optional note"
                                onChange={(e) => {
                                  const nextDays = [...draft.days]
                                  const slots = [...day.exercises]
                                  slots[sIdx] = {
                                    ...slot,
                                    notes: e.target.value || undefined
                                  }
                                  nextDays[dIdx] = { ...day, exercises: slots }
                                  updateDraft({ ...draft, days: nextDays })
                                }}
                              />
                            </td>
                            <td>
                              <div className="gym-slot-actions">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled={sIdx === 0}
                                  aria-label={`Move ${ex?.name ?? slot.exerciseId} up`}
                                  onClick={() => moveSlot(dIdx, sIdx, -1)}
                                >
                                  ↑
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled={sIdx === day.exercises.length - 1}
                                  aria-label={`Move ${ex?.name ?? slot.exerciseId} down`}
                                  onClick={() => moveSlot(dIdx, sIdx, 1)}
                                >
                                  ↓
                                </Button>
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
                                    updateDraft({ ...draft, days: nextDays })
                                  }}
                                />
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            ))}
          </div>
        ) : selectedProgram ? (
          <div className="gym-program-detail">
            <div className="gym-detail-header">
              <div>
                <div className="gym-session-title-group">
                  <h3 className="gym-detail-title">{selectedProgram.name}</h3>
                  <Badge tone={selectedProgram.status === 'active' ? 'ok' : 'neutral'}>
                    {selectedProgram.status}
                  </Badge>
                </div>
                <div className="gym-muted">
                  {selectedProgram.days.length}{' '}
                  {selectedProgram.days.length === 1 ? 'workout' : 'workouts'} · Sets and weights
                  are logged per session
                </div>
              </div>
              <div className="gym-detail-actions">
                {selectedProgram.status !== 'active' && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => void handleActivate(selectedProgram)}
                  >
                    Activate
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setScheduleWeekStart(getMondayOfWeek(selectedDate))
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
                    setDraft(makeDraftFromProgram(selectedProgram))
                    setDraftDirty(false)
                  }}
                >
                  Edit
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => void handleDuplicate(selectedProgram)}
                >
                  Duplicate
                </Button>
                <IconButton
                  icon="trash"
                  size="sm"
                  variant="danger"
                  aria-label={`Delete ${selectedProgram.name}`}
                  onClick={() => setDeleteTarget(selectedProgram)}
                />
              </div>
            </div>

            {selectedProgram.description && (
              <p className="gym-session-notes">{selectedProgram.description}</p>
            )}

            {/* Workouts */}
            {selectedProgram.days.map((day) => (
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
                    onClick={() => void handleStartDay(selectedProgram.id, day.id)}
                  >
                    Start on Selected Date ({selectedDate})
                  </Button>
                </div>
                {day.exercises.length === 0 ? (
                  <span className="gym-muted">No exercises in this workout.</span>
                ) : (
                  <ol className="gym-program-exercise-list">
                    {day.exercises.map((slot, idx) => {
                      const ex = exerciseMap.get(slot.exerciseId)
                      return (
                        <li key={slot.id} className="gym-program-exercise-row">
                          <span className="gym-set-idx">{idx + 1}.</span>
                          <div className="gym-program-exercise-info">
                            <button
                              type="button"
                              className="gym-exercise-link"
                              onClick={() => onOpenExercise(slot.exerciseId)}
                            >
                              {ex?.name ?? slot.exerciseId}
                            </button>
                            {ex && (
                              <span className="gym-muted">
                                {ex.primaryMuscles.map((m) => MUSCLE_LABELS[m]).join(', ')} ·{' '}
                                {EQUIPMENT_LABELS[ex.equipment]}
                              </span>
                            )}
                            {slot.notes && <span className="gym-muted">{slot.notes}</span>}
                          </div>
                        </li>
                      )
                    })}
                  </ol>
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
                exerciseId: ex.id
              }
            ]
          }
          updateDraft({ ...draft, days: nextDays })
        }}
        onClose={() => setPickerDayIndex(null)}
      />

      <Dialog
        open={scheduleOpen && selectedProgram !== null}
        onClose={() => setScheduleOpen(false)}
        size="sm"
        ariaLabel="Schedule Program Week"
        className="gym-dialog pf-sheet-controls"
      >
        <h2 className="pf-dialog-title">Schedule Week</h2>
        {scheduleError && <Banner tone="err">{scheduleError}</Banner>}
        <p className="gym-dialog-copy">
          Create planned workouts for all weekday-assigned workouts of{' '}
          <strong>{selectedProgram?.name}</strong> starting on:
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
            disabled={busy || !selectedProgram}
            onClick={async () => {
              if (!selectedProgram) return
              setBusy(true)
              setScheduleError(null)
              try {
                const res = await rpcClient.scheduleProgramWeek({
                  programId: selectedProgram.id,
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
            detail:
              'You have unsaved edits in the current program draft. Switch anyway and discard them?',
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
