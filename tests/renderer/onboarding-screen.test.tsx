// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OfficialExtensionCatalogResult, PiPackageInfo } from '../../src/shared/types'
import { OnboardingScreen } from '../../src/renderer/components/OnboardingScreen'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flushReact(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

const SAMPLE_CATALOG: OfficialExtensionCatalogResult = {
  topics: ['Science', 'Study', 'Writing', 'Coding'],
  entries: [
    {
      name: 'piframe-markdown',
      version: '0.2.0',
      description: 'Live enhanced Markdown editor with KaTeX math and tables',
      installSpec: 'npm:piframe-markdown',
      topics: ['Writing', 'Study'],
      surfaces: ['File handler', 'Settings tab']
    },
    {
      name: 'piframe-notebook',
      version: '0.2.0',
      description: 'Jupyter notebook viewer and persistent Python kernel',
      installSpec: 'npm:piframe-notebook',
      topics: ['Science', 'Study', 'Coding'],
      surfaces: ['File handler']
    },
    {
      name: 'piframe-pdf',
      version: '0.2.0',
      description: 'PDF reader with annotations and page quoting',
      installSpec: 'npm:piframe-pdf',
      topics: ['Science', 'Study'],
      surfaces: ['File handler']
    },
    {
      name: 'piframe-text-editor',
      version: '0.2.0',
      description: 'Syntax-highlighted code and text editor',
      installSpec: 'npm:piframe-text-editor',
      topics: ['Coding', 'Writing'],
      surfaces: ['File handler']
    }
  ]
}

describe('OnboardingScreen', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    delete (window as unknown as { piframe?: unknown }).piframe
    vi.restoreAllMocks()
  })

  function installMockPiframe(overrides?: {
    getOfficialCatalog?: () => Promise<OfficialExtensionCatalogResult>
    listPackages?: () => Promise<PiPackageInfo[]>
    installPackage?: (source: string, scope: 'user' | 'project') => Promise<PiPackageInfo[]>
    pickFolder?: () => Promise<string | null>
    createExampleProject?: () => Promise<string>
    fitOnboardingWindow?: (contentHeight: number) => Promise<void>
  }) {
    const getOfficialCatalog = vi.fn(
      overrides?.getOfficialCatalog ?? (async () => SAMPLE_CATALOG)
    )
    const listPackages = vi.fn(overrides?.listPackages ?? (async () => []))
    const installPackage = vi.fn(overrides?.installPackage ?? (async () => []))
    const pickFolder = vi.fn(overrides?.pickFolder ?? (async () => '/Users/dev/my-project'))
    const createExampleProject = vi.fn(
      overrides?.createExampleProject ?? (async () => '/tmp/piframe-example-project')
    )
    const fitOnboardingWindow = vi.fn(overrides?.fitOnboardingWindow ?? (async () => undefined))
    ;(window as unknown as { piframe: unknown }).piframe = {
      app: {
        fitOnboardingWindow
      },
      pi: {
        getOfficialCatalog,
        listPackages,
        installPackage
      },
      project: {
        pickFolder,
        createExampleProject
      }
    }
    return {
      getOfficialCatalog,
      listPackages,
      installPackage,
      pickFolder,
      createExampleProject,
      fitOnboardingWindow
    }
  }

  function findButton(label: RegExp): HTMLButtonElement {
    const btn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      label.test(b.textContent ?? '')
    )
    if (!btn) {
      throw new Error(`Button matching ${label} not found`)
    }
    return btn
  }

  it('renders intro copy, work-type prompt, topic pills, and centered bottom action groups', async () => {
    installMockPiframe()

    act(() => {
      root.render(<OnboardingScreen onSkip={vi.fn()} onOpenProjectPath={vi.fn()} />)
    })
    await flushReact()

    expect(container.querySelector('.onboarding-prompt-title')?.textContent).toBe(
      'What will you use piframe for?'
    )
    expect(container.querySelector('.onboarding-prompt-subtitle')?.textContent).toBe(
      'Select below to see recommended extensions.'
    )

    const pills = [...container.querySelectorAll<HTMLButtonElement>('[data-onboarding-topic]')]
    expect(pills.map((btn) => btn.dataset.onboardingTopic)).toEqual([
      'Science',
      'Study',
      'Writing',
      'Coding'
    ])
    expect(container.querySelectorAll('[data-onboarding-ext]')).toHaveLength(0)

    const labels = [...container.querySelectorAll('.onboarding-action-label')].map((el) =>
      el.textContent?.replace(/\s+/g, ' ').trim()
    )
    expect(labels).toEqual([
      'Open existing folder (or create a new one) as a piframe Project:',
      'If you want to test the capabilities of piframe, try this pre-created example Project:'
    ])
    expect(findButton(/^Open Project$/)).toBeDefined()
    expect(findButton(/^Open Example Project$/).className).toContain('onboarding-example-btn')
    expect(findButton(/^Skip for now$/)).toBeDefined()
  })

  it('toggles topic pills to rank matching official extensions and omits surface badges', async () => {
    installMockPiframe({
      listPackages: async () => [
        { source: 'npm:piframe-markdown', scope: 'user', filtered: false },
        {
          source: '/Users/dev/repos/piframe/extensions/piframe-pdf',
          scope: 'user',
          filtered: false
        }
      ]
    })

    act(() => {
      root.render(<OnboardingScreen onSkip={vi.fn()} onOpenProjectPath={vi.fn()} />)
    })
    await flushReact()

    const sciencePill = container.querySelector<HTMLButtonElement>(
      '[data-onboarding-topic="Science"]'
    )!
    const codingPill = container.querySelector<HTMLButtonElement>(
      '[data-onboarding-topic="Coding"]'
    )!

    act(() => {
      sciencePill.click()
    })
    await flushReact()

    expect(sciencePill.getAttribute('aria-pressed')).toBe('true')
    const afterScience = [
      ...container.querySelectorAll<HTMLElement>('[data-onboarding-ext]')
    ].map((el) => el.dataset.onboardingExt)
    expect(afterScience).toEqual(['piframe-notebook', 'piframe-pdf'])

    act(() => {
      codingPill.click()
    })
    await flushReact()

    const afterBoth = [...container.querySelectorAll<HTMLElement>('[data-onboarding-ext]')].map(
      (el) => el.dataset.onboardingExt
    )
    expect(afterBoth).toEqual(['piframe-notebook', 'piframe-pdf', 'piframe-text-editor'])

    const pdfRow = container.querySelector<HTMLButtonElement>('[data-onboarding-ext="piframe-pdf"]')!
    const nbRow = container.querySelector<HTMLButtonElement>(
      '[data-onboarding-ext="piframe-notebook"]'
    )!
    expect(pdfRow.dataset.state).toBe('installed')
    expect(pdfRow.disabled).toBe(true)
    expect(pdfRow.parentElement?.getAttribute('role')).toBe('listitem')
    expect(nbRow.dataset.state).toBe('idle')
    expect(pdfRow.querySelector('.onboarding-ext-surfaces')).toBeNull()
    expect(pdfRow.textContent).not.toContain('File handler')
    expect(pdfRow.textContent).not.toContain('Settings tab')
  })

  it('toggles extension selection without installing immediately, then runs staged install -> scaffold -> open on Open Example Project', async () => {
    const order: string[] = []
    let resolveFirstInstall!: () => void
    const firstInstallPromise = new Promise<PiPackageInfo[]>((resolve) => {
      resolveFirstInstall = () =>
        resolve([{ source: 'npm:piframe-notebook', scope: 'user', filtered: false }])
    })

    const { installPackage, createExampleProject } = installMockPiframe({
      installPackage: async (source, scope) => {
        order.push(`install:${source}:${scope}`)
        if (source === 'npm:piframe-notebook') {
          return firstInstallPromise
        }
        return [{ source, scope, filtered: false }]
      },
      createExampleProject: async () => {
        order.push('scaffold-example')
        return '/tmp/piframe-example-project'
      }
    })
    const onOpenProjectPath = vi.fn(async (projectPath: string) => {
      order.push(`open:${projectPath}`)
    })

    act(() => {
      root.render(<OnboardingScreen onSkip={vi.fn()} onOpenProjectPath={onOpenProjectPath} />)
    })
    await flushReact()

    const sciencePill = container.querySelector<HTMLButtonElement>(
      '[data-onboarding-topic="Science"]'
    )!
    act(() => {
      sciencePill.click()
    })
    await flushReact()

    const nbRow = container.querySelector<HTMLButtonElement>(
      '[data-onboarding-ext="piframe-notebook"]'
    )!
    const pdfRow = container.querySelector<HTMLButtonElement>(
      '[data-onboarding-ext="piframe-pdf"]'
    )!

    // Selecting cards toggles selection state without calling installPackage yet.
    act(() => {
      nbRow.click()
      pdfRow.click()
    })
    await flushReact()

    expect(installPackage).not.toHaveBeenCalled()
    expect(nbRow.dataset.state).toBe('selected')
    expect(pdfRow.dataset.state).toBe('selected')
    expect(container.querySelector('.onboarding-selection-note')?.textContent).toContain(
      '2 extensions selected'
    )

    // Clicking Open Example Project starts stage 1 (installing extensions) and shows live progress.
    act(() => {
      findButton(/^Open Example Project$/).click()
    })
    await flushReact()

    expect(container.querySelector('[data-stage="install"]')).not.toBeNull()
    expect(container.querySelector('[data-stage="scaffold"]')).not.toBeNull()
    expect(container.querySelector('[data-stage="open"]')).not.toBeNull()
    expect(
      container.querySelector<HTMLElement>('[data-install-item="piframe-notebook"]')?.dataset.state
    ).toBe('active')
    expect(createExampleProject).not.toHaveBeenCalled()

    await act(async () => {
      resolveFirstInstall()
      await firstInstallPromise
    })
    await flushReact()

    expect(order).toEqual([
      'install:npm:piframe-notebook:user',
      'install:npm:piframe-pdf:user',
      'scaffold-example',
      'open:/tmp/piframe-example-project'
    ])
    expect(onOpenProjectPath).toHaveBeenCalledWith('/tmp/piframe-example-project')
  })

  it('picks folder first on Open Project (cancel does not install) and installs selected extensions before opening or skipping', async () => {
    const order: string[] = []
    let pickedFolder: string | null = null
    const { installPackage } = installMockPiframe({
      pickFolder: async () => pickedFolder,
      installPackage: async (source) => {
        order.push(`install:${source}`)
        return [{ source, scope: 'user', filtered: false }]
      }
    })
    const onSkip = vi.fn(async () => {
      order.push('skip')
    })
    const onOpenProjectPath = vi.fn(async (projectPath: string) => {
      order.push(`open:${projectPath}`)
    })

    act(() => {
      root.render(<OnboardingScreen onSkip={onSkip} onOpenProjectPath={onOpenProjectPath} />)
    })
    await flushReact()

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-onboarding-topic="Writing"]')!.click()
    })
    await flushReact()

    act(() => {
      container
        .querySelector<HTMLButtonElement>('[data-onboarding-ext="piframe-markdown"]')!
        .click()
    })
    await flushReact()

    // Canceling folder picker does not install extensions or leave the selection view.
    act(() => {
      findButton(/^Open Project$/).click()
    })
    await flushReact()
    expect(installPackage).not.toHaveBeenCalled()
    expect(onOpenProjectPath).not.toHaveBeenCalled()

    // Picking a folder runs install -> open.
    pickedFolder = '/Users/dev/notes-project'
    act(() => {
      findButton(/^Open Project$/).click()
    })
    await flushReact()
    expect(order).toEqual(['install:npm:piframe-markdown', 'open:/Users/dev/notes-project'])
  })

  it('installs selected extensions before completing Skip for now, and skips immediately when none selected', async () => {
    const order: string[] = []
    installMockPiframe({
      installPackage: async (source) => {
        order.push(`install:${source}`)
        return [{ source, scope: 'user', filtered: false }]
      }
    })
    const onSkip = vi.fn(async () => {
      order.push('skip')
    })

    act(() => {
      root.render(<OnboardingScreen onSkip={onSkip} onOpenProjectPath={vi.fn()} />)
    })
    await flushReact()

    // No extensions selected -> immediate skip
    act(() => {
      findButton(/^Skip for now$/).click()
    })
    await flushReact()
    expect(order).toEqual(['skip'])

    // Now select an extension and click Skip for now -> installs first
    order.length = 0
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-onboarding-topic="Writing"]')!.click()
    })
    await flushReact()
    act(() => {
      container
        .querySelector<HTMLButtonElement>('[data-onboarding-ext="piframe-markdown"]')!
        .click()
    })
    await flushReact()
    act(() => {
      findButton(/^Skip for now$/).click()
    })
    await flushReact()

    expect(order).toEqual(['install:npm:piframe-markdown', 'skip'])
  })

  it('handles extension install failures gracefully with Retry failed and Continue anyway recovery', async () => {
    let failPdf = true
    const { installPackage, createExampleProject } = installMockPiframe({
      installPackage: async (source) => {
        if (source === 'npm:piframe-pdf' && failPdf) {
          throw new Error('Registry timeout')
        }
        return [{ source, scope: 'user', filtered: false }]
      }
    })
    const onOpenProjectPath = vi.fn(async () => undefined)

    act(() => {
      root.render(<OnboardingScreen onSkip={vi.fn()} onOpenProjectPath={onOpenProjectPath} />)
    })
    await flushReact()

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-onboarding-topic="Science"]')!.click()
    })
    await flushReact()
    act(() => {
      container
        .querySelector<HTMLButtonElement>('[data-onboarding-ext="piframe-notebook"]')!
        .click()
      container.querySelector<HTMLButtonElement>('[data-onboarding-ext="piframe-pdf"]')!.click()
    })
    await flushReact()

    act(() => {
      findButton(/^Open Example Project$/).click()
    })
    await flushReact()

    // Notebook succeeded, PDF failed -> pauses before creating example project
    expect(
      container.querySelector<HTMLElement>('[data-install-item="piframe-notebook"]')?.dataset.state
    ).toBe('done')
    expect(
      container.querySelector<HTMLElement>('[data-install-item="piframe-pdf"]')?.dataset.state
    ).toBe('error')
    expect(container.textContent).toContain('Registry timeout')
    expect(createExampleProject).not.toHaveBeenCalled()

    // Retry failed only retries piframe-pdf and then creates + opens the example project
    failPdf = false
    act(() => {
      findButton(/^Retry failed$/).click()
    })
    await flushReact()

    expect(installPackage).toHaveBeenCalledTimes(3) // notebook + failed pdf + retried pdf
    expect(createExampleProject).toHaveBeenCalledTimes(1)
    expect(onOpenProjectPath).toHaveBeenCalledWith('/tmp/piframe-example-project')
  })

  it('shows retryable error when offline while keeping all action buttons enabled', async () => {
    let attempt = 0
    const { getOfficialCatalog } = installMockPiframe({
      getOfficialCatalog: async () => {
        attempt += 1
        if (attempt === 1) throw new Error('Network offline')
        return SAMPLE_CATALOG
      }
    })
    const onSkip = vi.fn()

    act(() => {
      root.render(<OnboardingScreen onSkip={onSkip} onOpenProjectPath={vi.fn()} />)
    })
    await flushReact()

    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/offline|could not/i)
    expect(findButton(/^Open Project$/).disabled).toBe(false)
    expect(findButton(/^Open Example Project$/).disabled).toBe(false)
    expect(findButton(/^Skip for now$/).disabled).toBe(false)

    act(() => {
      findButton(/^Retry$/).click()
    })
    await flushReact()

    expect(getOfficialCatalog).toHaveBeenCalledTimes(2)
    expect(container.querySelectorAll('[data-onboarding-topic]')).toHaveLength(4)

    act(() => {
      findButton(/^Skip for now$/).click()
    })
    expect(onSkip).toHaveBeenCalledTimes(1)
  })

  it('auto-fits the onboarding window height once after catalog load and keeps it fixed when pills expand extensions', async () => {
    const { fitOnboardingWindow } = installMockPiframe()
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        cb(0)
        return 1
      })
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains('onboarding-content')) {
          return {
            height: 712,
            width: 700,
            top: 0,
            left: 0,
            right: 700,
            bottom: 712,
            x: 0,
            y: 0,
            toJSON: () => ({})
          }
        }
        return {
          height: 0,
          width: 0,
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          x: 0,
          y: 0,
          toJSON: () => ({})
        }
      })

    act(() => {
      root.render(<OnboardingScreen onSkip={vi.fn()} onOpenProjectPath={vi.fn()} />)
    })
    await flushReact()

    expect(fitOnboardingWindow).toHaveBeenCalledTimes(1)
    expect(fitOnboardingWindow).toHaveBeenCalledWith(712)

    // Clicking topic pills expands extension rows without resizing the window again.
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-onboarding-topic="Science"]')!.click()
    })
    await flushReact()
    expect(fitOnboardingWindow).toHaveBeenCalledTimes(1)

    rafSpy.mockRestore()
    rectSpy.mockRestore()
  })
})
