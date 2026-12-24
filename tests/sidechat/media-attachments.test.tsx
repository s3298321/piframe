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
    respondExtensionDialog: vi.fn(async () => true),
    respondChatBlockRequest: vi.fn(async () => true),
    dismissExtensionNotification: vi.fn(),
    setModel: vi.fn(async () => undefined),
    setThinkingLevel: vi.fn(async () => undefined),
    reloadResources: vi.fn(async () => undefined),
    setVaultTrust: vi.fn(async () => undefined),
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

describe('SideChatPanel drag-and-drop image attachments', () => {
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
    stageVaultMediaMock.mockResolvedValue({ attachments: [imgAttachment], rejected: [] })

    const textOnlySession = makeSession({ provider: 'local', modelId: 'text-only-model' })
    const textOnlyChat = makeChatState({ activeSession: textOnlySession, sessions: [textOnlySession] })

    await act(async () => {
      root.render(
        <SideChatPanel
          vaultPath="/vault"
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
        makeDropEvent('drop', { types: ['text/x-piframe-entry'], vaultPath: 'images/diagram.png' })
      )
    })

    expect(stageVaultMediaMock).toHaveBeenCalledWith('images/diagram.png')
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
          vaultPath="/vault"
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
})
