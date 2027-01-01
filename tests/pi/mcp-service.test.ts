import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PiframeExtensionManager } from '../../src/main/extensions'
import { PiAuthManager, PiMcpAuthStore, PiMcpService, PiSdkService } from '../../src/main/pi'
import { ProjectManager } from '../../src/main/project'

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
  } else if (msg.method === 'tools/call') {
    const params = msg.params ?? {}
    if (params.name === 'fail_tool') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          content: [{ type: 'text', text: 'tool failed intentionally' }],
          isError: true
        }
      }) + '\\n')
    } else {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ echoed: params.arguments }) }]
        }
      }) + '\\n')
    }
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
  let projectDir: string
  let agentDir: string
  let serverScript: string
  let probeLog: string
  let vm: ProjectManager
  let authManager: PiAuthManager
  let extManager: PiframeExtensionManager
  let service: PiSdkService

  beforeEach(() => {
    tempDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'piframe-mcp-svc-')))
    userDataDir = path.join(tempDir, 'user-data')
    projectDir = path.join(tempDir, 'project')
    agentDir = path.join(tempDir, 'pi-agent')
    serverScript = path.join(tempDir, 'mock-probe-server.mjs')
    probeLog = path.join(tempDir, 'probe.log')
    mkdirSync(userDataDir, { recursive: true })
    mkdirSync(projectDir, { recursive: true })
    mkdirSync(agentDir, { recursive: true })
    writeFileSync(serverScript, MOCK_STDIO_MCP_SERVER, 'utf8')

    vm = new ProjectManager({ piframeHomeDir: userDataDir })
    vm.open(projectDir)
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

  it('supports project override-only entries without duplicating global credentials, preserves $schema, and validates Pi rules', async () => {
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

    // Disable global server only in this project -> writes minimal override in <project>/.pi/mcp.json
    const afterOverride = await service.updateMcpServerPatch('remote', { enabled: false }, true)
    const remote = afterOverride.servers.find((s) => s.name === 'remote')!
    expect(remote.enabled).toBe(false)
    expect(remote.overridePath).toBe(path.join(projectDir, '.pi', 'mcp.json'))

    const projectMcpRaw = JSON.parse(
      readFileSync(path.join(projectDir, '.pi', 'mcp.json'), 'utf8')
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

  it('lists configured servers statically without spawning stdio processes', async () => {
    await service.saveMcpServer('docs', 'user', {
      transport: 'stdio',
      command: process.execPath,
      args: [serverScript],
      env: { MCP_PROBE_LOG: probeLog },
      description: 'Documentation helper'
    })
    await service.saveMcpServer('off', 'user', {
      transport: 'stdio',
      command: process.execPath,
      args: [serverScript],
      enabled: false,
      env: { MCP_PROBE_LOG: probeLog }
    })

    const mcpSvc = new PiMcpService({ agentDir, authManager })
    try {
      const configured = mcpSvc.listConfiguredServers({
        projectPath: projectDir,
        projectTrusted: true
      })
      expect(configured).toEqual([
        {
          name: 'docs',
          scope: 'global',
          enabled: true,
          transport: 'stdio',
          usesOAuth: false,
          hasStoredOAuthCredentials: false,
          description: 'Documentation helper'
        },
        {
          name: 'off',
          scope: 'global',
          enabled: false,
          transport: 'stdio',
          usesOAuth: false,
          hasStoredOAuthCredentials: false
        }
      ])
      expect(existsSync(probeLog)).toBe(false)
    } finally {
      await mcpSvc.dispose()
    }
  })

  it('reuses a pooled stdio client across calls and closes on idle TTL and dispose()', async () => {
    await service.saveMcpServer('docs', 'user', {
      transport: 'stdio',
      command: process.execPath,
      args: [serverScript],
      env: { MCP_PROBE_LOG: probeLog }
    })

    const mcpSvc = new PiMcpService({
      agentDir,
      authManager,
      runtimePoolIdleMs: 120
    })
    const ctx = { projectPath: projectDir, projectTrusted: true }
    try {
      const tools = await mcpSvc.listToolsForServer(ctx, 'docs')
      expect(tools).toHaveLength(2)
      expect(tools[0]!.inputSchema).toEqual({ type: 'object', properties: {} })

      const [callA, callB] = await Promise.all([
        mcpSvc.callToolOnServer(ctx, 'docs', 'search_docs', { q: 'alpha' }),
        mcpSvc.callToolOnServer(ctx, 'docs', 'search_docs', { q: 'beta' })
      ])
      expect(callA.isError).toBeUndefined()
      expect(callA.content).toEqual([
        { type: 'text', text: JSON.stringify({ echoed: { q: 'alpha' } }) }
      ])
      expect(callB.content).toEqual([
        { type: 'text', text: JSON.stringify({ echoed: { q: 'beta' } }) }
      ])

      const errorResult = await mcpSvc.callToolOnServer(ctx, 'docs', 'fail_tool', {})
      expect(errorResult.isError).toBe(true)
      expect(errorResult.content).toEqual([
        { type: 'text', text: 'tool failed intentionally' }
      ])

      const spawnedBeforeIdle = readFileSync(probeLog, 'utf8')
        .trim()
        .split('\n')
        .filter((line) => line === 'spawned')
      expect(spawnedBeforeIdle).toHaveLength(1)

      // Wait for idle TTL to close the pooled subprocess
      const waitForClosedCount = async (expected: number): Promise<void> => {
        const deadline = Date.now() + 2000
        while (Date.now() < deadline) {
          const lines = readFileSync(probeLog, 'utf8').trim().split('\n')
          const closed = lines.filter((line) => line === 'closed').length
          if (closed >= expected) return
          await new Promise((resolve) => setTimeout(resolve, 25))
        }
        throw new Error(`Timed out waiting for ${expected} closed events`)
      }
      await waitForClosedCount(1)

      // Next call spawns a fresh process, and dispose() closes it promptly
      await mcpSvc.callToolOnServer(ctx, 'docs', 'search_docs', { q: 'gamma' })
      const spawnedAfterIdle = readFileSync(probeLog, 'utf8')
        .trim()
        .split('\n')
        .filter((line) => line === 'spawned')
      expect(spawnedAfterIdle).toHaveLength(2)

      await mcpSvc.dispose()
      await waitForClosedCount(2)
    } finally {
      await mcpSvc.dispose()
    }
  })

  it('throws typed McpExtensionError codes for missing and disabled servers', async () => {
    await service.saveMcpServer('off', 'user', {
      transport: 'stdio',
      command: process.execPath,
      args: [serverScript],
      enabled: false,
      env: { MCP_PROBE_LOG: probeLog }
    })

    const mcpSvc = new PiMcpService({ agentDir, authManager })
    const ctx = { projectPath: projectDir, projectTrusted: true }
    try {
      await expect(mcpSvc.callToolOnServer(ctx, 'missing', 'search_docs')).rejects.toMatchObject({
        code: 'MCP_SERVER_NOT_FOUND'
      })
      await expect(mcpSvc.callToolOnServer(ctx, 'off', 'search_docs')).rejects.toMatchObject({
        code: 'MCP_SERVER_DISABLED'
      })
      await expect(mcpSvc.listToolsForServer(ctx, 'missing')).rejects.toMatchObject({
        code: 'MCP_SERVER_NOT_FOUND'
      })
      await expect(mcpSvc.listToolsForServer(ctx, 'off')).rejects.toMatchObject({
        code: 'MCP_SERVER_DISABLED'
      })
      expect(existsSync(probeLog)).toBe(false)
    } finally {
      await mcpSvc.dispose()
    }
  })

  it('serializes refresh locks with Pi lockfile names, reclaims stale locks, and writes mcp-auth.json atomically at 0o600', async () => {
    const store = new PiMcpAuthStore(agentDir)
    const serverName = 'calendar'
    const serverUrl = 'https://mcp.calendar.example.com/mcp'
    const key = `mcp__${serverName}|${serverUrl}`
    const hash = createHash('sha256').update(key).digest('hex').slice(0, 16)
    const expectedLockPath = path.join(agentDir, `mcp-auth-refresh-${hash}.lock`)

    const events: string[] = []
    const serverStore = store.forServer(serverName, serverUrl)

    await Promise.all([
      serverStore.withRefreshLock(async () => {
        expect(existsSync(expectedLockPath)).toBe(true)
        events.push('c1:start')
        await new Promise((resolve) => setTimeout(resolve, 60))
        events.push('c1:end')
      }),
      new Promise<void>((resolve) => setTimeout(resolve, 10)).then(() =>
        serverStore.withRefreshLock(async () => {
          expect(existsSync(expectedLockPath)).toBe(true)
          events.push('c2:start')
          events.push('c2:end')
        })
      )
    ])

    expect(events).toEqual(['c1:start', 'c1:end', 'c2:start', 'c2:end'])
    expect(existsSync(expectedLockPath)).toBe(false)

    // Stale lock (>20s old) is reclaimed cleanly
    mkdirSync(expectedLockPath)
    const staleDate = new Date(Date.now() - 25_000)
    utimesSync(expectedLockPath, staleDate, staleDate)

    let reclaimed = false
    await serverStore.withRefreshLock(async () => {
      reclaimed = true
      expect(existsSync(expectedLockPath)).toBe(true)
    })
    expect(reclaimed).toBe(true)
    expect(existsSync(expectedLockPath)).toBe(false)

    // Concurrent saves preserve both server entries, write atomically with 0o600, and leave no .tmp files
    const storeA = store.forServer('alpha', 'https://a.example.com/mcp')
    const storeB = store.forServer('beta', 'https://b.example.com/mcp')
    await Promise.all([
      Promise.resolve().then(() =>
        storeA.save({
          serverUrl: 'https://a.example.com/mcp',
          tokens: { access_token: 'tok-a', token_type: 'Bearer' }
        })
      ),
      Promise.resolve().then(() =>
        storeB.save({
          serverUrl: 'https://b.example.com/mcp',
          tokens: { access_token: 'tok-b', token_type: 'Bearer' }
        })
      )
    ])

    const authFile = path.join(agentDir, 'mcp-auth.json')
    const rawAuth = JSON.parse(readFileSync(authFile, 'utf8'))
    expect(rawAuth['mcp__alpha|https://a.example.com/mcp']?.tokens?.access_token).toBe('tok-a')
    expect(rawAuth['mcp__beta|https://b.example.com/mcp']?.tokens?.access_token).toBe('tok-b')
    expect(statSync(authFile).mode & 0o777).toBe(0o600)
    expect(readdirSync(agentDir).filter((name) => name.endsWith('.tmp'))).toEqual([])
    expect(existsSync(`${authFile}.lock`)).toBe(false)
  })

  it('does not delete a replaced lock directory on stale-owner release and keeps concurrent stale takeover exclusive', async () => {
    const store = new PiMcpAuthStore(agentDir)
    const serverName = 'calendar'
    const serverUrl = 'https://mcp.calendar.example.com/mcp'
    const key = `mcp__${serverName}|${serverUrl}`
    const hash = createHash('sha256').update(key).digest('hex').slice(0, 16)
    const expectedLockPath = path.join(agentDir, `mcp-auth-refresh-${hash}.lock`)
    const heldOldLockPath = path.join(tempDir, 'old-lock-holder')
    const serverStore = store.forServer(serverName, serverUrl)

    // Simulate another process replacing a stalled holder's lock directory with a distinct inode.
    let replacementIno = 0n
    await serverStore.withRefreshLock(async () => {
      const originalIno = statSync(expectedLockPath, { bigint: true }).ino
      renameSync(expectedLockPath, heldOldLockPath)
      mkdirSync(expectedLockPath)
      replacementIno = statSync(expectedLockPath, { bigint: true }).ino
      expect(replacementIno).not.toBe(originalIno)
    })

    // Original owner's release() must leave the new owner's lock intact.
    expect(existsSync(expectedLockPath)).toBe(true)
    expect(statSync(expectedLockPath, { bigint: true }).ino).toBe(replacementIno)
    rmdirSync(expectedLockPath)
    rmdirSync(heldOldLockPath)

    // Concurrent stale-lock takeover: 4 contenders observe the same stale lock simultaneously.
    mkdirSync(expectedLockPath)
    const staleDate = new Date(Date.now() - 25_000)
    utimesSync(expectedLockPath, staleDate, staleDate)

    let active = 0
    let maxActive = 0
    await Promise.all(
      [1, 2, 3, 4].map(() =>
        serverStore.withRefreshLock(async () => {
          const myIno = statSync(expectedLockPath, { bigint: true }).ino
          active += 1
          maxActive = Math.max(maxActive, active)
          await new Promise((resolve) => setTimeout(resolve, 25))
          expect(existsSync(expectedLockPath)).toBe(true)
          expect(statSync(expectedLockPath, { bigint: true }).ino).toBe(myIno)
          active -= 1
        })
      )
    )

    expect(maxActive).toBe(1)
    expect(existsSync(expectedLockPath)).toBe(false)
    expect(existsSync(`${expectedLockPath}.reclaim`)).toBe(false)
  })
})
