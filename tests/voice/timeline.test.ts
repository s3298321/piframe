import { describe, expect, it } from 'vitest'
import type { VoiceDelegationResult } from '../../src/shared/types'
import {
  buildSpeakerBubbles,
  buildVoiceTimeline,
  selectSettledPrefix,
  synthesizeDelegationTask,
  type TimelineDelegation,
  type TranscriptFragment
} from '../../src/renderer/voice/timeline'

function makeDelegationResult(output = 'Cartoon car doodle on dark gray.'): VoiceDelegationResult {
  return {
    ok: true,
    outputForVoice: output,
    fullOutput: output,
    childTools: [],
    backgroundProvider: 'anthropic',
    backgroundModel: 'claude-sonnet-4-5'
  }
}

describe('voice timeline builder (pure deterministic startMs/endMs ordering)', () => {
  it('merges late ".There\'s a new" (1820..2050) back into Turn 1 regardless of arrival order', () => {
    const u1: TranscriptFragment = {
      eventId: 'u-1',
      role: 'user',
      delta: "Okay, it's done",
      startMs: 1000,
      endMs: 1800,
      seq: 1
    }
    const aPre: TranscriptFragment = {
      eventId: 'a-pre',
      role: 'assistant',
      delta: "I'm checking the newest sketch now.",
      startMs: 2100,
      endMs: 3200,
      seq: 2
    }
    const aFinal: TranscriptFragment = {
      eventId: 'a-final',
      role: 'assistant',
      delta:
        'It looks like a little cartoon car from the side, with two wheels, two square windows, and a curly puff of exhaust behind it—like a white chalk doodle on dark gray.',
      startMs: 8000,
      endMs: 11500,
      seq: 3
    }
    const uLate: TranscriptFragment = {
      eventId: 'u-late',
      role: 'user',
      delta: ".There's a new",
      startMs: 1820,
      endMs: 2050,
      seq: 4
    }

    const delegation: TimelineDelegation = {
      callId: 'del-car',
      offsetMs: 1900,
      task: "Okay, it's done",
      createdWallMs: 10_000,
      seq: 2,
      status: 'completed',
      completedDurationMs: 5_000,
      preambleCutoffEndMs: 3200,
      result: makeDelegationResult(),
      tools: []
    }

    // Arrival order 1: late user fragment arrives AFTER the final answer.
    const afterFinal = buildVoiceTimeline([u1, aPre, aFinal, uLate], [delegation])
    // Arrival order 2: late user fragment arrives AFTER preamble, BEFORE final answer.
    const afterPreamble = buildVoiceTimeline(
      [u1, aPre, { ...uLate, seq: 3 }, { ...aFinal, seq: 4 }],
      [delegation]
    )
    // Arrival order 3: completely scrambled network delivery.
    const scrambled = buildVoiceTimeline(
      [
        { ...aFinal, seq: 1 },
        { ...uLate, seq: 2 },
        { ...aPre, seq: 3 },
        { ...u1, seq: 4 }
      ],
      [{ ...delegation, seq: 5 }]
    )

    for (const turns of [afterFinal, afterPreamble, scrambled]) {
      expect(turns).toHaveLength(1)
      expect(turns[0]?.userText).toBe("Okay, it's done.There's a new")
      expect(turns[0]?.preambleText).toBe("I'm checking the newest sketch now.")
      expect(turns[0]?.assistantText).toContain('little cartoon car from the side')
      expect(turns[0]?.delegation?.callId).toBe('del-car')
    }
  })

  it('merges trailing user delta with startMs during preamble (2200..2500) into Turn 1 without spawning a trailing user bubble', () => {
    const fragments: TranscriptFragment[] = [
      {
        eventId: 'u-1',
        role: 'user',
        delta: "Okay, it's done",
        startMs: 1000,
        endMs: 1800,
        seq: 1
      },
      {
        eventId: 'a-pre',
        role: 'assistant',
        delta: "I'm checking the newest sketch now.",
        startMs: 2100,
        endMs: 3200,
        seq: 2
      },
      {
        eventId: 'a-final',
        role: 'assistant',
        delta: 'It looks like a little cartoon car from the side.',
        startMs: 8000,
        endMs: 11500,
        seq: 3
      },
      {
        eventId: 'u-during-preamble',
        role: 'user',
        delta: ".There's a new",
        startMs: 2200,
        endMs: 2500,
        seq: 4
      }
    ]

    const delegation: TimelineDelegation = {
      callId: 'del-car-2',
      offsetMs: 1900,
      task: "Okay, it's done",
      createdWallMs: 10_000,
      seq: 2,
      status: 'completed',
      completedDurationMs: 5_000,
      preambleCutoffEndMs: 3200,
      result: makeDelegationResult(),
      tools: []
    }

    const turns = buildVoiceTimeline(fragments, [delegation])
    expect(turns).toHaveLength(1)
    expect(turns[0]?.userText).toBe("Okay, it's done.There's a new")
    expect(turns[0]?.preambleText).toBe("I'm checking the newest sketch now.")
    expect(turns[0]?.assistantText).toBe('It looks like a little cartoon car from the side.')
  })

  it('merges leading-punctuation continuation deltas across slight >1s ASR timestamp jitter without merging genuine separate utterances', () => {
    const fragments: TranscriptFragment[] = [
      {
        eventId: 'u-1',
        role: 'user',
        delta: "Okay, it's done",
        startMs: 1000,
        endMs: 1800,
        seq: 1
      },
      {
        eventId: 'u-punct-late',
        role: 'user',
        delta: ".There's a new",
        startMs: 3000,
        endMs: 3400,
        seq: 2
      },
      {
        eventId: 'u-separate',
        role: 'user',
        delta: 'Take your time.',
        startMs: 4900,
        endMs: 5500,
        seq: 3
      }
    ]

    const bubbles = buildSpeakerBubbles(fragments)
    expect(bubbles.map((b) => b.text)).toEqual(["Okay, it's done.There's a new", 'Take your time.'])
  })

  it('groups full-duplex overlapping user and assistant speech independently per speaker (opencourse model)', () => {
    const fragments: TranscriptFragment[] = [
      { eventId: 'u-1', role: 'user', delta: 'Hey can you', startMs: 1000, endMs: 1600, seq: 1 },
      { eventId: 'a-1', role: 'assistant', delta: 'Sure thing!', startMs: 1700, endMs: 2300, seq: 2 },
      { eventId: 'u-2', role: 'user', delta: ' help me?', startMs: 1750, endMs: 2000, seq: 3 }
    ]

    const turns = buildVoiceTimeline(fragments, [])
    expect(turns).toHaveLength(1)
    expect(turns[0]?.userText).toBe('Hey can you help me?')
    expect(turns[0]?.assistantText).toBe('Sure thing!')
  })

  it('deduplicates eventId, preserves interior whitespace, and ignores standalone whitespace deltas', () => {
    const fragments: TranscriptFragment[] = [
      { eventId: 'u-1', role: 'user', delta: 'Hello', startMs: 100, endMs: 300, seq: 1 },
      { eventId: 'u-1', role: 'user', delta: 'Hello', startMs: 100, endMs: 300, seq: 2 },
      { eventId: 'u-sp', role: 'user', delta: ' ', startMs: 300, endMs: 350, seq: 3 },
      { eventId: 'u-2', role: 'user', delta: 'world', startMs: 350, endMs: 600, seq: 4 },
      { eventId: 'u-orphan-sp', role: 'user', delta: '   ', startMs: 2500, endMs: 2600, seq: 5 }
    ]

    const turns = buildVoiceTimeline(fragments, [])
    expect(turns).toHaveLength(1)
    expect(turns[0]?.userText).toBe('Hello world')
  })

  it('attaches a delegation created before user transcript arrival once the user fragment lands', () => {
    const delegation: TimelineDelegation = {
      callId: 'del-early',
      offsetMs: 1900,
      task: 'Handle the user request from the current voice conversation.',
      createdWallMs: 5_000,
      seq: 1,
      status: 'running',
      tools: []
    }

    const beforeUser = buildVoiceTimeline([], [delegation])
    expect(beforeUser).toHaveLength(1)
    expect(beforeUser[0]?.id).toBe('del-early')
    expect(beforeUser[0]?.delegating).toBe(true)

    const afterUser = buildVoiceTimeline(
      [
        {
          eventId: 'u-late-1',
          role: 'user',
          delta: 'Inspect the latest sketch',
          startMs: 1000,
          endMs: 1850,
          seq: 2
        }
      ],
      [delegation]
    )
    expect(afterUser).toHaveLength(1)
    expect(afterUser[0]?.id).toBe('del-early')
    expect(afterUser[0]?.userText).toBe('Inspect the latest sketch')
    expect(afterUser[0]?.delegation?.callId).toBe('del-early')
  })

  it('only selects settled prefix turns for incremental commit and waits while post-delegation speech streams past backchannels', () => {
    const delegation: TimelineDelegation = {
      callId: 'del-1',
      offsetMs: 2600,
      task: 'Check alpha.md',
      createdWallMs: 1000,
      seq: 3,
      status: 'completed',
      result: makeDelegationResult('Alpha has two sections.'),
      tools: []
    }

    const baseFragments: TranscriptFragment[] = [
      { eventId: 'u-0', role: 'user', delta: 'Quick note first.', startMs: 100, endMs: 500, seq: 1 },
      { eventId: 'u-1', role: 'user', delta: 'Check alpha.md', startMs: 2000, endMs: 2500, seq: 2 },
      { eventId: 'u-2', role: 'user', delta: 'Take your time', startMs: 3800, endMs: 4200, seq: 4 },
      { eventId: 'a-1a', role: 'assistant', delta: 'Alpha has ', startMs: 6000, endMs: 6300, seq: 5 }
    ]

    // While a-1a is still streaming (latest turn u-2 started at 3800 < 6300), Turn 1 is NOT settled!
    const streamingTurns = buildVoiceTimeline(baseFragments, [delegation])
    const committed = new Set(['u-0'])
    expect(selectSettledPrefix(streamingTurns, committed)).toEqual([])

    // Once Turn 3 starts at 8200 (>= 6300), Turn 1 and Turn 2 both become settled in order!
    const afterNextTurn = buildVoiceTimeline(
      [
        ...baseFragments,
        { eventId: 'u-3', role: 'user', delta: 'Now check beta.md', startMs: 8200, endMs: 8600, seq: 6 }
      ],
      [delegation]
    )
    expect(selectSettledPrefix(afterNextTurn, committed).map((t) => t.userText)).toEqual([
      'Check alpha.md',
      'Take your time'
    ])
  })

  it('synthesizes delegation task with merged late user deltas in chronological order', () => {
    const task = synthesizeDelegationTask(
      [
        { eventId: 'u-1', role: 'user', delta: "Okay, it's done", startMs: 1000, endMs: 1800, seq: 1 },
        { eventId: 'a-1', role: 'assistant', delta: 'Checking now.', startMs: 2100, endMs: 3200, seq: 2 },
        { eventId: 'a-2', role: 'assistant', delta: 'It is a cartoon car.', startMs: 8000, endMs: 11500, seq: 3 },
        { eventId: 'u-1b', role: 'user', delta: ".There's a new", startMs: 1820, endMs: 2050, seq: 4 },
        { eventId: 'u-2', role: 'user', delta: 'What color are the wheels?', startMs: 13000, endMs: 14000, seq: 5 }
      ],
      14100
    )

    expect(task).toContain("User: Okay, it's done.There's a new")
    expect(task).toContain('Assistant: It is a cartoon car.')
    expect(task).toContain('Latest user request: What color are the wheels?')
  })
})
