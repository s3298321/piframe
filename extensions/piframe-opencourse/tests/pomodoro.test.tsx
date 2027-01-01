// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PomodoroCommand, PomodoroSettings, PomodoroState } from '../src/core/pomodoro'
import { PomodoroTimer } from '../src/main/pomodoro'
import mountSettings from '../src/settings/settings'
import {
  EVENT_POMODORO_CHANGED,
  EXTENSION_ID,
  type ExtensionRpcApi,
  type SettingsTabExtensionContext,
  type TitleBarItemExtensionContext
} from '../src/shared/types'
import mountTitleBar from '../src/titlebar/index'
import Pomodoro from '../src/titlebar/Pomodoro'

let service: PomodoroTimer
let listeners: Set<(event: { extensionId: string; event: string; payload?: unknown }) => void>
let settings: PomodoroSettings
let getStateSpy: ReturnType<typeof vi.fn<() => Promise<PomodoroState>>>
let setSettingsSpy: ReturnType<typeof vi.fn<(value: PomodoroSettings) => Promise<PomodoroSettings>>>
let getSettingsSpy: ReturnType<typeof vi.fn<() => Promise<PomodoroSettings>>>
let rpc: ExtensionRpcApi
let root: Root
let container: HTMLDivElement

function makeTitleBarContext(overrideRpc: ExtensionRpcApi = rpc): TitleBarItemExtensionContext {
  return {
    kind: 'titleBarItem',
    extensionId: EXTENSION_ID,
    itemId: 'pomodoro',
    windowId: 1,
    isMainWindow: true,
    projectPath: '/tmp/project',
    theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
    rpc: overrideRpc,
    settings: {
      getAll: async () => ({}),
      get: async () => undefined,
      set: async () => {},
      delete: async () => {},
      reset: async () => {}
    },
    services: {
      has: async () => false,
      list: async () => [],
      call: (async () => undefined) as TitleBarItemExtensionContext['services']['call'],
      onChanged: () => () => {}
    },
    onThemeChange: () => () => {},
    onOpenWorkspace: () => {},
    onOpenSettings: () => {},
    onOpenExternal: async () => {}
  }
}

function makeSettingsContext(overrideRpc: ExtensionRpcApi = rpc): SettingsTabExtensionContext {
  return {
    kind: 'settingsTab',
    extensionId: EXTENSION_ID,
    tabId: 'opencourse',
    tabKey: 'ext:piframe-opencourse:opencourse',
    projectPath: '/tmp/project',
    projectTrusted: true,
    theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
    rpc: overrideRpc,
    settings: {
      getAll: async () => ({}),
      get: async () => undefined,
      set: async () => {},
      delete: async () => {},
      reset: async () => {}
    },
    onThemeChange: () => () => {},
    onOpenSettings: () => {},
    onClose: () => {}
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-18T12:00:00Z'))
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      disconnect(): void {}
    }
  )
  listeners = new Set()
  settings = { studyMinutes: 40, breakMinutes: 5 }
  service = new PomodoroTimer(
    () => settings,
    (state) => {
      for (const listener of listeners) {
        listener({ extensionId: EXTENSION_ID, event: EVENT_POMODORO_CHANGED, payload: state })
      }
    }
  )
  getStateSpy = vi.fn(async () => service.get())
  getSettingsSpy = vi.fn(async () => settings)
  setSettingsSpy = vi.fn(async (value: PomodoroSettings) => {
    settings = value
    return value
  })

  rpc = {
    call: vi.fn(async (method: string, params?: unknown) => {
      if (method === 'pomodoro.getState') return getStateSpy()
      if (method === 'pomodoro.command') return service.command(params as PomodoroCommand)
      if (method === 'pomodoro.getSettings') return getSettingsSpy()
      if (method === 'pomodoro.setSettings') return setSettingsSpy(params as PomodoroSettings)
      if (method === 'env.discover') return []
      if (method === 'env.getSelection') {
        return { pythonPath: null, environment: null, scope: 'none' }
      }
      throw new Error(`Unexpected RPC: ${method}`)
    }) as ExtensionRpcApi['call'],
    onEvent: vi.fn((handler) => {
      listeners.add(handler)
      return () => {
        listeners.delete(handler)
      }
    })
  }

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  service.dispose()
  await act(async () => root.unmount())
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const render = async () => act(async () => root.render(createElement(Pomodoro, { rpc })))
const click = async (selector: string) =>
  act(async () => container.querySelector<HTMLButtonElement>(selector)!.click())
