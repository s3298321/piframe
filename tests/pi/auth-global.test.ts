import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PiAuthManager } from '../../src/main/pi'

describe('pi/auth (global ~/.pi/agent/ ModelRuntime)', () => {
  let tempDir: string
  let agentDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-auth-'))
    agentDir = path.join(tempDir, 'pi-agent')
    mkdirSync(agentDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('persists API keys in standard <agentDir>/auth.json and supports logout', async () => {
    const auth = new PiAuthManager({ agentDir })
    try {
      const providers = await auth.listProviders()
      expect(providers.length).toBeGreaterThan(0)
      const anthropic = providers.find((p) => p.id === 'anthropic')
      expect(anthropic).toBeDefined()

      const saved = await auth.setApiKey('anthropic', 'sk-ant-test-key-123')
      expect(saved.configured).toBe(true)
      expect(saved.authSource).toBe('stored')
      expect(existsSync(path.join(agentDir, 'auth.json'))).toBe(true)

      const rawAuth = JSON.parse(readFileSync(path.join(agentDir, 'auth.json'), 'utf8')) as Record<
        string,
        unknown
      >
      expect(rawAuth.anthropic).toBeDefined()

      const loggedOut = await auth.logoutProvider('anthropic')
      expect(loggedOut.authSource).not.toBe('stored')
    } finally {
      await auth.dispose()
    }
  })

  it('saves and deletes custom endpoints in standard <agentDir>/models.json and discovers models', async () => {
    const mockFetch = (async () =>
      new Response(JSON.stringify({ data: [{ id: 'local-coder-7b', name: 'Local Coder 7B' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })) as unknown as typeof fetch

    const auth = new PiAuthManager({ agentDir, fetchImpl: mockFetch })
    try {
      const discovered = await auth.discoverEndpointModels(
        'http://127.0.0.1:11434/v1',
        'openai-completions'
      )
      expect(discovered).toEqual([{ id: 'local-coder-7b', name: 'Local Coder 7B' }])

      await auth.saveCustomProvider({
        id: 'ollama',
        baseUrl: 'http://127.0.0.1:11434/v1',
        api: 'openai-completions',
        models: [{ id: 'local-coder-7b', name: 'Local Coder 7B' }]
      })

      expect(existsSync(path.join(agentDir, 'models.json'))).toBe(true)
      const list = await auth.listCustomProviders()
      expect(list).toHaveLength(1)
      expect(list[0]?.id).toBe('ollama')

      const models = await auth.listModels('ollama')
      expect(models.some((m) => m.id === 'local-coder-7b')).toBe(true)

      await auth.deleteCustomProvider('ollama')
      expect(await auth.listCustomProviders()).toEqual([])
    } finally {
      await auth.dispose()
    }
  })
})
