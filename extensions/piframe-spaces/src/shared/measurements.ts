/**
 * Net room, wall finish, wall core, and 3D utility quantity takeoff engine.
 * Zero Node, DOM, or Three.js dependencies.
 */

import {
  computeWallMiterPolygons,
  polygonAreaSqMm,
  polygonPerimeterMm,
  wallLengthMm
} from './geometry'
import type {
  Floor,
  FloorMeasurements,
  Opening,
  RoomMeasurement,
  ScenarioDocument,
  ScenarioMeasurements,
  UtilityRunLength,
  WallCoreLength,
  WallFinishArea
} from './types'

function addFinishArea(
  map: Map<string, WallFinishArea>,
  material: WallFinishArea['material'],
  color: string,
  areaSqMm: number
): void {
  if (areaSqMm <= 0) return
  const key = `${material}::${color.trim().toLowerCase()}`
  const existing = map.get(key)
  if (existing) {
    existing.areaSqMm += areaSqMm
  } else {
    map.set(key, { material, color, areaSqMm })
  }
}

function addCoreLength(
  map: Map<string, WallCoreLength>,
  material: WallCoreLength['material'],
  loadBearing: boolean,
  lengthMm: number,
  count: number
): void {
  const key = `${material}::${loadBearing ? '1' : '0'}`
  const existing = map.get(key)
  if (existing) {
    existing.lengthMm += lengthMm
    existing.count += count
  } else {
    map.set(key, { material, loadBearing, lengthMm, count })
  }
}

function addRunLength(
  map: Map<string, UtilityRunLength>,
  system: UtilityRunLength['system'],
  kind: UtilityRunLength['kind'],
  lengthMm: number,
  count: number
): void {
  const key = `${system}::${kind}`
  const existing = map.get(key)
  if (existing) {
    existing.lengthMm += lengthMm
    existing.count += count
  } else {
    map.set(key, { system, kind, lengthMm, count })
  }
}

function sortFinishAreas(map: Map<string, WallFinishArea>): WallFinishArea[] {
  return Array.from(map.values())
    .map((entry) => ({ ...entry, areaSqMm: Math.round(entry.areaSqMm) }))
    .sort((a, b) => b.areaSqMm - a.areaSqMm || a.material.localeCompare(b.material) || a.color.localeCompare(b.color))
}

function sortCoreLengths(map: Map<string, WallCoreLength>): WallCoreLength[] {
  return Array.from(map.values())
    .map((entry) => ({ ...entry, lengthMm: Math.round(entry.lengthMm) }))
    .sort((a, b) => a.material.localeCompare(b.material) || Number(b.loadBearing) - Number(a.loadBearing))
}

function sortRunLengths(map: Map<string, UtilityRunLength>): UtilityRunLength[] {
  return Array.from(map.values())
    .map((entry) => ({ ...entry, lengthMm: Math.round(entry.lengthMm) }))
    .sort((a, b) => a.system.localeCompare(b.system) || a.kind.localeCompare(b.kind))
}

export function computeFloorMeasurements(floor: Floor): FloorMeasurements {
  const rooms: RoomMeasurement[] = floor.rooms.map((room) => ({
    roomId: room.id,
    name: room.name,
    category: room.category,
    areaSqMm: Math.round(polygonAreaSqMm(room.polygon)),
    perimeterMm: Math.round(polygonPerimeterMm(room.polygon)),
    ceilingHeightMm: room.ceilingHeightMm ?? floor.ceilingHeightMm
  }))
  const totalNetFloorAreaSqMm = rooms.reduce((sum, room) => sum + room.areaSqMm, 0)

  const openingsByWall = new Map<string, Opening[]>()
  for (const opening of floor.openings) {
    let list = openingsByWall.get(opening.wallId)
    if (!list) {
      list = []
      openingsByWall.set(opening.wallId, list)
    }
    list.push(opening)
  }

  const miters = computeWallMiterPolygons(floor.walls)
  const finishMap = new Map<string, WallFinishArea>()
  const coreMap = new Map<string, WallCoreLength>()

  for (const wall of floor.walls) {
    const miter = miters.get(wall.id)
    const wallHeightMm = wall.heightMm ?? floor.ceilingHeightMm
    const hosted = openingsByWall.get(wall.id) ?? []
    const openingAreaSqMm = hosted.reduce((sum, op) => sum + Math.max(0, op.widthMm) * Math.max(0, op.heightMm), 0)

    const leftGross = (miter?.leftFaceLengthMm ?? wallLengthMm(wall)) * wallHeightMm
    const rightGross = (miter?.rightFaceLengthMm ?? wallLengthMm(wall)) * wallHeightMm
    addFinishArea(
      finishMap,
      wall.leftFinish.material,
      wall.leftFinish.color,
      Math.max(0, leftGross - openingAreaSqMm)
    )
    addFinishArea(
      finishMap,
      wall.rightFinish.material,
      wall.rightFinish.color,
      Math.max(0, rightGross - openingAreaSqMm)
    )

    addCoreLength(coreMap, wall.core.material, wall.core.loadBearing, wallLengthMm(wall), 1)
  }

  const runMap = new Map<string, UtilityRunLength>()
  for (const run of floor.utilityRuns) {
    let lengthMm = 0
    for (let i = 0; i < run.points.length - 1; i++) {
      const a = run.points[i]
      const b = run.points[i + 1]
      lengthMm += Math.hypot(b.x - a.x, b.y - a.y, b.elevationMm - a.elevationMm)
    }
    addRunLength(runMap, run.system, run.kind, lengthMm, 1)
  }

  return {
    floorId: floor.id,
    floorName: floor.name,
    levelIndex: floor.levelIndex,
    totalNetFloorAreaSqMm,
    rooms,
    wallCount: floor.walls.length,
    openingCount: floor.openings.length,
    utilityPointCount: floor.utilityPoints.length,
    furnitureCount: floor.furniture.length,
    wallFinishAreas: sortFinishAreas(finishMap),
    wallCoreLengths: sortCoreLengths(coreMap),
    utilityRunLengths: sortRunLengths(runMap)
  }
}

export function computeScenarioMeasurements(doc: ScenarioDocument): ScenarioMeasurements {
  const orderedFloors = [...doc.floors].sort((a, b) => a.levelIndex - b.levelIndex)
  const floors = orderedFloors.map((floor) => computeFloorMeasurements(floor))

  const finishMap = new Map<string, WallFinishArea>()
  const coreMap = new Map<string, WallCoreLength>()
  const runMap = new Map<string, UtilityRunLength>()
  let totalNetFloorAreaSqMm = 0

  for (const floor of floors) {
    totalNetFloorAreaSqMm += floor.totalNetFloorAreaSqMm
    for (const f of floor.wallFinishAreas) addFinishArea(finishMap, f.material, f.color, f.areaSqMm)
    for (const c of floor.wallCoreLengths) addCoreLength(coreMap, c.material, c.loadBearing, c.lengthMm, c.count)
    for (const r of floor.utilityRunLengths) addRunLength(runMap, r.system, r.kind, r.lengthMm, r.count)
  }

  return {
    spaceId: doc.spaceId,
    scenarioId: doc.id,
    totalNetFloorAreaSqMm,
    floors,
    wallFinishAreas: sortFinishAreas(finishMap),
    wallCoreLengths: sortCoreLengths(coreMap),
    utilityRunLengths: sortRunLengths(runMap)
  }
}
