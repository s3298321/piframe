import { describe, expect, it, vi } from 'vitest'
import type { HostNavigationCommand, PiframeNavigationResult } from '../../src/shared/types'
import { WorkspaceNavigationRouter } from '../../src/renderer/navigation/workspace-navigation-router'

type WorkspaceActionCommand = Extract<HostNavigationCommand, { kind: 'workspaceAction' }>

function createHarness(initialWorkspaceId = 'files') {
  let currentWorkspaceId = initialWorkspaceId
  const events: string[] = []
  const switchWorkspace = vi.fn((workspaceId: string) => {
    events.push(`switch:${workspaceId}`)
    currentWorkspaceId = workspaceId
  })
  const resolveCommand = vi.fn((requestId: string, result: PiframeNavigationResult) => {
    events.push(`resolve:${requestId}:${result.ok ? 'ok' : 'err'}`)
  })

  return {
    getCurrentWorkspaceId: () => currentWorkspaceId,
    setCurrentWorkspaceId: (workspaceId: string) => {
      currentWorkspaceId = workspaceId
    },
    switchWorkspace,
    resolveCommand,
    events,
    deps: {
      getCurrentWorkspaceId: () => currentWorkspaceId,
      switchWorkspace,
      resolveCommand
    }
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('WorkspaceNavigationRouter', () => {
  it('invokes an already-mounted parked handler first, switches only after { ok: true }, and resolves with handler result', async () => {
    const router = new WorkspaceNavigationRouter()
    const harness = createHarness('files')

    const handler = vi.fn(async (cmd) => {
      harness.events.push(`handler:${cmd.action}`)
      expect(harness.switchWorkspace).not.toHaveBeenCalled()
      return { ok: true, state: { view: 'draft', courseId: 'c1' } }
    })

    router.registerHandler('piframe-creator', 'creator', handler)

    const cmd: WorkspaceActionCommand = {
      requestId: 'req-1',
      kind: 'workspaceAction',
      extensionId: 'piframe-creator',
      workspaceId: 'creator',
      action: 'openCourse',
      payload: { courseId: 'c1' }
    }

    await router.dispatchWorkspaceAction(cmd, harness.deps)

    expect(handler).toHaveBeenCalledWith({ action: 'openCourse', payload: { courseId: 'c1' } })
    expect(harness.switchWorkspace).toHaveBeenCalledTimes(1)
    expect(harness.switchWorkspace).toHaveBeenCalledWith('creator')
    expect(harness.resolveCommand).toHaveBeenCalledWith('req-1', {
      ok: true,
      state: { view: 'draft', courseId: 'c1' }
    })
    expect(harness.events).toEqual(['handler:openCourse', 'switch:creator', 'resolve:req-1:ok'])
  })

  it('resolves an already-active mounted workspace without triggering a redundant workspace switch', async () => {
    const router = new WorkspaceNavigationRouter()
    const harness = createHarness('creator')

    router.registerHandler('piframe-creator', 'creator', async () => ({
      ok: true,
      state: { section: 'outline' }
    }))

    await router.dispatchWorkspaceAction(
      {
        requestId: 'req-active',
        kind: 'workspaceAction',
        extensionId: 'piframe-creator',
        workspaceId: 'creator',
        action: 'openOutline'
      },
      harness.deps
    )

    expect(harness.switchWorkspace).not.toHaveBeenCalled()
    expect(harness.resolveCommand).toHaveBeenCalledWith('req-active', {
      ok: true,
      state: { section: 'outline' }
    })
  })

  it('does not switch workspace when an already-mounted parked handler rejects', async () => {
    const router = new WorkspaceNavigationRouter()
    const harness = createHarness('files')

    const handler = vi.fn(async () => ({
      ok: false,
      error: 'Unsaved changes.'
    }))
    router.registerHandler('piframe-creator', 'creator', handler)

    await router.dispatchWorkspaceAction(
      {
        requestId: 'req-reject',
        kind: 'workspaceAction',
        extensionId: 'piframe-creator',
        workspaceId: 'creator',
        action: 'openCourse',
        payload: { courseId: 'c2' }
      },
      harness.deps
    )

    expect(handler).toHaveBeenCalledTimes(1)
    expect(harness.switchWorkspace).not.toHaveBeenCalled()
    expect(harness.getCurrentWorkspaceId()).toBe('files')
    expect(harness.resolveCommand).toHaveBeenCalledWith('req-reject', {
      ok: false,
      error: 'Unsaved changes.'
    })
  })

  it('switches immediately on cold-start, buffers the command, and drains async handler on registerHandler', async () => {
    const router = new WorkspaceNavigationRouter()
    const harness = createHarness('files')

    await router.dispatchWorkspaceAction(
      {
        requestId: 'req-cold-1',
        kind: 'workspaceAction',
        extensionId: 'piframe-opencourse',
        workspaceId: 'opencourse',
        action: 'openLesson',
        payload: { lessonId: 'l1' }
      },
      harness.deps
    )

    expect(harness.switchWorkspace).toHaveBeenCalledTimes(1)
    expect(harness.switchWorkspace).toHaveBeenCalledWith('opencourse')
    expect(harness.resolveCommand).not.toHaveBeenCalled()

    let resolveHandler!: (res: PiframeNavigationResult) => void
    const handler = vi.fn(
      () =>
        new Promise<PiframeNavigationResult>((resolve) => {
          resolveHandler = resolve
        })
    )

    router.registerHandler('piframe-opencourse', 'opencourse', handler)
    expect(handler).toHaveBeenCalledTimes(1)
    expect(handler).toHaveBeenCalledWith({ action: 'openLesson', payload: { lessonId: 'l1' } })
    expect(harness.resolveCommand).not.toHaveBeenCalled()

    resolveHandler({ ok: true, state: { lessonId: 'l1', loaded: true } })
    await flushMicrotasks()

    expect(harness.getCurrentWorkspaceId()).toBe('opencourse')
    expect(harness.resolveCommand).toHaveBeenCalledTimes(1)
    expect(harness.resolveCommand).toHaveBeenCalledWith('req-cold-1', {
      ok: true,
      state: { lessonId: 'l1', loaded: true }
    })
  })

  it('rolls back to previous workspace when cold-start handler rejects', async () => {
    const router = new WorkspaceNavigationRouter()
    const harness = createHarness('files')

    await router.dispatchWorkspaceAction(
      {
        requestId: 'req-cold-reject',
        kind: 'workspaceAction',
        extensionId: 'piframe-opencourse',
        workspaceId: 'opencourse',
        action: 'startReview'
      },
      harness.deps
    )

    expect(harness.getCurrentWorkspaceId()).toBe('opencourse')

    router.registerHandler('piframe-opencourse', 'opencourse', async () => ({
      ok: false,
      error: 'No due cards.'
    }))
    await flushMicrotasks()

    expect(harness.switchWorkspace).toHaveBeenNthCalledWith(1, 'opencourse')
    expect(harness.switchWorkspace).toHaveBeenNthCalledWith(2, 'files')
    expect(harness.getCurrentWorkspaceId()).toBe('files')
    expect(harness.resolveCommand).toHaveBeenCalledWith('req-cold-reject', {
      ok: false,
      error: 'No due cards.'
    })
  })

  it('does not override workspace on cold-start rejection if user manually switched away in the meantime', async () => {
    const router = new WorkspaceNavigationRouter()
    const harness = createHarness('files')

    await router.dispatchWorkspaceAction(
      {
        requestId: 'req-cold-manual',
        kind: 'workspaceAction',
        extensionId: 'piframe-opencourse',
        workspaceId: 'opencourse',
        action: 'startReview'
      },
      harness.deps
    )

    // User manually switched to another workspace before mount/handler finished.
    harness.setCurrentWorkspaceId('mail')

    router.registerHandler('piframe-opencourse', 'opencourse', async () => ({
      ok: false,
      error: 'No due cards.'
    }))
    await flushMicrotasks()

    expect(harness.switchWorkspace).toHaveBeenCalledTimes(1)
    expect(harness.getCurrentWorkspaceId()).toBe('mail')
    expect(harness.resolveCommand).toHaveBeenCalledWith('req-cold-manual', {
      ok: false,
      error: 'No due cards.'
    })
  })

  it('supersedes an earlier buffered cold-start request when a newer one arrives before mount completes', async () => {
    const router = new WorkspaceNavigationRouter()
    const harness = createHarness('files')

    await router.dispatchWorkspaceAction(
      {
        requestId: 'req-A',
        kind: 'workspaceAction',
        extensionId: 'piframe-opencourse',
        workspaceId: 'opencourse',
        action: 'openLesson',
        payload: { lessonId: 'A' }
      },
      harness.deps
    )

    await router.dispatchWorkspaceAction(
      {
        requestId: 'req-B',
        kind: 'workspaceAction',
        extensionId: 'piframe-opencourse',
        workspaceId: 'opencourse',
        action: 'openLesson',
        payload: { lessonId: 'B' }
      },
      harness.deps
    )

    expect(harness.resolveCommand).toHaveBeenCalledTimes(1)
    expect(harness.resolveCommand).toHaveBeenCalledWith('req-A', {
      ok: false,
      error: 'Superseded by a newer navigation request.'
    })

    const handler = vi.fn(async (cmd) => ({
      ok: true,
      state: cmd.payload
    }))
    router.registerHandler('piframe-opencourse', 'opencourse', handler)
    await flushMicrotasks()

    expect(handler).toHaveBeenCalledTimes(1)
    expect(handler).toHaveBeenCalledWith({ action: 'openLesson', payload: { lessonId: 'B' } })
    expect(harness.resolveCommand).toHaveBeenCalledTimes(2)
    expect(harness.resolveCommand).toHaveBeenNthCalledWith(2, 'req-B', {
      ok: true,
      state: { lessonId: 'B' }
    })
  })

  it('preserves original previousWorkspaceId for rollback when a superseded cold-start request rejects', async () => {
    const router = new WorkspaceNavigationRouter()
    const harness = createHarness('files')

    await router.dispatchWorkspaceAction(
      {
        requestId: 'req-A',
        kind: 'workspaceAction',
        extensionId: 'piframe-opencourse',
        workspaceId: 'opencourse',
        action: 'openLesson',
        payload: { lessonId: 'A' }
      },
      harness.deps
    )
    expect(harness.getCurrentWorkspaceId()).toBe('opencourse')

    await router.dispatchWorkspaceAction(
      {
        requestId: 'req-B',
        kind: 'workspaceAction',
        extensionId: 'piframe-opencourse',
        workspaceId: 'opencourse',
        action: 'openLesson',
        payload: { lessonId: 'B' }
      },
      harness.deps
    )

    router.registerHandler('piframe-opencourse', 'opencourse', async () => ({
      ok: false,
      error: 'Lesson B missing.'
    }))
    await flushMicrotasks()

    expect(harness.getCurrentWorkspaceId()).toBe('files')
    expect(harness.resolveCommand).toHaveBeenNthCalledWith(2, 'req-B', {
      ok: false,
      error: 'Lesson B missing.'
    })
  })

  it('rolls back and immediately resolves buffered cold-start request on module load error', async () => {
    const router = new WorkspaceNavigationRouter()
    const harness = createHarness('files')

    await router.dispatchWorkspaceAction(
      {
        requestId: 'req-load-fail',
        kind: 'workspaceAction',
        extensionId: 'piframe-broken',
        workspaceId: 'broken',
        action: 'open'
      },
      harness.deps
    )

    expect(harness.getCurrentWorkspaceId()).toBe('broken')
    expect(harness.resolveCommand).not.toHaveBeenCalled()

    router.notifyLoadError(
      'piframe-broken',
      'broken',
      'Failed to fetch dynamically imported module',
      harness.deps
    )

    expect(harness.switchWorkspace).toHaveBeenNthCalledWith(1, 'broken')
    expect(harness.switchWorkspace).toHaveBeenNthCalledWith(2, 'files')
    expect(harness.getCurrentWorkspaceId()).toBe('files')
    expect(harness.resolveCommand).toHaveBeenCalledWith('req-load-fail', {
      ok: false,
      error: 'Failed to fetch dynamically imported module'
    })
  })

  it('fails fast on repeated workspaceAction after a load error without switching or buffering, and recovers on registerHandler', async () => {
    const router = new WorkspaceNavigationRouter()
    const harness = createHarness('files')

    await router.dispatchWorkspaceAction(
      {
        requestId: 'req-load-1',
        kind: 'workspaceAction',
        extensionId: 'piframe-broken',
        workspaceId: 'broken',
        action: 'open'
      },
      harness.deps
    )
    router.notifyLoadError('piframe-broken', 'broken', 'Module syntax error', harness.deps)
    expect(harness.getCurrentWorkspaceId()).toBe('files')

    harness.switchWorkspace.mockClear()
    harness.resolveCommand.mockClear()

    // Second action targeting the workspace parked in loadError must fail fast without switching
    await router.dispatchWorkspaceAction(
      {
        requestId: 'req-load-2',
        kind: 'workspaceAction',
        extensionId: 'piframe-broken',
        workspaceId: 'broken',
        action: 'open'
      },
      harness.deps
    )

    expect(harness.switchWorkspace).not.toHaveBeenCalled()
    expect(harness.getCurrentWorkspaceId()).toBe('files')
    expect(harness.resolveCommand).toHaveBeenCalledTimes(1)
    expect(harness.resolveCommand).toHaveBeenCalledWith('req-load-2', {
      ok: false,
      error: 'Module syntax error'
    })

    // Once a handler registers (e.g. after reload), loadError is cleared and dispatch succeeds
    router.registerHandler('piframe-broken', 'broken', () => ({ ok: true, state: { fixed: true } }))
    harness.resolveCommand.mockClear()

    await router.dispatchWorkspaceAction(
      {
        requestId: 'req-load-3',
        kind: 'workspaceAction',
        extensionId: 'piframe-broken',
        workspaceId: 'broken',
        action: 'open'
      },
      harness.deps
    )

    expect(harness.switchWorkspace).toHaveBeenCalledWith('broken')
    expect(harness.resolveCommand).toHaveBeenCalledWith('req-load-3', {
      ok: true,
      state: { fixed: true }
    })
  })

  it('normalizes void returns to { ok: true } and thrown errors to { ok: false, error }', async () => {
    const router = new WorkspaceNavigationRouter()
    const harness = createHarness('files')

    router.registerHandler('ext-void', 'ws-void', () => undefined)
    router.registerHandler('ext-throw', 'ws-throw', () => {
      throw new Error('boom')
    })

    await router.dispatchWorkspaceAction(
      {
        requestId: 'req-void',
        kind: 'workspaceAction',
        extensionId: 'ext-void',
        workspaceId: 'ws-void',
        action: 'ping'
      },
      harness.deps
    )

    expect(harness.switchWorkspace).toHaveBeenCalledWith('ws-void')
    expect(harness.resolveCommand).toHaveBeenCalledWith('req-void', { ok: true })

    harness.setCurrentWorkspaceId('files')
    harness.switchWorkspace.mockClear()

    await router.dispatchWorkspaceAction(
      {
        requestId: 'req-throw',
        kind: 'workspaceAction',
        extensionId: 'ext-throw',
        workspaceId: 'ws-throw',
        action: 'explode'
      },
      harness.deps
    )

    expect(harness.switchWorkspace).not.toHaveBeenCalled()
    expect(harness.resolveCommand).toHaveBeenCalledWith('req-throw', {
      ok: false,
      error: 'boom'
    })

    // Async rejection on cold-start also rolls back cleanly.
    await router.dispatchWorkspaceAction(
      {
        requestId: 'req-cold-throw',
        kind: 'workspaceAction',
        extensionId: 'ext-cold-throw',
        workspaceId: 'ws-cold-throw',
        action: 'explodeAsync'
      },
      harness.deps
    )
    expect(harness.getCurrentWorkspaceId()).toBe('ws-cold-throw')

    router.registerHandler('ext-cold-throw', 'ws-cold-throw', async () => {
      throw new Error('async boom')
    })
    await flushMicrotasks()

    expect(harness.getCurrentWorkspaceId()).toBe('files')
    expect(harness.resolveCommand).toHaveBeenCalledWith('req-cold-throw', {
      ok: false,
      error: 'async boom'
    })
  })

  it('settles buffered commands on clear() and ignores stale unregister callbacks', async () => {
    const router = new WorkspaceNavigationRouter()
    const harness = createHarness('files')

    const firstHandler = vi.fn(() => ({ ok: true, state: 'first' }))
    const secondHandler = vi.fn(() => ({ ok: true, state: 'second' }))
    const unregisterFirst = router.registerHandler('ext-a', 'ws-a', firstHandler)
    router.registerHandler('ext-a', 'ws-a', secondHandler)

    // Stale unregister from first mount must not remove second handler.
    unregisterFirst()

    await router.dispatchWorkspaceAction(
      {
        requestId: 'req-second',
        kind: 'workspaceAction',
        extensionId: 'ext-a',
        workspaceId: 'ws-a',
        action: 'open'
      },
      harness.deps
    )
    expect(secondHandler).toHaveBeenCalledTimes(1)
    expect(harness.resolveCommand).toHaveBeenCalledWith('req-second', {
      ok: true,
      state: 'second'
    })

    // Buffer a cold-start request, then clear().
    await router.dispatchWorkspaceAction(
      {
        requestId: 'req-buffered',
        kind: 'workspaceAction',
        extensionId: 'ext-b',
        workspaceId: 'ws-b',
        action: 'open'
      },
      harness.deps
    )

    const clearResolve = vi.fn()
    router.clear(clearResolve, 'Project changed.')

    expect(clearResolve).toHaveBeenCalledTimes(1)
    expect(clearResolve).toHaveBeenCalledWith('req-buffered', {
      ok: false,
      error: 'Project changed.'
    })
  })
})
