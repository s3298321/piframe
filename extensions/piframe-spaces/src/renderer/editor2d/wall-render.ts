/**
 * Pure 2D architectural wall, opening, hatch, finish-edge, and interior-dimension
 * render descriptor builder. Zero React, DOM, or Three.js dependencies.
 */

import {
  computeWallMiterPolygons,
  pointInPolygon,
  wallLengthMm,
  wallTangentAndNormals
} from '../../shared/geometry'
import { WALL_CORE_SPECS } from '../../shared/catalog'
import type {
  Opening,
  OpeningKind,
  Point2D,
  Room,
  SurfaceMaterial,
  Wall
} from '../../shared/types'
import { roundMm } from '../../shared/units'

export interface SvgLineSegment {
  x1: number
  y1: number
  x2: number
  y2: number
  dashed?: boolean
}

export interface OpeningRenderData {
  openingId: string
  wallId: string
  kind: OpeningKind
  offsetMm: number
  widthMm: number
  heightMm: number
  sillHeightMm: number
  swingSide: 'left' | 'right'
  hingeEnd: 'start' | 'end'
  cutoutPolygon: Point2D[]
  cutoutPointsAttr: string
  start: Point2D
  end: Point2D
  frameColor: string
  doorLeaves: SvgLineSegment[]
  swingArcs: string[]
  tracks: SvgLineSegment[]
  sillLines: SvgLineSegment[]
  glassLines: SvgLineSegment[]
  frameJambs: SvgLineSegment[]
}

export interface WallDimensionSegment {
  wallId: string
  side: 'left' | 'right'
  lengthMm: number
  start: Point2D
  end: Point2D
  dimStart: Point2D
  dimEnd: Point2D
  labelPos: Point2D
  angleDeg: number
  normal: Point2D
}

export interface WallRenderData {
  wallId: string
  wall: Wall
  polygon: Point2D[]
  polygonPointsAttr: string
  coreSegments: Point2D[][]
  hatchKind: 'load-bearing' | 'partition'
  fillColor: string
  hatchColor: string
  loadBearing: boolean
  leftEdge: {
    start: Point2D
    end: Point2D
    color: string
    material: SurfaceMaterial
    lengthMm: number
  }
  rightEdge: {
    start: Point2D
    end: Point2D
    color: string
    material: SurfaceMaterial
    lengthMm: number
  }
  openings: OpeningRenderData[]
  dimensions: WallDimensionSegment[]
}

export function pointsToSvgAttr(points: Point2D[]): string {
  return points.map((p) => `${roundCoord(p.x)},${roundCoord(p.y)}`).join(' ')
}

function roundCoord(v: number): number {
  return Math.round(v * 10) / 10
}

function normalizeLabelAngleDeg(dx: number, dy: number): number {
  let deg = (Math.atan2(dy, dx) * 180) / Math.PI
  if (deg > 90) deg -= 180
  if (deg <= -90) deg += 180
  return Math.round(deg * 10) / 10
}

