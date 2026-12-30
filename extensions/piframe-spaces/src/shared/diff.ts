/**
 * Lineage-aware As-Built vs Scenario diff engine.
 * Resolves `splitFromWallId` colinear coverage so finish-only wall splits
 * are never misreported as load-bearing demolition.
 * Zero Node, DOM, or Three.js dependencies.
 */

import { wallLengthMm, wallTangentAndNormals } from './geometry'
import type {
  Annotation,
  DiffEntityKind,
  DiffItem,
  DiffStatus,
  Floor,
  FloorDiff,
  FurnitureItem,
  Opening,
  Room,
  ScenarioDiff,
  ScenarioDocument,
  SurfaceFinish,
  UtilityPoint,
  UtilityRun,
  Wall,
  WallSpan
} from './types'
import { roundMm } from './units'

const TOLERANCE_MM = 2

function finishesEqual(a: SurfaceFinish, b: SurfaceFinish): boolean {
  return (
    a.material === b.material &&
    a.color.trim().toLowerCase() === b.color.trim().toLowerCase() &&
    (a.notes ?? '') === (b.notes ?? '')
  )
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(',')}]`
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).filter((k) => record[k] !== undefined).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(record[k])}`).join(',')}}`
}

function fieldChanges<T extends object>(before: T, after: T, labels: Record<string, string>): string[] {
  const b = before as Record<string, unknown>
  const a = after as Record<string, unknown>
  const keys = new Set([...Object.keys(b), ...Object.keys(a)])
  const changes: string[] = []
  for (const key of keys) {
    if (key === 'id') continue
    if (stableJson(b[key]) !== stableJson(a[key])) {
      changes.push(labels[key] ?? `Changed ${key}`)
    }
  }
  return changes
}

function projectColinearInterval(parent: Wall, child: Wall): { startMm: number; endMm: number; reversed: boolean } | null {
  const frame = wallTangentAndNormals(parent)
  if (frame.lengthMm < 1e-6) return null

  const dStartX = child.start.x - parent.start.x
  const dStartY = child.start.y - parent.start.y
  const dEndX = child.end.x - parent.start.x
  const dEndY = child.end.y - parent.start.y

  const perpStart = Math.abs(dStartX * frame.leftNx + dStartY * frame.leftNy)
  const perpEnd = Math.abs(dEndX * frame.leftNx + dEndY * frame.leftNy)
  if (perpStart > TOLERANCE_MM || perpEnd > TOLERANCE_MM) return null

  const s0 = dStartX * frame.tx + dStartY * frame.ty
  const s1 = dEndX * frame.tx + dEndY * frame.ty
  const lo = Math.max(0, Math.min(frame.lengthMm, Math.min(s0, s1)))
  const hi = Math.max(0, Math.min(frame.lengthMm, Math.max(s0, s1)))
  if (hi - lo <= 1e-3) return null

  return { startMm: lo, endMm: hi, reversed: s1 < s0 }
}

function computeUncoveredSpans(parentLen: number, intervals: WallSpan[]): WallSpan[] {
  if (parentLen <= TOLERANCE_MM) return []
  if (intervals.length === 0) {
    return [{ startMm: 0, endMm: roundMm(parentLen) }]
  }

  const sorted = [...intervals].sort((a, b) => a.startMm - b.startMm || a.endMm - b.endMm)
  const merged: WallSpan[] = [{ ...sorted[0] }]
  for (let i = 1; i < sorted.length; i++) {
    const curr = sorted[i]
    const prev = merged[merged.length - 1]
    if (curr.startMm <= prev.endMm + TOLERANCE_MM) {
      prev.endMm = Math.max(prev.endMm, curr.endMm)
    } else {
      merged.push({ ...curr })
    }
  }

  const gaps: WallSpan[] = []
  if (merged[0].startMm > TOLERANCE_MM) {
    gaps.push({ startMm: 0, endMm: roundMm(merged[0].startMm) })
  }
  for (let i = 0; i < merged.length - 1; i++) {
    const gapStart = merged[i].endMm
    const gapEnd = merged[i + 1].startMm
    if (gapEnd - gapStart > TOLERANCE_MM) {
      gaps.push({ startMm: roundMm(gapStart), endMm: roundMm(gapEnd) })
    }
  }
  const lastEnd = merged[merged.length - 1].endMm
  if (parentLen - lastEnd > TOLERANCE_MM) {
    gaps.push({ startMm: roundMm(lastEnd), endMm: roundMm(parentLen) })
  }
  return gaps
}

function sameWallCore(
  parent: Wall,
  child: Wall,
  baseCeilingHeightMm: number,
  nextCeilingHeightMm: number
): boolean {
  const parentHeight = parent.heightMm ?? baseCeilingHeightMm
  const childHeight = child.heightMm ?? nextCeilingHeightMm
  return (
    Math.abs(child.thicknessMm - parent.thicknessMm) <= TOLERANCE_MM &&
    childHeight === parentHeight &&
    (child.baseElevationMm ?? 0) === (parent.baseElevationMm ?? 0) &&
    child.core.material === parent.core.material &&
    child.core.loadBearing === parent.core.loadBearing &&
    Boolean(child.core.fireRated) === Boolean(parent.core.fireRated)
  )
}

function describeWallChanges(
  parent: Wall,
  child: Wall,
  reversed: boolean,
  baseCeilingHeightMm: number,
  nextCeilingHeightMm: number
): string[] {
  const changes: string[] = []
  if (Math.abs(child.thicknessMm - parent.thicknessMm) > TOLERANCE_MM) {
    changes.push(`Thickness ${parent.thicknessMm} mm -> ${child.thicknessMm} mm`)
  }
  if ((child.heightMm ?? nextCeilingHeightMm) !== (parent.heightMm ?? baseCeilingHeightMm)) {
    changes.push('Wall height changed')
  }
  if ((child.baseElevationMm ?? 0) !== (parent.baseElevationMm ?? 0)) {
    changes.push('Base elevation changed')
  }
  if (child.core.material !== parent.core.material) {
    changes.push(`Core ${parent.core.material} -> ${child.core.material}`)
  }
  if (child.core.loadBearing !== parent.core.loadBearing) {
    changes.push(child.core.loadBearing ? 'Marked load-bearing' : 'Removed load-bearing flag')
  }
  if (Boolean(child.core.fireRated) !== Boolean(parent.core.fireRated)) {
    changes.push('Fire rating changed')
  }
  if ((child.core.notes ?? '') !== (parent.core.notes ?? '')) {
    changes.push('Core notes changed')
  }

  const leftMatch = reversed
    ? finishesEqual(parent.leftFinish, child.rightFinish)
    : finishesEqual(parent.leftFinish, child.leftFinish)
  const rightMatch = reversed
    ? finishesEqual(parent.rightFinish, child.leftFinish)
    : finishesEqual(parent.rightFinish, child.rightFinish)

  if (!leftMatch) changes.push('Left finish changed')
  if (!rightMatch) changes.push('Right finish changed')
  if ((child.notes ?? '') !== (parent.notes ?? '')) changes.push('Notes changed')

  return changes
}

function diffWalls(
  floorId: string,
  asBuiltWalls: Wall[],
  scenarioWalls: Wall[],
  baseCeilingHeightMm: number,
  nextCeilingHeightMm: number
): { items: DiffItem[]; alerts: DiffItem[] } {
  const items: DiffItem[] = []
  const alerts: DiffItem[] = []

  const asBuiltById = new Map(asBuiltWalls.map((w) => [w.id, w]))
  const childrenByParent = new Map<string, Wall[]>()
  const addedWalls: Wall[] = []

  for (const wall of scenarioWalls) {
    const parentId = asBuiltById.has(wall.id) ? wall.id : (wall.splitFromWallId ?? wall.id)
    if (asBuiltById.has(parentId)) {
      let group = childrenByParent.get(parentId)
      if (!group) {
        group = []
        childrenByParent.set(parentId, group)
      }
      group.push(wall)
    } else {
      addedWalls.push(wall)
    }
  }

  for (const parent of asBuiltWalls) {
    const parentLen = wallLengthMm(parent)
    const children = childrenByParent.get(parent.id) ?? []

    if (children.length === 0) {
      const item: DiffItem = {
        entityKind: 'wall',
        id: parent.id,
        floorId,
        status: 'removed',
        summary: parent.core.loadBearing
          ? `Removed load-bearing wall (${roundMm(parentLen)} mm)`
          : `Removed wall (${roundMm(parentLen)} mm)`,
        loadBearing: parent.core.loadBearing,
        asBuiltWallId: parent.id,
        removedSpans: [{ startMm: 0, endMm: roundMm(parentLen) }]
      }
      items.push(item)
      if (parent.core.loadBearing) alerts.push(item)
      continue
    }

    const isDirectMatch = children.length === 1 && children[0].id === parent.id
    const intactIntervals: WallSpan[] = []
    const changeSet = new Set<string>()
    let hasOffAxisChild = false

    for (const child of children) {
      const proj = projectColinearInterval(parent, child)
      if (!proj) {
        hasOffAxisChild = true
        changeSet.add(`Non-colinear segment ${child.id}`)
        continue
      }
      const coreIntact = sameWallCore(parent, child, baseCeilingHeightMm, nextCeilingHeightMm)
      if (coreIntact) {
        intactIntervals.push({ startMm: proj.startMm, endMm: proj.endMm })
      }
      for (const ch of describeWallChanges(
        parent,
        child,
        proj.reversed,
        baseCeilingHeightMm,
        nextCeilingHeightMm
      )) {
        changeSet.add(ch)
      }
    }

    const removedSpans = computeUncoveredSpans(parentLen, intactIntervals)
    const coveredMm = Math.max(0, parentLen - removedSpans.reduce((s, sp) => s + (sp.endMm - sp.startMm), 0))

    if (removedSpans.length > 0) {
      const uncoveredTotal = removedSpans.reduce((s, sp) => s + (sp.endMm - sp.startMm), 0)
      const isFullRemoval = coveredMm <= TOLERANCE_MM && !isDirectMatch && !hasOffAxisChild
      const status: DiffStatus = isFullRemoval ? 'removed' : 'modified'
      const summary = parent.core.loadBearing
        ? isFullRemoval
          ? `Removed load-bearing wall (${roundMm(parentLen)} mm)`
          : `Partial demolition of load-bearing wall (${roundMm(uncoveredTotal)} mm uncovered)`
        : isFullRemoval
          ? `Removed wall (${roundMm(parentLen)} mm)`
          : `Modified wall (${roundMm(uncoveredTotal)} mm uncovered)`

      const item: DiffItem = {
        entityKind: 'wall',
        id: parent.id,
        floorId,
        status,
        summary,
        changes: Array.from(changeSet),
        loadBearing: parent.core.loadBearing,
        asBuiltWallId: parent.id,
        removedSpans
      }
      items.push(item)
      if (parent.core.loadBearing) alerts.push(item)
      continue
    }

    if (!isDirectMatch) {
      const changes = [`Split into ${children.length} segments`, ...changeSet]
      items.push({
        entityKind: 'wall',
        id: parent.id,
        floorId,
        status: 'modified',
        summary: `Split wall into ${children.length} segments (100% span retained)`,
        changes,
        loadBearing: parent.core.loadBearing,
        asBuiltWallId: parent.id,
        removedSpans: []
      })
      continue
    }

    const changes = Array.from(changeSet)
    if (changes.length > 0) {
      items.push({
        entityKind: 'wall',
        id: parent.id,
        floorId,
        status: 'modified',
        summary: `Modified wall: ${changes.join(', ')}`,
        changes,
        loadBearing: parent.core.loadBearing,
        asBuiltWallId: parent.id,
        removedSpans: []
      })
    } else {
      items.push({
        entityKind: 'wall',
        id: parent.id,
        floorId,
        status: 'unchanged',
        summary: 'Unchanged wall',
        loadBearing: parent.core.loadBearing,
        asBuiltWallId: parent.id
      })
    }
  }

  for (const wall of addedWalls) {
    items.push({
      entityKind: 'wall',
      id: wall.id,
      floorId,
      status: 'added',
      summary: wall.core.loadBearing
        ? `Added load-bearing wall (${roundMm(wallLengthMm(wall))} mm)`
        : `Added wall (${roundMm(wallLengthMm(wall))} mm)`,
      loadBearing: wall.core.loadBearing
    })
  }

  return { items, alerts }
}

function diffById<T extends { id: string }>(
  floorId: string,
  entityKind: DiffEntityKind,
  label: string,
  beforeList: T[],
  afterList: T[],
  fieldLabels: Record<string, string>
): DiffItem[] {
  const beforeMap = new Map(beforeList.map((item) => [item.id, item]))
  const afterMap = new Map(afterList.map((item) => [item.id, item]))
  const items: DiffItem[] = []

  for (const [id, before] of beforeMap) {
    const after = afterMap.get(id)
    if (!after) {
      items.push({
        entityKind,
        id,
        floorId,
        status: 'removed',
        summary: `Removed ${label}`
      })
      continue
    }
    const changes = fieldChanges(before, after, fieldLabels)
    if (changes.length > 0) {
      items.push({
        entityKind,
        id,
        floorId,
        status: 'modified',
        summary: `Modified ${label}: ${changes.join(', ')}`,
        changes
      })
    } else {
      items.push({
        entityKind,
        id,
        floorId,
        status: 'unchanged',
        summary: `Unchanged ${label}`
      })
    }
  }

  for (const id of afterMap.keys()) {
    if (!beforeMap.has(id)) {
      items.push({
        entityKind,
        id,
        floorId,
        status: 'added',
        summary: `Added ${label}`
      })
    }
  }

  return items
}

function floorMetadataChanged(a: Floor, b: Floor): boolean {
  return (
    a.name !== b.name ||
    a.levelIndex !== b.levelIndex ||
    a.elevationMm !== b.elevationMm ||
    a.ceilingHeightMm !== b.ceilingHeightMm ||
    a.slabThicknessMm !== b.slabThicknessMm ||
    stableJson(a.traceUnderlay) !== stableJson(b.traceUnderlay)
  )
}

function diffFloorPair(asBuiltFloor: Floor | undefined, scenarioFloor: Floor | undefined): FloorDiff {
  if (!asBuiltFloor && scenarioFloor) {
    const items: DiffItem[] = [
      ...scenarioFloor.walls.map((w): DiffItem => ({
        entityKind: 'wall',
        id: w.id,
        floorId: scenarioFloor.id,
        status: 'added',
        summary: `Added wall (${roundMm(wallLengthMm(w))} mm)`,
        loadBearing: w.core.loadBearing
      })),
      ...scenarioFloor.openings.map((o): DiffItem => ({ entityKind: 'opening', id: o.id, floorId: scenarioFloor.id, status: 'added', summary: `Added ${o.kind}` })),
      ...scenarioFloor.rooms.map((r): DiffItem => ({ entityKind: 'room', id: r.id, floorId: scenarioFloor.id, status: 'added', summary: `Added room "${r.name}"` })),
      ...scenarioFloor.utilityPoints.map((u): DiffItem => ({ entityKind: 'utility-point', id: u.id, floorId: scenarioFloor.id, status: 'added', summary: `Added ${u.kind}` })),
      ...scenarioFloor.utilityRuns.map((u): DiffItem => ({ entityKind: 'utility-run', id: u.id, floorId: scenarioFloor.id, status: 'added', summary: `Added ${u.kind}` })),
      ...scenarioFloor.furniture.map((f): DiffItem => ({ entityKind: 'furniture', id: f.id, floorId: scenarioFloor.id, status: 'added', summary: `Added "${f.name}"` })),
      ...scenarioFloor.annotations.map((a): DiffItem => ({ entityKind: 'annotation', id: a.id, floorId: scenarioFloor.id, status: 'added', summary: `Added ${a.kind}` }))
    ]
    return {
      floorId: scenarioFloor.id,
      floorName: scenarioFloor.name,
      status: 'added',
      items,
      loadBearingAlert: false
    }
  }

  if (asBuiltFloor && !scenarioFloor) {
    const wallItems: DiffItem[] = asBuiltFloor.walls.map((w) => ({
      entityKind: 'wall',
      id: w.id,
      floorId: asBuiltFloor.id,
      status: 'removed',
      summary: w.core.loadBearing
        ? `Removed load-bearing wall (${roundMm(wallLengthMm(w))} mm)`
        : `Removed wall (${roundMm(wallLengthMm(w))} mm)`,
      loadBearing: w.core.loadBearing,
      asBuiltWallId: w.id,
      removedSpans: [{ startMm: 0, endMm: roundMm(wallLengthMm(w)) }]
    }))
    const items: DiffItem[] = [
      ...wallItems,
      ...asBuiltFloor.openings.map((o): DiffItem => ({ entityKind: 'opening', id: o.id, floorId: asBuiltFloor.id, status: 'removed', summary: `Removed ${o.kind}` })),
      ...asBuiltFloor.rooms.map((r): DiffItem => ({ entityKind: 'room', id: r.id, floorId: asBuiltFloor.id, status: 'removed', summary: `Removed room "${r.name}"` })),
      ...asBuiltFloor.utilityPoints.map((u): DiffItem => ({ entityKind: 'utility-point', id: u.id, floorId: asBuiltFloor.id, status: 'removed', summary: `Removed ${u.kind}` })),
      ...asBuiltFloor.utilityRuns.map((u): DiffItem => ({ entityKind: 'utility-run', id: u.id, floorId: asBuiltFloor.id, status: 'removed', summary: `Removed ${u.kind}` })),
      ...asBuiltFloor.furniture.map((f): DiffItem => ({ entityKind: 'furniture', id: f.id, floorId: asBuiltFloor.id, status: 'removed', summary: `Removed "${f.name}"` })),
      ...asBuiltFloor.annotations.map((a): DiffItem => ({ entityKind: 'annotation', id: a.id, floorId: asBuiltFloor.id, status: 'removed', summary: `Removed ${a.kind}` }))
    ]
    return {
      floorId: asBuiltFloor.id,
      floorName: asBuiltFloor.name,
      status: 'removed',
      items,
      loadBearingAlert: wallItems.some((item) => item.loadBearing)
    }
  }

  const base = asBuiltFloor!
  const next = scenarioFloor!
  const floorId = next.id
  const wallDiff = diffWalls(floorId, base.walls, next.walls, base.ceilingHeightMm, next.ceilingHeightMm)

  const items: DiffItem[] = [
    ...wallDiff.items,
    ...diffById<Opening>(floorId, 'opening', 'opening', base.openings, next.openings, {
      wallId: 'Host wall changed',
      offsetMm: 'Offset changed',
      widthMm: 'Width changed',
      heightMm: 'Height changed',
      sillHeightMm: 'Sill height changed',
      kind: 'Kind changed'
    }),
    ...diffById<Room>(floorId, 'room', 'room', base.rooms, next.rooms, {
      name: 'Name changed',
      category: 'Category changed',
      polygon: 'Polygon changed',
      floorFinish: 'Floor finish changed',
      ceilingFinish: 'Ceiling finish changed',
      ceilingHeightMm: 'Ceiling height changed'
    }),
    ...diffById<UtilityPoint>(floorId, 'utility-point', 'utility point', base.utilityPoints, next.utilityPoints, {
      x: 'Position X changed',
      y: 'Position Y changed',
      elevationMm: 'Elevation changed',
      kind: 'Kind changed',
      system: 'System changed'
    }),
    ...diffById<UtilityRun>(floorId, 'utility-run', 'utility run', base.utilityRuns, next.utilityRuns, {
      points: 'Path changed',
      kind: 'Kind changed',
      system: 'System changed',
      mounting: 'Mounting changed',
      diameterMm: 'Diameter changed'
    }),
    ...diffById<FurnitureItem>(floorId, 'furniture', 'furniture', base.furniture, next.furniture, {
      name: 'Name changed',
      x: 'Position X changed',
      y: 'Position Y changed',
      elevationMm: 'Elevation changed',
      rotationDeg: 'Rotation changed',
      widthMm: 'Width changed',
      depthMm: 'Depth changed',
      heightMm: 'Height changed',
      material: 'Material changed',
      color: 'Color changed'
    }),
    ...diffById<Annotation>(floorId, 'annotation', 'annotation', base.annotations, next.annotations, {
      text: 'Text changed',
      x: 'Position X changed',
      y: 'Position Y changed'
    })
  ]

  const hasChanges = floorMetadataChanged(base, next) || items.some((i) => i.status !== 'unchanged')
  return {
    floorId,
    floorName: next.name,
    status: hasChanges ? 'modified' : 'unchanged',
    items,
    loadBearingAlert: wallDiff.alerts.length > 0
  }
}

export function computeScenarioDiff(asBuilt: ScenarioDocument, scenario: ScenarioDocument): ScenarioDiff {
  const asBuiltFloors = new Map(asBuilt.floors.map((f) => [f.id, f]))
  const scenarioFloors = new Map(scenario.floors.map((f) => [f.id, f]))

  const orderedIds: string[] = []
  for (const f of asBuilt.floors) orderedIds.push(f.id)
  for (const f of scenario.floors) {
    if (!asBuiltFloors.has(f.id)) orderedIds.push(f.id)
  }

  const floors: FloorDiff[] = []
  const loadBearingAlerts: DiffItem[] = []
  const counts = { added: 0, removed: 0, modified: 0, unchanged: 0 }

  for (const floorId of orderedIds) {
    const floorDiff = diffFloorPair(asBuiltFloors.get(floorId), scenarioFloors.get(floorId))
    floors.push(floorDiff)
    for (const item of floorDiff.items) {
      counts[item.status] += 1
      if (item.entityKind === 'wall' && item.loadBearing) {
        const isAlert =
          floorDiff.status === 'removed' ||
          item.status === 'removed' ||
          (item.removedSpans !== undefined && item.removedSpans.length > 0)
        if (isAlert) {
          loadBearingAlerts.push(item)
        }
      }
    }
  }

  return {
    spaceId: scenario.spaceId,
    asBuiltScenarioId: asBuilt.id,
    scenarioId: scenario.id,
    loadBearingAlert: loadBearingAlerts.length > 0,
    loadBearingAlerts,
    floors,
    counts
  }
}
