import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DefaultResourceLoader } from '@earendil-works/pi-coding-agent'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createPiframeExtHandler,
  inspectExtensionDirectory,
  parseExtensionUrl,
  PiframeExtensionManager
} from '../../src/main/extensions'
import { parsePiframeManifestObject } from '../../src/main/extensions/manifest'
import { VaultManager } from '../../src/main/vault'
import { PiAuthManager, PiSdkService } from '../../src/main/pi'
import { createAwarenessExtension } from '../../src/main/pi/workspace-extensions'
import {
  createFileHandlerResolver,
  getFileHandlerKey,
  resolveFileHandlers
} from '../../src/shared/file-handlers'

function createFixtureExtension(
  parentDir: string,
  name: string,
  options: { withBackend?: boolean; badEntry?: boolean } = {}
): string {
  const dir = path.join(parentDir, name)
  mkdirSync(path.join(dir, 'piframe'), { recursive: true })

  writeFileSync(
    path.join(dir, 'index.js'),
    'export default function (pi) { /* valid vanilla pi extension */ }\n',
    'utf8'
  )
  writeFileSync(
    path.join(dir, 'piframe', 'editor.mjs'),
    'export default function mount(el) { el.textContent = "editor" }\n',
    'utf8'
  )
  writeFileSync(
    path.join(dir, 'piframe', 'workspace.mjs'),
    'export default function mount(el) { el.textContent = "workspace" }\n',
    'utf8'
  )
  writeFileSync(
    path.join(dir, 'piframe', 'block.mjs'),
    'export default function mount(el) { el.textContent = "block" }\n',
    'utf8'
  )
  writeFileSync(path.join(dir, 'piframe', 'icon.svg'), '<svg></svg>', 'utf8')

  if (options.withBackend) {
    writeFileSync(
      path.join(dir, 'piframe', 'main.mjs'),
      `export default function activate(ctx) {
        ctx.registerRpc('ping', (params) => ({ pong: true, vault: ctx.vaultPath, echo: params }))
      }\n`,
      'utf8'
    )
  }

  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name,
      version: '1.2.3',
      description: `${name} description`,
      pi: { extensions: ['./index.js'] },
      piframe: {
        apiVersion: 1,
        ...(options.withBackend ? { main: './piframe/main.mjs' } : {}),
        fileHandlers: [
          {
            id: 'slides',
            label: 'Slides',
            extensions: ['.pptx', 'ppt'],
            entry: options.badEntry ? '../../escape.mjs' : './piframe/editor.mjs'
          }
        ],
        workspaces: [
          {
            id: 'courses',
            label: 'Courses',
            icon: './piframe/icon.svg',
            entry: './piframe/workspace.mjs',
            order: 10
          }
        ],
        chatBlocks: [
          {
            id: 'ask-card',
            toolNames: ['ask_questions'],
            requestTypes: ['ask_questions.prompt'],
            customTypes: ['quiz_card'],
            entry: './piframe/block.mjs'
          }
        ]
      }
    }),
    'utf8'
  )
  return dir
}

