import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_VAULT_SETTINGS,
  type ChatAttachment,
  type ContextScopeState,
  type PiSessionSummary
} from '../../src/shared/types'
import {
  discardChatMedia,
  formatVideoMarker,
  getModelInputModalities,
  injectVideosIntoProviderPayload,
  MAX_BEDROCK_INLINE_VIDEO_BYTES,
  MAX_GOOGLE_INLINE_VIDEO_BYTES,
  PiAuthManager,
  PiHarnessService,
  readChatImageContent,
  readChatMediaBytes,
  resolveVideoTransport,
  stageChatMediaEntries,
  stageVaultChatMedia,
  stripVideoMarkers,
  type VaultAccessPort,
  validateAttachmentsForModel,
  VIDEO_MISSING_PLACEHOLDER,
  VIDEO_OMITTED_PLACEHOLDER
} from '../../src/main/pi'
import { createPiframeAssetHandler } from '../../src/main/vault'

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
const MP4_BYTES = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00
])
const MOV_BYTES = new Uint8Array([
  0x00, 0x00, 0x00, 0x14, 0x66, 0x74, 0x79, 0x70, 0x71, 0x74, 0x20, 0x20, 0x00, 0x00, 0x00, 0x00
])
const WEBM_BYTES = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81])

describe('chat media attachments (staging, protocol, capabilities & provider payload injection)', () => {
  let tempDir: string
  let vaultDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'piframe-chat-media-'))
    vaultDir = join(tempDir, 'vault')
    mkdirSync(vaultDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('stages images and videos from bytes, disk paths, and vault paths, rejects unsupported files, and serves via chat-media protocol', async () => {
    const extVideoPath = join(tempDir, 'clip.mov')
    writeFileSync(extVideoPath, MOV_BYTES)

    const vaultImgPath = join(vaultDir, 'diagram.png')
    writeFileSync(vaultImgPath, PNG_BYTES)

    const staged = stageChatMediaEntries(vaultDir, [
      { name: 'photo.png', mimeType: 'image/png', bytes: PNG_BYTES },
      { name: 'clip.mov', sourcePath: extVideoPath },
      { name: 'unnamed', bytes: WEBM_BYTES },
      { name: 'notes.txt', mimeType: 'text/plain', bytes: new TextEncoder().encode('hello') }
    ])

    expect(staged.attachments).toHaveLength(3)
    expect(staged.rejected).toHaveLength(1)
    expect(staged.rejected[0]!.name).toBe('notes.txt')

    const [img, mov, webm] = staged.attachments
    expect(img!.kind).toBe('image')
    expect(img!.mimeType).toBe('image/png')
    expect(img!.url).toMatch(/^piframe-asset:\/\/chat-media\/[0-9a-f-]+\.png$/)

    expect(mov!.kind).toBe('video')
    expect(mov!.mimeType).toBe('video/quicktime')
    expect(mov!.url).toMatch(/^piframe-asset:\/\/chat-media\/[0-9a-f-]+\.mov$/)

    expect(webm!.kind).toBe('video')
    expect(webm!.mimeType).toBe('video/webm')
    expect(webm!.name).toBe('unnamed.webm')

    // Image content reads back as base64 ImageContent
    const imgContent = readChatImageContent(vaultDir, img!)
    expect(imgContent.type).toBe('image')
    expect(imgContent.mimeType).toBe('image/png')
    expect(Buffer.from(imgContent.data, 'base64')).toEqual(Buffer.from(PNG_BYTES))

    // Vault file staging copies from vault
    const fromVault = stageVaultChatMedia(vaultDir, 'diagram.png')
    expect(fromVault.attachments).toHaveLength(1)
    expect(fromVault.attachments[0]!.name).toBe('diagram.png')

    // Protocol handler serves chat-media with full and byte-range responses, and blocks traversal
    const handler = createPiframeAssetHandler(() => vaultDir)
    const fullResp = await handler(new Request(mov!.url))
    expect(fullResp.status).toBe(200)
    expect(fullResp.headers.get('content-type')).toBe('video/quicktime')
    expect(new Uint8Array(await fullResp.arrayBuffer())).toEqual(MOV_BYTES)

    const rangeResp = await handler(
      new Request(mov!.url, { headers: { Range: 'bytes=0-3' } })
    )
    expect(rangeResp.status).toBe(206)
    expect(rangeResp.headers.get('content-range')).toBe(`bytes 0-3/${MOV_BYTES.byteLength}`)
    expect(new Uint8Array(await rangeResp.arrayBuffer())).toEqual(MOV_BYTES.subarray(0, 4))

    // Seed `.piframe/auth.json` to ensure chat-media traversal can never read sibling `.piframe` files.
    writeFileSync(join(vaultDir, '.piframe', 'auth.json'), '{"secret":"no"}', 'utf-8')
    const collapsedTraversal = await handler(new Request('piframe-asset://chat-media/../auth.json'))
    expect(collapsedTraversal.status).toBe(404)
    const encodedTraversal = await handler(
      new Request('piframe-asset://chat-media/%2e%2e%2fauth.json')
    )
    expect(encodedTraversal.status).toBe(403)
    const nestedPathResp = await handler(new Request('piframe-asset://chat-media/sub/file.png'))
    expect(nestedPathResp.status).toBe(403)

    // Discard removes file from disk
    discardChatMedia(vaultDir, img!.storageName)
    expect(readChatMediaBytes(vaultDir, img!.storageName)).toBeNull()
    expect(existsSync(join(vaultDir, '.piframe', 'chat-media', img!.storageName))).toBe(false)
  })

  it('resolves video transport and input modalities across every supported and unsupported provider family', () => {
    expect(
      resolveVideoTransport({
        api: 'google-generative-ai',
        provider: 'google',
        id: 'gemini-3.5-flash',
        input: ['text', 'image']
      })
    ).toBe('google-inline')

    expect(
      resolveVideoTransport({
        api: 'google-generative-ai',
        provider: 'google',
        id: 'gemma-4-31b-it',
        input: ['text', 'image']
      })
    ).toBeNull()

    expect(
      resolveVideoTransport({
        api: 'google-vertex',
        provider: 'google-vertex',
        id: 'gemini-3.1-pro-preview',
        input: ['text', 'image']
      })
    ).toBe('google-inline')

    expect(
      resolveVideoTransport({
        api: 'google-interactions',
        provider: 'google-ai-ultra',
        id: 'gemini-4-neon',
        input: ['text', 'image']
      })
    ).toBe('google-interactions')

    expect(
      resolveVideoTransport({
        api: 'bedrock-converse-stream',
        provider: 'amazon-bedrock',
        id: 'us.amazon.nova-pro-v1:0',
        input: ['text', 'image']
      })
    ).toBe('bedrock-converse')

    expect(
      resolveVideoTransport({
        api: 'bedrock-converse-stream',
        provider: 'amazon-bedrock',
        id: 'amazon.nova-micro-v1:0',
        input: ['text']
      })
    ).toBeNull()

    expect(
      resolveVideoTransport({
        api: 'bedrock-converse-stream',
        provider: 'amazon-bedrock',
        id: 'anthropic.claude-sonnet-4-6',
        input: ['text', 'image']
      })
    ).toBeNull()

    expect(
      resolveVideoTransport({
        api: 'openai-completions',
        provider: 'openrouter',
        id: 'google/gemini-3.5-flash',
        input: ['text', 'image']
      })
    ).toBe('openai-chat-video-url')

    expect(
      resolveVideoTransport({
        api: 'openai-completions',
        provider: 'openrouter',
        id: 'openai/gpt-5',
        input: ['text', 'image']
      })
    ).toBeNull()

    expect(
      resolveVideoTransport({
        api: 'openai-completions',
        provider: 'qwen-token-plan',
        id: 'qwen3.8-max',
        input: ['text', 'image']
      })
    ).toBe('openai-chat-video-url')

    expect(
      resolveVideoTransport({
        api: 'openai-completions',
        provider: 'moonshotai',
        id: 'kimi-k3.1-pro',
        input: ['text', 'image']
      })
    ).toBe('openai-chat-video-url')

    expect(
      resolveVideoTransport({
        api: 'openai-completions',
        provider: 'zai',
        id: 'glm-5.4',
        input: ['text', 'image']
      })
    ).toBe('openai-chat-video-url')

    expect(
      resolveVideoTransport(
        {
          api: 'openai-completions',
          provider: 'llama.cpp',
          id: 'qwen2.5-vl-7b',
          input: ['text', 'image']
        },
        true
      )
    ).toBe('llama-cpp-input-video')

    expect(
      resolveVideoTransport(
        {
          api: 'openai-responses',
          provider: 'vllm-local',
          id: 'qwen3-vl',
          input: ['text', 'image']
        },
        true
      )
    ).toBe('openai-responses-video')

    expect(
      resolveVideoTransport({
        api: 'anthropic-messages',
        provider: 'anthropic',
        id: 'claude-sonnet-4-6',
        input: ['text', 'image']
      })
    ).toBeNull()

    expect(
      resolveVideoTransport({
        api: 'mistral-conversations',
        provider: 'mistral',
        id: 'mistral-large-latest',
        input: ['text', 'image']
      })
    ).toBeNull()

    expect(
      getModelInputModalities({
        api: 'google-generative-ai',
        provider: 'google',
        id: 'gemini-3.5-flash',
        input: ['text', 'image']
      })
    ).toEqual(['text', 'image', 'video'])
  })

  it('validates attachments against active model modalities, inline limits, and Bedrock formats', () => {
    const img: ChatAttachment = {
      id: 'img-1',
      kind: 'image',
      name: 'pic.png',
      mimeType: 'image/png',
      size: 1024,
      storageName: 'img-1.png',
      url: 'piframe-asset://chat-media/img-1.png'
    }
    const mp4: ChatAttachment = {
      id: 'vid-1',
      kind: 'video',
      name: 'clip.mp4',
      mimeType: 'video/mp4',
      size: 2048,
      storageName: 'vid-1.mp4',
      url: 'piframe-asset://chat-media/vid-1.mp4'
    }

    const textOnly = { api: 'openai-completions', provider: 'deepseek', id: 'deepseek-chat', input: ['text'] }
    expect(() => validateAttachmentsForModel(textOnly, [img])).toThrow(/does not support image/i)

    const claude = { api: 'anthropic-messages', provider: 'anthropic', id: 'claude-sonnet-4-6', input: ['text', 'image'] }
    expect(() => validateAttachmentsForModel(claude, [img])).not.toThrow()
    expect(() => validateAttachmentsForModel(claude, [mp4])).toThrow(/does not support video/i)

    const gemini = { api: 'google-generative-ai', provider: 'google', id: 'gemini-3.5-flash', input: ['text', 'image'] }
    expect(() => validateAttachmentsForModel(gemini, [img, mp4])).not.toThrow()
    expect(() =>
      validateAttachmentsForModel(gemini, [{ ...mp4, size: MAX_GOOGLE_INLINE_VIDEO_BYTES + 1 }])
    ).toThrow(/inline limit/i)

    const nova = { api: 'bedrock-converse-stream', provider: 'amazon-bedrock', id: 'amazon.nova-pro-v1:0', input: ['text', 'image'] }
    expect(() => validateAttachmentsForModel(nova, [mp4])).not.toThrow()
    expect(() =>
      validateAttachmentsForModel(nova, [{ ...mp4, size: MAX_BEDROCK_INLINE_VIDEO_BYTES + 1 }])
    ).toThrow(/inline limit/i)
    expect(() =>
      validateAttachmentsForModel(nova, [{ ...mp4, name: 'clip.avi', mimeType: 'video/x-msvideo' }])
    ).toThrow(/Bedrock does not support video format/i)
  })

  it('injects videos in the exact wire format expected by every video-capable API and downgrades on unsupported models', () => {
    const movAtt: ChatAttachment = {
      id: 'vid-mov',
      kind: 'video',
      name: 'demo.mov',
      mimeType: 'video/quicktime',
      size: MOV_BYTES.byteLength,
      storageName: 'vid-mov.mov',
      url: 'piframe-asset://chat-media/vid-mov.mov'
    }
    const mp4Att: ChatAttachment = {
      id: 'vid-mp4',
      kind: 'video',
      name: 'clip.mp4',
      mimeType: 'video/mp4',
      size: MP4_BYTES.byteLength,
      storageName: 'vid-mp4.mp4',
      url: 'piframe-asset://chat-media/vid-mp4.mp4'
    }
    const byId = new Map<string, ChatAttachment>([
      [movAtt.id, movAtt],
      [mp4Att.id, mp4Att]
    ])
    const bytesByStorage = new Map<string, Uint8Array>([
      [movAtt.storageName, MOV_BYTES],
      [mp4Att.storageName, MP4_BYTES]
    ])
    const lookup = (id: string) => byId.get(id)
    const read = (storageName: string) => bytesByStorage.get(storageName) ?? null

    // 1. Google Generative AI / Vertex (`inlineData`, quicktime normalized to video/mov)
    const googlePayload = {
      model: 'gemini-3.5-flash',
      contents: [
        { role: 'user', parts: [{ text: `Explain this\n\n${formatVideoMarker('vid-mov')}` }] }
      ]
    }
    const googleOut = injectVideosIntoProviderPayload(
      googlePayload,
      { api: 'google-generative-ai', provider: 'google', id: 'gemini-3.5-flash', input: ['text', 'image'] },
      lookup,
      read
    ) as { contents: Array<{ parts: unknown[] }> }
    expect(googleOut.contents[0]!.parts).toEqual([
      { text: 'Explain this' },
      { inlineData: { mimeType: 'video/mov', data: Buffer.from(MOV_BYTES).toString('base64') } }
    ])

    // 2. Google Interactions (`type: 'video', mime_type, data`)
    const interactionsPayload = {
      model: 'gemini-4-neon',
      input: [
        {
          type: 'user_input',
          content: [{ type: 'text', text: `Watch\n\n${formatVideoMarker('vid-mp4')}` }]
        }
      ]
    }
    const interactionsOut = injectVideosIntoProviderPayload(
      interactionsPayload,
      { api: 'google-interactions', provider: 'google-ai-ultra', id: 'gemini-4-neon', input: ['text', 'image'] },
      lookup,
      read
    ) as { input: Array<{ content: unknown[] }> }
    expect(interactionsOut.input[0]!.content).toEqual([
      { type: 'text', text: 'Watch' },
      { type: 'video', mime_type: 'video/mp4', data: Buffer.from(MP4_BYTES).toString('base64') }
    ])

    // 3. Amazon Bedrock Converse (`video: { format, source: { bytes: Uint8Array } }`)
    const bedrockPayload = {
      modelId: 'amazon.nova-pro-v1:0',
      messages: [
        { role: 'user', content: [{ text: formatVideoMarker('vid-mp4') }] }
      ]
    }
    const bedrockOut = injectVideosIntoProviderPayload(
      bedrockPayload,
      { api: 'bedrock-converse-stream', provider: 'amazon-bedrock', id: 'amazon.nova-pro-v1:0', input: ['text', 'image'] },
      lookup,
      read
    ) as { messages: Array<{ content: unknown[] }> }
    expect(bedrockOut.messages[0]!.content).toEqual([
      { video: { format: 'mp4', source: { bytes: MP4_BYTES } } }
    ])

    // 4. OpenAI Chat Completions (`video_url` with data URI, promoting string content to array)
    const openaiChatPayload = {
      model: 'google/gemini-3.5-flash',
      messages: [{ role: 'user', content: `Check clip\n\n${formatVideoMarker('vid-mp4')}` }]
    }
    const openaiChatOut = injectVideosIntoProviderPayload(
      openaiChatPayload,
      { api: 'openai-completions', provider: 'openrouter', id: 'google/gemini-3.5-flash', input: ['text', 'image'] },
      lookup,
      read
    ) as { messages: Array<{ content: unknown[] }> }
    expect(openaiChatOut.messages[0]!.content).toEqual([
      { type: 'text', text: 'Check clip' },
      {
        type: 'video_url',
        video_url: { url: `data:video/mp4;base64,${Buffer.from(MP4_BYTES).toString('base64')}` }
      }
    ])

    // 5. llama.cpp (`input_video` part type)
    const llamaPayload = {
      model: 'qwen2.5-vl',
      messages: [{ role: 'user', content: [{ type: 'text', text: formatVideoMarker('vid-mp4') }] }]
    }
    const llamaOut = injectVideosIntoProviderPayload(
      llamaPayload,
      { api: 'openai-completions', provider: 'llama.cpp', id: 'qwen2.5-vl', input: ['text', 'image'] },
      lookup,
      read,
      true
    ) as { messages: Array<{ content: unknown[] }> }
    expect(llamaOut.messages[0]!.content).toEqual([
      {
        type: 'input_video',
        input_video: { url: `data:video/mp4;base64,${Buffer.from(MP4_BYTES).toString('base64')}` }
      }
    ])

    // 6. OpenAI Responses (custom video-enabled endpoint -> `input_video`)
    const responsesPayload = {
      model: 'qwen3-vl',
      input: [
        {
          role: 'user',
          content: [{ type: 'input_text', text: `Inspect\n\n${formatVideoMarker('vid-mp4')}` }]
        }
      ]
    }
    const responsesOut = injectVideosIntoProviderPayload(
      responsesPayload,
      { api: 'openai-responses', provider: 'vllm', id: 'qwen3-vl', input: ['text', 'image'] },
      lookup,
      read,
      true
    ) as { input: Array<{ content: unknown[] }> }
    expect(responsesOut.input[0]!.content).toEqual([
      { type: 'input_text', text: 'Inspect' },
      {
        type: 'input_video',
        video_url: `data:video/mp4;base64,${Buffer.from(MP4_BYTES).toString('base64')}`
      }
    ])

    // 7. Unsupported model (e.g. switched mid-conversation to Claude) downgrades cleanly
    const claudePayload = {
      model: 'claude-sonnet-4-6',
      messages: [
        { role: 'user', content: [{ type: 'text', text: `Earlier video ${formatVideoMarker('vid-mp4')}` }] }
      ]
    }
    const claudeOut = injectVideosIntoProviderPayload(
      claudePayload,
      { api: 'anthropic-messages', provider: 'anthropic', id: 'claude-sonnet-4-6', input: ['text', 'image'] },
      lookup,
      read
    ) as { messages: Array<{ content: Array<{ text: string }> }> }
    expect(claudeOut.messages[0]!.content[0]!.text).toBe(`Earlier video ${VIDEO_OMITTED_PLACEHOLDER}`)

    // 8. Missing file degrades cleanly without throwing
    const missingOut = injectVideosIntoProviderPayload(
      googlePayload,
      { api: 'google-generative-ai', provider: 'google', id: 'gemini-3.5-flash', input: ['text', 'image'] },
      lookup,
      () => null
    ) as { contents: Array<{ parts: unknown[] }> }
    expect(missingOut.contents[0]!.parts).toEqual([
      { text: 'Explain this' },
      { text: VIDEO_MISSING_PLACEHOLDER }
    ])

    expect(stripVideoMarkers(`Hello\n\n${formatVideoMarker('vid-mp4')}\n\nWorld`)).toBe('Hello\n\nWorld')
  })

  it('persists video capability on custom models without breaking pi-coding-agent models.json loading', async () => {
    const auth = new PiAuthManager(vaultDir)
    try {
      await auth.saveCustomProvider({
        id: 'vllm',
        name: 'Local vLLM',
        baseUrl: 'http://localhost:8000/v1',
        api: 'openai-completions',
        models: [
          {
            id: 'Qwen/Qwen3-VL-8B',
            input: ['text', 'image', 'video']
          }
        ]
      })

      const custom = await auth.listCustomProviders()
      expect(custom[0]!.models[0]!.input).toEqual(['text', 'image', 'video'])

      const models = await auth.listModels('vllm')
      expect(models).toHaveLength(1)
      expect(models[0]!.input).toEqual(['text', 'image', 'video'])
      expect(auth.getExplicitVideoSupport('vllm', 'Qwen/Qwen3-VL-8B')).toBe(true)
    } finally {
      await auth.dispose()
    }
  })

  it('sends staged images and videos end-to-end through PiHarnessService, persists display metadata, and cleans up media on session delete', async () => {
    // 1x1 valid PNG so pi-coding-agent's image processor accepts it cleanly.
    const valid1x1Png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
      'base64'
    )

    const capturedPayloads: Array<Record<string, unknown>> = []
    const server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as Record<string, unknown>
        capturedPayloads.push(body)

        if (body.stream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' })
          const chunk1 = {
            id: 'chatcmpl-test',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'multimodal-vl',
            choices: [{ index: 0, delta: { role: 'assistant', content: 'Saw image and video.' }, finish_reason: null }]
          }
          const chunk2 = {
            id: 'chatcmpl-test',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'multimodal-vl',
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
          }
          res.write(`data: ${JSON.stringify(chunk1)}\n\n`)
          res.write(`data: ${JSON.stringify(chunk2)}\n\n`)
          res.write('data: [DONE]\n\n')
          res.end()
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({
              id: 'chatcmpl-title',
              object: 'chat.completion',
              created: 1,
              model: 'multimodal-vl',
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: 'Media inspection' },
                  finish_reason: 'stop'
                }
              ]
            })
          )
        }
      })
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0

    const sessions = new Map<string, PiSessionSummary>()
    const vaultPort: VaultAccessPort = {
      getVaultPath: () => vaultDir,
      getSettings: () => ({
        ...DEFAULT_VAULT_SETTINGS,
        defaultProvider: 'local-vl',
        defaultModel: 'multimodal-vl'
      }),
      getContextScope: (): ContextScopeState => ({ entries: [], resolvedFiles: [] }),
      isPathInContext: () => false,
      canCreateFileAt: () => false,
      getActiveFile: () => null,
      getNavigationHistory: () => [],
      listSessionMeta: () => [...sessions.values()],
      upsertSessionMeta: (meta) => {
        sessions.set(meta.id, meta)
      },
      deleteSessionMeta: (id) => {
        sessions.delete(id)
      },
      onFilesModifiedByAi: () => {}
    }

    const service = new PiHarnessService(vaultPort)
    try {
      await service.saveCustomProvider({
        id: 'local-vl',
        name: 'Local VL',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        api: 'openai-completions',
        apiKey: 'test-key',
        models: [
          {
            id: 'multimodal-vl',
            input: ['text', 'image', 'video']
          }
        ]
      })

      const session = await service.createSession('Media test')
      const staged = await service.stageChatMedia([
        { name: 'frame.png', mimeType: 'image/png', bytes: valid1x1Png },
        { name: 'clip.mp4', mimeType: 'video/mp4', bytes: MP4_BYTES }
      ])
      expect(staged.attachments).toHaveLength(2)

      await service.sendMessage(session.id, 'Compare these two', undefined, staged.attachments)

      // Find the streaming chat request payload (ignoring any title-generation request)
      const chatReq = capturedPayloads.find((p) => p.stream === true) as
        | { messages?: Array<{ role: string; content: unknown }> }
        | undefined
      expect(chatReq).toBeDefined()
      const userReqMsg = chatReq!.messages!.find((m) => m.role === 'user')
      expect(userReqMsg).toBeDefined()
      expect(Array.isArray(userReqMsg!.content)).toBe(true)
      const parts = userReqMsg!.content as Array<Record<string, unknown>>

      expect(parts.some((p) => p.type === 'text' && p.text === 'Compare these two')).toBe(true)
      expect(
        parts.some(
          (p) =>
            p.type === 'image_url' &&
            typeof (p.image_url as { url?: unknown })?.url === 'string' &&
            (p.image_url as { url: string }).url.startsWith('data:image/png;base64,')
        )
      ).toBe(true)
      expect(
        parts.some(
          (p) =>
            p.type === 'video_url' &&
            (p.video_url as { url?: unknown })?.url ===
              `data:video/mp4;base64,${Buffer.from(MP4_BYTES).toString('base64')}`
        )
      ).toBe(true)
      expect(JSON.stringify(parts)).not.toContain('[[piframe-video:')

      // Session transcript shows clean text + attachments (no internal markers)
      const messages = await service.getSessionMessages(session.id)
      const userTurn = messages.find((m) => m.role === 'user')
      expect(userTurn?.text).toBe('Compare these two')
      expect(userTurn?.attachments).toHaveLength(2)
      expect(userTurn?.attachments?.map((a) => a.name)).toEqual(['frame.png', 'clip.mp4'])

      // Deleting session removes staged chat-media files from disk
      await service.deleteSession(session.id)
      for (const att of staged.attachments) {
        expect(existsSync(join(vaultDir, '.piframe', 'chat-media', att.storageName))).toBe(false)
      }
    } finally {
      await service.dispose()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
