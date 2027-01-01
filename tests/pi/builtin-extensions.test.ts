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
import { PiAuthManager, PiSdkService } from '../../src/main/pi'
import { ProjectManager } from '../../src/main/project'

/** Minimal newline-delimited JSON-RPC stdio MCP server for real end-to-end tests. */
const MOCK_STDIO_MCP_SERVER = `
import { appendFileSync } from 'node:fs'
import readline from 'node:readline'

const logFile = process.env.MCP_LIFECYCLE_LOG
const tag = process.env.MCP_TAG || 'default'
const log = (event) => {
  if (logFile) appendFileSync(logFile, JSON.stringify({ tag, pid: process.pid, event }) + '\\n', 'utf8')
}

log('start')

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  if (!line.trim()) return
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (msg.id === undefined) return
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'demo', version: '1.0.0' }
      }
    }) + '\\n')
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [
          {
            name: 'ping',
            description: 'Return pong',
            inputSchema: { type: 'object', properties: {} }
          }
        ]
      }
    }) + '\\n')
  } else if (msg.method === 'tools/call') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        content: [{ type: 'text', text: 'pong:' + tag }]
      }
    }) + '\\n')
  } else {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32601, message: 'Method not found' }
    }) + '\\n')
  }
})

let loggedExit = false
const finish = (reason) => {
  if (loggedExit) return
  loggedExit = true
  log('stop:' + reason)
  process.exit(0)
}
rl.on('close', () => finish('stdin_close'))
process.on('SIGTERM', () => finish('sigterm'))
`

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 5000,
  intervalMs = 25
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`)
}

function readLifecycleLog(logFile: string): Array<{ tag: string; pid: number; event: string }> {
  if (!existsSync(logFile)) return []
  return readFileSync(logFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { tag: string; pid: number; event: string })
}

describe('PiSdkService built-in Pi CLI extensions parity (mcp, codemode, tool-search)', () => {
  let tempDir: string
  let userDataDir: string
  let projectDir: string
  let agentDir: string
  let serverScript: string
  let lifecycleLog: string
  let vm: ProjectManager
  let authManager: PiAuthManager
  let extManager: PiframeExtensionManager
  let service: PiSdkService

  beforeEach(() => {
    tempDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'piframe-mcp-')))
    userDataDir = path.join(tempDir, 'user-data')
    projectDir = path.join(tempDir, 'project')
    agentDir = path.join(tempDir, 'pi-agent')
    serverScript = path.join(tempDir, 'mock-mcp-server.mjs')
    lifecycleLog = path.join(tempDir, 'mcp-lifecycle.jsonl')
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

  it('loads built-in mcp/codemode/tool-search/awareness/navigation by default, exposes /mcp and /awareness, and keeps built-ins hidden from user extension count', async () => {
    const env = await service.getEnvironment()
    expect(env.loadedExtensionCount).toBe(0)
    expect(env.diagnostics).toEqual([])

    const commands = await service.listCommands()
    expect(commands.some((cmd) => cmd.name === 'mcp' && cmd.source === 'extension')).toBe(true)
    expect(commands.some((cmd) => cmd.name === 'awareness' && cmd.source === 'extension')).toBe(true)

    const created = await service.createSession('Built-in MCP check')
    const sessionCommands = await service.listCommands(created.id)
    expect(sessionCommands.some((cmd) => cmd.name === 'mcp')).toBe(true)
    expect(sessionCommands.some((cmd) => cmd.name === 'awareness')).toBe(true)
  })

  it('respects -builtin:mcp in settings.json just like pi CLI', async () => {
    writeFileSync(
      path.join(agentDir, 'settings.json'),
      JSON.stringify({ extensions: ['-builtin:mcp'] }, null, 2),
      'utf8'
    )

    const env = await service.getEnvironment()
    expect(env.loadedExtensionCount).toBe(0)

    const commands = await service.listCommands()
    expect(commands.some((cmd) => cmd.name === 'mcp')).toBe(false)
  })

  it('allows a third-party /mcp extension to replace builtin:mcp and surfaces the SDK warning', async () => {
    const customExtDir = path.join(agentDir, 'extensions')
    mkdirSync(customExtDir, { recursive: true })
    writeFileSync(
      path.join(customExtDir, 'custom-mcp.js'),
      `export default function (pi) {
        pi.registerCommand('mcp', {
          description: 'Custom third-party MCP manager',
          handler: async () => {}
        })
      }\n`,
      'utf8'
    )

    const env = await service.getEnvironment()
    expect(env.loadedExtensionCount).toBe(1)
    expect(
      env.diagnostics.some(
        (d) =>
          d.level === 'warning' &&
          d.message.includes('built-in extension `mcp` was not loaded')
      )
    ).toBe(true)

    const commands = await service.listCommands()
    const mcpCmd = commands.find((cmd) => cmd.name === 'mcp')
    expect(mcpCmd?.description).toBe('Custom third-party MCP manager')
  })

  it('connects global <agentDir>/mcp.json stdio server, registers tools, isolates concurrent sessions, and shuts down cleanly', async () => {
    writeFileSync(
      path.join(agentDir, 'mcp.json'),
      JSON.stringify(
        {
          mcpServers: {
            demo: {
              command: process.execPath,
              args: [serverScript],
              exposure: 'direct',
              env: {
                MCP_LIFECYCLE_LOG: lifecycleLog,
                MCP_TAG: 'global-demo'
              }
            }
          }
        },
        null,
        2
      ),
      'utf8'
    )

    const sessionA = await service.createSession('Session A')
    await waitForCondition(() =>
      readLifecycleLog(lifecycleLog).some((e) => e.tag === 'global-demo' && e.event === 'start')
    )

    // Verify the tool registered on Session A's AgentSession
    const managedMap = (service as unknown as { sessions: Map<string, { session: { getAllTools: () => Array<{ name: string }> } }> }).sessions
    await waitForCondition(() => {
      const managedA = managedMap.get(sessionA.id)
      return Boolean(managedA?.session.getAllTools().some((t) => t.name === 'mcp__demo__ping'))
    })

    // Open a second concurrent session — it gets its own isolated MCP connection
    const sessionB = await service.createSession('Session B')
    await waitForCondition(
      () => readLifecycleLog(lifecycleLog).filter((e) => e.event === 'start').length >= 2
    )

    // Deleting Session B shuts down ONLY Session B's MCP server process
    await service.deleteSession(sessionB.id)
    await waitForCondition(
      () => readLifecycleLog(lifecycleLog).filter((e) => e.event.startsWith('stop:')).length === 1
    )

    // Session A still has its MCP tool registered
    const managedA = managedMap.get(sessionA.id)
    expect(managedA?.session.getAllTools().some((t) => t.name === 'mcp__demo__ping')).toBe(true)

    // Disposing the service shuts down Session A's MCP server cleanly
    await service.dispose()
    await waitForCondition(
      () => readLifecycleLog(lifecycleLog).filter((e) => e.event.startsWith('stop:')).length === 2
    )
  })

  it('gates project-local <project>/.pi/mcp.json behind project trust just like pi CLI', async () => {
    mkdirSync(path.join(projectDir, '.pi'), { recursive: true })
    writeFileSync(
      path.join(projectDir, '.pi', 'mcp.json'),
      JSON.stringify(
        {
          mcpServers: {
            projectdemo: {
              command: process.execPath,
              args: [serverScript],
              exposure: 'direct',
              env: {
                MCP_LIFECYCLE_LOG: lifecycleLog,
                MCP_TAG: 'project-demo'
              }
            }
          }
        },
        null,
        2
      ),
      'utf8'
    )

    // 1. Before trust approval: trust is pending and project .pi/mcp.json must NOT spawn
    const pendingEnv = await service.getEnvironment()
    expect(pendingEnv.trust.state).toBe('pending')
    expect(pendingEnv.trust.detectedPaths).toContain('.pi/mcp.json')

    await service.createSession('Untrusted Session')
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(readLifecycleLog(lifecycleLog)).toEqual([])

    // 2. Approve trust -> project .pi/mcp.json connects and registers its tools
    const approvedEnv = await service.setProjectTrust('approved')
    expect(approvedEnv.trust.state).toBe('approved')

    const trustedSession = await service.createSession('Trusted Session')
    await waitForCondition(() =>
      readLifecycleLog(lifecycleLog).some((e) => e.tag === 'project-demo' && e.event === 'start')
    )

    const managedMap = (service as unknown as { sessions: Map<string, { session: { getAllTools: () => Array<{ name: string }> } }> }).sessions
    await waitForCondition(() => {
      const managed = managedMap.get(trustedSession.id)
      return Boolean(managed?.session.getAllTools().some((t) => t.name === 'mcp__projectdemo__ping'))
    })
  })
})
