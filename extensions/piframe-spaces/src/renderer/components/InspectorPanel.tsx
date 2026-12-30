import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Badge,
  Button,
  Checkbox,
  Field,
  FormGrid,
  Input,
  Select,
  Switch,
  Textarea
} from '@piframe/ui/react'
import {
  FLOOR_MATERIAL_SPECS,
  FURNITURE_CATALOG,
  SURFACE_MATERIAL_SPECS,
  UTILITY_POINT_SPECS,
  UTILITY_RUN_SPECS,
  WALL_CORE_SPECS
} from '../../shared/catalog'
import {
  polygonAreaSqMm,
  polygonPerimeterMm,
  wallLengthMm
} from '../../shared/geometry'
import { computeFloorMeasurements } from '../../shared/measurements'
import type {
  Annotation,
  DisplayUnit,
  Floor,
  FloorMaterial,
  FurnitureItem,
  FurnitureMaterial,
  FurniturePreset,
  HoveredWallFace,
  Opening,
  OpeningKind,
  Room,
  RoomCategory,
  ScenarioDiff,
  SelectionTarget,
  SurfaceMaterial,
  UtilityMounting,
  UtilityPoint,
  UtilityPointKind,
  UtilityRun,
  UtilityRunKind,
  Wall,
  WallCoreMaterial
} from '../../shared/types'
import { formatArea, formatLength, parseLengthToMm } from '../../shared/units'

export interface InspectorPanelProps {
  floor: Floor
  displayUnit: DisplayUnit
  selection: SelectionTarget
  diff: ScenarioDiff | null
  showDiff: boolean
  isReadOnly: boolean
  onHoverWallFace: (face: HoveredWallFace | null) => void
  onCommitFloor: (nextFloor: Floor, description?: string) => void
  onSplitWallAtMidpoint: (wall: Wall) => void
  onDeleteSelection: () => void
  onUploadFurnitureGlb?: (itemId: string, file: File) => void
}

const ROOM_CATEGORIES: RoomCategory[] = [
  'living',
  'bedroom',
  'kitchen',
  'bathroom',
  'hallway',
  'office',
  'dining',
  'balcony',
  'storage',
  'utility',
  'other'
]

const OPENING_KINDS: OpeningKind[] = [
  'door',
  'double-door',
  'sliding-door',
  'pocket-door',
  'window',
  'floor-window',
  'archway'
]

const FURNITURE_MATERIALS: FurnitureMaterial[] = [
  'wood',
  'fabric',
  'leather',
  'metal',
  'glass',
  'ceramic',
  'stone',
  'plastic',
  'matte'
]

const UTILITY_MOUNTINGS: UtilityMounting[] = [
  'in-wall',
  'under-floor',
  'in-ceiling',
  'surface'
]

interface UnitLengthInputProps {
  label: string
  valueMm: number | undefined
  displayUnit: DisplayUnit
  disabled: boolean
  allowEmpty?: boolean
  placeholder?: string
  minPositive?: boolean
  entityKey: string
  onCommit: (nextMm: number | undefined) => void
}

function UnitLengthInput({
  label,
  valueMm,
  displayUnit,
  disabled,
  allowEmpty = false,
  placeholder,
  minPositive = false,
  entityKey,
  onCommit
}: UnitLengthInputProps): React.ReactElement {
  const formatted = valueMm !== undefined ? formatLength(valueMm, displayUnit) : ''
  const [draft, setDraft] = useState(formatted)
  const [error, setError] = useState<string | null>(null)
  const focusedRef = useRef(false)
  const skipNextBlurRef = useRef(false)

  useEffect(() => {
    if (!focusedRef.current) {
      setDraft(formatted)
      setError(null)
    }
  }, [formatted, entityKey])

  const commitRaw = (raw: string) => {
    const trimmed = raw.trim()
    if (!trimmed) {
      if (allowEmpty) {
        setError(null)
        if (valueMm !== undefined) onCommit(undefined)
      } else {
        setDraft(formatted)
        setError(null)
      }
      return
    }
    const parsed = parseLengthToMm(trimmed, displayUnit)
    if (parsed === null || (minPositive && parsed <= 0)) {
      setError(`Invalid length (${displayUnit})`)
      return
    }
    setError(null)
    setDraft(formatLength(parsed, displayUnit))
    if (parsed !== valueMm) {
      onCommit(parsed)
    }
  }

  return (
    <Field label={label} error={error ?? undefined}>
      <Input
        controlSize="sm"
        aria-label={label}
        disabled={disabled}
        placeholder={placeholder}
        value={draft}
        invalid={Boolean(error)}
        onFocus={() => {
          focusedRef.current = true
          skipNextBlurRef.current = false
        }}
        onChange={(e) => {
          setDraft(e.target.value)
          if (error) setError(null)
        }}
        onBlur={(e) => {
          focusedRef.current = false
          if (skipNextBlurRef.current) {
            skipNextBlurRef.current = false
            return
          }
          commitRaw(e.currentTarget.value)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            skipNextBlurRef.current = true
            commitRaw(e.currentTarget.value)
            e.currentTarget.blur()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            skipNextBlurRef.current = true
            setDraft(formatted)
            setError(null)
            e.currentTarget.blur()
          }
        }}
      />
    </Field>
  )
}

