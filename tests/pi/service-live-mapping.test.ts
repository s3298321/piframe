import { describe, expect, it } from 'vitest'
import { mapAgentMessage } from '../../src/main/pi/service'
import type { PiToolActivity } from '../../src/shared/types'

describe('PiSdkService mapAgentMessage live toolCall retention', () => {
  it('extracts toolCall content blocks on live assistant messages with running status during toolUse', () => {
    const mapped = mapAgentMessage({
      id: 'msg-a1',
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'Need user clarification' },
        { type: 'text', text: 'Let me ask a few questions.' },
        {
          type: 'toolCall',
          id: 'tc-ask-1',
          name: 'ask_questions',
          arguments: { questions: [{ id: 'q1', prompt: 'Pick one' }] }
        }
      ],
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      thinkingLevel: 'high',
      stopReason: 'toolUse',
      timestamp: 1700000001000
    })

    expect(mapped).not.toBeNull()
    expect(mapped!.role).toBe('assistant')
    expect(mapped!.text).toBe('Let me ask a few questions.')
    expect(mapped!.thinking).toBe('Need user clarification')
    expect(mapped!.thinkingLevel).toBe('high')
    expect(mapped!.toolCalls).toEqual([
      {
        toolCallId: 'tc-ask-1',
        toolName: 'ask_questions',
        args: { questions: [{ id: 'q1', prompt: 'Pick one' }] },
        status: 'running',
        startedAt: 1700000001000
      }
    ])
  })

  it('hydrates toolCalls with completed status, outputPreview, and details from activeTools', () => {
    const activeTools = new Map<string, PiToolActivity>([
      [
        'tc-ask-2',
        {
          toolCallId: 'tc-ask-2',
          toolName: 'ask_questions',
          args: { questions: [{ id: 'q1' }] },
          status: 'done',
          isError: false,
          outputPreview: 'q1: Option A',
          details: { answers: { q1: 'Option A' } },
          startedAt: 1700000002000,
          endedAt: 1700000002500
        }
      ]
    ])

    const mapped = mapAgentMessage(
      {
        id: 'msg-a2',
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'tc-ask-2',
            name: 'ask_questions',
            arguments: { questions: [{ id: 'q1' }] }
          }
        ],
        stopReason: 'toolUse',
        timestamp: 1700000002000
      },
      activeTools
    )

    expect(mapped?.toolCalls).toHaveLength(1)
    expect(mapped?.toolCalls?.[0]).toMatchObject({
      toolCallId: 'tc-ask-2',
      toolName: 'ask_questions',
      status: 'done',
      outputPreview: 'q1: Option A',
      details: { answers: { q1: 'Option A' } },
      startedAt: 1700000002000,
      endedAt: 1700000002500
    })
  })

  it('preserves pre-attached toolCalls without clobbering accumulated entries', () => {
    const mapped = mapAgentMessage({
      id: 'msg-a3',
      role: 'assistant',
      content: [
        { type: 'toolCall', id: 'tc-1', name: 'ask_questions', arguments: { q: 1 } }
      ],
      toolCalls: [
        {
          toolCallId: 'tc-extra',
          toolName: 'custom_tool',
          status: 'done',
          details: { ok: true },
          startedAt: 1000,
          endedAt: 1100
        }
      ],
      stopReason: 'stop',
      timestamp: 1200
    })

    expect(mapped?.toolCalls).toHaveLength(2)
    expect(mapped?.toolCalls?.[0]).toMatchObject({
      toolCallId: 'tc-1',
      toolName: 'ask_questions',
      status: 'done'
    })
    expect(mapped?.toolCalls?.[1]).toMatchObject({
      toolCallId: 'tc-extra',
      toolName: 'custom_tool',
      status: 'done',
      details: { ok: true }
    })
  })
})
