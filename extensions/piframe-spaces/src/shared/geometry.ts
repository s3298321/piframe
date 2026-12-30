/**
 * Pure 2D net-interior architectural geometry engine.
 * Coordinates are stored in integer millimeters (+X right, +Y down).
 * Zero Node, DOM, or Three.js dependencies.
 */

import type { FurnitureItem, Opening, Point2D, Wall } from './types'
import { roundMm } from './units'

const EPS_MM = 2
const PARALLEL_EPS = 1e-6
const MITER_LIMIT_MULTIPLIER = 2.5

export interface WallFrame {
  lengthMm: number
  tx: number
  ty: number
  leftNx: number
  leftNy: number
  rightNx: number
  rightNy: number
}

export interface WallMiterResult {
  polygon: Point2D[]
  leftStart: Point2D
  leftEnd: Point2D
  rightStart: Point2D
  rightEnd: Point2D
  leftFaceLengthMm: number
  rightFaceLengthMm: number
}

export interface DetectedRoom {
  polygon: Point2D[]
  areaSqMm: number
  perimeterMm: number
  centroid: Point2D
}

export interface FurnitureClearance {
  side: 'front' | 'back' | 'left' | 'right'
  distanceMm: number
  from: Point2D
  to: Point2D
}

interface LineIntersection {
  x: number
  y: number
  t: number
  u: number
}

function cross2(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx
}

function dot2(ax: number, ay: number, bx: number, by: number): number {
  return ax * bx + ay * by
}

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y)
}

function intersectLines(
  p1: Point2D,
  d1x: number,
  d1y: number,
  p2: Point2D,
  d2x: number,
  d2y: number
): LineIntersection | null {
  const denom = cross2(d1x, d1y, d2x, d2y)
  if (Math.abs(denom) < PARALLEL_EPS) return null
  const rx = p2.x - p1.x
  const ry = p2.y - p1.y
  const t = cross2(rx, ry, d2x, d2y) / denom
  const u = cross2(rx, ry, d1x, d1y) / denom
  const x = p1.x + t * d1x
  const y = p1.y + t * d1y
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(t) || !Number.isFinite(u)) {
    return null
  }
  return { x, y, t, u }
}

function pointToSegmentProjection(
  pt: Point2D,
  a: Point2D,
  b: Point2D
): { t: number; perpDist: number; clampedX: number; clampedY: number } {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lenSq = dx * dx + dy * dy
  if (lenSq < 1e-9) {
    return { t: 0, perpDist: dist(pt, a), clampedX: a.x, clampedY: a.y }
  }
  const rawT = ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq
  const t = Math.max(0, Math.min(1, rawT))
  const cx = a.x + t * dx
  const cy = a.y + t * dy
  return { t, perpDist: Math.hypot(pt.x - cx, pt.y - cy), clampedX: cx, clampedY: cy }
}

function polygonSignedAreaSqMm(polygon: Point2D[]): number {
  const n = polygon.length
  if (n < 3) return 0
  let sum = 0
  for (let i = 0; i < n; i++) {
    const a = polygon[i]
    const b = polygon[(i + 1) % n]
    sum += a.x * b.y - b.x * a.y
  }
  return sum * 0.5
}

function polygonCentroid(polygon: Point2D[]): Point2D {
  const n = polygon.length
  if (n === 0) return { x: 0, y: 0 }
  const signedArea = polygonSignedAreaSqMm(polygon)
  if (Math.abs(signedArea) < 1e-3) {
    let sx = 0
    let sy = 0
    for (const p of polygon) {
      sx += p.x
      sy += p.y
    }
    return { x: sx / n, y: sy / n }
  }
  let cx = 0
  let cy = 0
  for (let i = 0; i < n; i++) {
    const a = polygon[i]
    const b = polygon[(i + 1) % n]
    const f = a.x * b.y - b.x * a.y
    cx += (a.x + b.x) * f
    cy += (a.y + b.y) * f
  }
  const factor = 1 / (6 * signedArea)
  return { x: cx * factor, y: cy * factor }
}

function segmentsProperlyIntersect(a: Point2D, b: Point2D, c: Point2D, d: Point2D): boolean {
  const d1 = cross2(b.x - a.x, b.y - a.y, c.x - a.x, c.y - a.y)
  const d2 = cross2(b.x - a.x, b.y - a.y, d.x - a.x, d.y - a.y)
  const d3 = cross2(d.x - c.x, d.y - c.y, a.x - c.x, a.y - c.y)
  const d4 = cross2(d.x - c.x, d.y - c.y, b.x - c.x, b.y - c.y)
  return (
    ((d1 > 1e-6 && d2 < -1e-6) || (d1 < -1e-6 && d2 > 1e-6)) &&
    ((d3 > 1e-6 && d4 < -1e-6) || (d3 < -1e-6 && d4 > 1e-6))
  )
}

