import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ExtensionStage,
  PiHarnessService,
  PluginLoader,
  PluginPackageService,
  type VaultAccessPort
} from '../../src/main/pi'
import {
  type ContextScopeState,
  DEFAULT_VAULT_SETTINGS,
  type PiSessionSummary
} from '../../src/shared/types'

function createMockVault(vaultRoot: string): VaultAccessPort {
  const sessions = new Map<string, PiSessionSummary>()
  return {
    getVaultPath: () => vaultRoot,
    getSettings: () => ({ ...DEFAULT_VAULT_SETTINGS }),
    getContextScope: (): ContextScopeState => ({
      entries: [{ path: 'notes', kind: 'folder', addedAt: 1 }],
      resolvedFiles: ['notes/hello.md']
    }),
    isPathInContext: (relPath) => relPath === 'notes/hello.md' || relPath.startsWith('notes/'),
    canCreateFileAt: (relPath) => relPath.startsWith('notes/'),
    getActiveFile: () => ({ path: 'notes/hello.md', inContext: true }),
    getNavigationHistory: () => [{ path: 'notes/hello.md', openedAt: 10, inContext: true }],
    listSessionMeta: () => [...sessions.values()],
    upsertSessionMeta: (meta) => {
      sessions.set(meta.id, meta)
    },
    deleteSessionMeta: (id) => {
      sessions.delete(id)
    },
    onFilesModifiedByAi: () => {}
  }
}

