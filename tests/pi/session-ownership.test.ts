import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PiframeExtensionManager } from '../../src/main/extensions'
import { getPiDefaultSessionDir, PiAuthManager, PiSdkService } from '../../src/main/pi'
import { ProjectManager } from '../../src/main/project'
import type { PiStreamEvent } from '../../src/shared/types'

describe('PiSdkService window session ownership', () => {
  let projectDir: string
  let agentDir: string
  let projectManager: ProjectManager
  let authManager: PiAuthManager
  let extensionManager: PiframeExtensionManager
  let piService: PiSdkService
  let events: PiStreamEvent[]
  let unsub: () => void

  beforeEach(() => {
    projectDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-owner-project-'))
    agentDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-owner-agent-'))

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

    events = []
    unsub = piService.onEvent((event) => {
      events.push(event)
    })
  })

  afterEach(async () => {
    unsub()
    await piService.dispose()
    await extensionManager.dispose()
    await authManager.dispose()
    projectManager.close()
    rmSync(projectDir, { recursive: true, force: true })
    rmSync(agentDir, { recursive: true, force: true })
  })

  it('claims ownership on createSession, blocks conflicting windows, and releases on switch or window close', async () => {
    const s1 = await piService.createSession('Session 1', 101)
    expect(s1.ownerWindowId).toBe(101)
    expect(piService.getSessionOwner(s1.id)).toBe(101)

    // Window 202 cannot claim s1 while window 101 owns it
    const conflict = piService.claimSession(202, s1.id)
    expect(conflict).toEqual({ claimed: false, ownerWindowId: 101 })

    // Mutating operations from non-owning window 202 are rejected
    await expect(piService.renameSession(s1.id, 'Hijack', 202)).rejects.toThrow(
      'This session is currently open in another window.'
    )
    await expect(piService.deleteSession(s1.id, 202)).rejects.toThrow(
      'This session is currently open in another window.'
    )
    await expect(piService.sendMessage(s1.id, 'hi', undefined, undefined, undefined, 202)).rejects.toThrow(
      'This session is currently open in another window.'
    )
    await expect(piService.getVoiceContext(s1.id, 202)).rejects.toThrow(
      'This session is currently open in another window.'
    )

    // Creating a second session in window 101 releases s1 and claims s2
    events = []
    const s2 = await piService.createSession('Session 2', 101)
    expect(s2.ownerWindowId).toBe(101)
    expect(piService.getSessionOwner(s1.id)).toBeNull()
    expect(piService.getSessionOwner(s2.id)).toBe(101)

    // Emitted session_updated for released s1 with ownerWindowId: null
    const releasedEvent = events.find(
      (e) => e.type === 'session_updated' && e.sessionId === s1.id
    )
    expect(releasedEvent?.type === 'session_updated' && releasedEvent.session.ownerWindowId).toBeNull()

    // Now window 202 can claim s1
    const claimed = piService.claimSession(202, s1.id)
    expect(claimed).toEqual({ claimed: true, ownerWindowId: 202 })

    // listSessions reports live ownerWindowId for both sessions
    const listed = await piService.listSessions()
    const byId = new Map(listed.map((s) => [s.id, s]))
    expect(byId.get(s1.id)?.ownerWindowId).toBe(202)
    expect(byId.get(s2.id)?.ownerWindowId).toBe(101)

    // Releasing window 101 (e.g. closing window) frees s2 and broadcasts session_updated
    events = []
    piService.releaseWindow(101)
    expect(piService.getSessionOwner(s2.id)).toBeNull()
    const freedEvent = events.find(
      (e) => e.type === 'session_updated' && e.sessionId === s2.id
    )
    expect(freedEvent?.type === 'session_updated' && freedEvent.session.ownerWindowId).toBeNull()

    // Deleting s1 by its owner emits session_deleted and clears ownership
    events = []
    await piService.deleteSession(s1.id, 202)
    expect(piService.getSessionOwner(s1.id)).toBeNull()
    expect(events.some((e) => e.type === 'session_deleted' && e.sessionId === s1.id)).toBe(true)
  })

  it('tracks viewed sessions independently per window and prevents non-owners from clearing unread', async () => {
    const s1 = await piService.createSession('Unread test', 101)
    projectManager.setSessionUnread(s1.id, true)

    // Non-owner window 202 calling setViewedSession cannot clear unread on window 101's session
    await piService.setViewedSession(s1.id, 202)
    expect(projectManager.isSessionUnread(s1.id)).toBe(true)

    // Owner window 101 viewing s1 clears unread -> idle
    await piService.setViewedSession(s1.id, 101)
    expect(projectManager.isSessionUnread(s1.id)).toBe(false)

    // Stale unread ids not present on disk or in memory are pruned by listSessions (I1)
    projectManager.setSessionUnread('ghost-deleted-session', true)
    expect(projectManager.getUnreadSessionIds()).toContain('ghost-deleted-session')
    await piService.listSessions()
    expect(projectManager.getUnreadSessionIds()).not.toContain('ghost-deleted-session')
  })

  it('stores sessions in Pi default <agentDir>/sessions/<encoded-cwd>/ with zero folder footprint and watches external CLI writes', async () => {
    const realProject = projectManager.getProjectPath()!
    const expectedDir = getPiDefaultSessionDir(realProject, agentDir)
    const created = await piService.createSession('CLI Coexistence', 101)
    expect(path.dirname(created.sessionFile)).toBe(expectedDir)
    expect(existsSync(path.join(projectDir, '.piframe'))).toBe(false)

    // Simulate standalone `pi` CLI creating a new session in the shared sessions directory
    events = []
    mkdirSync(expectedDir, { recursive: true })
    const cliFile = path.join(expectedDir, '2026-12-23_cli-session.jsonl')
    writeFileSync(
      cliFile,
      [
        JSON.stringify({
          type: 'session',
          version: 3,
          id: 'cli-sess-1',
          timestamp: '2026-12-23T12:00:00.000Z',
          cwd: realProject
        }),
        JSON.stringify({
          type: 'message',
          id: 'm1',
          parentId: null,
          timestamp: '2026-12-23T12:00:01.000Z',
          message: { role: 'user', content: 'Hello from standalone pi CLI', timestamp: 1000 }
        })
      ].join('\n') + '\n',
      'utf8'
    )

    await new Promise((resolve) => setTimeout(resolve, 250))
    const cliEvent = events.find(
      (e) => e.type === 'session_updated' && e.sessionId === 'cli-sess-1'
    )
    expect(cliEvent?.type === 'session_updated' && cliEvent.session.title).toBe(
      'Hello from standalone pi CLI'
    )

    // Simulate external deletion of the CLI session file
    events = []
    rmSync(cliFile, { force: true })
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(events.some((e) => e.type === 'session_deleted' && e.sessionId === 'cli-sess-1')).toBe(
      true
    )
  })
})