function hasSelfIntersection(polygon: Point2D[]): boolean {
  const n = polygon.length
  if (n < 4) return false
  for (let i = 0; i < n; i++) {
    const a = polygon[i]
    const b = polygon[(i + 1) % n]
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue
      const c = polygon[j]
      const d = polygon[(j + 1) % n]
      if (segmentsProperlyIntersect(a, b, c, d)) return true
    }
  }
  return false
}

export function wallLengthMm(wall: Pick<Wall, 'start' | 'end'>): number {
  return Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y)
}

export function wallTangentAndNormals(wall: Pick<Wall, 'start' | 'end'>): WallFrame {
  const dx = wall.end.x - wall.start.x
  const dy = wall.end.y - wall.start.y
  const lengthMm = Math.hypot(dx, dy)
  if (lengthMm < 1e-9) {
    return { lengthMm: 0, tx: 0, ty: 0, leftNx: 0, leftNy: 0, rightNx: 0, rightNy: 0 }
  }
  const tx = dx / lengthMm
  const ty = dy / lengthMm
  // Screen coords (+X right, +Y down): left normal is (dy/L, -dx/L), right normal is (-dy/L, dx/L)
  return {
    lengthMm,
    tx,
    ty,
    leftNx: ty,
    leftNy: -tx,
    rightNx: -ty,
    rightNy: tx
  }
}

export function polygonAreaSqMm(polygon: Point2D[]): number {
  return Math.abs(polygonSignedAreaSqMm(polygon))
}

export function polygonPerimeterMm(polygon: Point2D[]): number {
  const n = polygon.length
  if (n < 2) return 0
  let total = 0
  for (let i = 0; i < n; i++) {
    total += dist(polygon[i], polygon[(i + 1) % n])
  }
  return total
}

export function pointInPolygon(pt: Point2D, polygon: Point2D[]): boolean {
  const n = polygon.length
  if (n < 3) return false
  let inside = false
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polygon[i].x
    const yi = polygon[i].y
    const xj = polygon[j].x
    const yj = polygon[j].y
    const crossesY = (yi > pt.y) !== (yj > pt.y)
    if (crossesY) {
      const intersectX = ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi
      if (pt.x < intersectX) {
        inside = !inside
      }
    }
  }
  return inside
}

interface OutgoingRay {
  wallId: string
  dirX: number
  dirY: number
  angle: number
  thicknessMm: number
}

function collectRaysAtVertex(vertex: Point2D, selfWallId: string, walls: Wall[]): OutgoingRay[] {
  const rays: OutgoingRay[] = []
  for (const w of walls) {
    if (w.id === selfWallId) continue
    const frame = wallTangentAndNormals(w)
    if (frame.lengthMm < 1e-3) continue

    const dStart = dist(vertex, w.start)
    const dEnd = dist(vertex, w.end)
    if (dStart <= EPS_MM) {
      rays.push({
        wallId: w.id,
        dirX: frame.tx,
        dirY: frame.ty,
        angle: Math.atan2(frame.ty, frame.tx),
        thicknessMm: w.thicknessMm
      })
    } else if (dEnd <= EPS_MM) {
      rays.push({
        wallId: w.id,
        dirX: -frame.tx,
        dirY: -frame.ty,
        angle: Math.atan2(-frame.ty, -frame.tx),
        thicknessMm: w.thicknessMm
      })
    } else {
      const proj = pointToSegmentProjection(vertex, w.start, w.end)
      if (proj.perpDist <= EPS_MM && proj.t > 1e-4 && proj.t < 1 - 1e-4) {
        rays.push({
          wallId: w.id,
          dirX: frame.tx,
          dirY: frame.ty,
          angle: Math.atan2(frame.ty, frame.tx),
          thicknessMm: w.thicknessMm
        })
        rays.push({
          wallId: w.id,
          dirX: -frame.tx,
          dirY: -frame.ty,
          angle: Math.atan2(-frame.ty, -frame.tx),
          thicknessMm: w.thicknessMm
        })
      }
    }
  }
  return rays
}

