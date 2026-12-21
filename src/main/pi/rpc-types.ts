/**
 * Wire protocol types for `pi --mode rpc` (JSONL over stdin/stdout).
 * Zero dependency on `@earendil-works/pi-*`.
 */

import type { PiModelInputModality, PiQueueMode, PiSessionStats, PiThinkingLevel } from '../../shared/types'
import type { ImageContent } from './types'

export interface RpcModel {
  id: string
  name: string
  api?: string
  provider: string
  baseUrl?: string
  reasoning?: boolean
  input?: string[]
  contextWindow?: number
  maxTokens?: number
  cost?: {
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
  }
}

export interface RpcStateData {
  model?: RpcModel
  thinkingLevel?: PiThinkingLevel
  isStreaming?: boolean
  isCompacting?: boolean
  steeringMode?: PiQueueMode
  followUpMode?: PiQueueMode
  sessionFile?: string
  sessionId?: string
  sessionName?: string
  autoCompactionEnabled?: boolean
  messageCount?: number
  pendingMessageCount?: number
}

export interface RpcCommandInfo {
  name: string
  description?: string
  source?: string
  sourceInfo?: {
    path?: string
    source?: string
    scope?: string
    origin?: string
    baseDir?: string
  }
}

export interface RpcResponseRecord {
  id?: string
  type: 'response'
  command: string
  success: boolean
  data?: unknown
  error?: string
}

export type RpcExtensionUiRequestRecord =
  | {
      type: 'extension_ui_request'
      id: string
      method: 'select'
      title: string
      options: string[]
      timeout?: number
    }
  | {
      type: 'extension_ui_request'
      id: string
      method: 'confirm'
      title: string
      message: string
      timeout?: number
    }
  | {
      type: 'extension_ui_request'
      id: string
      method: 'input'
      title: string
      placeholder?: string
      timeout?: number
    }
  | {
      type: 'extension_ui_request'
      id: string
      method: 'editor'
      title: string
      prefill?: string
      timeout?: number
    }
  | {
      type: 'extension_ui_request'
      id: string
      method: 'notify'
      message: string
      notifyType?: 'info' | 'warning' | 'error'
    }
  | {
      type: 'extension_ui_request'
      id: string
      method: 'setStatus'
      statusKey: string
      statusText?: string
    }
  | {
      type: 'extension_ui_request'
      id: string
      method: 'setWidget'
      widgetKey: string
      widgetLines?: string[]
      widgetPlacement?: 'aboveEditor' | 'belowEditor'
    }
  | {
      type: 'extension_ui_request'
      id: string
      method: 'setTitle'
      title: string
    }
  | {
      type: 'extension_ui_request'
      id: string
      method: 'set_editor_text'
      text: string
    }

export interface RpcPromptCommand {
  id?: string
  type: 'prompt'
  message: string
  images?: ImageContent[]
  streamingBehavior?: 'steer' | 'followUp'
}

export type RpcWireRecord =
  | RpcResponseRecord
  | RpcExtensionUiRequestRecord
  | { type: 'agent_start' }
  | { type: 'agent_end'; messages?: unknown[]; willRetry?: boolean }
  | { type: 'agent_settled'; aborted?: boolean }
  | { type: 'turn_start' }
  | { type: 'turn_end'; message?: unknown; toolResults?: unknown[] }
  | { type: 'message_start'; message: Record<string, unknown> }
  | {
      type: 'message_update'
      usage?: Record<string, unknown>
      assistantMessageEvent: Record<string, unknown>
    }
  | { type: 'message_end'; message: Record<string, unknown> }
  | {
      type: 'tool_execution_start'
      toolCallId: string
      toolName: string
      args?: Record<string, unknown>
    }
  | {
      type: 'tool_execution_update'
      toolCallId: string
      toolName: string
      args?: Record<string, unknown>
      partialResult?: { content?: unknown[]; details?: unknown }
    }
  | {
      type: 'tool_execution_end'
      toolCallId: string
      toolName: string
      result?: { content?: unknown[]; details?: unknown }
      isError?: boolean
      durationMs?: number
    }
  | { type: 'queue_update'; steering: string[]; followUp: string[] }
  | { type: 'session_info_changed'; name?: string }
  | { type: 'thinking_level_changed'; level: PiThinkingLevel }
  | { type: 'compaction_start'; reason?: string }
  | { type: 'compaction_end'; aborted?: boolean; errorMessage?: string }
  | { type: 'entry_appended'; entry: Record<string, unknown> }
  | { type: string; [key: string]: unknown }

export function toPiModelInputModalities(raw?: readonly string[]): PiModelInputModality[] {
  const out: PiModelInputModality[] = ['text']
  if (Array.isArray(raw) && raw.includes('image')) {
    out.push('image')
  }
  return out
}

export function normalizeRpcStats(raw: unknown): PiSessionStats | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  const tokensRaw = (obj.tokens ?? {}) as Record<string, unknown>
  const ctxRaw =
    obj.contextUsage && typeof obj.contextUsage === 'object'
      ? (obj.contextUsage as Record<string, unknown>)
      : null
  return {
    userMessages: Number(obj.userMessages ?? 0),
    assistantMessages: Number(obj.assistantMessages ?? 0),
    toolCalls: Number(obj.toolCalls ?? 0),
    totalMessages: Number(obj.totalMessages ?? 0),
    tokens: {
      input: Number(tokensRaw.input ?? 0),
      output: Number(tokensRaw.output ?? 0),
      cacheRead: Number(tokensRaw.cacheRead ?? 0),
      cacheWrite: Number(tokensRaw.cacheWrite ?? 0),
      total: Number(tokensRaw.total ?? 0)
    },
    cost: Number(obj.cost ?? 0),
    ...(ctxRaw
      ? {
          contextUsage: {
            tokens: typeof ctxRaw.tokens === 'number' ? ctxRaw.tokens : null,
            contextWindow: Number(ctxRaw.contextWindow ?? 0),
            percent: typeof ctxRaw.percent === 'number' ? ctxRaw.percent : null
          }
        }
      : {})
  }
}
