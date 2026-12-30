import React, { useMemo, useRef, useState } from 'react'
import { Icon, IconButton, SearchInput, Tabs } from '@piframe/ui/react'
import {
  FURNITURE_CATALOG,
  UTILITY_POINT_SPECS,
  UTILITY_RUN_SPECS,
  UTILITY_SYSTEM_COLORS
} from '../../shared/catalog'
import {
  MAX_GLB_MODEL_BYTES,
  type DisplayUnit,
  type DraftTool,
  type FurnitureCategory,
  type FurniturePreset,
  type OpeningKind,
  type UtilityPointKind,
  type UtilityRunKind
} from '../../shared/types'
import { formatLength } from '../../shared/units'

export type CatalogTab = 'furniture' | 'openings' | 'utilities'

export interface CatalogDrawerProps {
  open: boolean
  activeTab: CatalogTab
  displayUnit: DisplayUnit
  isReadOnly: boolean
  activeTool: DraftTool
  activeFurniturePreset: FurniturePreset
  activeOpeningKind: OpeningKind
  activeUtilityPointKind: UtilityPointKind
  activeUtilityRunKind: UtilityRunKind
  onChangeTab: (tab: CatalogTab) => void
  onSelectFurniturePreset: (preset: FurniturePreset) => void
  onSelectOpeningKind: (kind: OpeningKind) => void
  onSelectUtilityPointKind: (kind: UtilityPointKind) => void
  onSelectUtilityRunKind: (kind: UtilityRunKind) => void
  onImportGlb: (file: File) => void
  onClose: () => void
}

const OPENING_OPTIONS: Array<{ kind: OpeningKind; label: string; widthMm: number; heightMm: number }> = [
  { kind: 'door', label: 'Door', widthMm: 900, heightMm: 2100 },
  { kind: 'double-door', label: 'Double Door', widthMm: 1500, heightMm: 2100 },
  { kind: 'sliding-door', label: 'Sliding Door', widthMm: 1600, heightMm: 2100 },
  { kind: 'pocket-door', label: 'Pocket Door', widthMm: 900, heightMm: 2100 },
  { kind: 'window', label: 'Window', widthMm: 1200, heightMm: 1400 },
  { kind: 'floor-window', label: 'Floor Window', widthMm: 1200, heightMm: 2200 },
  { kind: 'archway', label: 'Archway', widthMm: 1200, heightMm: 2200 }
]

const CATEGORY_LABELS: Record<FurnitureCategory, string> = {
  seating: 'Seating',
  sleeping: 'Sleeping',
  tables: 'Tables',
  storage: 'Storage',
  kitchen: 'Kitchen',
  bathroom: 'Bathroom',
  appliances: 'Appliances',
  lighting: 'Lighting',
  decor: 'Decor',
  custom: 'Custom'
}