function computeEndpointMiter(
  vertex: Point2D,
  selfRay: OutgoingRay,
  neighborRay: OutgoingRay | null,
  selfSide: 'left' | 'right',
  wallLength: number
): Point2D {
  const selfHalf = selfRay.thicknessMm * 0.5
  // Outgoing ray left normal is (dirY, -dirX); right normal is (-dirY, dirX)
  const selfNx = selfSide === 'left' ? selfRay.dirY : -selfRay.dirY
  const selfNy = selfSide === 'left' ? -selfRay.dirX : selfRay.dirX
  const base: Point2D = {
    x: vertex.x + selfNx * selfHalf,
    y: vertex.y + selfNy * selfHalf
  }

  if (!neighborRay) return base

  const neighborHalf = neighborRay.thicknessMm * 0.5
  // The neighbor's face sharing the wedge on selfRay's left is neighborRay's right face, and vice versa
  const nNx = selfSide === 'left' ? -neighborRay.dirY : neighborRay.dirY
  const nNy = selfSide === 'left' ? neighborRay.dirX : -neighborRay.dirX
  const nBase: Point2D = {
    x: vertex.x + nNx * neighborHalf,
    y: vertex.y + nNy * neighborHalf
  }

  const hit = intersectLines(base, selfRay.dirX, selfRay.dirY, nBase, neighborRay.dirX, neighborRay.dirY)
  if (!hit) return base

  const maxMiter = MITER_LIMIT_MULTIPLIER * Math.max(selfRay.thicknessMm, neighborRay.thicknessMm)
  const miterDist = Math.hypot(hit.x - vertex.x, hit.y - vertex.y)
  const maxForward = Math.min(maxMiter, wallLength * 0.45)

  if (miterDist <= maxMiter && hit.t <= maxForward && hit.t >= -maxMiter) {
    return { x: hit.x, y: hit.y }
  }

  const clampedT = Math.max(-maxMiter, Math.min(maxForward, hit.t))
  return {
    x: base.x + selfRay.dirX * clampedT,
    y: base.y + selfRay.dirY * clampedT
  }
}

export function computeWallMiterPolygons(walls: Wall[]): Map<string, WallMiterResult> {
  const result = new Map<string, WallMiterResult>()

  for (const wall of walls) {
    const frame = wallTangentAndNormals(wall)
    if (frame.lengthMm < 1e-3) {
      const pt = { x: wall.start.x, y: wall.start.y }
      result.set(wall.id, {
        polygon: [pt, pt, pt, pt],
        leftStart: pt,
        leftEnd: pt,
        rightStart: pt,
        rightEnd: pt,
        leftFaceLengthMm: 0,
        rightFaceLengthMm: 0
      })
      continue
    }

    const computePair = (vertex: Point2D, outDirX: number, outDirY: number) => {
      const selfRay: OutgoingRay = {
        wallId: wall.id,
        dirX: outDirX,
        dirY: outDirY,
        angle: Math.atan2(outDirY, outDirX),
        thicknessMm: wall.thicknessMm
      }
      const neighbors = collectRaysAtVertex(vertex, wall.id, walls)
      if (neighbors.length === 0) {
        return {
          outLeft: computeEndpointMiter(vertex, selfRay, null, 'left', frame.lengthMm),
          outRight: computeEndpointMiter(vertex, selfRay, null, 'right', frame.lengthMm)
        }
      }
      const sorted = [selfRay, ...neighbors].sort((a, b) => a.angle - b.angle)
      const selfIdx = sorted.indexOf(selfRay)
      // In +X right / +Y down coords, smaller angle is screen-left of outgoing ray, larger angle is screen-right
      const leftNeighbor = sorted[(selfIdx - 1 + sorted.length) % sorted.length]
      const rightNeighbor = sorted[(selfIdx + 1) % sorted.length]
      return {
        outLeft: computeEndpointMiter(vertex, selfRay, leftNeighbor, 'left', frame.lengthMm),
        outRight: computeEndpointMiter(vertex, selfRay, rightNeighbor, 'right', frame.lengthMm)
      }
    }

    const startPair = computePair(wall.start, frame.tx, frame.ty)
    const endPair = computePair(wall.end, -frame.tx, -frame.ty)

    const leftStart = startPair.outLeft
    const rightStart = startPair.outRight
    // At end, outDir = -t, so outgoing left corresponds to wall's right face and outgoing right to wall's left face
    const leftEnd = endPair.outRight
    const rightEnd = endPair.outLeft

    result.set(wall.id, {
      polygon: [leftStart, leftEnd, rightEnd, rightStart],
      leftStart,
      leftEnd,
      rightStart,
      rightEnd,
      leftFaceLengthMm: dist(leftStart, leftEnd),
      rightFaceLengthMm: dist(rightStart, rightEnd)
    })
  }

  return result
}