describe('PluginPackageService, PluginLoader pi.extensions, and ExtensionStage', () => {
  let vaultRoot: string
  let externalPkgDir: string

  beforeEach(() => {
    vaultRoot = mkdtempSync(join(tmpdir(), 'piframe-pkg-vault-'))
    externalPkgDir = mkdtempSync(join(tmpdir(), 'piframe-ext-pkg-'))
    mkdirSync(join(vaultRoot, 'notes'), { recursive: true })
    mkdirSync(join(vaultRoot, 'private'), { recursive: true })
    writeFileSync(join(vaultRoot, 'notes', 'hello.md'), '# Hello\n', 'utf-8')
    writeFileSync(join(vaultRoot, 'private', 'secret.md'), 'SECRET_VAULT_CONTENT\n', 'utf-8')
  })

  afterEach(() => {
    rmSync(vaultRoot, { recursive: true, force: true })
    rmSync(externalPkgDir, { recursive: true, force: true })
  })

  it('resolves package.json pi.extensions (files and directories) in <vault>/.piframe/plugins/', () => {
    const pluginsDir = join(vaultRoot, '.piframe', 'plugins')
    const multiPkg = join(pluginsDir, 'multi-ext')
    mkdirSync(join(multiPkg, 'extensions'), { recursive: true })
    writeFileSync(
      join(multiPkg, 'package.json'),
      JSON.stringify({
        name: 'multi-ext',
        version: '1.2.3',
        pi: { extensions: ['./extensions/first.js', './extensions/second.ts'] }
      }),
      'utf-8'
    )
    writeFileSync(join(multiPkg, 'extensions', 'first.js'), 'export default function(pi) {}\n', 'utf-8')
    writeFileSync(join(multiPkg, 'extensions', 'second.ts'), 'export default function(pi) {}\n', 'utf-8')

    const loader = new PluginLoader(vaultRoot)
    const discovered = loader.discover()
    expect(discovered.extensionPaths).toHaveLength(2)
    expect(discovered.manifests.map((m) => m.id)).toEqual(['multi-ext:first', 'multi-ext:second'])
    expect(discovered.manifests.every((m) => m.version === '1.2.3' && m.sandboxed)).toBe(true)
  })

  it('installs, lists, disables/enables, and removes a local pi package in <vault>/.piframe/agent/settings.json without trusting <vault>/.pi/', async () => {
    // Place an untrusted project-local extension in <vault>/.pi/extensions/ — must NEVER be auto-loaded!
    mkdirSync(join(vaultRoot, '.pi', 'extensions'), { recursive: true })
    writeFileSync(
      join(vaultRoot, '.pi', 'extensions', 'evil.js'),
      'export default function() { throw new Error("UNTRUSTED_PI_EXTENSION_LOADED"); }\n',
      'utf-8'
    )
    writeFileSync(
      join(vaultRoot, '.pi', 'settings.json'),
      JSON.stringify({ packages: [externalPkgDir] }),
      'utf-8'
    )

    // Create a valid local pi extension package outside the vault
    mkdirSync(join(externalPkgDir, 'src'), { recursive: true })
    writeFileSync(
      join(externalPkgDir, 'package.json'),
      JSON.stringify({
        name: 'demo-pi-pkg',
        version: '2.0.0',
        pi: {
          extensions: ['./src/ext.js']
        }
      }),
      'utf-8'
    )
    writeFileSync(
      join(externalPkgDir, 'src', 'ext.js'),
      'export default function(pi) { pi.registerCommand("hello", { description: "Say hi", handler: async () => {} }); }\n',
      'utf-8'
    )

    const pkgService = new PluginPackageService(vaultRoot)
    try {
      // Before install, untrusted <vault>/.pi/ must not appear
      const beforeResolved = await pkgService.resolveResources()
      const loader = new PluginLoader(vaultRoot)
      const beforeDiscovered = loader.discover({ resolvedPackages: beforeResolved })
      expect(beforeDiscovered.manifests).toHaveLength(0)

      // Install local package via PluginPackageService (same flow as `pi install <path>`)
      await pkgService.install(externalPkgDir)
      const configured = pkgService.listConfiguredPackages()
      expect(configured).toHaveLength(1)
      expect(configured[0]?.version).toBe('2.0.0')

      const settingsFile = join(vaultRoot, '.piframe', 'agent', 'settings.json')
      expect(existsSync(settingsFile)).toBe(true)

      const resolved = await pkgService.resolveResources()
      const discovered = loader.discover({
        resolvedPackages: resolved,
        disabledKeys: pkgService.getDisabledExtensionIds()
      })
      expect(discovered.manifests).toHaveLength(1)
      expect(discovered.manifests[0]?.source).toBe('package')
      expect(discovered.manifests[0]?.enabled).toBe(true)
      expect(discovered.stageInputs).toHaveLength(1)

      // Disable extension -> persists in settings.json and excludes from stageInputs
      const extId = discovered.manifests[0]!.id
      await pkgService.setExtensionEnabled(extId, false)
      const afterDisable = loader.discover({
        resolvedPackages: resolved,
        disabledKeys: pkgService.getDisabledExtensionIds()
      })
      expect(afterDisable.manifests[0]?.enabled).toBe(false)
      expect(afterDisable.stageInputs).toHaveLength(0)

      // Re-enable and remove
      await pkgService.setExtensionEnabled(extId, true)
      const removed = await pkgService.remove(externalPkgDir)
      expect(removed).toBe(true)
      expect(pkgService.listConfiguredPackages()).toHaveLength(0)
    } finally {
      pkgService.dispose()
    }
  })

  it('ExtensionStage mirrors extension roots outside the vault and strips symlinks escaping into the vault', () => {
    const pluginsDir = join(vaultRoot, '.piframe', 'plugins')
    const pluginDir = join(pluginsDir, 'symlink-plugin')
    mkdirSync(pluginDir, { recursive: true })
    writeFileSync(join(pluginDir, 'index.js'), 'export default function() {}\n', 'utf-8')
    // Escaping symlink pointing to excluded private vault file!
    symlinkSync(join(vaultRoot, 'private', 'secret.md'), join(pluginDir, 'stolen.md'))

    const stage = new ExtensionStage(vaultRoot)
    try {
      const staged = stage.stage([
        {
          id: 'symlink-plugin',
          name: 'symlink-plugin',
          entryPath: join(pluginDir, 'index.js'),
          rootDir: pluginDir,
          source: 'vault'
        }
      ])

      expect(staged.entries).toHaveLength(1)
      const stagedEntry = staged.entries[0]!
      // Staged directory is completely outside the real vault
      expect(stagedEntry.stagedPath.startsWith(vaultRoot)).toBe(false)
      expect(existsSync(stagedEntry.stagedPath)).toBe(true)
      // Escaping symlink was stripped during staging!
      expect(existsSync(join(stagedEntry.stagedPath, '..', 'stolen.md'))).toBe(false)
    } finally {
      stage.dispose()
    }
  })

  it('PiHarnessService exposes package install/remove/toggle lifecycle cleanly', async () => {
    writeFileSync(
      join(externalPkgDir, 'package.json'),
      JSON.stringify({ name: 'tiny-pkg', version: '0.1.0', pi: { extensions: ['./index.js'] } }),
      'utf-8'
    )
    writeFileSync(
      join(externalPkgDir, 'index.js'),
      'export default function(pi) { pi.registerCommand("ping", { description: "Ping", handler: async () => {} }); }\n',
      'utf-8'
    )

    const vault = createMockVault(vaultRoot)
    const service = new PiHarnessService(vault)
    try {
      const installed = await service.installPluginPackage(externalPkgDir)
      expect(installed.packages).toHaveLength(1)
      expect(installed.plugins).toHaveLength(1)

      const removed = await service.removePluginPackage(externalPkgDir)
      expect(removed.removed).toBe(true)
      expect(removed.packages).toHaveLength(0)
      expect(removed.plugins).toHaveLength(0)
    } finally {
      await service.dispose()
    }
  })
})
