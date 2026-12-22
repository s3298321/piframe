import { describe, expect, it, vi } from 'vitest'
import piframeAskQuestionsExtension, {
  ASK_QUESTIONS_PARAMETERS,
  ASK_QUESTIONS_REQUEST_TYPE,
  ASK_QUESTIONS_TOOL_NAME,
  createAskQuestionsToolDefinition,
  formatAnswersSummary,
  normalizeAskQuestionsParams,
  parseSubmittedAnswers,
  type AskQuestionsToolDetails,
  type PiToolDefinition
} from '../index'

describe('piframe-ask-questions Pi extension & normalization', () => {
  it('registers the ask_questions tool with promptSnippet, guidelines, JSON Schema parameters, and /ask-questions command', () => {
    const tools: PiToolDefinition[] = []
    const commands = new Map<string, { description?: string; handler: (args: string, ctx: any) => void }>()

    piframeAskQuestionsExtension({
      registerTool: (tool) => tools.push(tool),
      registerCommand: (name, opts) => commands.set(name, opts)
    })

    expect(tools).toHaveLength(1)
    const tool = tools[0]!
    expect(tool.name).toBe(ASK_QUESTIONS_TOOL_NAME)
    expect(tool.promptSnippet).toBeTruthy()
    expect(tool.promptGuidelines?.length).toBeGreaterThan(0)
    expect(tool.executionMode).toBe('sequential')
    expect(tool.parameters).toBe(ASK_QUESTIONS_PARAMETERS)
    expect(tool.parameters.type).toBe('object')
    expect(tool.parameters.required).toEqual(['questions'])

    expect(commands.has('ask-questions')).toBe(true)
    const notify = vi.fn()
    commands.get('ask-questions')!.handler('', { ui: { notify } })
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('ask_questions'), 'info')
  })

  it('normalizes question inputs, deduplicates options, and ensures unique IDs', () => {
    const payload = normalizeAskQuestionsParams({
      title: '  Setup  ',
      description: '  Choose defaults  ',
      questions: [
        {
          id: 'dup',
          header: 'Framework',
          question: 'Which framework?',
          options: [
            'React',
            { label: 'Vue', description: 'SFC templates' },
            'React',
            '   '
          ]
        },
        {
          id: 'dup',
          question: 'Optional notes?',
          required: false,
          multiSelect: true
        },
        {
          question: 'Pick features',
          options: ['Auth', 'Tests'],
          multiSelect: true,
          allowCustom: false
        }
      ]
    })

    expect(payload.title).toBe('Setup')
    expect(payload.description).toBe('Choose defaults')
    expect(payload.questions).toHaveLength(3)

    expect(payload.questions[0]).toEqual({
      id: 'dup',
      header: 'Framework',
      question: 'Which framework?',
      options: [
        { label: 'React' },
        { label: 'Vue', description: 'SFC templates' }
      ],
      multiSelect: false,
      allowCustom: true,
      required: true
    })

    // Duplicate ID gets suffixed; pure free-text forces multiSelect=false and allowCustom=true
    expect(payload.questions[1]).toEqual({
      id: 'dup-2',
      question: 'Optional notes?',
      options: [],
      multiSelect: false,
      allowCustom: true,
      required: false
    })

    expect(payload.questions[2]).toEqual({
      id: 'q3',
      question: 'Pick features',
      options: [{ label: 'Auth' }, { label: 'Tests' }],
      multiSelect: true,
      allowCustom: false,
      required: true
    })
  })

  it('throws when no valid questions are supplied', async () => {
    const tool = createAskQuestionsToolDefinition()
    await expect(
      tool.execute('tc-empty', { questions: [{ question: '   ' }] }, undefined, undefined, {})
    ).rejects.toThrow(/at least one question/i)
  })
})

