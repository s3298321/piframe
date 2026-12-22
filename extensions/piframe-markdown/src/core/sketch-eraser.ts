import type { SketchData, SketchMark, SketchPoint } from '../shared/types'
import { arrowHead, sketchCircle } from './sketch'

function distanceToSegment([x, y]: SketchPoint, a: SketchPoint, b: SketchPoint): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const lengthSquared = dx * dx + dy * dy
  const t = lengthSquared ? Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / lengthSquared)) : 0
  return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy)
}

function side(a: SketchPoint, b: SketchPoint, p: SketchPoint): number {
  return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
}

/** Both strokes have round caps and joins, so centerlines can be up to the sum of radii apart. */
function segmentsTouch(a: SketchPoint, b: SketchPoint, c: SketchPoint, d: SketchPoint, reach: number): boolean {
  for (const axis of [0, 1] as const) {
    if (
      Math.min(a[axis], b[axis]) > Math.max(c[axis], d[axis]) + reach ||
      Math.min(c[axis], d[axis]) > Math.max(a[axis], b[axis]) + reach
    ) {
      return false
    }
  }
  if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true
  return (
    distanceToSegment(a, c, d) <= reach ||
    distanceToSegment(b, c, d) <= reach ||
    distanceToSegment(c, a, b) <= reach ||
    distanceToSegment(d, a, b) <= reach
  )
}

interface TraceChunk {
  points: SketchPoint[]
  left: number
  right: number
  top: number
  bottom: number
}

/** Index short runs of the gesture once so distant marks skip whole portions of a long drag. */
function groupTrace(trace: SketchPoint[]): TraceChunk[] {
  const chunks: TraceChunk[] = []
  for (let i = 0; i < trace.length; i += 32) {
    const points = trace.slice(Math.max(0, i - 1), i + 32)
    const xs = points.map((p) => p[0])
    const ys = points.map((p) => p[1])
    chunks.push({
      points,
      left: Math.min(...xs),
      right: Math.max(...xs),
      top: Math.min(...ys),
      bottom: Math.max(...ys)
    })
  }
  return chunks
}

function nearTrace(
  chunks: TraceChunk[],
  left: number,
  top: number,
  right: number,
  bottom: number,
  touches: (start: SketchPoint, end: SketchPoint) => boolean
): boolean {
  return chunks.some((chunk) => {
    if (chunk.right < left || chunk.left > right || chunk.bottom < top || chunk.top > bottom) return false
    for (let i = chunk.points.length === 1 ? 0 : 1; i < chunk.points.length; i++) {
      if (touches(chunk.points[i - 1] ?? chunk.points[i]!, chunk.points[i]!)) return true
    }
    return false
  })
}

function touchesTrace(mark: SketchMark, chunks: TraceChunk[], width: number): boolean {
  const reach = (width + mark.width) / 2
  let outline = mark.points
  const [a, b] = outline

  if (mark.kind === 'circle' && a && b) {
    const { cx, cy, r } = sketchCircle(a, b)
    const center: SketchPoint = [cx, cy]
    const outer = r + reach
    return (
      r > 0 &&
      nearTrace(chunks, cx - outer, cy - outer, cx + outer, cy + outer, (start, end) => {
        return (
          distanceToSegment(center, start, end) <= outer &&
          Math.max(Math.hypot(start[0] - cx, start[1] - cy), Math.hypot(end[0] - cx, end[1] - cy)) >= r - reach
        )
      })
    )
  }

  if (mark.kind === 'rectangle' && a && b) {
    if (a[0] === b[0] || a[1] === b[1]) return false
    outline = [a, [b[0], a[1]], b, [a[0], b[1]], a]
  } else if (mark.kind === 'arrow' && a && b) {
    const [left, right] = arrowHead(a, b, mark.width)
    outline = [a, b, left, b, right]
  }

  return outline.some((end, i) => {
    const start = outline[i - 1] ?? end
    return nearTrace(
      chunks,
      Math.min(start[0], end[0]) - reach,
      Math.min(start[1], end[1]) - reach,
      Math.max(start[0], end[0]) + reach,
      Math.max(start[1], end[1]) + reach,
      (p, q) => segmentsTouch(start, end, p, q, reach)
    )
  })
}

/** Erase all marks intersected by a multi-point eraser drag trace. */
export function eraseSketchMarks(original: SketchData, trace: SketchPoint[], width: number): SketchData {
  if (!trace.length) return original
  const chunks = groupTrace(trace)
  const marks = original.marks.filter((mark) => !touchesTrace(mark, chunks, width))
  return marks.length === original.marks.length ? original : { ...original, marks }
}

/** Erase all marks intersected by a single point or a drag trace of points. */
export function eraseMarksAtPoint(
  original: SketchData,
  pointOrTrace: SketchPoint | SketchPoint[],
  width: number
): SketchData {
  if (!Array.isArray(pointOrTrace) || pointOrTrace.length === 0) return original
  const trace: SketchPoint[] =
    typeof pointOrTrace[0] === 'number'
      ? [pointOrTrace as SketchPoint]
      : (pointOrTrace as SketchPoint[])
  return eraseSketchMarks(original, trace, width)
}
