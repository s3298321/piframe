// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ITheme } from '@xterm/xterm'
import type {
  TerminalDataEvent,
  TerminalExitEvent,
  TerminalSessionInfo,
  ThemeState
} from '../../src/shared/types'
import TerminalPanel from '../../src/renderer/terminal/TerminalPanel'
import type {
  TerminalAdapter,
  TerminalAdapterCallbacks,
  TerminalAdapterFactory
} from '../../src/renderer/terminal/TerminalInstance'
import {
  BOND_XTERM_THEME,
  buildXtermTheme,
  computeTerminalFontSize,
  PANDA_XTERM_THEME
} from '../../src/renderer/terminal/theme'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flushReact(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

const BOND_THEME: ThemeState = {
  theme: 'bond',
  effectiveAppearance: 'dark',
  reducedTransparency: false
}

const PANDA_THEME: ThemeState = {
  theme: 'panda',
  effectiveAppearance: 'light',
  reducedTransparency: false
}

interface MockAdapterRecord {
  callbacks: TerminalAdapterCallbacks
  writes: string[]
  themes: ITheme[]
  fontSizes: number[]
  focused: number
  disposed: boolean
}

describe('TerminalPanel & terminal theming', () => {
  let container: HTMLDivElement
  let root: Root
  let dataListeners: Set<(event: TerminalDataEvent) => void>
  let exitListeners: Set<(event: TerminalExitEvent) => void>
  let createMock: ReturnType<typeof vi.fn>
  let writeMock: ReturnType<typeof vi.fn>
  let resizeMock: ReturnType<typeof vi.fn>
  let killMock: ReturnType<typeof vi.fn>
  let nextSessionNum: number
  let adapterRecords: MockAdapterRecord[]
  let createMockAdapter: TerminalAdapterFactory

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    dataListeners = new Set()
    exitListeners = new Set()
    nextSessionNum = 1
    adapterRecords = []

    createMock = vi.fn(async (): Promise<TerminalSessionInfo> => {
      const id = `term-${nextSessionNum++}`
      return {
        id,
        title: 'zsh',
        shell: '/bin/zsh',
        cwd: '/project',
        pid: 1000 + nextSessionNum
      }
    })
    writeMock = vi.fn()
    resizeMock = vi.fn()
    killMock = vi.fn(async () => undefined)

    createMockAdapter = (callbacks: TerminalAdapterCallbacks): TerminalAdapter => {
      const record: MockAdapterRecord = {
        callbacks,
        writes: [],
        themes: [callbacks.initialTheme],
        fontSizes: [callbacks.initialFontSize],
        focused: 0,
        disposed: false
      }
      adapterRecords.push(record)
      return {
        open() {},
        write(data: string) {
          record.writes.push(data)
        },
        clear() {},
        focus() {
          record.focused += 1
        },
        fit() {
          return { cols: 90, rows: 20 }
        },
        setTheme(theme: ITheme) {
          record.themes.push(theme)
        },
        setFontSize(fontSize: number) {
          record.fontSizes.push(fontSize)
        },
        dispose() {
          record.disposed = true
        }
      }
    }

    ;(window as unknown as { piframe: unknown }).piframe = {
      app: {
        openExternal: vi.fn(async () => undefined)
      },
      terminal: {
        create: createMock,
        write: writeMock,
        resize: resizeMock,
        kill: killMock,
        setVisibility: vi.fn(),
        onData: (handler: (e: TerminalDataEvent) => void) => {
          dataListeners.add(handler)
          return () => dataListeners.delete(handler)
        },
        onExit: (handler: (e: TerminalExitEvent) => void) => {
          exitListeners.add(handler)
          return () => exitListeners.delete(handler)
        },
        onToggle: () => () => {}
      }
    }
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    delete (window as unknown as { piframe?: unknown }).piframe
  })

  it('maps Bond/Panda themes and clamps textScale font sizes', () => {
    expect(buildXtermTheme(BOND_THEME).background).toBe(BOND_XTERM_THEME.background)
    expect(buildXtermTheme(PANDA_THEME).background).toBe(PANDA_XTERM_THEME.background)
    expect(computeTerminalFontSize(1)).toBe(13)
    expect(computeTerminalFontSize(1.5)).toBe(20)
    expect(computeTerminalFontSize(0.2)).toBe(10)
    expect(computeTerminalFontSize(5)).toBe(24)
  })

  it('auto-spawns on first open, delivers buffered data, and preserves session across hide/show', async () => {
    const onHide = vi.fn()
    // Emit initial prompt data synchronously inside create before TerminalInstance mounts
    createMock.mockImplementationOnce(async (): Promise<TerminalSessionInfo> => {
      const info: TerminalSessionInfo = {
        id: 'term-early',
        title: 'zsh',
        shell: '/bin/zsh',
        cwd: '/project',
        pid: 1234
      }
      for (const fn of dataListeners) {
        fn({ id: 'term-early', data: 'project % ' })
      }
      return info
    })

    await act(async () => {
      root.render(
        <TerminalPanel
          projectPath="/project"
          visible={false}
          height={260}
          themeState={BOND_THEME}
          textScale={1}
          onHeightChange={vi.fn()}
          onHide={onHide}
          createTerminalAdapter={createMockAdapter}
        />
      )
    })
    expect(createMock).not.toHaveBeenCalled()

    // Show panel -> auto-spawns first terminal and replays buffered prompt data
    await act(async () => {
      root.render(
        <TerminalPanel
          projectPath="/project"
          visible={true}
          height={260}
          themeState={BOND_THEME}
          textScale={1}
          onHeightChange={vi.fn()}
          onHide={onHide}
          createTerminalAdapter={createMockAdapter}
        />
      )
    })
    await flushReact()

    expect(createMock).toHaveBeenCalledTimes(1)
    expect(adapterRecords).toHaveLength(1)
    expect(adapterRecords[0]!.writes).toEqual(['project % '])

    // Typing routes to terminal.write
    adapterRecords[0]!.callbacks.onInput('pwd\r')
    expect(writeMock).toHaveBeenCalledWith('term-early', 'pwd\r')

    // Hide and show again -> does NOT kill or re-spawn
    await act(async () => {
      root.render(
        <TerminalPanel
          projectPath="/project"
          visible={false}
          height={260}
          themeState={BOND_THEME}
          textScale={1}
          onHeightChange={vi.fn()}
          onHide={onHide}
          createTerminalAdapter={createMockAdapter}
        />
      )
    })
    expect(killMock).not.toHaveBeenCalled()
    expect(adapterRecords[0]!.disposed).toBe(false)

    await act(async () => {
      root.render(
        <TerminalPanel
          projectPath="/project"
          visible={true}
          height={260}
          themeState={PANDA_THEME}
          textScale={1.2}
          onHeightChange={vi.fn()}
          onHide={onHide}
          createTerminalAdapter={createMockAdapter}
        />
      )
    })
    await flushReact()

    expect(createMock).toHaveBeenCalledTimes(1)
    expect(adapterRecords[0]!.themes.at(-1)?.background).toBe(PANDA_XTERM_THEME.background)
    expect(adapterRecords[0]!.fontSizes.at(-1)).toBe(16)
  })

  it('supports multiple tabs, switching, killing tabs, and auto-hides when the last tab exits', async () => {
    const onHide = vi.fn()
    await act(async () => {
      root.render(
        <TerminalPanel
          projectPath="/project"
          visible={true}
          height={260}
          themeState={BOND_THEME}
          textScale={1}
          onHeightChange={vi.fn()}
          onHide={onHide}
          createTerminalAdapter={createMockAdapter}
        />
      )
    })
    await flushReact()
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(1)

    // Add a second terminal tab via '+' button
    const addBtn = container.querySelector<HTMLButtonElement>('button[aria-label="New terminal"]')
    expect(addBtn).not.toBeNull()
    await act(async () => {
      addBtn!.click()
    })
    await flushReact()

    const tabs = container.querySelectorAll('[role="tab"]')
    expect(tabs).toHaveLength(2)
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('false')
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true')

    // Update tab 2 title via OSC title change
    await act(async () => {
      adapterRecords[1]!.callbacks.onTitleChange('vitest')
    })
    expect(tabs[1]?.textContent).toContain('vitest')

    // Kill tab 2 via its close button -> falls back to tab 1, panel stays open
    const killBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Kill terminal vitest"]'
    )
    expect(killBtn).not.toBeNull()
    await act(async () => {
      killBtn!.click()
    })
    await flushReact()

    expect(killMock).toHaveBeenCalledWith('term-2')
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(1)
    expect(onHide).not.toHaveBeenCalled()

    // Shell exit on the last tab automatically hides the panel
    await act(async () => {
      for (const fn of exitListeners) {
        fn({ id: 'term-1', exitCode: 0 })
      }
    })
    await flushReact()

    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(0)
    expect(onHide).toHaveBeenCalledTimes(1)
  })
})
