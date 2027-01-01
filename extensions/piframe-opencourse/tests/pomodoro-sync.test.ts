import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  advancePomodoro,
  DEFAULT_POMODORO,
  formatPomodoroDuration,
  formatPomodoroTime,
  isPomodoroDurationDraft,
  maskPomodoroDuration,
  normalizePomodoroSettings,
  parsePomodoroDuration,
  type PomodoroState
} from '../src/core/pomodoro'
import activate from '../src/main/index'
import { PomodoroTimer } from '../src/main/pomodoro'
import {
  EVENT_POMODORO_CHANGED,
  EXTENSION_ID,
  type BackendRpcHandler,
  type PiframeMainContext
} from '../src/shared/types'

describe('Pomodoro core helpers', () => {
  it('normalizes invalid persisted durations independently and parses/masks MM:SS', () => {
    expect(normalizePomodoroSettings(null)).toEqual(DEFAULT_POMODORO)
    expect(normalizePomodoroSettings({ studyMinutes: 50, breakMinutes: 10 })).toEqual({
      studyMinutes: 50,
      breakMinutes: 10
    })
    for (const value of [0, -1, 181, NaN, Infinity, '20', 1.5]) {
      expect(normalizePomodoroSettings({ studyMinutes: value, breakMinutes: 10 })).toEqual({
        studyMinutes: 40,
        breakMinutes: 10
      })
    }
    expect(advancePomodoro({ phase: 'study', endsAt: 1_000, breakMinutes: 1 }, 61_000)).toEqual({
      phase: 'breakReady',
      breakMinutes: 1
    })
    expect(advancePomodoro({ phase: 'break', endsAt: 1_000 }, 1_000)).toEqual({ phase: 'ready' })
    expect(formatPomodoroTime(60_000, 1)).toBe('01:00')
    expect(formatPomodoroTime(60_000, 61_000)).toBe('00:00')
    expect(formatPomodoroDuration(90)).toBe('01:30')
    expect(parsePomodoroDuration('25:30')).toBe(1_530)
    expect(parsePomodoroDuration('180:00')).toBe(10_800)
    for (const value of ['0:00', '180:01', '25', '25:60', '4:5']) {
      expect(parsePomodoroDuration(value)).toBeNull()
    }
    expect(isPomodoroDurationDraft('25:')).toBe(true)
    expect(isPomodoroDurationDraft('4:5')).toBe(true)
    expect(isPomodoroDurationDraft('25:60')).toBe(false)
    expect(maskPomodoroDuration('4', '40')).toBe('40:')
    expect(maskPomodoroDuration('40:00', '2')).toBe('2')
    expect(maskPomodoroDuration('40:', '40')).toBe('40')
  })
})

describe('PomodoroTimer state machine', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const setup = () => {
    const changed = vi.fn()
    const settings = { studyMinutes: 1, breakMinutes: 2 }
    return { changed, settings, timer: new PomodoroTimer(() => settings, changed) }
  }

  it('publishes deadlines without a renderer and snapshots break duration for the active cycle', () => {
    const { timer, changed, settings } = setup()
    timer.command({ action: 'start', revision: 0 })
    expect(timer.get().cycle).toEqual({ phase: 'study', endsAt: 61_000, breakMinutes: 2 })
    settings.studyMinutes = 3
    settings.breakMinutes = 4
    vi.advanceTimersByTime(60_000)
    expect(changed).toHaveBeenLastCalledWith({
      revision: 2,
      cycle: { phase: 'breakReady', breakMinutes: 2 }
    })
    vi.advanceTimersByTime(600_000)
    timer.command({ action: 'break', revision: 2 })
    expect(timer.get().cycle).toEqual({ phase: 'break', endsAt: 781_000 })
    vi.advanceTimersByTime(120_000)
    expect(changed).toHaveBeenLastCalledWith({ revision: 4, cycle: { phase: 'ready' } })
    expect(timer.command({ action: 'start', revision: 4 }).cycle).toEqual({
      phase: 'study',
      endsAt: 961_000,
      breakMinutes: 4
    })
    timer.dispose()
  })

  it('ignores duplicate and stale revision answers from other windows', () => {
    const { timer } = setup()
    const first = timer.command({ action: 'start', revision: 0 })
    expect(timer.command({ action: 'start', revision: 0 })).toBe(first)
    vi.advanceTimersByTime(60_000)
    const invitation = timer.get()
    expect(timer.command({ action: 'stop', revision: first.revision })).toBe(invitation)
    const rest = timer.command({ action: 'break', revision: invitation.revision })
    expect(timer.command({ action: 'dismiss', revision: invitation.revision })).toBe(rest)
    timer.reset()
    expect(timer.command({ action: 'start', revision: rest.revision }).cycle.phase).toBe('idle')
    vi.advanceTimersByTime(120_000)
    expect(timer.get().cycle.phase).toBe('idle')
    timer.dispose()
  })

  it('honours valid one-off seconds and ignores out-of-range or non-integer values', () => {
    const { timer } = setup()
    expect(timer.command({ action: 'start', revision: 0, seconds: 12 * 60 }).cycle).toEqual({
      phase: 'study',
      endsAt: 721_000,
      breakMinutes: 2
    })
    vi.advanceTimersByTime(12 * 60_000)
    expect(timer.command({ action: 'break', revision: 2, seconds: 90 }).cycle).toEqual({
      phase: 'break',
      endsAt: 811_000
    })
    vi.advanceTimersByTime(90_000)
    expect(timer.command({ action: 'start', revision: 4, seconds: 1.5 }).cycle).toEqual({
      phase: 'study',
      endsAt: 871_000,
      breakMinutes: 2
    })
    timer.dispose()
  })

  it('catches up on system sleep and clears pending timeout on dispose()', () => {
    const { timer, changed } = setup()
    timer.command({ action: 'start', revision: 0 })
    vi.setSystemTime(600_000)
    expect(timer.command({ action: 'stop', revision: 1 }).cycle.phase).toBe('breakReady')
    expect(changed).toHaveBeenCalledTimes(2)

    timer.command({ action: 'break', revision: 2 })
    changed.mockClear()
    timer.dispose()
    vi.advanceTimersByTime(600_000)
    expect(changed).not.toHaveBeenCalled()
  })

  it('reschedules active timeout after mid-session sleep where wall clock jumps past monotonic timer', () => {
    const { timer, changed } = setup()
    // Start 60s study at t=1_000 -> endsAt=61_000 (initial setTimeout armed for 60_000ms)
    timer.command({ action: 'start', revision: 0 })
    changed.mockClear()

    // Simulate macOS sleep: wall clock jumps +40s to t=41_000 while libuv timer wheel stays paused
    vi.setSystemTime(41_000)
    timer.syncClock()
    expect(timer.get().cycle.phase).toBe('study')
    expect(changed).not.toHaveBeenCalled()

    // Only 20s remain until endsAt=61_000; rescheduled timeout must fire at +20s, not +60s
    vi.advanceTimersByTime(20_000)
    expect(changed).toHaveBeenCalledWith({
      revision: 2,
      cycle: { phase: 'breakReady', breakMinutes: 2 }
    })
    timer.dispose()
  })
})

