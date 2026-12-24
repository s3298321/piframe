import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PiframeExtensionManager } from '../../src/main/extensions/manager'
import { PiAuthManager, PiSdkService } from '../../src/main/pi'
import { parseSessionJsonl, summarizeSessionFile } from '../../src/main/pi/session-store'
import { PiframeStateStore } from '../../src/main/vault/piframe-store'
import type { VaultAccessPort } from '../../src/main/pi/types'

describe('PiSdkService voice-mode coexistence & JSONL safety', () => {
  let tmpDir: string
  let vaultDir: string
  let agentDir: string
  let store: PiframeStateStore
  let authManager: PiAuthManager
  let extensionManager: PiframeExtensionManager
  let service: PiSdkService

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-voice-pi-'))
    vaultDir = path.join(tmpDir, 'vault')
    agentDir = path.join(tmpDir, 'agent')
    mkdirSync(vaultDir, { recursive: true })
    store = new PiframeStateStore(agentDir)
    store.updateSettings(vaultDir, { activeFilePath: 'notes/roadmap.md' })

    const vaultPort: VaultAccessPort = {
      getVaultPath: () => vaultDir,
      getSettings: () => store.getMergedSettings(vaultDir).settings,
      getUnreadSessionIds: () => store.getUnreadSessionIds(vaultDir),
      isSessionUnread: (id) => store.isSessionUnread(vaultDir, id),
      setSessionUnread: (id, unread) => store.setSessionUnread(vaultDir, id, unread),
      pruneUnreadSessions: (validIds) => {
        store.pruneUnreadSessions(vaultDir, validIds)
      }
    }

    authManager = new PiAuthManager({ agentDir })
    extensionManager = new PiframeExtensionManager()
    service = new PiSdkService(vaultPort, { authManager, extensionManager, agentDir })
  })

  afterEach(async () => {
    await service.dispose()
    await extensionManager.dispose()
    await authManager.dispose()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('commits voice turns with pi-CLI-safe entries (zero undeclared toolCalls, preserves chat model, hydrates childTools)', async () => {
    const created = await service.createSession()
    const initialContext = await service.getVoiceContext(created.id)
    expect(initialContext.vaultName).toBe('vault')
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
            }
          ]
        }
      },
      voiceProvider: 'google',
      voiceModel: 'gemini-live-duplex-1',
      timestamp: 2000
    })

    // 1. UI messages hydrate the Background agent ToolActivityCard with nested childTools
    expect(messages).toHaveLength(2)
    expect(messages[0]!.role).toBe('user')
    expect(messages[0]!.text).toBe('Read notes/roadmap.md and summarize it')
    expect(messages[1]!.role).toBe('assistant')
    expect(messages[1]!.text).toBe('The roadmap has three milestones for Q1.')
    expect(messages[1]!.provider).toBe('google')
    expect(messages[1]!.modelId).toBe('gemini-live-duplex-1')
    expect(messages[1]!.thinkingLevel).toBeUndefined()
    expect(messages[1]!.toolCalls).toHaveLength(1)
    expect(messages[1]!.toolCalls![0]!.toolName).toBe('delegate_to_agent')
    expect(messages[1]!.toolCalls![0]!.label).toBe('Background agent · claude-sonnet-4-5')
    expect(messages[1]!.toolCalls![0]!.childTools).toHaveLength(1)
    expect(messages[1]!.toolCalls![0]!.childTools![0]!.toolName).toBe('read')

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
})
