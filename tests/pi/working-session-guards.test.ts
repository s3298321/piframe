import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PiframeExtensionManager } from '../../src/main/extensions'
import { PiAuthManager, PiSdkService } from '../../src/main/pi'
import { ProjectManager } from '../../src/main/project'
import type { PiStreamEvent } from '../../src/shared/types'

describe('PiSdkService working-session model/thinking guards', () => {
  let projectDir: string
  let agentDir: string
  let projectManager: ProjectManager
  let authManager: PiAuthManager
  let extensionManager: PiframeExtensionManager
  let piService: PiSdkService

  beforeEach(() => {
    projectDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-working-guard-project-'))
    agentDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-working-guard-agent-'))

    projectManager = new ProjectManager({ piframeHomeDir: path.join(agentDir, 'piframe-home') })
    projectManager.open(projectDir)

    authManager = new PiAuthManager({ agentDir })
    extensionManager = new PiframeExtensionManager()
    piService = new PiSdkService(projectManager, {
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
    projectManager.close()
    rmSync(projectDir, { recursive: true, force: true })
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

  it('emits agent_end and idle/unread session_updated when reloadResources disposes a busy session', async () => {
    const events: PiStreamEvent[] = []
    const unsub = piService.onEvent((event) => {
      events.push(event)
    })

    try {
      const session = await piService.createSession('Busy Reload Session', 101)
      await piService.setViewedSession(session.id, 101)

      const managed = (
        piService as unknown as {
          sessions: Map<
            string,
            {
              busy: boolean
              persisted: boolean
              sessionManager: {
                appendMessage: (msg: { role: 'user'; content: string; timestamp: number }) => void
              }
            }
          >
        }
      ).sessions.get(session.id)
      expect(managed).toBeDefined()
      managed!.sessionManager.appendMessage({
        role: 'user',
        content: 'Create gym demo data',
        timestamp: Date.now()
      })
      managed!.persisted = true
      managed!.busy = true

      events.length = 0
      await piService.reloadResources()

      const agentEnd = events.find(
        (event) => event.type === 'agent_end' && event.sessionId === session.id
      )
      expect(agentEnd).toBeDefined()

      const updated = events.find(
        (event) => event.type === 'session_updated' && event.sessionId === session.id
      )
      expect(updated?.type === 'session_updated' && updated.session.status).toBe('idle')

      const stateChanged = events.find(
        (event) => event.type === 'state_changed' && event.sessionId === session.id
      )
      expect(stateChanged?.type === 'state_changed' && stateChanged.state.isStreaming).toBe(false)
    } finally {
      unsub()
    }
  })

  it('preserves working status on session_updated when renaming a busy session', async () => {
    const events: PiStreamEvent[] = []
    const unsub = piService.onEvent((event) => {
      events.push(event)
    })

    try {
      const session = await piService.createSession('Busy Rename Session', 101)
      const managed = (
        piService as unknown as {
          sessions: Map<
            string,
            {
              busy: boolean
              persisted: boolean
              sessionManager: {
                appendMessage: (msg: { role: 'user'; content: string; timestamp: number }) => void
              }
            }
          >
        }
      ).sessions.get(session.id)
      expect(managed).toBeDefined()
      managed!.sessionManager.appendMessage({
        role: 'user',
        content: 'Create gym demo data',
        timestamp: Date.now()
      })
      managed!.persisted = true
      managed!.busy = true

      events.length = 0
      const renamed = await piService.renameSession(session.id, 'Still Working', 101)
      expect(renamed.status).toBe('working')

      const updated = events.find(
        (event) => event.type === 'session_updated' && event.sessionId === session.id
      )
      expect(updated?.type === 'session_updated' && updated.session.status).toBe('working')
    } finally {
      unsub()
    }
  })
})
