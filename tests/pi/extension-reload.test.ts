import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PiframeExtensionManager } from '../../src/main/extensions'
import { PiAuthManager, PiSdkService } from '../../src/main/pi'
import { ProjectManager } from '../../src/main/project'

function writeMjsExtension(filePath: string, versionTag: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  const helperPath = path.join(path.dirname(filePath), 'helper.mjs')
  writeFileSync(helperPath, `export const VERSION = '${versionTag}'\n`, 'utf8')
  writeFileSync(
    filePath,
    `import { VERSION } from './helper.mjs'
export default function register(pi) {
  pi.registerTool({
    name: 'demo_version',
    label: 'Demo Version',
    description: 'Returns version ' + VERSION,
    parameters: { type: 'object', properties: {} },
    async execute() {
      return {
        content: [{ type: 'text', text: VERSION }],
        details: { version: VERSION }
      }
    }
  })
}
`,
    'utf8'
  )
}

describe('PiSdkService .mjs extension hot-reload after in-place update', () => {
  let rootDir: string
  let projectDir: string
  let agentDir: string
  let piframeHome: string
  let pkgDir: string
  let extEntry: string
  let piService: PiSdkService | null = null
  let extManager: PiframeExtensionManager | null = null
  let projectManager: ProjectManager | null = null

  beforeEach(() => {
    rootDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'piframe-pi-ext-reload-')))
    projectDir = path.join(rootDir, 'project')
    agentDir = path.join(rootDir, 'pi-agent')
    piframeHome = path.join(rootDir, 'piframe-home')
    pkgDir = path.join(agentDir, 'npm', 'node_modules', 'demo-mjs-ext')
    extEntry = path.join(pkgDir, 'dist', 'pi-extension.mjs')

    mkdirSync(projectDir, { recursive: true })
    mkdirSync(agentDir, { recursive: true })
    mkdirSync(piframeHome, { recursive: true })
    mkdirSync(pkgDir, { recursive: true })

    writeFileSync(
      path.join(pkgDir, 'package.json'),
      JSON.stringify(
        {
          name: 'demo-mjs-ext',
          version: '0.1.0',
          type: 'module',
          pi: { extensions: ['./dist/pi-extension.mjs'] }
        },
        null,
        2
      ),
      'utf8'
    )
    writeMjsExtension(extEntry, 'v1')

    // Register local package in global Pi settings.json just like an installed extension.
    writeFileSync(
      path.join(agentDir, 'settings.json'),
      JSON.stringify({ packages: [pkgDir] }, null, 2),
      'utf8'
    )
  })

  afterEach(async () => {
    if (piService) {
      await piService.dispose()
      piService = null
    }
    if (extManager) {
      await extManager.dispose()
      extManager = null
    }
    if (projectManager) {
      projectManager.close()
      projectManager = null
    }
    rmSync(rootDir, { recursive: true, force: true })
  })

  async function invokeLoadedDemoTool(svc: PiSdkService): Promise<string> {
    const loader = (svc as unknown as { resourceLoader: { getExtensions: () => { extensions: Array<{ tools: Map<string, { definition: { execute: (...args: unknown[]) => Promise<{ content: Array<{ text: string }> }> } }> }> } } | null }).resourceLoader
    expect(loader).not.toBeNull()
    const toolEntry = loader!
      .getExtensions()
      .extensions.flatMap((ext) => [...ext.tools.entries()])
      .find(([name]) => name === 'demo_version')?.[1]
    expect(toolEntry).toBeDefined()
    const result = await toolEntry!.definition.execute('tc-1', {}, undefined, undefined, {
      cwd: projectDir
    })
    return result.content[0]!.text
  }

  it('loads the updated .mjs Pi extension code after reloadResources() without restarting the process', async () => {
    projectManager = new ProjectManager({ piframeHomeDir: piframeHome })
    projectManager.open(projectDir)
    extManager = new PiframeExtensionManager()
    const authManager = new PiAuthManager({ agentDir })
    piService = new PiSdkService(projectManager, {
      authManager,
      extensionManager: extManager,
      agentDir
    })

    await piService.ensureResourcesLoaded()
    expect(await invokeLoadedDemoTool(piService)).toBe('v1')

    // Simulate in-place npm package update overwriting the exact same .mjs file on disk.
    writeFileSync(
      path.join(pkgDir, 'package.json'),
      JSON.stringify(
        {
          name: 'demo-mjs-ext',
          version: '0.1.1',
          type: 'module',
          pi: { extensions: ['./dist/pi-extension.mjs'] }
        },
        null,
        2
      ),
      'utf8'
    )
    writeMjsExtension(extEntry, 'v2')

    await piService.reloadResources()
    expect(await invokeLoadedDemoTool(piService)).toBe('v2')

    // Also verify a subsequent update + close/reopen of the same project reloads v3 cleanly.
    projectManager.close()
    writeMjsExtension(extEntry, 'v3')
    await piService.reloadResources()
    projectManager.open(projectDir)
    await piService.ensureResourcesLoaded(true)
    expect(await invokeLoadedDemoTool(piService)).toBe('v3')
  })

  it('reloads updated .mjs extension for a busy session only after its active turn finishes', async () => {
    projectManager = new ProjectManager({ piframeHomeDir: piframeHome })
    projectManager.open(projectDir)
    extManager = new PiframeExtensionManager()
    const authManager = new PiAuthManager({ agentDir })
    piService = new PiSdkService(projectManager, {
      authManager,
      extensionManager: extManager,
      agentDir
    })

    const session = await piService.createSession('Active Tool Session', 101)

    type DemoToolEntry = {
      definition: {
        execute: (...args: unknown[]) => Promise<{ content: Array<{ text: string }> }>
      }
    }
    type ManagedSessionView = {
      busy: boolean
      persisted: boolean
      session: {
        resourceLoader: {
          getExtensions: () => { extensions: Array<{ tools: Map<string, DemoToolEntry> }> }
        }
      }
      sessionManager: {
        appendMessage: (msg: { role: 'user'; content: string; timestamp: number }) => void
      }
    }
    const internals = piService as unknown as {
      sessions: Map<string, ManagedSessionView>
      ensureManagedSession: (id: string) => Promise<ManagedSessionView>
      handleAgentEvent: (managed: ManagedSessionView, event: { type: 'agent_end' }) => void
    }

    async function invokeSessionDemoTool(managed: ManagedSessionView): Promise<string> {
      const toolEntry = managed.session.resourceLoader
        .getExtensions()
        .extensions.flatMap((ext) => [...ext.tools.entries()])
        .find(([name]) => name === 'demo_version')?.[1]
      expect(toolEntry).toBeDefined()
      const res = await toolEntry!.definition.execute('tc-1', {}, undefined, undefined, {
        cwd: projectDir
      })
      return res.content[0]!.text
    }

    const initialManaged = internals.sessions.get(session.id)!
    expect(initialManaged).toBeDefined()
    expect(await invokeSessionDemoTool(initialManaged)).toBe('v1')

    initialManaged.sessionManager.appendMessage({
      role: 'user',
      content: 'Working on task',
      timestamp: Date.now()
    })
    initialManaged.persisted = true
    initialManaged.busy = true

    // Update extension on disk to v2 and reload while the session is busy.
    writeMjsExtension(extEntry, 'v2')
    await piService.reloadResources()

    // Global loader already sees v2, while the busy session continues uninterrupted with v1.
    expect(await invokeLoadedDemoTool(piService)).toBe('v2')
    expect(internals.sessions.get(session.id)).toBe(initialManaged)
    expect(await invokeSessionDemoTool(initialManaged)).toBe('v1')

    // Once the active turn completes, the session recycles and its next open gets v2.
    internals.handleAgentEvent(initialManaged, { type: 'agent_end' })
    const refreshedManaged = await internals.ensureManagedSession(session.id)
    expect(refreshedManaged).not.toBe(initialManaged)
    expect(await invokeSessionDemoTool(refreshedManaged)).toBe('v2')
  })
})
