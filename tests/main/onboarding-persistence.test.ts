import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { IPC_CHANNELS } from '../../src/shared/ipc'
import { PiframeStateStore, getProjectSettingsPath } from '../../src/main/project/piframe-store'
import { PiAuthManager } from '../../src/main/pi/auth'
import { PiSdkService } from '../../src/main/pi/service'
import { PiframeExtensionManager } from '../../src/main/extensions/manager'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('onboardingCompleted global-only persistence', () => {
  it('defaults to false, persists globally, and ignores project-level overrides', () => {
    const homeDir = makeTempDir('piframe-home-')
    const projectDir = makeTempDir('piframe-project-')
    const store = new PiframeStateStore(homeDir)

    expect(store.getGlobalSettings().onboardingCompleted).toBe(false)
    expect(store.getMergedSettings(null).settings.onboardingCompleted).toBe(false)

    // Even if a project writes onboardingCompleted: true in <project>/.piframe/settings.json,
    // it must be ignored because onboardingCompleted is global-only.
    const projectSettingsPath = getProjectSettingsPath(projectDir)
    mkdirSync(path.dirname(projectSettingsPath), { recursive: true })
    writeFileSync(projectSettingsPath, JSON.stringify({ onboardingCompleted: true }), 'utf8')

    expect(store.getProjectOverrides(projectDir)).toEqual({})
    expect(store.getMergedSettings(projectDir).settings.onboardingCompleted).toBe(false)

    // Project-scoped update must not write onboardingCompleted into project overrides.
    store.updateSettings(projectDir, { onboardingCompleted: true }, 'project')
    expect(store.getProjectOverrides(projectDir)).toEqual({})
    expect(store.getGlobalSettings().onboardingCompleted).toBe(false)

    // Global update persists across fresh store instances.
    store.updateSettings(null, { onboardingCompleted: true }, 'global')
    const reloaded = new PiframeStateStore(homeDir)
    expect(reloaded.getGlobalSettings().onboardingCompleted).toBe(true)
    expect(reloaded.getMergedSettings(null).settings.onboardingCompleted).toBe(true)
  })
})

