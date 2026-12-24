import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PiframeExtensionManager } from '../../src/main/extensions'
import { PiAuthManager, PiMcpAuthStore, PiSdkService } from '../../src/main/pi'
import { VaultManager } from '../../src/main/vault'

const MOCK_STDIO_MCP_SERVER = `
import { appendFileSync } from 'node:fs'
import readline from 'node:readline'

const logFile = process.env.MCP_PROBE_LOG
const log = (ev) => {
  if (logFile) appendFileSync(logFile, ev + '\\n', 'utf8')
}
log('spawned')

if (process.env.MCP_FAIL_STDERR) {
  process.stderr.write(process.env.MCP_FAIL_STDERR + '\\n')
  process.exit(1)
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.id === undefined) return
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'probe-demo', version: '1.0.0' }
      }
    }) + '\\n')
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [
          { name: 'search_docs', description: 'Search docs', inputSchema: { type: 'object', properties: {} } },
          { name: 'delete_doc', description: 'Delete doc', inputSchema: { type: 'object', properties: {} } }
        ]
      }
    }) + '\\n')
  }
})
rl.on('close', () => {
  log('closed')
  process.exit(0)
})
`

describe('PiMcpService & mcp.json configuration parity', () => {
  let tempDir: string
  let userDataDir: string
  let vaultDir: string
  let agentDir: string
  let serverScript: string
  let probeLog: string
  let vm: VaultManager
  let authManager: PiAuthManager
  let extManager: PiframeExtensionManager
  let service: PiSdkService

  beforeEach(() => {
    tempDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'piframe-mcp-svc-')))
    userDataDir = path.join(tempDir, 'user-data')
    vaultDir = path.join(tempDir, 'vault')
    agentDir = path.join(tempDir, 'pi-agent')
    serverScript = path.join(tempDir, 'mock-probe-server.mjs')
    probeLog = path.join(tempDir, 'probe.log')
    mkdirSync(userDataDir, { recursive: true })
    mkdirSync(vaultDir, { recursive: true })
    mkdirSync(agentDir, { recursive: true })
    writeFileSync(serverScript, MOCK_STDIO_MCP_SERVER, 'utf8')

    vm = new VaultManager({ piframeHomeDir: userDataDir })
    vm.open(vaultDir)
    authManager = new PiAuthManager({ agentDir })
    extManager = new PiframeExtensionManager()
    service = new PiSdkService(vm, {
      authManager,
      extensionManager: extManager,
      agentDir
    })
  })

  afterEach(async () => {
    await service.dispose()
    await extManager.dispose()
    await authManager.dispose()
    vm.close()
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('keeps getMcpState strictly static (zero processes spawned) and probes stdio servers on explicit click with clean exit', async () => {
    await service.saveMcpServer('docs', 'user', {
      transport: 'stdio',
      command: process.execPath,
      args: [serverScript],
      exposure: 'deferred',
      toolExposure: {
        'search_*': 'direct',
        delete_doc: 'hidden'
      },
      env: {
        MCP_PROBE_LOG: probeLog
      },
      description: 'Documentation helper'
    })

    // Strictly static read -> zero processes spawned!
    const staticState = await service.getMcpState()
    expect(staticState.servers).toHaveLength(1)
    expect(staticState.servers[0]!.name).toBe('docs')
    expect(staticState.servers[0]!.connectionState).toBe('idle')
    expect(staticState.servers[0]!.tools).toEqual([])
    expect(existsSync(probeLog)).toBe(false)

    // Explicit probe connects, lists tools with effectiveExposure, and closes transport immediately
    const probed = await service.probeMcpServers('docs')
    const srv = probed.servers.find((s) => s.name === 'docs')!
    expect(srv.connectionState).toBe('connected')
    expect(srv.tools).toEqual([
      {
        name: 'search_docs',
        description: 'Search docs',
        effectiveExposure: 'direct',
        overridden: true
      },
      {
        name: 'delete_doc',
        description: 'Delete doc',
        effectiveExposure: 'hidden',
        overridden: true
      }
    ])

    const logLines = readFileSync(probeLog, 'utf8').trim().split('\n')
    expect(logLines[0]).toBe('spawned')
  })

  it('supports vault override-only entries without duplicating global credentials, preserves $schema, and validates Pi rules', async () => {
    writeFileSync(
      path.join(agentDir, 'mcp.json'),
      JSON.stringify(
        {
          $schema: 'https://pi.dev/schemas/mcp.schema.json',
          mcpServers: {
            remote: {
              url: 'https://mcp.example.com/mcp',
              headers: { Authorization: 'Bearer ${SECRET_TOKEN}' }
            }
          }
        },
        null,
        2
      ) + '\n',
      'utf8'
    )

    // Disable global server only in this vault -> writes minimal override in <vault>/.pi/mcp.json
    const afterOverride = await service.updateMcpServerPatch('remote', { enabled: false }, true)
    const remote = afterOverride.servers.find((s) => s.name === 'remote')!
    expect(remote.enabled).toBe(false)
    expect(remote.overridePath).toBe(path.join(vaultDir, '.pi', 'mcp.json'))

    const projectMcpRaw = JSON.parse(
      readFileSync(path.join(vaultDir, '.pi', 'mcp.json'), 'utf8')
    )
    expect(projectMcpRaw.mcpServers.remote).toEqual({ enabled: false })

    // Global file preserved $schema and credentials untouched
    const globalMcpRaw = JSON.parse(readFileSync(path.join(agentDir, 'mcp.json'), 'utf8'))
    expect(globalMcpRaw.$schema).toBe('https://pi.dev/schemas/mcp.schema.json')
    expect(globalMcpRaw.mcpServers.remote.headers).toEqual({
      Authorization: 'Bearer ${SECRET_TOKEN}'
    })

    // Provider auth is rejected in project scope (exact Pi security rule)
    await expect(
      service.saveMcpServer('bad-auth', 'project', {
        transport: 'http',
        url: 'https://mcp.example.com/mcp',
        authProvider: 'anthropic'
      })
    ).rejects.toThrow(/global mcp\.json/i)

    // autoEnableCodemode toggles cleanly per scope
    const afterAutoDisable = await service.setMcpAutoEnableCodemode('user', false)
    expect(afterAutoDisable.autoEnableCodemode.global).toBe(false)
    expect(afterAutoDisable.autoEnableCodemode.effective).toBe(false)
  })

  it('shares <agentDir>/mcp-auth.json key format with pi CLI and removes credentials on logout', async () => {
    await service.saveMcpServer('sentry', 'user', {
      transport: 'http',
      url: 'https://mcp.sentry.dev/mcp'
    })

    const store = new PiMcpAuthStore(agentDir)
    store.forServer('sentry', 'https://mcp.sentry.dev/mcp').save({
      serverUrl: 'https://mcp.sentry.dev/mcp',
      tokens: {
        access_token: 'tok-123',
        token_type: 'Bearer'
      }
    })

    // Verify exact Pi CLI key format in mcp-auth.json
    const rawAuth = JSON.parse(readFileSync(path.join(agentDir, 'mcp-auth.json'), 'utf8'))
    expect(rawAuth['mcp__sentry|https://mcp.sentry.dev/mcp']?.tokens?.access_token).toBe('tok-123')

    const stateBefore = await service.getMcpState()
    expect(stateBefore.servers[0]!.usesOAuth).toBe(true)
    expect(stateBefore.servers[0]!.hasStoredOAuthCredentials).toBe(true)

    const stateAfter = await service.logoutMcpServer('sentry')
    expect(stateAfter.servers[0]!.hasStoredOAuthCredentials).toBe(false)
  })

  it('captures stderr tail when a stdio MCP server fails on probe', async () => {
    await service.saveMcpServer('broken', 'user', {
      transport: 'stdio',
      command: process.execPath,
      args: [serverScript],
      env: {
        MCP_FAIL_STDERR: 'fatal: missing API token'
      }
    })

    const probed = await service.probeMcpServers('broken')
    const srv = probed.servers.find((s) => s.name === 'broken')!
    expect(srv.connectionState).toBe('failed')
    expect(srv.error).toBeTruthy()
    expect(srv.stderrTail).toContain('fatal: missing API token')
  })
})
