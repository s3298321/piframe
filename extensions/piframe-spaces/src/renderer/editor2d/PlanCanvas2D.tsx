/**
 * Interactive zero-external-dependency SVG 2D architectural floor plan editor.
 * Supports pan/zoom, adaptive grid & snapping, all 9 drafting tools, furniture
 * drag/resize/rotate with live clearances, As-Built diff overlays, read-only mode,
 * 2-point trace calibration, and parked-view [inert] safety.
 */

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  getFurniturePresetSpec,
  UTILITY_POINT_SPECS,
  UTILITY_RUN_SPECS,
  UTILITY_SYSTEM_COLORS
} from '../../shared/catalog'
import {
  computeFurnitureClearances,
  computeUtilityPositionOnWall,
  computeWallMiterPolygons,
  detectClosedRooms,
  pointInPolygon,
  polygonAreaSqMm,
  projectUtilityOntoWall,
  validateOpeningOnWall,
  wallLengthMm,
  wallTangentAndNormals
} from '../../shared/geometry'
import type {
  Annotation,
  DiffItem,
  DisplayUnit,
  DraftTool,
  Floor,
  FurnitureItem,
  FurniturePreset,
  HoveredWallFace,
  LayerVisibility,
  Opening,
  OpeningKind,
  Point2D,
  Room,
  ScenarioDiff,
  SelectionTarget,
  UtilityPoint,
  UtilityPointKind,
  UtilityRun,
  UtilityRunKind,
  Wall
} from '../../shared/types'
import { formatArea, formatLength, roundMm } from '../../shared/units'
import { renderFurniture2DSymbol } from './furniture-2d'
import { buildWallRenderData, pointsToSvgAttr } from './wall-render'

export interface PlanCanvas2DProps {
  floor: Floor
  displayUnit: DisplayUnit
  activeTool: DraftTool
  layers: LayerVisibility
  selection: SelectionTarget
  hoveredWallFace: HoveredWallFace | null
  diff: ScenarioDiff | null
  asBuiltFloor?: Floor | null
  isReadOnly: boolean
  traceAssetUrl: string | null
  calibrationMode: boolean
  activeFurniturePreset?: FurniturePreset
  activeOpeningKind?: OpeningKind
  activeUtilityPointKind?: UtilityPointKind
  activeUtilityRunKind?: UtilityRunKind
  activeWallThicknessMm?: number
  activeWallLoadBearing?: boolean
  onSelect: (target: SelectionTarget) => void
  onCommitFloor: (nextFloor: Floor, description?: string) => void
  onRequestSplitWall: (wallId: string, splitPoint: Point2D) => void
  onCompleteCalibration: (pixelDistance: number, p1: Point2D, p2: Point2D) => void
  onClearTool: () => void
}

interface ViewTransform {
  tx: number
  ty: number
  scale: number
}

interface SnapResult {
  point: Point2D
  kind: 'none' | 'grid' | 'endpoint' | 'wall' | 'ortho'
  hitWallId?: string
  isInteriorWallHit?: boolean
}

type DragSession =
  | {
      kind: 'pan'
      startClientX: number
      startClientY: number
      startTx: number
      startTy: number
    }
  | {
      kind: 'wall-endpoint'
      wallId: string
      end: 'start' | 'end'
      origPoint: Point2D
      baseFloor: Floor
      latestFloor: Floor
      changed: boolean
    }
  | {
      kind: 'furniture-move'
      itemId: string
      startWorld: Point2D
      origX: number
      origY: number
      baseFloor: Floor
      latestFloor: Floor
      changed: boolean
    }
  | {
      kind: 'furniture-resize'
      itemId: string
      corner: 'nw' | 'ne' | 'se' | 'sw'
      origItem: FurnitureItem
      baseFloor: Floor
      latestFloor: Floor
      changed: boolean
    }
  | {
      kind: 'furniture-rotate'
      itemId: string
      origItem: FurnitureItem
      baseFloor: Floor
      latestFloor: Floor
      changed: boolean
    }
  | {
      kind: 'utility-point-move'
      pointId: string
      baseFloor: Floor
      latestFloor: Floor
      changed: boolean
    }

const DEFAULT_VIEWPORT_W = 800
const DEFAULT_VIEWPORT_H = 600
const COINCIDENT_EPS_MM = 2
const MIN_SCALE = 0.005
const MAX_SCALE = 5

const OPENING_DEFAULTS: Record<OpeningKind, { widthMm: number; heightMm: number; sillHeightMm: number }> = {
  door: { widthMm: 900, heightMm: 2100, sillHeightMm: 0 },
  'double-door': { widthMm: 1500, heightMm: 2100, sillHeightMm: 0 },
  'sliding-door': { widthMm: 1600, heightMm: 2100, sillHeightMm: 0 },
  'pocket-door': { widthMm: 900, heightMm: 2100, sillHeightMm: 0 },
  window: { widthMm: 1200, heightMm: 1400, sillHeightMm: 900 },
  'floor-window': { widthMm: 1200, heightMm: 2200, sillHeightMm: 0 },
  archway: { widthMm: 1200, heightMm: 2200, sillHeightMm: 0 }
}

function dedupeConsecutivePoints(points: Point2D[], closeLoop = false): Point2D[] {
  const out: Point2D[] = []
  for (const pt of points) {
    const rounded = { x: roundMm(pt.x), y: roundMm(pt.y) }
    const prev = out[out.length - 1]
    if (!prev || Math.hypot(rounded.x - prev.x, rounded.y - prev.y) > COINCIDENT_EPS_MM) {
      out.push(rounded)
    }
  }
  if (closeLoop) {
    while (
      out.length > 1 &&
      Math.hypot(out[out.length - 1].x - out[0].x, out[out.length - 1].y - out[0].y) <= COINCIDENT_EPS_MM
    ) {
      out.pop()
    }
  }
  return out
}

function makeEntityId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8)
  return `${prefix}-${Date.now().toString(36)}-${rand}`
}

function computeFloorBounds(floor: Floor): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  const include = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }

  for (const w of floor.walls) {
    include(w.start.x - w.thicknessMm, w.start.y - w.thicknessMm)
    include(w.start.x + w.thicknessMm, w.start.y + w.thicknessMm)
    include(w.end.x - w.thicknessMm, w.end.y - w.thicknessMm)
    include(w.end.x + w.thicknessMm, w.end.y + w.thicknessMm)
  }
  for (const r of floor.rooms) {
    for (const p of r.polygon) include(p.x, p.y)
  }
  for (const f of floor.furniture) {
    const r = Math.max(f.widthMm, f.depthMm) * 0.6
    include(f.x - r, f.y - r)
    include(f.x + r, f.y + r)
  }
  for (const up of floor.utilityPoints) include(up.x, up.y)
  for (const ur of floor.utilityRuns) {
    for (const p of ur.points) include(p.x, p.y)
  }
  if (floor.traceUnderlay?.visible) {
    const t = floor.traceUnderlay
    include(t.originXMm, t.originYMm)
    include(t.originXMm + t.naturalWidthPx * t.scaleMmPerPx, t.originYMm + t.naturalHeightPx * t.scaleMmPerPx)
  }

  if (!Number.isFinite(minX)) {
    return { minX: -500, minY: -500, maxX: 6500, maxY: 4500 }
  }
  return { minX, minY, maxX, maxY }
}

function computeFitView(floor: Floor, width: number, height: number): ViewTransform {
  const w = Math.max(100, width)
  const h = Math.max(100, height)
  const bounds = computeFloorBounds(floor)
  const spanX = Math.max(1000, bounds.maxX - bounds.minX)
  const spanY = Math.max(1000, bounds.maxY - bounds.minY)
  const pad = 64
  const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanY)))
  const cx = (bounds.minX + bounds.maxX) * 0.5
  const cy = (bounds.minY + bounds.maxY) * 0.5
  return {
    scale,
    tx: w * 0.5 - cx * scale,
    ty: h * 0.5 - cy * scale
  }
}

function chooseGridStepMm(scale: number, unit: DisplayUnit): { minor: number; major: number } {
  const targetPx = 28
  const candidates =
    unit === 'ft-in'
      ? [25.4, 76.2, 152.4, 304.8, 609.6, 1219.2, 3048, 6096]
      : [10, 50, 100, 200, 500, 1000, 2000, 5000]
  for (const step of candidates) {
    if (step * scale >= targetPx) {
      return { minor: step, major: step * (unit === 'ft-in' ? 4 : 5) }
    }
  }
  const last = candidates[candidates.length - 1]
  return { minor: last, major: last * 5 }
}

function projectPointToSegment(
  pt: Point2D,
  a: Point2D,
  b: Point2D
): { t: number; dist: number; point: Point2D } {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lenSq = dx * dx + dy * dy
  if (lenSq < 1e-6) {
    return { t: 0, dist: Math.hypot(pt.x - a.x, pt.y - a.y), point: { x: a.x, y: a.y } }
  }
  const t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq))
  const px = a.x + dx * t
  const py = a.y + dy * t
  return { t, dist: Math.hypot(pt.x - px, pt.y - py), point: { x: px, y: py } }
}

function worldToTraceImagePx(world: Point2D, trace: NonNullable<Floor['traceUnderlay']>): Point2D {
  const scale = trace.scaleMmPerPx > 0 ? trace.scaleMmPerPx : 1
  const dx = world.x - trace.originXMm
  const dy = world.y - trace.originYMm
  const rad = (-trace.rotationDeg * Math.PI) / 180
  const rx = dx * Math.cos(rad) - dy * Math.sin(rad)
  const ry = dx * Math.sin(rad) + dy * Math.cos(rad)
  return { x: rx / scale, y: ry / scale }
}

function isEditableInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

