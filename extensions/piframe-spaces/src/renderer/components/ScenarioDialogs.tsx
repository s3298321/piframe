import React, { useState } from 'react'
import {
  Banner,
  Button,
  ConfirmDialog,
  Dialog,
  Field,
  FormGrid,
  Input,
  Select,
  Textarea
} from '@piframe/ui/react'
import { computeScenarioMeasurements } from '../../shared/measurements'
import type {
  DisplayUnit,
  Floor,
  ScenarioDocument,
  ScenarioSummary,
  SpaceKind,
  SpaceRecord
} from '../../shared/types'
import { formatArea, formatLength, parseLengthToMm, parseSignedLengthToMm } from '../../shared/units'

export type SpacesDialogState =
  | { kind: 'create-space' }
  | { kind: 'edit-space' }
  | { kind: 'delete-space' }
  | { kind: 'create-scenario' }
  | { kind: 'rename-scenario' }
  | { kind: 'promote-scenario' }
  | { kind: 'delete-scenario' }
  | { kind: 'add-floor' }
  | { kind: 'edit-floor' }
  | { kind: 'delete-floor' }
  | { kind: 'takeoff' }
  | null

export interface ScenarioDialogsProps {
  dialog: SpacesDialogState
  displayUnit: DisplayUnit
  activeSpace: SpaceRecord | null
  activeScenario: ScenarioSummary | null
  scenarioDoc: ScenarioDocument | null
  activeFloor: Floor | null
  onClose: () => void
  onCreateSpace: (input: {
    name: string
    kind: SpaceKind
    address?: string
    defaultCeilingHeightMm: number
    northAngleDeg: number
    initialFloorName?: string
    notes?: string
  }) => Promise<void>
  onUpdateSpace: (patch: {
    name: string
    kind: SpaceKind
    address?: string | null
    defaultCeilingHeightMm: number
    northAngleDeg: number
    notes?: string | null
  }) => Promise<void>
  onDeleteSpace: () => Promise<void>
  onCreateScenario: (input: {
    name: string
    description?: string
    sourceScenarioId: string
  }) => Promise<void>
  onRenameScenario: (patch: { name: string; description?: string | null }) => Promise<void>
  onPromoteScenario: () => Promise<void>
  onDeleteScenario: () => Promise<void>
  onUpsertFloor: (input: {
    id?: string
    name: string
    levelIndex: number
    elevationMm: number
    ceilingHeightMm: number
    slabThicknessMm: number
  }) => Promise<void>
  onDeleteFloor: () => Promise<void>
}

const SPACE_KINDS: Array<{ value: SpaceKind; label: string }> = [
  { value: 'apartment', label: 'Apartment' },
  { value: 'house', label: 'House' },
  { value: 'building', label: 'Building' },
  { value: 'office', label: 'Office' },
  { value: 'other', label: 'Other' }
]

