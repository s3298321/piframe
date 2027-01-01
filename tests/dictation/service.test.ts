import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS } from '../../src/shared/ipc'
import { DEFAULT_PROJECT_SETTINGS } from '../../src/shared/types'
import {
  DictationProviderRegistry,
  DictationService,
  type DictationAuthResolver,
  type DictationProvider,
  type DictationSender
} from '../../src/main/dictation'
import { holdMic, wantsMic } from '../../src/main/voice'

function createMockSender(
  id = 1
): DictationSender & EventEmitter & { sent: Array<{ channel: string }> } {
  const emitter = new EventEmitter() as DictationSender &
    EventEmitter & { sent: Array<{ channel: string }> }
  ;(emitter as { id: number }).id = id
  emitter.sent = []
  emitter.isDestroyed = () => false
  emitter.send = (channel: string) => {
    emitter.sent.push({ channel })
  }
  return emitter
}

function makeBatchProvider(id: string, name: string, available: boolean): DictationProvider {
  return {
    id,
    name,
    transport: 'batch-audio',
    defaultModel: `${id}-default`,
    models: [
      { id: `${id}-default`, name: `${name} Default`, transport: 'batch-audio' },
      { id: `${id}-alt`, name: `${name} Alt`, transport: 'batch-audio' }
    ],
    checkAvailability: async () =>
      available ? { available: true } : { available: false, reason: `${name} key required.` },
    transcribe: vi.fn(async (_auth, req) => ({
      text: `transcribed(${id}:${req.model}:${req.audio.byteLength})`
    }))
  }
}

function makeLiveProvider(id: string, name: string, available: boolean): DictationProvider {
  return {
    id,
    name,
    transport: 'websocket-pcm',
    defaultModel: `${id}-live`,
    models: [
      { id: `${id}-live`, name: `${name} Live`, transport: 'websocket-pcm' },
      { id: `${id}-clip`, name: `${name} Clip`, transport: 'batch-audio' }
    ],
    checkAvailability: async () =>
      available ? { available: true } : { available: false, reason: `${name} key required.` },
    connect: vi.fn(async (_auth, req) => ({
      transport: 'websocket-pcm' as const,
      url: `wss://example.com/${req.model}`,
      protocols: ['rt_tok'],
      protocol: 'mistral-realtime' as const,
      sampleRate: 16_000
    })),
    transcribe: vi.fn(async (_auth, req) => ({
      text: `clip(${id}:${req.model})`
    }))
  }
}

const dummyAuth: DictationAuthResolver = {
  resolveProviderCredentials: async () => ({ apiKey: 'test-key', env: {}, usingOAuth: false })
}

describe('DictationProviderRegistry & DictationService', () => {
  let service: DictationService | null = null

  afterEach(() => {
    service?.stop(false)
    service = null
  })

  it('lists all providers and falls back to the first available provider when preferred is unavailable', async () => {
    const p1 = makeLiveProvider('mistral', 'Mistral', false)
    const p2 = makeBatchProvider('groq', 'Groq', true)
    const registry = new DictationProviderRegistry([p1, p2])

    const infos = await registry.listInfo(dummyAuth)
    expect(infos).toHaveLength(2)
    expect(infos[0]).toMatchObject({
      id: 'mistral',
      available: false,
      unavailableReason: 'Mistral key required.'
    })
    expect(infos[1]).toMatchObject({ id: 'groq', available: true })

    const fallback = await registry.resolveAvailable(dummyAuth, 'mistral', {
      fallbackOnUnavailable: true
    })
    expect(fallback.provider?.id).toBe('groq')
  })

  it('acquires shared mic lease, enforces macOS permission, transcribes batch audio, and releases lease', async () => {
    const groq = makeBatchProvider('groq', 'Groq', true)
    const registry = new DictationProviderRegistry([groq])
    const sender = createMockSender(42)

    service = new DictationService({
      registry,
      getAuth: async () => dummyAuth,
      getSettings: () => ({
        ...DEFAULT_PROJECT_SETTINGS,
        dictationProvider: 'groq',
        dictationModel: 'groq-alt'
      }),
      askMicPermission: async () => true,
      platform: 'darwin'
    })

    const started = await service.begin(sender, true, 'cap-1')
    expect(started).toEqual({
      ok: true,
      providerId: 'groq',
      model: 'groq-alt',
      transport: 'batch-audio'
    })
    expect(wantsMic(42)).toBe(true)

    // Shared mic lease blocks concurrent Voice/Dictation acquisition.
    expect(() => holdMic(99)).toThrow(/Stop the current dictation or voice session first/)

    const result = await service.transcribe(sender, 'cap-1', {
      audio: new Uint8Array([1, 2, 3, 4]),
      mimeType: 'audio/wav',
      filename: 'dictation.wav'
    })
    expect(result).toEqual({
      text: 'transcribed(groq:groq-alt:4)',
      providerId: 'groq',
      model: 'groq-alt'
    })
    expect(wantsMic(42)).toBe(false)
  })

  it('rejects non-main-frame requests, denied macOS mic permissions, and oversized audio payloads', async () => {
    const groq = makeBatchProvider('groq', 'Groq', true)
    const registry = new DictationProviderRegistry([groq])
    const sender = createMockSender(7)

    service = new DictationService({
      registry,
      getAuth: async () => dummyAuth,
      getSettings: () => DEFAULT_PROJECT_SETTINGS,
      askMicPermission: async () => false,
      platform: 'darwin'
    })

    await expect(service.begin(sender, false, 'cap-bad')).rejects.toThrow(
      'Invalid dictation request.'
    )
    await expect(service.begin(sender, true, 'cap-denied')).rejects.toThrow(
      'Allow microphone access for piframe in System Settings.'
    )
    expect(wantsMic(7)).toBe(false)

    // Allow permission and verify >20MB payload rejection.
    service = new DictationService({
      registry,
      getAuth: async () => dummyAuth,
      getSettings: () => DEFAULT_PROJECT_SETTINGS,
      platform: 'linux'
    })
    await service.begin(sender, true, 'cap-big')
    await expect(
      service.transcribe(sender, 'cap-big', {
        audio: new Uint8Array(20 * 1024 * 1024 + 1),
        mimeType: 'audio/wav'
      })
    ).rejects.toThrow(/exceeds the 20 MB/i)
    service.end(sender, 'cap-big')
    expect(wantsMic(7)).toBe(false)
  })

  it('supports live WebSocket connect and pushes dictation:ended on main-frame navigation', async () => {
    const mistral = makeLiveProvider('mistral', 'Mistral', true)
    const registry = new DictationProviderRegistry([mistral])
    const sender = createMockSender(11)

    service = new DictationService({
      registry,
      getAuth: async () => dummyAuth,
      getSettings: () => ({
        ...DEFAULT_PROJECT_SETTINGS,
        dictationProvider: 'mistral',
        dictationModel: 'mistral-live'
      }),
      platform: 'linux'
    })

    const began = await service.begin(sender, true, 'cap-ws')
    expect(began.transport).toBe('websocket-pcm')

    const conn = await service.connect(sender, 'cap-ws')
    expect(conn).toEqual({
      transport: 'websocket-pcm',
      url: 'wss://example.com/mistral-live',
      protocols: ['rt_tok'],
      protocol: 'mistral-realtime',
      sampleRate: 16_000,
      providerId: 'mistral',
      model: 'mistral-live'
    })

    sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(wantsMic(11)).toBe(false)
    expect(sender.sent).toEqual([{ channel: IPC_CHANNELS.dictation.onEnded }])
  })
})