function ColorHexField({
  label,
  value,
  disabled,
  onCommit
}: {
  label: string
  value: string
  disabled: boolean
  onCommit: (hex: string) => void
}): React.ReactElement {
  return (
    <Field label={label}>
      <div className="spaces-color-row">
        <input
          type="color"
          aria-label={`${label} swatch`}
          className="spaces-color-swatch"
          disabled={disabled}
          value={/^#[0-9a-fA-F]{6}$/.test(value) ? value : '#cccccc'}
          onChange={(e) => onCommit(e.target.value)}
        />
        <Input
          controlSize="sm"
          aria-label={label}
          disabled={disabled}
          value={value}
          onChange={(e) => onCommit(e.target.value)}
        />
      </div>
    </Field>
  )
}

export function InspectorPanel({
  floor,
  displayUnit,
  selection,
  diff,
  showDiff,
  isReadOnly,
  onHoverWallFace,
  onCommitFloor,
  onSplitWallAtMidpoint,
  onDeleteSelection,
  onUploadFurnitureGlb
}: InspectorPanelProps): React.ReactElement {
  const glbInputRef = useRef<HTMLInputElement>(null)

  const floorMeasurements = useMemo(() => computeFloorMeasurements(floor), [floor])
  const floorDiff = useMemo(
    () => (showDiff && diff ? diff.floors.find((f) => f.floorId === floor.id) ?? null : null),
    [diff, floor.id, showDiff]
  )

  const selectedWall =
    selection?.kind === 'wall' ? floor.walls.find((w) => w.id === selection.id) ?? null : null
  const selectedOpening =
    selection?.kind === 'opening' ? floor.openings.find((o) => o.id === selection.id) ?? null : null
  const selectedRoom =
    selection?.kind === 'room' ? floor.rooms.find((r) => r.id === selection.id) ?? null : null
  const selectedFurniture =
    selection?.kind === 'furniture'
      ? floor.furniture.find((f) => f.id === selection.id) ?? null
      : null
  const selectedPoint =
    selection?.kind === 'utility-point'
      ? floor.utilityPoints.find((p) => p.id === selection.id) ?? null
      : null
  const selectedRun =
    selection?.kind === 'utility-run'
      ? floor.utilityRuns.find((r) => r.id === selection.id) ?? null
      : null
  const selectedAnnotation =
    selection?.kind === 'annotation'
      ? floor.annotations.find((a) => a.id === selection.id) ?? null
      : null

  const updateWall = (wallId: string, updater: (w: Wall) => Wall, desc: string) => {
    const nextFloor: Floor = {
      ...floor,
      walls: floor.walls.map((w) => (w.id === wallId ? updater(w) : w))
    }
    onCommitFloor(nextFloor, desc)
  }

  const updateOpening = (openingId: string, updater: (o: Opening) => Opening, desc: string) => {
    const nextFloor: Floor = {
      ...floor,
      openings: floor.openings.map((o) => (o.id === openingId ? updater(o) : o))
    }
    onCommitFloor(nextFloor, desc)
  }

  const updateRoom = (roomId: string, updater: (r: Room) => Room, desc: string) => {
    const nextFloor: Floor = {
      ...floor,
      rooms: floor.rooms.map((r) => (r.id === roomId ? updater(r) : r))
    }
    onCommitFloor(nextFloor, desc)
  }

  const updateFurniture = (itemId: string, updater: (f: FurnitureItem) => FurnitureItem, desc: string) => {
    const nextFloor: Floor = {
      ...floor,
      furniture: floor.furniture.map((f) => (f.id === itemId ? updater(f) : f))
    }
    onCommitFloor(nextFloor, desc)
  }

  const updatePoint = (pointId: string, updater: (p: UtilityPoint) => UtilityPoint, desc: string) => {
    const nextFloor: Floor = {
      ...floor,
      utilityPoints: floor.utilityPoints.map((p) => (p.id === pointId ? updater(p) : p))
    }
    onCommitFloor(nextFloor, desc)
  }

  const updateRun = (runId: string, updater: (r: UtilityRun) => UtilityRun, desc: string) => {
    const nextFloor: Floor = {
      ...floor,
      utilityRuns: floor.utilityRuns.map((r) => (r.id === runId ? updater(r) : r))
    }
    onCommitFloor(nextFloor, desc)
  }

  const updateAnnotation = (annId: string, updater: (a: Annotation) => Annotation, desc: string) => {
    const nextFloor: Floor = {
      ...floor,
      annotations: floor.annotations.map((a) => (a.id === annId ? updater(a) : a))
    }
    onCommitFloor(nextFloor, desc)
  }

  let title = floor.name
  if (selectedWall) title = 'Wall'
  else if (selectedOpening) title = 'Opening'
  else if (selectedRoom) title = selectedRoom.name || 'Room'
  else if (selectedFurniture) title = selectedFurniture.name || 'Furniture'
  else if (selectedPoint) title = UTILITY_POINT_SPECS[selectedPoint.kind].label
  else if (selectedRun) title = UTILITY_RUN_SPECS[selectedRun.kind].label
  else if (selectedAnnotation) title = 'Annotation'

  return (
    <aside className="spaces-inspector" aria-label="Inspector panel">
      <div className="spaces-inspector-head">
        <h2 className="spaces-inspector-title">{title}</h2>
        {selection && (
          <Badge mono>{selection.kind}</Badge>
        )}
      </div>

      <div className="spaces-inspector-body">
        {selectedWall && (
          <>
            <section className="spaces-inspector-section">
              <h3 className="spaces-section-title">Geometry</h3>
              <div className="spaces-stat-row">
                <span className="spaces-stat-label">Length</span>
                <span className="spaces-stat-value">
                  {formatLength(wallLengthMm(selectedWall), displayUnit)}
                </span>
              </div>
              <div className="spaces-stat-row">
                <span className="spaces-stat-label">Openings</span>
                <span className="spaces-stat-value">
                  {floor.openings.filter((o) => o.wallId === selectedWall.id).length}
                </span>
              </div>
              <FormGrid>
                <UnitLengthInput
                  label="Thickness"
                  entityKey={selectedWall.id}
                  valueMm={selectedWall.thicknessMm}
                  displayUnit={displayUnit}
                  disabled={isReadOnly}
                  minPositive
                  onCommit={(nextMm) => {
                    if (nextMm !== undefined) {
                      updateWall(selectedWall.id, (w) => ({ ...w, thicknessMm: nextMm }), 'Update wall thickness')
                    }
                  }}
                />
                <UnitLengthInput
                  label="Height override"
                  entityKey={selectedWall.id}
                  valueMm={selectedWall.heightMm}
                  displayUnit={displayUnit}
                  disabled={isReadOnly}
                  allowEmpty
                  minPositive
                  placeholder={formatLength(floor.ceilingHeightMm, displayUnit)}
                  onCommit={(nextMm) =>
                    updateWall(
                      selectedWall.id,
                      (w) => {
                        const copy = { ...w }
                        if (nextMm === undefined) delete copy.heightMm
                        else copy.heightMm = nextMm
                        return copy
                      },
                      'Update wall height'
                    )
                  }
                />
              </FormGrid>
              <UnitLengthInput
                label="Base elevation"
                entityKey={selectedWall.id}
                valueMm={selectedWall.baseElevationMm}
                displayUnit={displayUnit}
                disabled={isReadOnly}
                allowEmpty
                placeholder={formatLength(0, displayUnit)}
                onCommit={(nextMm) =>
                  updateWall(
                    selectedWall.id,
                    (w) => {
                      const copy = { ...w }
                      if (nextMm === undefined) delete copy.baseElevationMm
                      else copy.baseElevationMm = nextMm
                      return copy
                    },
                    'Update wall base elevation'
                  )
                }
              />
            </section>

            <section className="spaces-inspector-section">
              <h3 className="spaces-section-title">Structural Core</h3>
              <Field label="Core material">
                <Select
                  controlSize="sm"
                  aria-label="Core material"
                  disabled={isReadOnly}
                  value={selectedWall.core.material}
                  onChange={(e) => {
                    const mat = e.target.value as WallCoreMaterial
                    updateWall(
                      selectedWall.id,
                      (w) => ({ ...w, core: { ...w.core, material: mat } }),
                      'Update wall core material'
                    )
                  }}
                >
                  {Object.values(WALL_CORE_SPECS).map((spec) => (
                    <option key={spec.material} value={spec.material}>
                      {spec.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Checkbox
                label="Load-bearing wall"
                checked={selectedWall.core.loadBearing}
                disabled={isReadOnly}
                onChange={(e) =>
                  updateWall(
                    selectedWall.id,
                    (w) => ({ ...w, core: { ...w.core, loadBearing: e.target.checked } }),
                    'Toggle load-bearing'
                  )
                }
              />
              <Checkbox
                label="Fire-rated"
                checked={Boolean(selectedWall.core.fireRated)}
                disabled={isReadOnly}
                onChange={(e) =>
                  updateWall(
                    selectedWall.id,
                    (w) => ({ ...w, core: { ...w.core, fireRated: e.target.checked } }),
                    'Toggle fire rating'
                  )
                }
              />
            </section>

            <section
              className="spaces-inspector-section spaces-inspector-section--hoverable"
              onMouseEnter={() => onHoverWallFace({ wallId: selectedWall.id, side: 'left' })}
              onMouseLeave={() => onHoverWallFace(null)}
            >
              <h3 className="spaces-section-title">
                <span>Left Finish</span>
              </h3>
              <Field label="Material">
                <Select
                  controlSize="sm"
                  aria-label="Left finish material"
                  disabled={isReadOnly}
                  value={selectedWall.leftFinish.material}
                  onChange={(e) => {
                    const mat = e.target.value as SurfaceMaterial
                    updateWall(
                      selectedWall.id,
                      (w) => ({
                        ...w,
                        leftFinish: {
                          ...w.leftFinish,
                          material: mat,
                          color: SURFACE_MATERIAL_SPECS[mat].defaultColor
                        }
                      }),
                      'Update left finish'
                    )
                  }}
                >
                  {Object.values(SURFACE_MATERIAL_SPECS).map((spec) => (
                    <option key={spec.material} value={spec.material}>
                      {spec.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <ColorHexField
                label="Left finish color"
                value={selectedWall.leftFinish.color}
                disabled={isReadOnly}
                onCommit={(color) =>
                  updateWall(
                    selectedWall.id,
                    (w) => ({ ...w, leftFinish: { ...w.leftFinish, color } }),
                    'Update left finish color'
                  )
                }
              />
            </section>

            <section
              className="spaces-inspector-section spaces-inspector-section--hoverable"
              onMouseEnter={() => onHoverWallFace({ wallId: selectedWall.id, side: 'right' })}
              onMouseLeave={() => onHoverWallFace(null)}
            >
              <h3 className="spaces-section-title">
                <span>Right Finish</span>
              </h3>
              <Field label="Material">
                <Select
                  controlSize="sm"
                  aria-label="Right finish material"
                  disabled={isReadOnly}
                  value={selectedWall.rightFinish.material}
                  onChange={(e) => {
                    const mat = e.target.value as SurfaceMaterial
                    updateWall(
                      selectedWall.id,
                      (w) => ({
                        ...w,
                        rightFinish: {
                          ...w.rightFinish,
                          material: mat,
                          color: SURFACE_MATERIAL_SPECS[mat].defaultColor
                        }
                      }),
                      'Update right finish'
                    )
                  }}
                >
                  {Object.values(SURFACE_MATERIAL_SPECS).map((spec) => (
                    <option key={spec.material} value={spec.material}>
                      {spec.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <ColorHexField
                label="Right finish color"
                value={selectedWall.rightFinish.color}
                disabled={isReadOnly}
                onCommit={(color) =>
                  updateWall(
                    selectedWall.id,
                    (w) => ({ ...w, rightFinish: { ...w.rightFinish, color } }),
                    'Update right finish color'
                  )
                }
              />
            </section>

            <section className="spaces-inspector-section">
              <Field label="Notes">
                <Textarea
                  aria-label="Wall notes"
                  rows={2}
                  disabled={isReadOnly}
                  value={selectedWall.notes ?? ''}
                  onChange={(e) =>
                    updateWall(
                      selectedWall.id,
                      (w) => ({ ...w, notes: e.target.value }),
                      'Update wall notes'
                    )
                  }
                />
              </Field>
              <div className="spaces-inspector-actions">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={isReadOnly}
                  onClick={() => onSplitWallAtMidpoint(selectedWall)}
                >
                  Split at Midpoint
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="spaces-btn-danger-ghost"
                  icon="trash"
                  disabled={isReadOnly}
                  onClick={onDeleteSelection}
                >
                  Delete
                </Button>
              </div>
            </section>
          </>
        )}

        {selectedOpening && (
          <section className="spaces-inspector-section">
            <h3 className="spaces-section-title">Opening</h3>
            <Field label="Kind">
              <Select
                controlSize="sm"
                aria-label="Opening kind"
                disabled={isReadOnly}
                value={selectedOpening.kind}
                onChange={(e) =>
                  updateOpening(
                    selectedOpening.id,
                    (o) => ({ ...o, kind: e.target.value as OpeningKind }),
                    'Update opening kind'
                  )
                }
              >
                {OPENING_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </Select>
            </Field>
            <FormGrid>
              <UnitLengthInput
                label="Offset"
                entityKey={selectedOpening.id}
                valueMm={selectedOpening.offsetMm}
                displayUnit={displayUnit}
                disabled={isReadOnly}
                onCommit={(nextMm) => {
                  if (nextMm !== undefined) {
                    updateOpening(selectedOpening.id, (o) => ({ ...o, offsetMm: nextMm }), 'Update opening offset')
                  }
                }}
              />
              <UnitLengthInput
                label="Width"
                entityKey={selectedOpening.id}
                valueMm={selectedOpening.widthMm}
                displayUnit={displayUnit}
                disabled={isReadOnly}
                minPositive
                onCommit={(nextMm) => {
                  if (nextMm !== undefined) {
                    updateOpening(selectedOpening.id, (o) => ({ ...o, widthMm: nextMm }), 'Update opening width')
                  }
                }}
              />
              <UnitLengthInput
                label="Height"
                entityKey={selectedOpening.id}
                valueMm={selectedOpening.heightMm}
                displayUnit={displayUnit}
                disabled={isReadOnly}
                minPositive
                onCommit={(nextMm) => {
                  if (nextMm !== undefined) {
                    updateOpening(selectedOpening.id, (o) => ({ ...o, heightMm: nextMm }), 'Update opening height')
                  }
                }}
              />
              <UnitLengthInput
                label="Sill height"
                entityKey={selectedOpening.id}
                valueMm={selectedOpening.sillHeightMm}
                displayUnit={displayUnit}
                disabled={isReadOnly}
                onCommit={(nextMm) => {
                  if (nextMm !== undefined) {
                    updateOpening(
                      selectedOpening.id,
                      (o) => ({ ...o, sillHeightMm: nextMm }),
                      'Update opening sill height'
                    )
                  }
                }}
              />
            </FormGrid>
            <FormGrid>
              <Field label="Swing side">
                <Select
                  controlSize="sm"
                  aria-label="Swing side"
                  disabled={isReadOnly}
                  value={selectedOpening.swingSide ?? 'right'}
                  onChange={(e) =>
                    updateOpening(
                      selectedOpening.id,
                      (o) => ({ ...o, swingSide: e.target.value as 'left' | 'right' }),
                      'Update swing side'
                    )
                  }
                >
                  <option value="left">Left</option>
                  <option value="right">Right</option>
                </Select>
              </Field>
              <Field label="Hinge end">
                <Select
                  controlSize="sm"
                  aria-label="Hinge end"
                  disabled={isReadOnly}
                  value={selectedOpening.hingeEnd ?? 'start'}
                  onChange={(e) =>
                    updateOpening(
                      selectedOpening.id,
                      (o) => ({ ...o, hingeEnd: e.target.value as 'start' | 'end' }),
                      'Update hinge end'
                    )
                  }
                >
                  <option value="start">Start</option>
                  <option value="end">End</option>
                </Select>
              </Field>
            </FormGrid>
            <Field label="Notes">
              <Textarea
                rows={2}
                aria-label="Opening notes"
                disabled={isReadOnly}
                value={selectedOpening.notes ?? ''}
                onChange={(e) =>
                  updateOpening(selectedOpening.id, (o) => ({ ...o, notes: e.target.value }), 'Update opening notes')
                }
              />
            </Field>
            <Button
              size="sm"
              variant="ghost"
              className="spaces-btn-danger-ghost"
              icon="trash"
              disabled={isReadOnly}
              onClick={onDeleteSelection}
            >
              Delete
            </Button>
          </section>
        )}

        {selectedRoom && (
          <>
            <section className="spaces-inspector-section">
              <h3 className="spaces-section-title">Room</h3>
              <Field label="Name">
                <Input
                  controlSize="sm"
                  aria-label="Room name"
                  disabled={isReadOnly}
                  value={selectedRoom.name}
                  onChange={(e) =>
                    updateRoom(selectedRoom.id, (r) => ({ ...r, name: e.target.value }), 'Rename room')
                  }
                />
              </Field>
              <Field label="Category">
                <Select
                  controlSize="sm"
                  aria-label="Room category"
                  disabled={isReadOnly}
                  value={selectedRoom.category}
                  onChange={(e) =>
                    updateRoom(
                      selectedRoom.id,
                      (r) => ({ ...r, category: e.target.value as RoomCategory }),
                      'Update room category'
                    )
                  }
                >
                  {ROOM_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className="spaces-stat-row">
                <span className="spaces-stat-label">Net area</span>
                <span className="spaces-stat-value">
                  {formatArea(polygonAreaSqMm(selectedRoom.polygon), displayUnit)}
                </span>
              </div>
              <div className="spaces-stat-row">
                <span className="spaces-stat-label">Perimeter</span>
                <span className="spaces-stat-value">
                  {formatLength(polygonPerimeterMm(selectedRoom.polygon), displayUnit)}
                </span>
              </div>
              <UnitLengthInput
                label="Ceiling height override"
                entityKey={selectedRoom.id}
                valueMm={selectedRoom.ceilingHeightMm}
                displayUnit={displayUnit}
                disabled={isReadOnly}
                allowEmpty
                minPositive
                placeholder={formatLength(floor.ceilingHeightMm, displayUnit)}
                onCommit={(nextMm) =>
                  updateRoom(
                    selectedRoom.id,
                    (r) => {
                      const copy = { ...r }
                      if (nextMm === undefined) delete copy.ceilingHeightMm
                      else copy.ceilingHeightMm = nextMm
                      return copy
                    },
                    'Update room ceiling height'
                  )
                }
              />
            </section>

            <section className="spaces-inspector-section">
              <h3 className="spaces-section-title">Floor & Ceiling Finishes</h3>
              <Field label="Floor material">
                <Select
                  controlSize="sm"
                  aria-label="Floor material"
                  disabled={isReadOnly}
                  value={selectedRoom.floorFinish.material}
                  onChange={(e) => {
                    const mat = e.target.value as FloorMaterial
                    updateRoom(
                      selectedRoom.id,
                      (r) => ({
                        ...r,
                        floorFinish: {
                          ...r.floorFinish,
                          material: mat,
                          color: FLOOR_MATERIAL_SPECS[mat].defaultColor
                        }
                      }),
                      'Update floor material'
                    )
                  }}
                >
                  {Object.values(FLOOR_MATERIAL_SPECS).map((spec) => (
                    <option key={spec.material} value={spec.material}>
                      {spec.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <ColorHexField
                label="Floor color"
                value={selectedRoom.floorFinish.color}
                disabled={isReadOnly}
                onCommit={(color) =>
                  updateRoom(
                    selectedRoom.id,
                    (r) => ({ ...r, floorFinish: { ...r.floorFinish, color } }),
                    'Update floor color'
                  )
                }
              />
              <Field label="Ceiling material">
                <Select
                  controlSize="sm"
                  aria-label="Ceiling material"
                  disabled={isReadOnly}
                  value={selectedRoom.ceilingFinish.material}
                  onChange={(e) => {
                    const mat = e.target.value as SurfaceMaterial
                    updateRoom(
                      selectedRoom.id,
                      (r) => ({
                        ...r,
                        ceilingFinish: {
                          ...r.ceilingFinish,
                          material: mat,
                          color: SURFACE_MATERIAL_SPECS[mat].defaultColor
                        }
                      }),
                      'Update ceiling material'
                    )
                  }}
                >
                  {Object.values(SURFACE_MATERIAL_SPECS).map((spec) => (
                    <option key={spec.material} value={spec.material}>
                      {spec.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <ColorHexField
                label="Ceiling color"
                value={selectedRoom.ceilingFinish.color}
                disabled={isReadOnly}
                onCommit={(color) =>
                  updateRoom(
                    selectedRoom.id,
                    (r) => ({ ...r, ceilingFinish: { ...r.ceilingFinish, color } }),
                    'Update ceiling color'
                  )
                }
              />
              <Button
                size="sm"
                variant="ghost"
                className="spaces-btn-danger-ghost"
                icon="trash"
                disabled={isReadOnly}
                onClick={onDeleteSelection}
              >
                Delete
              </Button>
            </section>
          </>
        )}

        {selectedFurniture && (
          <>
            <section className="spaces-inspector-section">
              <h3 className="spaces-section-title">Furniture</h3>
              <Field label="Name">
                <Input
                  controlSize="sm"
                  aria-label="Furniture name"
                  disabled={isReadOnly}
                  value={selectedFurniture.name}
                  onChange={(e) =>
                    updateFurniture(
                      selectedFurniture.id,
                      (f) => ({ ...f, name: e.target.value }),
                      'Rename furniture'
                    )
                  }
                />
              </Field>
              <Field label="Preset">
                <Select
                  controlSize="sm"
                  aria-label="Furniture preset"
                  disabled={isReadOnly}
                  value={selectedFurniture.preset}
                  onChange={(e) => {
                    const preset = e.target.value as FurniturePreset
                    const spec = FURNITURE_CATALOG[preset]
                    updateFurniture(
                      selectedFurniture.id,
                      (f) => ({
                        ...f,
                        preset,
                        category: spec.category,
                        widthMm: spec.defaultWidthMm,
                        depthMm: spec.defaultDepthMm,
                        heightMm: spec.defaultHeightMm
                      }),
                      'Change furniture preset'
                    )
                  }}
                >
                  {Object.values(FURNITURE_CATALOG).map((spec) => (
                    <option key={spec.preset} value={spec.preset}>
                      {spec.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <FormGrid>
                <UnitLengthInput
                  label="Width"
                  entityKey={selectedFurniture.id}
                  valueMm={selectedFurniture.widthMm}
                  displayUnit={displayUnit}
                  disabled={isReadOnly}
                  minPositive
                  onCommit={(nextMm) => {
                    if (nextMm !== undefined) {
                      updateFurniture(selectedFurniture.id, (f) => ({ ...f, widthMm: nextMm }), 'Resize furniture width')
                    }
                  }}
                />
                <UnitLengthInput
                  label="Depth"
                  entityKey={selectedFurniture.id}
                  valueMm={selectedFurniture.depthMm}
                  displayUnit={displayUnit}
                  disabled={isReadOnly}
                  minPositive
                  onCommit={(nextMm) => {
                    if (nextMm !== undefined) {
                      updateFurniture(selectedFurniture.id, (f) => ({ ...f, depthMm: nextMm }), 'Resize furniture depth')
                    }
                  }}
                />
                <UnitLengthInput
                  label="Height"
                  entityKey={selectedFurniture.id}
                  valueMm={selectedFurniture.heightMm}
                  displayUnit={displayUnit}
                  disabled={isReadOnly}
                  minPositive
                  onCommit={(nextMm) => {
                    if (nextMm !== undefined) {
                      updateFurniture(selectedFurniture.id, (f) => ({ ...f, heightMm: nextMm }), 'Resize furniture height')
                    }
                  }}
                />
                <UnitLengthInput
                  label="Elevation"
                  entityKey={selectedFurniture.id}
                  valueMm={selectedFurniture.elevationMm}
                  displayUnit={displayUnit}
                  disabled={isReadOnly}
                  onCommit={(nextMm) => {
                    if (nextMm !== undefined) {
                      updateFurniture(
                        selectedFurniture.id,
                        (f) => ({ ...f, elevationMm: nextMm }),
                        'Move furniture elevation'
                      )
                    }
                  }}
                />
              </FormGrid>
              <Field label="Rotation (°)">
                <Input
                  controlSize="sm"
                  type="number"
                  aria-label="Furniture rotation"
                  disabled={isReadOnly}
                  value={String(selectedFurniture.rotationDeg)}
                  onChange={(e) => {
                    const n = Number(e.target.value)
                    if (Number.isFinite(n)) {
                      updateFurniture(
                        selectedFurniture.id,
                        (f) => ({ ...f, rotationDeg: ((n % 360) + 360) % 360 }),
                        'Rotate furniture'
                      )
                    }
                  }}
                />
              </Field>
            </section>

            <section className="spaces-inspector-section">
              <h3 className="spaces-section-title">Appearance & Model</h3>
              <Field label="Material">
                <Select
                  controlSize="sm"
                  aria-label="Furniture material"
                  disabled={isReadOnly}
                  value={selectedFurniture.material}
                  onChange={(e) =>
                    updateFurniture(
                      selectedFurniture.id,
                      (f) => ({ ...f, material: e.target.value as FurnitureMaterial }),
                      'Update furniture material'
                    )
                  }
                >
                  {FURNITURE_MATERIALS.map((mat) => (
                    <option key={mat} value={mat}>
                      {mat}
                    </option>
                  ))}
                </Select>
              </Field>
              <ColorHexField
                label="Color"
                value={selectedFurniture.color}
                disabled={isReadOnly}
                onCommit={(color) =>
                  updateFurniture(selectedFurniture.id, (f) => ({ ...f, color }), 'Update furniture color')
                }
              />
              <div className="spaces-stat-row">
                <span className="spaces-stat-label">Lock position</span>
                <Switch
                  checked={Boolean(selectedFurniture.locked)}
                  disabled={isReadOnly}
                  aria-label="Lock furniture position"
                  onCheckedChange={(locked) =>
                    updateFurniture(selectedFurniture.id, (f) => ({ ...f, locked }), 'Toggle furniture lock')
                  }
                />
              </div>
              {onUploadFurnitureGlb && (
                <>
                  <input
                    ref={glbInputRef}
                    type="file"
                    accept=".glb"
                    hidden
                    onChange={(e) => {
                      const file = e.target.files?.[0]
                      e.target.value = ''
                      if (file) onUploadFurnitureGlb(selectedFurniture.id, file)
                    }}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    icon="upload"
                    disabled={isReadOnly}
                    onClick={() => glbInputRef.current?.click()}
                  >
                    {selectedFurniture.customModelAsset ? 'Replace .glb Model' : 'Attach .glb Model'}
                  </Button>
                </>
              )}
              <Field label="Notes">
                <Textarea
                  rows={2}
                  aria-label="Furniture notes"
                  disabled={isReadOnly}
                  value={selectedFurniture.notes ?? ''}
                  onChange={(e) =>
                    updateFurniture(selectedFurniture.id, (f) => ({ ...f, notes: e.target.value }), 'Update furniture notes')
                  }
                />
              </Field>
              <Button
                size="sm"
                variant="ghost"
                className="spaces-btn-danger-ghost"
                icon="trash"
                disabled={isReadOnly}
                onClick={onDeleteSelection}
              >
                Delete
              </Button>
            </section>
          </>
        )}

        {selectedPoint && (
          <section className="spaces-inspector-section">
            <h3 className="spaces-section-title">Utility Point</h3>
            <Field label="Kind">
              <Select
                controlSize="sm"
                aria-label="Utility point kind"
                disabled={isReadOnly}
                value={selectedPoint.kind}
                onChange={(e) => {
                  const kind = e.target.value as UtilityPointKind
                  const spec = UTILITY_POINT_SPECS[kind]
                  updatePoint(
                    selectedPoint.id,
                    (p) => ({ ...p, kind, system: spec.system }),
                    'Update utility point kind'
                  )
                }}
              >
                {Object.values(UTILITY_POINT_SPECS).map((spec) => (
                  <option key={spec.kind} value={spec.kind}>
                    {`${spec.label} (${spec.system})`}
                  </option>
                ))}
              </Select>
            </Field>
            <UnitLengthInput
              label="Elevation"
              entityKey={selectedPoint.id}
              valueMm={selectedPoint.elevationMm}
              displayUnit={displayUnit}
              disabled={isReadOnly}
              onCommit={(nextMm) => {
                if (nextMm !== undefined) {
                  updatePoint(
                    selectedPoint.id,
                    (p) => ({ ...p, elevationMm: nextMm }),
                    'Update utility elevation'
                  )
                }
              }}
            />
            <Field label="Circuit / Zone">
              <Input
                controlSize="sm"
                aria-label="Circuit or zone"
                disabled={isReadOnly}
                value={selectedPoint.circuitOrZone ?? ''}
                onChange={(e) =>
                  updatePoint(
                    selectedPoint.id,
                    (p) => ({ ...p, circuitOrZone: e.target.value }),
                    'Update circuit or zone'
                  )
                }
              />
            </Field>
            <Field label="Label">
              <Input
                controlSize="sm"
                aria-label="Utility label"
                disabled={isReadOnly}
                value={selectedPoint.label ?? ''}
                onChange={(e) =>
                  updatePoint(
                    selectedPoint.id,
                    (p) => ({ ...p, label: e.target.value }),
                    'Update utility label'
                  )
                }
              />
            </Field>
            <Button
              size="sm"
              variant="ghost"
              className="spaces-btn-danger-ghost"
              icon="trash"
              disabled={isReadOnly}
              onClick={onDeleteSelection}
            >
              Delete
            </Button>
          </section>
        )}

        {selectedRun && (
          <section className="spaces-inspector-section">
            <h3 className="spaces-section-title">Utility Run</h3>
            <Field label="Kind">
              <Select
                controlSize="sm"
                aria-label="Utility run kind"
                disabled={isReadOnly}
                value={selectedRun.kind}
                onChange={(e) => {
                  const kind = e.target.value as UtilityRunKind
                  const spec = UTILITY_RUN_SPECS[kind]
                  updateRun(
                    selectedRun.id,
                    (r) => ({ ...r, kind, system: spec.system }),
                    'Update utility run kind'
                  )
                }}
              >
                {Object.values(UTILITY_RUN_SPECS).map((spec) => (
                  <option key={spec.kind} value={spec.kind}>
                    {`${spec.label} (${spec.system})`}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Mounting">
              <Select
                controlSize="sm"
                aria-label="Utility mounting"
                disabled={isReadOnly}
                value={selectedRun.mounting}
                onChange={(e) =>
                  updateRun(
                    selectedRun.id,
                    (r) => ({ ...r, mounting: e.target.value as UtilityMounting }),
                    'Update utility mounting'
                  )
                }
              >
                {UTILITY_MOUNTINGS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </Select>
            </Field>
            <UnitLengthInput
              label="Diameter"
              entityKey={selectedRun.id}
              valueMm={selectedRun.diameterMm}
              displayUnit={displayUnit}
              disabled={isReadOnly}
              allowEmpty
              minPositive
              onCommit={(nextMm) =>
                updateRun(
                  selectedRun.id,
                  (r) => {
                    const copy = { ...r }
                    if (nextMm === undefined) delete copy.diameterMm
                    else copy.diameterMm = nextMm
                    return copy
                  },
                  'Update utility diameter'
                )
              }
            />
            <div className="spaces-stat-row">
              <span className="spaces-stat-label">3D Length</span>
              <span className="spaces-stat-value">
                {formatLength(
                  selectedRun.points.slice(1).reduce((sum, pt, idx) => {
                    const prev = selectedRun.points[idx]
                    return sum + Math.hypot(pt.x - prev.x, pt.y - prev.y, pt.elevationMm - prev.elevationMm)
                  }, 0),
                  displayUnit
                )}
              </span>
            </div>
            <Field label="Circuit / Zone">
              <Input
                controlSize="sm"
                aria-label="Run circuit or zone"
                disabled={isReadOnly}
                value={selectedRun.circuitOrZone ?? ''}
                onChange={(e) =>
                  updateRun(
                    selectedRun.id,
                    (r) => ({ ...r, circuitOrZone: e.target.value }),
                    'Update run circuit'
                  )
                }
              />
            </Field>
            <Button
              size="sm"
              variant="ghost"
              className="spaces-btn-danger-ghost"
              icon="trash"
              disabled={isReadOnly}
              onClick={onDeleteSelection}
            >
              Delete
            </Button>
          </section>
        )}

        {selectedAnnotation && (
          <section className="spaces-inspector-section">
            <h3 className="spaces-section-title">Annotation</h3>
            <Field label="Text">
              <Textarea
                rows={3}
                aria-label="Annotation text"
                disabled={isReadOnly}
                value={selectedAnnotation.text}
                onChange={(e) =>
                  updateAnnotation(
                    selectedAnnotation.id,
                    (a) => ({ ...a, text: e.target.value }),
                    'Update annotation'
                  )
                }
              />
            </Field>
            <Button
              size="sm"
              variant="ghost"
              className="spaces-btn-danger-ghost"
              icon="trash"
              disabled={isReadOnly}
              onClick={onDeleteSelection}
            >
              Delete
            </Button>
          </section>
        )}

        {!selection && (
          <>
            <section className="spaces-inspector-section">
              <h3 className="spaces-section-title">Floor Summary</h3>
              <div className="spaces-stat-row">
                <span className="spaces-stat-label">Net area</span>
                <span className="spaces-stat-value">
                  {formatArea(floorMeasurements.totalNetFloorAreaSqMm, displayUnit)}
                </span>
              </div>
              <div className="spaces-stat-row">
                <span className="spaces-stat-label">Ceiling height</span>
                <span className="spaces-stat-value">
                  {formatLength(floor.ceilingHeightMm, displayUnit)}
                </span>
              </div>
              <div className="spaces-stat-row">
                <span className="spaces-stat-label">Walls / Openings</span>
                <span className="spaces-stat-value">
                  {`${floorMeasurements.wallCount} / ${floorMeasurements.openingCount}`}
                </span>
              </div>
              <div className="spaces-stat-row">
                <span className="spaces-stat-label">Furniture / Utilities</span>
                <span className="spaces-stat-value">
                  {`${floorMeasurements.furnitureCount} / ${floorMeasurements.utilityPointCount}`}
                </span>
              </div>
            </section>

            {floorMeasurements.rooms.length > 0 && (
              <section className="spaces-inspector-section">
                <h3 className="spaces-section-title">Rooms</h3>
                {floorMeasurements.rooms.map((rm) => (
                  <div key={rm.roomId} className="spaces-stat-row">
                    <span className="spaces-stat-label">{rm.name}</span>
                    <span className="spaces-stat-value">
                      {formatArea(rm.areaSqMm, displayUnit)}
                    </span>
                  </div>
                ))}
              </section>
            )}

            {floorMeasurements.wallFinishAreas.length > 0 && (
              <section className="spaces-inspector-section">
                <h3 className="spaces-section-title">Wall Finishes</h3>
                {floorMeasurements.wallFinishAreas.map((fa) => (
                  <div key={`${fa.material}-${fa.color}`} className="spaces-stat-row">
                    <span className="spaces-stat-label">{fa.material}</span>
                    <span className="spaces-stat-value">
                      {formatArea(fa.areaSqMm, displayUnit)}
                    </span>
                  </div>
                ))}
              </section>
            )}
          </>
        )}

        {showDiff && diff && (
          <section className="spaces-inspector-section">
            <h3 className="spaces-section-title">
              <span>As-Built Diff</span>
              {diff.loadBearingAlert && <Badge tone="err">Load-Bearing</Badge>}
            </h3>
            <div className="spaces-stat-row">
              <span className="spaces-stat-label">Summary</span>
              <span className="spaces-stat-value">
                {`${diff.counts.added} added · ${diff.counts.modified} modified · ${diff.counts.removed} removed`}
              </span>
            </div>
            {floorDiff && floorDiff.items.some((i) => i.status !== 'unchanged') ? (
              <div className="spaces-diff-list">
                {floorDiff.items
                  .filter((i) => i.status !== 'unchanged')
                  .map((item) => {
                    const isLbAlert =
                      item.entityKind === 'wall' &&
                      Boolean(item.loadBearing) &&
                      (item.status === 'removed' || (item.removedSpans?.length ?? 0) > 0)
                    return (
                      <div
                        key={`${item.entityKind}-${item.id}`}
                        className={`spaces-diff-row${isLbAlert ? ' is-lb' : ''}`}
                      >
                        <span>{item.summary}</span>
                        <Badge
                          tone={
                            isLbAlert || item.status === 'removed'
                              ? 'err'
                              : item.status === 'added'
                                ? 'ok'
                                : 'warn'
                          }
                        >
                          {item.status}
                        </Badge>
                      </div>
                    )
                  })}
              </div>
            ) : (
              <span className="spaces-stat-label">No changes on this floor.</span>
            )}
          </section>
        )}
      </div>
    </aside>
  )
}
