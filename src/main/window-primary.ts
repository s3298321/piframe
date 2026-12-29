import type { WindowContextInfo } from '../shared/types'

export interface PrimaryWindowCandidate {
  windowId: number
  isWorkspace: boolean
  context: WindowContextInfo | undefined
}

/**
 * When the primary workspace window (`isSecondaryWindow === false`) closes while other
 * workspace windows remain open, promotes the earliest surviving workspace window to primary.
 */
export function promotePrimaryWorkspaceWindow(
  closedWindowId: number,
  closedContext: WindowContextInfo | undefined,
  candidates: Iterable<PrimaryWindowCandidate>
): WindowContextInfo | null {
  if (!closedContext || closedContext.isSecondaryWindow) {
    return null
  }

  let earliestCandidate: PrimaryWindowCandidate | null = null
  for (const candidate of candidates) {
    if (candidate.windowId === closedWindowId || !candidate.isWorkspace) {
      continue
    }
    if (candidate.context && !candidate.context.isSecondaryWindow) {
      return null
    }
    if (!earliestCandidate) {
      earliestCandidate = candidate
    }
  }

  if (!earliestCandidate) {
    return null
  }

  return {
    ...(earliestCandidate.context ?? {
      windowId: earliestCandidate.windowId,
      initialWorkspaceId: null
    }),
    windowId: earliestCandidate.windowId,
    isSecondaryWindow: false
  }
}