function buildOpeningRenderData(
  wall: Wall,
  opening: Opening,
  len: number,
  tx: number,
  ty: number,
  leftNx: number,
  leftNy: number,
  rightNx: number,
  rightNy: number
): OpeningRenderData {
  const half = wall.thicknessMm * 0.5
  const clampedOffset = Math.max(0, Math.min(len, opening.offsetMm))
  const clampedEnd = Math.max(clampedOffset, Math.min(len, clampedOffset + opening.widthMm))
  const width = clampedEnd - clampedOffset

  const start: Point2D = {
    x: wall.start.x + tx * clampedOffset,
    y: wall.start.y + ty * clampedOffset
  }
  const end: Point2D = {
    x: wall.start.x + tx * clampedEnd,
    y: wall.start.y + ty * clampedEnd
  }

  const leftStart: Point2D = { x: start.x + leftNx * half, y: start.y + leftNy * half }
  const leftEnd: Point2D = { x: end.x + leftNx * half, y: end.y + leftNy * half }
  const rightEnd: Point2D = { x: end.x + rightNx * half, y: end.y + rightNy * half }
  const rightStart: Point2D = { x: start.x + rightNx * half, y: start.y + rightNy * half }
  const cutoutPolygon = [leftStart, leftEnd, rightEnd, rightStart]

  const swingSide: 'left' | 'right' = opening.swingSide ?? 'left'
  const hingeEnd: 'start' | 'end' = opening.hingeEnd ?? 'start'
  const swingNx = swingSide === 'left' ? leftNx : rightNx
  const swingNy = swingSide === 'left' ? leftNy : rightNy
  const faceStart = swingSide === 'left' ? leftStart : rightStart
  const faceEnd = swingSide === 'left' ? leftEnd : rightEnd

  const frameJambs: SvgLineSegment[] = [
    { x1: leftStart.x, y1: leftStart.y, x2: rightStart.x, y2: rightStart.y },
    { x1: leftEnd.x, y1: leftEnd.y, x2: rightEnd.x, y2: rightEnd.y }
  ]
  const doorLeaves: SvgLineSegment[] = []
  const swingArcs: string[] = []
  const tracks: SvgLineSegment[] = []
  const sillLines: SvgLineSegment[] = []
  const glassLines: SvgLineSegment[] = []

  const arcPath = (from: Point2D, to: Point2D, radius: number, dirX: number, dirY: number): string => {
    const cross = dirX * swingNy - dirY * swingNx
    const sweepFlag = cross > 0 ? 1 : 0
    const r = roundMm(radius)
    return `M ${roundCoord(from.x)} ${roundCoord(from.y)} A ${r} ${r} 0 0 ${sweepFlag} ${roundCoord(to.x)} ${roundCoord(to.y)}`
  }

  if (width > 1) {
    switch (opening.kind) {
      case 'door': {
        const hinge = hingeEnd === 'start' ? faceStart : faceEnd
        const closedTip = hingeEnd === 'start' ? faceEnd : faceStart
        const closedDirX = hingeEnd === 'start' ? tx : -tx
        const closedDirY = hingeEnd === 'start' ? ty : -ty
        const openTip: Point2D = {
          x: hinge.x + swingNx * width,
          y: hinge.y + swingNy * width
        }
        doorLeaves.push({ x1: hinge.x, y1: hinge.y, x2: openTip.x, y2: openTip.y })
        swingArcs.push(arcPath(closedTip, openTip, width, closedDirX, closedDirY))
        break
      }
      case 'double-door': {
        const leafLen = width * 0.5
        const mid: Point2D = {
          x: (faceStart.x + faceEnd.x) * 0.5,
          y: (faceStart.y + faceEnd.y) * 0.5
        }
        const openStart: Point2D = {
          x: faceStart.x + swingNx * leafLen,
          y: faceStart.y + swingNy * leafLen
        }
        const openEnd: Point2D = {
          x: faceEnd.x + swingNx * leafLen,
          y: faceEnd.y + swingNy * leafLen
        }
        doorLeaves.push(
          { x1: faceStart.x, y1: faceStart.y, x2: openStart.x, y2: openStart.y },
          { x1: faceEnd.x, y1: faceEnd.y, x2: openEnd.x, y2: openEnd.y }
        )
        swingArcs.push(
          arcPath(mid, openStart, leafLen, tx, ty),
          arcPath(mid, openEnd, leafLen, -tx, -ty)
        )
        break
      }
      case 'sliding-door': {
        const trackOffset = Math.min(half * 0.35, 32)
        const overlap = Math.min(width * 0.1, 60)
        const midT = clampedOffset + width * 0.5
        const aStart = clampedOffset
        const aEnd = Math.min(clampedEnd, midT + overlap * 0.5)
        const bStart = Math.max(clampedOffset, midT - overlap * 0.5)
        const bEnd = clampedEnd
        const guideStart: Point2D = { x: start.x, y: start.y }
        const guideEnd: Point2D = { x: end.x, y: end.y }
        tracks.push(
          { x1: guideStart.x, y1: guideStart.y, x2: guideEnd.x, y2: guideEnd.y, dashed: true },
          {
            x1: wall.start.x + tx * aStart + leftNx * trackOffset,
            y1: wall.start.y + ty * aStart + leftNy * trackOffset,
            x2: wall.start.x + tx * aEnd + leftNx * trackOffset,
            y2: wall.start.y + ty * aEnd + leftNy * trackOffset
          },
          {
            x1: wall.start.x + tx * bStart + rightNx * trackOffset,
            y1: wall.start.y + ty * bStart + rightNy * trackOffset,
            x2: wall.start.x + tx * bEnd + rightNx * trackOffset,
            y2: wall.start.y + ty * bEnd + rightNy * trackOffset
          }
        )
        break
      }
      case 'pocket-door': {
        const pocketDir = hingeEnd === 'start' ? -1 : 1
        const pocketAnchor = hingeEnd === 'start' ? start : end
        const pocketTip: Point2D = {
          x: pocketAnchor.x + tx * pocketDir * Math.min(width * 0.95, 1100),
          y: pocketAnchor.y + ty * pocketDir * Math.min(width * 0.95, 1100)
        }
        const panelEndOffset = hingeEnd === 'start' ? clampedOffset + width * 0.72 : clampedEnd - width * 0.72
        tracks.push(
          { x1: pocketAnchor.x, y1: pocketAnchor.y, x2: pocketTip.x, y2: pocketTip.y, dashed: true },
          {
            x1: pocketAnchor.x,
            y1: pocketAnchor.y,
            x2: wall.start.x + tx * panelEndOffset,
            y2: wall.start.y + ty * panelEndOffset
          }
        )
        break
      }
      case 'window':
      case 'floor-window': {
        const paneOffset = Math.min(half * 0.25, 22)
        sillLines.push(
          { x1: leftStart.x, y1: leftStart.y, x2: leftEnd.x, y2: leftEnd.y },
          { x1: rightStart.x, y1: rightStart.y, x2: rightEnd.x, y2: rightEnd.y }
        )
        glassLines.push(
          {
            x1: start.x + leftNx * paneOffset,
            y1: start.y + leftNy * paneOffset,
            x2: end.x + leftNx * paneOffset,
            y2: end.y + leftNy * paneOffset
          },
          {
            x1: start.x + rightNx * paneOffset,
            y1: start.y + rightNy * paneOffset,
            x2: end.x + rightNx * paneOffset,
            y2: end.y + rightNy * paneOffset
          }
        )
        if (opening.kind === 'floor-window') {
          sillLines.push({
            x1: start.x,
            y1: start.y,
            x2: end.x,
            y2: end.y,
            dashed: true
          })
        }
        break
      }
      case 'archway': {
        sillLines.push(
          { x1: leftStart.x, y1: leftStart.y, x2: leftEnd.x, y2: leftEnd.y, dashed: true },
          { x1: rightStart.x, y1: rightStart.y, x2: rightEnd.x, y2: rightEnd.y, dashed: true }
        )
        break
      }
    }
  }

  return {
    openingId: opening.id,
    wallId: wall.id,
    kind: opening.kind,
    offsetMm: clampedOffset,
    widthMm: width,
    heightMm: opening.heightMm,
    sillHeightMm: opening.sillHeightMm,
    swingSide,
    hingeEnd,
    cutoutPolygon,
    cutoutPointsAttr: pointsToSvgAttr(cutoutPolygon),
    start,
    end,
    frameColor: opening.frameColor ?? 'var(--fg)',
    doorLeaves,
    swingArcs,
    tracks,
    sillLines,
    glassLines,
    frameJambs
  }
}

