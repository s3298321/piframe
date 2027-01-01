import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PiframeExtensionManager } from '../../src/main/extensions/manager'
import { PiAuthManager, PiSdkService } from '../../src/main/pi'
import { parseSessionJsonl, summarizeSessionFile } from '../../src/main/pi/session-store'
import { PiframeStateStore } from '../../src/main/project/piframe-store'
import type { ProjectAccessPort } from '../../src/main/pi/types'

describe('PiSdkService voice-mode coexistence & JSONL safety', () => {
  let tmpDir: string
  let projectDir: string
  let agentDir: string
  let store: PiframeStateStore
  let authManager: PiAuthManager
  let extensionManager: PiframeExtensionManager
  let service: PiSdkService

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-voice-pi-'))
    projectDir = path.join(tmpDir, 'project')
    agentDir = path.join(tmpDir, 'agent')
    mkdirSync(projectDir, { recursive: true })
    store = new PiframeStateStore(agentDir)
    store.updateSettings(projectDir, { activeFilePath: 'notes/roadmap.md' })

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

  it('commits voice turns with pi-CLI-safe entries (zero undeclared toolCalls, preserves chat model, hydrates unwrapped childTools)', async () => {
    const created = await service.createSession()
    const initialContext = await service.getVoiceContext(created.id)
    expect(initialContext.projectName).toBe('project')
    expect('activeFilePath' in initialContext).toBe(false)
    expect(initialContext.recentTurns).toEqual([])

    const messages = await service.commitVoiceTurn(created.id, {
      userText: 'Read notes/roadmap.md and summarize it',
      preambleText: 'Sure, checking roadmap now.',
      assistantText: 'The roadmap has three milestones for Q1.',
      delegation: {
        callId: 'del-1',
        task: 'Read notes/roadmap.md and summarize it',
        result: {
          ok: true,
          outputForVoice: 'Three Q1 milestones: Voice, Office, PDF.',
          fullOutput: 'Three Q1 milestones: Voice, Office, PDF.',
          backgroundProvider: 'anthropic',
          backgroundModel: 'claude-sonnet-4-5',
          childTools: [
            {
              toolCallId: 'tool-read-1',
              toolName: 'read',
              args: { path: 'notes/roadmap.md' },
              status: 'done',
              outputPreview: '# Roadmap\n1. Voice',
              startedAt: 1000,
              endedAt: 1050
            },
            {
              toolCallId: 'tool-bash-1',
              toolName: 'bash',
              args: { command: 'ls notes' },
              status: 'error',
              isError: true,
              outputPreview: 'exit 1',
              startedAt: 1060,
              endedAt: 1080
            }
          ]
        }
      },
      voiceProvider: 'google',
      voiceModel: 'gemini-live-duplex-1',
      timestamp: 2000
    })

    // 1. UI messages hydrate actual child tools directly as top-level toolCalls (no Background agent wrapper)
    expect(messages).toHaveLength(2)
    expect(messages[0]!.role).toBe('user')
    expect(messages[0]!.text).toBe('Read notes/roadmap.md and summarize it')
    expect(messages[1]!.role).toBe('assistant')
    expect(messages[1]!.text).toBe('The roadmap has three milestones for Q1.')
    expect(messages[1]!.provider).toBe('google')
    expect(messages[1]!.modelId).toBe('gemini-live-duplex-1')
    expect(messages[1]!.thinkingLevel).toBeUndefined()
    expect(messages[1]!.toolCalls).toHaveLength(2)
    expect(messages[1]!.toolCalls!.map((t) => t.toolName)).toEqual(['read', 'bash'])
    expect(messages[1]!.toolCalls![0]!.args).toEqual({ path: 'notes/roadmap.md' })
    expect(messages[1]!.toolCalls![1]!.status).toBe('error')
    expect(messages[1]!.toolCalls![1]!.isError).toBe(true)
    expect(messages[1]!.toolCalls!.some((t) => t.toolName === 'delegate_to_agent')).toBe(false)

    // 2. JSONL file contains zero synthetic `delegate_to_agent` toolCall blocks and zero `model_change` for voice model
    const rawJsonl = readFileSync(created.sessionFile, 'utf8')
    const parsed = parseSessionJsonl(rawJsonl)
    const modelChanges = parsed.entries.filter((e) => e.type === 'model_change')
    expect(modelChanges).toHaveLength(0)

    const toolCallEntries = parsed.entries.filter((e) => {
      if (e.type !== 'message' || !e.message || typeof e.message !== 'object') return false
      const msg = e.message as { content?: unknown }
      if (!Array.isArray(msg.content)) return false
      return msg.content.some(
        (b) => b && typeof b === 'object' && (b as { type?: unknown }).type === 'toolCall'
      )
    })
    expect(toolCallEntries).toHaveLength(0)

    // 3. summarizeSessionFile does NOT overwrite the session's chat model with the voice model
    const summarized = summarizeSessionFile(created.sessionFile)
    expect(summarized).not.toBeNull()
    expect(summarized!.modelId).toBeNull()
    expect(summarized!.provider).toBeNull()
    expect(summarized!.messageCount).toBe(2)

    // 4. Subsequent getVoiceContext sees the committed conversation turns immediately
    const followUpContext = await service.getVoiceContext(created.id)
    expect(followUpContext.recentTurns.some((t) => t.role === 'user' && t.text.includes('roadmap'))).toBe(
      true
    )
    expect(
      followUpContext.recentTurns.some(
        (t) => t.role === 'assistant' && t.text.includes('three milestones')
      )
    ).toBe(true)
  })

  it('omits toolCalls when a voice delegation executes zero child tools (both ok and error)', async () => {
    const created = await service.createSession()

    const afterOk = await service.commitVoiceTurn(created.id, {
      userText: 'Explain our architecture',
      assistantText: 'Here is a summary.',
      delegation: {
        callId: 'del-empty-ok',
        task: 'Explain our architecture',
        result: {
          ok: true,
          outputForVoice: 'Here is a summary.',
          fullOutput: 'Here is a summary.',
          backgroundProvider: 'openai',
          backgroundModel: 'gpt-5',
          childTools: []
        }
      },
      voiceProvider: 'openai',
      voiceModel: 'gpt-live-1.2',
      timestamp: 3000
    })

    expect(afterOk).toHaveLength(2)
    expect(afterOk[1]!.toolCalls).toBeUndefined()

    const afterErr = await service.commitVoiceTurn(created.id, {
      userText: 'Try another thing',
      assistantText: 'That failed before calling tools.',
      delegation: {
        callId: 'del-empty-err',
        task: 'Try another thing',
        result: {
          ok: false,
          outputForVoice: 'Background task failed: quota exceeded',
          fullOutput: 'quota exceeded',
          backgroundProvider: 'openai',
          backgroundModel: 'gpt-5',
          childTools: [],
          error: 'quota exceeded'
        }
      },
      voiceProvider: 'openai',
      voiceModel: 'gpt-live-1.2',
      timestamp: 4000
    })

    expect(afterErr).toHaveLength(4)
    expect(afterErr[3]!.toolCalls).toBeUndefined()
  })

  it('normalizes stale running status on persisted voice child tools when hydrating settled turns', async () => {
    const created = await service.createSession()

    const afterFailed = await service.commitVoiceTurn(created.id, {
      userText: 'Read notes',
      assistantText: 'Failed mid-tool.',
      delegation: {
        callId: 'del-stale-err',
        task: 'Read notes',
        result: {
          ok: false,
          outputForVoice: 'Background task failed: timeout',
          fullOutput: 'timeout',
          backgroundProvider: 'openai',
          backgroundModel: 'gpt-5',
          error: 'timeout',
          childTools: [
            {
              toolCallId: 'tool-stale-1',
              toolName: 'read',
              status: 'running',
              startedAt: 5000
            }
          ]
        }
      },
      voiceProvider: 'openai',
      voiceModel: 'gpt-live-1.2',
      timestamp: 5100
    })

    expect(afterFailed[1]!.toolCalls).toHaveLength(1)
    expect(afterFailed[1]!.toolCalls![0]!.status).toBe('error')
    expect(afterFailed[1]!.toolCalls![0]!.isError).toBe(true)

    const afterOk = await service.commitVoiceTurn(created.id, {
      userText: 'Check calendar',
      assistantText: 'Done.',
      delegation: {
        callId: 'del-stale-ok',
        task: 'Check calendar',
        result: {
          ok: true,
          outputForVoice: 'Done.',
          fullOutput: 'Done.',
          backgroundProvider: 'openai',
          backgroundModel: 'gpt-5',
          childTools: [
            {
              toolCallId: 'tool-stale-2',
              toolName: 'calendar_list_events',
              status: 'running',
              startedAt: 6000
            }
          ]
        }
      },
      voiceProvider: 'openai',
      voiceModel: 'gpt-live-1.2',
      timestamp: 6100
    })

    expect(afterOk[3]!.toolCalls).toHaveLength(1)
    expect(afterOk[3]!.toolCalls![0]!.status).toBe('done')
    expect(afterOk[3]!.toolCalls![0]!.isError).toBeUndefined()
  })
})