describe('ask_questions execution — piframe inline chat block mode', () => {
  it('calls ctx.ui.piframe.requestChatBlock and returns structured Q&A content + details', async () => {
    const tool = createAskQuestionsToolDefinition()
    const requestChatBlock = vi.fn(async (_opts: unknown) => ({
      value: {
        answers: {
          framework: { selected: ['React'] },
          features: { selected: ['TypeScript', 'Vitest'], customText: 'Playwright' },
          notes: { selected: [], customText: 'Keep bundle small' },
          optional: { selected: [] }
        }
      }
    }))

    const result = await tool.execute(
      'tc-1',
      {
        title: 'Project Setup',
        description: 'Pick stack',
        questions: [
          {
            id: 'framework',
            header: 'Framework',
            question: 'Which framework?',
            options: [{ label: 'React', description: 'Hooks' }, 'Vue']
          },
          {
            id: 'features',
            header: 'Features',
            question: 'Which features?',
            options: ['TypeScript', 'Vitest', 'ESLint'],
            multiSelect: true
          },
          {
            id: 'notes',
            question: 'Any constraints?'
          },
          {
            id: 'optional',
            question: 'Extra comments?',
            required: false
          }
        ]
      },
      undefined,
      undefined,
      {
        hasUI: true,
        mode: 'rpc',
        ui: {
          piframe: {
            apiVersion: 1,
            sessionId: 'sess-1',
            requestChatBlock: async <T = unknown>(opts: {
              requestType: string
              toolCallId?: string
              payload?: unknown
              signal?: AbortSignal
            }) => (await requestChatBlock(opts)) as { cancelled?: boolean; value?: T }
          }
        }
      }
    )

    expect(requestChatBlock).toHaveBeenCalledTimes(1)
    expect(requestChatBlock).toHaveBeenCalledWith(
      expect.objectContaining({
        requestType: ASK_QUESTIONS_REQUEST_TYPE,
        toolCallId: 'tc-1',
        payload: expect.objectContaining({
          title: 'Project Setup',
          description: 'Pick stack'
        })
      })
    )

    const details = result.details as AskQuestionsToolDetails
    expect(details.cancelled).toBe(false)
    expect(details.title).toBe('Project Setup')
    expect(details.answers).toEqual([
      {
        questionId: 'framework',
        header: 'Framework',
        question: 'Which framework?',
        selected: ['React'],
        values: ['React']
      },
      {
        questionId: 'features',
        header: 'Features',
        question: 'Which features?',
        selected: ['TypeScript', 'Vitest'],
        customText: 'Playwright',
        values: ['TypeScript', 'Vitest', 'Playwright']
      },
      {
        questionId: 'notes',
        question: 'Any constraints?',
        selected: [],
        customText: 'Keep bundle small',
        values: ['Keep bundle small']
      },
      {
        questionId: 'optional',
        question: 'Extra comments?',
        selected: [],
        values: []
      }
    ])

    const text = result.content[0]!.text
    expect(text).toContain('User answered "Project Setup":')
    expect(text).toContain('Answer: React')
    expect(text).toContain('Selected: TypeScript, Vitest')
    expect(text).toContain('Other: Playwright')
    expect(text).toContain('Answer: Keep bundle small')
    expect(text).toContain('Answer: (skipped)')
  })

  it('handles user cancellation cleanly in piframe mode', async () => {
    const tool = createAskQuestionsToolDefinition()
    const requestChatBlock = vi.fn(async () => ({ cancelled: true }))

    const result = await tool.execute(
      'tc-cancel',
      {
        title: 'Deploy target',
        questions: [{ question: 'Where to deploy?', options: ['Staging', 'Prod'] }]
      },
      undefined,
      undefined,
      {
        hasUI: true,
        ui: { piframe: { requestChatBlock } }
      }
    )

    expect(result.details.cancelled).toBe(true)
    expect(result.details.answers).toEqual([])
    expect(result.content[0]!.text).toContain('cancelled "Deploy target"')
  })

  it('handles pre-aborted and mid-flight AbortSignal cleanly', async () => {
    const tool = createAskQuestionsToolDefinition()

    // Pre-aborted signal should not even call requestChatBlock
    const preAborted = new AbortController()
    preAborted.abort()
    const neverCalled = vi.fn()
    const preRes = await tool.execute(
      'tc-pre',
      { questions: [{ question: 'Continue?' }] },
      preAborted.signal,
      undefined,
      { hasUI: true, ui: { piframe: { requestChatBlock: neverCalled } } }
    )
    expect(neverCalled).not.toHaveBeenCalled()
    expect(preRes.details.cancelled).toBe(true)

    // Mid-flight abort resolves even if mock requestChatBlock stays pending
    const controller = new AbortController()
    const hangingRequest = vi.fn(() => new Promise<{ cancelled?: boolean }>(() => {}))
    const pendingPromise = tool.execute(
      'tc-abort',
      { questions: [{ question: 'Pick one', options: ['A', 'B'] }] },
      controller.signal,
      undefined,
      { hasUI: true, ui: { piframe: { requestChatBlock: hangingRequest } } }
    )

    controller.abort()
    const abortRes = await pendingPromise
    expect(hangingRequest).toHaveBeenCalledTimes(1)
    expect(abortRes.details.cancelled).toBe(true)
    expect(abortRes.details.answers).toEqual([])
  })
})

