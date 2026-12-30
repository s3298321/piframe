import React, { useRef, useState } from 'react'
import {
  Badge,
  Button,
  Checkbox,
  Icon,
  IconButton,
  Menu,
  PillBar,
  Popover,
  SegmentedControl,
  Select,
  type MenuItem
} from '@piframe/ui/react'
import type {
  DisplayUnit,
  Floor,
  LayerVisibility,
  ScenarioDiff,
  ScenarioSummary,
  SpaceRecord,
  SpaceSummary,
  ViewMode
} from '../../shared/types'

export interface TopBarProps {
  spaces: SpaceSummary[]
  activeSpace: SpaceRecord | null
  activeScenario: ScenarioSummary | null
  floors: Floor[]
  activeFloorId: string | null
  viewMode: ViewMode
  displayUnit: DisplayUnit
  layers: LayerVisibility
  diff: ScenarioDiff | null
  canUndo: boolean
  canRedo: boolean
  isReadOnly: boolean
  inspectorOpen: boolean
  onSelectSpace: (spaceId: string) => void
  onSelectScenario: (scenarioId: string) => void
  onSelectFloor: (floorId: string) => void
  onChangeViewMode: (mode: ViewMode) => void
  onChangeUnit: (unit: DisplayUnit) => void
  onToggleLayer: (key: keyof LayerVisibility, value: boolean) => void
  onToggleLock: () => void
  onToggleDiff: () => void
  onUndo: () => void
  onRedo: () => void
  onToggleInspector: () => void
  onOpenNewSpace: () => void
  onOpenEditSpace: () => void
  onOpenDeleteSpace: () => void
  onOpenNewScenario: () => void
  onOpenRenameScenario: () => void
  onOpenPromoteScenario: () => void
  onOpenDeleteScenario: () => void
  onOpenAddFloor: () => void
  onOpenEditFloor: () => void
  onOpenDeleteFloor: () => void
  onOpenTakeoff: () => void
  onActivateTrace: () => void
}

const LAYER_GROUPS: Array<{
  heading: string
  items: Array<{ key: keyof LayerVisibility; label: string }>
}> = [
  {
    heading: 'Plan',
    items: [
      { key: 'grid', label: 'Grid' },
      { key: 'dimensions', label: 'Dimensions' },
      { key: 'wallFinishes', label: 'Wall finishes' },
      { key: 'rooms', label: 'Rooms' },
      { key: 'furniture', label: 'Furniture' },
      { key: 'annotations', label: 'Annotations' },
      { key: 'trace', label: 'Trace underlay' }
    ]
  },
  {
    heading: 'Utilities',
    items: [
      { key: 'electrical', label: 'Electrical' },
      { key: 'plumbing', label: 'Plumbing' },
      { key: 'hvac', label: 'HVAC' },
      { key: 'lighting', label: 'Lighting' },
      { key: 'network', label: 'Network' }
    ]
  }
]

