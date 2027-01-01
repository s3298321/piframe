// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThemeState, ProjectInfo, ProjectState } from '../../src/shared/types'
import { App } from '../../src/renderer/App'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const DEFAULT_THEME: ThemeState = {
  theme: 'bond',
  effectiveAppearance: 'dark',
  reducedTransparency: false
}

const RECENT_PROJECTS: ProjectInfo[] = [
  {
    name: 'research-notes',
    path: '/Users/tester/projects/research-notes',
    lastOpenedAt: 1700000000000
  }
]

async function flushReact(ms = 0): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

describe('Welcome window project selection loader', () => {
  let container: HTMLDivElement
  let root: Root
  let openProjectMock: ReturnType<typeof vi.fn<(projectPath: string) => Promise<ProjectState>>>
  let pickFolderMock: ReturnType<typeof vi.fn<() => Promise<string | null>>>

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    openProjectMock = vi.fn<(projectPath: string) => Promise<ProjectState>>()
    pickFolderMock = vi.fn<() => Promise<string | null>>()
    ;(window as unknown as { piframe: unknown }).piframe = {
      app: {
        getTheme: vi.fn(async () => DEFAULT_THEME),
        setTheme: vi.fn(async () => DEFAULT_THEME),
        onThemeChanged: vi.fn(() => () => {}),
        windowReady: vi.fn()
      },
      project: {
        getState: vi.fn(async () => null),
        getRecent: vi.fn(async () => RECENT_PROJECTS),
        removeRecent: vi.fn(async () => []),
        pickFolder: pickFolderMock,
        open: openProjectMock
      },
      extensions: {
        list: vi.fn(async () => [])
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

  it('shows a loader in the welcome window immediately when a recent project is clicked', async () => {
    let resolveOpen!: (state: ProjectState) => void
    openProjectMock.mockImplementation(
      () =>
        new Promise<ProjectState>((resolve) => {
          resolveOpen = resolve
        })
    )

    act(() => {
      root.render(<App />)
    })
    await flushReact()

    const row = container.querySelector<HTMLButtonElement>('.welcome-recent-row')
    expect(row).not.toBeNull()

    await act(async () => {
      row!.click()
      await Promise.resolve()
    })

    // Loader appears immediately before project.open resolves.
    expect(container.querySelector('.welcome-loading')).not.toBeNull()
    expect(container.querySelector('.welcome-loader-spinner')).not.toBeNull()
    expect(container.textContent).toContain('Opening research-notes…')

    // After the paint yield, project.open is invoked with the selected project path.
    await flushReact(60)
    expect(openProjectMock).toHaveBeenCalledTimes(1)
    expect(openProjectMock).toHaveBeenCalledWith('/Users/tester/projects/research-notes')

    // Loader stays visible while project.open is in flight.
    expect(container.querySelector('.welcome-loading')).not.toBeNull()

    // Keep the pending promise clean on teardown.
    void resolveOpen
  })

  it('returns to the welcome screen with an error banner if opening the project fails', async () => {
    openProjectMock.mockRejectedValue(new Error('Project directory does not exist'))

    act(() => {
      root.render(<App />)
    })
    await flushReact()

    const row = container.querySelector<HTMLButtonElement>('.welcome-recent-row')
    expect(row).not.toBeNull()

    await act(async () => {
      row!.click()
      await Promise.resolve()
    })

    expect(container.querySelector('.welcome-loading')).not.toBeNull()

    await flushReact(80)

    expect(container.querySelector('.welcome-loading')).toBeNull()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Project directory does not exist'
    )
    expect(container.querySelector('.welcome-recent-row')).not.toBeNull()
  })

  it('shows the loader after selecting a folder via Open Project', async () => {
    pickFolderMock.mockResolvedValue('/Users/tester/projects/fresh-project')
    openProjectMock.mockImplementation(() => new Promise<ProjectState>(() => {}))

    act(() => {
      root.render(<App />)
    })
    await flushReact()

    const openBtn = container.querySelector<HTMLButtonElement>('.welcome-primary')
    expect(openBtn).not.toBeNull()

    await act(async () => {
      openBtn!.click()
      await Promise.resolve()
    })
    await flushReact(60)

    expect(pickFolderMock).toHaveBeenCalledTimes(1)
    expect(openProjectMock).toHaveBeenCalledWith('/Users/tester/projects/fresh-project')
    expect(container.querySelector('.welcome-loading')).not.toBeNull()
    expect(container.textContent).toContain('Opening fresh-project…')
  })
})