describe('ask_questions execution — vanilla pi TUI fallback', () => {
  it('prompts sequentially with select & input for single-select, custom Other, multi-select, and free-text', async () => {
    const tool = createAskQuestionsToolDefinition()

    const selectCalls: Array<{ title: string; options: string[] }> = []
    const selectQueue = [
      // Q1: single-select option with description
      'Postgres — Relational SQL database',
      // Q2: single-select choosing Other
      'Other (type custom answer)…',
      // Q3: multi-select toggle Auth -> toggle Billing -> Done
      '[ ] Auth',
      '[ ] Billing',
      '✓ Done (2 selected)'
    ]
    const select = vi.fn(async (title: string, options: string[]) => {
      selectCalls.push({ title, options })
      return selectQueue.shift()
    })

    const inputQueue = [
      // Q2 custom answer
      'Cloudflare Workers',
      // Q4 free-text (first empty -> required retry -> real answer)
      '   ',
      'Strict latency budget < 50ms'
    ]
    const input = vi.fn(async () => inputQueue.shift())

    const result = await tool.execute(
      'tc-tui-1',
      {
        title: 'Architecture',
        questions: [
          {
            id: 'db',
            header: 'Database',
            question: 'Which database?',
            options: [
              { label: 'Postgres', description: 'Relational SQL database' },
              { label: 'SQLite', description: 'Embedded local file' }
            ]
          },
          {
            id: 'host',
            header: 'Hosting',
            question: 'Where to host?',
            options: ['Fly.io', 'AWS'],
            allowCustom: true
          },
          {
            id: 'modules',
            header: 'Modules',
            question: 'Which modules?',
            options: ['Auth', 'Billing', 'Analytics'],
            multiSelect: true
          },
          {
            id: 'constraints',
            question: 'Any constraints?'
          }
        ]
      },
      undefined,
      undefined,
      {
        hasUI: true,
        mode: 'tui',
        ui: { select, input }
      }
    )

    expect(result.details.cancelled).toBe(false)
    expect(result.details.answers).toEqual([
      {
        questionId: 'db',
        header: 'Database',
        question: 'Which database?',
        selected: ['Postgres'],
        values: ['Postgres']
      },
      {
        questionId: 'host',
        header: 'Hosting',
        question: 'Where to host?',
        selected: [],
        customText: 'Cloudflare Workers',
        values: ['Cloudflare Workers']
      },
      {
        questionId: 'modules',
        header: 'Modules',
        question: 'Which modules?',
        selected: ['Auth', 'Billing'],
        values: ['Auth', 'Billing']
      },
      {
        questionId: 'constraints',
        question: 'Any constraints?',
        selected: [],
        customText: 'Strict latency budget < 50ms',
        values: ['Strict latency budget < 50ms']
      }
    ])

    expect(selectCalls[0]!.title).toContain('[1/4]')
    expect(selectCalls[0]!.options).toContain('Postgres — Relational SQL database')
    expect(input).toHaveBeenCalledTimes(3)
  })

  it('supports optional skip and cancellation in vanilla TUI', async () => {
    const tool = createAskQuestionsToolDefinition()

    // Skip optional single-select + empty optional free-text
    const skipRes = await tool.execute(
      'tc-tui-skip',
      {
        questions: [
          { id: 'q1', question: 'Color?', options: ['Red', 'Blue'], required: false },
          { id: 'q2', question: 'Note?', required: false }
        ]
      },
      undefined,
      undefined,
      {
        hasUI: true,
        ui: {
          select: vi.fn(async () => 'Skip (optional)'),
          input: vi.fn(async () => '')
        }
      }
    )
    expect(skipRes.details.cancelled).toBe(false)
    expect(skipRes.details.answers[0]!.values).toEqual([])
    expect(skipRes.details.answers[1]!.values).toEqual([])

    // Cancel mid-flow when select returns undefined
    const cancelRes = await tool.execute(
      'tc-tui-cancel',
      {
        questions: [
          { id: 'q1', question: 'First?', options: ['A', 'B'] },
          { id: 'q2', question: 'Second?', options: ['C', 'D'] }
        ]
      },
      undefined,
      undefined,
      {
        hasUI: true,
        ui: {
          select: vi.fn().mockResolvedValueOnce('A').mockResolvedValueOnce(undefined)
        }
      }
    )
    expect(cancelRes.details.cancelled).toBe(true)
    expect(cancelRes.details.answers).toEqual([])
  })

  it('falls back to ui.confirm for binary no-custom questions when ui.select is absent', async () => {
    const tool = createAskQuestionsToolDefinition()
    const confirm = vi.fn(async () => true)

    const result = await tool.execute(
      'tc-confirm',
      {
        questions: [
          {
            id: 'proceed',
            question: 'Create migration file?',
            options: ['Yes', 'No'],
            allowCustom: false
          }
        ]
      },
      undefined,
      undefined,
      {
        hasUI: true,
        ui: { confirm }
      }
    )

    expect(confirm).toHaveBeenCalledTimes(1)
    expect(result.details.cancelled).toBe(false)
    expect(result.details.answers[0]!.selected).toEqual(['Yes'])
  })
})