function buildCoreSegments(
  wall: Wall,
  len: number,
  tx: number,
  ty: number,
  leftNx: number,
  leftNy: number,
  rightNx: number,
  rightNy: number,
  miterPolygon: Point2D[],
  openings: OpeningRenderData[]
): Point2D[][] {
  if (openings.length === 0 || len < 1) {
    return [miterPolygon]
  }
  const [miterLeftStart, miterLeftEnd, miterRightEnd, miterRightStart] = miterPolygon
  const half = wall.thicknessMm * 0.5

  const sorted = openings
    .filter((o) => o.widthMm > 1)
    .sort((a, b) => a.offsetMm - b.offsetMm)
  if (sorted.length === 0) return [miterPolygon]

  // Merge overlapping opening spans so core segments stay clean
  const merged: Array<{ start: number; end: number }> = []
  for (const op of sorted) {
    const s = op.offsetMm
    const e = op.offsetMm + op.widthMm
    const prev = merged[merged.length - 1]
    if (prev && s <= prev.end + 0.5) {
      prev.end = Math.max(prev.end, e)
    } else {
      merged.push({ start: s, end: e })
    }
  }

  const segments: Point2D[][] = []
  let cursor = 0
  for (const span of merged) {
    if (span.start - cursor > 1) {
      const ls =
        cursor === 0
          ? miterLeftStart
          : {
              x: wall.start.x + tx * cursor + leftNx * half,
              y: wall.start.y + ty * cursor + leftNy * half
            }
      const rs =
        cursor === 0
          ? miterRightStart
          : {
              x: wall.start.x + tx * cursor + rightNx * half,
              y: wall.start.y + ty * cursor + rightNy * half
            }
      const le = {
        x: wall.start.x + tx * span.start + leftNx * half,
        y: wall.start.y + ty * span.start + leftNy * half
      }
      const re = {
        x: wall.start.x + tx * span.start + rightNx * half,
        y: wall.start.y + ty * span.start + rightNy * half
      }
      segments.push([ls, le, re, rs])
    }
    cursor = Math.max(cursor, span.end)
  }

  if (len - cursor > 1) {
    const ls = {
      x: wall.start.x + tx * cursor + leftNx * half,
      y: wall.start.y + ty * cursor + leftNy * half
    }
    const rs = {
      x: wall.start.x + tx * cursor + rightNx * half,
      y: wall.start.y + ty * cursor + rightNy * half
    }
    segments.push([ls, miterLeftEnd, miterRightEnd, rs])
  }

  return segments
}

