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
  }) {
    const getOfficialCatalog = vi.fn(
      overrides?.getOfficialCatalog ?? (async () => SAMPLE_CATALOG)
    )
    const listPackages = vi.fn(overrides?.listPackages ?? (async () => []))
    const installPackage = vi.fn(
      overrides?.installPackage ?? (async () => [])
    )
    ;(window as unknown as { piframe: unknown }).piframe = {
      pi: {
        getOfficialCatalog,
        listPackages,
        installPackage
      }
    }
    return { getOfficialCatalog, listPackages, installPackage }
  }

  it('renders intro copy, work-type prompt, and dynamic topic pills from the official catalog', async () => {
    installMockPiframe()
    const onSkip = vi.fn()
    const onOpenVault = vi.fn()

    act(() => {
      root.render(<OnboardingScreen onSkip={onSkip} onOpenVault={onOpenVault} />)
    })
    await flushReact()

    expect(container.textContent).toContain(
      'What kind of work do you usually do? Select below to see recommended extensions.'
    )

    const pills = [...container.querySelectorAll<HTMLButtonElement>('[data-onboarding-topic]')]
    expect(pills.map((btn) => btn.dataset.onboardingTopic)).toEqual([
      'Science',
      'Study',
      'Writing',
      'Coding'
    ])
    // Before selecting any topic, no extension rows are shown yet.
    expect(container.querySelectorAll('[data-onboarding-ext]')).toHaveLength(0)
  })

  it('toggles topic pills to show matching official extensions ranked by match count and hides non-matching ones', async () => {
    installMockPiframe()

    act(() => {
      root.render(<OnboardingScreen onSkip={vi.fn()} onOpenVault={vi.fn()} />)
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

    // Adding Coding ranks piframe-notebook first (matches 2 topics: Science + Coding),
    // followed by piframe-pdf (1) and piframe-text-editor (1), excluding piframe-markdown (0).
    act(() => {
      codingPill.click()
    })
    await flushReact()

    const afterBoth = [...container.querySelectorAll<HTMLElement>('[data-onboarding-ext]')].map(
      (el) => el.dataset.onboardingExt
    )
    expect(afterBoth).toEqual(['piframe-notebook', 'piframe-pdf', 'piframe-text-editor'])
  })

  it('pre-marks packages already configured in listPackages() (both npm:<name> and local path)', async () => {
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
      root.render(<OnboardingScreen onSkip={vi.fn()} onOpenVault={vi.fn()} />)
    })
    await flushReact()

    const studyPill = container.querySelector<HTMLButtonElement>('[data-onboarding-topic="Study"]')!
    act(() => {
      studyPill.click()
    })
    await flushReact()

    const mdRow = container.querySelector<HTMLElement>('[data-onboarding-ext="piframe-markdown"]')!
    const pdfRow = container.querySelector<HTMLElement>('[data-onboarding-ext="piframe-pdf"]')!
    const nbRow = container.querySelector<HTMLElement>('[data-onboarding-ext="piframe-notebook"]')!

    expect(mdRow.dataset.state).toBe('installed')
    expect(pdfRow.dataset.state).toBe('installed')
    expect(nbRow.dataset.state).toBe('idle')
  })

  it('installs an extension globally (user scope) with spinner while pending and checkmark when complete', async () => {
    let resolveInstall!: () => void
    const installPromise = new Promise<PiPackageInfo[]>((resolve) => {
      resolveInstall = () =>
        resolve([{ source: 'npm:piframe-notebook', scope: 'user', filtered: false }])
    })
    const { installPackage } = installMockPiframe({
      installPackage: () => installPromise
    })

    act(() => {
      root.render(<OnboardingScreen onSkip={vi.fn()} onOpenVault={vi.fn()} />)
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
    act(() => {
      nbRow.click()
    })

    expect(installPackage).toHaveBeenCalledWith('npm:piframe-notebook', 'user')
    expect(nbRow.getAttribute('aria-busy')).toBe('true')
    expect(nbRow.dataset.state).toBe('installing')

    await act(async () => {
      resolveInstall()
      await installPromise
    })
    await flushReact()

    expect(nbRow.getAttribute('aria-busy')).toBe('false')
    expect(nbRow.dataset.state).toBe('installed')
  })

  it('shows retryable error when offline while keeping Skip for now and Open Vault enabled', async () => {
    let attempt = 0
    const { getOfficialCatalog } = installMockPiframe({
      getOfficialCatalog: async () => {
        attempt += 1
        if (attempt === 1) throw new Error('Network offline')
        return SAMPLE_CATALOG
      }
    })
    const onSkip = vi.fn()
    const onOpenVault = vi.fn()

    act(() => {
      root.render(<OnboardingScreen onSkip={onSkip} onOpenVault={onOpenVault} />)
    })
    await flushReact()

    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/offline|could not/i)

    const skipBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      /skip for now/i.test(b.textContent ?? '')
    )!
    const openBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      /open vault/i.test(b.textContent ?? '')
    )!
    const retryBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      /retry/i.test(b.textContent ?? '')
    )!

    expect(skipBtn.disabled).toBe(false)
    expect(openBtn.disabled).toBe(false)

    act(() => {
      retryBtn.click()
    })
    await flushReact()

    expect(getOfficialCatalog).toHaveBeenCalledTimes(2)
    expect(container.querySelectorAll('[data-onboarding-topic]')).toHaveLength(4)

    act(() => {
      skipBtn.click()
      openBtn.click()
    })
    expect(onSkip).toHaveBeenCalledTimes(1)
    expect(onOpenVault).toHaveBeenCalledTimes(1)
  })

  it('counts only official catalog extensions in footer, keeps native button role inside listitem, and disables installed rows', async () => {
    installMockPiframe({
      listPackages: async () => [
        { source: 'npm:unrelated-third-party-pkg', scope: 'user', filtered: false },
        { source: 'npm:piframe-markdown', scope: 'user', filtered: false }
      ]
    })

    act(() => {
      root.render(<OnboardingScreen onSkip={vi.fn()} onOpenVault={vi.fn()} />)
    })
    await flushReact()

    // Only 1 official package is installed, not 2.
    expect(container.querySelector('.onboarding-installed-count')?.textContent?.trim()).toBe(
      '1 installed'
    )

    const writingPill = container.querySelector<HTMLButtonElement>(
      '[data-onboarding-topic="Writing"]'
    )!
    act(() => {
      writingPill.click()
    })
    await flushReact()

    const mdBtn = container.querySelector<HTMLButtonElement>(
      '[data-onboarding-ext="piframe-markdown"]'
    )!
    expect(mdBtn.getAttribute('role')).toBeNull()
    expect(mdBtn.parentElement?.getAttribute('role')).toBe('listitem')
    expect(mdBtn.disabled).toBe(true)
  })

  it('lists official extensions directly when published packages have no topics yet', async () => {
    installMockPiframe({
      getOfficialCatalog: async () => ({
        topics: [],
        entries: [
          {
            name: 'piframe-markdown',
            version: '0.1.0',
            description: 'Markdown editor',
            installSpec: 'npm:piframe-markdown',
            topics: [],
            surfaces: ['File handler']
          }
        ]
      })
    })

    act(() => {
      root.render(<OnboardingScreen onSkip={vi.fn()} onOpenVault={vi.fn()} />)
    })
    await flushReact()

    expect(container.querySelectorAll('[data-onboarding-topic]')).toHaveLength(0)
    expect(
      container.querySelector('[data-onboarding-ext="piframe-markdown"]')
    ).not.toBeNull()
  })
})
