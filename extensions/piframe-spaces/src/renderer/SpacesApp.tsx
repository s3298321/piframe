/**
 * Root workspace shell for `piframe-spaces`.
 * Coordinates live RPC sync (monotonic fetch sequence counter + serialized
 * floor write queue), undo/redo, lock/branch/diff workflows, drag-delta split
 * pane resizing, parked-view [inert]-safe keyboard shortcuts, Ask Pi quoting,
 * trace/GLB asset loading, and `@piframe/navigation` integration.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { subscribeWorkspaceNavigation } from '@piframe/navigation'
import {
  AskAboutPill,
  Banner,
  Button,
  LoadingState,
  StateCard
} from '@piframe/ui/react'
import { FURNITURE_CATALOG } from '../shared/catalog'
import { computeScenarioDiff } from '../shared/diff'
import {
  polygonAreaSqMm,
  polygonPerimeterMm,
  wallLengthMm,
  wallTangentAndNormals
} from '../shared/geometry'
import {
  EVENT_SPACES_CHANGED,
  type ChatQuote,
  type DisplayUnit,
  type DraftTool,
  type Floor,
  type FurnitureItem,
  type FurniturePreset,
  type HoveredWallFace,
  type LayerVisibility,
  type OpeningKind,
  type Point2D,
  type ScenarioDiff,
  type ScenarioDocument,
  type SelectionTarget,
  type SpaceRecord,
  type SpaceSummary,
  type SpacesChangedEventPayload,
  type SpacesNavigationPayload,
  type TraceUnderlay,
  type UtilityPointKind,
  type UtilityRunKind,
  type ViewMode,
  type Wall,
  type WorkspaceExtensionContext
} from '../shared/types'
import { formatArea, formatLength, roundMm } from '../shared/units'
import { CatalogDrawer, type CatalogTab } from './components/CatalogDrawer'
import { InspectorPanel } from './components/InspectorPanel'
import { ScenarioDialogs, type SpacesDialogState } from './components/ScenarioDialogs'
import { ToolRail } from './components/ToolRail'
import { TopBar } from './components/TopBar'
import { TraceCalibrateBar } from './components/TraceCalibrateBar'
import { PlanCanvas2D } from './editor2d/PlanCanvas2D'
import { SceneViewer3D, type SceneViewer3DProps } from './viewer3d/SceneViewer3D'

export interface SpacesAppProps {
  ctx: WorkspaceExtensionContext
  Viewer3DComponent?: React.ComponentType<SceneViewer3DProps>
}

interface UndoEntry {
  floorId: string
  before: Floor
  after: Floor
  description?: string
}

interface PersistedViewState {
  spaceId?: string | null
  scenarioId?: string | null
  floorId?: string | null
  viewMode?: ViewMode
  splitRatio?: number
}

const MAX_UNDO_STACK = 50
const VALID_UNITS = new Set<DisplayUnit>(['cm', 'mm', 'm', 'ft-in'])
const VALID_VIEW_MODES = new Set<ViewMode>(['2d', 'split', '3d'])
const UNIT_CACHE_KEY = 'piframe-spaces:displayUnit'

const DEFAULT_LAYERS: LayerVisibility = {
  grid: true,
  dimensions: true,
  wallFinishes: true,
  rooms: true,
  electrical: true,
  plumbing: true,
  hvac: true,
  lighting: true,
  network: true,
  furniture: true,
  trace: true,
  diff: false,
  annotations: true
}

function readLocalDisplayUnit(): DisplayUnit {
  try {
    const raw = window.localStorage.getItem(UNIT_CACHE_KEY)
    if (raw && VALID_UNITS.has(raw as DisplayUnit)) return raw as DisplayUnit
  } catch {
    // ignore storage errors
  }
  return 'cm'
}

function writeLocalDisplayUnit(unit: DisplayUnit): void {
  try {
    window.localStorage.setItem(UNIT_CACHE_KEY, unit)
  } catch {
    // ignore storage errors
  }
}

function viewStateStorageKey(vaultPath: string): string {
  return `piframe-spaces:viewState:${vaultPath}`
}

function readPersistedViewState(vaultPath: string): PersistedViewState {
  try {
    const raw = window.localStorage.getItem(viewStateStorageKey(vaultPath))
    if (!raw) return {}
    const parsed = JSON.parse(raw) as PersistedViewState
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writePersistedViewState(vaultPath: string, state: PersistedViewState): void {
  try {
    window.localStorage.setItem(viewStateStorageKey(vaultPath), JSON.stringify(state))
  } catch {
    // ignore storage errors
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

function isInactiveRoot(el: HTMLElement | null): boolean {
  if (!el || !el.isConnected) return true
  if (el.closest('[inert]') || el.closest('[aria-hidden="true"]')) return true
  if (typeof getComputedStyle === 'function') {
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') return true
  }
  return false
}

function selectionExistsOnFloor(floor: Floor | null, selection: SelectionTarget): boolean {
  if (!floor || !selection) return false
  switch (selection.kind) {
    case 'wall':
      return floor.walls.some((w) => w.id === selection.id)
    case 'opening':
      return floor.openings.some((o) => o.id === selection.id)
    case 'room':
      return floor.rooms.some((r) => r.id === selection.id)
    case 'utility-point':
      return floor.utilityPoints.some((p) => p.id === selection.id)
    case 'utility-run':
      return floor.utilityRuns.some((r) => r.id === selection.id)
    case 'furniture':
      return floor.furniture.some((f) => f.id === selection.id)
    case 'annotation':
      return floor.annotations.some((a) => a.id === selection.id)
  }
}

function removeSelectionFromFloor(floor: Floor, target: NonNullable<SelectionTarget>): Floor {
  switch (target.kind) {
    case 'wall':
      return {
        ...floor,
        walls: floor.walls.filter((w) => w.id !== target.id),
        openings: floor.openings.filter((o) => o.wallId !== target.id),
        utilityPoints: floor.utilityPoints.map((up) => {
          if (up.wallId !== target.id) return up
          const next = { ...up }
          delete next.wallId
          delete next.wallSide
          delete next.wallOffsetMm
          return next
        })
      }
    case 'opening':
      return { ...floor, openings: floor.openings.filter((o) => o.id !== target.id) }
    case 'room':
      return { ...floor, rooms: floor.rooms.filter((r) => r.id !== target.id) }
    case 'utility-point':
      return { ...floor, utilityPoints: floor.utilityPoints.filter((u) => u.id !== target.id) }
    case 'utility-run':
      return { ...floor, utilityRuns: floor.utilityRuns.filter((u) => u.id !== target.id) }
    case 'furniture':
      return { ...floor, furniture: floor.furniture.filter((f) => f.id !== target.id) }
    case 'annotation':
      return { ...floor, annotations: floor.annotations.filter((a) => a.id !== target.id) }
  }
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Failed to read file.'))
    reader.onload = () => {
      const result = String(reader.result ?? '')
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.readAsDataURL(file)
  })
}

function measureImageDimensions(dataUrl: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () =>
      resolve({
        width: img.naturalWidth > 0 ? img.naturalWidth : 1000,
        height: img.naturalHeight > 0 ? img.naturalHeight : 1000
      })
    img.onerror = () => resolve({ width: 1000, height: 1000 })
    img.src = dataUrl
  })
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes.buffer
}

function buildAskQuote(
  space: SpaceRecord,
  scenarioDoc: ScenarioDocument,
  floor: Floor,
  selection: SelectionTarget,
  displayUnit: DisplayUnit,
  viewMode: ViewMode
): ChatQuote {
  const scenSummary = space.scenarios.find((s) => s.id === scenarioDoc.id)
  const baseLines = [
    `spaceId: ${space.id}`,
    `spaceName: ${space.name}`,
    `scenarioId: ${scenarioDoc.id}`,
    `scenarioName: ${scenSummary?.name ?? scenarioDoc.id}`,
    `isAsBuilt: ${Boolean(scenSummary?.isAsBuilt)}`,
    `isLocked: ${Boolean(scenSummary?.isLocked)}`,
    `floorId: ${floor.id}`,
    `floorName: ${floor.name}`,
    `viewMode: ${viewMode}`
  ]

  let label = `${floor.name} · ${scenSummary?.name ?? space.name}`
  let text = `${space.name} — ${floor.name} (${scenSummary?.name ?? 'Scenario'})`

  if (selection?.kind === 'wall') {
    const w = floor.walls.find((x) => x.id === selection.id)
    if (w) {
      const lenStr = formatLength(wallLengthMm(w), displayUnit)
      const thickStr = formatLength(w.thicknessMm, displayUnit)
      label = `Wall · ${lenStr}`
      text = `Wall ${w.id} (${lenStr} long, ${thickStr} thick, core: ${w.core.material}, load-bearing: ${w.core.loadBearing ? 'yes' : 'no'})`
      baseLines.push(
        `selectionKind: wall`,
        `selectionId: ${w.id}`,
        `wallLength: ${lenStr} (${roundMm(wallLengthMm(w))} mm)`,
        `thickness: ${thickStr} (${w.thicknessMm} mm)`,
        `coreMaterial: ${w.core.material}`,
        `loadBearing: ${w.core.loadBearing}`,
        `leftFinish: ${w.leftFinish.material} (${w.leftFinish.color})`,
        `rightFinish: ${w.rightFinish.material} (${w.rightFinish.color})`,
        `hint: Use spaces_get_floor or spaces_upsert_walls to inspect or update this wall.`
      )
    }
  } else if (selection?.kind === 'room') {
    const r = floor.rooms.find((x) => x.id === selection.id)
    if (r) {
      const areaStr = formatArea(polygonAreaSqMm(r.polygon), displayUnit)
      const perimStr = formatLength(polygonPerimeterMm(r.polygon), displayUnit)
      label = `${r.name} · ${areaStr}`
      text = `Room "${r.name}" (${r.category}, ${areaStr}, perimeter ${perimStr})`
      baseLines.push(
        `selectionKind: room`,
        `selectionId: ${r.id}`,
        `roomName: ${r.name}`,
        `category: ${r.category}`,
        `area: ${areaStr}`,
        `perimeter: ${perimStr}`,
        `floorFinish: ${r.floorFinish.material} (${r.floorFinish.color})`,
        `ceilingFinish: ${r.ceilingFinish.material} (${r.ceilingFinish.color})`
      )
    }
  } else if (selection?.kind === 'opening') {
    const o = floor.openings.find((x) => x.id === selection.id)
    if (o) {
      const dims = `${formatLength(o.widthMm, displayUnit)} × ${formatLength(o.heightMm, displayUnit)}`
      label = `Opening · ${o.kind} (${dims})`
      text = `${o.kind} on wall ${o.wallId} (${dims}, sill ${formatLength(o.sillHeightMm, displayUnit)})`
      baseLines.push(
        `selectionKind: opening`,
        `selectionId: ${o.id}`,
        `openingKind: ${o.kind}`,
        `wallId: ${o.wallId}`,
        `dimensions: ${dims}`
      )
    }
  } else if (selection?.kind === 'furniture') {
    const f = floor.furniture.find((x) => x.id === selection.id)
    if (f) {
      const dims = `${formatLength(f.widthMm, displayUnit)} × ${formatLength(f.depthMm, displayUnit)} × ${formatLength(f.heightMm, displayUnit)}`
      label = `${f.name} · ${dims}`
      text = `Furniture "${f.name}" (${f.preset}, ${dims}, ${f.material} ${f.color})`
      baseLines.push(
        `selectionKind: furniture`,
        `selectionId: ${f.id}`,
        `preset: ${f.preset}`,
        `dimensions: ${dims}`,
        `positionMm: (${f.x}, ${f.y}, ${f.elevationMm})`,
        `rotationDeg: ${f.rotationDeg}`
      )
    }
  } else if (selection?.kind === 'utility-point') {
    const p = floor.utilityPoints.find((x) => x.id === selection.id)
    if (p) {
      label = `${p.kind} · ${p.system}`
      text = `Utility point ${p.kind} (${p.system}, elevation ${formatLength(p.elevationMm, displayUnit)})`
      baseLines.push(
        `selectionKind: utility-point`,
        `selectionId: ${p.id}`,
        `system: ${p.system}`,
        `kind: ${p.kind}`,
        `elevationMm: ${p.elevationMm}`
      )
    }
  } else if (selection?.kind === 'utility-run') {
    const r = floor.utilityRuns.find((x) => x.id === selection.id)
    if (r) {
      label = `${r.kind} · ${r.system}`
      text = `Utility run ${r.kind} (${r.system}, ${r.mounting}, ${r.points.length} vertices)`
      baseLines.push(
        `selectionKind: utility-run`,
        `selectionId: ${r.id}`,
        `system: ${r.system}`,
        `kind: ${r.kind}`,
        `mounting: ${r.mounting}`
      )
    }
  } else if (selection?.kind === 'annotation') {
    const a = floor.annotations.find((x) => x.id === selection.id)
    if (a) {
      label = `Annotation`
      text = `Annotation: ${a.text}`
      baseLines.push(`selectionKind: annotation`, `selectionId: ${a.id}`)
    }
  }

  return {
    source: 'extension',
    text,
    meta: {
      label,
      context: baseLines.join('\n')
    }
  }
}

export function SpacesApp({
  ctx,
  Viewer3DComponent = SceneViewer3D
}: SpacesAppProps): React.ReactElement {
  const rootRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const mountedRef = useRef(true)

  // Monotonic sequence counters prevent stale out-of-order RPC responses from overwriting newer state
  const indexSeqRef = useRef(0)
  const fetchSeqRef = useRef(0)
  const writeEpochRef = useRef(0)
  const activeSpaceIdRef = useRef<string | null>(null)
  const activeScenarioIdRef = useRef<string | null>(null)
  const latestScenarioRef = useRef<ScenarioDocument | null>(null)
  const activeSpaceRef = useRef<SpaceRecord | null>(null)

  // Serialized floor write queue so replaceFloor completes before splitWall
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve())
  const pendingWritesRef = useRef(0)
  const pendingExternalRefreshRef = useRef(false)
  const preserveErrorOnRefreshRef = useRef(false)

  // Undo/redo stacks
  const undoStackRef = useRef<UndoEntry[]>([])
  const redoStackRef = useRef<UndoEntry[]>([])

  // Trace image data URL cache
  const assetUrlCacheRef = useRef<Map<string, string>>(new Map())

  const initialView = useMemo(() => readPersistedViewState(ctx.vaultPath), [ctx.vaultPath])

  const [theme, setTheme] = useState(ctx.theme)
  const [loading, setLoading] = useState(true)
  const [errorBanner, setErrorBanner] = useState<string | null>(null)
  const [spaces, setSpaces] = useState<SpaceSummary[]>([])
  const [activeSpace, setActiveSpace] = useState<SpaceRecord | null>(null)
  const [scenarioDoc, setScenarioDoc] = useState<ScenarioDocument | null>(null)
  const [asBuiltDoc, setAsBuiltDoc] = useState<ScenarioDocument | null>(null)
  const [activeFloorId, setActiveFloorId] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<ViewMode>(
    initialView.viewMode && VALID_VIEW_MODES.has(initialView.viewMode)
      ? initialView.viewMode
      : 'split'
  )
  const [splitRatio, setSplitRatio] = useState<number>(
    typeof initialView.splitRatio === 'number' &&
      initialView.splitRatio >= 0.2 &&
      initialView.splitRatio <= 0.8
      ? initialView.splitRatio
      : 0.5
  )
  const [isDraggingSplit, setIsDraggingSplit] = useState(false)
  const [displayUnit, setDisplayUnit] = useState<DisplayUnit>(() => readLocalDisplayUnit())
  const [activeTool, setActiveTool] = useState<DraftTool>('select')
  const [layers, setLayers] = useState<LayerVisibility>(DEFAULT_LAYERS)
  const [selection, setSelection] = useState<SelectionTarget>(null)
  const [hoveredWallFace, setHoveredWallFace] = useState<HoveredWallFace | null>(null)
  const [inspectorOpen, setInspectorOpen] = useState(true)
  const [catalogOpen, setCatalogOpen] = useState(false)
  const [catalogTab, setCatalogTab] = useState<CatalogTab>('furniture')
  const [activeFurniturePreset, setActiveFurniturePreset] = useState<FurniturePreset>('sofa')
  const [activeOpeningKind, setActiveOpeningKind] = useState<OpeningKind>('door')
  const [activeUtilityPointKind, setActiveUtilityPointKind] = useState<UtilityPointKind>('outlet')
  const [activeUtilityRunKind, setActiveUtilityRunKind] = useState<UtilityRunKind>('power-cable')
  const [dialog, setDialog] = useState<SpacesDialogState>(null)
  const [undoCount, setUndoCount] = useState(0)
  const [redoCount, setRedoCount] = useState(0)
  const [traceAssetUrl, setTraceAssetUrl] = useState<string | null>(null)
  const [calibrationMode, setCalibrationMode] = useState(false)
  const [pendingCalibrationPx, setPendingCalibrationPx] = useState<number | null>(null)

  activeSpaceRef.current = activeSpace
  latestScenarioRef.current = scenarioDoc
  activeSpaceIdRef.current = activeSpace?.id ?? activeSpaceIdRef.current
  activeScenarioIdRef.current = scenarioDoc?.id ?? activeScenarioIdRef.current

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Theme subscription
  useEffect(() => {
    setTheme(ctx.theme)
    return ctx.onThemeChange(setTheme)
  }, [ctx])

  // Display unit setting hydration (project scope with user fallback)
  useEffect(() => {
    let cancelled = false
    const loadSetting = async () => {
      try {
        const proj = await ctx.settings.get<DisplayUnit>('displayUnit', 'project')
        if (!cancelled && proj && VALID_UNITS.has(proj)) {
          setDisplayUnit(proj)
          writeLocalDisplayUnit(proj)
          return
        }
        const user = await ctx.settings.get<DisplayUnit>('displayUnit', 'user')
        if (!cancelled && user && VALID_UNITS.has(user)) {
          setDisplayUnit(user)
          writeLocalDisplayUnit(user)
        }
      } catch {
        // fallback stays localStorage/default
      }
    }
    void loadSetting()
    const off = ctx.settings.onChange?.(() => {
      void loadSetting()
    })
    return () => {
      cancelled = true
      off?.()
    }
  }, [ctx.settings])

  const handleChangeUnit = useCallback(
    (unit: DisplayUnit) => {
      setDisplayUnit(unit)
      writeLocalDisplayUnit(unit)
      void ctx.settings.set('displayUnit', unit, 'project').catch(() => {})
    },
    [ctx.settings]
  )

  const activeScenarioSummary = useMemo(
    () =>
      activeSpace && scenarioDoc
        ? activeSpace.scenarios.find((s) => s.id === scenarioDoc.id) ?? null
        : null,
    [activeSpace, scenarioDoc]
  )

  const isReadOnly = Boolean(activeScenarioSummary?.isLocked || activeScenarioSummary?.isArchived)

  const activeFloor = useMemo(
    () =>
      scenarioDoc
        ? scenarioDoc.floors.find((f) => f.id === activeFloorId) ?? scenarioDoc.floors[0] ?? null
        : null,
    [scenarioDoc, activeFloorId]
  )

  // Reset mutating tool back to select when entering read-only mode
  useEffect(() => {
    if (isReadOnly && activeTool !== 'select' && activeTool !== 'measure') {
      setActiveTool('select')
      setCalibrationMode(false)
    }
  }, [isReadOnly, activeTool])

  // Compute live lineage-aware As-Built diff when viewing a non-As-Built scenario
  const diff: ScenarioDiff | null = useMemo(() => {
    if (!activeSpace || !scenarioDoc || !asBuiltDoc) return null
    if (scenarioDoc.id === activeSpace.asBuiltScenarioId) return null
    return computeScenarioDiff(asBuiltDoc, scenarioDoc)
  }, [activeSpace, asBuiltDoc, scenarioDoc])

  const asBuiltFloor = useMemo(() => {
    if (!asBuiltDoc || !activeFloor) return null
    return asBuiltDoc.floors.find((f) => f.id === activeFloor.id) ?? null
  }, [asBuiltDoc, activeFloor])

  // Persist non-dirtying view state locally
  useEffect(() => {
    if (loading) return
    writePersistedViewState(ctx.vaultPath, {
      spaceId: activeSpace?.id ?? null,
      scenarioId: scenarioDoc?.id ?? null,
      floorId: activeFloor?.id ?? null,
      viewMode,
      splitRatio
    })
  }, [activeFloor?.id, activeSpace?.id, ctx.vaultPath, loading, scenarioDoc?.id, splitRatio, viewMode])

  // Sync active context to Electron Main bridge for Pi tools
  useEffect(() => {
    if (loading) return
    void ctx.rpc
      .call('spaces.setActiveContext', {
        spaceId: activeSpace?.id ?? null,
        scenarioId: scenarioDoc?.id ?? null,
        floorId: activeFloor?.id ?? null,
        viewMode,
        selection
      })
      .catch(() => {})
  }, [activeFloor?.id, activeSpace?.id, ctx.rpc, loading, scenarioDoc?.id, selection, viewMode])

  const syncUndoCounts = () => {
    setUndoCount(undoStackRef.current.length)
    setRedoCount(redoStackRef.current.length)
  }

  const clearHistory = useCallback(() => {
    undoStackRef.current = []
    redoStackRef.current = []
    syncUndoCounts()
  }, [])

  const loadSpace = useCallback(
    async (
      spaceId: string,
      preferredScenarioId?: string | null,
      options?: {
        preserveHistory?: boolean
        preferredFloorId?: string | null
        preserveError?: boolean
      }
    ): Promise<boolean> => {
      const seq = ++fetchSeqRef.current
      const startWriteEpoch = writeEpochRef.current
      const prevSpaceId = activeSpaceIdRef.current
      const prevScenarioId = activeScenarioIdRef.current

      const isStale = (): boolean =>
        !mountedRef.current ||
        seq !== fetchSeqRef.current ||
        writeEpochRef.current !== startWriteEpoch ||
        (pendingWritesRef.current > 0 &&
          spaceId === prevSpaceId &&
          (!preferredScenarioId || preferredScenarioId === prevScenarioId))

      try {
        const res = await ctx.rpc.call<{ space: SpaceRecord; scenario: ScenarioDocument }>(
          'spaces.getSpace',
          preferredScenarioId ? { spaceId, scenarioId: preferredScenarioId } : { spaceId }
        )
        if (isStale()) return false

        const { space, scenario } = res
        let baseline: ScenarioDocument = scenario
        if (scenario.id !== space.asBuiltScenarioId) {
          try {
            const baseRes = await ctx.rpc.call<{ space: SpaceRecord; scenario: ScenarioDocument }>(
              'spaces.getSpace',
              { spaceId: space.id, scenarioId: space.asBuiltScenarioId }
            )
            if (isStale()) return false
            baseline = baseRes.scenario
          } catch {
            // Leave baseline null-safe fallback as scenario itself
          }
        }

        if (isStale()) return false

        if (!options?.preserveHistory) {
          clearHistory()
        }

        activeSpaceIdRef.current = space.id
        activeScenarioIdRef.current = scenario.id
        latestScenarioRef.current = scenario
        setActiveSpace(space)
        setScenarioDoc(scenario)
        setAsBuiltDoc(baseline)
        if (!options?.preserveError) {
          setErrorBanner(null)
        }
        setLoading(false)

        setActiveFloorId((prevFloorId) => {
          const wanted = options?.preferredFloorId ?? prevFloorId
          if (wanted && scenario.floors.some((f) => f.id === wanted)) return wanted
          return scenario.floors[0]?.id ?? null
        })

        setSelection((prevSel) => {
          const floorForCheck =
            (options?.preferredFloorId
              ? scenario.floors.find((f) => f.id === options.preferredFloorId)
              : undefined) ??
            scenario.floors[0] ??
            null
          if (prevSel && selectionExistsOnFloor(floorForCheck, prevSel)) return prevSel
          return prevSel && scenario.floors.some((f) => selectionExistsOnFloor(f, prevSel))
            ? prevSel
            : null
        })
        return true
      } catch (err) {
        if (!mountedRef.current || seq !== fetchSeqRef.current || writeEpochRef.current !== startWriteEpoch) {
          return false
        }
        setErrorBanner(err instanceof Error ? err.message : String(err))
        return false
      }
    },
    [clearHistory, ctx.rpc]
  )

  const refreshIndexAndSpace = useCallback(
    async (opts?: {
      isInitial?: boolean
      changedPayload?: SpacesChangedEventPayload
      preserveError?: boolean
    }) => {
      const idxSeq = ++indexSeqRef.current
      try {
        const list = await ctx.rpc.call<SpaceSummary[]>('spaces.getIndex', {})
        if (!mountedRef.current || idxSeq !== indexSeqRef.current) return
        setSpaces(list)

        if (list.length === 0) {
          fetchSeqRef.current += 1
          activeSpaceIdRef.current = null
          activeScenarioIdRef.current = null
          latestScenarioRef.current = null
          setActiveSpace(null)
          setScenarioDoc(null)
          setAsBuiltDoc(null)
          setActiveFloorId(null)
          setSelection(null)
          clearHistory()
          setLoading(false)
          return
        }

        const persisted = opts?.isInitial ? readPersistedViewState(ctx.vaultPath) : {}
        const currentId = activeSpaceIdRef.current ?? persisted.spaceId ?? null
        const targetSpaceId =
          currentId && list.some((s) => s.id === currentId) ? currentId : list[0].id
        const preferredScenarioId =
          targetSpaceId === currentId
            ? (activeScenarioIdRef.current ?? persisted.scenarioId ?? undefined)
            : undefined
        const preferredFloorId = opts?.isInitial ? persisted.floorId : undefined

        await loadSpace(targetSpaceId, preferredScenarioId, {
          preserveHistory: !opts?.isInitial && targetSpaceId === activeSpaceRef.current?.id &&
            (!preferredScenarioId || preferredScenarioId === latestScenarioRef.current?.id),
          preferredFloorId,
          preserveError: opts?.preserveError
        })
      } catch (err) {
        if (!mountedRef.current || idxSeq !== indexSeqRef.current) return
        setErrorBanner(err instanceof Error ? err.message : String(err))
      } finally {
        if (mountedRef.current && opts?.isInitial) {
          setLoading(false)
        }
      }
    },
    [clearHistory, ctx.rpc, ctx.vaultPath, loadSpace]
  )

  // Initial load
  useEffect(() => {
    void refreshIndexAndSpace({ isInitial: true })
  }, [refreshIndexAndSpace])

  // Subscribe to live backend change events (e.g. Pi tools or external updates)
  useEffect(() => {
    const off = ctx.rpc.onEvent((evt) => {
      if (evt.event !== EVENT_SPACES_CHANGED) return
      if (pendingWritesRef.current > 0) {
        pendingExternalRefreshRef.current = true
        return
      }
      void refreshIndexAndSpace({
        changedPayload: evt.payload as SpacesChangedEventPayload | undefined
      })
    })
    return off
  }, [ctx.rpc, refreshIndexAndSpace])

  const enqueueWrite = useCallback(
    <T,>(task: () => Promise<T>): Promise<T> => {
      pendingWritesRef.current += 1
      const next = writeQueueRef.current.then(task, task)
      writeQueueRef.current = next.then(
        () => undefined,
        () => undefined
      )
      return next.finally(() => {
        pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1)
        if (pendingWritesRef.current === 0 && pendingExternalRefreshRef.current) {
          pendingExternalRefreshRef.current = false
          const preserveError = preserveErrorOnRefreshRef.current
          preserveErrorOnRefreshRef.current = false
          if (mountedRef.current) {
            void refreshIndexAndSpace({ preserveError })
          }
        }
      })
    },
    [refreshIndexAndSpace]
  )

  // Load trace underlay image data URL when active floor trace changes
  useEffect(() => {
    const spaceId = activeSpace?.id
    const assetPath = activeFloor?.traceUnderlay?.assetPath
    if (!spaceId || !assetPath) {
      setTraceAssetUrl(null)
      return
    }
    const cacheKey = `${spaceId}:${assetPath}`
    const cached = assetUrlCacheRef.current.get(cacheKey)
    if (cached) {
      setTraceAssetUrl(cached)
      return
    }
    let cancelled = false
    ctx.rpc
      .call<{ base64: string; mimeType: string }>('spaces.readAsset', { spaceId, assetPath })
      .then((res) => {
        if (cancelled || !mountedRef.current) return
        const url = `data:${res.mimeType};base64,${res.base64}`
        assetUrlCacheRef.current.set(cacheKey, url)
        setTraceAssetUrl(url)
      })
      .catch(() => {
        if (!cancelled && mountedRef.current) setTraceAssetUrl(null)
      })
    return () => {
      cancelled = true
    }
  }, [activeFloor?.traceUnderlay?.assetPath, activeSpace?.id, ctx.rpc])

  const readGlbAsset = useCallback(
    async (assetPath: string): Promise<ArrayBuffer> => {
      const spaceId = activeSpaceIdRef.current
      if (!spaceId) throw new Error('No active space.')
      const res = await ctx.rpc.call<{ base64: string }>('spaces.readAsset', { spaceId, assetPath })
      return base64ToArrayBuffer(res.base64)
    },
    [ctx.rpc]
  )

  // Floor commit helper (optimistic local update + undo entry + serialized RPC write)
  const applyLocalFloor = useCallback((nextFloor: Floor): ScenarioDocument | null => {
    const current = latestScenarioRef.current
    if (!current) return null
    const updated: ScenarioDocument = {
      ...current,
      floors: current.floors.map((f) => (f.id === nextFloor.id ? nextFloor : f))
    }
    latestScenarioRef.current = updated
    setScenarioDoc(updated)
    return updated
  }, [])

  const handleCommitFloor = useCallback(
    (nextFloor: Floor, description?: string) => {
      const space = activeSpaceRef.current
      const current = latestScenarioRef.current
      if (!space || !current) return
      const summary = space.scenarios.find((s) => s.id === current.id)
      if (!summary || summary.isLocked || summary.isArchived) return

      const prevFloor = current.floors.find((f) => f.id === nextFloor.id)
      if (!prevFloor) return

      const beforeSnap = structuredClone(prevFloor)
      const afterSnap = structuredClone(nextFloor)
      const entry: UndoEntry = {
        floorId: nextFloor.id,
        before: beforeSnap,
        after: afterSnap,
        description
      }
      const prevRedoStack = redoStackRef.current

      undoStackRef.current.push(entry)
      if (undoStackRef.current.length > MAX_UNDO_STACK) {
        undoStackRef.current.shift()
      }
      redoStackRef.current = []
      syncUndoCounts()

      writeEpochRef.current += 1
      fetchSeqRef.current += 1
      applyLocalFloor(afterSnap)

      const spaceId = space.id
      const scenarioId = current.id
      void enqueueWrite(async () => {
        try {
          await ctx.rpc.call('spaces.replaceFloor', {
            spaceId,
            scenarioId,
            floor: afterSnap
          })
        } catch (err) {
          const undoIdx = undoStackRef.current.indexOf(entry)
          const wasTip = undoIdx >= 0 && undoIdx === undoStackRef.current.length - 1
          if (undoIdx >= 0) {
            undoStackRef.current.splice(undoIdx, 1)
          }
          const redoIdx = redoStackRef.current.indexOf(entry)
          if (redoIdx >= 0) {
            redoStackRef.current.splice(redoIdx, 1)
          }
          if (
            wasTip &&
            redoIdx < 0 &&
            redoStackRef.current.length === 0 &&
            activeSpaceIdRef.current === spaceId &&
            activeScenarioIdRef.current === scenarioId
          ) {
            redoStackRef.current = prevRedoStack
          }
          if (mountedRef.current) {
            syncUndoCounts()
            setErrorBanner(err instanceof Error ? err.message : String(err))
            preserveErrorOnRefreshRef.current = true
            pendingExternalRefreshRef.current = true
          }
        }
      })
    },
    [applyLocalFloor, ctx.rpc, enqueueWrite]
  )

  // Queued wall split executed strictly AFTER any prior replaceFloor completes.
  // Guards against stale epochs/undo/deletions so UI and disk never diverge.
  const handleRequestSplitWall = useCallback(
    (wallId: string, splitPoint: Point2D, options?: { mergeWithLastUndo?: boolean }) => {
      const space = activeSpaceRef.current
      const current = latestScenarioRef.current
      if (!space || !current) return
      const summary = space.scenarios.find((s) => s.id === current.id)
      if (!summary || summary.isLocked || summary.isArchived) return

      const floor = current.floors.find((f) => f.id === activeFloorId) ?? current.floors[0]
      if (!floor) return
      const targetWall = floor.walls.find((w) => w.id === wallId)
      if (!targetWall) return

      const frame = wallTangentAndNormals(targetWall)
      if (frame.lengthMm < 2) return
      const offsetMm = Math.round(
        (splitPoint.x - targetWall.start.x) * frame.tx +
          (splitPoint.y - targetWall.start.y) * frame.ty
      )
      if (offsetMm < 1 || offsetMm > frame.lengthMm - 1) return

      const spaceId = space.id
      const scenarioId = current.id
      const floorId = floor.id
      const mergeWithLastUndo = Boolean(options?.mergeWithLastUndo)
      const startWriteEpoch = writeEpochRef.current
      const beforeFloor = structuredClone(floor)
      const targetTopUndo = mergeWithLastUndo
        ? undoStackRef.current[undoStackRef.current.length - 1]
        : null

      void enqueueWrite(async () => {
        if (!mountedRef.current || writeEpochRef.current !== startWriteEpoch) return
        const preDoc = latestScenarioRef.current
        const preFloor = preDoc?.id === scenarioId ? preDoc.floors.find((f) => f.id === floorId) : undefined
        if (!preFloor || !preFloor.walls.some((w) => w.id === wallId)) return

        try {
          const splitRes = await ctx.rpc.call<{
            walls: Wall[]
            openings: Floor['openings']
            utilityPoints: Floor['utilityPoints']
          }>('spaces.splitWall', {
            spaceId,
            scenarioId,
            floorId,
            wallId,
            offsetMm
          })
          const liveDoc = latestScenarioRef.current
          if (!mountedRef.current || !liveDoc || liveDoc.id !== scenarioId) return
          if (writeEpochRef.current !== startWriteEpoch) return
          const liveFloor = liveDoc.floors.find((f) => f.id === floorId)
          if (!liveFloor || !liveFloor.walls.some((w) => w.id === wallId)) return

          const rehostedOpenings = new Map(splitRes.openings.map((o) => [o.id, o]))
          const rehostedPoints = new Map(splitRes.utilityPoints.map((u) => [u.id, u]))
          const mergedFloor: Floor = {
            ...liveFloor,
            walls: [...liveFloor.walls.filter((w) => w.id !== wallId), ...splitRes.walls],
            openings: liveFloor.openings.map((o) => rehostedOpenings.get(o.id) ?? o),
            utilityPoints: liveFloor.utilityPoints.map((u) => rehostedPoints.get(u.id) ?? u)
          }

          fetchSeqRef.current += 1
          if (mergeWithLastUndo) {
            applyLocalFloor(mergedFloor)
            if (
              targetTopUndo &&
              targetTopUndo.floorId === floorId &&
              undoStackRef.current[undoStackRef.current.length - 1] === targetTopUndo
            ) {
              targetTopUndo.after = structuredClone(mergedFloor)
            }
          } else {
            writeEpochRef.current += 1
            applyLocalFloor(mergedFloor)
            undoStackRef.current.push({
              floorId,
              before: beforeFloor,
              after: structuredClone(mergedFloor),
              description: 'Split wall'
            })
            if (undoStackRef.current.length > MAX_UNDO_STACK) {
              undoStackRef.current.shift()
            }
            redoStackRef.current = []
            syncUndoCounts()
          }
        } catch (err) {
          if (mountedRef.current) {
            setErrorBanner(err instanceof Error ? err.message : String(err))
          }
        }
      })
    },
    [activeFloorId, applyLocalFloor, ctx.rpc, enqueueWrite]
  )

  const handlePlanRequestSplitWall = useCallback(
    (wallId: string, splitPoint: Point2D) =>
      handleRequestSplitWall(wallId, splitPoint, { mergeWithLastUndo: true }),
    [handleRequestSplitWall]
  )

  const handleSplitWallAtMidpoint = useCallback(
    (wall: Wall) => {
      const mid: Point2D = {
        x: (wall.start.x + wall.end.x) * 0.5,
        y: (wall.start.y + wall.end.y) * 0.5
      }
      handleRequestSplitWall(wall.id, mid, { mergeWithLastUndo: false })
    },
    [handleRequestSplitWall]
  )

  const handleUndo = useCallback(() => {
    const space = activeSpaceRef.current
    const current = latestScenarioRef.current
    if (!space || !current) return
    const summary = space.scenarios.find((s) => s.id === current.id)
    if (!summary || summary.isLocked || summary.isArchived) return

    const entry = undoStackRef.current.pop()
    if (!entry) return
    redoStackRef.current.push(entry)
    syncUndoCounts()

    const restored = structuredClone(entry.before)
    writeEpochRef.current += 1
    fetchSeqRef.current += 1
    applyLocalFloor(restored)
    setSelection((prev) => (prev && selectionExistsOnFloor(restored, prev) ? prev : null))

    const spaceId = space.id
    const scenarioId = current.id
    void enqueueWrite(async () => {
      try {
        await ctx.rpc.call('spaces.replaceFloor', { spaceId, scenarioId, floor: restored })
      } catch (err) {
        if (mountedRef.current) {
          setErrorBanner(err instanceof Error ? err.message : String(err))
          pendingExternalRefreshRef.current = true
        }
      }
    })
  }, [applyLocalFloor, ctx.rpc, enqueueWrite])

  const handleRedo = useCallback(() => {
    const space = activeSpaceRef.current
    const current = latestScenarioRef.current
    if (!space || !current) return
    const summary = space.scenarios.find((s) => s.id === current.id)
    if (!summary || summary.isLocked || summary.isArchived) return

    const entry = redoStackRef.current.pop()
    if (!entry) return
    undoStackRef.current.push(entry)
    syncUndoCounts()

    const restored = structuredClone(entry.after)
    writeEpochRef.current += 1
    fetchSeqRef.current += 1
    applyLocalFloor(restored)
    setSelection((prev) => (prev && selectionExistsOnFloor(restored, prev) ? prev : null))

    const spaceId = space.id
    const scenarioId = current.id
    void enqueueWrite(async () => {
      try {
        await ctx.rpc.call('spaces.replaceFloor', { spaceId, scenarioId, floor: restored })
      } catch (err) {
        if (mountedRef.current) {
          setErrorBanner(err instanceof Error ? err.message : String(err))
          pendingExternalRefreshRef.current = true
        }
      }
    })
  }, [applyLocalFloor, ctx.rpc, enqueueWrite])

  const handleDeleteSelection = useCallback(() => {
    if (isReadOnly || !activeFloor || !selection) return
    const nextFloor = removeSelectionFromFloor(activeFloor, selection)
    handleCommitFloor(nextFloor, `Delete ${selection.kind}`)
    setSelection(null)
  }, [activeFloor, handleCommitFloor, isReadOnly, selection])

  // Subscribe to @piframe/navigation commands
  useEffect(() => {
    return subscribeWorkspaceNavigation(ctx.navigation, {
      navigate: async (payload: SpacesNavigationPayload | undefined) => {
        if (!payload) return { ok: true }
        if (payload.viewMode && VALID_VIEW_MODES.has(payload.viewMode)) {
          setViewMode(payload.viewMode)
        }
        const targetSpaceId = payload.spaceId ?? activeSpaceIdRef.current
        if (payload.spaceId || payload.scenarioId) {
          if (!targetSpaceId) {
            return { ok: false, error: 'No space available to navigate to.' }
          }
          const ok = await loadSpace(targetSpaceId, payload.scenarioId ?? undefined, {
            preferredFloorId: payload.floorId ?? undefined
          })
          if (!ok) return { ok: false, error: `Failed to load space "${targetSpaceId}".` }
        } else if (payload.floorId) {
          setActiveFloorId(payload.floorId)
        }
        if (payload.selection !== undefined) {
          setSelection(payload.selection)
        }
        return { ok: true }
      }
    })
  }, [ctx.navigation, loadSpace])

  // Global keyboard shortcuts with strict parked-view [inert] & editable-input safety
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isInactiveRoot(rootRef.current)) return
      if (isEditableTarget(e.target)) return
      if (document.querySelector('.pf-dialog-backdrop')) return

      const mod = e.metaKey || e.ctrlKey
      if (mod && e.key.toLowerCase() === 'z') {
        if (isReadOnly) return
        e.preventDefault()
        if (e.shiftKey) handleRedo()
        else handleUndo()
        return
      }
      if (mod && e.key.toLowerCase() === 'y') {
        if (isReadOnly) return
        e.preventDefault()
        handleRedo()
        return
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (isReadOnly || !selection) return
        e.preventDefault()
        handleDeleteSelection()
        return
      }
      if (mod || e.altKey) return

      switch (e.key.toLowerCase()) {
        case 'v':
          setActiveTool('select')
          break
        case 'w':
          if (!isReadOnly) setActiveTool('wall')
          break
        case 'o':
          if (!isReadOnly) {
            setActiveTool('opening')
            setCatalogTab('openings')
          }
          break
        case 'r':
          if (!isReadOnly) setActiveTool('room')
          break
        case 'f':
          if (!isReadOnly) {
            setActiveTool('furniture')
            setCatalogTab('furniture')
          }
          break
        case 'u':
          if (!isReadOnly) {
            setActiveTool('utility-point')
            setCatalogTab('utilities')
          }
          break
        case 'p':
          if (!isReadOnly) {
            setActiveTool('utility-run')
            setCatalogTab('utilities')
          }
          break
        case 'm':
          setActiveTool('measure')
          break
        case 't':
          if (!isReadOnly) setActiveTool('trace')
          break
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleDeleteSelection, handleRedo, handleUndo, isReadOnly, selection])

  // Drag-delta Split pane resizer (never raw clientX)
  const handleStartSplitDrag = (e: React.MouseEvent<HTMLDivElement>) => {
    const stage = stageRef.current
    if (!stage || isInactiveRoot(rootRef.current)) return
    e.preventDefault()
    const startX = e.clientX
    const totalWidth = stage.getBoundingClientRect().width
    if (totalWidth <= 0) return
    const startLeftWidth = totalWidth * splitRatio
    setIsDraggingSplit(true)

    const onMove = (moveEvent: MouseEvent) => {
      if (isInactiveRoot(rootRef.current)) return
      const nextWidth = startLeftWidth + (moveEvent.clientX - startX)
      const clamped = Math.max(0.2, Math.min(0.8, nextWidth / totalWidth))
      setSplitRatio(clamped)
    }
    const onUp = () => {
      setIsDraggingSplit(false)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  // Space / Scenario / Floor CRUD handlers
  const handleToggleLock = useCallback(async () => {
    if (!activeSpace || !activeScenarioSummary || activeScenarioSummary.isArchived) return
    const nextLocked = !activeScenarioSummary.isLocked
    try {
      await enqueueWrite(() =>
        ctx.rpc.call('spaces.setScenarioLock', {
          spaceId: activeSpace.id,
          scenarioId: activeScenarioSummary.id,
          locked: nextLocked
        })
      )
      await loadSpace(activeSpace.id, activeScenarioSummary.id, { preserveHistory: true })
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err))
    }
  }, [activeScenarioSummary, activeSpace, ctx.rpc, enqueueWrite, loadSpace])

  const handleImportTraceImage = useCallback(
    async (file: File) => {
      if (!activeSpace || !activeFloor || isReadOnly) return
      try {
        const base64 = await fileToBase64(file)
        const mime = file.type || 'image/png'
        const dims = await measureImageDimensions(`data:${mime};base64,${base64}`)
        const res = await ctx.rpc.call<{ assetPath: string }>('spaces.addAsset', {
          spaceId: activeSpace.id,
          kind: 'trace',
          filename: file.name,
          base64
        })
        assetUrlCacheRef.current.set(
          `${activeSpace.id}:${res.assetPath}`,
          `data:${mime};base64,${base64}`
        )
        const trace: TraceUnderlay = {
          assetPath: res.assetPath,
          filename: file.name,
          naturalWidthPx: dims.width,
          naturalHeightPx: dims.height,
          originXMm: 0,
          originYMm: 0,
          scaleMmPerPx: 10,
          rotationDeg: 0,
          opacity: 0.5,
          visible: true,
          locked: false
        }
        handleCommitFloor({ ...activeFloor, traceUnderlay: trace }, 'Import trace underlay')
        setLayers((prev) => ({ ...prev, trace: true }))
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : String(err))
      }
    },
    [activeFloor, activeSpace, ctx.rpc, handleCommitFloor, isReadOnly]
  )

  const handleUpdateTrace = useCallback(
    (patch: Partial<TraceUnderlay>) => {
      if (!activeFloor?.traceUnderlay || isReadOnly) return
      handleCommitFloor(
        {
          ...activeFloor,
          traceUnderlay: { ...activeFloor.traceUnderlay, ...patch }
        },
        'Update trace underlay'
      )
    },
    [activeFloor, handleCommitFloor, isReadOnly]
  )

  const handleRemoveTrace = useCallback(() => {
    if (!activeSpace || !activeFloor?.traceUnderlay || isReadOnly) return
    const nextFloor: Floor = { ...activeFloor }
    delete nextFloor.traceUnderlay
    handleCommitFloor(nextFloor, 'Remove trace underlay')
    setCalibrationMode(false)
    setPendingCalibrationPx(null)
  }, [activeFloor, activeSpace, handleCommitFloor, isReadOnly])

  const handleApplyCalibrationDistance = useCallback(
    (knownMm: number) => {
      if (!activeFloor?.traceUnderlay || !pendingCalibrationPx || pendingCalibrationPx <= 0) return
      const nextScale = knownMm / pendingCalibrationPx
      handleUpdateTrace({ scaleMmPerPx: nextScale })
      setPendingCalibrationPx(null)
      setCalibrationMode(false)
    },
    [activeFloor?.traceUnderlay, handleUpdateTrace, pendingCalibrationPx]
  )

  const handleImportGlb = useCallback(
    async (file: File, attachToItemId?: string) => {
      if (!activeSpace || !activeFloor || isReadOnly) return
      try {
        const base64 = await fileToBase64(file)
        const res = await ctx.rpc.call<{ assetPath: string }>('spaces.addAsset', {
          spaceId: activeSpace.id,
          kind: 'model',
          filename: file.name,
          base64
        })
        if (attachToItemId) {
          handleCommitFloor(
            {
              ...activeFloor,
              furniture: activeFloor.furniture.map((f) =>
                f.id === attachToItemId ? { ...f, customModelAsset: res.assetPath } : f
              )
            },
            'Attach custom 3D model'
          )
        } else {
          const spec = FURNITURE_CATALOG.box
          const newItem: FurnitureItem = {
            id: `furn-${Date.now().toString(36)}`,
            name: file.name.replace(/\.glb$/i, ''),
            category: 'custom',
            preset: 'box',
            x: 1000,
            y: 1000,
            elevationMm: 0,
            rotationDeg: 0,
            widthMm: spec.defaultWidthMm,
            depthMm: spec.defaultDepthMm,
            heightMm: spec.defaultHeightMm,
            material: spec.defaultMaterial,
            color: spec.defaultColor,
            customModelAsset: res.assetPath
          }
          handleCommitFloor(
            { ...activeFloor, furniture: [...activeFloor.furniture, newItem] },
            'Import custom GLB model'
          )
          setSelection({ kind: 'furniture', id: newItem.id })
        }
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : String(err))
      }
    },
    [activeFloor, activeSpace, ctx.rpc, handleCommitFloor, isReadOnly]
  )

  const handleAskPi = useCallback(() => {
    if (!activeSpace || !scenarioDoc || !activeFloor) return
    const quote = buildAskQuote(
      activeSpace,
      scenarioDoc,
      activeFloor,
      selection,
      displayUnit,
      viewMode
    )
    ctx.chat.askAbout(quote)
  }, [activeFloor, activeSpace, ctx.chat, displayUnit, scenarioDoc, selection, viewMode])

  const diffTotal = diff
    ? diff.counts.added + diff.counts.removed + diff.counts.modified
    : 0

  return (
    <div ref={rootRef} className="spaces-root">
      <TopBar
        spaces={spaces}
        activeSpace={activeSpace}
        activeScenario={activeScenarioSummary}
        floors={scenarioDoc?.floors ?? []}
        activeFloorId={activeFloor?.id ?? null}
        viewMode={viewMode}
        displayUnit={displayUnit}
        layers={layers}
        diff={diff}
        canUndo={undoCount > 0}
        canRedo={redoCount > 0}
        isReadOnly={isReadOnly}
        inspectorOpen={inspectorOpen}
        onSelectSpace={(spaceId) => void loadSpace(spaceId)}
        onSelectScenario={(scenarioId) => {
          if (activeSpace) void loadSpace(activeSpace.id, scenarioId)
        }}
        onSelectFloor={(floorId) => {
          setActiveFloorId(floorId)
          setSelection(null)
        }}
        onChangeViewMode={setViewMode}
        onChangeUnit={handleChangeUnit}
        onToggleLayer={(key, value) => setLayers((prev) => ({ ...prev, [key]: value }))}
        onToggleLock={() => void handleToggleLock()}
        onToggleDiff={() => setLayers((prev) => ({ ...prev, diff: !prev.diff }))}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onToggleInspector={() => setInspectorOpen((prev) => !prev)}
        onOpenNewSpace={() => setDialog({ kind: 'create-space' })}
        onOpenEditSpace={() => setDialog({ kind: 'edit-space' })}
        onOpenDeleteSpace={() => setDialog({ kind: 'delete-space' })}
        onOpenNewScenario={() => setDialog({ kind: 'create-scenario' })}
        onOpenRenameScenario={() => setDialog({ kind: 'rename-scenario' })}
        onOpenPromoteScenario={() => setDialog({ kind: 'promote-scenario' })}
        onOpenDeleteScenario={() => setDialog({ kind: 'delete-scenario' })}
        onOpenAddFloor={() => setDialog({ kind: 'add-floor' })}
        onOpenEditFloor={() => setDialog({ kind: 'edit-floor' })}
        onOpenDeleteFloor={() => setDialog({ kind: 'delete-floor' })}
        onOpenTakeoff={() => setDialog({ kind: 'takeoff' })}
        onActivateTrace={() => {
          if (!isReadOnly) setActiveTool('trace')
        }}
      />

      {(errorBanner || isReadOnly || (layers.diff && diff?.loadBearingAlert)) && (
        <div className="spaces-banner-strip">
          {errorBanner && (
            <Banner tone="err" onDismiss={() => setErrorBanner(null)}>
              {errorBanner}
            </Banner>
          )}
          {isReadOnly && activeScenarioSummary && (
            <Banner
              tone="warn"
              icon="lock"
              actions={
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon="copy"
                    onClick={() => setDialog({ kind: 'create-scenario' })}
                  >
                    New Scenario
                  </Button>
                  {!activeScenarioSummary.isArchived && (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon="unlock"
                      onClick={() => void handleToggleLock()}
                    >
                      Unlock
                    </Button>
                  )}
                </>
              }
            >
              {activeScenarioSummary.isArchived
                ? `"${activeScenarioSummary.name}" is an archived read-only baseline.`
                : `"${activeScenarioSummary.name}" is locked read-only. Branch a new scenario to explore edits.`}
            </Banner>
          )}
          {layers.diff && diff?.loadBearingAlert && (
            <Banner tone="err" icon="warning">
              {`Structural alert: ${diff.loadBearingAlerts.length} load-bearing wall change(s) detected relative to As-Built.`}
            </Banner>
          )}
        </div>
      )}

      {loading ? (
        <div className="spaces-empty-state">
          <LoadingState label="Loading spaces…" />
        </div>
      ) : !activeSpace || !scenarioDoc || !activeFloor ? (
        <div className="spaces-empty-state">
          <StateCard
            icon="table"
            title="No spaces yet"
            description="Create a space to draft architectural floor plans, utilities, finishes, and 3D renovation scenarios stored directly in your vault."
            actions={
              <Button
                variant="primary"
                icon="plus"
                onClick={() => setDialog({ kind: 'create-space' })}
              >
                Create Space
              </Button>
            }
          />
        </div>
      ) : (
        <div className="spaces-body">
          <ToolRail
            activeTool={activeTool}
            isReadOnly={isReadOnly}
            catalogOpen={catalogOpen}
            onSelectTool={(tool) => {
              setActiveTool(tool)
              if (tool === 'furniture') {
                setCatalogTab('furniture')
                setCatalogOpen(true)
              } else if (tool === 'opening') {
                setCatalogTab('openings')
                setCatalogOpen(true)
              } else if (tool === 'utility-point' || tool === 'utility-run') {
                setCatalogTab('utilities')
                setCatalogOpen(true)
              }
              if (tool !== 'trace') setCalibrationMode(false)
            }}
            onToggleCatalog={() => setCatalogOpen((prev) => !prev)}
          />

          <CatalogDrawer
            open={catalogOpen}
            activeTab={catalogTab}
            displayUnit={displayUnit}
            isReadOnly={isReadOnly}
            activeTool={activeTool}
            activeFurniturePreset={activeFurniturePreset}
            activeOpeningKind={activeOpeningKind}
            activeUtilityPointKind={activeUtilityPointKind}
            activeUtilityRunKind={activeUtilityRunKind}
            onChangeTab={setCatalogTab}
            onSelectFurniturePreset={(preset) => {
              setActiveFurniturePreset(preset)
              if (!isReadOnly) setActiveTool('furniture')
            }}
            onSelectOpeningKind={(kind) => {
              setActiveOpeningKind(kind)
              if (!isReadOnly) setActiveTool('opening')
            }}
            onSelectUtilityPointKind={(kind) => {
              setActiveUtilityPointKind(kind)
              if (!isReadOnly) setActiveTool('utility-point')
            }}
            onSelectUtilityRunKind={(kind) => {
              setActiveUtilityRunKind(kind)
              if (!isReadOnly) setActiveTool('utility-run')
            }}
            onImportGlb={(file) => void handleImportGlb(file)}
            onClose={() => setCatalogOpen(false)}
          />

          <div className="spaces-stage-col">
            <div ref={stageRef} className="spaces-canvas-stage">
              {(viewMode === '2d' || viewMode === 'split') && (
                <div
                  className="spaces-pane-2d"
                  style={
                    viewMode === 'split'
                      ? { flex: `0 0 ${splitRatio * 100}%`, width: `${splitRatio * 100}%` }
                      : { flex: '1 1 100%' }
                  }
                >
                  <PlanCanvas2D
                    floor={activeFloor}
                    displayUnit={displayUnit}
                    activeTool={activeTool}
                    layers={layers}
                    selection={selection}
                    hoveredWallFace={hoveredWallFace}
                    diff={diff}
                    asBuiltFloor={asBuiltFloor}
                    isReadOnly={isReadOnly}
                    traceAssetUrl={traceAssetUrl}
                    calibrationMode={calibrationMode}
                    activeFurniturePreset={activeFurniturePreset}
                    activeOpeningKind={activeOpeningKind}
                    activeUtilityPointKind={activeUtilityPointKind}
                    activeUtilityRunKind={activeUtilityRunKind}
                    onSelect={setSelection}
                    onCommitFloor={handleCommitFloor}
                    onRequestSplitWall={handlePlanRequestSplitWall}
                    onCompleteCalibration={(pixelDistance) => {
                      setPendingCalibrationPx(pixelDistance)
                      setCalibrationMode(false)
                    }}
                    onClearTool={() => setActiveTool('select')}
                  />
                </div>
              )}

              {viewMode === 'split' && (
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize 2D and 3D panes"
                  className={`spaces-split-resizer${isDraggingSplit ? ' is-dragging' : ''}`}
                  onMouseDown={handleStartSplitDrag}
                />
              )}

              {(viewMode === '3d' || viewMode === 'split') && (
                <div
                  className="spaces-pane-3d"
                  style={
                    viewMode === 'split'
                      ? { flex: '1 1 auto' }
                      : { flex: '1 1 100%' }
                  }
                >
                  <Viewer3DComponent
                    floors={scenarioDoc.floors}
                    asBuiltFloors={asBuiltDoc?.floors}
                    activeFloorId={activeFloor.id}
                    layers={layers}
                    selection={selection}
                    hoveredWallFace={hoveredWallFace}
                    diff={layers.diff ? diff : null}
                    themeAppearance={theme.effectiveAppearance}
                    onSelect={setSelection}
                    readAsset={readGlbAsset}
                  />
                </div>
              )}

              {layers.diff && diff && (
                <div className="spaces-diff-chip" role="status">
                  {diffTotal > 0
                    ? `${diff.counts.added} added · ${diff.counts.modified} modified · ${diff.counts.removed} removed`
                    : 'No differences from As-Built'}
                </div>
              )}

              <AskAboutPill
                x={0}
                y={0}
                label={selection ? 'Ask Pi about this' : 'Ask Pi'}
                className="spaces-ask-pill"
                onAsk={handleAskPi}
              />
            </div>

            <TraceCalibrateBar
              visible={activeTool === 'trace' || calibrationMode || pendingCalibrationPx !== null}
              traceUnderlay={activeFloor.traceUnderlay}
              displayUnit={displayUnit}
              isReadOnly={isReadOnly}
              calibrationMode={calibrationMode}
              pendingCalibrationPx={pendingCalibrationPx}
              onImportImage={(file) => void handleImportTraceImage(file)}
              onUpdateTrace={handleUpdateTrace}
              onRemoveTrace={() => void handleRemoveTrace()}
              onToggleCalibration={() => {
                setCalibrationMode((prev) => !prev)
                setPendingCalibrationPx(null)
              }}
              onApplyCalibrationDistance={handleApplyCalibrationDistance}
              onCancelCalibration={() => {
                setCalibrationMode(false)
                setPendingCalibrationPx(null)
              }}
              onClose={() => {
                setCalibrationMode(false)
                setPendingCalibrationPx(null)
                setActiveTool('select')
              }}
            />
          </div>

          {inspectorOpen && (
            <InspectorPanel
              floor={activeFloor}
              displayUnit={displayUnit}
              selection={selection}
              diff={diff}
              showDiff={layers.diff}
              isReadOnly={isReadOnly}
              onHoverWallFace={setHoveredWallFace}
              onCommitFloor={handleCommitFloor}
              onSplitWallAtMidpoint={handleSplitWallAtMidpoint}
              onDeleteSelection={handleDeleteSelection}
              onUploadFurnitureGlb={(itemId, file) => void handleImportGlb(file, itemId)}
            />
          )}
        </div>
      )}

      <ScenarioDialogs
        dialog={dialog}
        displayUnit={displayUnit}
        activeSpace={activeSpace}
        activeScenario={activeScenarioSummary}
        scenarioDoc={scenarioDoc}
        activeFloor={activeFloor}
        onClose={() => setDialog(null)}
        onCreateSpace={async (input) => {
          const created = await ctx.rpc.call<{ space: SpaceRecord; scenario: ScenarioDocument }>(
            'spaces.createSpace',
            input
          )
          await refreshIndexAndSpace()
          await loadSpace(created.space.id, created.scenario.id)
        }}
        onUpdateSpace={async (patch) => {
          if (!activeSpace) return
          await ctx.rpc.call('spaces.updateSpace', { spaceId: activeSpace.id, ...patch })
          await refreshIndexAndSpace()
        }}
        onDeleteSpace={async () => {
          if (!activeSpace) return
          try {
            await ctx.rpc.call('spaces.deleteSpace', { spaceId: activeSpace.id })
            activeSpaceIdRef.current = null
            activeScenarioIdRef.current = null
            await refreshIndexAndSpace()
          } catch (err) {
            if (mountedRef.current) {
              setErrorBanner(err instanceof Error ? err.message : String(err))
            }
          }
        }}
        onCreateScenario={async (input) => {
          if (!activeSpace) return
          const created = await ctx.rpc.call<{ space: SpaceRecord; scenario: ScenarioDocument }>(
            'spaces.createScenario',
            { spaceId: activeSpace.id, ...input }
          )
          await loadSpace(created.space.id, created.scenario.id, {
            preferredFloorId: activeFloor?.id
          })
        }}
        onRenameScenario={async (patch) => {
          if (!activeSpace || !activeScenarioSummary) return
          await ctx.rpc.call('spaces.updateScenario', {
            spaceId: activeSpace.id,
            scenarioId: activeScenarioSummary.id,
            ...patch
          })
          await loadSpace(activeSpace.id, activeScenarioSummary.id, { preserveHistory: true })
        }}
        onPromoteScenario={async () => {
          if (!activeSpace || !activeScenarioSummary) return
          try {
            await ctx.rpc.call('spaces.promoteScenario', {
              spaceId: activeSpace.id,
              scenarioId: activeScenarioSummary.id
            })
            await loadSpace(activeSpace.id, activeScenarioSummary.id, { preserveHistory: true })
          } catch (err) {
            if (mountedRef.current) {
              setErrorBanner(err instanceof Error ? err.message : String(err))
            }
          }
        }}
        onDeleteScenario={async () => {
          if (!activeSpace || !activeScenarioSummary) return
          try {
            await ctx.rpc.call('spaces.deleteScenario', {
              spaceId: activeSpace.id,
              scenarioId: activeScenarioSummary.id
            })
            await loadSpace(activeSpace.id, activeSpace.asBuiltScenarioId)
          } catch (err) {
            if (mountedRef.current) {
              setErrorBanner(err instanceof Error ? err.message : String(err))
            }
          }
        }}
        onUpsertFloor={async (input) => {
          if (!activeSpace || !scenarioDoc) return
          const floor = await ctx.rpc.call<Floor>('spaces.upsertFloor', {
            spaceId: activeSpace.id,
            scenarioId: scenarioDoc.id,
            ...input
          })
          await loadSpace(activeSpace.id, scenarioDoc.id, { preferredFloorId: floor.id })
        }}
        onDeleteFloor={async () => {
          if (!activeSpace || !scenarioDoc || !activeFloor) return
          try {
            await ctx.rpc.call('spaces.deleteFloor', {
              spaceId: activeSpace.id,
              scenarioId: scenarioDoc.id,
              floorId: activeFloor.id
            })
            await loadSpace(activeSpace.id, scenarioDoc.id)
          } catch (err) {
            if (mountedRef.current) {
              setErrorBanner(err instanceof Error ? err.message : String(err))
            }
          }
        }}
      />
    </div>
  )
}
