import { useMemo, useState, type JSX } from 'react'
import { Badge, Button, Dialog, SearchInput, Select } from '@piframe/ui/react'
import { EQUIPMENT_LABELS, MUSCLE_LABELS } from '../../shared/exercise-catalog'
import {
  EQUIPMENT_KINDS,
  MUSCLE_GROUPS,
  type EquipmentKind,
  type Exercise,
  type MuscleGroup
} from '../../shared/types'

export interface ExercisePickerDialogProps {
  open: boolean
  title?: string
  exercises: readonly Exercise[]
  onSelect: (exercise: Exercise) => void
  onClose: () => void
}

export function ExercisePickerDialog({
  open,
  title = 'Add Exercise',
  exercises,
  onSelect,
  onClose
}: ExercisePickerDialogProps): JSX.Element {
  const [query, setQuery] = useState('')
  const [muscle, setMuscle] = useState<string>('all')
  const [equipment, setEquipment] = useState<string>('all')

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return exercises
      .filter((e) => !e.archived)
      .filter((e) => {
        if (muscle !== 'all') {
          const m = muscle as MuscleGroup
          if (!e.primaryMuscles.includes(m) && !e.secondaryMuscles.includes(m)) return false
        }
        if (equipment !== 'all' && e.equipment !== (equipment as EquipmentKind)) return false
        if (q && !e.name.toLowerCase().includes(q) && !e.equipment.toLowerCase().includes(q)) {
          return false
        }
        return true
      })
  }, [exercises, query, muscle, equipment])

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="md"
      ariaLabel={title}
      className="gym-dialog pf-sheet-controls"
    >
      <h2 className="pf-dialog-title">{title}</h2>
      <div className="gym-picker-filters">
        <SearchInput
          value={query}
          onValueChange={setQuery}
          onClear={() => setQuery('')}
          placeholder="Search exercises..."
          aria-label="Search exercises"
        />
        <div className="gym-picker-selects">
          <Select
            aria-label="Filter by muscle"
            value={muscle}
            onChange={(e) => setMuscle(e.target.value)}
          >
            <option value="all">All muscles</option>
            {MUSCLE_GROUPS.map((m) => (
              <option key={m} value={m}>
                {MUSCLE_LABELS[m]}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Filter by equipment"
            value={equipment}
            onChange={(e) => setEquipment(e.target.value)}
          >
            <option value="all">All equipment</option>
            {EQUIPMENT_KINDS.map((eq) => (
              <option key={eq} value={eq}>
                {EQUIPMENT_LABELS[eq]}
              </option>
            ))}
          </Select>
        </div>
      </div>

      <div className="gym-picker-list" role="list">
        {filtered.length === 0 ? (
          <div className="gym-muted-empty">No matching exercises found.</div>
        ) : (
          filtered.map((ex) => (
            <button
              key={ex.id}
              type="button"
              className="gym-picker-row"
              onClick={() => {
                onSelect(ex)
                onClose()
              }}
            >
              <div className="gym-picker-row-main">
                <span className="gym-picker-row-name">{ex.name}</span>
                <span className="gym-picker-row-meta">
                  {EQUIPMENT_LABELS[ex.equipment]}
                  {ex.perHand ? ' · per hand' : ''}
                  {ex.loadMode !== 'external' ? ` · ${ex.loadMode}` : ''}
                </span>
              </div>
              <div className="gym-picker-row-muscles">
                {ex.primaryMuscles.map((m) => (
                  <Badge key={m} tone="neutral">
                    {MUSCLE_LABELS[m]}
                  </Badge>
                ))}
              </div>
            </button>
          ))
        )}
      </div>

      <div className="pf-dialog-actions">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </Dialog>
  )
}