export function ScenarioDialogs({
  dialog,
  displayUnit,
  activeSpace,
  activeScenario,
  scenarioDoc,
  activeFloor,
  onClose,
  onCreateSpace,
  onUpdateSpace,
  onDeleteSpace,
  onCreateScenario,
  onRenameScenario,
  onPromoteScenario,
  onDeleteScenario,
  onUpsertFloor,
  onDeleteFloor
}: ScenarioDialogsProps): React.ReactElement | null {
  if (!dialog) return null

  if (dialog.kind === 'create-space' || dialog.kind === 'edit-space') {
    const isEdit = dialog.kind === 'edit-space' && activeSpace !== null
    return (
      <SpaceFormDialog
        key={dialog.kind + (activeSpace?.id ?? '')}
        isEdit={isEdit}
        displayUnit={displayUnit}
        initial={isEdit ? activeSpace : null}
        onClose={onClose}
        onSubmit={async (values) => {
          if (isEdit) {
            await onUpdateSpace({
              name: values.name,
              kind: values.kind,
              address: values.address ?? null,
              defaultCeilingHeightMm: values.defaultCeilingHeightMm,
              northAngleDeg: values.northAngleDeg,
              notes: values.notes ?? null
            })
          } else {
            await onCreateSpace(values)
          }
          onClose()
        }}
      />
    )
  }

  if (dialog.kind === 'delete-space' && activeSpace) {
    return (
      <ConfirmDialog
        request={{
          title: `Delete "${activeSpace.name}"?`,
          detail: 'This permanently deletes the space, all scenarios, and all assets from the vault.',
          confirmLabel: 'Delete Space',
          cancelLabel: 'Cancel',
          danger: true
        }}
        onResult={(confirmed) => {
          if (!confirmed) {
            onClose()
            return
          }
          void onDeleteSpace()
            .catch(() => {})
            .finally(onClose)
        }}
      />
    )
  }

  if (dialog.kind === 'create-scenario' && activeSpace) {
    return (
      <CreateScenarioDialog
        key={`create-scen-${activeSpace.id}-${activeScenario?.id ?? ''}`}
        space={activeSpace}
        defaultSourceId={activeScenario?.id ?? activeSpace.asBuiltScenarioId}
        onClose={onClose}
        onSubmit={async (values) => {
          await onCreateScenario(values)
          onClose()
        }}
      />
    )
  }

  if (dialog.kind === 'rename-scenario' && activeScenario) {
    return (
      <RenameScenarioDialog
        key={`rename-scen-${activeScenario.id}`}
        scenario={activeScenario}
        onClose={onClose}
        onSubmit={async (values) => {
          await onRenameScenario(values)
          onClose()
        }}
      />
    )
  }

  if (dialog.kind === 'promote-scenario' && activeScenario) {
    return (
      <ConfirmDialog
        request={{
          title: `Promote "${activeScenario.name}" to As-Built?`,
          detail:
            'The current As-Built baseline will be archived as read-only, and this scenario will become the new As-Built baseline.',
          confirmLabel: 'Promote to As-Built',
          cancelLabel: 'Cancel',
          danger: false
        }}
        onResult={(confirmed) => {
          if (!confirmed) {
            onClose()
            return
          }
          void onPromoteScenario()
            .catch(() => {})
            .finally(onClose)
        }}
      />
    )
  }

  if (dialog.kind === 'delete-scenario' && activeScenario) {
    return (
      <ConfirmDialog
        request={{
          title: `Delete scenario "${activeScenario.name}"?`,
          detail: 'This permanently removes this scenario snapshot from the space.',
          confirmLabel: 'Delete Scenario',
          cancelLabel: 'Cancel',
          danger: true
        }}
        onResult={(confirmed) => {
          if (!confirmed) {
            onClose()
            return
          }
          void onDeleteScenario()
            .catch(() => {})
            .finally(onClose)
        }}
      />
    )
  }

  if ((dialog.kind === 'add-floor' || dialog.kind === 'edit-floor') && scenarioDoc) {
    const isEdit = dialog.kind === 'edit-floor' && activeFloor !== null
    return (
      <FloorFormDialog
        key={dialog.kind + (activeFloor?.id ?? '')}
        isEdit={isEdit}
        displayUnit={displayUnit}
        defaultCeilingMm={activeSpace?.defaultCeilingHeightMm ?? 2700}
        floorCount={scenarioDoc.floors.length}
        initial={isEdit ? activeFloor : null}
        onClose={onClose}
        onSubmit={async (values) => {
          await onUpsertFloor(values)
          onClose()
        }}
      />
    )
  }

  if (dialog.kind === 'delete-floor' && activeFloor) {
    return (
      <ConfirmDialog
        request={{
          title: `Delete floor "${activeFloor.name}"?`,
          detail: 'All walls, rooms, openings, furniture, and utilities on this floor will be removed.',
          confirmLabel: 'Delete Floor',
          cancelLabel: 'Cancel',
          danger: true
        }}
        onResult={(confirmed) => {
          if (!confirmed) {
            onClose()
            return
          }
          void onDeleteFloor()
            .catch(() => {})
            .finally(onClose)
        }}
      />
    )
  }

  if (dialog.kind === 'takeoff' && scenarioDoc && activeSpace) {
    const measurements = computeScenarioMeasurements(scenarioDoc)
    return (
      <Dialog
        size="lg"
        className="spaces-dialog"
        ariaLabel="Measurements and Takeoff"
        onClose={onClose}
      >
        <h2 className="pf-dialog-title">Measurements &amp; Quantity Takeoff</h2>
        <div className="spaces-dialog-body">
          <div className="spaces-stat-row">
            <span className="spaces-stat-label">Total Net Floor Area</span>
            <span className="spaces-stat-value">
              {formatArea(measurements.totalNetFloorAreaSqMm, displayUnit)}
            </span>
          </div>

          <table className="spaces-takeoff-table">
            <thead>
              <tr>
                <th>Floor / Room</th>
                <th>Category</th>
                <th>Ceiling</th>
                <th>Net Area</th>
              </tr>
            </thead>
            <tbody>
              {measurements.floors.map((fm) => (
                <React.Fragment key={fm.floorId}>
                  <tr>
                    <td>
                      <strong>{fm.floorName}</strong>
                    </td>
                    <td>{`${fm.wallCount} walls · ${fm.openingCount} openings`}</td>
                    <td>—</td>
                    <td>
                      <strong>{formatArea(fm.totalNetFloorAreaSqMm, displayUnit)}</strong>
                    </td>
                  </tr>
                  {fm.rooms.map((rm) => (
                    <tr key={rm.roomId}>
                      <td style={{ paddingLeft: 20 }}>{rm.name}</td>
                      <td>{rm.category}</td>
                      <td>{formatLength(rm.ceilingHeightMm, displayUnit)}</td>
                      <td>{formatArea(rm.areaSqMm, displayUnit)}</td>
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>

          {measurements.wallFinishAreas.length > 0 && (
            <table className="spaces-takeoff-table">
              <thead>
                <tr>
                  <th>Wall Finish</th>
                  <th>Color</th>
                  <th>Net Area</th>
                </tr>
              </thead>
              <tbody>
                {measurements.wallFinishAreas.map((fa) => (
                  <tr key={`${fa.material}-${fa.color}`}>
                    <td>{fa.material}</td>
                    <td>{fa.color}</td>
                    <td>{formatArea(fa.areaSqMm, displayUnit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {measurements.wallCoreLengths.length > 0 && (
            <table className="spaces-takeoff-table">
              <thead>
                <tr>
                  <th>Wall Core</th>
                  <th>Load-Bearing</th>
                  <th>Total Length</th>
                </tr>
              </thead>
              <tbody>
                {measurements.wallCoreLengths.map((wc) => (
                  <tr key={`${wc.material}-${wc.loadBearing}`}>
                    <td>{`${wc.material} (${wc.count})`}</td>
                    <td>{wc.loadBearing ? 'Yes' : 'No'}</td>
                    <td>{formatLength(wc.lengthMm, displayUnit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {measurements.utilityRunLengths.length > 0 && (
            <table className="spaces-takeoff-table">
              <thead>
                <tr>
                  <th>Utility Run</th>
                  <th>System</th>
                  <th>3D Length</th>
                </tr>
              </thead>
              <tbody>
                {measurements.utilityRunLengths.map((ur) => (
                  <tr key={`${ur.system}-${ur.kind}`}>
                    <td>{`${ur.kind} (${ur.count})`}</td>
                    <td>{ur.system}</td>
                    <td>{formatLength(ur.lengthMm, displayUnit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div className="spaces-dialog-footer">
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        </div>
      </Dialog>
    )
  }

  return null
}

function SpaceFormDialog({
  isEdit,
  displayUnit,
  initial,
  onClose,
  onSubmit
}: {
  isEdit: boolean
  displayUnit: DisplayUnit
  initial: SpaceRecord | null
  onClose: () => void
  onSubmit: (values: {
    name: string
    kind: SpaceKind
    address?: string
    defaultCeilingHeightMm: number
    northAngleDeg: number
    initialFloorName?: string
    notes?: string
  }) => Promise<void>
}): React.ReactElement {
  const [name, setName] = useState(initial?.name ?? '')
  const [kind, setKind] = useState<SpaceKind>(initial?.kind ?? 'apartment')
  const [address, setAddress] = useState(initial?.address ?? '')
  const [ceilingStr, setCeilingStr] = useState(
    formatLength(initial?.defaultCeilingHeightMm ?? 2700, displayUnit)
  )
  const [northStr, setNorthStr] = useState(String(initial?.northAngleDeg ?? 0))
  const [floorName, setFloorName] = useState('Floor 1')
  const [notes, setNotes] = useState(initial?.notes ?? '')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmedName = name.trim()
    if (!trimmedName) {
      setError('Space name is required.')
      return
    }
    const ceilingMm = parseLengthToMm(ceilingStr, displayUnit)
    if (!ceilingMm || ceilingMm <= 0) {
      setError('Default ceiling height must be a positive length.')
      return
    }
    const northAngleDeg = Number(northStr)
    if (!Number.isFinite(northAngleDeg)) {
      setError('North angle must be a number.')
      return
    }
    setError(null)
    setSubmitting(true)
    try {
      await onSubmit({
        name: trimmedName,
        kind,
        address: address.trim() || undefined,
        defaultCeilingHeightMm: ceilingMm,
        northAngleDeg,
        initialFloorName: !isEdit ? floorName.trim() || undefined : undefined,
        notes: notes.trim() || undefined
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setSubmitting(false)
    }
  }

  return (
    <Dialog size="sm" className="spaces-dialog" ariaLabel={isEdit ? 'Edit Space' : 'New Space'} onClose={onClose}>
      <form onSubmit={handleSubmit}>
        <h2 className="pf-dialog-title">{isEdit ? 'Edit Space' : 'New Space'}</h2>
        <div className="spaces-dialog-body">
          {error && <Banner tone="err">{error}</Banner>}
          <Field label="Name">
            <Input
              aria-label="Space name"
              autoFocus
              value={name}
              placeholder="e.g. Main Apartment"
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <FormGrid>
            <Field label="Kind">
              <Select
                aria-label="Space kind"
                value={kind}
                onChange={(e) => setKind(e.target.value as SpaceKind)}
              >
                {SPACE_KINDS.map((k) => (
                  <option key={k.value} value={k.value}>
                    {k.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Default ceiling height">
              <Input
                aria-label="Default ceiling height"
                value={ceilingStr}
                onChange={(e) => setCeilingStr(e.target.value)}
              />
            </Field>
          </FormGrid>
          <FormGrid>
            <Field label="North angle (°)">
              <Input
                type="number"
                aria-label="North angle"
                value={northStr}
                onChange={(e) => setNorthStr(e.target.value)}
              />
            </Field>
            {!isEdit && (
              <Field label="Initial floor name">
                <Input
                  aria-label="Initial floor name"
                  value={floorName}
                  onChange={(e) => setFloorName(e.target.value)}
                />
              </Field>
            )}
          </FormGrid>
          <Field label="Address (optional)">
            <Input
              aria-label="Space address"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
          </Field>
          <Field label="Notes (optional)">
            <Textarea
              rows={2}
              aria-label="Space notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </Field>
        </div>
        <div className="spaces-dialog-footer">
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={submitting}>
            {isEdit ? 'Save' : 'Create'}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

function CreateScenarioDialog({
  space,
  defaultSourceId,
  onClose,
  onSubmit
}: {
  space: SpaceRecord
  defaultSourceId: string
  onClose: () => void
  onSubmit: (values: {
    name: string
    description?: string
    sourceScenarioId: string
  }) => Promise<void>
}): React.ReactElement {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [sourceScenarioId, setSourceScenarioId] = useState(defaultSourceId)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) {
      setError('Scenario name is required.')
      return
    }
    setError(null)
    setSubmitting(true)
    try {
      await onSubmit({
        name: trimmed,
        description: description.trim() || undefined,
        sourceScenarioId
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setSubmitting(false)
    }
  }

  return (
    <Dialog size="sm" className="spaces-dialog" ariaLabel="New Scenario" onClose={onClose}>
      <form onSubmit={handleSubmit}>
        <h2 className="pf-dialog-title">New Scenario</h2>
        <div className="spaces-dialog-body">
          {error && <Banner tone="err">{error}</Banner>}
          <Field label="Name">
            <Input
              aria-label="Scenario name"
              autoFocus
              value={name}
              placeholder="e.g. Option A — Open Kitchen"
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label="Branch from">
            <Select
              aria-label="Source scenario"
              value={sourceScenarioId}
              onChange={(e) => setSourceScenarioId(e.target.value)}
            >
              {space.scenarios.map((sc) => (
                <option key={sc.id} value={sc.id}>
                  {sc.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Description (optional)">
            <Textarea
              rows={2}
              aria-label="Scenario description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>
        </div>
        <div className="spaces-dialog-footer">
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={submitting}>
            Create Scenario
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

function RenameScenarioDialog({
  scenario,
  onClose,
  onSubmit
}: {
  scenario: ScenarioSummary
  onClose: () => void
  onSubmit: (values: { name: string; description?: string | null }) => Promise<void>
}): React.ReactElement {
  const [name, setName] = useState(scenario.name)
  const [description, setDescription] = useState(scenario.description ?? '')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) {
      setError('Scenario name is required.')
      return
    }
    setError(null)
    setSubmitting(true)
    try {
      await onSubmit({ name: trimmed, description: description.trim() || null })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setSubmitting(false)
    }
  }

  return (
    <Dialog size="sm" className="spaces-dialog" ariaLabel="Rename Scenario" onClose={onClose}>
      <form onSubmit={handleSubmit}>
        <h2 className="pf-dialog-title">Rename Scenario</h2>
        <div className="spaces-dialog-body">
          {error && <Banner tone="err">{error}</Banner>}
          <Field label="Name">
            <Input
              aria-label="Scenario name"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label="Description (optional)">
            <Textarea
              rows={2}
              aria-label="Scenario description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>
        </div>
        <div className="spaces-dialog-footer">
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={submitting}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

function FloorFormDialog({
  isEdit,
  displayUnit,
  defaultCeilingMm,
  floorCount,
  initial,
  onClose,
  onSubmit
}: {
  isEdit: boolean
  displayUnit: DisplayUnit
  defaultCeilingMm: number
  floorCount: number
  initial: Floor | null
  onClose: () => void
  onSubmit: (values: {
    id?: string
    name: string
    levelIndex: number
    elevationMm: number
    ceilingHeightMm: number
    slabThicknessMm: number
  }) => Promise<void>
}): React.ReactElement {
  const [name, setName] = useState(initial?.name ?? `Floor ${floorCount + 1}`)
  const [levelStr, setLevelStr] = useState(String(initial?.levelIndex ?? floorCount))
  const [elevStr, setElevStr] = useState(
    formatLength(initial?.elevationMm ?? floorCount * (defaultCeilingMm + 250), displayUnit)
  )
  const [ceilingStr, setCeilingStr] = useState(
    formatLength(initial?.ceilingHeightMm ?? defaultCeilingMm, displayUnit)
  )
  const [slabStr, setSlabStr] = useState(
    formatLength(initial?.slabThicknessMm ?? 250, displayUnit)
  )
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) {
      setError('Floor name is required.')
      return
    }
    const levelIndex = Number(levelStr)
    const elevationMm = parseSignedLengthToMm(elevStr, displayUnit)
    const ceilingHeightMm = parseLengthToMm(ceilingStr, displayUnit)
    const slabThicknessMm = parseLengthToMm(slabStr, displayUnit)
    if (!Number.isFinite(levelIndex)) {
      setError('Level index must be a number.')
      return
    }
    if (elevationMm === null) {
      setError('Elevation must be a valid length.')
      return
    }
    if (!ceilingHeightMm || ceilingHeightMm <= 0) {
      setError('Ceiling height must be positive.')
      return
    }
    if (!slabThicknessMm || slabThicknessMm <= 0) {
      setError('Slab thickness must be positive.')
      return
    }
    setError(null)
    setSubmitting(true)
    try {
      await onSubmit({
        id: initial?.id,
        name: trimmed,
        levelIndex,
        elevationMm,
        ceilingHeightMm,
        slabThicknessMm
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setSubmitting(false)
    }
  }

  return (
    <Dialog size="sm" className="spaces-dialog" ariaLabel={isEdit ? 'Edit Floor' : 'Add Floor'} onClose={onClose}>
      <form onSubmit={handleSubmit}>
        <h2 className="pf-dialog-title">{isEdit ? 'Edit Floor' : 'Add Floor'}</h2>
        <div className="spaces-dialog-body">
          {error && <Banner tone="err">{error}</Banner>}
          <Field label="Name">
            <Input
              aria-label="Floor name"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <FormGrid>
            <Field label="Level index">
              <Input
                type="number"
                aria-label="Level index"
                value={levelStr}
                onChange={(e) => setLevelStr(e.target.value)}
              />
            </Field>
            <Field label="Elevation">
              <Input
                aria-label="Floor elevation"
                value={elevStr}
                onChange={(e) => setElevStr(e.target.value)}
              />
            </Field>
            <Field label="Ceiling height">
              <Input
                aria-label="Floor ceiling height"
                value={ceilingStr}
                onChange={(e) => setCeilingStr(e.target.value)}
              />
            </Field>
            <Field label="Slab thickness">
              <Input
                aria-label="Slab thickness"
                value={slabStr}
                onChange={(e) => setSlabStr(e.target.value)}
              />
            </Field>
          </FormGrid>
        </div>
        <div className="spaces-dialog-footer">
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={submitting}>
            {isEdit ? 'Save' : 'Add Floor'}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