function removeEntityFromFloor(floor: Floor, target: NonNullable<SelectionTarget>): Floor {
  switch (target.kind) {
    case 'wall':
      return {
        ...floor,
        walls: floor.walls.filter((w) => w.id !== target.id),
        openings: floor.openings.filter((o) => o.wallId !== target.id)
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

function renderUtilityPointGlyph(point: UtilityPoint, scale: number, selected: boolean): React.ReactElement {
  const color = UTILITY_SYSTEM_COLORS[point.system]
  const r = Math.max(45, Math.min(140, 8 / Math.max(0.04, scale)))
  const stroke = selected ? 'var(--accent)' : color
  const sw = selected ? 2.2 : 1.5
  const common = {
    stroke,
    strokeWidth: sw,
    vectorEffect: 'non-scaling-stroke' as const
  }

  switch (point.system) {
    case 'electrical':
      if (point.kind === 'switch' || point.kind === 'dimmer') {
        return (
          <g>
            <rect x={-r * 0.8} y={-r * 0.8} width={r * 1.6} height={r * 1.6} rx={r * 0.2} fill="var(--bg)" {...common} />
            <line x1={-r * 0.55} y1={r * 0.55} x2={r * 0.55} y2={-r * 0.55} {...common} />
          </g>
        )
      }
      if (point.kind === 'breaker-panel') {
        return (
          <g>
            <rect x={-r * 1.15} y={-r * 0.7} width={r * 2.3} height={r * 1.4} fill="var(--bg)" {...common} />
            <line x1={-r * 1.15} y1={r * 0.7} x2={r * 1.15} y2={-r * 0.7} {...common} />
          </g>
        )
      }
      return (
        <g>
          <circle cx={0} cy={0} r={r} fill="var(--bg)" {...common} />
          <line x1={-r * 0.35} y1={-r * 0.4} x2={-r * 0.35} y2={r * 0.3} {...common} />
          <line x1={r * 0.35} y1={-r * 0.4} x2={r * 0.35} y2={r * 0.3} {...common} />
        </g>
      )

    case 'plumbing':
      return (
        <g>
          <circle cx={0} cy={0} r={r} fill="var(--bg)" {...common} />
          <circle cx={0} cy={0} r={r * 0.4} fill={color} />
          <line x1={-r * 0.8} y1={0} x2={r * 0.8} y2={0} strokeOpacity={0.5} {...common} />
        </g>
      )

    case 'hvac':
      return (
        <g>
          <rect x={-r * 0.9} y={-r * 0.9} width={r * 1.8} height={r * 1.8} fill="var(--bg)" {...common} />
          <line x1={-r * 0.9} y1={-r * 0.9} x2={r * 0.9} y2={r * 0.9} {...common} />
          <line x1={r * 0.9} y1={-r * 0.9} x2={-r * 0.9} y2={r * 0.9} {...common} />
        </g>
      )

    case 'lighting':
      return (
        <g>
          <circle cx={0} cy={0} r={r} fill="var(--bg)" {...common} />
          <line x1={-r * 0.7} y1={-r * 0.7} x2={r * 0.7} y2={r * 0.7} {...common} />
          <line x1={r * 0.7} y1={-r * 0.7} x2={-r * 0.7} y2={r * 0.7} {...common} />
        </g>
      )

    case 'network':
      return (
        <g>
          <polygon points={`0,${-r} ${r},0 0,${r} ${-r},0`} fill="var(--bg)" {...common} />
          <circle cx={0} cy={0} r={r * 0.25} fill={color} />
        </g>
      )
  }
}

export function PlanCanvas2D({
  floor,
  displayUnit,
  activeTool,
  layers,
  selection,
  hoveredWallFace,
  diff,
  asBuiltFloor,
  isReadOnly,
  traceAssetUrl,
  calibrationMode,
  activeFurniturePreset = 'sofa',
  activeOpeningKind = 'door',
  activeUtilityPointKind = 'outlet',
  activeUtilityRunKind = 'power-cable',
  activeWallThicknessMm = 150,
  activeWallLoadBearing = false,
  onSelect,
  onCommitFloor,
  onRequestSplitWall,
  onCompleteCalibration,
  onClearTool
}: PlanCanvas2DProps): React.ReactElement {
  const reactId = useId().replace(/:/g, '')
  const lbHatchId = `piframe-lb-hatch-${reactId}`
  const partHatchId = `piframe-part-hatch-${reactId}`

  const containerRef = useRef<HTMLDivElement | null>(null)
  const svgRef = useRef<SVGSVGElement | null>(null)
  const spaceHeldRef = useRef(false)
  const dragRef = useRef<DragSession | null>(null)
  const pendingStartSplitRef = useRef<{ wallId: string; point: Point2D } | null>(null)
  const lastChainClickLocalRef = useRef<Point2D | null>(null)

  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: DEFAULT_VIEWPORT_W,
    height: DEFAULT_VIEWPORT_H
  })
  const [view, setView] = useState<ViewTransform>(() =>
    computeFitView(floor, DEFAULT_VIEWPORT_W, DEFAULT_VIEWPORT_H)
  )
  const [draftFloor, setDraftFloor] = useState<Floor | null>(null)
  const [cursorWorld, setCursorWorld] = useState<Point2D | null>(null)
  const [snapInfo, setSnapInfo] = useState<SnapResult>({ point: { x: 0, y: 0 }, kind: 'none' })
  const [wallChainStart, setWallChainStart] = useState<Point2D | null>(null)
  const [roomChain, setRoomChain] = useState<Point2D[]>([])
  const [runChain, setRunChain] = useState<Point2D[]>([])
  const [measurePts, setMeasurePts] = useState<{ p1: Point2D; p2: Point2D | null; pinned: boolean } | null>(null)
  const [calibrationP1, setCalibrationP1] = useState<{ screen: Point2D; world: Point2D } | null>(null)
  const calibrationP1Ref = useRef<{ screen: Point2D; world: Point2D } | null>(null)
  const [shiftHeld, setShiftHeld] = useState(false)

  const activeFloor = draftFloor ?? floor

  const isInactive = useCallback((): boolean => {
    const svg = svgRef.current
    if (!svg || !svg.isConnected) return true
    if (svg.closest('[inert]')) return true
    return false
  }, [])

  // Reset tool-in-progress state when floor or tool changes
  useEffect(() => {
    pendingStartSplitRef.current = null
    lastChainClickLocalRef.current = null
    setWallChainStart(null)
    setRoomChain([])
    setRunChain([])
    setMeasurePts(null)
  }, [activeTool, floor.id])

  useEffect(() => {
    if (!calibrationMode) {
      calibrationP1Ref.current = null
      setCalibrationP1(null)
    }
  }, [calibrationMode])

  // Re-fit only when switching floors
  const lastFittedFloorIdRef = useRef<string>(floor.id)
  useEffect(() => {
    if (lastFittedFloorIdRef.current !== floor.id) {
      lastFittedFloorIdRef.current = floor.id
      setView(computeFitView(floor, viewportSize.width, viewportSize.height))
      setDraftFloor(null)
    }
  }, [floor, viewportSize.width, viewportSize.height])

  // Track container size cleanly
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const measure = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize({ width: rect.width, height: rect.height })
      }
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const clientToLocal = useCallback((clientX: number, clientY: number): Point2D => {
    const rect = svgRef.current?.getBoundingClientRect()
    return {
      x: clientX - (rect?.left ?? 0),
      y: clientY - (rect?.top ?? 0)
    }
  }, [])

  const clientToWorld = useCallback(
    (clientX: number, clientY: number): Point2D => {
      const local = clientToLocal(clientX, clientY)
      return {
        x: (local.x - view.tx) / view.scale,
        y: (local.y - view.ty) / view.scale
      }
    },
    [clientToLocal, view.scale, view.tx, view.ty]
  )

  const gridStep = useMemo(() => chooseGridStepMm(view.scale, displayUnit), [view.scale, displayUnit])

  const snapWorldPoint = useCallback(
    (
      raw: Point2D,
      opts?: {
        walls?: Wall[]
        anchor?: Point2D | null
        excludeWallId?: string
        excludePoint?: Point2D | null
        altKey?: boolean
        shiftKey?: boolean
      }
    ): SnapResult => {
      const walls = opts?.walls ?? activeFloor.walls
      const alt = Boolean(opts?.altKey)
      const shift = Boolean(opts?.shiftKey)
      const endpointRadius = Math.max(40, Math.min(260, 12 / view.scale))
      const wallRadius = Math.max(30, Math.min(200, 10 / view.scale))
      const isExcludedPoint = (pt: Point2D): boolean =>
        Boolean(
          opts?.excludePoint &&
            Math.hypot(pt.x - opts.excludePoint.x, pt.y - opts.excludePoint.y) <= COINCIDENT_EPS_MM
        )

      if (!alt) {
        let bestEnd: Point2D | null = null
        let bestDist = endpointRadius
        for (const w of walls) {
          for (const endPt of [w.start, w.end]) {
            if (isExcludedPoint(endPt)) {
              continue
            }
            const d = Math.hypot(raw.x - endPt.x, raw.y - endPt.y)
            if (d <= bestDist) {
              bestDist = d
              bestEnd = endPt
            }
          }
        }
        if (bestEnd) {
          return { point: { x: roundMm(bestEnd.x), y: roundMm(bestEnd.y) }, kind: 'endpoint' }
        }

        // Wall centerline snap (for T-junction splits & wall-attached utility points)
        let bestWallHit: { wall: Wall; proj: ReturnType<typeof projectPointToSegment> } | null = null
        for (const w of walls) {
          if (w.id === opts?.excludeWallId) continue
          if (isExcludedPoint(w.start) || isExcludedPoint(w.end)) continue
          const proj = projectPointToSegment(raw, w.start, w.end)
          if (proj.dist <= wallRadius && (!bestWallHit || proj.dist < bestWallHit.proj.dist)) {
            bestWallHit = { wall: w, proj }
          }
        }
        if (bestWallHit) {
          const len = wallLengthMm(bestWallHit.wall)
          const interior = bestWallHit.proj.t * len > COINCIDENT_EPS_MM && (1 - bestWallHit.proj.t) * len > COINCIDENT_EPS_MM
          return {
            point: { x: roundMm(bestWallHit.proj.point.x), y: roundMm(bestWallHit.proj.point.y) },
            kind: 'wall',
            hitWallId: bestWallHit.wall.id,
            isInteriorWallHit: interior
          }
        }
      }

      let candidate = raw
      let kind: SnapResult['kind'] = 'none'

      // 90° / 45° orthogonal snap
      if (opts?.anchor && !alt) {
        const dx = raw.x - opts.anchor.x
        const dy = raw.y - opts.anchor.y
        const len = Math.hypot(dx, dy)
        if (len > 1) {
          const angle = Math.atan2(dy, dx)
          const stepRad = Math.PI / 4
          const nearest = Math.round(angle / stepRad) * stepRad
          const diffRad = Math.abs(angle - nearest)
          if (shift || diffRad <= (6 * Math.PI) / 180) {
            let projLen = len
            if (layers.grid && Math.abs(Math.sin(nearest * 2)) < 1e-4) {
              projLen = Math.round(len / gridStep.minor) * gridStep.minor
            }
            candidate = {
              x: opts.anchor.x + Math.cos(nearest) * projLen,
              y: opts.anchor.y + Math.sin(nearest) * projLen
            }
            kind = 'ortho'
          }
        }
      }

      if (!alt && layers.grid && kind !== 'ortho') {
        const s = gridStep.minor
        candidate = {
          x: Math.round(candidate.x / s) * s,
          y: Math.round(candidate.y / s) * s
        }
        kind = 'grid'
      }

      return { point: { x: roundMm(candidate.x), y: roundMm(candidate.y) }, kind }
    },
    [activeFloor.walls, gridStep.minor, layers.grid, view.scale]
  )

  const findClosestWallForOpening = useCallback(
    (world: Point2D, kind: OpeningKind): { wall: Wall; offsetMm: number; widthMm: number } | null => {
      const defaults = OPENING_DEFAULTS[kind]
      let best: { wall: Wall; dist: number; offsetMm: number; widthMm: number } | null = null
      for (const w of activeFloor.walls) {
        const len = wallLengthMm(w)
        if (len < 100) continue
        const proj = projectPointToSegment(world, w.start, w.end)
        const maxDist = Math.max(w.thicknessMm, 260)
        if (proj.dist <= maxDist && (!best || proj.dist < best.dist)) {
          const widthMm = Math.min(defaults.widthMm, Math.max(100, roundMm(len - 20)))
          const centeredOffset = proj.t * len - widthMm * 0.5
          const offsetMm = roundMm(Math.max(0, Math.min(len - widthMm, centeredOffset)))
          best = { wall: w, dist: proj.dist, offsetMm, widthMm }
        }
      }
      return best ? { wall: best.wall, offsetMm: best.offsetMm, widthMm: best.widthMm } : null
    },
    [activeFloor.walls]
  )

  const wallRenderList = useMemo(
    () => buildWallRenderData(activeFloor.walls, activeFloor.openings, activeFloor.rooms),
    [activeFloor.walls, activeFloor.openings, activeFloor.rooms]
  )

  const detectedRooms = useMemo(
    () => (activeTool === 'room' ? detectClosedRooms(activeFloor.walls) : []),
    [activeFloor.walls, activeTool]
  )

  const hoveredDetectedRoom = useMemo(() => {
    if (activeTool !== 'room' || !cursorWorld) return null
    return detectedRooms.find((r) => pointInPolygon(cursorWorld, r.polygon)) ?? null
  }, [activeTool, cursorWorld, detectedRooms])

  // Diff lookups
  const floorDiff = useMemo(
    () => (layers.diff && diff ? diff.floors.find((f) => f.floorId === activeFloor.id) ?? null : null),
    [activeFloor.id, diff, layers.diff]
  )

  const diffStatusByKey = useMemo(() => {
    const map = new Map<string, DiffItem>()
    if (!floorDiff) return map
    for (const item of floorDiff.items) {
      map.set(`${item.entityKind}:${item.id}`, item)
    }
    return map
  }, [floorDiff])

  const removedDiffItems = useMemo(
    () => (floorDiff ? floorDiff.items.filter((i) => i.status === 'removed') : []),
    [floorDiff]
  )

  const partialDemolitionSpans = useMemo(() => {
    if (!floorDiff || !asBuiltFloor) return []
    const out: Array<{ item: DiffItem; poly: Point2D[]; spanIdx: number }> = []
    for (const item of floorDiff.items) {
      if (item.entityKind !== 'wall' || item.status !== 'modified' || !item.removedSpans?.length) continue
      const w = asBuiltFloor.walls.find((x) => x.id === (item.asBuiltWallId ?? item.id))
      if (!w) continue
      const frame = wallTangentAndNormals(w)
      if (frame.lengthMm < 1) continue
      const half = w.thicknessMm * 0.5
      item.removedSpans.forEach((sp, spanIdx) => {
        const s0 = Math.max(0, Math.min(frame.lengthMm, sp.startMm))
        const s1 = Math.max(s0, Math.min(frame.lengthMm, sp.endMm))
        if (s1 - s0 < 1) return
        const p0 = { x: w.start.x + frame.tx * s0, y: w.start.y + frame.ty * s0 }
        const p1 = { x: w.start.x + frame.tx * s1, y: w.start.y + frame.ty * s1 }
        out.push({
          item,
          spanIdx,
          poly: [
            { x: p0.x + frame.leftNx * half, y: p0.y + frame.leftNy * half },
            { x: p1.x + frame.leftNx * half, y: p1.y + frame.leftNy * half },
            { x: p1.x + frame.rightNx * half, y: p1.y + frame.rightNy * half },
            { x: p0.x + frame.rightNx * half, y: p0.y + frame.rightNy * half }
          ]
        })
      })
    }
    return out
  }, [asBuiltFloor, floorDiff])

  const asBuiltWallMiters = useMemo(
    () => (asBuiltFloor ? computeWallMiterPolygons(asBuiltFloor.walls) : null),
    [asBuiltFloor]
  )

  // Live furniture clearances when dragging or selecting furniture
  const activeClearanceItem = useMemo(() => {
    if (selection?.kind !== 'furniture') return null
    return activeFloor.furniture.find((f) => f.id === selection.id) ?? null
  }, [activeFloor.furniture, selection])

  const furnitureClearances = useMemo(() => {
    if (!activeClearanceItem || !layers.furniture) return []
    return computeFurnitureClearances(activeClearanceItem, activeFloor.walls, activeFloor.furniture)
  }, [activeClearanceItem, activeFloor.furniture, activeFloor.walls, layers.furniture])

  // Visible world bounds for adaptive grid
  const gridLines = useMemo(() => {
    if (!layers.grid) return { minor: [] as React.ReactElement[], major: [] as React.ReactElement[] }
    const x0 = -view.tx / view.scale
    const y0 = -view.ty / view.scale
    const x1 = (viewportSize.width - view.tx) / view.scale
    const y1 = (viewportSize.height - view.ty) / view.scale
    const step = gridStep.minor
    const majorEvery = gridStep.major / step
    const startXi = Math.floor(x0 / step)
    const endXi = Math.ceil(x1 / step)
    const startYi = Math.floor(y0 / step)
    const endYi = Math.ceil(y1 / step)

    // Safety cap to prevent huge DOM churn if zoomed way out
    if (endXi - startXi > 140 || endYi - startYi > 140) {
      return { minor: [], major: [] }
    }

    const minor: React.ReactElement[] = []
    const major: React.ReactElement[] = []

    for (let i = startXi; i <= endXi; i++) {
      const x = i * step
      const isMajor = Math.abs(i % majorEvery) < 0.01
      const line = <line key={`gx-${i}`} x1={x} y1={y0} x2={x} y2={y1} vectorEffect="non-scaling-stroke" />
      ;(isMajor ? major : minor).push(line)
    }
    for (let j = startYi; j <= endYi; j++) {
      const y = j * step
      const isMajor = Math.abs(j % majorEvery) < 0.01
      const line = <line key={`gy-${j}`} x1={x0} y1={y} x2={x1} y2={y} vectorEffect="non-scaling-stroke" />
      ;(isMajor ? major : minor).push(line)
    }
    return { minor, major }
  }, [gridStep.major, gridStep.minor, layers.grid, view.scale, view.tx, view.ty, viewportSize.height, viewportSize.width])

  const commitWallSegment = useCallback(
    (startPt: Point2D, endPt: Point2D, endSnap: SnapResult) => {
      if (isReadOnly) return
      const len = Math.hypot(endPt.x - startPt.x, endPt.y - startPt.y)
      if (len < 10) return

      const newWall: Wall = {
        id: makeEntityId('wall'),
        start: { x: roundMm(startPt.x), y: roundMm(startPt.y) },
        end: { x: roundMm(endPt.x), y: roundMm(endPt.y) },
        thicknessMm: activeWallThicknessMm,
        core: {
          material: activeWallLoadBearing ? 'concrete' : 'aerated-concrete',
          loadBearing: activeWallLoadBearing
        },
        leftFinish: { material: 'paint', color: '#eceae4' },
        rightFinish: { material: 'paint', color: '#eceae4' }
      }
      const nextFloor: Floor = { ...activeFloor, walls: [...activeFloor.walls, newWall] }
      // Persist the new wall BEFORE requesting T-junction splits so the split is never overwritten
      onCommitFloor(nextFloor, 'Add wall')
      onSelect({ kind: 'wall', id: newWall.id })

      const startSplit = pendingStartSplitRef.current
      pendingStartSplitRef.current = null
      if (startSplit) {
        onRequestSplitWall(startSplit.wallId, startSplit.point)
      }
      if (endSnap.isInteriorWallHit && endSnap.hitWallId) {
        const duplicateOfStart =
          startSplit &&
          startSplit.wallId === endSnap.hitWallId &&
          Math.hypot(endPt.x - startSplit.point.x, endPt.y - startSplit.point.y) <= COINCIDENT_EPS_MM
        if (!duplicateOfStart) {
          onRequestSplitWall(endSnap.hitWallId, endSnap.point)
        }
      }
    },
    [activeFloor, activeWallLoadBearing, activeWallThicknessMm, isReadOnly, onCommitFloor, onRequestSplitWall, onSelect]
  )

  const commitRoomPolygon = useCallback(
    (polygon: Point2D[]) => {
      if (isReadOnly) return
      const clean = dedupeConsecutivePoints(polygon, true)
      if (clean.length < 3) return
      const newRoom: Room = {
        id: makeEntityId('room'),
        name: `Room ${activeFloor.rooms.length + 1}`,
        category: 'other',
        polygon: clean,
        floorFinish: { material: 'hardwood', color: '#b58d63' },
        ceilingFinish: { material: 'paint', color: '#f2f0eb' }
      }
      onCommitFloor({ ...activeFloor, rooms: [...activeFloor.rooms, newRoom] }, 'Add room')
      lastChainClickLocalRef.current = null
      onSelect({ kind: 'room', id: newRoom.id })
    },
    [activeFloor, isReadOnly, onCommitFloor, onSelect]
  )

  const commitUtilityRun = useCallback(
    (points: Point2D[]) => {
      if (isReadOnly) return
      const clean = dedupeConsecutivePoints(points, false)
      if (clean.length < 2) return
      const spec = UTILITY_RUN_SPECS[activeUtilityRunKind]
      const newRun: UtilityRun = {
        id: makeEntityId('run'),
        system: spec.system,
        kind: spec.kind,
        mounting: spec.defaultMounting,
        diameterMm: spec.defaultDiameterMm,
        points: clean.map((p) => ({
          x: p.x,
          y: p.y,
          elevationMm: spec.defaultElevationMm
        }))
      }
      onCommitFloor({ ...activeFloor, utilityRuns: [...activeFloor.utilityRuns, newRun] }, 'Add utility run')
      lastChainClickLocalRef.current = null
      onSelect({ kind: 'utility-run', id: newRun.id })
    },
    [activeFloor, activeUtilityRunKind, isReadOnly, onCommitFloor, onSelect]
  )

  // Global window pointermove / pointerup for smooth 60fps dragging
  useEffect(() => {
    const onPointerMove = (e: Event) => {
      if (isInactive()) return
      const me = e as PointerEvent
      const world = clientToWorld(me.clientX, me.clientY)
      const drag = dragRef.current

      if (drag) {
        if (drag.kind === 'pan') {
          setView((prev) => ({
            ...prev,
            tx: drag.startTx + (me.clientX - drag.startClientX),
            ty: drag.startTy + (me.clientY - drag.startClientY)
          }))
          return
        }

        if (isReadOnly) return

        if (drag.kind === 'wall-endpoint') {
          const targetWall = drag.baseFloor.walls.find((w) => w.id === drag.wallId)
          const anchor = targetWall ? (drag.end === 'start' ? targetWall.end : targetWall.start) : null
          const snap = snapWorldPoint(world, {
            walls: drag.baseFloor.walls,
            anchor,
            excludeWallId: drag.wallId,
            excludePoint: drag.origPoint,
            altKey: me.altKey,
            shiftKey: me.shiftKey
          })
          setSnapInfo(snap)
          setCursorWorld(snap.point)
          const nextPt = snap.point
          const nextWalls = drag.baseFloor.walls.map((w) => {
            let start = w.start
            let end = w.end
            if (Math.hypot(w.start.x - drag.origPoint.x, w.start.y - drag.origPoint.y) <= COINCIDENT_EPS_MM) {
              start = nextPt
            }
            if (Math.hypot(w.end.x - drag.origPoint.x, w.end.y - drag.origPoint.y) <= COINCIDENT_EPS_MM) {
              end = nextPt
            }
            return start !== w.start || end !== w.end ? { ...w, start, end } : w
          })
          const wallsById = new Map(nextWalls.map((w) => [w.id, w]))
          const nextRooms = drag.baseFloor.rooms.map((r) => ({
            ...r,
            polygon: r.polygon.map((p) =>
              Math.hypot(p.x - drag.origPoint.x, p.y - drag.origPoint.y) <= COINCIDENT_EPS_MM ? nextPt : p
            )
          }))
          const nextUtilityPoints = drag.baseFloor.utilityPoints.map((up) => {
            if (!up.wallId || up.wallOffsetMm === undefined || !up.wallSide) return up
            const host = wallsById.get(up.wallId)
            if (!host) return up
            const pos = computeUtilityPositionOnWall(host, up.wallOffsetMm, up.wallSide)
            return { ...up, x: pos.x, y: pos.y }
          })
          const updated: Floor = {
            ...drag.baseFloor,
            walls: nextWalls,
            rooms: nextRooms,
            utilityPoints: nextUtilityPoints
          }
          drag.latestFloor = updated
          drag.changed =
            Math.hypot(nextPt.x - drag.origPoint.x, nextPt.y - drag.origPoint.y) >= 1
          setDraftFloor(updated)
          return
        }

        if (drag.kind === 'furniture-move') {
          const dx = world.x - drag.startWorld.x
          const dy = world.y - drag.startWorld.y
          const snapStep = !me.altKey && layers.grid ? Math.min(gridStep.minor, 50) : 1
          const nx = roundMm(Math.round((drag.origX + dx) / snapStep) * snapStep)
          const ny = roundMm(Math.round((drag.origY + dy) / snapStep) * snapStep)
          const updated: Floor = {
            ...drag.baseFloor,
            furniture: drag.baseFloor.furniture.map((f) =>
              f.id === drag.itemId ? { ...f, x: nx, y: ny } : f
            )
          }
          drag.latestFloor = updated
          drag.changed = nx !== drag.origX || ny !== drag.origY
          setDraftFloor(updated)
          return
        }

        if (drag.kind === 'furniture-resize') {
          const rad = (-drag.origItem.rotationDeg * Math.PI) / 180
          const dx = world.x - drag.origItem.x
          const dy = world.y - drag.origItem.y
          const localX = dx * Math.cos(rad) - dy * Math.sin(rad)
          const localY = dx * Math.sin(rad) + dy * Math.cos(rad)
          const widthMm = Math.max(120, roundMm(Math.abs(localX) * 2))
          const depthMm = Math.max(120, roundMm(Math.abs(localY) * 2))
          const updated: Floor = {
            ...drag.baseFloor,
            furniture: drag.baseFloor.furniture.map((f) =>
              f.id === drag.itemId ? { ...f, widthMm, depthMm } : f
            )
          }
          drag.latestFloor = updated
          drag.changed = widthMm !== drag.origItem.widthMm || depthMm !== drag.origItem.depthMm
          setDraftFloor(updated)
          return
        }

        if (drag.kind === 'furniture-rotate') {
          const rawDeg = (Math.atan2(world.y - drag.origItem.y, world.x - drag.origItem.x) * 180) / Math.PI + 90
          const normDeg = ((rawDeg % 360) + 360) % 360
          const rotationDeg = Math.round(me.shiftKey ? Math.round(normDeg / 15) * 15 : normDeg) % 360
          const updated: Floor = {
            ...drag.baseFloor,
            furniture: drag.baseFloor.furniture.map((f) =>
              f.id === drag.itemId ? { ...f, rotationDeg } : f
            )
          }
          drag.latestFloor = updated
          drag.changed = rotationDeg !== drag.origItem.rotationDeg
          setDraftFloor(updated)
          return
        }

        if (drag.kind === 'utility-point-move') {
          const orig = drag.baseFloor.utilityPoints.find((u) => u.id === drag.pointId)
          if (!orig) return
          const spec = UTILITY_POINT_SPECS[orig.kind]
          const snap = snapWorldPoint(world, { altKey: me.altKey, shiftKey: me.shiftKey })
          let nextPt: UtilityPoint = { ...orig, x: snap.point.x, y: snap.point.y }
          if ((spec.wallMounted || orig.wallId) && snap.hitWallId) {
            const wall = drag.baseFloor.walls.find((w) => w.id === snap.hitWallId)
            if (wall) {
              const proj = projectUtilityOntoWall(world, wall)
              nextPt = {
                ...orig,
                x: proj.x,
                y: proj.y,
                wallId: wall.id,
                wallSide: proj.wallSide,
                wallOffsetMm: proj.wallOffsetMm
              }
            }
          }
          const updated: Floor = {
            ...drag.baseFloor,
            utilityPoints: drag.baseFloor.utilityPoints.map((u) => (u.id === drag.pointId ? nextPt : u))
          }
          drag.latestFloor = updated
          drag.changed = nextPt.x !== orig.x || nextPt.y !== orig.y || nextPt.wallId !== orig.wallId
          setDraftFloor(updated)
          return
        }
        return
      }

      // Hover preview updates when not dragging
      const anchor =
        activeTool === 'wall'
          ? wallChainStart
          : activeTool === 'utility-run' && runChain.length > 0
            ? runChain[runChain.length - 1]
            : activeTool === 'room' && roomChain.length > 0
              ? roomChain[roomChain.length - 1]
              : activeTool === 'measure' && measurePts && !measurePts.pinned
                ? measurePts.p1
                : null
      const snap = snapWorldPoint(world, { anchor, altKey: me.altKey, shiftKey: me.shiftKey })
      setSnapInfo(snap)
      setCursorWorld(snap.point)
      if (activeTool === 'measure' && measurePts && !measurePts.pinned) {
        setMeasurePts({ ...measurePts, p2: snap.point })
      }
    }

    const onPointerUp = () => {
      if (isInactive()) return
      const drag = dragRef.current
      if (!drag) return
      dragRef.current = null
      if (drag.kind !== 'pan' && drag.changed && !isReadOnly) {
        const desc =
          drag.kind === 'wall-endpoint'
            ? 'Move wall endpoint'
            : drag.kind === 'furniture-move'
              ? 'Move furniture'
              : drag.kind === 'furniture-resize'
                ? 'Resize furniture'
                : drag.kind === 'furniture-rotate'
                  ? 'Rotate furniture'
                  : 'Move utility point'
        onCommitFloor(drag.latestFloor, desc)
      }
      setDraftFloor(null)
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
    }
  }, [
    activeTool,
    clientToWorld,
    gridStep.minor,
    isInactive,
    isReadOnly,
    layers.grid,
    measurePts,
    onCommitFloor,
    roomChain,
    runChain,
    snapWorldPoint,
    wallChainStart
  ])

  // Global keyboard shortcuts (strictly bails out inside [inert] or form inputs)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isInactive()) return
      if (isEditableInput(e.target) || isEditableInput(document.activeElement)) return
      if (e.key === 'Shift') setShiftHeld(true)
      if (e.code === 'Space' && !e.repeat) {
        spaceHeldRef.current = true
      }
      if (e.key === 'Escape') {
        if (calibrationMode) {
          calibrationP1Ref.current = null
          setCalibrationP1(null)
          onClearTool()
          return
        }
        if (wallChainStart || roomChain.length > 0 || runChain.length > 0 || measurePts) {
          pendingStartSplitRef.current = null
          lastChainClickLocalRef.current = null
          setWallChainStart(null)
          setRoomChain([])
          setRunChain([])
          setMeasurePts(null)
          return
        }
        onSelect(null)
        onClearTool()
        return
      }
      if (e.key === 'Enter') {
        if (activeTool === 'wall' && wallChainStart) {
          pendingStartSplitRef.current = null
          setWallChainStart(null)
        } else if (activeTool === 'room' && roomChain.length >= 3) {
          commitRoomPolygon(roomChain)
          setRoomChain([])
        } else if (activeTool === 'utility-run' && runChain.length >= 2) {
          commitUtilityRun(runChain)
          setRunChain([])
        }
        return
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && !isReadOnly && selection) {
        e.preventDefault()
        onCommitFloor(removeEntityFromFloor(activeFloor, selection), `Delete ${selection.kind}`)
        onSelect(null)
      }
    }

    const onKeyUp = (e: KeyboardEvent) => {
      if (isInactive()) return
      if (e.key === 'Shift') setShiftHeld(false)
      if (e.code === 'Space') {
        spaceHeldRef.current = false
      }
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [
    activeFloor,
    activeTool,
    calibrationMode,
    commitRoomPolygon,
    commitUtilityRun,
    isInactive,
    isReadOnly,
    measurePts,
    onClearTool,
    onCommitFloor,
    onSelect,
    roomChain,
    runChain,
    selection,
    wallChainStart
  ])

  const handleWheel = useCallback(
    (e: React.WheelEvent<SVGSVGElement>) => {
      e.preventDefault()
      const local = clientToLocal(e.clientX, e.clientY)
      const factor = Math.exp(-e.deltaY * 0.0015)
      setView((prev) => {
        const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, prev.scale * factor))
        const ratio = nextScale / prev.scale
        return {
          scale: nextScale,
          tx: local.x - (local.x - prev.tx) * ratio,
          ty: local.y - (local.y - prev.ty) * ratio
        }
      })
    },
    [clientToLocal]
  )

  const startPan = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      dragRef.current = {
        kind: 'pan',
        startClientX: e.clientX,
        startClientY: e.clientY,
        startTx: view.tx,
        startTy: view.ty
      }
    },
    [view.tx, view.ty]
  )

  const handleCanvasPointerDown = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (e.button === 1 || (e.button === 0 && spaceHeldRef.current)) {
        e.preventDefault()
        startPan(e)
        return
      }
      if (e.button !== 0) return

      const local = clientToLocal(e.clientX, e.clientY)
      const world = {
        x: (local.x - view.tx) / view.scale,
        y: (local.y - view.ty) / view.scale
      }

      // 2-point trace scale calibration
      if (calibrationMode) {
        e.stopPropagation()
        const first = calibrationP1Ref.current
        if (!first) {
          const next = { screen: local, world }
          calibrationP1Ref.current = next
          setCalibrationP1(next)
          return
        }
        calibrationP1Ref.current = null
        setCalibrationP1(null)
        const trace = activeFloor.traceUnderlay
        if (trace) {
          const p1Img = worldToTraceImagePx(first.world, trace)
          const p2Img = worldToTraceImagePx(world, trace)
          const pixelDistance = Math.hypot(p2Img.x - p1Img.x, p2Img.y - p1Img.y)
          onCompleteCalibration(pixelDistance, p1Img, p2Img)
        } else {
          const pixelDistance = Math.hypot(local.x - first.screen.x, local.y - first.screen.y)
          onCompleteCalibration(pixelDistance, first.screen, local)
        }
        return
      }

      // Measure tool (allowed in read-only mode)
      if (activeTool === 'measure') {
        const snap = snapWorldPoint(world, {
          anchor: measurePts && !measurePts.pinned ? measurePts.p1 : null,
          altKey: e.altKey,
          shiftKey: e.shiftKey
        })
        if (!measurePts || measurePts.pinned) {
          setMeasurePts({ p1: snap.point, p2: snap.point, pinned: false })
        } else {
          setMeasurePts({ p1: measurePts.p1, p2: snap.point, pinned: true })
        }
        return
      }

      if (activeTool === 'select' || activeTool === 'trace') {
        onSelect(null)
        startPan(e)
        return
      }

      // All mutating drafting tools are strictly disabled in read-only mode
      if (isReadOnly) {
        startPan(e)
        return
      }

      if (activeTool === 'wall') {
        const snap = snapWorldPoint(world, {
          anchor: wallChainStart,
          altKey: e.altKey,
          shiftKey: e.shiftKey
        })
        if (!wallChainStart) {
          pendingStartSplitRef.current =
            snap.isInteriorWallHit && snap.hitWallId
              ? { wallId: snap.hitWallId, point: snap.point }
              : null
          setWallChainStart(snap.point)
          return
        }
        commitWallSegment(wallChainStart, snap.point, snap)
        setWallChainStart(snap.point)
        return
      }

      if (activeTool === 'opening') {
        const target = findClosestWallForOpening(world, activeOpeningKind)
        if (!target) return
        const defaults = OPENING_DEFAULTS[activeOpeningKind]
        const wallHeight = target.wall.heightMm ?? activeFloor.ceilingHeightMm
        const sillHeightMm = Math.min(defaults.sillHeightMm, Math.max(0, wallHeight - 100))
        const heightMm = Math.min(defaults.heightMm, Math.max(100, wallHeight - sillHeightMm))
        const frame = wallTangentAndNormals(target.wall)
        const distLeft =
          (world.x - target.wall.start.x) * frame.leftNx +
          (world.y - target.wall.start.y) * frame.leftNy
        const newOpening: Opening = {
          id: makeEntityId('open'),
          wallId: target.wall.id,
          kind: activeOpeningKind,
          offsetMm: target.offsetMm,
          widthMm: target.widthMm,
          heightMm,
          sillHeightMm,
          swingSide: distLeft >= 0 ? 'left' : 'right',
          hingeEnd: 'start'
        }
        const check = validateOpeningOnWall(newOpening, target.wall, activeFloor.ceilingHeightMm)
        if (!check.valid) return
        onCommitFloor(
          { ...activeFloor, openings: [...activeFloor.openings, newOpening] },
          `Add ${activeOpeningKind}`
        )
        onSelect({ kind: 'opening', id: newOpening.id })
        return
      }

      if (activeTool === 'room') {
        if (roomChain.length === 0) {
          const hitRoom = detectedRooms.find((r) => pointInPolygon(world, r.polygon))
          if (hitRoom) {
            commitRoomPolygon(hitRoom.polygon)
            return
          }
        }
        const snap = snapWorldPoint(world, {
          anchor: roomChain.length > 0 ? roomChain[roomChain.length - 1] : null,
          altKey: e.altKey,
          shiftKey: e.shiftKey
        })
        if (roomChain.length >= 3) {
          const first = roomChain[0]
          if (Math.hypot(snap.point.x - first.x, snap.point.y - first.y) <= Math.max(120, 14 / view.scale)) {
            commitRoomPolygon(roomChain)
            setRoomChain([])
            return
          }
        }
        const prevClick = lastChainClickLocalRef.current
        if (prevClick && Math.hypot(local.x - prevClick.x, local.y - prevClick.y) <= 3) {
          return
        }
        lastChainClickLocalRef.current = local
        setRoomChain((prev) => {
          const last = prev[prev.length - 1]
          if (last && Math.hypot(snap.point.x - last.x, snap.point.y - last.y) <= COINCIDENT_EPS_MM) {
            return prev
          }
          return [...prev, snap.point]
        })
        return
      }

      if (activeTool === 'furniture') {
        const spec = getFurniturePresetSpec(activeFurniturePreset)
        const snap = snapWorldPoint(world, { altKey: e.altKey, shiftKey: e.shiftKey })
        const item: FurnitureItem = {
          id: makeEntityId('furn'),
          name: spec.label,
          category: spec.category,
          preset: spec.preset,
          x: snap.point.x,
          y: snap.point.y,
          elevationMm: spec.defaultElevationMm,
          rotationDeg: 0,
          widthMm: spec.defaultWidthMm,
          depthMm: spec.defaultDepthMm,
          heightMm: spec.defaultHeightMm,
          material: spec.defaultMaterial,
          color: spec.defaultColor,
          secondaryColor: spec.defaultSecondaryColor
        }
        onCommitFloor({ ...activeFloor, furniture: [...activeFloor.furniture, item] }, `Add ${spec.label}`)
        onSelect({ kind: 'furniture', id: item.id })
        return
      }

      if (activeTool === 'utility-point') {
        const spec = UTILITY_POINT_SPECS[activeUtilityPointKind]
        const snap = snapWorldPoint(world, { altKey: e.altKey, shiftKey: e.shiftKey })
        let newPoint: UtilityPoint = {
          id: makeEntityId('upt'),
          system: spec.system,
          kind: spec.kind,
          x: snap.point.x,
          y: snap.point.y,
          elevationMm: spec.defaultElevationMm
        }
        if (snap.hitWallId) {
          const wall = activeFloor.walls.find((w) => w.id === snap.hitWallId)
          if (wall) {
            const proj = projectUtilityOntoWall(world, wall)
            newPoint = {
              ...newPoint,
              x: proj.x,
              y: proj.y,
              wallId: wall.id,
              wallSide: proj.wallSide,
              wallOffsetMm: proj.wallOffsetMm
            }
          }
        }
        onCommitFloor(
          { ...activeFloor, utilityPoints: [...activeFloor.utilityPoints, newPoint] },
          `Add ${spec.label}`
        )
        onSelect({ kind: 'utility-point', id: newPoint.id })
        return
      }

      if (activeTool === 'utility-run') {
        const prevClick = lastChainClickLocalRef.current
        if (prevClick && Math.hypot(local.x - prevClick.x, local.y - prevClick.y) <= 3) {
          return
        }
        lastChainClickLocalRef.current = local
        const snap = snapWorldPoint(world, {
          anchor: runChain.length > 0 ? runChain[runChain.length - 1] : null,
          altKey: e.altKey,
          shiftKey: e.shiftKey
        })
        setRunChain((prev) => {
          const last = prev[prev.length - 1]
          if (last && Math.hypot(snap.point.x - last.x, snap.point.y - last.y) <= COINCIDENT_EPS_MM) {
            return prev
          }
          return [...prev, snap.point]
        })
      }
    },
    [
      activeFloor,
      activeFurniturePreset,
      activeOpeningKind,
      activeTool,
      activeUtilityPointKind,
      calibrationMode,
      clientToLocal,
      commitRoomPolygon,
      commitWallSegment,
      detectedRooms,
      findClosestWallForOpening,
      isReadOnly,
      measurePts,
      onCommitFloor,
      onCompleteCalibration,
      onRequestSplitWall,
      onSelect,
      roomChain,
      runChain,
      snapWorldPoint,
      startPan,
      view.scale,
      view.tx,
      view.ty,
      wallChainStart
    ]
  )

  const handleCanvasDoubleClick = useCallback(() => {
    lastChainClickLocalRef.current = null
    if (activeTool === 'wall' && wallChainStart) {
      pendingStartSplitRef.current = null
      setWallChainStart(null)
    } else if (activeTool === 'room' && roomChain.length >= 3) {
      commitRoomPolygon(roomChain)
      setRoomChain([])
    } else if (activeTool === 'utility-run' && runChain.length >= 2) {
      commitUtilityRun(runChain)
      setRunChain([])
    }
  }, [activeTool, commitRoomPolygon, commitUtilityRun, roomChain, runChain, wallChainStart])

  const handleEntityPointerDown = useCallback(
    (e: React.PointerEvent, target: NonNullable<SelectionTarget>) => {
      if (e.button === 1 || spaceHeldRef.current) return
      if (calibrationMode || activeTool === 'measure') return
      if (activeTool !== 'select' && !isReadOnly) return
      e.stopPropagation()
      onSelect(target)

      if (isReadOnly) return
      const world = clientToWorld(e.clientX, e.clientY)
      if (target.kind === 'furniture') {
        const item = activeFloor.furniture.find((f) => f.id === target.id)
        if (!item || item.locked) return
        dragRef.current = {
          kind: 'furniture-move',
          itemId: item.id,
          startWorld: world,
          origX: item.x,
          origY: item.y,
          baseFloor: activeFloor,
          latestFloor: activeFloor,
          changed: false
        }
      } else if (target.kind === 'utility-point') {
        dragRef.current = {
          kind: 'utility-point-move',
          pointId: target.id,
          baseFloor: activeFloor,
          latestFloor: activeFloor,
          changed: false
        }
      }
    },
    [activeFloor, activeTool, calibrationMode, clientToWorld, isReadOnly, onSelect]
  )

  const handleFitView = useCallback(() => {
    setView(computeFitView(activeFloor, viewportSize.width, viewportSize.height))
  }, [activeFloor, viewportSize.height, viewportSize.width])

  const zoomBy = useCallback(
    (factor: number) => {
      const cx = viewportSize.width * 0.5
      const cy = viewportSize.height * 0.5
      setView((prev) => {
        const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, prev.scale * factor))
        const ratio = nextScale / prev.scale
        return {
          scale: nextScale,
          tx: cx - (cx - prev.tx) * ratio,
          ty: cy - (cy - prev.ty) * ratio
        }
      })
    },
    [viewportSize.height, viewportSize.width]
  )

  const openingPreview = useMemo(() => {
    if (isReadOnly || activeTool !== 'opening' || !cursorWorld) return null
    const target = findClosestWallForOpening(cursorWorld, activeOpeningKind)
    if (!target) return null
    const frame = wallTangentAndNormals(target.wall)
    const half = target.wall.thicknessMm * 0.5
    const s = target.offsetMm
    const e = target.offsetMm + target.widthMm
    const p0 = { x: target.wall.start.x + frame.tx * s, y: target.wall.start.y + frame.ty * s }
    const p1 = { x: target.wall.start.x + frame.tx * e, y: target.wall.start.y + frame.ty * e }
    return [
      { x: p0.x + frame.leftNx * half, y: p0.y + frame.leftNy * half },
      { x: p1.x + frame.leftNx * half, y: p1.y + frame.leftNy * half },
      { x: p1.x + frame.rightNx * half, y: p1.y + frame.rightNy * half },
      { x: p0.x + frame.rightNx * half, y: p0.y + frame.rightNy * half }
    ]
  }, [activeOpeningKind, activeTool, cursorWorld, findClosestWallForOpening, isReadOnly])

  const furnitureGhost = useMemo<FurnitureItem | null>(() => {
    if (isReadOnly || activeTool !== 'furniture' || !cursorWorld) return null
    const spec = getFurniturePresetSpec(activeFurniturePreset)
    return {
      id: '__ghost__',
      name: spec.label,
      category: spec.category,
      preset: spec.preset,
      x: cursorWorld.x,
      y: cursorWorld.y,
      elevationMm: spec.defaultElevationMm,
      rotationDeg: 0,
      widthMm: spec.defaultWidthMm,
      depthMm: spec.defaultDepthMm,
      heightMm: spec.defaultHeightMm,
      material: spec.defaultMaterial,
      color: spec.defaultColor,
      secondaryColor: spec.defaultSecondaryColor
    }
  }, [activeFurniturePreset, activeTool, cursorWorld, isReadOnly])

  const renderRemovedDiffItem = (item: DiffItem, idx: number): React.ReactElement => {
    const commonProps = {
      'data-diff-status': 'removed',
      'data-diff-entity': item.entityKind,
      'data-diff-id': item.id
    }
    if (asBuiltFloor) {
      if (item.entityKind === 'wall') {
        const w = asBuiltFloor.walls.find((x) => x.id === (item.asBuiltWallId ?? item.id))
        if (w) {
          const poly = asBuiltWallMiters?.get(w.id)?.polygon
          if (poly && poly.length >= 3) {
            return (
              <g key={`rm-${item.id}-${idx}`} {...commonProps} pointerEvents="none">
                <polygon
                  points={pointsToSvgAttr(poly)}
                  fill="rgba(239, 68, 68, 0.2)"
                  stroke="#ef4444"
                  strokeWidth={2}
                  strokeDasharray="6 4"
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            )
          }
        }
      } else if (item.entityKind === 'furniture') {
        const f = asBuiltFloor.furniture.find((x) => x.id === item.id)
        if (f) {
          return (
            <g
              key={`rm-${item.id}-${idx}`}
              {...commonProps}
              transform={`translate(${f.x} ${f.y}) rotate(${f.rotationDeg})`}
              pointerEvents="none"
            >
              <rect
                x={-f.widthMm * 0.5}
                y={-f.depthMm * 0.5}
                width={f.widthMm}
                height={f.depthMm}
                fill="rgba(239, 68, 68, 0.16)"
                stroke="#ef4444"
                strokeWidth={2}
                strokeDasharray="6 4"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          )
        }
      } else if (item.entityKind === 'room') {
        const r = asBuiltFloor.rooms.find((x) => x.id === item.id)
        if (r) {
          return (
            <g key={`rm-${item.id}-${idx}`} {...commonProps} pointerEvents="none">
              <polygon
                points={pointsToSvgAttr(r.polygon)}
                fill="rgba(239, 68, 68, 0.1)"
                stroke="#ef4444"
                strokeWidth={2}
                strokeDasharray="6 4"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          )
        }
      } else if (item.entityKind === 'utility-run') {
        const run = asBuiltFloor.utilityRuns.find((x) => x.id === item.id)
        if (run) {
          return (
            <g key={`rm-${item.id}-${idx}`} {...commonProps} pointerEvents="none">
              <polyline
                points={pointsToSvgAttr(run.points)}
                fill="none"
                stroke="#ef4444"
                strokeWidth={2}
                strokeDasharray="6 4"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          )
        }
      } else if (item.entityKind === 'utility-point') {
        const pt = asBuiltFloor.utilityPoints.find((x) => x.id === item.id)
        if (pt) {
          return (
            <g key={`rm-${item.id}-${idx}`} {...commonProps} pointerEvents="none">
              <circle
                cx={pt.x}
                cy={pt.y}
                r={Math.max(80, 10 / view.scale)}
                fill="rgba(239, 68, 68, 0.18)"
                stroke="#ef4444"
                strokeWidth={2}
                strokeDasharray="4 3"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          )
        }
      }
    }

    // Fallback marker when caller omitted asBuiltFloor
    const fallbackY = -200 - idx * (16 / view.scale)
    return (
      <g key={`rm-fb-${item.id}-${idx}`} {...commonProps} pointerEvents="none">
        <line
          x1={0}
          y1={fallbackY}
          x2={1200}
          y2={fallbackY}
          stroke="#ef4444"
          strokeWidth={2}
          strokeDasharray="6 4"
          vectorEffect="non-scaling-stroke"
        />
      </g>
    )
  }

  const invScale = 1 / view.scale
  const fontSizeWorld = (px: number) => px * invScale
  const cursorLabel = calibrationMode
    ? 'crosshair'
    : activeTool === 'select'
      ? 'default'
      : activeTool === 'measure'
        ? 'crosshair'
        : isReadOnly
          ? 'default'
          : 'crosshair'

  const wallPreview =
    activeTool === 'wall' && wallChainStart && cursorWorld && !isReadOnly
      ? (() => {
          const dx = cursorWorld.x - wallChainStart.x
          const dy = cursorWorld.y - wallChainStart.y
          const len = Math.hypot(dx, dy)
          if (len < 1) return null
          const nx = dy / len
          const ny = -dx / len
          const half = activeWallThicknessMm * 0.5
          const poly: Point2D[] = [
            { x: wallChainStart.x + nx * half, y: wallChainStart.y + ny * half },
            { x: cursorWorld.x + nx * half, y: cursorWorld.y + ny * half },
            { x: cursorWorld.x - nx * half, y: cursorWorld.y - ny * half },
            { x: wallChainStart.x - nx * half, y: wallChainStart.y - ny * half }
          ]
          const angleDeg = Math.round((Math.atan2(dy, dx) * 180) / Math.PI)
          return { poly, len, angleDeg, mid: { x: (wallChainStart.x + cursorWorld.x) * 0.5, y: (wallChainStart.y + cursorWorld.y) * 0.5 } }
        })()
      : null

  const renderAnnotation = (ann: Annotation) => {
    const isSel = selection?.kind === 'annotation' && selection.id === ann.id
    const color = isSel ? 'var(--accent)' : ann.color ?? 'var(--fg)'
    if (ann.kind === 'dimension' && ann.endX !== undefined && ann.endY !== undefined) {
      const len = Math.hypot(ann.endX - ann.x, ann.endY - ann.y)
      return (
        <g
          key={ann.id}
          data-annotation-id={ann.id}
          onPointerDown={(e) => handleEntityPointerDown(e, { kind: 'annotation', id: ann.id })}
        >
          <line x1={ann.x} y1={ann.y} x2={ann.endX} y2={ann.endY} stroke={color} strokeWidth={1.1} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
          <text
            x={(ann.x + ann.endX) * 0.5}
            y={(ann.y + ann.endY) * 0.5 - fontSizeWorld(6)}
            textAnchor="middle"
            fontSize={fontSizeWorld(11)}
            fill={color}
          >
            {ann.text || formatLength(len, displayUnit)}
          </text>
        </g>
      )
    }
    return (
      <g
        key={ann.id}
        data-annotation-id={ann.id}
        onPointerDown={(e) => handleEntityPointerDown(e, { kind: 'annotation', id: ann.id })}
      >
        <circle cx={ann.x} cy={ann.y} r={fontSizeWorld(3)} fill={color} />
        <text
          x={ann.x + fontSizeWorld(7)}
          y={ann.y + fontSizeWorld(4)}
          fontSize={fontSizeWorld(11)}
          fill={color}
          fontFamily="var(--font-ui, sans-serif)"
        >
          {ann.text}
        </text>
      </g>
    )
  }

  return (
    <div
      ref={containerRef}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        background: 'var(--bg)',
        color: 'var(--fg)',
        userSelect: 'none',
        touchAction: 'none'
      }}
    >
      <svg
        ref={svgRef}
        data-plan-canvas=""
        data-active-tool={activeTool}
        data-readonly={isReadOnly ? 'true' : 'false'}
        width="100%"
        height="100%"
        style={{ display: 'block', cursor: cursorLabel }}
        onWheel={handleWheel}
        onPointerDown={handleCanvasPointerDown}
        onDoubleClick={handleCanvasDoubleClick}
      >
        <defs>
          <pattern id={lbHatchId} width="14" height="14" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="14" stroke="var(--fg)" strokeOpacity="0.28" strokeWidth="2.5" />
          </pattern>
          <pattern id={partHatchId} width="18" height="18" patternUnits="userSpaceOnUse">
            <circle cx="4" cy="4" r="1" fill="var(--fg)" fillOpacity="0.18" />
          </pattern>
        </defs>

        <g transform={`translate(${view.tx} ${view.ty}) scale(${view.scale})`}>
          {/* Adaptive Grid */}
          {layers.grid && (
            <g data-layer="grid" pointerEvents="none">
              <g stroke="var(--border)" strokeOpacity="0.45" strokeWidth={0.75}>
                {gridLines.minor}
              </g>
              <g stroke="var(--border)" strokeOpacity="0.9" strokeWidth={1.1}>
                {gridLines.major}
              </g>
            </g>
          )}

          {/* Trace Underlay */}
          {(layers.trace || calibrationMode) && traceAssetUrl && activeFloor.traceUnderlay && (activeFloor.traceUnderlay.visible || calibrationMode) && (
            <g
              data-layer="trace"
              pointerEvents="none"
              transform={`translate(${activeFloor.traceUnderlay.originXMm} ${activeFloor.traceUnderlay.originYMm}) rotate(${activeFloor.traceUnderlay.rotationDeg})`}
            >
              <image
                href={traceAssetUrl}
                x={0}
                y={0}
                width={activeFloor.traceUnderlay.naturalWidthPx * activeFloor.traceUnderlay.scaleMmPerPx}
                height={activeFloor.traceUnderlay.naturalHeightPx * activeFloor.traceUnderlay.scaleMmPerPx}
                opacity={activeFloor.traceUnderlay.opacity}
                preserveAspectRatio="none"
              />
            </g>
          )}

          {/* Rooms */}
          {layers.rooms && (
            <g data-layer="rooms">
              {activeFloor.rooms.map((room) => {
                const isSel = selection?.kind === 'room' && selection.id === room.id
                const diffItem = diffStatusByKey.get(`room:${room.id}`)
                const cx = room.polygon.reduce((s, p) => s + p.x, 0) / Math.max(1, room.polygon.length)
                const cy = room.polygon.reduce((s, p) => s + p.y, 0) / Math.max(1, room.polygon.length)
                const area = polygonAreaSqMm(room.polygon)
                return (
                  <g
                    key={room.id}
                    data-room-id={room.id}
                    data-diff-status={diffItem?.status !== 'unchanged' ? diffItem?.status : undefined}
                    data-diff-id={diffItem && diffItem.status !== 'unchanged' ? room.id : undefined}
                    onPointerDown={(e) => handleEntityPointerDown(e, { kind: 'room', id: room.id })}
                  >
                    <polygon
                      points={pointsToSvgAttr(room.polygon)}
                      fill={room.floorFinish.color}
                      fillOpacity={isSel ? 0.28 : 0.16}
                      stroke={
                        isSel
                          ? 'var(--accent)'
                          : diffItem?.status === 'added'
                            ? '#22c55e'
                            : diffItem?.status === 'modified'
                              ? '#f59e0b'
                              : 'var(--border)'
                      }
                      strokeWidth={isSel ? 2 : 1}
                      vectorEffect="non-scaling-stroke"
                    />
                    <text
                      x={cx}
                      y={cy - fontSizeWorld(4)}
                      textAnchor="middle"
                      fontSize={fontSizeWorld(12)}
                      fontWeight={600}
                      fill="var(--fg)"
                      fillOpacity={0.85}
                      fontFamily="var(--font-ui, sans-serif)"
                      pointerEvents="none"
                    >
                      {room.name}
                    </text>
                    <text
                      x={cx}
                      y={cy + fontSizeWorld(11)}
                      textAnchor="middle"
                      fontSize={fontSizeWorld(10)}
                      fill="var(--muted)"
                      fontFamily="var(--font-mono, monospace)"
                      pointerEvents="none"
                    >
                      {formatArea(area, displayUnit)}
                    </text>
                  </g>
                )
              })}
              {/* Hover highlight for closed room auto-detect */}
              {hoveredDetectedRoom && !isReadOnly && (
                <g pointerEvents="none" data-room-detect-preview="">
                  <polygon
                    points={pointsToSvgAttr(hoveredDetectedRoom.polygon)}
                    fill="var(--accent)"
                    fillOpacity={0.14}
                    stroke="var(--accent)"
                    strokeWidth={1.6}
                    strokeDasharray="6 4"
                    vectorEffect="non-scaling-stroke"
                  />
                  <text
                    x={hoveredDetectedRoom.centroid.x}
                    y={hoveredDetectedRoom.centroid.y}
                    textAnchor="middle"
                    fontSize={fontSizeWorld(11)}
                    fill="var(--accent)"
                    fontWeight={600}
                    fontFamily="var(--font-ui, sans-serif)"
                  >
                    Click to add · {formatArea(hoveredDetectedRoom.areaSqMm, displayUnit)}
                  </text>
                </g>
              )}
            </g>
          )}

          {/* Furniture */}
          {layers.furniture && (
            <g data-layer="furniture">
              {activeFloor.furniture.map((item) => {
                const isSel = selection?.kind === 'furniture' && selection.id === item.id
                const diffItem = diffStatusByKey.get(`furniture:${item.id}`)
                const hw = item.widthMm * 0.5
                const hd = item.depthMm * 0.5
                const diffStroke =
                  diffItem?.status === 'added'
                    ? '#22c55e'
                    : diffItem?.status === 'modified'
                      ? '#f59e0b'
                      : null
                return (
                  <g
                    key={item.id}
                    data-furniture-id={item.id}
                    data-diff-status={diffItem?.status !== 'unchanged' ? diffItem?.status : undefined}
                    data-diff-id={diffItem && diffItem.status !== 'unchanged' ? item.id : undefined}
                    transform={`translate(${item.x} ${item.y}) rotate(${item.rotationDeg})`}
                    style={{ cursor: activeTool === 'select' && !isReadOnly && !item.locked ? 'move' : 'pointer' }}
                    onPointerDown={(e) => handleEntityPointerDown(e, { kind: 'furniture', id: item.id })}
                  >
                    {renderFurniture2DSymbol(item)}
                    {(isSel || diffStroke) && (
                      <rect
                        x={-hw - 12}
                        y={-hd - 12}
                        width={item.widthMm + 24}
                        height={item.depthMm + 24}
                        fill="none"
                        stroke={isSel ? 'var(--accent)' : diffStroke!}
                        strokeWidth={isSel ? 1.8 : 2}
                        strokeDasharray={diffStroke && !isSel ? '5 3' : undefined}
                        vectorEffect="non-scaling-stroke"
                        pointerEvents="none"
                      />
                    )}
                    {/* Resize & Rotate Handles for selected unlocked furniture */}
                    {isSel && !isReadOnly && !item.locked && activeTool === 'select' && (
                      <g>
                        {(
                          [
                            ['nw', -hw, -hd],
                            ['ne', hw, -hd],
                            ['se', hw, hd],
                            ['sw', -hw, hd]
                          ] as const
                        ).map(([corner, cx, cy]) => (
                          <rect
                            key={corner}
                            data-resize-handle={corner}
                            x={cx - fontSizeWorld(4)}
                            y={cy - fontSizeWorld(4)}
                            width={fontSizeWorld(8)}
                            height={fontSizeWorld(8)}
                            fill="var(--bg)"
                            stroke="var(--accent)"
                            strokeWidth={1.6}
                            vectorEffect="non-scaling-stroke"
                            style={{ cursor: corner === 'nw' || corner === 'se' ? 'nwse-resize' : 'nesw-resize' }}
                            onPointerDown={(e) => {
                              e.stopPropagation()
                              dragRef.current = {
                                kind: 'furniture-resize',
                                itemId: item.id,
                                corner,
                                origItem: item,
                                baseFloor: activeFloor,
                                latestFloor: activeFloor,
                                changed: false
                              }
                            }}
                          />
                        ))}
                        <line
                          x1={0}
                          y1={-hd}
                          x2={0}
                          y2={-hd - fontSizeWorld(22)}
                          stroke="var(--accent)"
                          strokeWidth={1.3}
                          vectorEffect="non-scaling-stroke"
                        />
                        <circle
                          data-rotate-handle=""
                          cx={0}
                          cy={-hd - fontSizeWorld(22)}
                          r={fontSizeWorld(5)}
                          fill="var(--bg)"
                          stroke="var(--accent)"
                          strokeWidth={1.6}
                          vectorEffect="non-scaling-stroke"
                          style={{ cursor: 'grab' }}
                          onPointerDown={(e) => {
                            e.stopPropagation()
                            dragRef.current = {
                              kind: 'furniture-rotate',
                              itemId: item.id,
                              origItem: item,
                              baseFloor: activeFloor,
                              latestFloor: activeFloor,
                              changed: false
                            }
                          }}
                        />
                      </g>
                    )}
                  </g>
                )
              })}

              {/* Ghost preview when placing furniture */}
              {furnitureGhost && (
                <g
                  transform={`translate(${furnitureGhost.x} ${furnitureGhost.y})`}
                  opacity={0.55}
                  pointerEvents="none"
                >
                  {renderFurniture2DSymbol(furnitureGhost)}
                </g>
              )}

              {/* Live furniture clearance callouts */}
              {furnitureClearances.length > 0 && (
                <g data-clearance-callouts="" pointerEvents="none">
                  {furnitureClearances.map((c) => {
                    const mx = (c.from.x + c.to.x) * 0.5
                    const my = (c.from.y + c.to.y) * 0.5
                    return (
                      <g key={c.side}>
                        <line
                          x1={c.from.x}
                          y1={c.from.y}
                          x2={c.to.x}
                          y2={c.to.y}
                          stroke="var(--accent)"
                          strokeWidth={1.1}
                          strokeDasharray="4 3"
                          vectorEffect="non-scaling-stroke"
                        />
                        <text
                          x={mx}
                          y={my - fontSizeWorld(4)}
                          textAnchor="middle"
                          fontSize={fontSizeWorld(10)}
                          fill="var(--accent)"
                          fontFamily="var(--font-mono, monospace)"
                        >
                          {formatLength(c.distanceMm, displayUnit)}
                        </text>
                      </g>
                    )
                  })}
                </g>
              )}
            </g>
          )}

          {/* Walls & Hosted Openings */}
          <g data-layer="walls">
            {wallRenderList.map((wr) => {
              const isSel = selection?.kind === 'wall' && selection.id === wr.wallId
              const diffItem = diffStatusByKey.get(`wall:${wr.wallId}`)
              const leftHovered = hoveredWallFace?.wallId === wr.wallId && hoveredWallFace.side === 'left'
              const rightHovered = hoveredWallFace?.wallId === wr.wallId && hoveredWallFace.side === 'right'
              const wallOutline = isSel
                ? 'var(--accent)'
                : diffItem?.status === 'added'
                  ? '#22c55e'
                  : diffItem?.status === 'modified'
                    ? '#f59e0b'
                    : 'var(--fg)'
              return (
                <g
                  key={wr.wallId}
                  data-wall-id={wr.wallId}
                  data-hatch-kind={wr.hatchKind}
                  data-diff-status={diffItem?.status !== 'unchanged' ? diffItem?.status : undefined}
                  data-diff-id={diffItem && diffItem.status !== 'unchanged' ? wr.wallId : undefined}
                  onPointerDown={(e) => handleEntityPointerDown(e, { kind: 'wall', id: wr.wallId })}
                >
                  {/* Core solid fill + hatch segments around openings */}
                  {wr.coreSegments.map((seg, i) => (
                    <g key={i}>
                      <polygon
                        points={pointsToSvgAttr(seg)}
                        fill={wr.fillColor}
                        fillOpacity={wr.loadBearing ? 0.85 : 0.65}
                        stroke="none"
                      />
                      <polygon
                        points={pointsToSvgAttr(seg)}
                        fill={`url(#${wr.hatchKind === 'load-bearing' ? lbHatchId : partHatchId})`}
                        stroke={wallOutline}
                        strokeWidth={isSel ? 2.2 : wr.loadBearing ? 1.5 : 1}
                        vectorEffect="non-scaling-stroke"
                      />
                    </g>
                  ))}

                  {/* Left / Right finish strips & hover highlight */}
                  {(layers.wallFinishes || leftHovered) && (
                    <line
                      x1={wr.leftEdge.start.x}
                      y1={wr.leftEdge.start.y}
                      x2={wr.leftEdge.end.x}
                      y2={wr.leftEdge.end.y}
                      stroke={leftHovered ? 'var(--accent)' : wr.leftEdge.color}
                      strokeWidth={leftHovered ? 4 : 2.6}
                      vectorEffect="non-scaling-stroke"
                      pointerEvents="none"
                    />
                  )}
                  {(layers.wallFinishes || rightHovered) && (
                    <line
                      x1={wr.rightEdge.start.x}
                      y1={wr.rightEdge.start.y}
                      x2={wr.rightEdge.end.x}
                      y2={wr.rightEdge.end.y}
                      stroke={rightHovered ? 'var(--accent)' : wr.rightEdge.color}
                      strokeWidth={rightHovered ? 4 : 2.6}
                      vectorEffect="non-scaling-stroke"
                      pointerEvents="none"
                    />
                  )}

                  {/* Hosted openings */}
                  {wr.openings.map((op) => {
                    const opSel = selection?.kind === 'opening' && selection.id === op.openingId
                    const opStroke = opSel ? 'var(--accent)' : op.frameColor
                    return (
                      <g
                        key={op.openingId}
                        data-opening-id={op.openingId}
                        data-opening-kind={op.kind}
                        onPointerDown={(e) => handleEntityPointerDown(e, { kind: 'opening', id: op.openingId })}
                      >
                        <polygon points={op.cutoutPointsAttr} fill="var(--bg)" stroke="none" />
                        {op.frameJambs.map((l, idx) => (
                          <line
                            key={`j${idx}`}
                            x1={l.x1}
                            y1={l.y1}
                            x2={l.x2}
                            y2={l.y2}
                            stroke={opStroke}
                            strokeWidth={1.6}
                            vectorEffect="non-scaling-stroke"
                          />
                        ))}
                        {op.sillLines.map((l, idx) => (
                          <line
                            key={`s${idx}`}
                            x1={l.x1}
                            y1={l.y1}
                            x2={l.x2}
                            y2={l.y2}
                            stroke={opStroke}
                            strokeWidth={1.2}
                            strokeDasharray={l.dashed ? '4 3' : undefined}
                            vectorEffect="non-scaling-stroke"
                          />
                        ))}
                        {op.glassLines.map((l, idx) => (
                          <line
                            key={`g${idx}`}
                            x1={l.x1}
                            y1={l.y1}
                            x2={l.x2}
                            y2={l.y2}
                            stroke="#60a5fa"
                            strokeWidth={1.3}
                            vectorEffect="non-scaling-stroke"
                          />
                        ))}
                        {op.tracks.map((l, idx) => (
                          <line
                            key={`t${idx}`}
                            x1={l.x1}
                            y1={l.y1}
                            x2={l.x2}
                            y2={l.y2}
                            stroke={opStroke}
                            strokeWidth={l.dashed ? 1 : 2.2}
                            strokeDasharray={l.dashed ? '5 3' : undefined}
                            vectorEffect="non-scaling-stroke"
                          />
                        ))}
                        {op.swingArcs.map((d, idx) => (
                          <path
                            key={`a${idx}`}
                            data-opening-arc={op.openingId}
                            d={d}
                            fill="none"
                            stroke={opStroke}
                            strokeOpacity={0.7}
                            strokeWidth={1}
                            strokeDasharray="4 3"
                            vectorEffect="non-scaling-stroke"
                          />
                        ))}
                        {op.doorLeaves.map((l, idx) => (
                          <line
                            key={`d${idx}`}
                            x1={l.x1}
                            y1={l.y1}
                            x2={l.x2}
                            y2={l.y2}
                            stroke={opStroke}
                            strokeWidth={2.4}
                            strokeLinecap="round"
                            vectorEffect="non-scaling-stroke"
                          />
                        ))}
                      </g>
                    )
                  })}

                  {/* Interior-face dimension lines */}
                  {layers.dimensions &&
                    wr.dimensions.map((dim) => (
                      <g key={`${dim.wallId}-${dim.side}`} data-dimension-wall={dim.wallId} pointerEvents="none">
                        <line
                          x1={dim.dimStart.x}
                          y1={dim.dimStart.y}
                          x2={dim.dimEnd.x}
                          y2={dim.dimEnd.y}
                          stroke="var(--muted)"
                          strokeOpacity={0.7}
                          strokeWidth={0.9}
                          vectorEffect="non-scaling-stroke"
                        />
                        <text
                          x={dim.labelPos.x}
                          y={dim.labelPos.y}
                          textAnchor="middle"
                          dominantBaseline="central"
                          fontSize={fontSizeWorld(10)}
                          fill="var(--muted)"
                          fontFamily="var(--font-mono, monospace)"
                          transform={`rotate(${dim.angleDeg} ${dim.labelPos.x} ${dim.labelPos.y})`}
                        >
                          {formatLength(dim.lengthMm, displayUnit)}
                        </text>
                      </g>
                    ))}
                </g>
              )
            })}

            {/* Wall endpoint drag handles for selected wall */}
            {selection?.kind === 'wall' && !isReadOnly && activeTool === 'select' && (() => {
              const wall = activeFloor.walls.find((w) => w.id === selection.id)
              if (!wall) return null
              return (
                <g>
                  {(['start', 'end'] as const).map((end) => {
                    const pt = wall[end]
                    return (
                      <circle
                        key={end}
                        data-wall-handle={`${wall.id}-${end}`}
                        cx={pt.x}
                        cy={pt.y}
                        r={fontSizeWorld(5.5)}
                        fill="var(--bg)"
                        stroke="var(--accent)"
                        strokeWidth={2}
                        vectorEffect="non-scaling-stroke"
                        style={{ cursor: 'grab' }}
                        onPointerDown={(e) => {
                          e.stopPropagation()
                          dragRef.current = {
                            kind: 'wall-endpoint',
                            wallId: wall.id,
                            end,
                            origPoint: { x: pt.x, y: pt.y },
                            baseFloor: activeFloor,
                            latestFloor: activeFloor,
                            changed: false
                          }
                        }}
                      />
                    )
                  })}
                </g>
              )
            })()}
          </g>

          {/* Utility Runs (filtered by layer visibility) */}
          <g data-layer="utility-runs">
            {activeFloor.utilityRuns
              .filter((r) => layers[r.system])
              .map((run) => {
                const isSel = selection?.kind === 'utility-run' && selection.id === run.id
                const diffItem = diffStatusByKey.get(`utility-run:${run.id}`)
                const spec = UTILITY_RUN_SPECS[run.kind]
                const stroke = isSel
                  ? 'var(--accent)'
                  : diffItem?.status === 'added'
                    ? '#22c55e'
                    : diffItem?.status === 'modified'
                      ? '#f59e0b'
                      : spec.color
                const dashed = run.mounting === 'in-ceiling' || run.mounting === 'under-floor'
                return (
                  <g
                    key={run.id}
                    data-utility-run-id={run.id}
                    data-diff-status={diffItem?.status !== 'unchanged' ? diffItem?.status : undefined}
                    data-diff-id={diffItem && diffItem.status !== 'unchanged' ? run.id : undefined}
                    onPointerDown={(e) => handleEntityPointerDown(e, { kind: 'utility-run', id: run.id })}
                  >
                    <polyline
                      points={pointsToSvgAttr(run.points)}
                      fill="none"
                      stroke={stroke}
                      strokeWidth={isSel ? 3.2 : 2.1}
                      strokeDasharray={dashed ? '6 4' : undefined}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  </g>
                )
              })}
          </g>

          {/* Utility Points (filtered by layer visibility) */}
          <g data-layer="utility-points">
            {activeFloor.utilityPoints
              .filter((p) => layers[p.system])
              .map((pt) => {
                const isSel = selection?.kind === 'utility-point' && selection.id === pt.id
                const diffItem = diffStatusByKey.get(`utility-point:${pt.id}`)
                return (
                  <g
                    key={pt.id}
                    data-utility-point-id={pt.id}
                    data-diff-status={diffItem?.status !== 'unchanged' ? diffItem?.status : undefined}
                    data-diff-id={diffItem && diffItem.status !== 'unchanged' ? pt.id : undefined}
                    transform={`translate(${pt.x} ${pt.y})`}
                    style={{ cursor: activeTool === 'select' && !isReadOnly ? 'move' : 'pointer' }}
                    onPointerDown={(e) => handleEntityPointerDown(e, { kind: 'utility-point', id: pt.id })}
                  >
                    {renderUtilityPointGlyph(pt, view.scale, isSel)}
                    {diffItem && (diffItem.status === 'added' || diffItem.status === 'modified') && (
                      <circle
                        cx={0}
                        cy={0}
                        r={fontSizeWorld(11)}
                        fill="none"
                        stroke={diffItem.status === 'added' ? '#22c55e' : '#f59e0b'}
                        strokeWidth={1.8}
                        strokeDasharray="4 2"
                        vectorEffect="non-scaling-stroke"
                        pointerEvents="none"
                      />
                    )}
                  </g>
                )
              })}
          </g>

          {/* Annotations */}
          {layers.annotations && (
            <g data-layer="annotations">{activeFloor.annotations.map(renderAnnotation)}</g>
          )}

          {/* As-Built Diff Removed/Demolished Layer */}
          {layers.diff && (removedDiffItems.length > 0 || partialDemolitionSpans.length > 0) && (
            <g data-layer="diff-removed" pointerEvents="none">
              {removedDiffItems.map((item, idx) => renderRemovedDiffItem(item, idx))}
              {partialDemolitionSpans.map(({ item, poly, spanIdx }) => (
                <g
                  key={`pdem-${item.id}-${spanIdx}`}
                  data-diff-status="removed"
                  data-diff-entity="wall"
                  data-diff-id={item.id}
                >
                  <polygon
                    points={pointsToSvgAttr(poly)}
                    fill="rgba(239, 68, 68, 0.22)"
                    stroke="#ef4444"
                    strokeWidth={2}
                    strokeDasharray="6 4"
                    vectorEffect="non-scaling-stroke"
                  />
                </g>
              ))}
            </g>
          )}

          {/* Live Drafting Previews */}
          {wallPreview && (
            <g pointerEvents="none" data-wall-preview="">
              <polygon
                points={pointsToSvgAttr(wallPreview.poly)}
                fill="var(--accent)"
                fillOpacity={0.22}
                stroke="var(--accent)"
                strokeWidth={1.5}
                strokeDasharray="5 3"
                vectorEffect="non-scaling-stroke"
              />
              <text
                x={wallPreview.mid.x}
                y={wallPreview.mid.y - fontSizeWorld(10)}
                textAnchor="middle"
                fontSize={fontSizeWorld(11)}
                fill="var(--accent)"
                fontFamily="var(--font-mono, monospace)"
              >
                {formatLength(wallPreview.len, displayUnit)} · {wallPreview.angleDeg}°
                {snapInfo.isInteriorWallHit ? ' · Split T-junction' : ''}
              </text>
            </g>
          )}

          {openingPreview && (
            <polygon
              points={pointsToSvgAttr(openingPreview)}
              fill="var(--accent)"
              fillOpacity={0.28}
              stroke="var(--accent)"
              strokeWidth={1.8}
              vectorEffect="non-scaling-stroke"
              pointerEvents="none"
            />
          )}

          {roomChain.length > 0 && (
            <polyline
              points={pointsToSvgAttr(cursorWorld ? [...roomChain, cursorWorld] : roomChain)}
              fill="var(--accent)"
              fillOpacity={0.08}
              stroke="var(--accent)"
              strokeWidth={1.6}
              strokeDasharray="5 3"
              vectorEffect="non-scaling-stroke"
              pointerEvents="none"
            />
          )}

          {runChain.length > 0 && (() => {
            const pts = cursorWorld ? [...runChain, cursorWorld] : runChain
            let totalMm = 0
            for (let i = 0; i < pts.length - 1; i++) {
              totalMm += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y)
            }
            const spec = UTILITY_RUN_SPECS[activeUtilityRunKind]
            return (
              <g pointerEvents="none" data-utility-run-preview="">
                <polyline
                  points={pointsToSvgAttr(pts)}
                  fill="none"
                  stroke={spec.color}
                  strokeWidth={2.2}
                  strokeDasharray="6 4"
                  vectorEffect="non-scaling-stroke"
                />
                {cursorWorld && (
                  <text
                    x={cursorWorld.x}
                    y={cursorWorld.y - fontSizeWorld(10)}
                    textAnchor="middle"
                    fontSize={fontSizeWorld(11)}
                    fill={spec.color}
                    fontFamily="var(--font-mono, monospace)"
                  >
                    {formatLength(totalMm, displayUnit)}
                  </text>
                )}
              </g>
            )
          })()}

          {/* Measure Tool Overlay */}
          {measurePts && measurePts.p2 && (() => {
            const dx = measurePts.p2.x - measurePts.p1.x
            const dy = measurePts.p2.y - measurePts.p1.y
            const dist = Math.hypot(dx, dy)
            const angleDeg = Math.round((Math.atan2(dy, dx) * 180) / Math.PI)
            const mx = (measurePts.p1.x + measurePts.p2.x) * 0.5
            const my = (measurePts.p1.y + measurePts.p2.y) * 0.5
            return (
              <g data-measure-overlay="" pointerEvents="none">
                <line
                  x1={measurePts.p1.x}
                  y1={measurePts.p1.y}
                  x2={measurePts.p2.x}
                  y2={measurePts.p2.y}
                  stroke="var(--accent)"
                  strokeWidth={1.6}
                  strokeDasharray="5 3"
                  vectorEffect="non-scaling-stroke"
                />
                <circle cx={measurePts.p1.x} cy={measurePts.p1.y} r={fontSizeWorld(3.5)} fill="var(--accent)" />
                <circle cx={measurePts.p2.x} cy={measurePts.p2.y} r={fontSizeWorld(3.5)} fill="var(--accent)" />
                <text
                  x={mx}
                  y={my - fontSizeWorld(10)}
                  textAnchor="middle"
                  fontSize={fontSizeWorld(11)}
                  fill="var(--accent)"
                  fontFamily="var(--font-mono, monospace)"
                >
                  {`${formatLength(dist, displayUnit)} (ΔX ${formatLength(Math.abs(dx), displayUnit)}, ΔY ${formatLength(Math.abs(dy), displayUnit)}, ${angleDeg}°)`}
                </text>
              </g>
            )
          })()}

          {/* Snap indicator */}
          {cursorWorld && (snapInfo.kind === 'endpoint' || snapInfo.kind === 'wall') && !calibrationMode && (
            <circle
              cx={snapInfo.point.x}
              cy={snapInfo.point.y}
              r={fontSizeWorld(5)}
              fill="none"
              stroke={snapInfo.kind === 'endpoint' ? '#22c55e' : 'var(--accent)'}
              strokeWidth={1.8}
              vectorEffect="non-scaling-stroke"
              pointerEvents="none"
            />
          )}

          {/* Calibration marker */}
          {calibrationMode && calibrationP1 && (
            <g pointerEvents="none" data-calibration-overlay="">
              <circle
                cx={calibrationP1.world.x}
                cy={calibrationP1.world.y}
                r={fontSizeWorld(5.5)}
                fill="none"
                stroke="#06b6d4"
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
              />
              {cursorWorld && (
                <line
                  x1={calibrationP1.world.x}
                  y1={calibrationP1.world.y}
                  x2={cursorWorld.x}
                  y2={cursorWorld.y}
                  stroke="#06b6d4"
                  strokeWidth={1.8}
                  strokeDasharray="6 4"
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </g>
          )}
        </g>
      </svg>

      {/* Bottom-left coordinate & tool HUD */}
      <div
        style={{
          position: 'absolute',
          left: 10,
          bottom: 10,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '4px 10px',
          borderRadius: 'var(--pf-radius-pill, 999px)',
          background: 'var(--pill-bg, var(--card))',
          border: '1px solid var(--pill-border, var(--border))',
          fontSize: '0.72rem',
          fontFamily: 'var(--font-mono, monospace)',
          color: 'var(--muted)',
          pointerEvents: 'none'
        }}
      >
        <span>
          {calibrationMode
            ? calibrationP1
              ? 'Click second calibration point'
              : 'Click first calibration point'
            : activeTool === 'wall' && wallChainStart
              ? 'Click next corner · Dbl-click/Enter to stop'
              : activeTool === 'utility-run' && runChain.length > 0
                ? 'Click next vertex · Dbl-click/Enter to finish'
                : activeTool}
        </span>
        {shiftHeld && <span style={{ color: 'var(--accent)' }}>45°/90°</span>}
        {cursorWorld && (
          <span>
            {formatLength(cursorWorld.x, displayUnit)}, {formatLength(cursorWorld.y, displayUnit)}
          </span>
        )}
      </div>

      {/* Bottom-right floating Zoom Pill */}
      <div
        style={{
          position: 'absolute',
          right: 10,
          bottom: 10,
          display: 'flex',
          alignItems: 'center',
          gap: 2,
          padding: 2,
          borderRadius: 'var(--pf-radius-pill, 999px)',
          background: 'var(--pill-bg, var(--card))',
          border: '1px solid var(--pill-border, var(--border))',
          boxShadow: 'var(--pill-shadow, none)'
        }}
      >
        <button
          type="button"
          aria-label="Zoom out"
          onClick={() => zoomBy(0.8)}
          style={{
            height: 24,
            minWidth: 24,
            padding: '0 6px',
            borderRadius: 'var(--pf-radius-pill, 999px)',
            border: '1px solid transparent',
            background: 'transparent',
            color: 'var(--fg)',
            fontSize: '0.78rem',
            cursor: 'pointer'
          }}
        >
          −
        </button>
        <span
          style={{
            minWidth: 42,
            textAlign: 'center',
            fontSize: '0.72rem',
            fontFamily: 'var(--font-mono, monospace)',
            color: 'var(--muted)'
          }}
        >
          {Math.round(view.scale * 1000)}%
        </span>
        <button
          type="button"
          aria-label="Zoom in"
          onClick={() => zoomBy(1.25)}
          style={{
            height: 24,
            minWidth: 24,
            padding: '0 6px',
            borderRadius: 'var(--pf-radius-pill, 999px)',
            border: '1px solid transparent',
            background: 'transparent',
            color: 'var(--fg)',
            fontSize: '0.78rem',
            cursor: 'pointer'
          }}
        >
          +
        </button>
        <button
          type="button"
          aria-label="Fit to view"
          onClick={handleFitView}
          style={{
            height: 24,
            padding: '0 8px',
            borderRadius: 'var(--pf-radius-pill, 999px)',
            border: '1px solid var(--border)',
            background: 'var(--control-bg, transparent)',
            backgroundClip: 'padding-box',
            color: 'var(--fg)',
            fontSize: '0.72rem',
            fontWeight: 500,
            cursor: 'pointer'
          }}
        >
          Fit
        </button>
      </div>
    </div>
  )
}
