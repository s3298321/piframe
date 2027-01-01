/**
 * Pure ordering, hidden-slot preservation, and drag geometry helpers for LeftRibbon.
 */

import type { PiframeWorkspaceContribution } from '@shared/types'

export const FILES_RIBBON_KEY = 'files'

export interface RibbonItemDescriptor {
  key: string
  workspaceId: string
  label: string
  iconUrl?: string
  hideable: boolean
}

export function getRibbonWorkspaceKey(
  ws: Pick<PiframeWorkspaceContribution, 'extensionId' | 'id'>
): string {
  return `${ws.extensionId}:${ws.id}`
}

/**
 * Resolves the ordered list of visible top-group ribbon items (default Files + visible
 * extension workspaces). Known keys from `savedOrder` come first in saved order; any
 * remaining visible items (including newly installed extensions or an omitted `'files'`)
 * append in their natural default order.
 */
export function buildOrderedRibbonItems(
  workspaces: PiframeWorkspaceContribution[],
  hiddenKeys: ReadonlyArray<string>,
  savedOrder: ReadonlyArray<string>
): RibbonItemDescriptor[] {
  const hiddenSet = new Set(hiddenKeys)
  const defaultItems: RibbonItemDescriptor[] = [
    {
      key: FILES_RIBBON_KEY,
      workspaceId: 'files',
      label: 'Files',
      hideable: false
    }
  ]

  for (const ws of workspaces) {
    const key = getRibbonWorkspaceKey(ws)
    if (hiddenSet.has(key)) continue
    defaultItems.push({
      key,
      workspaceId: ws.id,
      label: ws.label,
      iconUrl: ws.iconUrl,
      hideable: true
    })
  }

  if (savedOrder.length === 0) return defaultItems

  const byKey = new Map<string, RibbonItemDescriptor>()
  for (const item of defaultItems) {
    byKey.set(item.key, item)
  }

  const ordered: RibbonItemDescriptor[] = []
  const placed = new Set<string>()
  for (const key of savedOrder) {
    if (placed.has(key)) continue
    const item = byKey.get(key)
    if (!item) continue
    ordered.push(item)
    placed.add(key)
  }

  for (const item of defaultItems) {
    if (!placed.has(item.key)) {
      ordered.push(item)
      placed.add(item.key)
    }
  }

  return ordered
}

/**
 * Splices a reordered list of visible keys back into the full persisted order so that
 * hidden workspaces and keys for extensions not installed in this project retain their
 * saved slots.
 */
export function spliceVisibleRibbonOrder(
  savedOrder: ReadonlyArray<string>,
  visibleKeysBefore: ReadonlyArray<string>,
  visibleKeysAfter: ReadonlyArray<string>
): string[] {
  const merged: string[] = []
  const seen = new Set<string>()
  for (const key of savedOrder) {
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(key)
  }
  for (const key of visibleKeysBefore) {
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(key)
  }

  const visibleBeforeSet = new Set(visibleKeysBefore)
  let nextIdx = 0
  return merged.map((key) => {
    if (!visibleBeforeSet.has(key)) return key
    const replacement = visibleKeysAfter[nextIdx]
    nextIdx += 1
    return replacement ?? key
  })
}

/**
 * Computes the clamped target slot index for a dragged ribbon item given its vertical
 * displacement and uniform slot pitch.
 */
export function computeDragTargetIndex(
  fromIndex: number,
  clampedDeltaY: number,
  slotPitch: number,
  itemCount: number
): number {
  if (itemCount <= 1 || slotPitch <= 0) return fromIndex
  const raw = Math.round(fromIndex + clampedDeltaY / slotPitch)
  return Math.max(0, Math.min(itemCount - 1, raw))
}

/**
 * Computes the vertical CSS shift (px) for a non-dragged sibling at `index` while the
 * item from `fromIndex` hovers over `targetIndex`.
 */
export function computeSiblingShift(
  index: number,
  fromIndex: number,
  targetIndex: number,
  slotPitch: number
): number {
  if (index === fromIndex || fromIndex === targetIndex) return 0
  if (fromIndex < targetIndex && index > fromIndex && index <= targetIndex) {
    return -slotPitch
  }
  if (fromIndex > targetIndex && index >= targetIndex && index < fromIndex) {
    return slotPitch
  }
  return 0
}
