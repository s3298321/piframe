// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatAttachment, PiChatMessage, PiModelInfo, PiSessionSummary } from '../../src/shared/types'
import SideChatPanel from '../../src/renderer/sidechat/SideChatPanel'
import type { PiChatState } from '../../src/renderer/sidechat/usePiChat'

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
    provider: 'google',
    modelId: 'gemini-3.5-flash',
    thinkingLevel: 'medium',
    status: 'idle',
    ...overrides
  }
}

function makeChatState(overrides: Partial<PiChatState> = {}): PiChatState {
  const session = overrides.activeSession ?? makeSession()
  const models: PiModelInfo[] = overrides.models ?? [
    {
      provider: 'google',
      id: 'gemini-3.5-flash',
      name: 'Gemini 3.5 Flash',
      reasoning: true,
      input: ['text', 'image', 'video'],
      contextWindow: 1000000,
      maxTokens: 8192,
      available: true
    },
    {
      provider: 'anthropic',
      id: 'claude-sonnet-4-6',
      name: 'Claude Sonnet 4.6',
      reasoning: true,
      input: ['text', 'image'],
      contextWindow: 200000,
      maxTokens: 8192,
      available: true
    }
  ]
  return {
    sessions: [session],
    activeId: session.id,
    activeSession: session,
    messages: [],
    streamingText: null,
    streamingThinking: null,
    liveTools: [],
    pendingQuestions: null,
    pendingExtensionDialog: null,
    extensionNotifications: [],
    extensionStatuses: {},
    extensionWidgets: {},
    extensionCommands: [],
    busy: new Set(),
    streaming: false,
    providers: [
      {
        id: 'google',
        name: 'Google',
        configured: true,
        usingOAuth: false,
        supportsOAuth: false,
        supportsApiKey: true
      },
      {
        id: 'anthropic',
        name: 'Anthropic',
        configured: true,
        usingOAuth: false,
        supportsOAuth: true,
        supportsApiKey: true
      }
    ],
    models,
    voiceProviders: [],
    loading: false,
    error: null,
    openSession: vi.fn(),
    startNew: vi.fn(),
    renameSession: vi.fn(async () => undefined),
    deleteSession: vi.fn(async () => undefined),
    send: vi.fn(async () => true),
    abort: vi.fn(async () => undefined),
    advanceQuestion: vi.fn(async () => ({ revision: 1, answers: [] })),
    submitQuestions: vi.fn(async () => true),
    respondExtensionDialog: vi.fn(async () => true),
    dismissExtensionNotification: vi.fn(),
    setModel: vi.fn(async () => undefined),
    setThinkingLevel: vi.fn(async () => undefined),
    ensureMaterialized: vi.fn(async () => session),
    syncSessionMessages: vi.fn(),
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
  data: { types: string[]; files?: File[]; vaultPath?: string }
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', {
    value: {
      types: data.types,
      files: data.files ?? [],
      dropEffect: 'none',
      getData: (mime: string) => (mime === 'text/x-piframe-entry' ? data.vaultPath ?? '' : '')
    }
  })
  return event
}

describe('SideChatPanel drag-and-drop image & video attachments', () => {
  let container: HTMLDivElement
  let root: Root
  const stageMediaMock = vi.fn()
  const stageVaultMediaMock = vi.fn()
  const discardMediaMock = vi.fn()

  beforeEach(() => {
    stageMediaMock.mockReset()
    stageVaultMediaMock.mockReset()
    discardMediaMock.mockReset().mockResolvedValue(undefined)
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
        stageVaultMedia: stageVaultMediaMock,
        discardMedia: discardMediaMock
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

  it('stages dropped images, enables media-only send, and forwards attachments to chat.send', async () => {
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
          vaultPath="/vault"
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

    await act(async () => {
      sendBtn.click()
    })
    expect(chat.send).toHaveBeenCalledWith('', undefined, [imgAttachment])
    expect(container.querySelector('.sidechat-attachment-chip')).toBeNull()
  })

  it('warns and disables send when a video is attached to an image-only model, then enables send after switching to a video-capable model', async () => {
    const videoAttachment: ChatAttachment = {
      id: 'att-vid-1',
      kind: 'video',
      name: 'demo.mp4',
      mimeType: 'video/mp4',
      size: 512000,
      storageName: 'att-vid-1.mp4',
      url: 'piframe-asset://chat-media/att-vid-1.mp4'
    }
    stageVaultMediaMock.mockResolvedValue({ attachments: [videoAttachment], rejected: [] })

    const claudeSession = makeSession({ provider: 'anthropic', modelId: 'claude-sonnet-4-6' })
    const claudeChat = makeChatState({ activeSession: claudeSession, sessions: [claudeSession] })

    await act(async () => {
      root.render(
        <SideChatPanel
          vaultPath="/vault"
          visible={true}
          width={380}
          textScale={1}
          chat={claudeChat}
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
        makeDropEvent('drop', { types: ['text/x-piframe-entry'], vaultPath: 'clips/demo.mp4' })
      )
    })

    expect(stageVaultMediaMock).toHaveBeenCalledWith('clips/demo.mp4')
    expect(container.querySelector('.sidechat-attachment-chip.unsupported')).not.toBeNull()
    expect(container.querySelector('.sidechat-media-notice')?.textContent).toContain(
      'does not support video inputs'
    )
    expect(container.querySelector<HTMLButtonElement>('button.sidechat-send')!.disabled).toBe(true)

    // Switch session to Gemini (video-capable) while keeping the same staged attachment
    const geminiSession = makeSession({ provider: 'google', modelId: 'gemini-3.5-flash' })
    const geminiChat = makeChatState({ activeSession: geminiSession, sessions: [geminiSession] })

    await act(async () => {
      root.render(
        <SideChatPanel
          vaultPath="/vault"
          visible={true}
          width={380}
          textScale={1}
          chat={geminiChat}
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

    // Clicking remove calls discardMedia and clears the chip
    const removeBtn = container.querySelector<HTMLButtonElement>('.sidechat-attachment-remove')!
    await act(async () => {
      removeBtn.click()
    })
    expect(discardMediaMock).toHaveBeenCalledWith('att-vid-1.mp4')
    expect(container.querySelector('.sidechat-attachment-chip')).toBeNull()
  })

  it('renders image lightbox and playable video in sent user messages', async () => {
    const message: PiChatMessage = {
      id: 'msg-1',
      role: 'user',
      text: 'Look at both',
      attachments: [
        {
          id: 'img-1',
          kind: 'image',
          name: 'still.png',
          mimeType: 'image/png',
          size: 1024,
          storageName: 'img-1.png',
          url: 'piframe-asset://chat-media/img-1.png'
        },
        {
          id: 'vid-1',
          kind: 'video',
          name: 'motion.mp4',
          mimeType: 'video/mp4',
          size: 4096,
          storageName: 'vid-1.mp4',
          url: 'piframe-asset://chat-media/vid-1.mp4'
        }
      ],
      timestamp: 2000
    }
    const chat = makeChatState({ messages: [message] })

    await act(async () => {
      root.render(
        <SideChatPanel
          vaultPath="/vault"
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
    const videoEl = container.querySelector<HTMLVideoElement>('.chat-attachment-video video')!
    expect(imgBtn).not.toBeNull()
    expect(videoEl).not.toBeNull()
    expect(videoEl.getAttribute('src')).toBe('piframe-asset://chat-media/vid-1.mp4')

    await act(async () => {
      imgBtn.click()
    })
    expect(container.querySelector('.sidechat-lightbox')).not.toBeNull()

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(container.querySelector('.sidechat-lightbox')).toBeNull()
  })
})
