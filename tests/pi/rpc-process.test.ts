import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PiStreamEvent } from '../../src/shared/types'
import { PiRpcProcess } from '../../src/main/pi/rpc-process'

/**
 * Creates a real executable Node.js script implementing a faithful subset of `pi --mode rpc`
 * (strict LF JSONL framing, session creation, streaming deltas, U+2028/U+2029 inside JSON strings,
 * tool execution with `details`, and `extension_ui_request`/`extension_ui_response`).
 */
export function createMockPiRpcBinary(dir: string): string {
  mkdirSync(dir, { recursive: true })
  const scriptPath = path.join(dir, 'mock-pi')
  const script = `#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const argv = process.argv.slice(2)
if (argv.includes('--version')) {
  process.stdout.write('pi 1.10.0-mock\\n')
  process.exit(0)
}

function getArg(flag) {
  const idx = argv.indexOf(flag)
  return idx >= 0 ? argv[idx + 1] : null
}

const sessionsDir = getArg('--session-dir') || process.cwd()
fs.mkdirSync(sessionsDir, { recursive: true })

let sessionFile = getArg('--session')
let sessionId = null
let sessionName = undefined
let model = {
  provider: 'anthropic',
  id: 'claude-sonnet-4-5',
  name: 'Claude Sonnet 4.5',
  reasoning: true,
  input: ['text', 'image'],
  contextWindow: 200000,
  maxTokens: 8192
}
let thinkingLevel = 'medium'
let steeringMode = 'one-at-a-time'
let followUpMode = 'one-at-a-time'
let autoCompactionEnabled = true
let isStreaming = false
let lastEntryId = null
let pendingDialogResolver = null
let headerWritten = false

function initNewSession() {
  sessionId = 'sess-' + crypto.randomUUID().slice(0, 8)
  sessionFile = path.join(sessionsDir, Date.now() + '_' + sessionId + '.jsonl')
  sessionName = undefined
  lastEntryId = null
  headerWritten = false
}

function loadExistingSession(file) {
  sessionFile = file
  headerWritten = true
  const raw = fs.readFileSync(file, 'utf8')
  const lines = raw.split('\\n').filter(Boolean)
  for (const line of lines) {
    const obj = JSON.parse(line)
    if (obj.type === 'session') sessionId = obj.id
    if (obj.id) lastEntryId = obj.id
    if (obj.type === 'session_info') sessionName = obj.name
    if (obj.type === 'model_change') model = { ...model, provider: obj.provider, id: obj.modelId, name: obj.modelId }
    if (obj.type === 'thinking_level_change') thinkingLevel = obj.thinkingLevel
  }
  if (!sessionId) sessionId = path.basename(file, '.jsonl')
}

if (sessionFile && fs.existsSync(sessionFile)) {
  loadExistingSession(sessionFile)
} else {
  initNewSession()
}

function ensureHeaderWritten() {
  if (headerWritten) return
  const header = { type: 'session', version: 3, id: sessionId, timestamp: new Date().toISOString(), cwd: process.cwd() }
  fs.writeFileSync(sessionFile, JSON.stringify(header) + '\\n', 'utf8')
  headerWritten = true
}

function appendEntry(entry) {
  ensureHeaderWritten()
  const id = crypto.randomUUID().slice(0, 8)
  const full = { ...entry, id, parentId: lastEntryId, timestamp: new Date().toISOString() }
  lastEntryId = id
  fs.appendFileSync(sessionFile, JSON.stringify(full) + '\\n', 'utf8')
  return full
}

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n')
}

let buf = Buffer.alloc(0)
process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk])
  let nl = buf.indexOf(0x0a)
  while (nl !== -1) {
    const line = buf.subarray(0, nl).toString('utf8').replace(/\\r$/, '')
    buf = buf.subarray(nl + 1)
    if (line.trim()) handleLine(line)
    nl = buf.indexOf(0x0a)
  }
})

process.stdin.on('end', () => {
  process.exit(0)
})

function handleLine(line) {
  let cmd
  try {
    cmd = JSON.parse(line)
  } catch (err) {
    send({ type: 'response', command: 'parse', success: false, error: err.message })
    return
  }

  if (cmd.type === 'extension_ui_response') {
    if (pendingDialogResolver) {
      const fn = pendingDialogResolver
      pendingDialogResolver = null
      fn(cmd)
    }
    return
  }

  switch (cmd.type) {
    case 'get_state':
      send({
        id: cmd.id,
        type: 'response',
        command: 'get_state',
        success: true,
        data: {
          model,
          thinkingLevel,
          isStreaming,
          isCompacting: false,
          steeringMode,
          followUpMode,
          sessionFile,
          sessionId,
          ...(sessionName ? { sessionName } : {}),
          autoCompactionEnabled,
          messageCount: 0,
          pendingMessageCount: 0
        }
      })
      break

    case 'get_available_models':
      send({
        id: cmd.id,
        type: 'response',
        command: 'get_available_models',
        success: true,
        data: {
          models: [
            model,
            {
              provider: 'openai',
              id: 'gpt-5',
              name: 'GPT-5',
              reasoning: true,
              input: ['text', 'image'],
              contextWindow: 128000,
              maxTokens: 16384
            }
          ]
        }
      })
      break

    case 'get_available_thinking_levels':
      send({
        id: cmd.id,
        type: 'response',
        command: 'get_available_thinking_levels',
        success: true,
        data: { levels: ['off', 'low', 'medium', 'high', 'max'] }
      })
      break

    case 'get_session_stats':
      send({
        id: cmd.id,
        type: 'response',
        command: 'get_session_stats',
        success: true,
        data: {
          sessionFile,
          sessionId,
          userMessages: 1,
          assistantMessages: 1,
          toolCalls: 0,
          totalMessages: 2,
          tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, total: 150 },
          cost: 0.001,
          contextUsage: { tokens: 150, contextWindow: 200000, percent: 1 }
        }
      })
      break

    case 'get_commands':
      send({
        id: cmd.id,
        type: 'response',
        command: 'get_commands',
        success: true,
        data: {
          commands: [
            {
              name: 'review',
              description: 'Review code',
              source: 'prompt',
              sourceInfo: { scope: 'user' }
            }
          ]
        }
      })
      break

    case 'new_session':
      initNewSession()
      send({ id: cmd.id, type: 'response', command: 'new_session', success: true, data: { cancelled: false } })
      break

    case 'switch_session':
      loadExistingSession(cmd.sessionPath)
      send({ id: cmd.id, type: 'response', command: 'switch_session', success: true, data: { cancelled: false } })
      break

    case 'set_model':
      model = { ...model, provider: cmd.provider, id: cmd.modelId, name: cmd.modelId }
      appendEntry({ type: 'model_change', provider: cmd.provider, modelId: cmd.modelId })
      send({ id: cmd.id, type: 'response', command: 'set_model', success: true, data: model })
      break

    case 'set_thinking_level':
      thinkingLevel = cmd.level
      appendEntry({ type: 'thinking_level_change', thinkingLevel: cmd.level })
      send({ id: cmd.id, type: 'response', command: 'set_thinking_level', success: true })
      break

    case 'set_session_name':
      sessionName = cmd.name
      appendEntry({ type: 'session_info', name: cmd.name })
      send({ id: cmd.id, type: 'response', command: 'set_session_name', success: true })
      break

    case 'set_steering_mode':
      steeringMode = cmd.mode
      send({ id: cmd.id, type: 'response', command: 'set_steering_mode', success: true })
      break

    case 'set_follow_up_mode':
      followUpMode = cmd.mode
      send({ id: cmd.id, type: 'response', command: 'set_follow_up_mode', success: true })
      break

    case 'set_auto_compaction':
      autoCompactionEnabled = Boolean(cmd.enabled)
      send({ id: cmd.id, type: 'response', command: 'set_auto_compaction', success: true })
      break

    case 'compact':
      send({ type: 'compaction_start', reason: 'manual' })
      send({ type: 'compaction_end', aborted: false })
      send({ id: cmd.id, type: 'response', command: 'compact', success: true })
      break

    case 'abort':
      isStreaming = false
      send({ type: 'agent_settled', aborted: true })
      send({ id: cmd.id, type: 'response', command: 'abort', success: true })
      break

    case 'clear_queue':
      send({ id: cmd.id, type: 'response', command: 'clear_queue', success: true, data: { steering: [], followUp: [] } })
      break

    case 'prompt': {
      isStreaming = true
      send({ id: cmd.id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } })
      send({ type: 'agent_start' })

      const userContent = Array.isArray(cmd.images) && cmd.images.length > 0
        ? [{ type: 'text', text: cmd.message }, ...cmd.images]
        : cmd.message
      const userMsg = { role: 'user', content: userContent, timestamp: Date.now() }
      appendEntry({ type: 'message', message: userMsg })
      send({ type: 'message_start', message: userMsg })
      send({ type: 'message_end', message: userMsg })

      const runWork = async () => {
        if (String(cmd.message).includes('__ASK_CONFIRM__')) {
          const dialogPromise = new Promise((resolve) => { pendingDialogResolver = resolve })
          send({
            type: 'extension_ui_request',
            id: 'dlg-confirm-1',
            method: 'confirm',
            title: 'Confirm mock action',
            message: 'Proceed?'
          })
          const answer = await dialogPromise
          const replyText = answer.confirmed ? 'Confirmed!' : 'Cancelled!'
          finishAssistant(replyText)
          return
        }

        const delayMs = String(cmd.message).includes('__SLOW__') ? 220 : 15
        send({ type: 'tool_execution_start', toolCallId: 'tc-mock-1', toolName: 'read', args: { path: 'README.md' } })
        await new Promise((r) => setTimeout(r, delayMs))
        send({
          type: 'tool_execution_end',
          toolCallId: 'tc-mock-1',
          toolName: 'read',
          result: { content: [{ type: 'text', text: 'read ok' }], details: { bytes: 123, argv } },
          isError: false
        })

        // Include Unicode U+2028 line separator to test strict LF framing!
        const reply = 'Echo: ' + cmd.message + ' (sep:\u2028ok)'
        send({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'Thinking...' } })
        send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: reply } })
        finishAssistant(reply)
      }

      function finishAssistant(replyText) {
        const assistantMsg = {
          role: 'assistant',
          content: [{ type: 'text', text: replyText }],
          provider: model.provider,
          model: model.id,
          thinkingLevel,
          stopReason: 'stop',
          timestamp: Date.now()
        }
        appendEntry({ type: 'message', message: assistantMsg })
        send({ type: 'message_end', message: assistantMsg })
        isStreaming = false
        send({ type: 'agent_settled', aborted: false })
      }

      void runWork()
      break
    }

    default:
      send({ id: cmd.id, type: 'response', command: cmd.type, success: false, error: 'Unknown command: ' + cmd.type })
  }
}
`
  writeFileSync(scriptPath, script, 'utf8')
  chmodSync(scriptPath, 0o755)
  return scriptPath
}

