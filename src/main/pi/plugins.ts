/**
 * Discovers vault-scoped pi extensions/plugins from both:
 *   1. `<vault>/.piframe/plugins/` (single `.ts`/`.js`/`.mjs` files or directories with
 *      `package.json` `"pi": { "extensions": [...] }`, `"main"`, or `index.{ts,js,mjs}`)
 *   2. Vault-installed pi packages managed by `PluginPackageService` (`<vault>/.piframe/agent/`).
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import type { LoadExtensionsResult, ResolvedPaths } from '@earendil-works/pi-coding-agent'
import type { PiframePluginManifest } from '../../shared/types'
import type { ExtensionStageInput } from './extension-stage'

const SUPPORTED_EXTS = new Set(['.ts', '.js', '.mjs'])
const INDEX_CANDIDATES = ['index.ts', 'index.js', 'index.mjs']

export interface DiscoveredPlugins {
  manifests: PiframePluginManifest[]
  extensionPaths: string[]
  stageInputs: ExtensionStageInput[]
  packageSkillPaths: string[]
  packagePromptPaths: string[]
}

export interface ExtensionLoadSummary {
  path: string
  originalPath?: string
  tools: string[]
  commands: string[]
  warnings?: string[]
  error?: string
}

function readPackageVersion(dirPath: string): string | undefined {
  const pkgPath = join(dirPath, 'package.json')
  if (!existsSync(pkgPath)) return undefined
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { version?: unknown }
    return typeof pkg.version === 'string' ? pkg.version : undefined
  } catch {
    return undefined
  }
}

export class PluginLoader {
  private readonly pluginsDir: string
  private readonly agentDir: string
  private cached: DiscoveredPlugins = {
    manifests: [],
    extensionPaths: [],
    stageInputs: [],
    packageSkillPaths: [],
    packagePromptPaths: []
  }

  constructor(vaultPath: string) {
    this.pluginsDir = join(vaultPath, '.piframe', 'plugins')
    this.agentDir = join(vaultPath, '.piframe', 'agent')
  }

  getPluginsDir(): string {
    return this.pluginsDir
  }

  /**
   * Discover drop-in vault plugins in `<vault>/.piframe/plugins/` and optionally merge
   * resolved resources from `PluginPackageService`.
   */
  discover(options?: {
    resolvedPackages?: ResolvedPaths
    disabledKeys?: ReadonlySet<string>
  }): DiscoveredPlugins {
    const manifests: PiframePluginManifest[] = []
    const extensionPaths: string[] = []
    const stageInputs: ExtensionStageInput[] = []
    const seenResolved = new Set<string>()
    const disabled = options?.disabledKeys ?? new Set<string>()

    const addEntry = (
      manifest: PiframePluginManifest,
      stageInput?: ExtensionStageInput
    ): void => {
      const resolvedPath = resolve(manifest.path)
      if (seenResolved.has(resolvedPath)) return
      seenResolved.add(resolvedPath)

      const isDisabled = disabled.has(manifest.id) || disabled.has(resolvedPath)
      const effectiveEnabled = manifest.enabled && !isDisabled
      const finalManifest: PiframePluginManifest = {
        ...manifest,
        enabled: effectiveEnabled,
        sandboxed: true
      }
      manifests.push(finalManifest)
      if (effectiveEnabled && stageInput) {
        extensionPaths.push(manifest.path)
        stageInputs.push(stageInput)
      }
    }

    // 1. Installed pi packages from PluginPackageService (only package/user scope, never vault .pi/)
    const resolvedPackages = options?.resolvedPackages
    const packageSkillPaths: string[] = []
    const packagePromptPaths: string[] = []

    if (resolvedPackages) {
      const npmNodeModules = join(this.agentDir, 'npm', 'node_modules')
      for (const res of resolvedPackages.extensions) {
        if (!res.enabled) continue
        // Never auto-load project-scoped `<vault>/.pi/` resources
        if (res.metadata.scope === 'project') continue
        const fullPath = resolve(res.path)
        const pkgRoot = res.metadata.packageRoot ? resolve(res.metadata.packageRoot) : dirname(fullPath)
        const pkgSource = res.metadata.source !== 'auto' && res.metadata.source !== 'local'
          ? res.metadata.source
          : undefined
        const fileBase = basename(fullPath, extname(fullPath))
        const pkgName = pkgSource
          ? pkgSource.replace(/^(npm|git):/, '')
          : basename(pkgRoot)
        const id = pkgSource ? `pkg:${pkgSource}:${fileBase}` : `agent:${fileBase}`
        const displayName =
          fileBase === 'index' ? pkgName : `${pkgName} (${fileBase})`
        const inNpmDir = fullPath.startsWith(resolve(join(this.agentDir, 'npm')))

        addEntry(
          {
            id,
            name: displayName,
            path: fullPath,
            source: 'package',
            packageSource: pkgSource,
            version: readPackageVersion(pkgRoot),
            sandboxed: true,
            enabled: true,
            tools: [],
            commands: []
          },
          {
            id,
            name: displayName,
            entryPath: fullPath,
            rootDir: pkgRoot,
            sharedNodeModulesDir: inNpmDir && existsSync(npmNodeModules) ? npmNodeModules : undefined,
            source: 'package',
            packageSource: pkgSource
          }
        )
      }

      // Report package install failures as visible manifests with errors
      for (const failure of resolvedPackages.installFailures ?? []) {
        manifests.push({
          id: `pkg-err:${failure.source}`,
          name: failure.source,
          path: failure.source,
          source: 'package',
          packageSource: failure.source,
          sandboxed: true,
          enabled: false,
          tools: [],
          commands: [],
          error: failure.message
        })
      }

      // Collect skills & prompt templates explicitly provided by installed packages (never vault root)
      for (const skill of resolvedPackages.skills) {
        if (skill.enabled && skill.metadata.scope === 'user' && skill.metadata.origin === 'package') {
          packageSkillPaths.push(skill.path)
        }
      }
      for (const prompt of resolvedPackages.prompts) {
        if (prompt.enabled && prompt.metadata.scope === 'user' && prompt.metadata.origin === 'package') {
          packagePromptPaths.push(prompt.path)
        }
      }
    }

    // 2. Drop-in vault plugins in `<vault>/.piframe/plugins/`
    if (existsSync(this.pluginsDir)) {
      let entries: string[] = []
      try {
        entries = readdirSync(this.pluginsDir).sort()
      } catch {
        entries = []
      }

      for (const name of entries) {
        if (name.startsWith('.')) continue
        const fullPath = join(this.pluginsDir, name)
        let st
        try {
          st = statSync(fullPath)
        } catch {
          continue
        }

        if (st.isFile() && SUPPORTED_EXTS.has(extname(name).toLowerCase())) {
          const id = basename(name, extname(name))
          addEntry(
            {
              id,
              name: id,
              path: fullPath,
              source: 'vault',
              sandboxed: true,
              enabled: true,
              tools: [],
              commands: []
            },
            {
              id,
              name: id,
              entryPath: fullPath,
              rootDir: dirname(fullPath),
              source: 'vault'
            }
          )
        } else if (st.isDirectory()) {
          const entryFiles = this.resolveDirectoryEntries(fullPath)
          const version = readPackageVersion(fullPath)
          if (entryFiles.length > 0) {
            for (let i = 0; i < entryFiles.length; i++) {
              const entryFile = entryFiles[i]!
              const fileBase = basename(entryFile, extname(entryFile))
              const id = entryFiles.length === 1 ? name : `${name}:${fileBase}`
              const displayName = entryFiles.length === 1 ? name : `${name} (${fileBase})`
              addEntry(
                {
                  id,
                  name: displayName,
                  path: entryFile,
                  source: 'vault',
                  version,
                  sandboxed: true,
                  enabled: true,
                  tools: [],
                  commands: []
                },
                {
                  id,
                  name: displayName,
                  entryPath: entryFile,
                  rootDir: fullPath,
                  source: 'vault'
                }
              )
            }
          } else {
            manifests.push({
              id: name,
              name,
              path: fullPath,
              source: 'vault',
              version,
              sandboxed: true,
              enabled: false,
              tools: [],
              commands: [],
              error: 'No index.ts, index.js, or index.mjs entry point (or package.json pi.extensions/main) found.'
            })
          }
        }
      }
    }

    this.cached = {
      manifests,
      extensionPaths,
      stageInputs,
      packageSkillPaths,
      packagePromptPaths
    }
    return this.cached
  }

  /**
   * Enrich discovered manifests with loaded tool/command names and load errors from pi's loader.
   */
  applyLoadResult(result: LoadExtensionsResult): PiframePluginManifest[] {
    const summaries: ExtensionLoadSummary[] = [
      ...result.extensions.map((ext) => ({
        path: ext.resolvedPath || ext.path,
        tools: [...ext.tools.keys()],
        commands: [...ext.commands.keys()]
      })),
      ...result.errors.map((err) => ({
        path: err.path,
        tools: [],
        commands: [],
        error: err.error
      }))
    ]
    return this.applyLoadSummaries(summaries)
  }

  /**
   * Enrich discovered manifests with load summaries reported by the sandboxed extension host.
   */
  applyLoadSummaries(summaries: ExtensionLoadSummary[]): PiframePluginManifest[] {
    const byPath = new Map(
      this.cached.manifests.map((m) => [
        resolve(m.path),
        {
          ...m,
          tools: [...m.tools],
          commands: [...m.commands],
          warnings: m.warnings ? [...m.warnings] : undefined
        }
      ])
    )

    for (const summary of summaries) {
      const target =
        (summary.originalPath ? byPath.get(resolve(summary.originalPath)) : undefined) ??
        byPath.get(resolve(summary.path))
      if (!target) continue
      if (summary.error) {
        target.enabled = false
        target.error = summary.error
      } else {
        target.tools = [...summary.tools]
        target.commands = [...summary.commands]
        target.error = undefined
      }
      if (summary.warnings && summary.warnings.length > 0) {
        target.warnings = [...summary.warnings]
      }
    }

    this.cached = {
      ...this.cached,
      manifests: [...byPath.values()]
    }
    return this.cached.manifests
  }

  getManifests(): PiframePluginManifest[] {
    return this.cached.manifests
  }

  getExtensionPaths(): string[] {
    return this.cached.extensionPaths
  }

  getStageInputs(): ExtensionStageInput[] {
    return this.cached.stageInputs
  }

  getPackageSkillPaths(): string[] {
    return this.cached.packageSkillPaths
  }

  getPackagePromptPaths(): string[] {
    return this.cached.packagePromptPaths
  }

  /**
   * Resolve extension entry points from a directory, matching upstream pi's resolution order:
   * 1. `package.json` `"pi": { "extensions": [...] }` (files or subdirs containing extension files)
   * 2. `package.json` `"main"`
   * 3. `index.ts`, `index.js`, or `index.mjs`
   */
  private resolveDirectoryEntries(dirPath: string): string[] {
    const dirResolved = resolve(dirPath)
    const pkgPath = join(dirPath, 'package.json')
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as {
          main?: unknown
          pi?: { extensions?: unknown }
        }
        // 1. Check pi.extensions manifest entries
        if (pkg.pi && Array.isArray(pkg.pi.extensions)) {
          const found: string[] = []
          for (const rawEntry of pkg.pi.extensions) {
            if (typeof rawEntry !== 'string' || !rawEntry.trim()) continue
            const candidate = resolve(dirResolved, rawEntry)
            if (!candidate.startsWith(dirResolved) || !existsSync(candidate)) continue
            let st
            try {
              st = statSync(candidate)
            } catch {
              continue
            }
            if (st.isFile() && SUPPORTED_EXTS.has(extname(candidate).toLowerCase())) {
              found.push(candidate)
            } else if (st.isDirectory()) {
              // Expand directory entries (one level or index file)
              let matchedIndex = false
              for (const idx of INDEX_CANDIDATES) {
                const idxPath = join(candidate, idx)
                if (existsSync(idxPath)) {
                  found.push(idxPath)
                  matchedIndex = true
                  break
                }
              }
              if (!matchedIndex) {
                for (const child of readdirSync(candidate).sort()) {
                  const childAbs = join(candidate, child)
                  try {
                    if (statSync(childAbs).isFile() && SUPPORTED_EXTS.has(extname(child).toLowerCase())) {
                      found.push(childAbs)
                    }
                  } catch {
                    continue
                  }
                }
              }
            }
          }
          if (found.length > 0) return found
        }

        // 2. Check package.json main
        if (typeof pkg.main === 'string') {
          const candidate = resolve(dirResolved, pkg.main)
          if (candidate.startsWith(dirResolved) && existsSync(candidate)) {
            return [candidate]
          }
        }
      } catch {
        // fall through to index candidates
      }
    }

    // 3. Fallback to index.{ts,js,mjs}
    for (const candidate of INDEX_CANDIDATES) {
      const p = join(dirPath, candidate)
      if (existsSync(p)) return [p]
    }
    return []
  }
}
