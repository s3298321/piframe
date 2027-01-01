import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SessionManager, type AgentSession } from '@earendil-works/pi-coding-agent'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PiframeExtensionManager } from '../../src/main/extensions'
import { PiAuthManager, PiSdkService } from '../../src/main/pi'
import { readLastEntryIdFromSessionFile } from '../../src/main/pi/session-store'
import { ProjectManager } from '../../src/main/project'

interface InternalSessionHandle {
  id: string
  sessionFile: string
  sessionManager: SessionManager
  session: AgentSession
  busy: boolean
  isCompacting: boolean
  isRetrying: boolean
}

function getInternalService(service: PiSdkService) {
  return service as unknown as {
    sessions: Map<string, InternalSessionHandle>
    handleExternalSessionsChange: () => void
    ensureManagedSession: (sessionId: string) => Promise<InternalSessionHandle>
    handleAgentEvent: (managed: InternalSessionHandle, event: unknown) => void
  }
}

function flushSessionWithAssistantMessage(sm: SessionManager): string {
  sm.appendMessage({
    role: 'user',
    content: 'Initial prompt',
    timestamp: Date.now()
  })
  return sm.appendMessage({
    role: 'assistant',
    content: [{ type: 'text', text: 'Initial reply' }],
    api: 'anthropic-messages',
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    usage: {
      input: 10,
      output: 10,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 20,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
    },
    stopReason: 'stop',
    timestamp: Date.now()
  })
}