describe('extensions: manifest, PiframeExtensionManager & piframe-ext:// protocol', () => {
  let tempDir: string
  let agentDir: string
  let vaultDir: string

  beforeEach(() => {
    tempDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'piframe-ext-')))
    agentDir = path.join(tempDir, 'pi-agent')
    vaultDir = path.join(tempDir, 'vault')
    mkdirSync(path.join(agentDir, 'extensions'), { recursive: true })
    mkdirSync(path.join(vaultDir, '.pi', 'extensions'), { recursive: true })
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('rejects manifest paths that attempt directory traversal outside extension root', () => {
    const dir = createFixtureExtension(path.join(agentDir, 'extensions'), 'bad-ext', {
      badEntry: true
    })
    const meta = inspectExtensionDirectory(dir)
    expect(meta.piframe).toBeNull()
    expect(meta.error).toMatch(/escapes extension root/i)
  })

  it('discovers global and trusted vault-local extensions, loads piframe.main backend, and serves ESM via piframe-ext://', async () => {
    createFixtureExtension(path.join(agentDir, 'extensions'), 'global-slides', {
      withBackend: true
    })
    createFixtureExtension(path.join(vaultDir, '.pi', 'extensions'), 'vault-course')

    const manager = new PiframeExtensionManager()
    try {
      // Untrusted vault: only global extension loads
      const untrustedList = await manager.reload({
        agentDir,
        vaultPath: vaultDir,
        projectTrusted: false
      })
      expect(untrustedList.map((e) => e.id)).toEqual(['global-slides'])

      // Trusted vault: both load
      const trustedList = await manager.reload({
        agentDir,
        vaultPath: vaultDir,
        projectTrusted: true
      })
      expect(trustedList.map((e) => e.id)).toEqual(['global-slides', 'vault-course'])

      const slidesExt = trustedList.find((e) => e.id === 'global-slides')!
      expect(slidesExt.description).toBe('global-slides description')
      expect(slidesExt.hasPiExtension).toBe(true)
      expect(slidesExt.hasPiframeManifest).toBe(true)
      expect(slidesExt.hasBackend).toBe(true)
      expect(slidesExt.fileHandlers[0]?.extensions).toEqual(['.pptx', '.ppt'])
      expect(slidesExt.workspaces[0]?.label).toBe('Courses')
      expect(slidesExt.chatBlocks[0]?.toolNames).toEqual(['ask_questions'])

      // Call backend RPC registered by piframe.main
      const pong = await manager.callBackend('global-slides', 'ping', { ok: 1 })
      expect(pong).toEqual({ pong: true, vault: vaultDir, echo: { ok: 1 } })

      // Verify piframe-ext:// protocol serves valid ESM with text/javascript and blocks traversal
      const handler = createPiframeExtHandler((id) => manager.getExtensionRootDir(id))
      const okRes = await handler(new Request(slidesExt.fileHandlers[0]!.entryUrl))
      expect(okRes.status).toBe(200)
      expect(okRes.headers.get('content-type')).toContain('text/javascript')
      expect(await okRes.text()).toContain('export default function mount')

      expect(parseExtensionUrl('piframe-ext://global-slides/%2e%2e/secret.js')).toBeNull()

      const outsideFile = path.join(tempDir, 'secret.js')
      writeFileSync(outsideFile, 'SECRET', 'utf8')
      symlinkSync(outsideFile, path.join(slidesExt.rootDir, 'escape-link.js'))
      const escapeRes = await handler(
        new Request('piframe-ext://global-slides/escape-link.js')
      )
      expect(escapeRes.status).toBe(403)
    } finally {
      await manager.dispose()
    }
  })

  it('discovers the standalone piframe-text-editor package and serves its self-contained ESM bundle', async () => {
    const extRoot = path.resolve(process.cwd(), 'extensions/piframe-text-editor')
    const meta = inspectExtensionDirectory(extRoot)
    expect(meta.error).toBeUndefined()
    expect(meta.id).toBe('piframe-text-editor')
    expect(meta.description).toContain('Plain-text and source code viewer')
    expect(meta.hasPiExtension).toBe(true)
    expect(meta.piframe).not.toBeNull()

    const fh = meta.piframe!.fileHandlers[0]!
    expect(fh.id).toBe('text-editor')
    expect(fh.extensions).toContain('.ts')
    expect(fh.extensions).toContain('.py')
    expect(fh.extensions).toContain('.txt')
    expect(fh.extensions).not.toContain('.md')
    expect(fh.filenames).toContain('makefile')
    expect(fh.filenames).toContain('dockerfile')
    expect(fh.filenames).toContain('.gitignore')
    expect(fh.extensionless).toBe(true)
    expect(fh.priority).toBe('fallback')

    const manager = new PiframeExtensionManager()
    try {
      const discovered = await manager.reload({
        agentDir,
        vaultPath: vaultDir,
        projectTrusted: false,
        configuredPackages: [
          {
            source: extRoot,
            scope: 'user',
            filtered: false,
            installedPath: extRoot,
            version: meta.version
          }
        ]
      })

      const textExt = discovered.find((e) => e.id === 'piframe-text-editor')
      expect(textExt).toBeDefined()
      expect(textExt!.description).toContain('Plain-text and source code viewer')
      expect(textExt!.fileHandlers[0]?.filenames).toContain('makefile')
      expect(textExt!.fileHandlers[0]?.extensionless).toBe(true)
      expect(textExt!.fileHandlers[0]?.priority).toBe('fallback')

      const resolve = createFileHandlerResolver(discovered)
      expect(resolve('notes/scratch')?.id).toBe('text-editor')
      expect(resolve('README')?.id).toBe('text-editor')
      expect(resolve('dir.with.dots/TODO')?.id).toBe('text-editor')
      expect(resolve('.bashrc')?.id).toBe('text-editor')
      expect(resolve('src/app.ts')?.id).toBe('text-editor')
      // Files with unclaimed extensions must NOT match the extensionless handler
      expect(resolve('notes/readme.md')).toBeNull()
      expect(resolve('archive.zip')).toBeNull()

      const handler = createPiframeExtHandler((id) => manager.getExtensionRootDir(id))
      const res = await handler(new Request(textExt!.fileHandlers[0]!.entryUrl))
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/javascript')
      const body = await res.text()
      expect(body.length).toBeGreaterThan(1000)
      // Must be a self-contained browser ESM bundle with no bare package imports.
      expect(body).not.toMatch(/\bfrom\s+['"]@codemirror\//)
    } finally {
      await manager.dispose()
    }
  })

  it('allows a fileHandler to claim only extensionless files and gives exact filenames precedence', async () => {
    const extOnlyDir = path.join(agentDir, 'extensions', 'extensionless-viewer')
    mkdirSync(extOnlyDir, { recursive: true })
    writeFileSync(path.join(extOnlyDir, 'view.mjs'), 'export default function mount() {}\n', 'utf8')
    writeFileSync(
      path.join(extOnlyDir, 'package.json'),
      JSON.stringify({
        name: 'extensionless-viewer',
        piframe: {
          apiVersion: 1,
          fileHandlers: [
            {
              id: 'plain',
              label: 'Extensionless Viewer',
              extensionless: true,
              entry: './view.mjs'
            }
          ]
        }
      }),
      'utf8'
    )

    const exactDir = path.join(agentDir, 'extensions', 'makefile-viewer')
    mkdirSync(exactDir, { recursive: true })
    writeFileSync(path.join(exactDir, 'make.mjs'), 'export default function mount() {}\n', 'utf8')
    writeFileSync(
      path.join(exactDir, 'package.json'),
      JSON.stringify({
        name: 'makefile-viewer',
        piframe: {
          apiVersion: 1,
          fileHandlers: [
            {
              id: 'makefile',
              label: 'Makefile Viewer',
              filenames: ['Makefile'],
              entry: './make.mjs'
            }
          ]
        }
      }),
      'utf8'
    )

    const manager = new PiframeExtensionManager()
    try {
      const discovered = await manager.reload({
        agentDir,
        vaultPath: vaultDir,
        projectTrusted: false
      })

      const plainExt = discovered.find((e) => e.id === 'extensionless-viewer')
      expect(plainExt?.fileHandlers).toHaveLength(1)
      expect(plainExt?.fileHandlers[0]?.extensions).toEqual([])
      expect(plainExt?.fileHandlers[0]?.extensionless).toBe(true)

      const resolve = createFileHandlerResolver(discovered)
      expect(resolve('notes')?.id).toBe('plain')
      expect(resolve('sub/README')?.id).toBe('plain')
      expect(resolve('Makefile')?.id).toBe('makefile')
      expect(resolve('notes.txt')).toBeNull()
    } finally {
      await manager.dispose()
    }
  })

  it('ranks conflicting file handlers by override -> specificity -> priority -> scope -> key and keeps all matches', async () => {
    const extRoot = path.resolve(process.cwd(), 'extensions/piframe-text-editor')

    // Specialized CSV viewer (global, default priority) should beat piframe-text-editor (fallback)
    const csvGlobalDir = path.join(agentDir, 'extensions', 'alpha-csv')
    mkdirSync(csvGlobalDir, { recursive: true })
    writeFileSync(path.join(csvGlobalDir, 'csv.mjs'), 'export default function mount() {}\n', 'utf8')
    writeFileSync(
      path.join(csvGlobalDir, 'package.json'),
      JSON.stringify({
        name: 'alpha-csv',
        piframe: {
          apiVersion: 1,
          fileHandlers: [
            {
              id: 'csv-table',
              label: 'CSV Table',
              extensions: ['.csv'],
              entry: './csv.mjs'
            }
          ]
        }
      }),
      'utf8'
    )

    // Vault-local CSV viewer (project scope, default priority) should beat global default CSV viewer
    const csvVaultDir = path.join(vaultDir, '.pi', 'extensions', 'zeta-csv')
    mkdirSync(csvVaultDir, { recursive: true })
    writeFileSync(path.join(csvVaultDir, 'csv.mjs'), 'export default function mount() {}\n', 'utf8')
    writeFileSync(
      path.join(csvVaultDir, 'package.json'),
      JSON.stringify({
        name: 'zeta-csv',
        piframe: {
          apiVersion: 1,
          fileHandlers: [
            {
              id: 'vault-csv',
              label: 'Vault CSV',
              extensions: ['.csv'],
              entry: './csv.mjs'
            }
          ]
        }
      }),
      'utf8'
    )

    // Two competing global default Markdown viewers -> deterministic alphabetical order (a-md before z-md)
    for (const mdName of ['z-md', 'a-md']) {
      const dir = path.join(agentDir, 'extensions', mdName)
      mkdirSync(dir, { recursive: true })
      writeFileSync(path.join(dir, 'md.mjs'), 'export default function mount() {}\n', 'utf8')
      writeFileSync(
        path.join(dir, 'package.json'),
        JSON.stringify({
          name: mdName,
          piframe: {
            apiVersion: 1,
            fileHandlers: [
              {
                id: 'editor',
                label: `${mdName} Editor`,
                extensions: ['.md'],
                entry: './md.mjs'
              }
            ]
          }
        }),
        'utf8'
      )
    }

    const manager = new PiframeExtensionManager()
    try {
      const discovered = await manager.reload({
        agentDir,
        vaultPath: vaultDir,
        projectTrusted: true,
        configuredPackages: [
          {
            source: extRoot,
            scope: 'user',
            filtered: false,
            installedPath: extRoot
          }
        ]
      })

      // 1. Default ranking for .csv: vault default -> global default -> fallback text editor
      const csvRes = resolveFileHandlers(discovered, 'data/sales.csv')
      expect(csvRes.handlers.map(getFileHandlerKey)).toEqual([
        'zeta-csv:vault-csv',
        'alpha-csv:csv-table',
        'piframe-text-editor:text-editor'
      ])
      expect(csvRes.active && getFileHandlerKey(csvRes.active)).toBe('zeta-csv:vault-csv')
      expect(csvRes.overrideTarget).toEqual({ key: '.csv', label: '.csv files' })

      // 2. Per-vault override promotes fallback text editor to default for .csv
      const overriddenCsv = resolveFileHandlers(discovered, 'data/sales.csv', {
        vaultOverrides: { '.csv': 'piframe-text-editor:text-editor' }
      })
      expect(overriddenCsv.active && getFileHandlerKey(overriddenCsv.active)).toBe(
        'piframe-text-editor:text-editor'
      )
      expect(overriddenCsv.defaultHandler && getFileHandlerKey(overriddenCsv.defaultHandler)).toBe(
        'piframe-text-editor:text-editor'
      )

      // 3. Temporary per-file session override changes `active` without altering `defaultHandler`
      const sessionCsv = resolveFileHandlers(discovered, 'data/sales.csv', {
        vaultOverrides: { '.csv': 'piframe-text-editor:text-editor' },
        fileOverride: 'alpha-csv:csv-table'
      })
      expect(sessionCsv.active && getFileHandlerKey(sessionCsv.active)).toBe('alpha-csv:csv-table')
      expect(sessionCsv.defaultHandler && getFileHandlerKey(sessionCsv.defaultHandler)).toBe(
        'piframe-text-editor:text-editor'
      )

      // 4. Stale override for an uninstalled extension gracefully falls back to ranked default
      const staleRes = resolveFileHandlers(discovered, 'data/sales.csv', {
        vaultOverrides: { '.csv': 'uninstalled-ext:viewer' }
      })
      expect(staleRes.active && getFileHandlerKey(staleRes.active)).toBe('zeta-csv:vault-csv')

      // 5. Deterministic alphabetical tie-breaker when scope/priority/specificity tie
      const mdRes = resolveFileHandlers(discovered, 'notes/doc.md')
      expect(mdRes.handlers.map(getFileHandlerKey)).toEqual(['a-md:editor', 'z-md:editor'])
      expect(mdRes.active && getFileHandlerKey(mdRes.active)).toBe('a-md:editor')

      // 6. Exact filename override target stays scoped to that filename, not all extensionless files
      const makeRes = resolveFileHandlers(discovered, 'Makefile')
      expect(makeRes.overrideTarget).toEqual({ key: 'name:makefile', label: 'Makefile' })
      const plainRes = resolveFileHandlers(discovered, 'notes/scratch')
      expect(plainRes.overrideTarget).toEqual({
        key: 'extensionless',
        label: 'files without extension'
      })
    } finally {
      await manager.dispose()
    }
  })

  it('serializes concurrent reload() and dispose() calls so backend activation and disposal never interleave', async () => {
    const extDir = path.join(agentDir, 'extensions', 'slow-backend')
    mkdirSync(path.join(extDir, 'piframe'), { recursive: true })

    const traceKey = '__PIFRAME_TEST_RELOAD_TRACE__'
    ;(globalThis as Record<string, unknown>)[traceKey] = []

    writeFileSync(
      path.join(extDir, 'piframe', 'main.mjs'),
      `export default async function activate(ctx) {
        const log = globalThis.${traceKey}
        const tag = ctx.vaultPath === null ? 'null' : ctx.vaultPath
        log.push('activate:start:' + tag)
        await new Promise((resolve) => setTimeout(resolve, 40))
        ctx.registerRpc('whoami', () => ({ vault: ctx.vaultPath }))
        log.push('activate:end:' + tag)
        return async () => {
          log.push('dispose:start:' + tag)
          await new Promise((resolve) => setTimeout(resolve, 15))
          log.push('dispose:end:' + tag)
        }
      }\n`,
      'utf8'
    )
    writeFileSync(
      path.join(extDir, 'package.json'),
      JSON.stringify({
        name: 'slow-backend',
        version: '1.0.0',
        piframe: {
          apiVersion: 1,
          main: './piframe/main.mjs'
        }
      }),
      'utf8'
    )

    const manager = new PiframeExtensionManager()
    try {
      const p1 = manager.reload({
        agentDir,
        vaultPath: null,
        projectTrusted: false
      })
      const p2 = manager.reload({
        agentDir,
        vaultPath: vaultDir,
        projectTrusted: true
      })

      await Promise.all([p1, p2])

      const log = (globalThis as Record<string, unknown>)[traceKey] as string[]
      expect(log).toEqual([
        'activate:start:null',
        'activate:end:null',
        'dispose:start:null',
        'dispose:end:null',
        `activate:start:${vaultDir}`,
        `activate:end:${vaultDir}`
      ])

      const who = await manager.callBackend('slow-backend', 'whoami')
      expect(who).toEqual({ vault: vaultDir })

      // Also verify dispose() waits for an in-flight reload() instead of leaking a backend.
      log.length = 0
      const p3 = manager.reload({
        agentDir,
        vaultPath: vaultDir,
        projectTrusted: true
      })
      const pDispose = manager.dispose()
      await Promise.all([p3, pDispose])

      expect(log).toEqual([
        `dispose:start:${vaultDir}`,
        `dispose:end:${vaultDir}`,
        `activate:start:${vaultDir}`,
        `activate:end:${vaultDir}`,
        `dispose:start:${vaultDir}`,
        `dispose:end:${vaultDir}`
      ])
      await expect(manager.callBackend('slow-backend', 'whoami')).rejects.toThrow(/does not expose/)
    } finally {
      delete (globalThis as Record<string, unknown>)[traceKey]
      await manager.dispose()
    }
  })

  it('parses settingsTabs, rejects reserved built-in tab IDs, and exposes ctx.settings to piframe.main & __PIFRAME__', async () => {
    // 1. Valid extension declaring a custom settings tab + backend using ctx.settings
    const validExtDir = path.join(agentDir, 'extensions', 'zeta-tools')
    mkdirSync(validExtDir, { recursive: true })
    writeFileSync(path.join(validExtDir, 'settings.mjs'), 'export default function mount() {}\n', 'utf8')
    writeFileSync(path.join(validExtDir, 'icon.svg'), '<svg></svg>', 'utf8')
    writeFileSync(
      path.join(validExtDir, 'main.mjs'),
      `export default function activate(ctx) {
        ctx.registerRpc('readConfig', () => ({
          endpoint: ctx.settings.get('endpoint'),
          secret: ctx.settings.resolveSecret('token')
        }))
      }\n`,
      'utf8'
    )
    writeFileSync(
      path.join(validExtDir, 'package.json'),
      JSON.stringify({
        name: 'zeta-tools',
        piframe: {
          apiVersion: 1,
          main: './main.mjs',
          settingsTabs: [
            {
              id: 'zeta-config',
              label: 'Zeta Tools',
              icon: './icon.svg',
              entry: './settings.mjs'
            }
          ]
        }
      }),
      'utf8'
    )

    // 2. Extension trying to hijack a built-in settings tab ID -> rejected with manifest error
    const badExtDir = path.join(agentDir, 'extensions', 'bad-settings-ext')
    mkdirSync(badExtDir, { recursive: true })
    writeFileSync(path.join(badExtDir, 'settings.mjs'), 'export default function mount() {}\n', 'utf8')
    writeFileSync(
      path.join(badExtDir, 'package.json'),
      JSON.stringify({
        name: 'bad-settings-ext',
        piframe: {
          apiVersion: 1,
          settingsTabs: [{ id: 'providers', label: 'Hijack Providers', entry: './settings.mjs' }]
        }
      }),
      'utf8'
    )

    const badMeta = inspectExtensionDirectory(badExtDir)
    expect(badMeta.piframe).toBeNull()
    expect(badMeta.error).toMatch(/reserved for built-in Settings tabs/i)

    const piframeHomeDir = path.join(tempDir, 'piframe-home')
    const manager = new PiframeExtensionManager({ piframeHomeDir })
    try {
      const discovered = await manager.reload({
        agentDir,
        piframeHomeDir,
        vaultPath: vaultDir,
        projectTrusted: true
      })

      const zeta = discovered.find((ext) => ext.id === 'zeta-tools')!
      expect(zeta.settingsTabs).toHaveLength(1)
      expect(zeta.settingsTabs[0]).toMatchObject({
        extensionId: 'zeta-tools',
        id: 'zeta-config',
        tabKey: 'ext:zeta-tools:zeta-config',
        label: 'Zeta Tools'
      })
      expect(zeta.settingsTabs[0]!.entryUrl).toContain('piframe-ext://zeta-tools/settings.mjs')
      expect(zeta.settingsTabs[0]!.iconUrl).toContain('piframe-ext://zeta-tools/icon.svg')

      // Write global + vault setting & global secret via host store, verify backend & __PIFRAME__ see them
      manager.getSettingsStore().set('zeta-tools', 'endpoint', 'https://global.example', 'user')
      manager.getSettingsStore().set('zeta-tools', 'endpoint', 'https://vault.example', 'project')
      manager.getSettingsStore().setSecret('zeta-tools', 'token', 'secret-xyz-1234')

      const res = await manager.callBackend('zeta-tools', 'readConfig')
      expect(res).toEqual({ endpoint: 'https://vault.example', secret: 'secret-xyz-1234' })
      expect(globalThis.__PIFRAME__?.getSettings('zeta-tools').get('endpoint')).toBe(
        'https://vault.example'
      )
      expect(globalThis.__PIFRAME__?.getSettings('zeta-tools').resolveSecret('token')).toBe(
        'secret-xyz-1234'
      )
    } finally {
      await manager.dispose()
    }
  })

  it('exposes live VaultManager active file, navigation history, and active workspace via globalThis.__PIFRAME__ for builtin:awareness', async () => {
    const vm = new VaultManager({ piframeHomeDir: path.join(tempDir, 'piframe-home') })
    const manager = new PiframeExtensionManager({
      navigation: {
        getActiveFile: () => vm.getActiveFile(),
        getNavigationHistory: (limit) => vm.getNavigationHistory(limit),
        getActiveWorkspace: () => ({
          kind: 'files',
          workspaceId: 'files',
          label: 'Files',
          activeFilePath: vm.getActiveFile()?.path ?? null
        })
      }
    })

    try {
      for (let i = 1; i <= 18; i += 1) {
        writeFileSync(path.join(vaultDir, `note-${i}.md`), `# Note ${i}\n`, 'utf8')
      }
      vm.open(vaultDir)

      await manager.reload({
        agentDir,
        vaultPath: vaultDir,
        projectTrusted: false
      })

      for (let i = 1; i <= 18; i += 1) {
        vm.setActiveFile(`note-${i}.md`)
      }

      expect(globalThis.__PIFRAME__?.getActiveFile()).toEqual({ path: 'note-18.md' })
      expect(globalThis.__PIFRAME__?.getNavigationHistory(15)).toHaveLength(15)
      expect(globalThis.__PIFRAME__?.navigation.getActiveWorkspace()).toEqual({
        kind: 'files',
        workspaceId: 'files',
        label: 'Files',
        activeFilePath: 'note-18.md'
      })

      const tools = new Map<string, any>()
      createAwarenessExtension()({
        registerTool: (tool: any) => tools.set(tool.name, tool),
        registerCommand: () => undefined
      } as any)

      const activeResult = await tools.get('get_active_file').execute(
        'call-1',
        {},
        undefined,
        undefined,
        { cwd: vaultDir }
      )
      expect(activeResult.content[0].text).toBe('Currently open file: note-18.md')
      expect(activeResult.details).toEqual({
        activeFilePath: 'note-18.md',
        exists: true,
        source: 'piframe-host'
      })

      const historyResult = await tools.get('get_navigation_history').execute(
        'call-2',
        {},
        undefined,
        undefined,
        { cwd: vaultDir }
      )
      expect(historyResult.details.source).toBe('piframe-host')
      expect(historyResult.details.count).toBe(15)
      expect(historyResult.details.entries[0].path).toBe('note-18.md')
      expect(historyResult.details.entries[14].path).toBe('note-4.md')

      const workspaceResult = await tools.get('get_active_workspace').execute(
        'call-3',
        {},
        undefined,
        undefined,
        { cwd: vaultDir }
      )
      expect(workspaceResult.details).toEqual({
        kind: 'files',
        workspaceId: 'files',
        extensionId: null,
        label: 'Files',
        activeFilePath: 'note-18.md',
        source: 'piframe-host'
      })

      // Verify Pi's DefaultResourceLoader loads builtin:awareness directly with zero errors
      const loader = new DefaultResourceLoader({
        cwd: vaultDir,
        agentDir,
        extensionFactories: [
          {
            name: 'awareness',
            factory: createAwarenessExtension(),
            replaceable: true,
            builtin: true
          }
        ]
      })
      await loader.reload()
      const extRes = loader.getExtensions()
      expect(extRes.errors).toEqual([])
      const loadedAwareness = extRes.extensions.find((e) => e.path.includes('awareness'))
      expect(loadedAwareness).toBeDefined()
      expect([...loadedAwareness!.tools.keys()].sort()).toEqual([
        'get_active_file',
        'get_active_workspace',
        'get_navigation_history'
      ])
    } finally {
      await manager.dispose()
      vm.close()
    }
  })

  it('discovers, activates, and loads extensions/piframe-opencourse via PiframeExtensionManager and Pi DefaultResourceLoader', async () => {
    const extRoot = path.resolve(process.cwd(), 'extensions/piframe-opencourse')
    const meta = inspectExtensionDirectory(extRoot)
    expect(meta.error).toBeUndefined()
    expect(meta.id).toBe('piframe-opencourse')
    expect(meta.hasPiExtension).toBe(true)

    const manager = new PiframeExtensionManager()
    try {
      const discovered = await manager.reload({
        agentDir,
        vaultPath: vaultDir,
        projectTrusted: false,
        configuredPackages: [
          {
            source: extRoot,
            scope: 'user',
            filtered: false,
            installedPath: extRoot,
            version: meta.version
          }
        ]
      })
      const oc = discovered.find((e) => e.id === 'piframe-opencourse')
      expect(oc).toBeDefined()
      expect(oc?.error).toBeUndefined()
      expect(oc?.workspaces).toHaveLength(1)
      expect(oc?.workspaces[0]?.id).toBe('opencourse')
      expect(oc?.chatBlocks).toHaveLength(1)
      expect(oc?.chatBlocks[0]?.id).toBe('flashcard-proposals')
      expect(oc?.settingsTabs).toHaveLength(1)
      expect(oc?.settingsTabs[0]?.id).toBe('opencourse')

      // Backend RPC responds cleanly on a fresh vault with zero DB
      const courses = await manager.callBackend('piframe-opencourse', 'courses.list')
      expect(courses).toEqual([])
      const docs = await manager.callBackend('piframe-opencourse', 'documents.list')
      expect(docs).toEqual([])

      // Pi's DefaultResourceLoader loads extensions/piframe-opencourse with zero errors and all 13 tools
      const loader = new DefaultResourceLoader({
        cwd: vaultDir,
        agentDir,
        additionalExtensionPaths: [extRoot]
      })
      await loader.reload()
      const extRes = loader.getExtensions()
      expect(extRes.errors).toEqual([])
      const loaded = extRes.extensions.find((e) => e.path.includes('piframe-opencourse'))
      expect(loaded).toBeDefined()
      expect([...loaded!.tools.keys()].sort()).toEqual([
        'opencourse_get_active_context',
        'opencourse_list_course_sections',
        'opencourse_list_document_sections',
        'opencourse_list_library',
        'opencourse_log_search',
        'opencourse_log_summary',
        'opencourse_navigate',
        'opencourse_read_course_section',
        'opencourse_read_document_pages',
        'opencourse_read_notebook',
        'opencourse_search_course',
        'opencourse_search_document',
        'propose_flashcards'
      ])
    } finally {
      await manager.dispose()
    }
  })

  it('registers, calls, and cleans up cross-extension services on reload/dispose', async () => {
    const extADir = path.join(agentDir, 'extensions', 'ext-a')
    mkdirSync(extADir, { recursive: true })
    writeFileSync(
      path.join(extADir, 'main.mjs'),
      `export default function activate(ctx) {
        ctx.services.register('demo.links', {
          ping: (params) => ({ ok: true, from: 'ext-a', input: params })
        })
        ctx.registerRpc('hasLinks', () => ctx.services.has('demo.links'))
      }\n`,
      'utf8'
    )
    writeFileSync(
      path.join(extADir, 'package.json'),
      JSON.stringify({
        name: 'ext-a',
        piframe: { apiVersion: 1, main: './main.mjs' }
      }),
      'utf8'
    )

    const extBDir = path.join(agentDir, 'extensions', 'ext-b')
    mkdirSync(extBDir, { recursive: true })
    writeFileSync(
      path.join(extBDir, 'main.mjs'),
      `export default function activate(ctx) {
        ctx.registerRpc('callPing', (params) => ctx.services.call('demo.links', 'ping', params))
        ctx.registerRpc('listServices', () => ctx.services.list())
        ctx.registerRpc('hasLinks', () => ctx.services.has('demo.links'))
      }\n`,
      'utf8'
    )
    writeFileSync(
      path.join(extBDir, 'package.json'),
      JSON.stringify({
        name: 'ext-b',
        piframe: { apiVersion: 1, main: './main.mjs' }
      }),
      'utf8'
    )

    const manager = new PiframeExtensionManager()
    const serviceEvents: string[][] = []
    const unsub = manager.onServicesChanged((services) => serviceEvents.push(services))
    try {
      await manager.reload({
        agentDir,
        vaultPath: vaultDir,
        projectTrusted: false
      })

      expect(manager.listServices()).toContain('demo.links')
      expect(serviceEvents.some((list) => list.includes('demo.links'))).toBe(true)
      expect(await manager.callService('demo.links', 'ping', { x: 1 })).toEqual({
        ok: true,
        from: 'ext-a',
        input: { x: 1 }
      })
      expect(await manager.callBackend('ext-b', 'hasLinks')).toBe(true)
      expect(await manager.callBackend('ext-b', 'listServices')).toEqual(['demo.links'])
      expect(await manager.callBackend('ext-b', 'callPing', { x: 2 })).toEqual({
        ok: true,
        from: 'ext-a',
        input: { x: 2 }
      })

      // Reload cleans up and re-registers without leaking stale entries
      serviceEvents.length = 0
      await manager.reload({
        agentDir,
        vaultPath: vaultDir,
        projectTrusted: false
      })
      expect(serviceEvents[0]).toEqual([])
      expect(serviceEvents.at(-1)).toEqual(['demo.links'])

      // Dispose clears services and fires onServicesChanged
      serviceEvents.length = 0
      await manager.dispose()
      expect(manager.listServices()).toEqual([])
      expect(serviceEvents.at(-1)).toEqual([])
      await expect(manager.callService('demo.links', 'ping')).rejects.toThrow(/not registered/i)
    } finally {
      unsub()
      await manager.dispose()
    }
  })

  it('merges fileLayer and multiple extension file-tree context action providers with namespaced leaf IDs', async () => {
    mkdirSync(path.join(vaultDir, 'notes'), { recursive: true })
    writeFileSync(path.join(vaultDir, 'notes', 'a.md'), '# A\n', 'utf8')

    const vm = new VaultManager({ piframeHomeDir: path.join(tempDir, 'piframe-home') })
    vm.open(vaultDir)

    const fileLayerCalls: Array<{ actionId: string; relPath: string }> = []
    vm.setFileLayer({
      id: 'stub-fl',
      extensionId: 'stub-fl-ext',
      label: 'Stub Layer',
      transformTree: (_vp, nodes) => nodes,
      isMetadataPath: () => false,
      toLogicalPath: (p) => p,
      isProtectedPath: () => false,
      getStatus: () => ({ initialized: true, locked: false, protectedFileCount: 0 }),
      getContextActions: () => [{ id: 'fl-toggle', label: 'Protect', icon: 'lock' }],
      runContextAction: async (_vp, actionId, relPath) => {
        fileLayerCalls.push({ actionId, relPath })
        return { status: 'ok' }
      }
    })

    const traceKey = '__PIFRAME_TEST_CTX_ACTIONS__'
    ;(globalThis as Record<string, unknown>)[traceKey] = []

    const orgExtDir = path.join(agentDir, 'extensions', 'org-ext')
    mkdirSync(orgExtDir, { recursive: true })
    writeFileSync(
      path.join(orgExtDir, 'main.mjs'),
      `export default function activate(ctx) {
        ctx.registerFileTreeContextActions({
          getContextActions: () => [
            {
              id: 'assoc',
              label: 'Associate',
              children: [{ id: 't1', label: 'Tactical 1', checked: true }]
            }
          ],
          runContextAction: async (_vp, actionId, relPath) => {
            globalThis.${traceKey}.push({ ext: 'org-ext', actionId, relPath })
            return { status: 'ok' }
          }
        })
      }\n`,
      'utf8'
    )
    writeFileSync(
      path.join(orgExtDir, 'package.json'),
      JSON.stringify({ name: 'org-ext', piframe: { apiVersion: 1, main: './main.mjs' } }),
      'utf8'
    )

    const otherExtDir = path.join(agentDir, 'extensions', 'other-ext')
    mkdirSync(otherExtDir, { recursive: true })
    writeFileSync(
      path.join(otherExtDir, 'main.mjs'),
      `export default function activate(ctx) {
        ctx.registerFileTreeContextActions({
          getContextActions: () => [{ id: 'pin', label: 'Pin note', disabled: true }],
          runContextAction: async (_vp, actionId, relPath) => {
            globalThis.${traceKey}.push({ ext: 'other-ext', actionId, relPath })
            return { status: 'ok' }
          }
        })
      }\n`,
      'utf8'
    )
    writeFileSync(
      path.join(otherExtDir, 'package.json'),
      JSON.stringify({ name: 'other-ext', piframe: { apiVersion: 1, main: './main.mjs' } }),
      'utf8'
    )

    const manager = new PiframeExtensionManager({
      vault: {
        files: {
          stat: (p) => vm.statFile(p),
          readText: (p) => vm.readText(p),
          readBytes: (p) => vm.readBytes(p),
          writeText: (p, c, h) => vm.writeText(p, c, h),
          writeBytes: (p, b, h) => vm.writeBytes(p, b, h)
        },
        setFileLayer: (layer) => vm.setFileLayer(layer),
        getFileLayerStatus: () => vm.getFileLayerStatus(),
        onFileLayerStatusChanged: (cb) => vm.onFileLayerStatusChanged(cb),
        lockFileLayer: () => vm.lockFileLayer(),
        registerContextActionProvider: (extId, provider) =>
          vm.registerContextActionProvider(extId, provider)
      }
    })

    try {
      await manager.reload({
        agentDir,
        vaultPath: vaultDir,
        projectTrusted: false
      })

      const merged = await vm.getNodeContextActions('notes/a.md')
      expect(merged).toEqual([
        { id: 'fl-toggle', label: 'Protect', icon: 'lock' },
        {
          id: 'ext:org-ext:assoc',
          label: 'Associate',
          children: [{ id: 'ext:org-ext:t1', label: 'Tactical 1', checked: true }]
        },
        { id: 'ext:other-ext:pin', label: 'Pin note', disabled: true }
      ])

      const extRun = await vm.runNodeContextAction('ext:org-ext:t1', 'notes/a.md')
      expect(extRun).toEqual({ status: 'ok' })
      expect((globalThis as Record<string, unknown>)[traceKey]).toEqual([
        { ext: 'org-ext', actionId: 't1', relPath: 'notes/a.md' }
      ])

      const flRun = await vm.runNodeContextAction('fl-toggle', 'notes/a.md')
      expect(flRun).toEqual({ status: 'ok' })
      expect(fileLayerCalls).toEqual([{ actionId: 'fl-toggle', relPath: 'notes/a.md' }])
    } finally {
      delete (globalThis as Record<string, unknown>)[traceKey]
      await manager.dispose()
      vm.close()
    }
  })

  it('drops stale context actions and routes if vault closes, switches, or provider unregisters mid-await', async () => {
    mkdirSync(path.join(vaultDir, 'notes'), { recursive: true })
    writeFileSync(path.join(vaultDir, 'notes', 'a.md'), '# A\n', 'utf8')
    const secondVault = path.join(tempDir, 'vault-2')
    mkdirSync(path.join(secondVault, 'notes'), { recursive: true })
    writeFileSync(path.join(secondVault, 'notes', 'a.md'), '# A2\n', 'utf8')

    const vm = new VaultManager({ piframeHomeDir: path.join(tempDir, 'piframe-home') })
    vm.open(vaultDir)

    try {
      // 1. Provider unregistered while getContextActions is awaiting
      let resolveUnreg!: (value: Array<{ id: string; label: string }>) => void
      let markUnregStarted!: () => void
      const unregStarted = new Promise<void>((r) => {
        markUnregStarted = r
      })
      const unregRunCalls: string[] = []
      const unregister = vm.registerContextActionProvider('temp-ext', {
        getContextActions: () => {
          markUnregStarted()
          return new Promise((r) => {
            resolveUnreg = r
          })
        },
        runContextAction: (_vp, actionId) => {
          unregRunCalls.push(actionId)
          return { status: 'ok' }
        }
      })

      const unregPromise = vm.getNodeContextActions('notes/a.md')
      await unregStarted
      unregister()
      resolveUnreg([{ id: 'gone', label: 'Gone' }])
      expect(await unregPromise).toEqual([])
      expect(await vm.runNodeContextAction('ext:temp-ext:gone', 'notes/a.md')).toMatchObject({
        status: 'error'
      })
      expect(unregRunCalls).toEqual([])

      // 2. Vault closed while getContextActions is awaiting
      let resolveClose!: (value: Array<{ id: string; label: string }>) => void
      let markCloseStarted!: () => void
      const closeStarted = new Promise<void>((r) => {
        markCloseStarted = r
      })
      const staleRunCalls: string[] = []
      const unregisterStale = vm.registerContextActionProvider('slow-ext', {
        getContextActions: () => {
          markCloseStarted()
          return new Promise((r) => {
            resolveClose = r
          })
        },
        runContextAction: (_vp, actionId) => {
          staleRunCalls.push(actionId)
          return { status: 'ok' }
        }
      })
      // Register a second provider on the same extension ID to prove stale route is NOT inserted
      const freshRunCalls: string[] = []
      vm.registerContextActionProvider('slow-ext', {
        getContextActions: () => [],
        runContextAction: (_vp, actionId) => {
          freshRunCalls.push(actionId)
          return { status: 'ok' }
        }
      })

      const closePromise = vm.getNodeContextActions('notes/a.md')
      await closeStarted
      vm.close()
      resolveClose([{ id: 'stale', label: 'Stale' }])
      expect(await closePromise).toEqual([])

      // Re-open vault; route for 'stale' must not point to the stale first provider
      vm.open(vaultDir)
      expect(await vm.runNodeContextAction('ext:slow-ext:stale', 'notes/a.md')).toEqual({
        status: 'ok'
      })
      expect(staleRunCalls).toEqual([])
      expect(freshRunCalls).toEqual(['stale'])

      // 3. Vault switched while getContextActions is awaiting
      let resolveSwitch!: (value: Array<{ id: string; label: string }>) => void
      let markSwitchStarted!: () => void
      const switchStarted = new Promise<void>((r) => {
        markSwitchStarted = r
      })
      unregisterStale()
      const switchRunCalls: string[] = []
      vm.registerContextActionProvider('switch-ext', {
        getContextActions: () => {
          markSwitchStarted()
          return new Promise((r) => {
            resolveSwitch = r
          })
        },
        runContextAction: (_vp, actionId) => {
          switchRunCalls.push(actionId)
          return { status: 'ok' }
        }
      })
      const switchPromise = vm.getNodeContextActions('notes/a.md')
      await switchStarted
      vm.open(secondVault)
      resolveSwitch([{ id: 'from-v1', label: 'From V1' }])
      expect(await switchPromise).toEqual([])
      expect(switchRunCalls).toEqual([])
    } finally {
      vm.close()
    }
  })

  it('supports opt-in getRootContextActions for empty relPath and passes through openPath/renamePath without invoking node-only providers or fileLayer', async () => {
    const vm = new VaultManager({ piframeHomeDir: path.join(tempDir, 'piframe-home') })
    vm.open(vaultDir)

    const fileLayerCalls: string[] = []
    vm.setFileLayer({
      id: 'fl',
      extensionId: 'fl-ext',
      label: 'Layer',
      transformTree: (_vp, nodes) => nodes,
      isMetadataPath: () => false,
      toLogicalPath: (p) => p,
      isProtectedPath: () => false,
      getStatus: () => ({ initialized: true, locked: false, protectedFileCount: 0 }),
      getContextActions: (_vp, node) => {
        fileLayerCalls.push(node.path)
        return [{ id: 'fl-folder', label: 'Make Private' }]
      }
    })

    const nodeOnlyCalls: string[] = []
    vm.registerContextActionProvider('node-only-ext', {
      getContextActions: (_vp, node) => {
        nodeOnlyCalls.push(node.path)
        return [{ id: 'assoc', label: 'Associate' }]
      },
      runContextAction: () => ({ status: 'ok' })
    })

    const rootRuns: Array<{ actionId: string; relPath: string }> = []
    vm.registerContextActionProvider('creator-ext', {
      getContextActions: (_vp, node) =>
        node.kind === 'folder' ? [{ id: 'new-doc', label: 'New Doc here' }] : [],
      getRootContextActions: () => [{ id: 'new-doc', label: 'New Doc', icon: 'fileText' }],
      runContextAction: (_vp, actionId, relPath) => {
        rootRuns.push({ actionId, relPath })
        return { status: 'ok', openPath: 'Untitled.docx', renamePath: 'Untitled.docx' }
      }
    })

    try {
      const rootActions = await vm.getNodeContextActions('')
      expect(rootActions).toEqual([
        { id: 'ext:creator-ext:new-doc', label: 'New Doc', icon: 'fileText' }
      ])
      // File layer and node-only providers MUST NOT be called on vault root ''
      expect(fileLayerCalls).toEqual([])
      expect(nodeOnlyCalls).toEqual([])

      const res = await vm.runNodeContextAction('ext:creator-ext:new-doc', '')
      expect(res).toEqual({
        status: 'ok',
        openPath: 'Untitled.docx',
        renamePath: 'Untitled.docx'
      })
      expect(rootRuns).toEqual([{ actionId: 'new-doc', relPath: '' }])
    } finally {
      vm.close()
    }
  })

  it('parses and validates piframe.titleBarItems manifest entries', () => {
    const extDir = path.join(tempDir, 'titlebar-manifest-ext')
    mkdirSync(extDir, { recursive: true })
    writeFileSync(path.join(extDir, 'clock.mjs'), 'export default function mount() {}\n', 'utf8')
    writeFileSync(path.join(extDir, 'badge.mjs'), 'export default function mount() {}\n', 'utf8')

    const parsed = parsePiframeManifestObject(extDir, {
      apiVersion: 1,
      titleBarItems: [
        { id: 'clock', label: 'Pomodoro', entry: './clock.mjs', windows: 'all', order: 10 },
        { id: 'badge', entry: './badge.mjs' }
      ]
    })

    expect(parsed.titleBarItems).toEqual([
      { id: 'clock', label: 'Pomodoro', entry: 'clock.mjs', windows: 'all', order: 10 },
      { id: 'badge', label: 'badge', entry: 'badge.mjs', windows: 'main' }
    ])

    expect(() =>
      parsePiframeManifestObject(extDir, {
        apiVersion: 1,
        titleBarItems: [{ id: 'bad-scope', entry: './clock.mjs', windows: 'focused' }]
      })
    ).toThrow(/windows/i)

    expect(() =>
      parsePiframeManifestObject(extDir, {
        apiVersion: 1,
        titleBarItems: [
          { id: 'dup', entry: './clock.mjs' },
          { id: 'dup', entry: './badge.mjs' }
        ]
      })
    ).toThrow(/duplicate/i)

    expect(() =>
      parsePiframeManifestObject(extDir, {
        apiVersion: 1,
        titleBarItems: [{ id: 'escape', entry: '../escape.mjs' }]
      })
    ).toThrow(/escapes extension root/i)
  })

  it('resolves titleBarItems URLs and disposes onSystemResume handlers on reload and dispose', async () => {
    const extDir = path.join(agentDir, 'extensions', 'resume-tb-ext')
    mkdirSync(extDir, { recursive: true })
    writeFileSync(path.join(extDir, 'tb.mjs'), 'export default function mount() {}\n', 'utf8')
    writeFileSync(
      path.join(extDir, 'main.mjs'),
      `export default function activate(ctx) {
        let count = 0
        ctx.onSystemResume(() => {
          count += 1
          ctx.emit('resumed', { count })
        })
        ctx.registerRpc('getCount', () => count)
      }\n`,
      'utf8'
    )
    writeFileSync(
      path.join(extDir, 'package.json'),
      JSON.stringify({
        name: 'resume-tb-ext',
        piframe: {
          apiVersion: 1,
          main: './main.mjs',
          titleBarItems: [
            { id: 'clock', label: 'Clock', entry: './tb.mjs', windows: 'all', order: 15 }
          ]
        }
      }),
      'utf8'
    )

    const resumeListeners = new Set<() => void>()
    const triggerResume = (): void => {
      for (const listener of [...resumeListeners]) {
        listener()
      }
    }

    const manager = new PiframeExtensionManager({
      system: {
        onResume: (handler) => {
          resumeListeners.add(handler)
          return () => {
            resumeListeners.delete(handler)
          }
        }
      }
    })

    const events: Array<{ event: string; payload?: unknown }> = []
    const offEvent = manager.onEvent((evt) => {
      if (evt.extensionId === 'resume-tb-ext') {
        events.push({ event: evt.event, payload: evt.payload })
      }
    })

    try {
      const exts = await manager.reload({
        agentDir,
        vaultPath: vaultDir,
        projectTrusted: false
      })

      const ext = exts.find((e) => e.id === 'resume-tb-ext')
      expect(ext?.titleBarItems).toEqual([
        {
          extensionId: 'resume-tb-ext',
          id: 'clock',
          itemKey: 'resume-tb-ext:clock',
          label: 'Clock',
          entryUrl: `piframe-ext://resume-tb-ext/tb.mjs?v=${manager.getReloadVersion()}`,
          windows: 'all',
          order: 15
        }
      ])

      expect(resumeListeners.size).toBe(1)
      triggerResume()
      expect(await manager.callBackend('resume-tb-ext', 'getCount')).toBe(1)
      expect(events).toEqual([{ event: 'resumed', payload: { count: 1 } }])

      // Reload must dispose previous listener before registering the new one
      await manager.reload({
        agentDir,
        vaultPath: vaultDir,
        projectTrusted: false
      })
      expect(resumeListeners.size).toBe(1)
      events.length = 0
      triggerResume()
      expect(events).toEqual([{ event: 'resumed', payload: { count: 1 } }])

      // Dispose clears all resume listeners so further resumes fire nothing
      await manager.dispose()
      expect(resumeListeners.size).toBe(0)
      events.length = 0
      triggerResume()
      expect(events).toEqual([])
    } finally {
      offEvent()
      await manager.dispose()
    }
  })

  it('exposes ctx.mcp to piframe.main backends, forwards to PiframeMcpPort, and handles unwired state', async () => {
    const extDir = path.join(agentDir, 'extensions', 'mcp-client-ext')
    mkdirSync(extDir, { recursive: true })
    writeFileSync(
      path.join(extDir, 'main.mjs'),
      `export default function activate(ctx) {
        ctx.registerRpc('listServers', () => ctx.mcp.listServers())
        ctx.registerRpc('listTools', ({ server, timeoutMs }) =>
          ctx.mcp.listTools(server, timeoutMs ? { timeoutMs } : undefined)
        )
        ctx.registerRpc('callTool', ({ server, tool, args, timeoutMs }) =>
          ctx.mcp.callTool(server, tool, args, timeoutMs ? { timeoutMs } : undefined)
        )
      }\n`,
      'utf8'
    )
    writeFileSync(
      path.join(extDir, 'package.json'),
      JSON.stringify({
        name: 'mcp-client-ext',
        piframe: { apiVersion: 1, main: './main.mjs' }
      }),
      'utf8'
    )

    const manager = new PiframeExtensionManager()
    try {
      await manager.reload({
        agentDir,
        vaultPath: vaultDir,
        projectTrusted: false
      })

      // 1. Unwired state: listServers returns [], listTools/callTool reject with MCP_UNAVAILABLE
      expect(await manager.callBackend('mcp-client-ext', 'listServers')).toEqual([])
      await expect(
        manager.callBackend('mcp-client-ext', 'listTools', { server: 'gcal' })
      ).rejects.toMatchObject({ code: 'MCP_UNAVAILABLE' })
      await expect(
        manager.callBackend('mcp-client-ext', 'callTool', {
          server: 'gcal',
          tool: 'list_events',
          args: { limit: 5 }
        })
      ).rejects.toMatchObject({ code: 'MCP_UNAVAILABLE' })
      expect((globalThis.__PIFRAME__ as Record<string, unknown> | undefined)?.mcp).toBeUndefined()

      // 2. Wired state: forwards calls to PiframeMcpPort
      const recordedCalls: unknown[] = []
      manager.setMcpPort({
        listServers: () => [
          {
            name: 'gcal',
            scope: 'global',
            enabled: true,
            transport: 'http',
            usesOAuth: true,
            hasStoredOAuthCredentials: true,
            description: 'Google Calendar'
          }
        ],
        listTools: async (serverName, options) => {
          recordedCalls.push({ kind: 'listTools', serverName, options })
          return [
            {
              name: 'list_events',
              description: 'List events',
              inputSchema: { type: 'object', properties: {} }
            }
          ]
        },
        callTool: async (serverName, toolName, args, options) => {
          recordedCalls.push({ kind: 'callTool', serverName, toolName, args, options })
          return {
            content: [{ type: 'text', text: JSON.stringify({ events: [] }) }]
          }
        }
      })

      expect(await manager.callBackend('mcp-client-ext', 'listServers')).toEqual([
        {
          name: 'gcal',
          scope: 'global',
          enabled: true,
          transport: 'http',
          usesOAuth: true,
          hasStoredOAuthCredentials: true,
          description: 'Google Calendar'
        }
      ])
      expect(
        await manager.callBackend('mcp-client-ext', 'listTools', {
          server: 'gcal',
          timeoutMs: 2500
        })
      ).toEqual([
        {
          name: 'list_events',
          description: 'List events',
          inputSchema: { type: 'object', properties: {} }
        }
      ])
      expect(
        await manager.callBackend('mcp-client-ext', 'callTool', {
          server: 'gcal',
          tool: 'list_events',
          args: { limit: 10 },
          timeoutMs: 3000
        })
      ).toEqual({
        content: [{ type: 'text', text: JSON.stringify({ events: [] }) }]
      })
      expect(recordedCalls).toEqual([
        { kind: 'listTools', serverName: 'gcal', options: { timeoutMs: 2500 } },
        {
          kind: 'callTool',
          serverName: 'gcal',
          toolName: 'list_events',
          args: { limit: 10 },
          options: { timeoutMs: 3000 }
        }
      ])
    } finally {
      await manager.dispose()
    }
  })

  it('wires ctx.mcp through PiSdkService respecting vault trust and detaches on dispose()', async () => {
    const extDir = path.join(agentDir, 'extensions', 'mcp-integration-ext')
    mkdirSync(extDir, { recursive: true })
    writeFileSync(
      path.join(extDir, 'main.mjs'),
      `export default function activate(ctx) {
        ctx.registerRpc('listServers', () => ctx.mcp.listServers())
        ctx.registerRpc('callMissing', () => ctx.mcp.callTool('missing', 'ping'))
      }\n`,
      'utf8'
    )
    writeFileSync(
      path.join(extDir, 'package.json'),
      JSON.stringify({
        name: 'mcp-integration-ext',
        piframe: { apiVersion: 1, main: './main.mjs' }
      }),
      'utf8'
    )

    writeFileSync(
      path.join(agentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          'global-srv': {
            url: 'https://global.example.com/mcp'
          }
        }
      }),
      'utf8'
    )
    writeFileSync(
      path.join(vaultDir, '.pi', 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          'project-srv': {
            url: 'https://project.example.com/mcp'
          }
        }
      }),
      'utf8'
    )

    const piframeHomeDir = path.join(tempDir, 'piframe-home')
    const vm = new VaultManager({ piframeHomeDir })
    vm.open(vaultDir)
    const authManager = new PiAuthManager({ agentDir })
    const manager = new PiframeExtensionManager({ piframeHomeDir })
    const service = new PiSdkService(vm, {
      authManager,
      extensionManager: manager,
      agentDir
    })

    try {
      await manager.reload({
        agentDir,
        piframeHomeDir,
        vaultPath: vaultDir,
        projectTrusted: false
      })

      // Untrusted vault: global server appears, project server does not
      const untrustedServers = await manager.callBackend('mcp-integration-ext', 'listServers')
      expect(untrustedServers).toEqual([
        {
          name: 'global-srv',
          scope: 'global',
          enabled: true,
          transport: 'http',
          usesOAuth: true,
          hasStoredOAuthCredentials: false
        }
      ])

      // Trust vault: project server now appears
      await service.setVaultTrust('approved')
      const trustedServers = await manager.callBackend('mcp-integration-ext', 'listServers')
      expect(trustedServers).toEqual([
        {
          name: 'global-srv',
          scope: 'global',
          enabled: true,
          transport: 'http',
          usesOAuth: true,
          hasStoredOAuthCredentials: false
        },
        {
          name: 'project-srv',
          scope: 'project',
          enabled: true,
          transport: 'http',
          usesOAuth: true,
          hasStoredOAuthCredentials: false
        }
      ])

      // Dispose detaches the port cleanly
      await service.dispose()
      expect(await manager.callBackend('mcp-integration-ext', 'listServers')).toEqual([])
      await expect(
        manager.callBackend('mcp-integration-ext', 'callMissing')
      ).rejects.toMatchObject({ code: 'MCP_UNAVAILABLE' })
    } finally {
      await service.dispose()
      await manager.dispose()
      await authManager.dispose()
      vm.close()
    }
  })
})
