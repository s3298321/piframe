// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ChatAttachment,
  PiChatMessage,
  PiModelInfo,
  PiSessionSummary,
  PiStreamEvent
} from '../../src/shared/types'
import SideChatPanel from '../../src/renderer/sidechat/SideChatPanel'
import { usePiChat, type PiChatState } from '../../src/renderer/sidechat/usePiChat'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeSession(overrides: Partial<PiSessionSummary> = {}): PiSessionSummary {
  return {
    id: 'session-media-1',
    sessionFile: '/tmp/session-media-1.jsonl',
    title: 'Media chat',
    createdAt: 1000,
    updatedAt: 1000,
    lastUserMessageAt: 1000,
    messageCount: 0,
    provider: 'anthropic',
    modelId: 'claude-sonnet-4-6',
    thinkingLevel: 'medium',
    status: 'idle',
    ...overrides
  }
}

function makeChatState(overrides: Partial<PiChatState> = {}): PiChatState {
  const session = overrides.activeSession ?? makeSession()
  const models: PiModelInfo[] = overrides.models ?? [
    {
      provider: 'anthropic',
      id: 'claude-sonnet-4-6',
      name: 'Claude Sonnet 4.6',
      reasoning: true,
      input: ['text', 'image'],
      contextWindow: 200000,
      maxTokens: 8192,
      available: true
    },
    {
      provider: 'local',
      id: 'text-only-model',
      name: 'Text Only Model',
      reasoning: false,
      input: ['text'],
      contextWindow: 32000,
      maxTokens: 4096,
      available: true
    }
  ]
  return {
    piEnvironment: {
      agentDir: '/tmp/.pi/agent',
      sdkVersion: '1.10.0',
      trust: { state: 'not_needed', detectedPaths: [] },
      loadedExtensionCount: 0,
      loadedSkillCount: 0,
      loadedPromptCount: 0,
      diagnostics: []
    },
    liveState: null,
    sessions: [session],
    activeId: session.id,
    activeSession: session,
    messages: [],
    queuedSteering: [],
    queuedFollowUp: [],
    streamingText: null,
    streamingThinking: null,
    liveTools: [],
    pendingExtensionDialog: null,
    pendingChatBlockRequest: null,
    extensionNotifications: [],
    extensionStatuses: {},
    extensionWidgets: {},
    extensionCommands: [],
    busy: new Set(),
    streaming: false,
    models,
    loading: false,
    error: null,
    voiceProviders: [],
    openSession: vi.fn(),
    startNew: vi.fn(),
    ensureMaterialized: vi.fn(async () => session),
    syncSessionMessages: vi.fn(),
    renameSession: vi.fn(async () => undefined),
    deleteSession: vi.fn(async () => undefined),
    send: vi.fn(async () => true),
    abort: vi.fn(async () => undefined),
    removeQueuedFollowUp: vi.fn(async () => null),
    promoteQueuedFollowUp: vi.fn(async () => false),
    respondExtensionDialog: vi.fn(async () => true),
    respondChatBlockRequest: vi.fn(async () => true),
    dismissExtensionNotification: vi.fn(),
    setModel: vi.fn(async () => undefined),
    setThinkingLevel: vi.fn(async () => undefined),
    reloadResources: vi.fn(async () => undefined),
    setProjectTrust: vi.fn(async () => undefined),
    refreshSessions: vi.fn(async () => [session]),
    searchSessions: vi.fn(async () => []),
    setViewedSession: vi.fn(async () => undefined),
    refreshCatalog: vi.fn(async () => undefined),
    clearError: vi.fn(),
    ...overrides
  }
}

function makeDropEvent(
  type: 'dragenter' | 'dragover' | 'drop',
  data: { types: string[]; files?: File[]; projectPath?: string }
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', {
    value: {
      types: data.types,
      files: data.files ?? [],
      dropEffect: 'none',
      getData: (mime: string) => (mime === 'text/x-piframe-entry' ? data.projectPath ?? '' : '')
    }
  })
  return event
}