const advance = async (ms: number) =>
  act(async () => {
    vi.advanceTimersByTime(ms)
  })
const expanded = () =>
  container.querySelector('.pomodoro')?.getAttribute('data-expanded') === 'true'
const phase = () => container.querySelector('.pomodoro')?.getAttribute('data-phase')
const hover = async (on: boolean) =>
  act(async () => {
    container
      .querySelector('.pomodoro')!
      .dispatchEvent(
        new MouseEvent(on ? 'mouseover' : 'mouseout', {
          bubbles: true,
          relatedTarget: document.body
        })
      )
  })
const timer = async () => {
  const wasExpanded = expanded()
  if (!wasExpanded) await hover(true)
  const value = container.querySelector<HTMLInputElement>('[role="timer"]')?.value
  if (!wasExpanded) await hover(false)
  return value
}
const start = async () => {
  await click('.pomodoro-icon')
  await click('.pomodoro-yes')
}
const outside = async () =>
  act(async () => {
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
const typeDuration = async (value: string) => {
  const input = container.querySelector<HTMLInputElement>('.pomodoro-duration input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('Pomodoro title bar widget', () => {
  it('mounts and cleans up styles cleanly via the titlebar entry point', async () => {
    const mountHost = document.createElement('div')
    document.body.append(mountHost)
    let cleanup: (() => void) | undefined
    await act(async () => {
      cleanup = mountTitleBar(mountHost, makeTitleBarContext())
    })
    expect(mountHost.querySelector('.pomodoro')).not.toBeNull()
    expect(document.getElementById('piframe-opencourse-pomodoro-styles')).not.toBeNull()
    await act(async () => {
      cleanup?.()
    })
    expect(mountHost.querySelector('.pomodoro')).toBeNull()
    expect(document.getElementById('piframe-opencourse-pomodoro-styles')).toBeNull()
    mountHost.remove()
  })

  it('retains outgoing prompts while folding and keeps them inert', async () => {
    await render()
    await click('.pomodoro-icon')
    await outside()
    const reveal = container.querySelector('.pomodoro > div > .pomodoro-reveal')!
    expect(expanded()).toBe(false)
    expect(reveal.textContent).toContain('Start session')
    expect(reveal.hasAttribute('inert')).toBe(true)
    expect(reveal.getAttribute('data-visible')).toBe('true')
    await advance(320)
    expect(reveal.getAttribute('data-visible')).toBe('false')
    await start()
    await click('.pomodoro-icon')
    await click('.pomodoro-yes')
    expect(phase()).toBe('idle')
    expect(reveal.textContent).toContain('Stop session?')
    // Reopening during a close cancels its cleanup and restores current actions.
    await advance(100)
    await click('.pomodoro-icon')
    await advance(320)
    expect(reveal.getAttribute('data-visible')).toBe('true')
    expect(reveal.textContent).toContain('Start session')
  })

  it('edits the length for this session and this break without saving it', async () => {
    await render()
    await click('.pomodoro-icon')
    const field = () => container.querySelector<HTMLInputElement>('.pomodoro-duration input')!
    expect(field().value).toBe('40:00')
    expect(field().getAttribute('aria-label')).toBe('Session length')
    expect(container.querySelector('.pomodoro-duration-sizer')?.textContent).toBe('40:00')
    expect(container.querySelector('.pomodoro-yes')?.textContent).toBe('Start session')
    const input = field()
    await act(async () => input.focus())
    const typeChar = async (char: string) => {
      await act(async () => {
        const startPos = input.selectionStart ?? input.value.length
        const endPos = input.selectionEnd ?? startPos
        const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!
        proto.set!.call(input, input.value.slice(0, startPos) + char + input.value.slice(endPos))
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      input.setSelectionRange(input.value.length, input.value.length)
    }
    await typeChar('2')
    expect(input.value).toBe('2')
    await typeChar('5')
    expect(input.value).toBe('25:')
    await typeChar('3')
    expect(input.value).toBe('25:3')
    await typeChar('0')
    expect(input.value).toBe('25:30')
    expect(container.querySelector('.pomodoro-duration-sizer')?.textContent).toBe('40:00')
    await act(async () =>
      field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    )
    expect(await timer()).toBe('25:30')
    expect(phase()).toBe('study')
    expect(setSettingsSpy).not.toHaveBeenCalled()
    await advance(25 * 60_000 + 30_000)
    expect(field().value).toBe('05:00')
    expect(field().getAttribute('aria-label')).toBe('Break length')
    expect(container.querySelector('.pomodoro-duration-sizer')?.textContent).toBe('05:00')
    expect(container.querySelector('.pomodoro-yes')?.textContent).toBe('Start break?')
    await typeDuration('0:00')
    expect(container.querySelector('.pomodoro-yes')?.getAttribute('aria-disabled')).toBe('true')
    await act(async () =>
      field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    )
    expect(phase()).toBe('breakReady')
    await typeDuration('3:00')
    expect(container.querySelector('.pomodoro-yes')?.hasAttribute('aria-disabled')).toBe(false)
    await click('.pomodoro-yes')
    expect(phase()).toBe('break')
    expect(await timer()).toBe('03:00')
    await advance(3 * 60_000)
    expect(field().value).toBe('40:00')
    expect(container.querySelector('.pomodoro-yes')?.textContent).toBe('Start new session?')
    await click('.pomodoro-yes')
    expect(await timer()).toBe('40:00')
  })

  it('asks before starting, keeps the countdown hidden until hover, and hides it again', async () => {
    await render()
    expect(expanded()).toBe(false)
    await click('.pomodoro-icon')
    expect(container.textContent).toContain('Start session')
    await act(async () =>
      container
        .querySelector('.pomodoro-duration input')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    )
    expect(expanded()).toBe(true)
    await outside()
    expect(expanded()).toBe(false)
    expect(phase()).toBe('idle')
    await click('.pomodoro-icon')
    expect(expanded()).toBe(true)
    await click('.pomodoro-icon')
    expect(expanded()).toBe(false)
    expect(phase()).toBe('idle')
    expect(container.querySelector('.pomodoro > div > .pomodoro-reveal')?.hasAttribute('inert')).toBe(
      true
    )
    await start()
    expect(expanded()).toBe(false)
    expect(await timer()).toBe('40:00')
    expect(container.querySelector('.pomodoro-duration')?.nextElementSibling?.textContent).toBe(
      'Study'
    )
    expect(phase()).toBe('study')
    await advance(1_000)
    expect(await timer()).toBe('39:59')
    expect(expanded()).toBe(false)
    await hover(true)
    expect(expanded()).toBe(true)
    await hover(false)
    expect(expanded()).toBe(false)
  })

  it('closes stop confirmation from the clock, a click outside, or five seconds of hovering', async () => {
    await render()
    await start()
    await hover(true)
    expect(expanded()).toBe(true)
    expect(container.querySelector('.pomodoro-caption')?.textContent).toBe('Study')
    await hover(false)
    expect(expanded()).toBe(false)
    await click('.pomodoro-icon')
    expect(container.textContent).toContain('Stop session?')
    await advance(10_000)
    expect(expanded()).toBe(true)
    expect(phase()).toBe('study')
    await hover(true)
    await advance(4_900)
    expect(expanded()).toBe(true)
    await hover(false)
    await advance(5_000)
    expect(container.textContent).toContain('Stop session?')
    await hover(true)
    await advance(5_000)
    expect(expanded()).toBe(true)
    expect(container.querySelector('.pomodoro-caption')?.textContent).toBe('Study')
    await hover(false)
    await click('.pomodoro-icon')
    await outside()
    expect(expanded()).toBe(false)
    expect(phase()).toBe('study')
    await click('.pomodoro-icon')
    await click('.pomodoro-yes')
    expect(phase()).toBe('idle')
    expect(expanded()).toBe(false)
    await advance(60 * 60_000)
    expect(phase()).toBe('idle')
  })

  it('waits for permission before starting a full break and then offers another session', async () => {
    await render()
    await start()
    await advance(40 * 60_000)
    expect(phase()).toBe('breakReady')
    expect(container.querySelector('.pomodoro-content')?.textContent).toContain('Start break?')
    expect(await timer()).toBeUndefined()
    expect(expanded()).toBe(true)
    await advance(60 * 60_000)
    expect(phase()).toBe('breakReady')
    expect(expanded()).toBe(true)
    await click('.pomodoro-yes')
    expect(phase()).toBe('break')
    expect(await timer()).toBe('05:00')
    expect(expanded()).toBe(false)
    await hover(true)
    expect(expanded()).toBe(true)
    expect(container.querySelector('.pomodoro-caption')?.textContent).toBe('Break')
    await hover(false)
    await advance(3_000)
    expect(await timer()).toBe('04:57')
    expect(expanded()).toBe(false)
    await advance(5 * 60_000 - 3_000)
    expect(phase()).toBe('ready')
    expect(container.textContent).toContain('Start new session?')
    await click('.pomodoro-yes')
    expect(phase()).toBe('study')
    expect(await timer()).toBe('40:00')
    await advance(40 * 60_000)
    await click('.pomodoro-yes')
    await advance(5 * 60_000)
    await outside()
    expect(phase()).toBe('idle')
    expect(expanded()).toBe(false)
  })

  it.each(['outside', 'Escape'])(
    'keeps the break invitation when it is wrapped with %s',
    async (method) => {
      await render()
      await start()
      await advance(40 * 60_000)
      if (method === 'Escape') {
        await act(async () =>
          container
            .querySelector('.pomodoro')!
            .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        )
      } else {
        await outside()
      }
      expect(phase()).toBe('breakReady')
      expect(expanded()).toBe(false)
      expect(container.querySelector('.pomodoro-reveal')?.hasAttribute('inert')).toBe(true)
      await advance(10 * 60_000)
      expect(phase()).toBe('breakReady')
      await hover(true)
      expect(expanded()).toBe(true)
      expect(container.querySelector('.pomodoro-yes')?.textContent).toBe('Start break?')
      await click('.pomodoro-yes')
      expect(phase()).toBe('break')
    }
  )

  it('opens the start screen when the clock is clicked during the break invitation', async () => {
    await render()
    await start()
    await advance(40 * 60_000)
    await outside()
    expect(phase()).toBe('breakReady')
    await click('.pomodoro-icon')
    expect(phase()).toBe('idle')
    expect(expanded()).toBe(true)
    expect(container.querySelector('.pomodoro-yes')?.textContent).toBe('Start session')
    await click('.pomodoro-yes')
    expect(await timer()).toBe('40:00')
  })

  it('replaces an expiring study stop prompt with the break invitation', async () => {
    await render()
    await start()
    await advance(40 * 60_000 - 1_000)
    await click('.pomodoro-icon')
    await advance(1_000)
    expect(container.querySelector('.pomodoro-content')?.textContent).toContain('Start break?')
    await click('.pomodoro-yes')
    expect(phase()).toBe('break')
    expect(await timer()).toBe('05:00')
  })

  it('can dismiss, time out, or confirm stopping during a break', async () => {
    await render()
    await start()
    await advance(40 * 60_000)
    await click('.pomodoro-yes')
    await advance(3_000)
    expect(expanded()).toBe(false)
    await hover(true)
    expect(await timer()).toBe('04:57')
    await hover(false)
    await click('.pomodoro-icon')
    expect(container.querySelector('.pomodoro-content')?.textContent).toContain('Stop session?')
    await outside()
    expect(phase()).toBe('break')
    expect(expanded()).toBe(false)
    await click('.pomodoro-icon')
    await hover(true)
    await advance(5_000)
    expect(phase()).toBe('break')
    expect(container.querySelector('.pomodoro-caption')?.textContent).toBe('Break')
    await hover(false)
    await click('.pomodoro-icon')
    await click('.pomodoro-yes')
    expect(phase()).toBe('idle')
    expect(expanded()).toBe(false)
    await advance(10 * 60_000)
    expect(phase()).toBe('idle')
    await start()
    expect(phase()).toBe('study')
    expect(await timer()).toBe('40:00')
  })

  it('offers another session if the break ends during stop confirmation', async () => {
    settings = { studyMinutes: 1, breakMinutes: 1 }
    await render()
    await start()
    await advance(60_000)
    await click('.pomodoro-yes')
    await advance(59_000)
    await click('.pomodoro-icon')
    await advance(1_000)
    expect(phase()).toBe('ready')
    expect(container.querySelector('.pomodoro-content')?.textContent).toContain(
      'Start new session?'
    )
    await click('.pomodoro-yes')
    expect(phase()).toBe('study')
    expect(await timer()).toBe('01:00')
  })

  it('applies changed durations to the next cycle without changing an active one', async () => {
    await render()
    await start()
    settings = { studyMinutes: 1, breakMinutes: 2 }
    expect(await timer()).toBe('40:00')
    await advance(40 * 60_000)
    await click('.pomodoro-yes')
    expect(await timer()).toBe('05:00')
    await advance(5 * 60_000)
    await click('.pomodoro-yes')
    expect(await timer()).toBe('01:00')
    await advance(60_000)
    await click('.pomodoro-yes')
    expect(await timer()).toBe('02:00')
  })

  it('catches up after suspension, handles Escape, and returns keyboard focus on dismissal', async () => {
    await render()
    await start()
    await advance(3_000)
    await click('.pomodoro-icon')
    const yes = container.querySelector<HTMLButtonElement>('.pomodoro-yes')!
    await act(async () => {
      yes.focus()
      yes.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(expanded()).toBe(false)
    expect(document.activeElement).toBe(container.querySelector('.pomodoro-icon'))
    vi.setSystemTime(Date.now() + 42 * 60_000)
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(phase()).toBe('breakReady')
    expect(await timer()).toBeUndefined()
    await click('.pomodoro-yes')
    expect(await timer()).toBe('05:00')
    vi.setSystemTime(Date.now() + 10 * 60_000)
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(phase()).toBe('ready')
  })

  it('synchronizes two mounted windows and reconnects after one closes', async () => {
    await render()
    await start()
    await advance(5_000)
    const other = document.body.appendChild(document.createElement('div'))
    const otherRoot = createRoot(other)
    const otherClick = async (selector: string) =>
      act(async () => other.querySelector<HTMLButtonElement>(selector)!.click())
    try {
      await act(async () => otherRoot.render(createElement(Pomodoro, { rpc })))
      await act(async () =>
        other
          .querySelector('.pomodoro')!
          .dispatchEvent(
            new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body })
          )
      )
      expect(other.querySelector<HTMLInputElement>('[role="timer"]')?.value).toBe('39:55')
      await otherClick('.pomodoro-icon')
      await otherClick('.pomodoro-yes')
      expect(phase()).toBe('idle')
      await start()
      expect(other.querySelector('.pomodoro')?.getAttribute('data-phase')).toBe('study')
      await advance(40 * 60_000)
      expect(other.textContent).toContain('Start break?')
      await otherClick('.pomodoro-yes')
      expect(phase()).toBe('break')
      expect(await timer()).toBe('05:00')
      await act(async () => root.render(null))
      expect(listeners.size).toBe(1)
      await advance(30_000)
      await render()
      expect(phase()).toBe('break')
      expect(await timer()).toBe('04:30')
      await click('.pomodoro-icon')
      await click('.pomodoro-yes')
      expect(other.querySelector('.pomodoro')?.getAttribute('data-phase')).toBe('idle')
    } finally {
      await act(async () => otherRoot.unmount())
      other.remove()
    }
  })

  it('does not overwrite a broadcast with an older initial response', async () => {
    let resolve!: (state: PomodoroState) => void
    getStateSpy.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done
        })
    )
    await render()
    await act(async () => {
      service.command({ action: 'start', revision: 0 })
    })
    await act(async () => resolve({ revision: 0, cycle: { phase: 'idle' } }))
    expect(phase()).toBe('study')
    expect(await timer()).toBe('40:00')
  })

  it('does not open Start session over an active break when another window accepts breakReady first', async () => {
    await render()
    await start()
    await advance(40 * 60_000)
    expect(phase()).toBe('breakReady')

    // Hold Window A's dismiss RPC in-flight while Window B starts the break
    let resolveDismiss!: (state: PomodoroState) => void
    const baseCall = rpc.call
    vi.mocked(rpc.call).mockImplementation(async (method: string, params?: unknown) => {
      if (method === 'pomodoro.command' && (params as PomodoroCommand)?.action === 'dismiss') {
        return new Promise<PomodoroState>((done) => {
          resolveDismiss = done
        })
      }
      return baseCall(method, params)
    })

    // Window A clicks clock during breakReady (sets skipToStart=true and sends dismiss rev 2)
    await click('.pomodoro-icon')
    // Window B accepts break first -> broadcasts rev 3 { phase: 'break' }
    await act(async () => {
      service.command({ action: 'break', revision: 2 })
    })
    // Stale dismiss resolves with rev 3
    await act(async () => resolveDismiss(service.get()))

    expect(phase()).toBe('break')
    expect(expanded()).toBe(false)
    expect(container.querySelector('.pomodoro-yes')?.textContent).not.toBe('Start session')
  })

  it('truncates long RPC error text with a tooltip instead of expanding the title bar', async () => {
    const longError = 'Backend RPC failed: ' + 'x'.repeat(200)
    getStateSpy.mockRejectedValueOnce(new Error(longError))
    await render()
    const alert = container.querySelector<HTMLElement>('.pomodoro-error[role="alert"]')
    expect(alert).not.toBeNull()
    expect(alert?.getAttribute('title')).toBe(longError)

    const css = readFileSync(
      path.resolve(import.meta.dirname, '../src/titlebar/pomodoro.css'),
      'utf8'
    )
    expect(css).toMatch(
      /\.pomodoro-error\s*\{[^}]*max-width:[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;/
    )
  })

  it('defines animations, reduced-motion, and borderless hover-only buttons in pomodoro.css', () => {
    const css = readFileSync(
      path.resolve(import.meta.dirname, '../src/titlebar/pomodoro.css'),
      'utf8'
    )
    expect(css).toContain('.pomodoro-clock[data-state="running"]')
    expect(css).toMatch(/\.pomodoro-reveal\s*\{[^}]*transition:\s*width\s+320ms\s+var\(--ease\)/)
    expect(css).toContain('prefers-reduced-motion: reduce')
    expect(css).toMatch(/\.pomodoro \.pomodoro-icon\s*\{[^}]*background:\s*transparent;[^}]*border:\s*0;/)
    expect(css).toMatch(/\.pomodoro \.pomodoro-yes\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/)
    expect(css).toMatch(/\.pomodoro \.pomodoro-yes:hover:not\(\[aria-disabled='true'\]\)\s*\{[^}]*background:\s*color-mix\(/)
    // Keep the clock ring geometrically centered inside the 28x28 hover target (even size, no vertical top offset).
    const clockRule = css.match(/\.pomodoro-clock\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(clockRule).toContain('font-size: 18px;')
    expect(clockRule).not.toMatch(/(?:^|[;\s])top\s*:/)
  })
})

describe('OpenCourse Settings tab Pomodoro section', () => {
  it('loads, saves, and reports save failures in Settings → OpenCourse', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    let cleanup: (() => void) | undefined
    try {
      await act(async () => {
        cleanup = mountSettings(host, makeSettingsContext())
      })
      const studyInput = host.querySelector<HTMLInputElement>(
        'input[aria-label="Study session minutes"]'
      )!
      const breakInput = host.querySelector<HTMLInputElement>(
        'input[aria-label="Break minutes"]'
      )!
      expect(studyInput.value).toBe('40')
      expect(breakInput.value).toBe('5')

      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          studyInput,
          '55'
        )
        studyInput.dispatchEvent(new Event('input', { bubbles: true }))
      })
      const saveBtn = host.querySelector<HTMLButtonElement>('.oc-pomodoro-settings-save')!
      await act(async () => saveBtn.click())
      expect(setSettingsSpy).toHaveBeenCalledWith({ studyMinutes: 55, breakMinutes: 5 })
      expect(host.querySelector('.oc-pomodoro-settings-status')?.textContent).toBe('Saved.')

      setSettingsSpy.mockRejectedValueOnce(new Error('Disk full'))
      await act(async () => saveBtn.click())
      expect(host.textContent).toContain('Disk full')
      expect(host.querySelector('.oc-pomodoro-settings-status')).toBeNull()
    } finally {
      await act(async () => cleanup?.())
      host.remove()
    }
  })

  it('offers Retry when initial Pomodoro settings load fails', async () => {
    getSettingsSpy.mockRejectedValueOnce(new Error('Settings unavailable'))
    const host = document.createElement('div')
    document.body.append(host)
    let cleanup: (() => void) | undefined
    try {
      await act(async () => {
        cleanup = mountSettings(host, makeSettingsContext())
      })
      expect(host.textContent).toContain('Settings unavailable')
      const retryBtn = host.querySelector<HTMLButtonElement>('.oc-pomodoro-settings-retry')!
      expect(retryBtn).not.toBeNull()
      await act(async () => retryBtn.click())
      const studyInput = host.querySelector<HTMLInputElement>(
        'input[aria-label="Study session minutes"]'
      )!
      expect(studyInput.value).toBe('40')
    } finally {
      await act(async () => cleanup?.())
      host.remove()
    }
  })
})