export function validateOpeningOnWall(
  opening: Pick<Opening, 'offsetMm' | 'widthMm' | 'heightMm' | 'sillHeightMm'>,
  wall: Wall,
  floorCeilingHeightMm: number
): { valid: boolean; reason?: string } {
  const len = wallLengthMm(wall)
  if (len <= 0) {
    return { valid: false, reason: 'Wall has zero length.' }
  }
  if (!Number.isFinite(opening.widthMm) || opening.widthMm <= 0) {
    return { valid: false, reason: 'Opening width must be greater than zero.' }
  }
  if (!Number.isFinite(opening.heightMm) || opening.heightMm <= 0) {
    return { valid: false, reason: 'Opening height must be greater than zero.' }
  }
  if (!Number.isFinite(opening.offsetMm) || opening.offsetMm < 0) {
    return { valid: false, reason: 'Opening offset cannot be negative.' }
  }
  if (!Number.isFinite(opening.sillHeightMm) || opening.sillHeightMm < 0) {
    return { valid: false, reason: 'Sill height cannot be negative.' }
  }
  if (opening.offsetMm + opening.widthMm > len + 1e-6) {
    return {
      valid: false,
      reason: `Opening extends past wall length (${roundMm(len)} mm).`
    }
  }
  const wallHeight = wall.heightMm ?? floorCeilingHeightMm
  if (opening.sillHeightMm + opening.heightMm > wallHeight + 1e-6) {
    return {
      valid: false,
      reason: `Opening exceeds wall height (${roundMm(wallHeight)} mm).`
    }
  }
  return { valid: true }
}

interface SubSegment {
  a: Point2D
  b: Point2D
  thicknessMm: number
}

interface GraphEdge {
  u: number
  v: number
  thicknessMm: number
}

interface HalfEdge {
  id: number
  from: number
  to: number
  twin: number
  thicknessMm: number
  angle: number
  visited: boolean
}

function splitWallCenterlines(walls: Wall[]): SubSegment[] {
  const valid = walls.filter((w) => wallLengthMm(w) >= 1)
  const splits: number[][] = valid.map(() => [0, 1])

  for (let i = 0; i < valid.length; i++) {
    const wi = valid[i]
    const li = wallLengthMm(wi)
    const dix = wi.end.x - wi.start.x
    const diy = wi.end.y - wi.start.y
    const tiTol = EPS_MM / li

    for (let j = i + 1; j < valid.length; j++) {
      const wj = valid[j]
      const lj = wallLengthMm(wj)
      const djx = wj.end.x - wj.start.x
      const djy = wj.end.y - wj.start.y
      const tjTol = EPS_MM / lj

      // Endpoint projections handle T-junctions and near-colinear overlaps
      const piStart = pointToSegmentProjection(wj.start, wi.start, wi.end)
      if (piStart.perpDist <= EPS_MM) splits[i].push(piStart.t)
      const piEnd = pointToSegmentProjection(wj.end, wi.start, wi.end)
      if (piEnd.perpDist <= EPS_MM) splits[i].push(piEnd.t)

      const pjStart = pointToSegmentProjection(wi.start, wj.start, wj.end)
      if (pjStart.perpDist <= EPS_MM) splits[j].push(pjStart.t)
      const pjEnd = pointToSegmentProjection(wi.end, wj.start, wj.end)
      if (pjEnd.perpDist <= EPS_MM) splits[j].push(pjEnd.t)

      // Crossing segment intersection
      const hit = intersectLines(wi.start, dix, diy, wj.start, djx, djy)
      if (
        hit &&
        hit.t >= -tiTol &&
        hit.t <= 1 + tiTol &&
        hit.u >= -tjTol &&
        hit.u <= 1 + tjTol
      ) {
        splits[i].push(Math.max(0, Math.min(1, hit.t)))
        splits[j].push(Math.max(0, Math.min(1, hit.u)))
      }
    }
  }

  const segments: SubSegment[] = []
  for (let i = 0; i < valid.length; i++) {
    const w = valid[i]
    const len = wallLengthMm(w)
    const sortedT = splits[i].sort((a, b) => a - b)
    const uniqueT: number[] = [sortedT[0]]
    for (let k = 1; k < sortedT.length; k++) {
      if ((sortedT[k] - uniqueT[uniqueT.length - 1]) * len > EPS_MM) {
        uniqueT.push(sortedT[k])
      }
    }
    if (uniqueT[uniqueT.length - 1] < 1) {
      if ((1 - uniqueT[uniqueT.length - 1]) * len <= EPS_MM && uniqueT.length > 1) {
        uniqueT[uniqueT.length - 1] = 1
      } else if (uniqueT[uniqueT.length - 1] < 1 - 1e-6) {
        uniqueT.push(1)
      }
    }

    for (let k = 0; k < uniqueT.length - 1; k++) {
      const t0 = uniqueT[k]
      const t1 = uniqueT[k + 1]
      if ((t1 - t0) * len <= EPS_MM) continue
      segments.push({
        a: {
          x: w.start.x + (w.end.x - w.start.x) * t0,
          y: w.start.y + (w.end.y - w.start.y) * t0
        },
        b: {
          x: w.start.x + (w.end.x - w.start.x) * t1,
          y: w.start.y + (w.end.y - w.start.y) * t1
        },
        thicknessMm: w.thicknessMm
      })
    }
  }

  return segments
}