describe('SideChatPanel drag-and-drop image attachments', () => {
  let container: HTMLDivElement
  let root: Root
  const stageMediaMock = vi.fn()
  const stageProjectMediaMock = vi.fn()
  const discardMediaMock = vi.fn()
  const pickAttachmentsMock = vi.fn()
  const revealAttachmentMock = vi.fn()

  beforeEach(() => {
    stageMediaMock.mockReset()
    stageProjectMediaMock.mockReset()
    discardMediaMock.mockReset().mockResolvedValue(undefined)
    pickAttachmentsMock.mockReset().mockResolvedValue({ attachments: [], rejected: [] })
    revealAttachmentMock.mockReset().mockResolvedValue(true)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      }
    )
    ;(window as unknown as { piframe: unknown }).piframe = {
      pi: {
        stageMedia: stageMediaMock,
        stageProjectMedia: stageProjectMediaMock,
        discardMedia: discardMediaMock,
        pickAttachments: pickAttachmentsMock,
        revealAttachment: revealAttachmentMock
      }
    }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    delete (window as unknown as { piframe?: unknown }).piframe
    vi.unstubAllGlobals()
  })

  it('stages dropped images, enables image-only send, and forwards attachments to chat.send', async () => {
    const imgAttachment: ChatAttachment = {
      id: 'att-img-1',
      kind: 'image',
      name: 'chart.png',
      mimeType: 'image/png',
      size: 2048,
      storageName: 'att-img-1.png',
      url: 'piframe-asset://chat-media/att-img-1.png'
    }
    stageMediaMock.mockResolvedValue({ attachments: [imgAttachment], rejected: [] })
    const chat = makeChatState()

    await act(async () => {
      root.render(
        <SideChatPanel
          projectPath="/project"
          visible={true}
          width={380}
          textScale={1}
          chat={chat}
          quote={null}
          onQuoteClear={vi.fn()}
          onAskAbout={vi.fn()}
          onWidthChange={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      )
    })

    const pane = container.querySelector('aside.sidechat')!
    const file = new File([new Uint8Array([1, 2, 3])], 'chart.png', { type: 'image/png' })

    await act(async () => {
      pane.dispatchEvent(makeDropEvent('dragenter', { types: ['Files'], files: [file] }))
    })
    expect(container.querySelector('.sidechat-drop-overlay')).not.toBeNull()

    await act(async () => {
      pane.dispatchEvent(makeDropEvent('drop', { types: ['Files'], files: [file] }))
    })
    expect(stageMediaMock).toHaveBeenCalledWith([file])
    expect(container.querySelector('.sidechat-attachment-chip')).not.toBeNull()
    expect(container.textContent).toContain('chart.png')

    const sendBtn = container.querySelector<HTMLButtonElement>('button.sidechat-send')!
    expect(sendBtn.disabled).toBe(false)

    vi.mocked(chat.send).mockImplementationOnce(async (...args) => {
      args[4]?.(chat.activeId!)
      return false
    })
    await act(async () => { sendBtn.click() })
    expect(chat.send).toHaveBeenCalledWith('', undefined, [imgAttachment], undefined, expect.any(Function))
    expect(container.querySelector('.sidechat-attachment-chip')).not.toBeNull()
    expect(discardMediaMock).not.toHaveBeenCalled()
    await act(async () => { sendBtn.click() })
    expect(chat.send).toHaveBeenCalledTimes(2)
    expect(vi.mocked(chat.send).mock.calls[1]?.[2]).toEqual([imgAttachment])
    expect(container.querySelector('.sidechat-attachment-chip')).toBeNull()
  })

  it('warns and disables send when an image is attached to a text-only model, then enables send after switching', async () => {
    const imgAttachment: ChatAttachment = {
      id: 'att-img-2',
      kind: 'image',
      name: 'diagram.png',
      mimeType: 'image/png',
      size: 4096,
      storageName: 'att-img-2.png',
      url: 'piframe-asset://chat-media/att-img-2.png'
    }
    stageProjectMediaMock.mockResolvedValue({ attachments: [imgAttachment], rejected: [] })

    const textOnlySession = makeSession({ provider: 'local', modelId: 'text-only-model' })
    const textOnlyChat = makeChatState({ activeSession: textOnlySession, sessions: [textOnlySession] })

    await act(async () => {
      root.render(
        <SideChatPanel
          projectPath="/project"
          visible={true}
          width={380}
          textScale={1}
          chat={textOnlyChat}
          quote={null}
          onQuoteClear={vi.fn()}
          onAskAbout={vi.fn()}
          onWidthChange={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      )
    })

    const pane = container.querySelector('aside.sidechat')!
    await act(async () => {
      pane.dispatchEvent(
        makeDropEvent('drop', { types: ['text/x-piframe-entry'], projectPath: 'images/diagram.png' })
      )
    })

    expect(stageProjectMediaMock).toHaveBeenCalledWith('images/diagram.png')
    expect(container.querySelector('.sidechat-attachment-chip.unsupported')).not.toBeNull()
    expect(container.querySelector('.sidechat-media-notice')?.textContent).toContain(
      'does not support image inputs'
    )
    expect(container.querySelector<HTMLButtonElement>('button.sidechat-send')!.disabled).toBe(true)

    const visionSession = makeSession({ provider: 'anthropic', modelId: 'claude-sonnet-4-6' })
    const visionChat = makeChatState({ activeSession: visionSession, sessions: [visionSession] })

    await act(async () => {
      root.render(
        <SideChatPanel
          projectPath="/project"
          visible={true}
          width={380}
          textScale={1}
          chat={visionChat}
          quote={null}
          onQuoteClear={vi.fn()}
          onAskAbout={vi.fn()}
          onWidthChange={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      )
    })

    expect(container.querySelector('.sidechat-attachment-chip.unsupported')).toBeNull()
    expect(container.querySelector('.sidechat-media-notice')).toBeNull()
    expect(container.querySelector<HTMLButtonElement>('button.sidechat-send')!.disabled).toBe(false)

    const removeBtn = container.querySelector<HTMLButtonElement>('.sidechat-attachment-remove')!
    await act(async () => {
      removeBtn.click()
    })
    expect(discardMediaMock).toHaveBeenCalledWith('att-img-2.png')
    expect(container.querySelector('.sidechat-attachment-chip')).toBeNull()
  })

  it('renders image lightbox in sent user messages', async () => {
    const message: PiChatMessage = {
      id: 'msg-1',
      role: 'user',
      text: 'Look at this image',
      attachments: [
        {
          id: 'img-1',
          kind: 'image',
          name: 'still.png',
          mimeType: 'image/png',
          size: 1024,
          storageName: 'img-1.png',
          url: 'piframe-asset://chat-media/img-1.png'
        }
      ],
      timestamp: 2000
    }
    const chat = makeChatState({ messages: [message] })

    await act(async () => {
      root.render(
        <SideChatPanel
          projectPath="/project"
          visible={true}
          width={380}
          textScale={1}
          chat={chat}
          quote={null}
          onQuoteClear={vi.fn()}
          onAskAbout={vi.fn()}
          onWidthChange={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      )
    })

    const imgBtn = container.querySelector<HTMLButtonElement>('.chat-attachment-image-btn')!
    expect(imgBtn).not.toBeNull()

    await act(async () => {
      imgBtn.click()
    })
    expect(container.querySelector('.sidechat-lightbox')).not.toBeNull()

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(container.querySelector('.sidechat-lightbox')).toBeNull()
  })

  it('places the paperclip attach button immediately left of dictation (and keeps it when dictation is unavailable) and picks files', async () => {
    const fileAttachment: ChatAttachment = {
      id: 'att-file-1',
      kind: 'file',
      source: 'staged',
      name: 'report.pdf',
      mimeType: 'application/pdf',
      size: 5120,
      storageName: 'att-file-1/report.pdf',
      url: ''
    }
    pickAttachmentsMock.mockResolvedValue({ attachments: [fileAttachment], rejected: [] })

    const chatWithDictation = makeChatState({
      dictationProviders: [
        {
          id: 'openai',
          name: 'OpenAI',
          available: true,
          transport: 'webrtc-sdp',
          defaultModel: 'gpt-4o-transcribe',
          models: [
            { id: 'gpt-4o-transcribe', name: 'GPT-4o Transcribe', transport: 'webrtc-sdp' }
          ]
        }
      ]
    })

    await act(async () => {
      root.render(
        <SideChatPanel
          projectPath="/project"
          visible={true}
          width={380}
          textScale={1}
          chat={chatWithDictation}
          quote={null}
          onQuoteClear={vi.fn()}
          onAskAbout={vi.fn()}
          onWidthChange={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      )
    })

    const attachBtn = container.querySelector<HTMLButtonElement>('button.sidechat-attach')!
    const dictateBtn = container.querySelector<HTMLButtonElement>('button.sidechat-dictate')!
    expect(attachBtn).not.toBeNull()
    expect(dictateBtn).not.toBeNull()
    expect(attachBtn.getAttribute('aria-label')).toBe('Attach files')
    expect(attachBtn.querySelector('.dictation-spinner')).toBeNull()
    // Paperclip button sits directly to the left of the dictation icon
    expect(attachBtn.nextElementSibling).toBe(dictateBtn)

    // Turns into a loader immediately on click until files are selected
    let resolvePicker!: (res: { attachments: ChatAttachment[]; rejected: Array<{ name: string; reason: string }> }) => void
    pickAttachmentsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePicker = resolve
        })
    )

    await act(async () => {
      attachBtn.click()
    })
    expect(pickAttachmentsMock).toHaveBeenCalledTimes(1)
    expect(attachBtn.disabled).toBe(true)
    expect(attachBtn.getAttribute('data-loading')).toBe('true')
    expect(attachBtn.getAttribute('aria-busy')).toBe('true')
    expect(attachBtn.querySelector('.dictation-spinner')).not.toBeNull()

    await act(async () => {
      resolvePicker({ attachments: [fileAttachment], rejected: [] })
      await Promise.resolve()
    })
    expect(attachBtn.disabled).toBe(false)
    expect(attachBtn.getAttribute('data-loading')).toBeNull()
    expect(attachBtn.getAttribute('aria-busy')).toBeNull()
    expect(attachBtn.querySelector('.dictation-spinner')).toBeNull()
    expect(container.textContent).toContain('report.pdf')

    // Still renders when no dictation provider is configured
    const chatWithoutDictation = makeChatState({ dictationProviders: [] })
    await act(async () => {
      root.render(
        <SideChatPanel
          projectPath="/project"
          visible={true}
          width={380}
          textScale={1}
          chat={chatWithoutDictation}
          quote={null}
          onQuoteClear={vi.fn()}
          onAskAbout={vi.fn()}
          onWidthChange={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      )
    })
    expect(container.querySelector('button.sidechat-attach')).not.toBeNull()
    expect(container.querySelector('button.sidechat-dictate')).toBeNull()
  })

  it('allows non-image files on text-only models, flags only images when mixed, pastes non-image files without breaking text paste, and shows Drop files overlay', async () => {
    const fileAtt: ChatAttachment = {
      id: 'att-csv',
      kind: 'file',
      source: 'project',
      name: 'data.csv',
      mimeType: 'text/csv',
      size: 1024,
      filePath: 'data/data.csv',
      storageName: '',
      url: ''
    }
    const imgAtt: ChatAttachment = {
      id: 'att-png',
      kind: 'image',
      name: 'pic.png',
      mimeType: 'image/png',
      size: 2048,
      storageName: 'att-png.png',
      url: 'piframe-asset://chat-media/att-png.png'
    }
    stageMediaMock.mockResolvedValueOnce({ attachments: [fileAtt], rejected: [] })
    stageMediaMock.mockResolvedValueOnce({ attachments: [imgAtt], rejected: [] })

    const textOnlySession = makeSession({ provider: 'local', modelId: 'text-only-model' })
    const textOnlyChat = makeChatState({ activeSession: textOnlySession, sessions: [textOnlySession] })

    await act(async () => {
      root.render(
        <SideChatPanel
          projectPath="/project"
          visible={true}
          width={380}
          textScale={1}
          chat={textOnlyChat}
          quote={null}
          onQuoteClear={vi.fn()}
          onAskAbout={vi.fn()}
          onWidthChange={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      )
    })

    // Drag overlay says "Drop files to attach"
    const pane = container.querySelector('aside.sidechat')!
    await act(async () => {
      pane.dispatchEvent(makeDropEvent('dragenter', { types: ['Files'] }))
    })
    expect(container.querySelector('.sidechat-drop-overlay')?.textContent).toContain(
      'Drop files to attach'
    )
    await act(async () => {
      pane.dispatchEvent(makeDropEvent('dragleave' as 'dragenter', { types: ['Files'] }))
    })

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea.sidechat-input')!

    // Plain text paste does NOT trigger stageMedia
    const textPaste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(textPaste, 'clipboardData', {
      value: { files: [], items: [{ kind: 'string', type: 'text/plain', getAsFile: () => null }] }
    })
    await act(async () => {
      textarea.dispatchEvent(textPaste)
    })
    expect(stageMediaMock).not.toHaveBeenCalled()

    // Non-image file paste triggers stageMedia
    const pdfFile = new File(['%PDF'], 'data.csv', { type: 'text/csv' })
    const filePaste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(filePaste, 'clipboardData', {
      value: { files: [pdfFile], items: [] }
    })
    await act(async () => {
      textarea.dispatchEvent(filePaste)
    })
    expect(stageMediaMock).toHaveBeenCalledWith([pdfFile])
    expect(container.querySelector('.sidechat-attachment-chip.file')).not.toBeNull()
    expect(container.querySelector('.sidechat-media-notice')).toBeNull()
    expect(container.querySelector<HTMLButtonElement>('button.sidechat-send')!.disabled).toBe(false)

    // Adding an image on the same text-only model flags ONLY the image chip as unsupported
    const pngFile = new File([new Uint8Array([1, 2])], 'pic.png', { type: 'image/png' })
    await act(async () => {
      pane.dispatchEvent(makeDropEvent('drop', { types: ['Files'], files: [pngFile] }))
    })
    expect(container.querySelectorAll('.sidechat-attachment-chip.unsupported')).toHaveLength(1)
    expect(container.querySelector('.sidechat-attachment-chip.file.unsupported')).toBeNull()
    expect(container.querySelector<HTMLButtonElement>('button.sidechat-send')!.disabled).toBe(true)

    // Removing the project file chip does NOT call discardMedia (storageName is empty)
    const projectRemoveBtn = container.querySelector<HTMLButtonElement>(
      '.sidechat-attachment-chip.file .sidechat-attachment-remove'
    )!
    await act(async () => {
      projectRemoveBtn.click()
    })
    expect(discardMediaMock).not.toHaveBeenCalled()
  })

  it('opens project file chips, reveals staged file chips, and disables cleaned-up file chips in sent messages', async () => {
    const onOpenProjectFile = vi.fn()
    const message: PiChatMessage = {
      id: 'msg-files-1',
      role: 'user',
      text: 'Inspect these',
      attachments: [
        {
          id: 'f-project',
          kind: 'file',
          source: 'project',
          name: 'spec.md',
          mimeType: 'text/markdown',
          size: 512,
          filePath: 'docs/spec.md',
          storageName: '',
          url: ''
        },
        {
          id: 'f-staged',
          kind: 'file',
          source: 'staged',
          name: 'report.pdf',
          mimeType: 'application/pdf',
          size: 2048,
          filePath: '/home/.piframe/chat-attachments/s1/a1/report.pdf',
          storageName: '',
          url: '',
          missing: false
        },
        {
          id: 'f-cleaned',
          kind: 'file',
          source: 'staged',
          name: 'old.csv',
          mimeType: 'text/csv',
          size: 0,
          filePath: '/home/.piframe/chat-attachments/s1/a2/old.csv',
          storageName: '',
          url: '',
          missing: true
        }
      ],
      timestamp: 3000
    }
    const chat = makeChatState({ messages: [message] })

    await act(async () => {
      root.render(
        <SideChatPanel
          projectPath="/project"
          visible={true}
          width={380}
          textScale={1}
          chat={chat}
          quote={null}
          onQuoteClear={vi.fn()}
          onAskAbout={vi.fn()}
          onWidthChange={vi.fn()}
          onOpenSettings={vi.fn()}
          onOpenProjectFile={onOpenProjectFile}
        />
      )
    })

    const fileBtns = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.chat-attachment-file-btn')
    )
    expect(fileBtns).toHaveLength(3)

    // Project chip opens in workspace
    await act(async () => {
      fileBtns[0]!.click()
    })
    expect(onOpenProjectFile).toHaveBeenCalledWith('docs/spec.md')

    // Existing staged chip reveals in file manager
    await act(async () => {
      fileBtns[1]!.click()
    })
    expect(revealAttachmentMock).toHaveBeenCalledWith(
      '/home/.piframe/chat-attachments/s1/a1/report.pdf'
    )

    // Cleaned-up chip shows "Cleaned up", is disabled, and does not reveal
    expect(fileBtns[2]!.disabled).toBe(true)
    expect(fileBtns[2]!.textContent).toContain('Cleaned up')
    revealAttachmentMock.mockClear()
    await act(async () => {
      fileBtns[2]!.click()
    })
    expect(revealAttachmentMock).not.toHaveBeenCalled()
  })

  it('marks committed staged file attachments missing live in usePiChat when attachments_cleaned fires', async () => {
    let streamListener: ((event: PiStreamEvent) => void) | null = null
    const session = makeSession({ id: 'sess-live-1' })
    const initialMessages: PiChatMessage[] = [
      {
        id: 'm1',
        role: 'user',
        text: 'Check files',
        attachments: [
          {
            id: 'f1',
            kind: 'file',
            source: 'staged',
            name: 'report.pdf',
            mimeType: '',
            size: 1000,
            filePath: '/home/.piframe/chat-attachments/sess-live-1/a1/report.pdf',
            storageName: '',
            url: '',
            missing: false
          },
          {
            id: 'f2',
            kind: 'file',
            source: 'project',
            name: 'notes.md',
            mimeType: '',
            size: 200,
            filePath: 'notes.md',
            storageName: '',
            url: '',
            missing: false
          }
        ],
        timestamp: 1000
      }
    ]

    ;(window as unknown as { piframe: unknown }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => ({
          agentDir: '/tmp/.pi/agent',
          sdkVersion: '1.10.0',
          trust: { state: 'not_needed', detectedPaths: [] },
          loadedExtensionCount: 0,
          loadedSkillCount: 0,
          loadedPromptCount: 0,
          diagnostics: []
        })),
        listSessions: vi.fn(async () => [session]),
        getSessionMessages: vi.fn(async () => initialMessages),
        listModels: vi.fn(async () => []),
        listCommands: vi.fn(async () => []),
        getLiveState: vi.fn(async () => null),
        claimSession: vi.fn(async () => ({ claimed: true, ownerWindowId: 1 })),
        setViewedSession: vi.fn(async () => undefined),
        getPendingExtensionDialog: vi.fn(async () => null),
        getPendingChatBlockRequest: vi.fn(async () => null),
        onEvent: (cb: (event: PiStreamEvent) => void) => {
          streamListener = cb
          return () => {
            streamListener = null
          }
        }
      },
      voice: { listProviders: vi.fn(async () => []) },
      dictation: { listProviders: vi.fn(async () => []) }
    }

    let latestChat: PiChatState | null = null
    function Harness() {
      latestChat = usePiChat('/project', true)
      return null
    }

    await act(async () => {
      root.render(<Harness />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(latestChat!.messages[0]?.attachments?.[0]?.missing).toBe(false)
    expect(latestChat!.messages[0]?.attachments?.[1]?.missing).toBe(false)

    await act(async () => {
      streamListener?.({
        sessionId: 'sess-live-1',
        type: 'attachments_cleaned',
        scope: 'session'
      })
    })

    expect(latestChat!.messages[0]?.attachments?.[0]?.missing).toBe(true)
    expect(latestChat!.messages[0]?.attachments?.[1]?.missing).toBe(false)
  })

  it('shows per-session attached file stats and cleans them up from the three-dot session popover', async () => {
    const getSessionAttachmentStatsMock = vi
      .fn()
      .mockResolvedValueOnce({ fileCount: 2, totalBytes: 2048, sessionCount: 1 })
      .mockResolvedValueOnce({ fileCount: 0, totalBytes: 0, sessionCount: 0 })
    const cleanupSessionAttachmentsMock = vi.fn(async () => ({
      removedFiles: 2,
      freedBytes: 2048,
      removedSessions: 1
    }))

    ;(window as unknown as { piframe: Record<string, unknown> }).piframe = {
      pi: {
        stageMedia: stageMediaMock,
        stageProjectMedia: stageProjectMediaMock,
        discardMedia: discardMediaMock,
        pickAttachments: pickAttachmentsMock,
        revealAttachment: revealAttachmentMock,
        getLiveState: vi.fn(async () => null),
        getSessionAttachmentStats: getSessionAttachmentStatsMock,
        cleanupSessionAttachments: cleanupSessionAttachmentsMock,
        onEvent: vi.fn(() => () => {})
      }
    }

    const chat = makeChatState()
    await act(async () => {
      root.render(
        <SideChatPanel
          projectPath="/project"
          visible={true}
          width={380}
          textScale={1}
          chat={chat}
          quote={null}
          onQuoteClear={vi.fn()}
          onAskAbout={vi.fn()}
          onWidthChange={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      )
    })

    const moreBtn = container.querySelector<HTMLButtonElement>('button.sidechat-more')!
    await act(async () => {
      moreBtn.click()
    })
    await act(async () => {
      await Promise.resolve()
    })

    const popover = document.body.querySelector('.sidechat-session-popover')!
    expect(popover).not.toBeNull()
    expect(getSessionAttachmentStatsMock).toHaveBeenCalledWith(chat.activeId)
    expect(popover.textContent).toContain('Attached files')
    expect(popover.textContent).toContain('2 files')

    const cleanBtn = Array.from(popover.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.trim() === 'Clean up'
    )!
    expect(cleanBtn).toBeDefined()
    expect(cleanBtn.disabled).toBe(false)

    await act(async () => {
      cleanBtn.click()
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(cleanupSessionAttachmentsMock).toHaveBeenCalledWith(chat.activeId)
    expect(popover.textContent).toContain('None')
    expect(popover.textContent).toContain('Cleaned up 2 attached files')
    expect(cleanBtn.disabled).toBe(true)

    // Reopen when 0 files exist: shows None and disables Clean up
    await act(async () => {
      moreBtn.click()
    })
    await act(async () => {
      moreBtn.click()
    })
    await act(async () => {
      await Promise.resolve()
    })
    const popover2 = document.body.querySelector('.sidechat-session-popover')!
    const cleanBtn2 = Array.from(popover2.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.trim() === 'Clean up'
    )!
    expect(popover2.textContent).toContain('None')
    expect(cleanBtn2.disabled).toBe(true)
  })
})