describe('PiSdkService package mutation serialization', () => {
  it('serializes concurrent installPackage calls so they never overlap', async () => {
    const events: string[] = []
    let active = 0
    let maxConcurrent = 0

    const agentDir = makeTempDir('pi-agent-')
    const service = new PiSdkService(
      {
        getProjectPath: () => null,
        getSettings: () => ({}) as never
      } as never,
      {
        agentDir,
        authManager: new PiAuthManager({ agentDir }),
        extensionManager: new PiframeExtensionManager()
      }
    )

    // Stub internal packageService + reloadResources to verify queueing behavior.
    const fakePkgSvc = {
      cwd: '',
      install: async (source: string) => {
        active += 1
        maxConcurrent = Math.max(maxConcurrent, active)
        events.push(`start:${source}`)
        await new Promise((r) => setTimeout(r, 25))
        events.push(`end:${source}`)
        active -= 1
        return []
      }
    }
    ;(service as unknown as { ensurePackageService: () => unknown }).ensurePackageService = () =>
      fakePkgSvc
    ;(service as unknown as { reloadResources: () => Promise<unknown> }).reloadResources = async () =>
      ({})

    await Promise.all([
      service.installPackage('npm:piframe-markdown', 'user'),
      service.installPackage('npm:piframe-pdf', 'user'),
      service.installPackage('npm:piframe-notebook', 'user')
    ])

    expect(maxConcurrent).toBe(1)
    expect(events).toEqual([
      'start:npm:piframe-markdown',
      'end:npm:piframe-markdown',
      'start:npm:piframe-pdf',
      'end:npm:piframe-pdf',
      'start:npm:piframe-notebook',
      'end:npm:piframe-notebook'
    ])
  })

  it('does not run reloadResources or queued installs after dispose()', async () => {
    const agentDir = makeTempDir('pi-agent-')
    const service = new PiSdkService(
      {
        getProjectPath: () => null,
        getSettings: () => ({}) as never
      } as never,
      {
        agentDir,
        authManager: new PiAuthManager({ agentDir }),
        extensionManager: new PiframeExtensionManager()
      }
    )

    let resolveFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      resolveFirst = resolve
    })
    const installed: string[] = []
    let reloadCalls = 0

    const fakePkgSvc = {
      cwd: '',
      install: async (source: string) => {
        installed.push(source)
        if (source === 'npm:piframe-markdown') {
          await firstGate
        }
        return []
      }
    }
    ;(service as unknown as { ensurePackageService: () => unknown }).ensurePackageService = () =>
      fakePkgSvc
    ;(service as unknown as { reloadResources: () => Promise<unknown> }).reloadResources = async () => {
      reloadCalls += 1
      return {}
    }

    const first = service.installPackage('npm:piframe-markdown', 'user')
    const second = service.installPackage('npm:piframe-pdf', 'user')

    // Yield so the first install starts, then dispose before it finishes.
    await new Promise((r) => setTimeout(r, 10))
    await service.dispose()
    resolveFirst()

    await Promise.all([first, second])

    expect(installed).toEqual(['npm:piframe-markdown'])
    expect(reloadCalls).toBe(0)
  })

  it('uses valid @piframe/ui tokens in onboarding CSS and exposes app:resizeWelcomeWindow IPC', () => {
    const stylesCss = readFileSync(
      path.resolve(import.meta.dirname, '../../src/renderer/styles/styles.css'),
      'utf8'
    )
    const onboardingBlock = stylesCss.slice(stylesCss.indexOf('/* First-run onboarding screen */'))
    expect(onboardingBlock.length).toBeGreaterThan(0)
    expect(onboardingBlock).not.toContain('--surface')
    expect(onboardingBlock).not.toContain('--chip-hover')
    expect(onboardingBlock).toMatch(/\.onboarding-brand h1\s*\{[^}]*font-size:\s*1\.65rem/s)
    expect(onboardingBlock).toMatch(
      /\.onboarding-prompt-title\s*\{[^}]*font-size:\s*1\.25rem[^}]*font-weight:\s*700[^}]*text-align:\s*center/s
    )
    expect(onboardingBlock).toMatch(
      /\.onboarding-prompt-subtitle\s*\{[^}]*font-size:\s*0\.85rem[^}]*text-align:\s*center/s
    )
    expect(onboardingBlock).toMatch(
      /\.onboarding-pill-cloud\s*\{[^}]*justify-content:\s*center[^}]*max-width:/s
    )
    expect(onboardingBlock).toMatch(
      /\.onboarding-example-btn\.pf-btn\s*\{[^}]*background:\s*#2563eb[^}]*border:\s*1px solid var\(--border\)[^}]*background-clip:\s*padding-box/s
    )
    expect(onboardingBlock).toMatch(
      /\.onboarding-body\s*\{[^}]*scrollbar-gutter:\s*stable both-edges/s
    )
    expect(onboardingBlock).toMatch(
      /\.onboarding-content\s*\{[^}]*padding:\s*var\(--onboarding-pad\) calc\(var\(--onboarding-pad\) - 10px\)/s
    )
    expect(onboardingBlock).not.toMatch(/\.onboarding-footer\s*\{[^}]*margin-top:\s*auto/s)
    expect(onboardingBlock).not.toContain('.onboarding-ext-surfaces')
    expect(IPC_CHANNELS.app.resizeWelcomeWindow).toBe('app:resizeWelcomeWindow')
    expect(IPC_CHANNELS.app.fitOnboardingWindow).toBe('app:fitOnboardingWindow')
    expect(IPC_CHANNELS.project.createExampleProject).toBe('project:createExampleProject')
  })
})