interface CycleEdge {
  start: Point2D
  end: Point2D
  thicknessMm: number
}

function collapseColinearCycleEdges(edges: CycleEdge[]): CycleEdge[] {
  let current = edges.slice()
  let changed = true
  while (changed && current.length >= 3) {
    changed = false
    const next: CycleEdge[] = []
    for (let i = 0; i < current.length; i++) {
      const prev = next.length > 0 ? next[next.length - 1] : null
      const curr = current[i]
      if (prev && Math.abs(prev.thicknessMm - curr.thicknessMm) < 1e-3) {
        const l1 = dist(prev.start, prev.end)
        const l2 = dist(curr.start, curr.end)
        if (l1 > 1e-6 && l2 > 1e-6) {
          const d1x = (prev.end.x - prev.start.x) / l1
          const d1y = (prev.end.y - prev.start.y) / l1
          const d2x = (curr.end.x - curr.start.x) / l2
          const d2y = (curr.end.y - curr.start.y) / l2
          if (Math.abs(cross2(d1x, d1y, d2x, d2y)) < 1e-4 && dot2(d1x, d1y, d2x, d2y) > 0.999) {
            prev.end = curr.end
            changed = true
            continue
          }
        }
      }
      next.push({ ...curr })
    }
    if (next.length >= 2) {
      const first = next[0]
      const last = next[next.length - 1]
      if (Math.abs(last.thicknessMm - first.thicknessMm) < 1e-3) {
        const l1 = dist(last.start, last.end)
        const l2 = dist(first.start, first.end)
        if (l1 > 1e-6 && l2 > 1e-6) {
          const d1x = (last.end.x - last.start.x) / l1
          const d1y = (last.end.y - last.start.y) / l1
          const d2x = (first.end.x - first.start.x) / l2
          const d2y = (first.end.y - first.start.y) / l2
          if (Math.abs(cross2(d1x, d1y, d2x, d2y)) < 1e-4 && dot2(d1x, d1y, d2x, d2y) > 0.999) {
            first.start = last.start
            next.pop()
            changed = true
          }
        }
      }
    }
    current = next
  }
  return current
}

function dedupeCloseVertices(points: Point2D[], minDistMm = 0.5): Point2D[] {
  const out: Point2D[] = []
  for (const pt of points) {
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue
    if (out.length === 0 || dist(out[out.length - 1], pt) >= minDistMm) {
      out.push(pt)
    }
  }
  while (out.length > 1 && dist(out[0], out[out.length - 1]) < minDistMm) {
    out.pop()
  }
  return out
}

