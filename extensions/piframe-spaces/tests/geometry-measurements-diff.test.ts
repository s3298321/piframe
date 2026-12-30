import { describe, expect, it } from 'vitest'
import {
  computeFurnitureClearances,
  computeUtilityPositionOnWall,
  computeWallMiterPolygons,
  detectClosedRooms,
  pointInPolygon,
  polygonAreaSqMm,
  polygonPerimeterMm,
  projectUtilityOntoWall,
  validateOpeningOnWall,
  wallLengthMm,
  wallTangentAndNormals
} from '../src/shared/geometry'
import {
  computeFloorMeasurements,
  computeScenarioMeasurements
} from '../src/shared/measurements'
import { computeScenarioDiff } from '../src/shared/diff'
import type {
  Floor,
  FurnitureItem,
  Opening,
  Point2D,
  ScenarioDocument,
  SurfaceFinish,
  Wall
} from '../src/shared/types'

const PAINT_WHITE: SurfaceFinish = { material: 'paint', color: '#ffffff' }
const TILE_GRAY: SurfaceFinish = { material: 'ceramic-tile', color: '#cbd5e1' }

function makeWall(overrides: Partial<Wall> & Pick<Wall, 'id' | 'start' | 'end'>): Wall {
  return {
    thicknessMm: 200,
    core: { material: 'concrete', loadBearing: false },
    leftFinish: { ...PAINT_WHITE },
    rightFinish: { ...PAINT_WHITE },
    ...overrides
  }
}

function makeFloor(overrides: Partial<Floor> = {}): Floor {
  return {
    id: 'floor-1',
    name: 'Ground Floor',
    levelIndex: 0,
    elevationMm: 0,
    ceilingHeightMm: 2700,
    slabThicknessMm: 200,
    walls: [],
    openings: [],
    rooms: [],
    utilityPoints: [],
    utilityRuns: [],
    furniture: [],
    annotations: [],
    ...overrides
  }
}

function makeScenario(
  id: string,
  floors: Floor[],
  spaceId = 'space-1'
): ScenarioDocument {
  return {
    schemaVersion: 1,
    id,
    spaceId,
    floors,
    updatedAt: '2026-12-30T00:00:00.000Z'
  }
}

function makeFurniture(
  overrides: Partial<FurnitureItem> & Pick<FurnitureItem, 'id' | 'x' | 'y'>
): FurnitureItem {
  return {
    name: overrides.id,
    category: 'seating',
    preset: 'sofa',
    elevationMm: 0,
    rotationDeg: 0,
    widthMm: 2000,
    depthMm: 900,
    heightMm: 800,
    material: 'fabric',
    color: '#64748b',
    ...overrides
  }
}

function segmentsProperlyIntersect(a: Point2D, b: Point2D, c: Point2D, d: Point2D): boolean {
  const cross = (p: Point2D, q: Point2D, r: Point2D) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)
  const d1 = cross(a, b, c)
  const d2 = cross(a, b, d)
  const d3 = cross(c, d, a)
  const d4 = cross(c, d, b)
  return ((d1 > 1e-6 && d2 < -1e-6) || (d1 < -1e-6 && d2 > 1e-6)) &&
    ((d3 > 1e-6 && d4 < -1e-6) || (d3 < -1e-6 && d4 > 1e-6))
}

function hasSelfIntersection(poly: Point2D[]): boolean {
  const n = poly.length
  for (let i = 0; i < n; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % n]
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue
      const c = poly[j]
      const d = poly[(j + 1) % n]
      if (segmentsProperlyIntersect(a, b, c, d)) return true
    }
  }
  return false
}

