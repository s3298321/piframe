import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PiframeExtensionManager } from '../../src/main/extensions'
import { cleanupChatMediaStagingDir, PiAuthManager, PiSdkService } from '../../src/main/pi'
import { peekChatMediaStagingDir, ProjectManager } from '../../src/main/project'
import type { PiStreamEvent } from '../../src/shared/types'

const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53
])

describe('PiSdkService general file attachments & cleanup lifecycle', () => {
  let tmpDir: string
  let projectDir: string
  let externalDir: string
  let agentDir: string
  let piframeHomeDir: string
  let projectManager: ProjectManager
  let authManager: PiAuthManager
  let extensionManager: PiframeExtensionManager
  let piService: PiSdkService

  beforeEach(() => {
    cleanupChatMediaStagingDir()
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-file-att-svc-'))
    projectDir = path.join(tmpDir, 'project')
    externalDir = path.join(tmpDir, 'external')
    agentDir = path.join(tmpDir, 'agent')
    piframeHomeDir = path.join(tmpDir, 'piframe-home')
    mkdirSync(projectDir, { recursive: true })
    mkdirSync(externalDir, { recursive: true })

    projectManager = new ProjectManager({ piframeHomeDir })
    projectManager.open(projectDir)

    authManager = new PiAuthManager({ agentDir })
    extensionManager = new PiframeExtensionManager()
    piService = new PiSdkService(projectManager, {
      authManager,
      extensionManager,
      agentDir,
      piframeHomeDir,
      sessionsWatchDebounceMs: 30
    })
  })

  afterEach(async () => {
    await piService.dispose()
    await extensionManager.dispose()
    await authManager.dispose()
    projectManager.close()
    cleanupChatMediaStagingDir()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  function getManaged(sessionId: string) {
    return (
      piService as unknown as {
        sessions: Map<
          string,
          {
            title: string
            pendingAutoTitle: { initialUserMessage: string } | null
            session: {
              prompt: (
                text: string,
                opts?: {
                  images?: Array<{ type: 'image'; data: string; mimeType: string }>
                  preflightResult?: (disposition: 'started' | 'queued' | 'handled') => void
                }
              ) => Promise<void>
            }
          }
        >
      }
    ).sessions.get(sessionId)!
  }

  it('commits mixed image + external file + project file on send, cleans drafts on preflight, and preserves committed files', async () => {
    writeFileSync(path.join(projectDir, 'readme.md'), '# Project Readme\n')
    const extCsv = path.join(externalDir, 'notes.csv')
    writeFileSync(extCsv, 'col1,col2\n1,2\n')

    const session = await piService.createSession('Mixed Session')
    const managed = getManaged(session.id)

    const promptSpy = vi.fn(
      async (
        _text: string,
        opts?: {
          images?: Array<{ type: 'image'; data: string; mimeType: string }>
          preflightResult?: (disposition: 'started' | 'queued' | 'handled') => void
        }
      ) => {
        opts?.preflightResult?.('started')
      }
    )
    managed.session.prompt = promptSpy

    const stagedImg = await piService.stageChatMedia([
      { name: 'shot.png', mimeType: 'image/png', bytes: TINY_PNG }
    ])
    const stagedExt = await piService.stageChatMedia([{ name: 'notes.csv', sourcePath: extCsv }])
    const stagedProject = await piService.stageProjectChatMedia('readme.md')

    const imgAtt = stagedImg.attachments[0]!
    const extAtt = stagedExt.attachments[0]!
    const projectAtt = stagedProject.attachments[0]!

    const stagingDir = peekChatMediaStagingDir()!
    const draftExtDir = path.join(stagingDir, 'files', extAtt.id)
    expect(existsSync(draftExtDir)).toBe(true)

    await piService.sendMessage(session.id, 'Please inspect all three.', undefined, [
      imgAtt,
      extAtt,
      projectAtt
    ])

    expect(promptSpy).toHaveBeenCalledTimes(1)
    const [composed, opts] = promptSpy.mock.calls[0]!
    expect(opts?.images).toHaveLength(1)
    expect(opts?.images?.[0]?.mimeType).toBe('image/png')

    const expectedCommittedPath = path.join(
      piframeHomeDir,
      'chat-attachments',
      session.id,
      extAtt.id,
      'notes.csv'
    )
    expect(composed).toBe(
      `[Attached files]\n- [attached] ${expectedCommittedPath}\n- [project] readme.md\n\nPlease inspect all three.`
    )

    // Draft dir deleted on preflight; committed copy exists with intact contents
    expect(existsSync(draftExtDir)).toBe(false)
    expect(existsSync(expectedCommittedPath)).toBe(true)
    expect(readFileSync(expectedCommittedPath, 'utf8')).toBe('col1,col2\n1,2\n')

    // Stats reflect only copied external file (not project file)
    expect(piService.getSessionAttachmentStats(session.id)).toEqual({
      fileCount: 1,
      totalBytes: 14,
      sessionCount: 1
    })
  })

  it('sets a clean fallback title when sending only a file attachment with empty text', async () => {
    const extFile = path.join(externalDir, 'notes.csv')
    writeFileSync(extFile, 'a,b\n')

    const session = await piService.createSession()
    const managed = getManaged(session.id)
    managed.session.prompt = vi.fn(async (_text, opts) => {
      opts?.preflightResult?.('started')
    })

    const staged = await piService.stageChatMedia([{ name: 'notes.csv', sourcePath: extFile }])
    await piService.sendMessage(session.id, '', undefined, staged.attachments)

    expect(managed.title).toBe('notes.csv')
    expect(managed.pendingAutoTitle?.initialUserMessage).toContain('notes.csv')
  })

  it('rolls back committed session files when session.prompt rejects before preflight so retry succeeds', async () => {
    const extFile = path.join(externalDir, 'retry.txt')
    writeFileSync(extFile, 'retry-body')

    const session = await piService.createSession('Retry Session')
    const managed = getManaged(session.id)

    const staged = await piService.stageChatMedia([{ name: 'retry.txt', sourcePath: extFile }])
    const att = staged.attachments[0]!

    // First send rejects BEFORE preflightResult fires
    managed.session.prompt = vi.fn(async () => {
      throw new Error('network error')
    })
    await expect(piService.sendMessage(session.id, 'First try', undefined, [att])).rejects.toThrow(
      'network error'
    )

    // Session attachment dir was rolled back, and draft still exists
    expect(piService.getSessionAttachmentStats(session.id).fileCount).toBe(0)
    const committedPath = path.join(
      piframeHomeDir,
      'chat-attachments',
      session.id,
      att.id,
      'retry.txt'
    )
    expect(existsSync(committedPath)).toBe(false)

    // Second send succeeds using the still-intact draft
    managed.session.prompt = vi.fn(async (_text, opts) => {
      opts?.preflightResult?.('started')
    })
    await piService.sendMessage(session.id, 'Second try', undefined, [att])
    expect(existsSync(committedPath)).toBe(true)
    expect(piService.getSessionAttachmentStats(session.id).fileCount).toBe(1)
  })

  it('cleans up per-session, globally, and on deleteSession while emitting attachments_cleaned events', async () => {
    const events: PiStreamEvent[] = []
    const unsub = piService.onEvent((event) => events.push(event))

    try {
      const f1 = path.join(externalDir, 'a.txt')
      const f2 = path.join(externalDir, 'b.txt')
      const f3 = path.join(externalDir, 'c.txt')
      writeFileSync(f1, '12345')
      writeFileSync(f2, '1234567890')
      writeFileSync(f3, 'xyz')

      const s1 = await piService.createSession('S1')
      const s2 = await piService.createSession('S2')
      const s3 = await piService.createSession('S3')
      for (const s of [s1, s2, s3]) {
        getManaged(s.id).session.prompt = vi.fn(async (_text, opts) => {
          opts?.preflightResult?.('started')
        })
      }

      const a1 = (await piService.stageChatMedia([{ name: 'a.txt', sourcePath: f1 }])).attachments
      const a2 = (await piService.stageChatMedia([{ name: 'b.txt', sourcePath: f2 }])).attachments
      const a3 = (await piService.stageChatMedia([{ name: 'c.txt', sourcePath: f3 }])).attachments
      await piService.sendMessage(s1.id, 'hi', undefined, a1)
      await piService.sendMessage(s2.id, 'hi', undefined, a2)
      await piService.sendMessage(s3.id, 'hi', undefined, a3)

      expect(piService.getAllAttachmentStats()).toEqual({
        fileCount: 3,
        totalBytes: 18,
        sessionCount: 3
      })

      // Per-session cleanup
      events.length = 0
      const res1 = piService.cleanupSessionAttachments(s1.id)
      expect(res1).toEqual({ removedFiles: 1, freedBytes: 5, removedSessions: 1 })
      expect(events).toContainEqual({
        sessionId: s1.id,
        type: 'attachments_cleaned',
        scope: 'session'
      })

      // Deleting session s2 automatically removes its attachment dir
      await piService.deleteSession(s2.id)
      expect(piService.getSessionAttachmentStats(s2.id).fileCount).toBe(0)
      expect(piService.getAllAttachmentStats()).toEqual({
        fileCount: 1,
        totalBytes: 3,
        sessionCount: 1
      })

      // Global cleanup
      events.length = 0
      const resAll = piService.cleanupAllAttachments()
      expect(resAll).toEqual({ removedFiles: 1, freedBytes: 3, removedSessions: 1 })
      expect(events).toContainEqual({
        sessionId: '',
        type: 'attachments_cleaned',
        scope: 'all'
      })
      expect(piService.getAllAttachmentStats().fileCount).toBe(0)
    } finally {
      unsub()
    }
  })

  it('rejects OS-dropped protected project backing files and refuses out-of-root reveal paths', async () => {
    const protectedDiskFile = path.join(projectDir, 'secret.pdf.enc')
    writeFileSync(protectedDiskFile, 'ciphertext')
    projectManager.setFileLayer({
      id: 'mock-layer',
      extensionId: 'mock-ext',
      label: 'Mock',
      transformTree: (_v, nodes) => nodes,
      isMetadataPath: () => false,
      toLogicalPath: (p) => (p.endsWith('.enc') ? p.slice(0, -4) : p),
      isProtectedPath: (_v, p) => p === 'secret.pdf',
      getStatus: () => ({ initialized: true, locked: false, protectedFileCount: 1 })
    })

    const res = await piService.stageChatMedia([
      { name: 'secret.pdf.enc', sourcePath: protectedDiskFile }
    ])
    expect(res.attachments).toEqual([])
    expect(res.rejected[0]?.reason).toBe('Protected files cannot be attached directly to chat.')
    expect(piService.revealAttachment('/etc/passwd')).toBeNull()
  })
})