function insetCycleEdges(rawEdges: CycleEdge[]): Point2D[] | null {
  const edges = collapseColinearCycleEdges(rawEdges)
  const n = edges.length
  if (n < 3) return null

  const dirs = edges.map((e) => {
    const l = dist(e.start, e.end)
    if (l < 1e-6) return { dx: 0, dy: 0, nx: 0, ny: 0, half: e.thicknessMm * 0.5, thickness: e.thicknessMm }
    const dx = (e.end.x - e.start.x) / l
    const dy = (e.end.y - e.start.y) / l
    // Bounded face in +X right / +Y down has positive signed area, so interior is on the right side (-dy, dx)
    return { dx, dy, nx: -dy, ny: dx, half: e.thicknessMm * 0.5, thickness: e.thicknessMm }
  })

  if (dirs.some((d) => d.dx === 0 && d.dy === 0)) return null

  const insetPoints: Point2D[] = []
  for (let i = 0; i < n; i++) {
    const prev = dirs[(i - 1 + n) % n]
    const curr = dirs[i]
    const v = edges[i].start

    const pPrevEnd: Point2D = {
      x: v.x + prev.nx * prev.half,
      y: v.y + prev.ny * prev.half
    }
    const pCurrStart: Point2D = {
      x: v.x + curr.nx * curr.half,
      y: v.y + curr.ny * curr.half
    }

    const turn = cross2(prev.dx, prev.dy, curr.dx, curr.dy)
    const align = dot2(prev.dx, prev.dy, curr.dx, curr.dy)
    if (Math.abs(turn) < 1e-4 && align > 0) {
      if (Math.abs(prev.half - curr.half) < 1e-3) {
        insetPoints.push(pCurrStart)
      } else {
        insetPoints.push(pPrevEnd, pCurrStart)
      }
      continue
    }

    const hit = intersectLines(pPrevEnd, prev.dx, prev.dy, pCurrStart, curr.dx, curr.dy)
    if (!hit) {
      if (turn < 0) {
        insetPoints.push(pPrevEnd, pCurrStart)
      } else {
        insetPoints.push({ x: (pPrevEnd.x + pCurrStart.x) * 0.5, y: (pPrevEnd.y + pCurrStart.y) * 0.5 })
      }
      continue
    }

    const maxMiter = MITER_LIMIT_MULTIPLIER * Math.max(prev.thickness, curr.thickness)
    const miterDist = Math.hypot(hit.x - v.x, hit.y - v.y)

    if (miterDist <= maxMiter) {
      insetPoints.push({ x: hit.x, y: hit.y })
      continue
    }

    // Clamp acute/reflex miter cleanly so corners never spike or produce NaN/Infinity
    const ux = (hit.x - v.x) / miterDist
    const uy = (hit.y - v.y) / miterDist

    if (turn > 0) {
      // Convex acute corner: pull miter back along V -> hit ray so vertex stays strictly inside both centerlines
      insetPoints.push({
        x: v.x + ux * maxMiter,
        y: v.y + uy * maxMiter
      })
    } else {
      // Reflex corner: perpendicular bevel cap at maxMiter distance
      const cap: Point2D = { x: v.x + ux * maxMiter, y: v.y + uy * maxMiter }
      const bevelDirX = -uy
      const bevelDirY = ux
      const b1 = intersectLines(pPrevEnd, prev.dx, prev.dy, cap, bevelDirX, bevelDirY)
      const b2 = intersectLines(pCurrStart, curr.dx, curr.dy, cap, bevelDirX, bevelDirY)
      if (b1 && b2) {
        insetPoints.push({ x: b1.x, y: b1.y }, { x: b2.x, y: b2.y })
      } else {
        insetPoints.push(pPrevEnd, pCurrStart)
      }
    }
  }

  const clean = dedupeCloseVertices(insetPoints)
  if (clean.length < 3) return null
  if (polygonSignedAreaSqMm(clean) <= 100 || hasSelfIntersection(clean)) return null

  const rounded = dedupeCloseVertices(clean.map((p) => ({ x: roundMm(p.x), y: roundMm(p.y) })))
  if (rounded.length >= 3 && polygonSignedAreaSqMm(rounded) > 100 && !hasSelfIntersection(rounded)) {
    return rounded
  }

  return clean
}

function stripBridgeSpikes(cycle: HalfEdge[]): HalfEdge[] {
  const stack: HalfEdge[] = []
  for (const he of cycle) {
    if (stack.length > 0 && stack[stack.length - 1].twin === he.id) {
      stack.pop()
    } else {
      stack.push(he)
    }
  }
  while (stack.length >= 2 && stack[0].twin === stack[stack.length - 1].id) {
    stack.shift()
    stack.pop()
  }
  return stack
}

