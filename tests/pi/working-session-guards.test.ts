import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PiframeExtensionManager } from '../../src/main/extensions'
import { PiAuthManager, PiSdkService } from '../../src/main/pi'
import { VaultManager } from '../../src/main/vault'

describe('PiSdkService working-session model/thinking guards', () => {
  let vaultDir: string
  let agentDir: string
  let vaultManager: VaultManager
  let authManager: PiAuthManager
  let extensionManager: PiframeExtensionManager
  let piService: PiSdkService

  beforeEach(() => {
    vaultDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-working-guard-vault-'))
    agentDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-working-guard-agent-'))

    vaultManager = new VaultManager({ piframeHomeDir: path.join(agentDir, 'piframe-home') })
    vaultManager.open(vaultDir)

    authManager = new PiAuthManager({ agentDir })
    extensionManager = new PiframeExtensionManager()
    piService = new PiSdkService(vaultManager, {
      authManager,
      extensionManager,
      agentDir,
      sessionsWatchDebounceMs: 30
    })
  })

  afterEach(async () => {
    await piService.dispose()
    await extensionManager.dispose()
    await authManager.dispose()
    vaultManager.close()
    rmSync(vaultDir, { recursive: true, force: true })
    rmSync(agentDir, { recursive: true, force: true })
  })

  it('rejects setModel and setThinkingLevel while the session is busy', async () => {
    const session = await piService.createSession('Working Session')
    const managed = (piService as unknown as { sessions: Map<string, { busy: boolean }> }).sessions.get(
      session.id
    )
    expect(managed).toBeDefined()
    managed!.busy = true

    await expect(piService.setModel(session.id, 'anthropic', 'claude-sonnet-4-5')).rejects.toThrow(
      'Cannot change model while the assistant is working.'
    )
    await expect(piService.setThinkingLevel(session.id, 'high')).rejects.toThrow(
      'Cannot change thinking level while the assistant is working.'
    )

    // Once idle, thinking level changes succeed again.
    managed!.busy = false
    const updated = await piService.setThinkingLevel(session.id, 'low')
    expect(updated.thinkingLevel).toBe('low')
  })
})