describe('OpenCourse backend Pomodoro RPCs, settings, and system resume', () => {
  let tempProject: string | null = null

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
  })

  afterEach(() => {
    vi.useRealTimers()
    if (tempProject) {
      rmSync(tempProject, { recursive: true, force: true })
      tempProject = null
    }
  })

  function createHarness(projectPath: string | null) {
    const rpcs = new Map<string, BackendRpcHandler>()
    const emitted: Array<{ event: string; payload?: unknown }> = []
    const userSettings = new Map<string, unknown>()
    const resumeHandlers = new Set<() => void>()

    const ctx: PiframeMainContext = {
      extensionId: EXTENSION_ID,
      extensionDir: '/tmp/ext',
      projectPath,
      registerRpc: (method, handler) => {
        rpcs.set(method, handler)
      },
      emit: (event, payload) => {
        emitted.push({ event, payload })
      },
      settings: {
        getAll: () => Object.fromEntries(userSettings.entries()),
        get: (key) => userSettings.get(key),
        set: (key, value) => {
          userSettings.set(key, value)
        },
        delete: (key) => {
          userSettings.delete(key)
        },
        reset: () => {
          userSettings.clear()
        }
      },
      onSystemResume: (handler) => {
        resumeHandlers.add(handler)
        return () => {
          resumeHandlers.delete(handler)
        }
      }
    }

    const dispose = activate(ctx)
    const call = async <T = unknown>(method: string, params?: unknown): Promise<T> => {
      const fn = rpcs.get(method)
      if (!fn) throw new Error(`Missing RPC: ${method}`)
      return (await fn(params)) as T
    }
    const triggerResume = (): void => {
      for (const fn of [...resumeHandlers]) fn()
    }

    return { call, emitted, userSettings, resumeHandlers, triggerResume, dispose }
  }

  it('registers Pomodoro settings and timer RPCs even without an open project', async () => {
    const h = createHarness(null)
    try {
      expect(await h.call('pomodoro.getSettings')).toEqual({ studyMinutes: 40, breakMinutes: 5 })
      expect(await h.call('pomodoro.setSettings', { studyMinutes: 25, breakMinutes: 5 })).toEqual({
        studyMinutes: 25,
        breakMinutes: 5
      })
      expect(h.userSettings.get('pomodoro')).toEqual({ studyMinutes: 25, breakMinutes: 5 })
      await expect(
        h.call('pomodoro.setSettings', { studyMinutes: 0, breakMinutes: 5 })
      ).rejects.toThrow(/1.*180/i)
      await expect(
        h.call('pomodoro.setSettings', { studyMinutes: 25, breakMinutes: 181 })
      ).rejects.toThrow(/1.*180/i)
    } finally {
      await h.dispose()
    }
  })

  it('broadcasts state changes, catches up on system resume, and cleans up on dispose', async () => {
    tempProject = mkdtempSync(path.join(tmpdir(), 'oc-pomo-'))
    const h = createHarness(tempProject)
    try {
      expect(h.resumeHandlers.size).toBe(1)
      await h.call('pomodoro.setSettings', { studyMinutes: 1, breakMinutes: 2 })
      const started = await h.call<PomodoroState>('pomodoro.command', {
        action: 'start',
        revision: 0
      })
      expect(started.cycle).toEqual({ phase: 'study', endsAt: 70_000, breakMinutes: 2 })
      expect(h.emitted).toContainEqual({ event: EVENT_POMODORO_CHANGED, payload: started })

      // Simulate machine sleep past the study deadline and wake via onSystemResume
      h.emitted.length = 0
      vi.setSystemTime(100_000)
      h.triggerResume()
      expect(h.emitted).toEqual([
        {
          event: EVENT_POMODORO_CHANGED,
          payload: { revision: 2, cycle: { phase: 'breakReady', breakMinutes: 2 } }
        }
      ])

      // Start break then dispose — must unsubscribe resume and cancel timer
      await h.call('pomodoro.command', { action: 'break', revision: 2 })
      h.emitted.length = 0
      await h.dispose()
      expect(h.resumeHandlers.size).toBe(0)
      vi.advanceTimersByTime(600_000)
      expect(h.emitted).toEqual([])
    } finally {
      await h.dispose()
    }
  })
})
