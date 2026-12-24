import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PiframeExtensionManager } from '../../src/main/extensions'
import {
  deleteSessionFileOnDisk,
  expandTildePath,
  getPiDefaultSessionDir,
  PI_SESSION_DIR_ENV,
  PiAuthManager,
  PiSdkService,
  resolveVaultSessionsDir,
  scanSessionsDir
} from '../../src/main/pi'
import { VaultManager } from '../../src/main/vault'

describe('Pi session directory resolution & custom folder filtering (B1–B6)', () => {
  let tmpDir: string
  let vaultA: string
  let vaultB: string
  let agentDir: string
  let customEnvDir: string
  let customSettingsDir: string
  let prevSessionDirEnv: string | undefined

  beforeEach(() => {
    tmpDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'piframe-sessdir-')))
    vaultA = path.join(tmpDir, 'vault-a')
    vaultB = path.join(tmpDir, 'vault-b')
    agentDir = path.join(tmpDir, 'pi-agent')
    customEnvDir = path.join(tmpDir, 'custom-env-sessions')
    customSettingsDir = path.join(tmpDir, 'custom-settings-sessions')
    mkdirSync(vaultA, { recursive: true })
    mkdirSync(vaultB, { recursive: true })
    mkdirSync(agentDir, { recursive: true })
    prevSessionDirEnv = process.env[PI_SESSION_DIR_ENV]
    delete process.env[PI_SESSION_DIR_ENV]
  })

  afterEach(() => {
    if (prevSessionDirEnv === undefined) {
      delete process.env[PI_SESSION_DIR_ENV]
    } else {
      process.env[PI_SESSION_DIR_ENV] = prevSessionDirEnv
    }
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('follows Pi precedence: PI_CODING_AGENT_SESSION_DIR (with ~ expansion) > settings.sessionDir > Pi default', () => {
    // 1. Default (no env var, no setting)
    const defaultSm = SettingsManager.create(vaultA, agentDir)
    const def = resolveVaultSessionsDir(vaultA, {
      agentDir,
      settingsManager: defaultSm,
      env: {}
    })
    expect(def.source).toBe('default')
    expect(def.isCustom).toBe(false)
    expect(def.dir).toBe(getPiDefaultSessionDir(vaultA, agentDir))

    // 2. Setting (`~/.pi/agent/settings.json` sessionDir)
    writeFileSync(
      path.join(agentDir, 'settings.json'),
      JSON.stringify({ sessionDir: customSettingsDir }),
      'utf8'
    )
    const withSettingsSm = SettingsManager.create(vaultA, agentDir)
    const fromSettings = resolveVaultSessionsDir(vaultA, {
      agentDir,
      settingsManager: withSettingsSm,
      env: {}
    })
    expect(fromSettings.source).toBe('settings')
    expect(fromSettings.isCustom).toBe(true)
    expect(fromSettings.dir).toBe(customSettingsDir)

    // 3. Env var beats setting and expands ~
    const fromEnv = resolveVaultSessionsDir(vaultA, {
      agentDir,
      settingsManager: withSettingsSm,
      env: { [PI_SESSION_DIR_ENV]: customEnvDir }
    })
    expect(fromEnv.source).toBe('env')
    expect(fromEnv.isCustom).toBe(true)
    expect(fromEnv.dir).toBe(customEnvDir)

    const tildeExpanded = resolveVaultSessionsDir(vaultA, {
      agentDir,
      settingsManager: withSettingsSm,
      env: { [PI_SESSION_DIR_ENV]: '~/custom-pi-sessions' }
    })
    expect(tildeExpanded.dir).toBe(expandTildePath('~/custom-pi-sessions'))
    expect(tildeExpanded.dir).toBe(path.join(os.homedir(), 'custom-pi-sessions'))
  })

  it('filters sessions in a custom shared folder by header cwd and constrains delete/rename to the resolved folder', async () => {
    mkdirSync(customSettingsDir, { recursive: true })
    writeFileSync(
      path.join(agentDir, 'settings.json'),
      JSON.stringify({ sessionDir: customSettingsDir }),
      'utf8'
    )

    // Seed one session for vaultA and one for vaultB in the same custom directory.
    const smA = SessionManager.create(vaultA, customSettingsDir)
    smA.appendMessage({ role: 'user', content: 'Hello from vault A', timestamp: 1000 })
    smA.appendMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'Reply A' }],
      api: 'anthropic-messages',
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      usage: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
      },
      stopReason: 'stop',
      timestamp: 1001
    })

    const smB = SessionManager.create(vaultB, customSettingsDir)
    smB.appendMessage({ role: 'user', content: 'Hello from vault B', timestamp: 2000 })
    smB.appendMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'Reply B' }],
      api: 'anthropic-messages',
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      usage: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
      },
      stopReason: 'stop',
      timestamp: 2001
    })

    // Direct scan with filterCwd only sees matching vault
    expect(scanSessionsDir(customSettingsDir, { filterCwd: vaultA }).map((s) => s.id)).toEqual([
      smA.getSessionId()
    ])
    expect(scanSessionsDir(customSettingsDir, { filterCwd: vaultB }).map((s) => s.id)).toEqual([
      smB.getSessionId()
    ])

    // Full PiSdkService integration in vaultA
    const vm = new VaultManager({ piframeHomeDir: path.join(tmpDir, 'piframe-home') })
    vm.open(vaultA)
    const authManager = new PiAuthManager({ agentDir })
    const extensionManager = new PiframeExtensionManager()
    const service = new PiSdkService(vm, { authManager, extensionManager, agentDir })

    try {
      const listed = await service.listSessions()
      expect(listed.map((s) => s.id)).toEqual([smA.getSessionId()])

      // A filtered session must never be addressable by ID, even after warming the cache.
      const foreign = smB.getSessionId()
      expect(await service.getSessionMessages(foreign)).toEqual([])
      await expect(service.renameSession(foreign, 'Wrong vault')).rejects.toThrow()
      await expect(service.deleteSession(foreign)).rejects.toThrow()
      await expect(service.getVoiceContext(foreign)).rejects.toThrow()
      expect(await service.searchSessions('Hello from vault B')).toEqual([])
      expect(existsSync(smB.getSessionFile()!)).toBe(true)

      // Rename works inside the resolved custom directory
      const renamed = await service.renameSession(smA.getSessionId(), 'Custom Dir Renamed')
      expect(renamed.title).toBe('Custom Dir Renamed')
      expect(path.dirname(renamed.sessionFile)).toBe(customSettingsDir)

      // Delete guard rejects files outside the resolved directory
      const outsideFile = path.join(tmpDir, 'outside.jsonl')
      writeFileSync(outsideFile, '{}', 'utf8')
      deleteSessionFileOnDisk(customSettingsDir, outsideFile)
      expect(existsSync(outsideFile)).toBe(true)

      // Delete works inside the resolved custom directory and does not touch vaultB's session
      await service.deleteSession(smA.getSessionId())
      expect(existsSync(smA.getSessionFile()!)).toBe(false)
      expect(existsSync(smB.getSessionFile()!)).toBe(true)
    } finally {
      await service.dispose()
      await extensionManager.dispose()
      await authManager.dispose()
      vm.close()
    }
  })

  it('isolates default directory collisions and rejects replaced files', async () => {
    const other = path.join(tmpDir, 'vault', 'a')
    mkdirSync(other, { recursive: true })
    const dir = getPiDefaultSessionDir(vaultA, agentDir)
    expect(getPiDefaultSessionDir(other, agentDir)).toBe(dir)
    const local = SessionManager.create(vaultA, dir)
    const foreign = SessionManager.create(other, dir)
    for (const sm of [local, foreign]) {
      sm.appendMessage({ role: 'user', content: sm.getCwd(), timestamp: 100 })
    }
    writeFileSync(path.join(dir, 'broken.jsonl'), '{"type":"message","id":"broken"}')
    const vm = new VaultManager({ piframeHomeDir: tmpDir })
    vm.open(vaultA)
    const authManager = new PiAuthManager({ agentDir })
    const extensionManager = new PiframeExtensionManager()
    const service = new PiSdkService(vm, { authManager, extensionManager, agentDir })
    try {
      expect((await service.listSessions()).map(s => s.id)).toEqual([local.getSessionId()])
      const updates: string[] = []
      service.onEvent(event => {
        if (event.type === 'session_updated') updates.push(event.sessionId)
      })
      foreign.appendSessionInfo('Foreign title')
      local.appendSessionInfo('Local title')
      await service.listSessions()
      expect(updates).toEqual([local.getSessionId()])
      expect(service.claimSession(1, local.getSessionId()).claimed).toBe(true)
      writeFileSync(local.getSessionFile()!, JSON.stringify(foreign.getHeader()) + '\n')
      expect(await service.getSessionMessages(local.getSessionId())).toEqual([])
      await expect(service.deleteSession(local.getSessionId())).rejects.toThrow()
      expect(existsSync(local.getSessionFile()!)).toBe(true)
    } finally {
      await service.dispose()
      await extensionManager.dispose()
      await authManager.dispose()
      vm.close()
    }
  })

  it('re-resolves session directory and restarts watcher when Pi settings reload', async () => {
    const vm = new VaultManager({ piframeHomeDir: path.join(tmpDir, 'piframe-home') })
    vm.open(vaultA)
    const authManager = new PiAuthManager({ agentDir })
    const extensionManager = new PiframeExtensionManager()
    const service = new PiSdkService(vm, { authManager, extensionManager, agentDir })

    try {
      const sDefault = await service.createSession('Default dir session')
      expect(path.dirname(sDefault.sessionFile)).toBe(getPiDefaultSessionDir(vaultA, agentDir))

      // Update Pi settings to point to customSettingsDir and reload resources
      writeFileSync(
        path.join(agentDir, 'settings.json'),
        JSON.stringify({ sessionDir: customSettingsDir }),
        'utf8'
      )
      await service.reloadResources()

      const sCustom = await service.createSession('Custom dir session')
      expect(path.dirname(sCustom.sessionFile)).toBe(customSettingsDir)
    } finally {
      await service.dispose()
      await extensionManager.dispose()
      await authManager.dispose()
      vm.close()
    }
  })
})
