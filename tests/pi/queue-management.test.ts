import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PiframeExtensionManager } from '../../src/main/extensions/manager'
import { PiAuthManager, PiSdkService } from '../../src/main/pi'
import { PiframeStateStore } from '../../src/main/project/piframe-store'
import type { ProjectAccessPort } from '../../src/main/pi/types'
import type { PiStreamEvent } from '../../src/shared/types'

describe('PiSdkService steering & follow-up queue management', () => {
  let tmpDir: string
  let projectDir: string
  let agentDir: string
  let store: PiframeStateStore
  let authManager: PiAuthManager
  let extensionManager: PiframeExtensionManager
  let service: PiSdkService

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-pi-queue-'))
    projectDir = path.join(tmpDir, 'project')
    agentDir = path.join(tmpDir, 'agent')
    mkdirSync(projectDir, { recursive: true })
    store = new PiframeStateStore(agentDir)

    const projectPort: ProjectAccessPort = {
      getProjectPath: () => projectDir,
      getSettings: () => store.getMergedSettings(projectDir).settings,
      getUnreadSessionIds: () => store.getUnreadSessionIds(projectDir),
      isSessionUnread: (id) => store.isSessionUnread(projectDir, id),
      setSessionUnread: (id, unread) => store.setSessionUnread(projectDir, id, unread),
      pruneUnreadSessions: (validIds) => {
        store.pruneUnreadSessions(projectDir, validIds)
      }
    }

    authManager = new PiAuthManager({ agentDir })
    extensionManager = new PiframeExtensionManager()
    service = new PiSdkService(projectPort, { authManager, extensionManager, agentDir })
  })

  afterEach(async () => {
    await service.dispose()
    await extensionManager.dispose()
    await authManager.dispose()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  async function seedQueues(
    sessionId: string,
    steering: string[],
    followUp: string[]
  ): Promise<void> {
    const managed = (
      service as unknown as {
        sessions: Map<string, { session: { steer: (t: string) => Promise<void>; followUp: (t: string) => Promise<void> } }>
      }
    ).sessions.get(sessionId)!
    for (const msg of steering) await managed.session.steer(msg)
    for (const msg of followUp) await managed.session.followUp(msg)
  }

  it('exposes queuedSteering and queuedFollowUp on getLiveState', async () => {
    const created = await service.createSession()
    await seedQueues(created.id, ['keep in same folder'], ['first follow-up', 'second follow-up'])

    const state = await service.getLiveState(created.id)
    expect(state?.queuedSteering).toEqual(['keep in same folder'])
    expect(state?.queuedFollowUp).toEqual(['first follow-up', 'second follow-up'])
    expect(state?.pendingMessageCount).toBe(3)
  })

  it('removes a single follow-up without flickering empty or dropping steering messages', async () => {
    const created = await service.createSession()
    await seedQueues(created.id, ['steer one'], ['follow A', 'follow B', 'follow C'])

    const queueEvents: Array<{ steering: string[]; followUp: string[] }> = []
    const unsub = service.onEvent((ev: PiStreamEvent) => {
      if (ev.sessionId === created.id && ev.type === 'queue_update') {
        queueEvents.push({ steering: [...ev.steering], followUp: [...ev.followUp] })
      }
    })

    const result = await service.updateQueuedFollowUp(created.id, 1, 'remove')
    unsub()

    expect(result).toEqual({
      removedText: 'follow B',
      steering: ['steer one'],
      followUp: ['follow A', 'follow C']
    })
    // Exactly one queue_update emitted (no intermediate empty clearQueue flicker)
    expect(queueEvents).toEqual([{ steering: ['steer one'], followUp: ['follow A', 'follow C'] }])

    const state = await service.getLiveState(created.id)
    expect(state?.queuedSteering).toEqual(['steer one'])
    expect(state?.queuedFollowUp).toEqual(['follow A', 'follow C'])
  })

  it('promotes a queued follow-up to the steering queue cleanly', async () => {
    const created = await service.createSession()
    await seedQueues(created.id, ['steer one'], ['follow A', 'follow B'])

    const queueEvents: Array<{ steering: string[]; followUp: string[] }> = []
    const unsub = service.onEvent((ev: PiStreamEvent) => {
      if (ev.sessionId === created.id && ev.type === 'queue_update') {
        queueEvents.push({ steering: [...ev.steering], followUp: [...ev.followUp] })
      }
    })

    const result = await service.updateQueuedFollowUp(created.id, 1, 'steer')
    unsub()

    expect(result).toEqual({
      removedText: 'follow B',
      steering: ['steer one', 'follow B'],
      followUp: ['follow A']
    })
    expect(queueEvents).toEqual([
      { steering: ['steer one', 'follow B'], followUp: ['follow A'] }
    ])
  })

  it('returns null cleanly without mutating queues when index is out of range (already drained race)', async () => {
    const created = await service.createSession()
    await seedQueues(created.id, ['steer one'], ['follow A'])

    const queueEvents: PiStreamEvent[] = []
    const unsub = service.onEvent((ev: PiStreamEvent) => {
      if (ev.sessionId === created.id && ev.type === 'queue_update') {
        queueEvents.push(ev)
      }
    })

    const result = await service.updateQueuedFollowUp(created.id, 5, 'remove')
    unsub()

    expect(result).toEqual({
      removedText: null,
      steering: ['steer one'],
      followUp: ['follow A']
    })
    expect(queueEvents).toHaveLength(0)
  })

  it('clears queued steering and follow-up messages on abort', async () => {
    const created = await service.createSession()
    await seedQueues(created.id, ['steer one'], ['follow A'])

    const queueEvents: Array<{ steering: string[]; followUp: string[] }> = []
    const unsub = service.onEvent((ev: PiStreamEvent) => {
      if (ev.sessionId === created.id && ev.type === 'queue_update') {
        queueEvents.push({ steering: [...ev.steering], followUp: [...ev.followUp] })
      }
    })

    await service.abort(created.id)
    unsub()

    expect(queueEvents.at(-1)).toEqual({ steering: [], followUp: [] })
    const state = await service.getLiveState(created.id)
    expect(state?.queuedSteering).toEqual([])
    expect(state?.queuedFollowUp).toEqual([])
  })
})