export function detectClosedRooms(walls: Wall[]): DetectedRoom[] {
  const subSegments = splitWallCenterlines(walls)
  if (subSegments.length < 3) return []

  const vertices: Point2D[] = []
  const getVertexId = (pt: Point2D): number => {
    for (let i = 0; i < vertices.length; i++) {
      if (dist(vertices[i], pt) <= EPS_MM) return i
    }
    vertices.push({ x: pt.x, y: pt.y })
    return vertices.length - 1
  }

  const edgeMap = new Map<string, GraphEdge>()
  for (const seg of subSegments) {
    const u = getVertexId(seg.a)
    const v = getVertexId(seg.b)
    if (u === v) continue
    const lo = Math.min(u, v)
    const hi = Math.max(u, v)
    const key = `${lo}:${hi}`
    const existing = edgeMap.get(key)
    if (existing) {
      existing.thicknessMm = Math.max(existing.thicknessMm, seg.thicknessMm)
    } else {
      edgeMap.set(key, { u: lo, v: hi, thicknessMm: seg.thicknessMm })
    }
  }

  // Iteratively prune degree-1 spurs so interior stub walls do not distort room polygons
  const adjacency = new Map<number, Set<string>>()
  const addAdj = (vid: number, key: string) => {
    let set = adjacency.get(vid)
    if (!set) {
      set = new Set()
      adjacency.set(vid, set)
    }
    set.add(key)
  }
  for (const [key, e] of edgeMap) {
    addAdj(e.u, key)
    addAdj(e.v, key)
  }

  const queue: number[] = []
  for (const [vid, set] of adjacency) {
    if (set.size <= 1) queue.push(vid)
  }
  while (queue.length > 0) {
    const vid = queue.pop()!
    const set = adjacency.get(vid)
    if (!set || set.size === 0) continue
    for (const key of Array.from(set)) {
      const e = edgeMap.get(key)
      if (!e) continue
      edgeMap.delete(key)
      adjacency.get(e.u)?.delete(key)
      adjacency.get(e.v)?.delete(key)
      const other = e.u === vid ? e.v : e.u
      if ((adjacency.get(other)?.size ?? 0) === 1) {
        queue.push(other)
      }
    }
  }

  if (edgeMap.size < 3) return []

  const halfEdges: HalfEdge[] = []
  const outgoing = new Map<number, HalfEdge[]>()
  const pushOutgoing = (he: HalfEdge) => {
    let list = outgoing.get(he.from)
    if (!list) {
      list = []
      outgoing.set(he.from, list)
    }
    list.push(he)
  }

  for (const e of edgeMap.values()) {
    const pu = vertices[e.u]
    const pv = vertices[e.v]
    const id1 = halfEdges.length
    const id2 = id1 + 1
    const h1: HalfEdge = {
      id: id1,
      from: e.u,
      to: e.v,
      twin: id2,
      thicknessMm: e.thicknessMm,
      angle: Math.atan2(pv.y - pu.y, pv.x - pu.x),
      visited: false
    }
    const h2: HalfEdge = {
      id: id2,
      from: e.v,
      to: e.u,
      twin: id1,
      thicknessMm: e.thicknessMm,
      angle: Math.atan2(pu.y - pv.y, pu.x - pv.x),
      visited: false
    }
    halfEdges.push(h1, h2)
    pushOutgoing(h1)
    pushOutgoing(h2)
  }

  const outIndex = new Map<number, number>()
  for (const list of outgoing.values()) {
    list.sort((a, b) => a.angle - b.angle)
    for (let i = 0; i < list.length; i++) {
      outIndex.set(list[i].id, i)
    }
  }

  const rooms: DetectedRoom[] = []
  const maxSteps = halfEdges.length + 1

  for (const startHe of halfEdges) {
    if (startHe.visited) continue
    const cycle: HalfEdge[] = []
    let curr: HalfEdge | undefined = startHe
    let closed = false

    for (let step = 0; step < maxSteps && curr; step++) {
      if (curr.visited) {
        closed = curr.id === startHe.id
        break
      }
      curr.visited = true
      cycle.push(curr)

      const list = outgoing.get(curr.to)
      const twinIdx = outIndex.get(curr.twin)
      if (!list || list.length === 0 || twinIdx === undefined) break
      // Hug the right side tightly (+X right, +Y down): step backward around sorted outgoing angles
      curr = list[(twinIdx - 1 + list.length) % list.length]
    }

    if (!closed || cycle.length < 3) continue
    const stripped = stripBridgeSpikes(cycle)
    if (stripped.length < 3) continue

    const centerlinePoly = stripped.map((he) => vertices[he.from])
    // Bounded faces have positive signed area; unbounded outer face(s) have negative signed area
    if (polygonSignedAreaSqMm(centerlinePoly) <= 100) continue

    const cycleEdges: CycleEdge[] = stripped.map((he) => ({
      start: vertices[he.from],
      end: vertices[he.to],
      thicknessMm: he.thicknessMm
    }))

    const inset = insetCycleEdges(cycleEdges)
    if (!inset) continue

    rooms.push({
      polygon: inset,
      areaSqMm: Math.round(polygonAreaSqMm(inset)),
      perimeterMm: Math.round(polygonPerimeterMm(inset)),
      centroid: polygonCentroid(inset)
    })
  }

  rooms.sort((a, b) => a.centroid.y - b.centroid.y || a.centroid.x - b.centroid.x)
  return rooms
}

export function computeUtilityPositionOnWall(
  wall: Wall,
  wallOffsetMm: number,
  wallSide: 'left' | 'right'
): Point2D {
  const frame = wallTangentAndNormals(wall)
  if (frame.lengthMm === 0) {
    return { x: roundMm(wall.start.x), y: roundMm(wall.start.y) }
  }
  const offset = Math.max(0, Math.min(frame.lengthMm, wallOffsetMm))
  const half = wall.thicknessMm * 0.5
  const nx = wallSide === 'left' ? frame.leftNx : frame.rightNx
  const ny = wallSide === 'left' ? frame.leftNy : frame.rightNy
  return {
    x: roundMm(wall.start.x + frame.tx * offset + nx * half),
    y: roundMm(wall.start.y + frame.ty * offset + ny * half)
  }
}

export function projectUtilityOntoWall(
  pt: Point2D,
  wall: Wall,
  side?: 'left' | 'right'
): { x: number; y: number; wallOffsetMm: number; wallSide: 'left' | 'right' } {
  const frame = wallTangentAndNormals(wall)
  if (frame.lengthMm === 0) {
    return {
      x: roundMm(wall.start.x),
      y: roundMm(wall.start.y),
      wallOffsetMm: 0,
      wallSide: side ?? 'left'
    }
  }
  const rx = pt.x - wall.start.x
  const ry = pt.y - wall.start.y
  const rawOffset = dot2(rx, ry, frame.tx, frame.ty)
  const wallOffsetMm = roundMm(Math.max(0, Math.min(frame.lengthMm, rawOffset)))
  const distLeft = dot2(rx, ry, frame.leftNx, frame.leftNy)
  const wallSide: 'left' | 'right' = side ?? (distLeft >= 0 ? 'left' : 'right')
  const pos = computeUtilityPositionOnWall(wall, wallOffsetMm, wallSide)
  return { x: pos.x, y: pos.y, wallOffsetMm, wallSide }
}