export function CatalogDrawer({
  open,
  activeTab,
  displayUnit,
  isReadOnly,
  activeTool,
  activeFurniturePreset,
  activeOpeningKind,
  activeUtilityPointKind,
  activeUtilityRunKind,
  onChangeTab,
  onSelectFurniturePreset,
  onSelectOpeningKind,
  onSelectUtilityPointKind,
  onSelectUtilityRunKind,
  onImportGlb,
  onClose
}: CatalogDrawerProps): React.ReactElement | null {
  const [query, setQuery] = useState('')
  const [glbError, setGlbError] = useState<string | null>(null)
  const [dragOverGlb, setDragOverGlb] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const q = query.trim().toLowerCase()

  const groupedFurniture = useMemo(() => {
    const groups = new Map<FurnitureCategory, Array<(typeof FURNITURE_CATALOG)[FurniturePreset]>>()
    for (const spec of Object.values(FURNITURE_CATALOG)) {
      if (q && !spec.label.toLowerCase().includes(q) && !spec.category.toLowerCase().includes(q)) {
        continue
      }
      const list = groups.get(spec.category) ?? []
      list.push(spec)
      groups.set(spec.category, list)
    }
    return Array.from(groups.entries())
  }, [q])

  const filteredOpenings = useMemo(
    () =>
      OPENING_OPTIONS.filter(
        (opt) => !q || opt.label.toLowerCase().includes(q) || opt.kind.toLowerCase().includes(q)
      ),
    [q]
  )

  const filteredPoints = useMemo(
    () =>
      Object.values(UTILITY_POINT_SPECS).filter(
        (spec) =>
          !q ||
          spec.label.toLowerCase().includes(q) ||
          spec.system.toLowerCase().includes(q) ||
          spec.kind.toLowerCase().includes(q)
      ),
    [q]
  )

  const filteredRuns = useMemo(
    () =>
      Object.values(UTILITY_RUN_SPECS).filter(
        (spec) =>
          !q ||
          spec.label.toLowerCase().includes(q) ||
          spec.system.toLowerCase().includes(q) ||
          spec.kind.toLowerCase().includes(q)
      ),
    [q]
  )

  if (!open) return null

  const processGlbFile = (file: File | undefined) => {
    if (!file || isReadOnly) return
    if (!file.name.toLowerCase().endsWith('.glb')) {
      setGlbError('Only .glb models are supported.')
      return
    }
    if (file.size > MAX_GLB_MODEL_BYTES) {
      setGlbError('Model exceeds 25 MB limit.')
      return
    }
    setGlbError(null)
    onImportGlb(file)
  }

  const handleGlbChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    processGlbFile(file)
  }

  return (
    <aside className="spaces-catalog-drawer" aria-label="Catalog drawer">
      <div className="spaces-catalog-head">
        <h2 className="spaces-catalog-title">Catalog</h2>
        <IconButton icon="close" size="sm" aria-label="Close catalog" onClick={onClose} />
      </div>

      <div className="spaces-catalog-controls">
        <Tabs<CatalogTab>
          ariaLabel="Catalog categories"
          value={activeTab}
          onChange={onChangeTab}
          items={[
            { id: 'furniture', label: 'Furniture' },
            { id: 'openings', label: 'Openings' },
            { id: 'utilities', label: 'Utilities' }
          ]}
        />
        <SearchInput
          controlSize="sm"
          value={query}
          onValueChange={setQuery}
          placeholder="Filter items…"
          aria-label="Filter catalog"
        />
      </div>

      <div className="spaces-catalog-list">
        {activeTab === 'furniture' &&
          groupedFurniture.map(([category, items]) => (
            <React.Fragment key={category}>
              <div className="spaces-catalog-group-label">{CATEGORY_LABELS[category]}</div>
              {items.map((spec) => {
                const active = activeTool === 'furniture' && activeFurniturePreset === spec.preset
                return (
                  <button
                    key={spec.preset}
                    type="button"
                    disabled={isReadOnly}
                    className={`spaces-catalog-item${active ? ' is-active' : ''}`}
                    onClick={() => onSelectFurniturePreset(spec.preset)}
                  >
                    <span className="spaces-catalog-item-main">
                      <span
                        className="spaces-catalog-swatch"
                        style={{ backgroundColor: spec.defaultColor }}
                        aria-hidden="true"
                      />
                      <span className="spaces-catalog-item-label">{spec.label}</span>
                    </span>
                    <span className="spaces-catalog-item-meta">
                      {`${formatLength(spec.defaultWidthMm, displayUnit)}×${formatLength(spec.defaultDepthMm, displayUnit)}`}
                    </span>
                  </button>
                )
              })}
            </React.Fragment>
          ))}

        {activeTab === 'openings' &&
          filteredOpenings.map((opt) => {
            const active = activeTool === 'opening' && activeOpeningKind === opt.kind
            return (
              <button
                key={opt.kind}
                type="button"
                disabled={isReadOnly}
                className={`spaces-catalog-item${active ? ' is-active' : ''}`}
                onClick={() => onSelectOpeningKind(opt.kind)}
              >
                <span className="spaces-catalog-item-label">{opt.label}</span>
                <span className="spaces-catalog-item-meta">
                  {`${formatLength(opt.widthMm, displayUnit)}×${formatLength(opt.heightMm, displayUnit)}`}
                </span>
              </button>
            )
          })}

        {activeTab === 'utilities' && (
          <>
            {filteredPoints.length > 0 && (
              <>
                <div className="spaces-catalog-group-label">Utility Points</div>
                {filteredPoints.map((spec) => {
                  const active =
                    activeTool === 'utility-point' && activeUtilityPointKind === spec.kind
                  return (
                    <button
                      key={spec.kind}
                      type="button"
                      disabled={isReadOnly}
                      className={`spaces-catalog-item${active ? ' is-active' : ''}`}
                      onClick={() => onSelectUtilityPointKind(spec.kind)}
                    >
                      <span className="spaces-catalog-item-main">
                        <span
                          className="spaces-catalog-swatch"
                          style={{ backgroundColor: UTILITY_SYSTEM_COLORS[spec.system] }}
                          aria-hidden="true"
                        />
                        <span className="spaces-catalog-item-label">{spec.label}</span>
                      </span>
                      <span className="spaces-catalog-item-meta">{spec.system}</span>
                    </button>
                  )
                })}
              </>
            )}

            {filteredRuns.length > 0 && (
              <>
                <div className="spaces-catalog-group-label">Utility Runs</div>
                {filteredRuns.map((spec) => {
                  const active =
                    activeTool === 'utility-run' && activeUtilityRunKind === spec.kind
                  return (
                    <button
                      key={spec.kind}
                      type="button"
                      disabled={isReadOnly}
                      className={`spaces-catalog-item${active ? ' is-active' : ''}`}
                      onClick={() => onSelectUtilityRunKind(spec.kind)}
                    >
                      <span className="spaces-catalog-item-main">
                        <span
                          className="spaces-catalog-swatch"
                          style={{ backgroundColor: spec.color }}
                          aria-hidden="true"
                        />
                        <span className="spaces-catalog-item-label">{spec.label}</span>
                      </span>
                      <span className="spaces-catalog-item-meta">{spec.defaultMounting}</span>
                    </button>
                  )
                })}
              </>
            )}
          </>
        )}
      </div>

      {activeTab === 'furniture' && (
        <div className="spaces-catalog-footer">
          <input
            ref={fileInputRef}
            type="file"
            accept=".glb"
            hidden
            onChange={handleGlbChange}
          />
          <button
            type="button"
            disabled={isReadOnly}
            className={`spaces-dropzone${dragOverGlb ? ' is-drag-over' : ''}`}
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(e) => {
              if (isReadOnly) return
              e.preventDefault()
              setDragOverGlb(true)
            }}
            onDragLeave={() => setDragOverGlb(false)}
            onDrop={(e) => {
              e.preventDefault()
              setDragOverGlb(false)
              processGlbFile(e.dataTransfer.files?.[0])
            }}
          >
            <Icon name="upload" size={14} />
            <span>Drop or click to import .glb</span>
          </button>
          {glbError && (
            <div className="pf-field-error" role="alert" style={{ marginTop: 4 }}>
              {glbError}
            </div>
          )}
        </div>
      )}
    </aside>
  )
}