describe('geometry engine', () => {
  it('computes length, tangent, and screen-coordinate left/right normals', () => {
    const horizontal = makeWall({ id: 'w1', start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } })
    expect(wallLengthMm(horizontal)).toBe(4000)

    const info = wallTangentAndNormals(horizontal)
    expect(info.lengthMm).toBe(4000)
    expect(info.tx).toBeCloseTo(1, 6)
    expect(info.ty).toBeCloseTo(0, 6)
    expect(info.leftNx).toBeCloseTo(0, 6)
    expect(info.leftNy).toBeCloseTo(-1, 6)
    expect(info.rightNx).toBeCloseTo(0, 6)
    expect(info.rightNy).toBeCloseTo(1, 6)

    const vertical = makeWall({ id: 'w2', start: { x: 0, y: 0 }, end: { x: 0, y: 3000 } })
    const vInfo = wallTangentAndNormals(vertical)
    expect(vInfo.leftNx).toBeCloseTo(1, 6)
    expect(vInfo.leftNy).toBeCloseTo(0, 6)
    expect(vInfo.rightNx).toBeCloseTo(-1, 6)
    expect(vInfo.rightNy).toBeCloseTo(0, 6)

    const degenerate = makeWall({ id: 'w0', start: { x: 100, y: 100 }, end: { x: 100, y: 100 } })
    const dInfo = wallTangentAndNormals(degenerate)
    expect(dInfo.lengthMm).toBe(0)
    expect(Number.isFinite(dInfo.leftNx)).toBe(true)
    expect(Number.isFinite(dInfo.rightNy)).toBe(true)
  })

  it('computes polygon area, perimeter, and point-in-polygon', () => {
    const rect: Point2D[] = [
      { x: 100, y: 100 },
      { x: 3900, y: 100 },
      { x: 3900, y: 2900 },
      { x: 100, y: 2900 }
    ]
    expect(polygonAreaSqMm(rect)).toBe(10_640_000)
    expect(polygonPerimeterMm(rect)).toBe(13_200)
    expect(pointInPolygon({ x: 2000, y: 1500 }, rect)).toBe(true)
    expect(pointInPolygon({ x: 50, y: 1500 }, rect)).toBe(false)
    expect(pointInPolygon({ x: 4000, y: 1500 }, rect)).toBe(false)
  })

  it('detects true net interior room polygon on 4000×3000 outer rectangle of 200mm walls', () => {
    const walls = [
      makeWall({ id: 'n', start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thicknessMm: 200 }),
      makeWall({ id: 'e', start: { x: 4000, y: 0 }, end: { x: 4000, y: 3000 }, thicknessMm: 200 }),
      makeWall({ id: 's', start: { x: 4000, y: 3000 }, end: { x: 0, y: 3000 }, thicknessMm: 200 }),
      makeWall({ id: 'w', start: { x: 0, y: 3000 }, end: { x: 0, y: 0 }, thicknessMm: 200 })
    ]

    const rooms = detectClosedRooms(walls)
    expect(rooms).toHaveLength(1)
    expect(rooms[0].areaSqMm).toBe(10_640_000)
    expect(rooms[0].perimeterMm).toBe(13_200)
    expect(rooms[0].centroid.x).toBeCloseTo(2000, 1)
    expect(rooms[0].centroid.y).toBeCloseTo(1500, 1)

    const xs = rooms[0].polygon.map((p) => p.x)
    const ys = rooms[0].polygon.map((p) => p.y)
    expect(Math.max(...xs) - Math.min(...xs)).toBe(3800)
    expect(Math.max(...ys) - Math.min(...ys)).toBe(2800)
  })

  it('detects two rooms across a T-junction with true inner-face widths of 2850mm each', () => {
    const walls = [
      makeWall({ id: 'top', start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, thicknessMm: 200 }),
      makeWall({ id: 'right', start: { x: 6000, y: 0 }, end: { x: 6000, y: 4000 }, thicknessMm: 200 }),
      makeWall({ id: 'bottom', start: { x: 6000, y: 4000 }, end: { x: 0, y: 4000 }, thicknessMm: 200 }),
      makeWall({ id: 'left', start: { x: 0, y: 4000 }, end: { x: 0, y: 0 }, thicknessMm: 200 }),
      makeWall({ id: 'part', start: { x: 3000, y: 0 }, end: { x: 3000, y: 4000 }, thicknessMm: 100 })
    ]

    const rooms = detectClosedRooms(walls)
    expect(rooms).toHaveLength(2)

    const sorted = [...rooms].sort((a, b) => a.centroid.x - b.centroid.x)
    for (const room of sorted) {
      const xs = room.polygon.map((p) => p.x)
      const ys = room.polygon.map((p) => p.y)
      expect(Math.max(...xs) - Math.min(...xs)).toBe(2850)
      expect(Math.max(...ys) - Math.min(...ys)).toBe(3800)
      expect(room.areaSqMm).toBe(2850 * 3800)
    }
    expect(Math.min(...sorted[0].polygon.map((p) => p.x))).toBe(100)
    expect(Math.max(...sorted[0].polygon.map((p) => p.x))).toBe(2950)
    expect(Math.min(...sorted[1].polygon.map((p) => p.x))).toBe(3050)
    expect(Math.max(...sorted[1].polygon.map((p) => p.x))).toBe(5900)
  })

  it('handles acute 30° triangular room with mixed 200mm and 100mm walls safely (Review Focus #1)', () => {
    const leg = 4000
    const rad = (30 * Math.PI) / 180
    const p0: Point2D = { x: 0, y: 0 }
    const p1: Point2D = { x: leg, y: 0 }
    const p2: Point2D = { x: Math.round(leg * Math.cos(rad)), y: Math.round(leg * Math.sin(rad)) }
    const outerTriangle = [p0, p1, p2]

    const walls = [
      makeWall({ id: 'w1', start: p0, end: p1, thicknessMm: 200 }),
      makeWall({ id: 'w2', start: p1, end: p2, thicknessMm: 100 }),
      makeWall({ id: 'w3', start: p2, end: p0, thicknessMm: 100 })
    ]

    const rooms = detectClosedRooms(walls)
    expect(rooms).toHaveLength(1)
    const poly = rooms[0].polygon
    expect(poly.length).toBeGreaterThanOrEqual(3)
    expect(rooms[0].areaSqMm).toBeGreaterThan(0)
    expect(rooms[0].areaSqMm).toBeLessThan(polygonAreaSqMm(outerTriangle))
    expect(hasSelfIntersection(poly)).toBe(false)

    for (const v of poly) {
      expect(Number.isFinite(v.x)).toBe(true)
      expect(Number.isFinite(v.y)).toBe(true)
      expect(pointInPolygon(v, outerTriangle)).toBe(true)
    }
  })

  it('clamps ultra-acute 10° miter corner without NaN, Infinity, or self-intersection', () => {
    const leg = 6000
    const rad = (10 * Math.PI) / 180
    const p0: Point2D = { x: 0, y: 0 }
    const p1: Point2D = { x: leg, y: 0 }
    const p2: Point2D = { x: Math.round(leg * Math.cos(rad)), y: Math.round(leg * Math.sin(rad)) }
    const outer = [p0, p1, p2]

    const walls = [
      makeWall({ id: 'w1', start: p0, end: p1, thicknessMm: 200 }),
      makeWall({ id: 'w2', start: p1, end: p2, thicknessMm: 200 }),
      makeWall({ id: 'w3', start: p2, end: p0, thicknessMm: 200 })
    ]

    const rooms = detectClosedRooms(walls)
    expect(rooms).toHaveLength(1)
    const poly = rooms[0].polygon
    expect(rooms[0].areaSqMm).toBeGreaterThan(0)
    expect(rooms[0].areaSqMm).toBeLessThan(polygonAreaSqMm(outer))
    expect(hasSelfIntersection(poly)).toBe(false)
    for (const v of poly) {
      expect(Number.isFinite(v.x)).toBe(true)
      expect(Number.isFinite(v.y)).toBe(true)
      expect(pointInPolygon(v, outer)).toBe(true)
    }
    const minDistFromSharpCorner = Math.min(...poly.map((v) => Math.hypot(v.x - p0.x, v.y - p0.y)))
    expect(minDistFromSharpCorner).toBeLessThanOrEqual(501)
  })

  it('insets L-shaped reflex rooms, prunes dangling spurs, and splits X-crossings into 4 rooms', () => {
    const lWalls = [
      makeWall({ id: 'l1', start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, thicknessMm: 200 }),
      makeWall({ id: 'l2', start: { x: 6000, y: 0 }, end: { x: 6000, y: 2000 }, thicknessMm: 200 }),
      makeWall({ id: 'l3', start: { x: 6000, y: 2000 }, end: { x: 3000, y: 2000 }, thicknessMm: 200 }),
      makeWall({ id: 'l4', start: { x: 3000, y: 2000 }, end: { x: 3000, y: 4000 }, thicknessMm: 200 }),
      makeWall({ id: 'l5', start: { x: 3000, y: 4000 }, end: { x: 0, y: 4000 }, thicknessMm: 200 }),
      makeWall({ id: 'l6', start: { x: 0, y: 4000 }, end: { x: 0, y: 0 }, thicknessMm: 200 }),
      // Dangling interior stub should be ignored
      makeWall({ id: 'spur', start: { x: 1500, y: 0 }, end: { x: 1500, y: 1200 }, thicknessMm: 100 })
    ]
    const lRooms = detectClosedRooms(lWalls)
    expect(lRooms).toHaveLength(1)
    // Net interior = top wing (5800 × 1800) + lower-left extension (2800 × 2000)
    expect(lRooms[0].areaSqMm).toBe(5800 * 1800 + 2800 * 2000)
    expect(hasSelfIntersection(lRooms[0].polygon)).toBe(false)

    const xWalls = [
      makeWall({ id: 'n', start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thicknessMm: 200 }),
      makeWall({ id: 'e', start: { x: 4000, y: 0 }, end: { x: 4000, y: 4000 }, thicknessMm: 200 }),
      makeWall({ id: 's', start: { x: 4000, y: 4000 }, end: { x: 0, y: 4000 }, thicknessMm: 200 }),
      makeWall({ id: 'w', start: { x: 0, y: 4000 }, end: { x: 0, y: 0 }, thicknessMm: 200 }),
      makeWall({ id: 'h', start: { x: 0, y: 2000 }, end: { x: 4000, y: 2000 }, thicknessMm: 100 }),
      makeWall({ id: 'v', start: { x: 2000, y: 0 }, end: { x: 2000, y: 4000 }, thicknessMm: 100 })
    ]
    const xRooms = detectClosedRooms(xWalls)
    expect(xRooms).toHaveLength(4)
    for (const room of xRooms) {
      expect(room.areaSqMm).toBe(1850 * 1850)
    }
  })

  it('computes miter polygons with net inner/outer face lengths for corners and T-junctions', () => {
    const walls = [
      makeWall({ id: 'h1', start: { x: 0, y: 0 }, end: { x: 3000, y: 0 }, thicknessMm: 200 }),
      makeWall({ id: 'h2', start: { x: 3000, y: 0 }, end: { x: 6000, y: 0 }, thicknessMm: 200 }),
      makeWall({ id: 'r', start: { x: 6000, y: 0 }, end: { x: 6000, y: 4000 }, thicknessMm: 200 }),
      makeWall({ id: 'b', start: { x: 6000, y: 4000 }, end: { x: 0, y: 4000 }, thicknessMm: 200 }),
      makeWall({ id: 'l', start: { x: 0, y: 4000 }, end: { x: 0, y: 0 }, thicknessMm: 200 }),
      makeWall({ id: 'p', start: { x: 3000, y: 0 }, end: { x: 3000, y: 4000 }, thicknessMm: 100 })
    ]

    const miters = computeWallMiterPolygons(walls)
    const h1 = miters.get('h1')!
    const h2 = miters.get('h2')!
    const p = miters.get('p')!

    expect(h1.rightFaceLengthMm).toBeCloseTo(2850, 1)
    expect(h2.rightFaceLengthMm).toBeCloseTo(2850, 1)
    expect(h1.leftFaceLengthMm).toBeCloseTo(3100, 1)
    expect(p.leftFaceLengthMm).toBeCloseTo(3800, 1)
    expect(p.rightFaceLengthMm).toBeCloseTo(3800, 1)
    expect(p.polygon).toHaveLength(4)
  })

  it('validates opening bounds against wall length and ceiling height', () => {
    const wall = makeWall({ id: 'w1', start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } })
    expect(
      validateOpeningOnWall(
        { offsetMm: 500, widthMm: 900, heightMm: 2100, sillHeightMm: 0 },
        wall,
        2700
      )
    ).toEqual({ valid: true })

    expect(
      validateOpeningOnWall(
        { offsetMm: 2500, widthMm: 900, heightMm: 2100, sillHeightMm: 0 },
        wall,
        2700
      ).valid
    ).toBe(false)

    expect(
      validateOpeningOnWall(
        { offsetMm: 500, widthMm: 1000, heightMm: 1900, sillHeightMm: 900 },
        wall,
        2700
      ).valid
    ).toBe(false)

    expect(
      validateOpeningOnWall(
        { offsetMm: -10, widthMm: 900, heightMm: 2100, sillHeightMm: 0 },
        wall,
        2700
      ).valid
    ).toBe(false)
  })

  it('projects and places utilities on the requested wall face with clamping', () => {
    const wall = makeWall({ id: 'w1', start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thicknessMm: 200 })

    const projected = projectUtilityOntoWall({ x: 1200, y: 250 }, wall)
    expect(projected.wallOffsetMm).toBe(1200)
    expect(projected.wallSide).toBe('right')
    expect(projected.x).toBe(1200)
    expect(projected.y).toBe(100)

    const clamped = projectUtilityOntoWall({ x: 5000, y: -300 }, wall)
    expect(clamped.wallOffsetMm).toBe(4000)
    expect(clamped.wallSide).toBe('left')
    expect(clamped.y).toBe(-100)

    const forced = computeUtilityPositionOnWall(wall, 1500, 'left')
    expect(forced).toEqual({ x: 1500, y: -100 })
  })

  it('computes furniture clearances to true inner wall faces and nearby furniture', () => {
    const walls = [
      makeWall({ id: 'n', start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thicknessMm: 200 }),
      makeWall({ id: 'e', start: { x: 4000, y: 0 }, end: { x: 4000, y: 3000 }, thicknessMm: 200 }),
      makeWall({ id: 's', start: { x: 4000, y: 3000 }, end: { x: 0, y: 3000 }, thicknessMm: 200 }),
      makeWall({ id: 'w', start: { x: 0, y: 3000 }, end: { x: 0, y: 0 }, thicknessMm: 200 })
    ]
    const sofa = makeFurniture({ id: 'sofa', x: 2000, y: 800, widthMm: 2000, depthMm: 800 })
    const coffeeTable = makeFurniture({
      id: 'table',
      preset: 'coffee-table',
      category: 'tables',
      x: 2000,
      y: 1900,
      widthMm: 1200,
      depthMm: 600,
      heightMm: 450
    })

    const clearances = computeFurnitureClearances(sofa, walls, [sofa, coffeeTable])
    const bySide = new Map(clearances.map((c) => [c.side, c]))

    // Back edge at y=400, north wall inner face at y=100 -> 300mm
    expect(bySide.get('back')?.distanceMm).toBe(300)
    // Left edge at x=1000, west wall inner face at x=100 -> 900mm
    expect(bySide.get('left')?.distanceMm).toBe(900)
    // Right edge at x=3000, east wall inner face at x=3900 -> 900mm
    expect(bySide.get('right')?.distanceMm).toBe(900)
    // Front edge at y=1200, coffee table back edge at y=1600 -> 400mm
    expect(bySide.get('front')?.distanceMm).toBe(400)
  })
})