function raySegmentHitT(origin: Point2D, dirX: number, dirY: number, a: Point2D, b: Point2D): number | null {
  const sx = b.x - a.x
  const sy = b.y - a.y
  const denom = cross2(dirX, dirY, sx, sy)
  if (Math.abs(denom) < PARALLEL_EPS) return null
  const rx = a.x - origin.x
  const ry = a.y - origin.y
  const t = cross2(rx, ry, sx, sy) / denom
  const u = cross2(rx, ry, dirX, dirY) / denom
  if (t >= 0 && u >= -1e-6 && u <= 1 + 1e-6 && Number.isFinite(t)) {
    return t
  }
  return null
}

function furnitureCorners(item: FurnitureItem): Point2D[] {
  const rad = (item.rotationDeg * Math.PI) / 180
  const ux = Math.cos(rad)
  const uy = Math.sin(rad)
  const vx = -uy
  const vy = ux
  const hw = item.widthMm * 0.5
  const hd = item.depthMm * 0.5
  return [
    { x: item.x - ux * hw - vx * hd, y: item.y - uy * hw - vy * hd },
    { x: item.x + ux * hw - vx * hd, y: item.y + uy * hw - vy * hd },
    { x: item.x + ux * hw + vx * hd, y: item.y + uy * hw + vy * hd },
    { x: item.x - ux * hw + vx * hd, y: item.y - uy * hw + vy * hd }
  ]
}

export function computeFurnitureClearances(
  item: FurnitureItem,
  walls: Wall[],
  furniture: FurnitureItem[]
): FurnitureClearance[] {
  const rad = (item.rotationDeg * Math.PI) / 180
  // Local +X is right, local +Y is front (clockwise rotation in +X right, +Y down screen coords)
  const rightX = Math.cos(rad)
  const rightY = Math.sin(rad)
  const frontX = -rightY
  const frontY = rightX
  const hw = item.widthMm * 0.5
  const hd = item.depthMm * 0.5

  const itemBottom = item.elevationMm
  const itemTop = item.elevationMm + item.heightMm

  const wallMiters = computeWallMiterPolygons(walls)
  const obstaclePolys: Point2D[][] = []
  for (const wall of walls) {
    const miter = wallMiters.get(wall.id)
    if (miter && wallLengthMm(wall) > 0) {
      obstaclePolys.push(miter.polygon)
    }
  }
  for (const other of furniture) {
    if (other.id === item.id) continue
    const otherBottom = other.elevationMm
    const otherTop = other.elevationMm + other.heightMm
    if (otherTop <= itemBottom || itemTop <= otherBottom) continue
    obstaclePolys.push(furnitureCorners(other))
  }

  const sides: Array<{
    side: 'front' | 'back' | 'left' | 'right'
    from: Point2D
    dirX: number
    dirY: number
  }> = [
    { side: 'front', from: { x: item.x + frontX * hd, y: item.y + frontY * hd }, dirX: frontX, dirY: frontY },
    { side: 'back', from: { x: item.x - frontX * hd, y: item.y - frontY * hd }, dirX: -frontX, dirY: -frontY },
    { side: 'left', from: { x: item.x - rightX * hw, y: item.y - rightY * hw }, dirX: -rightX, dirY: -rightY },
    { side: 'right', from: { x: item.x + rightX * hw, y: item.y + rightY * hw }, dirX: rightX, dirY: rightY }
  ]

  const clearances: FurnitureClearance[] = []
  for (const s of sides) {
    let minT = Infinity
    for (const poly of obstaclePolys) {
      if (pointInPolygon(s.from, poly)) {
        minT = 0
        break
      }
      for (let i = 0; i < poly.length; i++) {
        const hitT = raySegmentHitT(s.from, s.dirX, s.dirY, poly[i], poly[(i + 1) % poly.length])
        if (hitT !== null && hitT < minT) {
          minT = hitT
        }
      }
    }
    if (Number.isFinite(minT)) {
      clearances.push({
        side: s.side,
        distanceMm: roundMm(minT),
        from: { x: roundMm(s.from.x), y: roundMm(s.from.y) },
        to: { x: roundMm(s.from.x + s.dirX * minT), y: roundMm(s.from.y + s.dirY * minT) }
      })
    }
  }

  return clearances
}