export function TopBar({
  spaces,
  activeSpace,
  activeScenario,
  floors,
  activeFloorId,
  viewMode,
  displayUnit,
  layers,
  diff,
  canUndo,
  canRedo,
  isReadOnly,
  inspectorOpen,
  onSelectSpace,
  onSelectScenario,
  onSelectFloor,
  onChangeViewMode,
  onChangeUnit,
  onToggleLayer,
  onToggleLock,
  onToggleDiff,
  onUndo,
  onRedo,
  onToggleInspector,
  onOpenNewSpace,
  onOpenEditSpace,
  onOpenDeleteSpace,
  onOpenNewScenario,
  onOpenRenameScenario,
  onOpenPromoteScenario,
  onOpenDeleteScenario,
  onOpenAddFloor,
  onOpenEditFloor,
  onOpenDeleteFloor,
  onOpenTakeoff,
  onActivateTrace
}: TopBarProps): React.ReactElement {
  const [layersOpen, setLayersOpen] = useState(false)
  const layersBtnRef = useRef<HTMLButtonElement>(null)

  const isArchived = Boolean(activeScenario?.isArchived)
  const isLocked = Boolean(activeScenario?.isLocked)
  const isAsBuilt = Boolean(activeScenario?.isAsBuilt)
  const canDiff = Boolean(activeScenario && !isAsBuilt)
  const diffTotal = diff
    ? diff.counts.added + diff.counts.removed + diff.counts.modified
    : 0

  const lockLabel = isLocked ? 'Unlock' : isAsBuilt ? 'Lock As-Built' : 'Lock'
  const lockTooltip = isArchived
    ? 'Archived baseline is permanently read-only'
    : isLocked
      ? 'Unlock scenario for editing'
      : isAsBuilt
        ? 'Lock As-Built baseline against accidental edits'
        : 'Lock scenario against edits'

  const menuItems: MenuItem[] = [
    {
      id: 'new-space',
      label: 'New Space…',
      icon: <Icon name="plus" size={14} />,
      onSelect: onOpenNewSpace
    }
  ]

  if (activeSpace) {
    menuItems.push(
      {
        id: 'edit-space',
        label: 'Edit Space…',
        icon: <Icon name="edit" size={14} />,
        onSelect: onOpenEditSpace
      },
      {
        id: 'delete-space',
        label: 'Delete Space…',
        icon: <Icon name="trash" size={14} />,
        danger: true,
        onSelect: onOpenDeleteSpace
      },
      {
        id: 'new-scenario',
        label: 'New Scenario…',
        separatorBefore: true,
        icon: <Icon name="copy" size={14} />,
        onSelect: onOpenNewScenario
      }
    )
  }

  if (activeSpace && activeScenario) {
    menuItems.push(
      {
        id: 'rename-scenario',
        label: 'Rename Scenario…',
        icon: <Icon name="edit" size={14} />,
        disabled: isReadOnly,
        onSelect: onOpenRenameScenario
      },
      {
        id: 'promote-scenario',
        label: 'Promote to As-Built…',
        icon: <Icon name="check" size={14} />,
        disabled: isAsBuilt || isArchived,
        onSelect: onOpenPromoteScenario
      },
      {
        id: 'delete-scenario',
        label: 'Delete Scenario…',
        icon: <Icon name="trash" size={14} />,
        danger: true,
        disabled: isAsBuilt || isLocked || isArchived,
        onSelect: onOpenDeleteScenario
      },
      {
        id: 'add-floor',
        label: 'Add Floor…',
        separatorBefore: true,
        icon: <Icon name="plus" size={14} />,
        disabled: isReadOnly,
        onSelect: onOpenAddFloor
      },
      {
        id: 'edit-floor',
        label: 'Edit Floor…',
        icon: <Icon name="edit" size={14} />,
        disabled: isReadOnly || !activeFloorId,
        onSelect: onOpenEditFloor
      },
      {
        id: 'delete-floor',
        label: 'Delete Floor…',
        icon: <Icon name="trash" size={14} />,
        danger: true,
        disabled: isReadOnly || floors.length <= 1,
        onSelect: onOpenDeleteFloor
      },
      {
        id: 'trace-tool',
        label: 'Trace Underlay',
        separatorBefore: true,
        icon: <Icon name="image" size={14} />,
        disabled: isReadOnly,
        onSelect: onActivateTrace
      },
      {
        id: 'takeoff',
        label: 'Measurements & Takeoff…',
        icon: <Icon name="table" size={14} />,
        onSelect: onOpenTakeoff
      }
    )
  }

  return (
    <header className="spaces-topbar" aria-label="Spaces toolbar">
      <div className="spaces-topbar-left">
        {spaces.length > 0 && activeSpace && (
          <PillBar className="spaces-header-pill spaces-header-pill--nav">
            <Select
              controlSize="sm"
              aria-label="Active space"
              className="spaces-topbar-select"
              value={activeSpace.id}
              onChange={(e) => onSelectSpace(e.target.value)}
            >
              {spaces.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
            {activeScenario && (
              <>
                <span className="spaces-topbar-sep" aria-hidden="true" />
                <Select
                  controlSize="sm"
                  aria-label="Active scenario"
                  className="spaces-topbar-select"
                  value={activeScenario.id}
                  onChange={(e) => onSelectScenario(e.target.value)}
                >
                  {activeSpace.scenarios.map((sc) => (
                    <option key={sc.id} value={sc.id}>
                      {sc.name}
                    </option>
                  ))}
                </Select>
              </>
            )}
            {floors.length > 0 && activeFloorId && (
              <>
                <span className="spaces-topbar-sep" aria-hidden="true" />
                <Select
                  controlSize="sm"
                  aria-label="Active floor"
                  className="spaces-topbar-select"
                  value={activeFloorId}
                  onChange={(e) => onSelectFloor(e.target.value)}
                >
                  {floors.map((fl) => (
                    <option key={fl.id} value={fl.id}>
                      {fl.name}
                    </option>
                  ))}
                </Select>
              </>
            )}
            {isArchived ? (
              <Badge tone="neutral">Archived</Badge>
            ) : isLocked ? (
              <Badge tone="warn">Locked</Badge>
            ) : isAsBuilt ? (
              <Badge tone="accent">As-Built</Badge>
            ) : null}
          </PillBar>
        )}
      </div>

      {activeSpace && activeScenario && (
        <div className="spaces-topbar-center">
          <SegmentedControl<ViewMode>
            variant="glass"
            ariaLabel="View mode"
            value={viewMode}
            onChange={onChangeViewMode}
            options={[
              { value: '2d', label: '2D' },
              { value: 'split', label: 'Split' },
              { value: '3d', label: '3D' }
            ]}
          />
        </div>
      )}

      <div className="spaces-topbar-right">
        <PillBar className="spaces-header-pill spaces-header-pill--actions">
          {activeSpace && activeScenario && (
            <>
              <Button
                size="sm"
                variant="ghost"
                icon={isLocked ? 'unlock' : 'lock'}
                disabled={isArchived}
                aria-pressed={isLocked}
                tooltip={lockTooltip}
                className={`spaces-btn-lock${isLocked ? ' is-locked' : ''}`}
                onClick={onToggleLock}
              >
                {lockLabel}
              </Button>

              {canDiff && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={diff?.loadBearingAlert ? 'warning' : 'review'}
                  active={layers.diff}
                  aria-pressed={layers.diff}
                  tooltip="Overlay As-Built changes"
                  className={[
                    'spaces-btn-diff',
                    layers.diff ? 'is-active' : '',
                    layers.diff && diff?.loadBearingAlert ? 'is-alert' : ''
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={onToggleDiff}
                >
                  <span>{diffTotal > 0 ? `Diff (${diffTotal})` : 'Diff'}</span>
                  {diffTotal > 0 && (
                    <span
                      className={`spaces-diff-dot${diff?.loadBearingAlert ? ' is-alert' : ''}`}
                      aria-hidden="true"
                    />
                  )}
                </Button>
              )}

              <span className="spaces-topbar-sep" aria-hidden="true" />

              <IconButton
                icon="undo"
                size="md"
                aria-label="Undo"
                tooltip="Undo (Cmd/Ctrl+Z)"
                disabled={isReadOnly || !canUndo}
                onClick={onUndo}
              />
              <IconButton
                icon="redo"
                size="md"
                aria-label="Redo"
                tooltip="Redo (Cmd/Ctrl+Shift+Z)"
                disabled={isReadOnly || !canRedo}
                onClick={onRedo}
              />

              <Button
                ref={layersBtnRef}
                size="sm"
                variant="ghost"
                icon="checkerboard"
                aria-expanded={layersOpen}
                tooltip="Toggle layers"
                onClick={() => setLayersOpen((o) => !o)}
              >
                Layers
              </Button>
              <Popover
                open={layersOpen}
                anchorRef={layersBtnRef}
                align="right"
                ariaLabel="Layers"
                className="spaces-popover"
                onClose={() => setLayersOpen(false)}
              >
                <div className="spaces-layers-popover">
                  {LAYER_GROUPS.map((group) => (
                    <div key={group.heading} className="spaces-layers-group">
                      <span className="spaces-layers-heading">{group.heading}</span>
                      {group.items.map((item) => (
                        <Checkbox
                          key={item.key}
                          label={item.label}
                          checked={layers[item.key]}
                          onChange={(e) => onToggleLayer(item.key, e.target.checked)}
                        />
                      ))}
                    </div>
                  ))}
                  {canDiff && (
                    <div className="spaces-layers-group">
                      <span className="spaces-layers-heading">Comparison</span>
                      <Checkbox
                        label="As-Built Diff"
                        checked={layers.diff}
                        onChange={(e) => onToggleLayer('diff', e.target.checked)}
                      />
                    </div>
                  )}
                </div>
              </Popover>

              <Select
                controlSize="sm"
                aria-label="Display unit"
                className="spaces-topbar-select--unit"
                value={displayUnit}
                onChange={(e) => onChangeUnit(e.target.value as DisplayUnit)}
              >
                <option value="cm">cm</option>
                <option value="mm">mm</option>
                <option value="m">m</option>
                <option value="ft-in">ft-in</option>
              </Select>

              <IconButton
                icon="info"
                size="md"
                aria-label="Toggle inspector"
                aria-pressed={inspectorOpen}
                active={inspectorOpen}
                tooltip="Toggle inspector panel"
                onClick={onToggleInspector}
              />
            </>
          )}

          <Menu
            label={<Icon name="moreHorizontal" size={16} />}
            ariaLabel="Spaces actions"
            showCaret={false}
            className="pf-icon-btn"
            panelClassName="spaces-menu"
            items={menuItems}
          />
        </PillBar>
      </div>
    </header>
  )
}
