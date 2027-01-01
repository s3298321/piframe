import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ProjectTrustStore } from '@earendil-works/pi-coding-agent'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExtensionSettingsStore } from '../../src/main/extensions/settings-store'
import { PiframeExtensionManager } from '../../src/main/extensions/manager'
import { PiAuthManager } from '../../src/main/pi/auth'
import { PiSdkService } from '../../src/main/pi/service'
import { evaluateProjectTrust, setProjectTrustDecision } from '../../src/main/pi/trust'
import { ProjectManager } from '../../src/main/project/manager'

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

describe('ExtensionSettingsStore', () => {
  it('defaults to piframe target under <piframeHome>/extension-settings and <project>/.piframe/extension-settings without touching .pi', () => {
    const agentDir = makeTempDir('piframe-agent-')
    const piframeHomeDir = makeTempDir('piframe-home-')
    const projectDir = makeTempDir('piframe-project-')
    const store = new ExtensionSettingsStore({ agentDir, piframeHomeDir })
    const changes: Array<{ extensionId: string; target: string; scope: string; key?: string }> = []
    store.onChange((ev) => changes.push(ev))

    store.updateContext({ projectPath: projectDir, projectTrusted: false })

    // Global settings work even when project is untrusted
    store.set('my-ext', 'theme', 'compact', 'user')
    store.set('my-ext', 'tabSize', 4, 'user')

    expect(existsSync(path.join(piframeHomeDir, 'extension-settings', 'my-ext.json'))).toBe(true)
    expect(existsSync(path.join(agentDir, 'piframe-extension-settings'))).toBe(false)
    expect(existsSync(path.join(projectDir, '.pi'))).toBe(false)
    expect(store.getAll('my-ext', 'user')).toEqual({ theme: 'compact', tabSize: 4 })
    expect(store.get('my-ext', 'tabSize')).toBe(4)

    // Untrusted project cannot write project-scoped settings
    expect(() => store.set('my-ext', 'tabSize', 2, 'project')).toThrow(/not trusted/i)

    // Trust project -> project settings saved under <project>/.piframe/extension-settings/<extId>.json and override global
    store.updateContext({ projectPath: projectDir, projectTrusted: true })
    store.set('my-ext', 'tabSize', 2, 'project')

    const projectFile = path.join(projectDir, '.piframe', 'extension-settings', 'my-ext.json')
    expect(existsSync(projectFile)).toBe(true)
    expect(existsSync(path.join(projectDir, '.pi'))).toBe(false)
    // Writing project-scoped piframe settings also ensures <project>/.piframe/.gitignore exists
    expect(readFileSync(path.join(projectDir, '.piframe', '.gitignore'), 'utf8')).toBe('state.json\n')
    expect(store.getAll('my-ext', 'project')).toEqual({ tabSize: 2 })
    expect(store.getAll('my-ext', 'effective')).toEqual({ theme: 'compact', tabSize: 2 })
    expect(store.get('my-ext', 'tabSize', 'effective')).toBe(2)
    expect(store.get('my-ext', 'tabSize', 'user')).toBe(4)

    // Revoking trust stops reading project overrides without deleting the file
    store.updateContext({ projectPath: projectDir, projectTrusted: false })
    expect(store.getAll('my-ext', 'effective')).toEqual({ theme: 'compact', tabSize: 4 })
    expect(store.getAll('my-ext', 'project')).toEqual({})

    // Delete & reset
    store.updateContext({ projectPath: projectDir, projectTrusted: true })
    store.delete('my-ext', 'tabSize', 'project')
    expect(existsSync(projectFile)).toBe(false)
    expect(store.get('my-ext', 'tabSize', 'effective')).toBe(4)

    store.reset('my-ext', 'user')
    expect(store.getAll('my-ext', 'effective')).toEqual({})
    expect(changes.length).toBeGreaterThanOrEqual(4)
    expect(changes.every((c) => c.target === 'piframe')).toBe(true)
  })

  it('stores pi-target settings under <agentDir>/piframe-extension-settings and <project>/.pi/piframe-extension-settings', () => {
    const agentDir = makeTempDir('piframe-agent-')
    const piframeHomeDir = makeTempDir('piframe-home-')
    const projectDir = makeTempDir('piframe-project-')
    const store = new ExtensionSettingsStore({ agentDir, piframeHomeDir })
    store.updateContext({ projectPath: projectDir, projectTrusted: true })

    store.set('search-ext', 'provider', 'exa', 'user', 'pi')
    store.set('search-ext', 'maxResults', 10, 'project', 'pi')

    expect(
      existsSync(path.join(agentDir, 'piframe-extension-settings', 'search-ext.json'))
    ).toBe(true)
    expect(
      existsSync(path.join(projectDir, '.pi', 'piframe-extension-settings', 'search-ext.json'))
    ).toBe(true)
    expect(existsSync(path.join(piframeHomeDir, 'extension-settings'))).toBe(false)
    expect(existsSync(path.join(projectDir, '.piframe'))).toBe(false)

    expect(store.getAll('search-ext', 'effective', 'pi')).toEqual({
      provider: 'exa',
      maxResults: 10
    })
    expect(store.getAll('search-ext', 'effective', 'piframe')).toEqual({})
  })

  it('keeps piframe and pi targets completely independent (non-merged) without touching agentDir on piframe writes', () => {
    const baseDir = makeTempDir('piframe-isolation-')
    const nonExistentAgentDir = path.join(baseDir, 'never-created-pi-agent')
    const piframeHomeDir = path.join(baseDir, 'piframe-home')
    const projectDir = makeTempDir('piframe-project-')
    const store = new ExtensionSettingsStore({
      agentDir: nonExistentAgentDir,
      piframeHomeDir
    })
    store.updateContext({ projectPath: projectDir, projectTrusted: true })

    // Writing piframe settings/secrets must NOT touch or create agentDir
    store.set('dual-ext', 'version', 1, 'user', 'piframe')
    store.set('dual-ext', 'mode', 'ui-compact', 'project', 'piframe')
    store.setSecret('dual-ext', 'apiKey', 'sk-pf-87654321', 'piframe')
    expect(existsSync(nonExistentAgentDir)).toBe(false)

    // Same key names can coexist independently in pi target without colliding or shadowing
    store.set('dual-ext', 'version', 2, 'user', 'pi')
    store.set('dual-ext', 'mode', 'cli-fast', 'project', 'pi')
    store.setSecret('dual-ext', 'apiKey', 'sk-pi-12345678', 'pi')

    expect(store.getAll('dual-ext', 'effective', 'piframe')).toEqual({
      version: 1,
      mode: 'ui-compact'
    })
    expect(store.getAll('dual-ext', 'effective', 'pi')).toEqual({
      version: 2,
      mode: 'cli-fast'
    })
    expect(store.resolveSecret('dual-ext', 'apiKey', undefined, 'piframe')).toBe('sk-pf-87654321')
    expect(store.resolveSecret('dual-ext', 'apiKey', undefined, 'pi')).toBe('sk-pi-12345678')
  })

  it('stores secrets strictly globally with 0o600 permissions per target and supports Pi literal, $ENV_VAR, and !command resolution', () => {
    const agentDir = makeTempDir('piframe-agent-')
    const piframeHomeDir = makeTempDir('piframe-home-')
    const projectDir = makeTempDir('piframe-project-')
    const commandRunner = vi.fn((cmd: string) => (cmd === 'echo secret-from-op' ? 'op-token-99' : undefined))
    const store = new ExtensionSettingsStore({
      agentDir,
      piframeHomeDir,
      env: { EXA_API_KEY: 'exa-env-12345', CUSTOM_TOKEN: 'tok-from-env' },
      commandRunner
    })
    store.updateContext({ projectPath: projectDir, projectTrusted: true })

    // 1. Default piframe literal secret -> <piframeHome>/extension-secrets/<id>.json (0o600), NEVER in project
    const literalStatus = store.setSecret('search-ext', 'apiKey', 'sk-live-12345678abcd')
    expect(literalStatus).toEqual({
      key: 'apiKey',
      configured: true,
      source: 'stored',
      maskedPreview: '••••abcd'
    })

    const pfSecretsFile = path.join(piframeHomeDir, 'extension-secrets', 'search-ext.json')
    expect(existsSync(pfSecretsFile)).toBe(true)
    expect(existsSync(path.join(projectDir, '.piframe', 'extension-secrets'))).toBe(false)
    expect(existsSync(path.join(projectDir, '.pi', 'piframe-extension-secrets'))).toBe(false)
    if (process.platform !== 'win32') {
      expect(statSync(pfSecretsFile).mode & 0o777).toBe(0o600)
    }
    expect(store.resolveSecret('search-ext', 'apiKey')).toBe('sk-live-12345678abcd')

    // 1b. Pi-shared secret -> <agentDir>/piframe-extension-secrets/<id>.json (0o600)
    const piSecretStatus = store.setSecret('search-ext', 'sharedKey', 'sk-shared-99998888', 'pi')
    expect(piSecretStatus.configured).toBe(true)
    const piSecretsFile = path.join(agentDir, 'piframe-extension-secrets', 'search-ext.json')
    expect(existsSync(piSecretsFile)).toBe(true)
    if (process.platform !== 'win32') {
      expect(statSync(piSecretsFile).mode & 0o777).toBe(0o600)
    }
    expect(store.resolveSecret('search-ext', 'sharedKey', undefined, 'pi')).toBe(
      'sk-shared-99998888'
    )
    expect(store.resolveSecret('search-ext', 'sharedKey', undefined, 'piframe')).toBeUndefined()

    // 2. $ENV_VAR reference stored in secrets file
    const envRefStatus = store.setSecret('search-ext', 'token', '$CUSTOM_TOKEN')
    expect(envRefStatus).toEqual({
      key: 'token',
      configured: true,
      source: 'env',
      envVar: 'CUSTOM_TOKEN'
    })
    expect(store.resolveSecret('search-ext', 'token')).toBe('tok-from-env')

    // 3. !command hook (cached across calls)
    const cmdStatus = store.setSecret('search-ext', 'opSecret', '!echo secret-from-op')
    expect(cmdStatus).toEqual({
      key: 'opSecret',
      configured: true,
      source: 'command',
      maskedPreview: '!…'
    })
    expect(store.resolveSecret('search-ext', 'opSecret')).toBe('op-token-99')
    expect(store.resolveSecret('search-ext', 'opSecret')).toBe('op-token-99')
    expect(commandRunner).toHaveBeenCalledTimes(1)

    // 4. Unstored secret with envVar fallback
    expect(store.getSecretStatus('search-ext', 'exaKey', 'EXA_API_KEY')).toEqual({
      key: 'exaKey',
      configured: true,
      source: 'env',
      envVar: 'EXA_API_KEY'
    })
    expect(store.resolveSecret('search-ext', 'exaKey', 'EXA_API_KEY')).toBe('exa-env-12345')
    expect(store.getSecretStatus('search-ext', 'missingKey', 'NO_SUCH_VAR')).toEqual({
      key: 'missingKey',
      configured: false,
      source: 'none',
      envVar: 'NO_SUCH_VAR'
    })

    // 5. listSecrets & deleteSecret
    expect(store.listSecrets('search-ext').map((s) => s.key)).toEqual([
      'apiKey',
      'opSecret',
      'token'
    ])
    expect(store.listSecrets('search-ext', 'pi').map((s) => s.key)).toEqual(['sharedKey'])
    store.deleteSecret('search-ext', 'apiKey')
    expect(store.getSecretStatus('search-ext', 'apiKey').configured).toBe(false)
    expect(store.resolveSecret('search-ext', 'apiKey')).toBeUndefined()
  })

  it('rejects invalid extension IDs, targets, and forbidden prototype keys', () => {
    const agentDir = makeTempDir('piframe-agent-')
    const piframeHomeDir = makeTempDir('piframe-home-')
    const store = new ExtensionSettingsStore({ agentDir, piframeHomeDir })

    expect(() => store.getAll('../escape')).toThrow(/Invalid extension ID/i)
    expect(() => store.set('a/b', 'k', 1)).toThrow(/Invalid extension ID/i)
    expect(() => store.set('my-ext', '__proto__', 1)).toThrow(/Forbidden setting key/i)
    expect(() => store.set('my-ext', 'constructor', 1)).toThrow(/Forbidden setting key/i)
    expect(() => store.setSecret('my-ext', 'apiKey', '   ')).toThrow(/non-empty/i)
    expect(() => store.getAll('my-ext', 'effective', 'invalid' as 'pi')).toThrow(
      /Invalid extension settings target/i
    )
  })

  it('auto-approves a clean not_needed project on explicit project write via ensureProjectTrust, but still blocks pending and denied projects', () => {
    const agentDir = makeTempDir('piframe-agent-')
    const piframeHomeDir = makeTempDir('piframe-home-')

    const makeEnsurer = () => (projectPath: string) => {
      const trust = evaluateProjectTrust(projectPath, { piAgentDir: agentDir })
      if (trust.state === 'not_needed') {
        setProjectTrustDecision(projectPath, 'approved', { piAgentDir: agentDir })
        return true
      }
      return trust.state === 'approved'
    }

    // 1. Fresh clean project (`not_needed`) -> explicit write auto-approves trust and saves
    const freshProject = makeTempDir('piframe-fresh-project-')
    const store = new ExtensionSettingsStore({
      agentDir,
      piframeHomeDir,
      ensureProjectTrust: makeEnsurer()
    })
    store.updateContext({ projectPath: freshProject, projectTrusted: false })
    expect(evaluateProjectTrust(freshProject, { piAgentDir: agentDir }).state).toBe('not_needed')

    store.set('piframe-notebook', 'defaultPythonPath', '.venv/bin/python', 'project')
    expect(
      existsSync(path.join(freshProject, '.piframe', 'extension-settings', 'piframe-notebook.json'))
    ).toBe(true)
    expect(new ProjectTrustStore(agentDir).get(freshProject)).toBe(true)
    expect(store.get('piframe-notebook', 'defaultPythonPath', 'project')).toBe('.venv/bin/python')

    // 2. Pending project (pre-existing untrusted .pi/settings.json) -> write is still blocked
    const pendingProject = makeTempDir('piframe-pending-project-')
    mkdirSync(path.join(pendingProject, '.pi'), { recursive: true })
    writeFileSync(path.join(pendingProject, '.pi', 'settings.json'), '{}', 'utf8')
    store.updateContext({ projectPath: pendingProject, projectTrusted: false })
    expect(evaluateProjectTrust(pendingProject, { piAgentDir: agentDir }).state).toBe('pending')
    expect(() =>
      store.set('piframe-notebook', 'defaultPythonPath', '.venv/bin/python', 'project')
    ).toThrow(/not trusted/i)
    expect(
      existsSync(path.join(pendingProject, '.piframe', 'extension-settings', 'piframe-notebook.json'))
    ).toBe(false)

    // 3. Explicitly denied project -> write is still blocked
    const deniedProject = makeTempDir('piframe-denied-project-')
    setProjectTrustDecision(deniedProject, 'denied', { piAgentDir: agentDir })
    store.updateContext({ projectPath: deniedProject, projectTrusted: false })
    expect(() =>
      store.set('piframe-notebook', 'defaultPythonPath', '.venv/bin/python', 'project')
    ).toThrow(/not trusted/i)
  })

  it('does not auto-approve trust on project-scoped delete or reset, and survives PiSdkService resource loads & project switches', async () => {
    const agentDir = makeTempDir('piframe-svc-agent-')
    const piframeHomeDir = makeTempDir('piframe-svc-home-')
    const project1 = makeTempDir('piframe-svc-project1-')
    const project2 = makeTempDir('piframe-svc-project2-')

    const vm = new ProjectManager({ piframeHomeDir })
    const authManager = new PiAuthManager({ agentDir })
    const extManager = new PiframeExtensionManager({ piframeHomeDir })
    const piService = new PiSdkService(vm, {
      agentDir,
      authManager,
      extensionManager: extManager
    })

    try {
      // Open fresh project 1 and run full resource load (initializes packageService)
      vm.open(project1)
      await piService.ensureResourcesLoaded()
      expect(evaluateProjectTrust(project1, { piAgentDir: agentDir }).state).toBe('not_needed')

      // No-op delete & reset on project scope must NOT write approval to trust.json
      extManager.getSettingsStore().delete('piframe-notebook', 'defaultPythonPath', 'project')
      extManager.getSettingsStore().reset('piframe-notebook', 'project')
      expect(new ProjectTrustStore(agentDir).get(project1)).toBeNull()
      expect(evaluateProjectTrust(project1, { piAgentDir: agentDir }).state).toBe('not_needed')

      // Explicit set on project scope auto-approves trust via PiSdkService and persists file
      extManager
        .getSettingsStore()
        .set('piframe-notebook', 'defaultPythonPath', '.venv/bin/python', 'project')
      expect(new ProjectTrustStore(agentDir).get(project1)).toBe(true)
      expect(
        existsSync(path.join(project1, '.piframe', 'extension-settings', 'piframe-notebook.json'))
      ).toBe(true)

      // Switch to fresh project 2 -> ensurePackageService creates a new PiPackageService;
      // callback must stay registered so explicit set in project 2 also auto-approves!
      vm.open(project2)
      await piService.reloadResources()
      expect(evaluateProjectTrust(project2, { piAgentDir: agentDir }).state).toBe('not_needed')

      extManager
        .getSettingsStore()
        .set('piframe-opencourse', 'defaultPythonPath', '.venv/bin/python', 'project')
      expect(new ProjectTrustStore(agentDir).get(project2)).toBe(true)
      expect(
        existsSync(path.join(project2, '.piframe', 'extension-settings', 'piframe-opencourse.json'))
      ).toBe(true)

      // Untrusted project with an existing project settings file -> delete & reset must throw without approving
      const pendingProject = makeTempDir('piframe-svc-pending-')
      const existingFile = path.join(
        pendingProject,
        '.piframe',
        'extension-settings',
        'piframe-notebook.json'
      )
      mkdirSync(path.dirname(existingFile), { recursive: true })
      writeFileSync(existingFile, JSON.stringify({ defaultPythonPath: '.venv/bin/python' }), 'utf8')
      vm.open(pendingProject)
      await piService.reloadResources()
      expect(evaluateProjectTrust(pendingProject, { piAgentDir: agentDir }).state).toBe('pending')

      expect(() =>
        extManager.getSettingsStore().delete('piframe-notebook', 'defaultPythonPath', 'project')
      ).toThrow(/not trusted/i)
      expect(() => extManager.getSettingsStore().reset('piframe-notebook', 'project')).toThrow(
        /not trusted/i
      )
      expect(existsSync(existingFile)).toBe(true)
      expect(new ProjectTrustStore(agentDir).get(pendingProject)).toBeNull()
    } finally {
      await piService.dispose()
      await extManager.dispose()
      vm.close()
    }
  })
})
