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

  it('preserves busy sessions during reloadResources without aborting them, disposes idle sessions, and recycles busy sessions once idle', async () => {
    const events: PiStreamEvent[] = []
    const unsub = piService.onEvent((event) => {
      events.push(event)
    })

    try {
      const busySession = await piService.createSession('Busy Reload Session', 101)
      await piService.setViewedSession(busySession.id, 101)
      const idleSession = await piService.createSession('Idle Reload Session', 202)

      type ManagedInternals = {
        busy: boolean
        persisted: boolean
        session: { abort: () => Promise<void>; dispose: () => void }
        sessionManager: {
          appendMessage: (msg: { role: 'user'; content: string; timestamp: number }) => void
        }
      }
      const internals = piService as unknown as {
        sessions: Map<string, ManagedInternals>
        handleAgentEvent: (managed: ManagedInternals, event: { type: 'agent_end' }) => void
      }

      const busyManaged = internals.sessions.get(busySession.id)!
      const idleManaged = internals.sessions.get(idleSession.id)!
      expect(busyManaged).toBeDefined()
      expect(idleManaged).toBeDefined()

      busyManaged.sessionManager.appendMessage({
        role: 'user',
        content: 'Long running migration audit',
        timestamp: Date.now()
      })
      busyManaged.persisted = true
      busyManaged.busy = true

      idleManaged.sessionManager.appendMessage({
        role: 'user',
        content: 'Finished earlier',
        timestamp: Date.now()
      })
      idleManaged.persisted = true

      let busyAborted = 0
      let busyDisposed = 0
      let idleDisposed = 0
      const origBusyAbort = busyManaged.session.abort.bind(busyManaged.session)
      const origBusyDispose = busyManaged.session.dispose.bind(busyManaged.session)
      const origIdleDispose = idleManaged.session.dispose.bind(idleManaged.session)
      busyManaged.session.abort = async () => {
        busyAborted += 1
        return origBusyAbort()
      }
      busyManaged.session.dispose = () => {
        busyDisposed += 1
        origBusyDispose()
      }
      idleManaged.session.dispose = () => {
        idleDisposed += 1
        origIdleDispose()
      }

      events.length = 0
      await piService.reloadResources()

      // Busy session must keep running undisturbed.
      expect(busyAborted).toBe(0)
      expect(busyDisposed).toBe(0)
      expect(internals.sessions.get(busySession.id)).toBe(busyManaged)
      expect(
        events.some((event) => event.type === 'agent_end' && event.sessionId === busySession.id)
      ).toBe(false)
      const liveWhileBusy = await piService.getLiveState(busySession.id)
      expect(liveWhileBusy?.isStreaming).toBe(true)

      // Idle session is recycled immediately so it picks up fresh resources.
      expect(idleDisposed).toBe(1)
      expect(internals.sessions.has(idleSession.id)).toBe(false)

      // Once the busy session finishes its turn, it automatically recycles cleanly.
      internals.handleAgentEvent(busyManaged, { type: 'agent_end' })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(busyDisposed).toBe(1)
      expect(internals.sessions.has(busySession.id)).toBe(false)
    } finally {
      unsub()
    }
  })

  it('does not cancel a pending extension dialog during reloadResources', async () => {
    const session = await piService.createSession('Dialog Session', 101)
    type ManagedInternals = {
      busy: boolean
      persisted: boolean
      pendingDialog: {
        pending: { requestId: string; sessionId: string; kind: 'confirm'; title: string }
        resolve: (res: { cancelled?: boolean; confirmed?: boolean }) => void
      } | null
      sessionManager: {
        appendMessage: (msg: { role: 'user'; content: string; timestamp: number }) => void
      }
    }
    const internals = piService as unknown as {
      sessions: Map<string, ManagedInternals>
    }
    const managed = internals.sessions.get(session.id)!
    managed.sessionManager.appendMessage({
      role: 'user',
      content: 'Ask confirmation',
      timestamp: Date.now()
    })
    managed.persisted = true

    let dialogResponse: { cancelled?: boolean; confirmed?: boolean } | null = null
    managed.pendingDialog = {
      pending: {
        requestId: 'req-1',
        sessionId: session.id,
        kind: 'confirm',
        title: 'Proceed?'
      },
      resolve: (res) => {
        dialogResponse = res
      }
    }

    await piService.reloadResources()

    expect(dialogResponse).toBeNull()
    expect(internals.sessions.get(session.id)).toBe(managed)
    expect(piService.getPendingExtensionDialog(session.id)?.requestId).toBe('req-1')

    // Responding to the dialog makes the session idle and triggers deferred recycle.
    await piService.respondExtensionDialog(session.id, 'req-1', { confirmed: true }, 101)
    expect(dialogResponse).toEqual({ confirmed: true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(internals.sessions.has(session.id)).toBe(false)
  })

  it('emits agent_end and idle/unread session_updated when revoking project trust disposes a busy session', async () => {
    const events: PiStreamEvent[] = []
    const unsub = piService.onEvent((event) => {
      events.push(event)
    })

    try {
      const session = await piService.createSession('Busy Trust Revoke Session', 101)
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
      await piService.setProjectTrust('approved')
      // Approving trust does not abort an in-flight session.
      expect(
        events.some((event) => event.type === 'agent_end' && event.sessionId === session.id)
      ).toBe(false)

      events.length = 0
      await piService.setProjectTrust('denied')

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