describe('ask_questions execution — headless / non-interactive fallback', () => {
  it('returns an informative unavailable message when ctx.hasUI is false even if stub ui exists', async () => {
    const tool = createAskQuestionsToolDefinition()
    const stubSelect = vi.fn()

    const result = await tool.execute(
      'tc-headless-1',
      {
        questions: [{ id: 'q1', header: 'Env', question: 'Target environment?', options: ['Dev', 'Prod'] }]
      },
      undefined,
      undefined,
      {
        hasUI: false,
        mode: 'print',
        ui: { select: stubSelect }
      }
    )

    expect(stubSelect).not.toHaveBeenCalled()
    expect(result.details.cancelled).toBe(true)
    expect(result.details.unavailableReason).toBeTruthy()
    expect(result.content[0]!.text).toContain('Interactive user input is unavailable')
    expect(result.content[0]!.text).toContain('[Env] Target environment?')
  })

  it('returns an informative unavailable message when ctx.ui is missing', async () => {
    const tool = createAskQuestionsToolDefinition()

    const result = await tool.execute(
      'tc-headless-2',
      { questions: [{ question: 'Preferred language?' }] },
      undefined,
      undefined,
      {}
    )

    expect(result.details.cancelled).toBe(true)
    expect(result.details.unavailableReason).toBeTruthy()
    expect(result.content[0]!.text).toContain('Interactive user input is unavailable')
  })
})

describe('parseSubmittedAnswers & formatAnswersSummary helpers', () => {
  it('handles shorthand string/array answer maps and enforces single-select cap', () => {
    const payload = normalizeAskQuestionsParams({
      questions: [
        { id: 'one', question: 'Pick one', options: ['A', 'B'] },
        { id: 'many', question: 'Pick many', options: ['X', 'Y'], multiSelect: true }
      ]
    })

    const parsed = parseSubmittedAnswers(payload.questions, {
      one: { selected: ['A', 'B'] },
      many: ['X', 'Custom Z']
    })

    expect(parsed[0]!.selected).toEqual(['A'])
    expect(parsed[1]!.selected).toEqual(['X'])
    expect(parsed[1]!.customText).toBe('Custom Z')

    const formatted = formatAnswersSummary(payload, parsed, false)
    expect(formatted).toContain('Answer: A')
    expect(formatted).toContain('Selected: X')
    expect(formatted).toContain('Other: Custom Z')
  })
})
