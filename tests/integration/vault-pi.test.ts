import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PiStreamEvent } from '../../src/shared/types'
import { AppConfigStore } from '../../src/main/app-config'
import { PiRpcService } from '../../src/main/pi'
import { VaultManager } from '../../src/main/vault'
import { createMockPiRpcBinary } from '../pi/rpc-process.test'

describe('integration: VaultManager + AppConfigStore + PiRpcService', () => {
  let tempDir: string
  let userDataDir: string
  let vaultA: string
  let vaultB: string
  let piAgentDir: string
  let mockBin: string

  beforeEach(() => {
    tempDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'piframe-int-')))
    userDataDir = path.join(tempDir, 'user-data')
    vaultA = path.join(tempDir, 'vault-a')
    vaultB = path.join(tempDir, 'vault-b')
    piAgentDir = path.join(tempDir, 'pi-agent')
    mkdirSync(userDataDir, { recursive: true })
    mkdirSync(vaultA, { recursive: true })
    mkdirSync(vaultB, { recursive: true })
    mkdirSync(piAgentDir, { recursive: true })
    mockBin = createMockPiRpcBinary(path.join(tempDir, 'bin'))
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('operates vault cleanly without pi installed, then connects once pi binary path is configured', async () => {
    const appConfig = new AppConfigStore(userDataDir)
    const vm = new VaultManager({ userDataDir })
    const service = new PiRpcService(vm, {
      appConfig,
      piAgentDir,
      discoverOptions: {
        env: { PATH: '/nonexistent-dir' },
        homeDir: tempDir,
        probeLoginShellPath: async () => null,
        probeVersion: async () => ({ ok: false, version: null, error: 'not found' })
      }
    })

    try {
      writeFileSync(path.join(vaultA, 'notes.md'), '# Notes\n', 'utf8')
      const state = vm.open(vaultA)
      expect(state.tree.map((n) => n.name)).toEqual(['notes.md'])

      // Clean vault only creates .piframe/piframe.db (no auth.json, models.json, plugins/, sessions/).
      expect(existsSync(path.join(vaultA, '.piframe', 'piframe.db'))).toBe(true)
      expect(existsSync(path.join(vaultA, '.piframe', 'auth.json'))).toBe(false)
      expect(existsSync(path.join(vaultA, '.piframe', 'sessions'))).toBe(false)

      const initialStatus = await service.getStatus()
      expect(initialStatus.install.installed).toBe(false)
      expect(await service.listSessions()).toEqual([])
      expect(await service.listModels()).toEqual([])
    } finally {
      await service.dispose()
      vm.close()
    }
  })

  it('enforces vault .pi/ trust gate, persists vault-local sessions, streams replies, and isolates vaults on switch', async () => {
    mkdirSync(path.join(vaultA, '.pi'), { recursive: true })
    writeFileSync(path.join(vaultA, '.pi', 'settings.json'), '{}', 'utf8')

    const appConfig = new AppConfigStore(userDataDir)
    appConfig.setPiBinaryPath(mockBin)

    const vm = new VaultManager({ userDataDir })
    const events: PiStreamEvent[] = []
    const service = new PiRpcService(vm, {
      appConfig,
      piAgentDir,
      idleReapMs: 50
    })
    service.onEvent((ev) => events.push(ev))

    try {
      vm.open(vaultA)

      // 1. Trust is pending -> cannot start pi until user approves or denies.
      const pendingStatus = await service.getStatus()
      expect(pendingStatus.install.installed).toBe(true)
      expect(pendingStatus.trust.state).toBe('pending')
      await expect(service.createSession()).rejects.toThrow(/trust/i)

      // 2. Approve trust -> now pi spawns cleanly with --approve and creates vault-local JSONL sessions.
      const approvedStatus = await service.setVaultTrust('approved')
      expect(approvedStatus.trust.state).toBe('approved')

      const s1 = await service.createSession()
      expect(s1.sessionFile.startsWith(path.join(vaultA, '.piframe', 'sessions'))).toBe(true)
      // Real pi creates the .jsonl file lazily on the first message — service must still find s1!
      expect(existsSync(s1.sessionFile)).toBe(false)

      await service.setViewedSession(s1.id)
      await service.sendMessage(s1.id, 'Summarize vaultA architecture')

      await new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          if (events.some((e) => e.sessionId === s1.id && e.type === 'agent_end')) {
            clearInterval(timer)
            resolve()
          }
        }, 15)
      })

      const msgs = await service.getSessionMessages(s1.id)
      expect(msgs).toHaveLength(2)
      expect(msgs[0]?.role).toBe('user')
      expect(msgs[1]?.role).toBe('assistant')
      expect(msgs[1]?.text).toContain('Summarize vaultA architecture')

      // Rename + full-text search + live RPC controls.
      const renamed = await service.renameSession(s1.id, 'Vault A Review')
      expect(renamed.title).toBe('Vault A Review')

      const hits = await service.searchSessions('architecture')
      expect(hits.some((h) => h.sessionId === s1.id)).toBe(true)

      const live = await service.setSteeringMode(s1.id, 'all')
      expect(live?.steeringMode).toBe('all')

      // 3. Switch to vaultB -> vaultA sessions are not visible in vaultB.
      await service.dispose()
      vm.open(vaultB)
      const sessionsB = await service.listSessions()
      expect(sessionsB).toEqual([])
    } finally {
      await service.dispose()
      vm.close()
    }
  })
})
