import { describe, expect, it } from 'vitest'
import { promotePrimaryWorkspaceWindow } from '../../src/main/window-primary'
import type { WindowContextInfo } from '../../src/shared/types'

function makeContext(
  windowId: number,
  isSecondaryWindow: boolean,
  initialWorkspaceId: string | null = null
): WindowContextInfo {
  return { windowId, initialWorkspaceId, isSecondaryWindow }
}

describe('promotePrimaryWorkspaceWindow', () => {
  it('promotes the earliest surviving workspace window when the primary window closes', () => {
    const closed = makeContext(1, false, null)
    const win2 = makeContext(2, true, 'opencourse')
    const win3 = makeContext(3, true, 'files')

    const promoted = promotePrimaryWorkspaceWindow(1, closed, [
      { windowId: 2, isWorkspace: true, context: win2 },
      { windowId: 3, isWorkspace: true, context: win3 }
    ])

    expect(promoted).toEqual({
      windowId: 2,
      initialWorkspaceId: 'opencourse',
      isSecondaryWindow: false
    })
  })

  it('skips non-workspace candidates and promotes the first live workspace window', () => {
    const closed = makeContext(1, false, null)
    const welcome = makeContext(2, true, null)
    const secondary = makeContext(3, true, 'organizer')

    const promoted = promotePrimaryWorkspaceWindow(1, closed, [
      { windowId: 2, isWorkspace: false, context: welcome },
      { windowId: 3, isWorkspace: true, context: secondary }
    ])

    expect(promoted).toEqual({
      windowId: 3,
      initialWorkspaceId: 'organizer',
      isSecondaryWindow: false
    })
  })

  it('returns null when a secondary window closes', () => {
    const closed = makeContext(2, true, 'opencourse')
    const primary = makeContext(1, false, null)
    const secondary = makeContext(3, true, 'files')

    const promoted = promotePrimaryWorkspaceWindow(2, closed, [
      { windowId: 1, isWorkspace: true, context: primary },
      { windowId: 3, isWorkspace: true, context: secondary }
    ])

    expect(promoted).toBeNull()
  })

  it('returns null when no remaining workspace windows exist', () => {
    const closed = makeContext(1, false, null)
    const promoted = promotePrimaryWorkspaceWindow(1, closed, [
      { windowId: 2, isWorkspace: false, context: makeContext(2, true, null) }
    ])

    expect(promoted).toBeNull()
  })

  it('returns null if another surviving workspace window is already primary', () => {
    const closed = makeContext(1, false, null)
    const alreadyPrimary = makeContext(2, false, null)
    const secondary = makeContext(3, true, 'files')

    const promoted = promotePrimaryWorkspaceWindow(1, closed, [
      { windowId: 2, isWorkspace: true, context: alreadyPrimary },
      { windowId: 3, isWorkspace: true, context: secondary }
    ])

    expect(promoted).toBeNull()
  })
})