describe('measurements', () => {
  it('subtracts hosted openings from both wall face areas and computes 3D utility run lengths', () => {
    const wall = makeWall({
      id: 'w1',
      start: { x: 0, y: 0 },
      end: { x: 4000, y: 0 },
      thicknessMm: 200,
      leftFinish: { material: 'paint', color: '#ffffff' },
      rightFinish: { material: 'ceramic-tile', color: '#cbd5e1' },
      core: { material: 'brick', loadBearing: true }
    })
    const door: Opening = {
      id: 'o1',
      wallId: 'w1',
      kind: 'door',
      offsetMm: 1000,
      widthMm: 900,
      heightMm: 2100,
      sillHeightMm: 0
    }
    const floor = makeFloor({
      ceilingHeightMm: 2700,
      walls: [wall],
      openings: [door],
      rooms: [
        {
          id: 'r1',
          name: 'Living',
          category: 'living',
          polygon: [
            { x: 100, y: 100 },
            { x: 3900, y: 100 },
            { x: 3900, y: 2900 },
            { x: 100, y: 2900 }
          ],
          floorFinish: { material: 'hardwood', color: '#8b5e3c' },
          ceilingFinish: { ...PAINT_WHITE }
        }
      ],
      utilityRuns: [
        {
          id: 'run1',
          system: 'electrical',
          kind: 'power-cable',
          mounting: 'in-wall',
          points: [
            { x: 0, y: 0, elevationMm: 0 },
            { x: 3000, y: 4000, elevationMm: 0 },
            { x: 3000, y: 4000, elevationMm: 1200 }
          ]
        }
      ]
    })

    const m = computeFloorMeasurements(floor)
    expect(m.totalNetFloorAreaSqMm).toBe(10_640_000)
    expect(m.wallCount).toBe(1)
    expect(m.openingCount).toBe(1)

    const paint = m.wallFinishAreas.find((f) => f.material === 'paint')
    const tile = m.wallFinishAreas.find((f) => f.material === 'ceramic-tile')
    // Gross face area per side = 4000 * 2700 = 10_800_000; door = 900 * 2100 = 1_890_000
    expect(paint?.areaSqMm).toBe(10_800_000 - 1_890_000)
    expect(tile?.areaSqMm).toBe(10_800_000 - 1_890_000)

    expect(m.wallCoreLengths).toEqual([
      { material: 'brick', loadBearing: true, lengthMm: 4000, count: 1 }
    ])
    expect(m.utilityRunLengths).toEqual([
      { system: 'electrical', kind: 'power-cable', lengthMm: 6200, count: 1 }
    ])

    const scenarioM = computeScenarioMeasurements(makeScenario('s1', [floor]))
    expect(scenarioM.totalNetFloorAreaSqMm).toBe(10_640_000)
    expect(scenarioM.utilityRunLengths[0].lengthMm).toBe(6200)
  })
})