describe('PiSdkService external-change detection (A1–A4)', () => {
  let projectDir: string
  let agentDir: string
  let projectManager: ProjectManager
  let authManager: PiAuthManager
  let extensionManager: PiframeExtensionManager
  let piService: PiSdkService

  beforeEach(() => {
    projectDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-extchg-project-'))
    agentDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-extchg-agent-'))

    projectManager = new ProjectManager({ piframeHomeDir: path.join(agentDir, 'piframe-home') })
    projectManager.open(projectDir)

    authManager = new PiAuthManager({ agentDir })
    extensionManager = new PiframeExtensionManager()
    piService = new PiSdkService(projectManager, {
      authManager,
      extensionManager,
      agentDir,
      chatMediaDir: path.join(agentDir, 'staging'),
      sessionsWatchDebounceMs: 25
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

  it('keeps failed uploads for retry and releases staging once the embedded preview is available', async () => {
    const { id } = await piService.createSession('Images', 1)
    const internal = getInternalService(piService)
    const managed = internal.sessions.get(id)!
    const { attachments } = await piService.stageChatMedia([
      { name: 'shot.png', bytes: Buffer.from('tiny') },
      { name: 'draft.png', bytes: Buffer.from('draft') },
      { name: 'queued.png', bytes: Buffer.from('queued') }
    ])
    const sent = attachments[0]!
    const staged = path.join(agentDir, 'staging', sent.storageName)
    const draft = path.join(agentDir, 'staging', attachments[1]!.storageName)
    managed.session.prompt = async () => { throw new Error('Rejected before submission') }
    await expect(piService.sendMessage(id, 'test', undefined, [sent], undefined, 1))
      .rejects.toThrow('Rejected before submission')
    expect(existsSync(staged)).toBe(true)
    managed.session.prompt = async (_, options) => {
      options!.preflightResult!('started')
      const message = { role: 'user' as const, content: options!.images!, timestamp: Date.now() }
      managed.sessionManager.appendMessage(message)
      internal.handleAgentEvent(managed, { type: 'message_end', message })
    }
    await piService.sendMessage(id, 'test', undefined, [sent], undefined, 1)
    expect(existsSync(staged)).toBe(false)
    expect(existsSync(draft)).toBe(true)
    const queued = attachments[2]!
    const queuedFile = path.join(agentDir, 'staging', queued.storageName)
    managed.session.prompt = async (_, options) => { options!.preflightResult!('queued') }
    await piService.sendMessage(id, 'queued', undefined, [queued], 'steer', 1)
    expect(existsSync(queuedFile)).toBe(true)
    piService.releaseWindow(1)
    expect(internal.sessions.has(id)).toBe(false)
    expect(existsSync(queuedFile)).toBe(false)
    expect(existsSync(draft)).toBe(true)
    await piService.dispose()
    expect(existsSync(draft)).toBe(false)

    piService = new PiSdkService(projectManager, { agentDir, authManager, extensionManager })
    expect((await piService.getSessionMessages(id))[0]?.attachments?.[0]?.url)
      .toBe('data:image/png;base64,dGlueQ==')
  })

  it('never disposes a session on manual or automatic compaction', async () => {
    const created = await piService.createSession('Compaction test')
    const internal = getInternalService(piService)
    const managed = internal.sessions.get(created.id)!
    const firstKeptId = flushSessionWithAssistantMessage(managed.sessionManager)

    // Manual compaction: compaction_start -> appendCompaction -> compaction_end
    internal.handleAgentEvent(managed, { type: 'compaction_start', reason: 'manual' })
    expect(managed.isCompacting).toBe(true)
    const manualCompactionId = managed.sessionManager.appendCompaction(
      'Manual compaction summary',
      firstKeptId,
      1000
    )
    expect(readLastEntryIdFromSessionFile(managed.sessionFile)).toBe(manualCompactionId)

    // Watcher firing mid-compaction AND after compaction must NOT dispose the session.
    internal.handleExternalSessionsChange()
    expect(internal.sessions.get(created.id)).toBe(managed)

    internal.handleAgentEvent(managed, { type: 'compaction_end', aborted: false })
    expect(managed.isCompacting).toBe(false)
    internal.handleExternalSessionsChange()
    expect(internal.sessions.get(created.id)).toBe(managed)

    // Automatic compaction: compaction_start(threshold) -> appendCompaction -> compaction_end
    internal.handleAgentEvent(managed, { type: 'compaction_start', reason: 'threshold' })
    const autoCompactionId = managed.sessionManager.appendCompaction(
      'Auto compaction summary',
      manualCompactionId,
      2000
    )
    expect(readLastEntryIdFromSessionFile(managed.sessionFile)).toBe(autoCompactionId)
    internal.handleExternalSessionsChange()
    expect(internal.sessions.get(created.id)).toBe(managed)

    internal.handleAgentEvent(managed, { type: 'compaction_end', aborted: false })
    internal.handleExternalSessionsChange()
    expect(internal.sessions.get(created.id)).toBe(managed)
    expect(await internal.ensureManagedSession(created.id)).toBe(managed)
  })

  it('never disposes an idle session when an extension calls appendEntry (appendCustomEntry)', async () => {
    const created = await piService.createSession('Extension append test')
    const internal = getInternalService(piService)
    const managed = internal.sessions.get(created.id)!
    flushSessionWithAssistantMessage(managed.sessionManager)

    const customId = managed.sessionManager.appendCustomEntry('my-ext.bookmark', { note: 'hello' })
    expect(readLastEntryIdFromSessionFile(managed.sessionFile)).toBe(customId)

    internal.handleExternalSessionsChange()
    expect(internal.sessions.get(created.id)).toBe(managed)
    expect(await internal.ensureManagedSession(created.id)).toBe(managed)
  })

  it('keeps the Pi branch pinned across CLI writes, and follows file order on reopen', async () => {
    const { id, sessionFile } = await piService.createSession('Parity', 1)
    const internal = getInternalService(piService)
    const managed = internal.sessions.get(id)!
    flushSessionWithAssistantMessage(managed.sessionManager)
    await piService.listSessions()
    const open = () => SessionManager.open(sessionFile, path.dirname(sessionFile))
    const cli = open()
    const a1 = managed.sessionManager.appendMessage({ role: 'user', content: 'A1', timestamp: 100 })
    const b1 = cli.appendMessage({ role: 'user', content: 'B1', timestamp: 101 })
    internal.handleExternalSessionsChange()
    expect((await piService.getSessionMessages(id)).at(-1)?.text).toBe('A1')
    expect(open().getLeafId()).toBe(b1)
    await piService.renameSession(id, 'A renamed', 1)
    expect(open().getLeafEntry()?.parentId).toBe(a1)
    expect(open().getEntry(b1)).toBeDefined()
    cli.appendMessage({ role: 'user', content: 'B2', timestamp: 102 })
    piService.releaseWindow(1)
    expect(piService.claimSession(2, id).claimed).toBe(true)
    expect((await piService.getSessionMessages(id)).at(-1)?.text).toBe('B2')
    cli.appendMessage({ role: 'user', content: 'B3', timestamp: 103 })
    expect((await piService.getSessionMessages(id)).at(-1)?.text).toBe('B2')
    expect((await internal.ensureManagedSession(id)).sessionManager.getBranch()
      .some(e => e.id === b1)).toBe(true)
  })

  it('forgets a deleted session exactly once even when listing before the watcher', async () => {
    const { id, sessionFile } = await piService.createSession('Delete test', 1)
    const internal = getInternalService(piService)
    flushSessionWithAssistantMessage(internal.sessions.get(id)!.sessionManager)
    await piService.listSessions()
    const deleted: string[] = []
    piService.onEvent(e => { if (e.type === 'session_deleted') deleted.push(e.sessionId) })
    rmSync(sessionFile)
    expect(await piService.listSessions()).toEqual([])
    internal.handleExternalSessionsChange()
    expect(deleted).toEqual([id])
    expect(piService.getSessionOwner(id)).toBeNull()
    await expect(piService.renameSession(id, 'stale')).rejects.toThrow()
    await expect(piService.getVoiceContext(id)).rejects.toThrow()
    expect(existsSync(sessionFile)).toBe(false)
  })

  it('ignores external writes while a session has an active run, compaction, or auto-retry', async () => {
    const created = await piService.createSession('Active run guard')
    const internal = getInternalService(piService)
    const managed = internal.sessions.get(created.id)!
    flushSessionWithAssistantMessage(managed.sessionManager)
    await piService.listSessions()

    const externalSm = SessionManager.open(managed.sessionFile, path.dirname(managed.sessionFile))

    // 1. Active agent run (`busy = true`)
    managed.busy = true
    externalSm.appendMessage({
      role: 'user',
      content: 'External write during busy run',
      timestamp: Date.now() + 50
    })
    internal.handleExternalSessionsChange()
    expect(internal.sessions.get(created.id)).toBe(managed)
    managed.busy = false

    // 2. Active auto-retry (`auto_retry_start`)
    internal.handleAgentEvent(managed, { type: 'auto_retry_start' })
    expect(managed.isRetrying).toBe(true)
    internal.handleExternalSessionsChange()
    expect(internal.sessions.get(created.id)).toBe(managed)
    internal.handleAgentEvent(managed, { type: 'auto_retry_end' })
    expect(managed.isRetrying).toBe(false)
  })
})