function buildDimensionSegment(
  wall: Wall,
  side: 'left' | 'right',
  start: Point2D,
  end: Point2D,
  lengthMm: number,
  nx: number,
  ny: number
): WallDimensionSegment {
  const offset = Math.max(150, wall.thicknessMm * 0.85)
  const dimStart: Point2D = { x: start.x + nx * offset, y: start.y + ny * offset }
  const dimEnd: Point2D = { x: end.x + nx * offset, y: end.y + ny * offset }
  const labelOffset = offset + 90
  const labelPos: Point2D = {
    x: (start.x + end.x) * 0.5 + nx * labelOffset,
    y: (start.y + end.y) * 0.5 + ny * labelOffset
  }
  return {
    wallId: wall.id,
    side,
    lengthMm: roundMm(lengthMm),
    start,
    end,
    dimStart,
    dimEnd,
    labelPos,
    angleDeg: normalizeLabelAngleDeg(end.x - start.x, end.y - start.y),
    normal: { x: nx, y: ny }
  }
}

export function buildWallRenderData(
  walls: Wall[],
  openings: Opening[],
  rooms?: Room[]
): WallRenderData[] {
  const miters = computeWallMiterPolygons(walls)
  const openingsByWall = new Map<string, Opening[]>()
  for (const op of openings) {
    let list = openingsByWall.get(op.wallId)
    if (!list) {
      list = []
      openingsByWall.set(op.wallId, list)
    }
    list.push(op)
  }

  const results: WallRenderData[] = []

  for (const wall of walls) {
    const frame = wallTangentAndNormals(wall)
    const miter = miters.get(wall.id)
    if (!miter || frame.lengthMm < 1) continue

    const spec = WALL_CORE_SPECS[wall.core.material]
    const hosted = (openingsByWall.get(wall.id) ?? []).slice().sort((a, b) => a.offsetMm - b.offsetMm)
    const openingRenderList = hosted.map((op) =>
      buildOpeningRenderData(
        wall,
        op,
        frame.lengthMm,
        frame.tx,
        frame.ty,
        frame.leftNx,
        frame.leftNy,
        frame.rightNx,
        frame.rightNy
      )
    )

    const coreSegments = buildCoreSegments(
      wall,
      frame.lengthMm,
      frame.tx,
      frame.ty,
      frame.leftNx,
      frame.leftNy,
      frame.rightNx,
      frame.rightNy,
      miter.polygon,
      openingRenderList
    )

    // True net interior face dimension segments
    const dimensions: WallDimensionSegment[] = []
    if (rooms && rooms.length > 0) {
      const leftMid: Point2D = {
        x: (miter.leftStart.x + miter.leftEnd.x) * 0.5 + frame.leftNx * 25,
        y: (miter.leftStart.y + miter.leftEnd.y) * 0.5 + frame.leftNy * 25
      }
      const rightMid: Point2D = {
        x: (miter.rightStart.x + miter.rightEnd.x) * 0.5 + frame.rightNx * 25,
        y: (miter.rightStart.y + miter.rightEnd.y) * 0.5 + frame.rightNy * 25
      }
      const leftInRoom = rooms.some((r) => pointInPolygon(leftMid, r.polygon))
      const rightInRoom = rooms.some((r) => pointInPolygon(rightMid, r.polygon))
      if (leftInRoom) {
        dimensions.push(
          buildDimensionSegment(
            wall,
            'left',
            miter.leftStart,
            miter.leftEnd,
            miter.leftFaceLengthMm,
            frame.leftNx,
            frame.leftNy
          )
        )
      }
      if (rightInRoom) {
        dimensions.push(
          buildDimensionSegment(
            wall,
            'right',
            miter.rightStart,
            miter.rightEnd,
            miter.rightFaceLengthMm,
            frame.rightNx,
            frame.rightNy
          )
        )
      }
    }

    if (dimensions.length === 0) {
      const pickRight = miter.rightFaceLengthMm + 1 < miter.leftFaceLengthMm
      dimensions.push(
        pickRight
          ? buildDimensionSegment(
              wall,
              'right',
              miter.rightStart,
              miter.rightEnd,
              miter.rightFaceLengthMm,
              frame.rightNx,
              frame.rightNy
            )
          : buildDimensionSegment(
              wall,
              'left',
              miter.leftStart,
              miter.leftEnd,
              miter.leftFaceLengthMm,
              frame.leftNx,
              frame.leftNy
            )
      )
    }

    results.push({
      wallId: wall.id,
      wall,
      polygon: miter.polygon,
      polygonPointsAttr: pointsToSvgAttr(miter.polygon),
      coreSegments,
      hatchKind: wall.core.loadBearing ? 'load-bearing' : 'partition',
      fillColor: spec.fillColor,
      hatchColor: spec.hatchColor,
      loadBearing: wall.core.loadBearing,
      leftEdge: {
        start: miter.leftStart,
        end: miter.leftEnd,
        color: wall.leftFinish.color,
        material: wall.leftFinish.material,
        lengthMm: roundMm(miter.leftFaceLengthMm)
      },
      rightEdge: {
        start: miter.rightStart,
        end: miter.rightEnd,
        color: wall.rightFinish.color,
        material: wall.rightFinish.material,
        lengthMm: roundMm(miter.rightFaceLengthMm)
      },
      openings: openingRenderList,
      dimensions
    })
  }

  return results
}