describe('lineage-aware diff (Review Focus #2)', () => {
  it('reports identical scenario as unchanged with zero alerts', () => {
    const wall = makeWall({
      id: 'wall-lb',
      start: { x: 0, y: 0 },
      end: { x: 6000, y: 0 },
      core: { material: 'reinforced-concrete', loadBearing: true }
    })
    const doc = makeScenario('as-built', [makeFloor({ walls: [wall] })])
    const diff = computeScenarioDiff(doc, doc)

    expect(diff.loadBearingAlert).toBe(false)
    expect(diff.loadBearingAlerts).toEqual([])
    expect(diff.counts).toEqual({ added: 0, removed: 0, modified: 0, unchanged: 1 })
    expect(diff.floors[0].status).toBe('unchanged')
  })

  it('treats full-coverage finish-only split of load-bearing wall as modified with NO alert', () => {
    const asBuiltWall = makeWall({
      id: 'wall-lb',
      start: { x: 0, y: 0 },
      end: { x: 6000, y: 0 },
      thicknessMm: 200,
      core: { material: 'reinforced-concrete', loadBearing: true },
      leftFinish: { ...PAINT_WHITE },
      rightFinish: { ...PAINT_WHITE }
    })
    const asBuilt = makeScenario('as-built', [makeFloor({ walls: [asBuiltWall] })])

    const splitA = makeWall({
      id: 'wall-lb-a',
      splitFromWallId: 'wall-lb',
      start: { x: 0, y: 0 },
      end: { x: 3000, y: 0 },
      thicknessMm: 200,
      core: { material: 'reinforced-concrete', loadBearing: true },
      leftFinish: { ...TILE_GRAY },
      rightFinish: { ...PAINT_WHITE }
    })
    const splitB = makeWall({
      id: 'wall-lb-b',
      splitFromWallId: 'wall-lb',
      start: { x: 3000, y: 0 },
      end: { x: 6000, y: 0 },
      thicknessMm: 200,
      core: { material: 'reinforced-concrete', loadBearing: true },
      leftFinish: { ...PAINT_WHITE },
      rightFinish: { ...PAINT_WHITE }
    })
    const scenario = makeScenario('renovation', [makeFloor({ walls: [splitA, splitB] })])

    const diff = computeScenarioDiff(asBuilt, scenario)
    expect(diff.loadBearingAlert).toBe(false)
    expect(diff.loadBearingAlerts).toEqual([])
    expect(diff.floors[0].loadBearingAlert).toBe(false)

    const parentItem = diff.floors[0].items.find((i) => i.id === 'wall-lb')
    expect(parentItem).toBeDefined()
    expect(parentItem?.status).toBe('modified')
    expect(parentItem?.removedSpans ?? []).toEqual([])
  })

  it('flags partial demolition with loadBearingAlert when a split child of a load-bearing wall is deleted', () => {
    const asBuiltWall = makeWall({
      id: 'wall-lb',
      start: { x: 0, y: 0 },
      end: { x: 6000, y: 0 },
      thicknessMm: 200,
      core: { material: 'reinforced-concrete', loadBearing: true }
    })
    const asBuilt = makeScenario('as-built', [makeFloor({ walls: [asBuiltWall] })])

    const splitA = makeWall({
      id: 'wall-lb-a',
      splitFromWallId: 'wall-lb',
      start: { x: 0, y: 0 },
      end: { x: 3000, y: 0 },
      thicknessMm: 200,
      core: { material: 'reinforced-concrete', loadBearing: true },
      leftFinish: { ...TILE_GRAY }
    })
    const scenario = makeScenario('open-concept', [makeFloor({ walls: [splitA] })])

    const diff = computeScenarioDiff(asBuilt, scenario)
    expect(diff.loadBearingAlert).toBe(true)
    expect(diff.floors[0].loadBearingAlert).toBe(true)
    expect(diff.loadBearingAlerts).toHaveLength(1)

    const alert = diff.loadBearingAlerts[0]
    expect(alert.id).toBe('wall-lb')
    expect(alert.status).toBe('modified')
    expect(alert.loadBearing).toBe(true)
    expect(alert.removedSpans).toEqual([{ startMm: 3000, endMm: 6000 }])
  })

  it('flags loadBearingAlert when a split child downgrades core material or loadBearing flag', () => {
    const asBuilt = makeScenario('as-built', [
      makeFloor({
        walls: [
          makeWall({
            id: 'wall-lb',
            start: { x: 0, y: 0 },
            end: { x: 6000, y: 0 },
            core: { material: 'reinforced-concrete', loadBearing: true }
          })
        ]
      })
    ])
    const scenario = makeScenario('weak', [
      makeFloor({
        walls: [
          makeWall({
            id: 'wall-lb-a',
            splitFromWallId: 'wall-lb',
            start: { x: 0, y: 0 },
            end: { x: 3000, y: 0 },
            core: { material: 'reinforced-concrete', loadBearing: true }
          }),
          makeWall({
            id: 'wall-lb-b',
            splitFromWallId: 'wall-lb',
            start: { x: 3000, y: 0 },
            end: { x: 6000, y: 0 },
            core: { material: 'drywall', loadBearing: false }
          })
        ]
      })
    ])

    const diff = computeScenarioDiff(asBuilt, scenario)
    expect(diff.loadBearingAlert).toBe(true)
    expect(diff.loadBearingAlerts[0].removedSpans).toEqual([{ startMm: 3000, endMm: 6000 }])
  })

  it('handles reversed split children and flags 1:1 shortened load-bearing walls', () => {
    const asBuilt = makeScenario('as-built', [
      makeFloor({
        walls: [
          makeWall({
            id: 'wall-lb',
            start: { x: 0, y: 0 },
            end: { x: 6000, y: 0 },
            core: { material: 'reinforced-concrete', loadBearing: true },
            leftFinish: { ...TILE_GRAY },
            rightFinish: { ...PAINT_WHITE }
          })
        ]
      })
    ])

    const reversedFull = makeScenario('rev', [
      makeFloor({
        walls: [
          makeWall({
            id: 'wall-lb-a',
            splitFromWallId: 'wall-lb',
            start: { x: 3000, y: 0 },
            end: { x: 0, y: 0 },
            core: { material: 'reinforced-concrete', loadBearing: true },
            leftFinish: { ...PAINT_WHITE },
            rightFinish: { ...TILE_GRAY }
          }),
          makeWall({
            id: 'wall-lb-b',
            splitFromWallId: 'wall-lb',
            start: { x: 6000, y: 0 },
            end: { x: 3000, y: 0 },
            core: { material: 'reinforced-concrete', loadBearing: true },
            leftFinish: { ...PAINT_WHITE },
            rightFinish: { ...TILE_GRAY }
          })
        ]
      })
    ])
    const revDiff = computeScenarioDiff(asBuilt, reversedFull)
    expect(revDiff.loadBearingAlert).toBe(false)
    expect(revDiff.floors[0].items[0].changes).toEqual(['Split into 2 segments'])

    const shortened = makeScenario('short', [
      makeFloor({
        walls: [
          makeWall({
            id: 'wall-lb',
            start: { x: 0, y: 0 },
            end: { x: 4000, y: 0 },
            core: { material: 'reinforced-concrete', loadBearing: true },
            leftFinish: { ...TILE_GRAY },
            rightFinish: { ...PAINT_WHITE }
          })
        ]
      })
    ])
    const shortDiff = computeScenarioDiff(asBuilt, shortened)
    expect(shortDiff.loadBearingAlert).toBe(true)
    expect(shortDiff.loadBearingAlerts[0].removedSpans).toEqual([{ startMm: 4000, endMm: 6000 }])
  })

  it('does not raise loadBearingAlert when omitted wall heightMm matches explicit floor ceilingHeightMm', () => {
    const asBuilt = makeScenario('as-built', [
      makeFloor({
        ceilingHeightMm: 2700,
        walls: [
          makeWall({
            id: 'wall-lb',
            start: { x: 0, y: 0 },
            end: { x: 6000, y: 0 },
            core: { material: 'reinforced-concrete', loadBearing: true }
          })
        ]
      })
    ])

    const explicitSameHeight = makeScenario('explicit-height', [
      makeFloor({
        ceilingHeightMm: 2700,
        walls: [
          makeWall({
            id: 'wall-lb',
            start: { x: 0, y: 0 },
            end: { x: 6000, y: 0 },
            heightMm: 2700,
            core: { material: 'reinforced-concrete', loadBearing: true }
          })
        ]
      })
    ])

    const diff = computeScenarioDiff(asBuilt, explicitSameHeight)
    expect(diff.loadBearingAlert).toBe(false)
    expect(diff.loadBearingAlerts).toEqual([])
    expect(diff.floors[0].loadBearingAlert).toBe(false)
    expect(diff.floors[0].items[0].status).toBe('unchanged')

    const explicitSplit = makeScenario('explicit-height-split', [
      makeFloor({
        ceilingHeightMm: 2700,
        walls: [
          makeWall({
            id: 'wall-lb-a',
            splitFromWallId: 'wall-lb',
            start: { x: 0, y: 0 },
            end: { x: 3000, y: 0 },
            heightMm: 2700,
            core: { material: 'reinforced-concrete', loadBearing: true }
          }),
          makeWall({
            id: 'wall-lb-b',
            splitFromWallId: 'wall-lb',
            start: { x: 3000, y: 0 },
            end: { x: 6000, y: 0 },
            core: { material: 'reinforced-concrete', loadBearing: true }
          })
        ]
      })
    ])

    const splitDiff = computeScenarioDiff(asBuilt, explicitSplit)
    expect(splitDiff.loadBearingAlert).toBe(false)
    expect(splitDiff.floors[0].items[0].status).toBe('modified')
    expect(splitDiff.floors[0].items[0].removedSpans).toEqual([])
    expect(splitDiff.floors[0].items[0].changes).toEqual(['Split into 2 segments'])
  })

  it('reports zero changes and no alert when As-Built itself contains split load-bearing walls', () => {
    const splitWalls = [
      makeWall({
        id: 'wall-lb-a',
        splitFromWallId: 'wall-lb',
        start: { x: 0, y: 0 },
        end: { x: 3000, y: 0 },
        core: { material: 'reinforced-concrete', loadBearing: true },
        leftFinish: { ...TILE_GRAY }
      }),
      makeWall({
        id: 'wall-lb-b',
        splitFromWallId: 'wall-lb',
        start: { x: 3000, y: 0 },
        end: { x: 6000, y: 0 },
        core: { material: 'reinforced-concrete', loadBearing: true },
        leftFinish: { ...PAINT_WHITE }
      })
    ]
    const asBuilt = makeScenario('as-built', [makeFloor({ walls: splitWalls })])
    const branchedCopy = makeScenario('branch', [makeFloor({ walls: splitWalls.map((w) => ({ ...w })) })])

    const selfDiff = computeScenarioDiff(asBuilt, asBuilt)
    expect(selfDiff.loadBearingAlert).toBe(false)
    expect(selfDiff.loadBearingAlerts).toEqual([])
    expect(selfDiff.counts).toEqual({ added: 0, removed: 0, modified: 0, unchanged: 2 })
    expect(selfDiff.floors[0].status).toBe('unchanged')

    const branchDiff = computeScenarioDiff(asBuilt, branchedCopy)
    expect(branchDiff.loadBearingAlert).toBe(false)
    expect(branchDiff.loadBearingAlerts).toEqual([])
    expect(branchDiff.counts).toEqual({ added: 0, removed: 0, modified: 0, unchanged: 2 })
    expect(branchDiff.floors[0].status).toBe('unchanged')
  })

  it('handles added/removed floors and non-wall element diffs', () => {
    const f1 = makeFloor({
      id: 'f1',
      furniture: [makeFurniture({ id: 'sofa-1', x: 1000, y: 1000 })]
    })
    const f2 = makeFloor({
      id: 'f2',
      name: 'Upper Floor',
      levelIndex: 1,
      walls: [
        makeWall({
          id: 'upper-lb',
          start: { x: 0, y: 0 },
          end: { x: 4000, y: 0 },
          core: { material: 'brick', loadBearing: true }
        })
      ]
    })
    const asBuilt = makeScenario('as-built', [f1, f2])
    const scenario = makeScenario('mod', [
      makeFloor({
        id: 'f1',
        furniture: [makeFurniture({ id: 'sofa-1', x: 1500, y: 1000 })]
      }),
      makeFloor({
        id: 'f3',
        name: 'Attic',
        levelIndex: 2,
        walls: [makeWall({ id: 'attic-w', start: { x: 0, y: 0 }, end: { x: 2000, y: 0 } })]
      })
    ])

    const diff = computeScenarioDiff(asBuilt, scenario)
    expect(diff.loadBearingAlert).toBe(true)
    expect(diff.counts.added).toBe(1)
    expect(diff.counts.removed).toBe(1)
    expect(diff.counts.modified).toBe(1)
    expect(diff.floors.find((f) => f.floorId === 'f2')?.status).toBe('removed')
    expect(diff.floors.find((f) => f.floorId === 'f3')?.status).toBe('added')
  })
})
