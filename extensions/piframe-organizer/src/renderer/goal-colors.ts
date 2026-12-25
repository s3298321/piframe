/**
 * Deterministic, collision-avoiding color assignment for Strategic Goals and
 * single-row association overflow measurement helpers.
 */

export const GOAL_COLOR_COUNT = 14

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/**
 * Assigns each strategic goal ID a palette index in `[0, GOAL_COLOR_COUNT - 1]`.
 *
 * Uses the complete set of known goal IDs (unlocked + locked) sorted by ID so:
 * - Up to `GOAL_COLOR_COUNT` goals are guaranteed distinct colors with zero collisions.
 * - Colors remain completely stable across vault lock/unlock, filtering, and archiving.
 */
export function buildGoalColorMap(
  goals: readonly { id: string }[],
  lockedGoalIds: readonly string[] = []
): Map<string, number> {
  const allIds = Array.from(new Set([...goals.map((g) => g.id), ...lockedGoalIds])).sort((a, b) =>
    a.localeCompare(b)
  )
  const map = new Map<string, number>()
  const used = new Set<number>()

  for (const id of allIds) {
    const preferred = fnv1a32(id) % GOAL_COLOR_COUNT
    if (used.size >= GOAL_COLOR_COUNT) {
      map.set(id, preferred)
      continue
    }
    let idx = preferred
    while (used.has(idx)) {
      idx = (idx + 1) % GOAL_COLOR_COUNT
    }
    used.add(idx)
    map.set(id, idx)
  }

  return map
}

export function getGoalColorIndex(
  goalId: string,
  colorMap?: ReadonlyMap<string, number>
): number {
  const mapped = colorMap?.get(goalId)
  if (mapped !== undefined) return mapped
  return fnv1a32(goalId) % GOAL_COLOR_COUNT
}

/**
 * Computes how many association chips fit on a single row inside `containerWidth`.
 * If not all chips fit, reserves `overflowWidth` (+ one `gapPx`) for the trailing `...`
 * indicator and always keeps at least 1 chip visible (which shrinks/ellipsizes via CSS).
 */
export function computeVisibleAssociationCount(
  chipWidths: readonly number[],
  containerWidth: number,
  gapPx: number,
  overflowWidth: number
): number {
  const total = chipWidths.length
  if (total === 0) return 0
  if (containerWidth <= 0) return total

  let allWidth = 0
  for (let i = 0; i < total; i += 1) {
    allWidth += chipWidths[i]! + (i > 0 ? gapPx : 0)
  }
  if (allWidth <= containerWidth) {
    return total
  }

  const available = containerWidth - overflowWidth - gapPx
  let used = 0
  let count = 0
  for (let i = 0; i < total; i += 1) {
    const nextWidth = chipWidths[i]! + (i > 0 ? gapPx : 0)
    if (used + nextWidth <= available) {
      used += nextWidth
      count += 1
    } else {
      break
    }
  }

  return Math.max(1, Math.min(count, total - 1))
}