describe('pi/rpc-process (PiRpcProcess)', () => {
  let tempDir: string
  let mockBin: string
  let sessionsDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-rpc-proc-'))
    mockBin = createMockPiRpcBinary(path.join(tempDir, 'bin'))
    sessionsDir = path.join(tempDir, 'sessions')
    mkdirSync(sessionsDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('handles strict LF JSONL framing (including U+2028), streaming deltas, tool details, and -e flags', async () => {
    const events: PiStreamEvent[] = []
    const proc = new PiRpcProcess({
      binaryPath: mockBin,
      cwd: tempDir,
      sessionsDir,
      trustFlags: ['--approve'],
      extensionPaths: ['/tmp/ext-a.ts'],
      onEvent: (ev) => events.push(ev)
    })

    try {
      const state = await proc.getState()
      expect(state.sessionId).toBeTruthy()
      expect(state.sessionFile).toBeTruthy()

      const settled = new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          if (events.some((e) => e.type === 'agent_end')) {
            clearInterval(timer)
            resolve()
          }
        }, 10)
      })

      await proc.prompt('hello world')
      await settled

      const textDelta = events.find((e) => e.type === 'text_delta')
      expect(textDelta && textDelta.type === 'text_delta' ? textDelta.delta : '').toContain('sep:\u2028ok')

      const toolEnd = events.find((e) => e.type === 'tool_end')
      expect(toolEnd && toolEnd.type === 'tool_end' ? toolEnd.activity.details : null).toMatchObject({
        bytes: 123,
        argv: expect.arrayContaining(['--approve', '-e', '/tmp/ext-a.ts'])
      })
    } finally {
      await proc.shutdown()
    }
    expect(proc.isAlive).toBe(false)
  })

  it('round-trips blocking extension_ui_request / extension_ui_response dialogs', async () => {
    const events: PiStreamEvent[] = []
    const proc = new PiRpcProcess({
      binaryPath: mockBin,
      cwd: tempDir,
      sessionsDir,
      onEvent: (ev) => {
        events.push(ev)
        if (ev.type === 'extension_dialog' && ev.pending) {
          proc.respondExtensionDialog(ev.pending.requestId, { confirmed: true })
        }
      }
    })

    try {
      await proc.getState()
      await proc.prompt('__ASK_CONFIRM__')

      await new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          if (events.some((e) => e.type === 'agent_end')) {
            clearInterval(timer)
            resolve()
          }
        }, 10)
      })

      const finalMsg = events.find(
        (e) => e.type === 'message_end' && e.message.role === 'assistant'
      )
      expect(finalMsg && finalMsg.type === 'message_end' ? finalMsg.message.text : '').toBe('Confirmed!')
    } finally {
      await proc.shutdown()
    }
  })
})
