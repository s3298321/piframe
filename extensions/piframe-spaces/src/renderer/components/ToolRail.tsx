import React from 'react'
import { IconButton, type IconName } from '@piframe/ui/react'
import type { DraftTool } from '../../shared/types'

export interface ToolRailProps {
  activeTool: DraftTool
  isReadOnly: boolean
  catalogOpen: boolean
  onSelectTool: (tool: DraftTool) => void
  onToggleCatalog: () => void
}

interface ToolDef {
  id: DraftTool
  label: string
  shortcut: string
  icon: IconName
  mutates: boolean
}

const TOOLS: ToolDef[] = [
  { id: 'select', label: 'Select', shortcut: 'V', icon: 'diagonalArrow', mutates: false },
  { id: 'wall', label: 'Wall', shortcut: 'W', icon: 'rectangle', mutates: true },
  { id: 'opening', label: 'Opening', shortcut: 'O', icon: 'fitWidth', mutates: true },
  { id: 'room', label: 'Room', shortcut: 'R', icon: 'table', mutates: true },
  { id: 'furniture', label: 'Furniture', shortcut: 'F', icon: 'archive', mutates: true },
  { id: 'utility-point', label: 'Utility Point', shortcut: 'U', icon: 'circle', mutates: true },
  { id: 'utility-run', label: 'Utility Run', shortcut: 'P', icon: 'connect', mutates: true },
  { id: 'measure', label: 'Measure', shortcut: 'M', icon: 'resize', mutates: false },
  { id: 'trace', label: 'Trace', shortcut: 'T', icon: 'image', mutates: true }
]

export function ToolRail({
  activeTool,
  isReadOnly,
  catalogOpen,
  onSelectTool,
  onToggleCatalog
}: ToolRailProps): React.ReactElement {
  return (
    <aside className="spaces-tool-rail" role="toolbar" aria-label="Drafting tools">
      {TOOLS.map((tool) => {
        const disabled = isReadOnly && tool.mutates
        const active = activeTool === tool.id
        const fullLabel = `${tool.label} (${tool.shortcut})`
        return (
          <IconButton
            key={tool.id}
            icon={tool.icon}
            size="sm"
            active={active}
            aria-label={fullLabel}
            aria-pressed={active}
            tooltip={disabled ? `${fullLabel} — scenario is read-only` : fullLabel}
            disabled={disabled}
            className="spaces-tool-btn"
            onClick={() => onSelectTool(tool.id)}
          />
        )
      })}
      <div className="spaces-tool-rail-sep" aria-hidden="true" />
      <IconButton
        icon="book"
        size="sm"
        active={catalogOpen}
        aria-label="Catalog"
        aria-pressed={catalogOpen}
        tooltip="Open furniture, openings & utilities catalog"
        className="spaces-tool-btn"
        onClick={onToggleCatalog}
      />
    </aside>
  )
}
