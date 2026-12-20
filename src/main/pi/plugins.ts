/**
 * Discovers vault-scoped pi extensions/plugins from `<vault>/.piframe/plugins/`.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import type { LoadExtensionsResult } from '@earendil-works/pi-coding-agent'
import type { PiframePluginManifest } from '../../shared/types'

const SUPPORTED_EXTS = new Set(['.ts', '.js', '.mjs'])
const INDEX_CANDIDATES = ['index.ts', 'index.js', 'index.mjs']

export interface DiscoveredPlugins {
  manifests: PiframePluginManifest[]
  extensionPaths: string[]
}

export class PluginLoader {
  private readonly pluginsDir: string
  private cached: DiscoveredPlugins = { manifests: [], extensionPaths: [] }

  constructor(vaultPath: string) {
    this.pluginsDir = join(vaultPath, '.piframe', 'plugins')
  }

  getPluginsDir(): string {
    return this.pluginsDir
  }

  discover(): DiscoveredPlugins {
    const manifests: PiframePluginManifest[] = []
    const extensionPaths: string[] = []

    if (!existsSync(this.pluginsDir)) {
      this.cached = { manifests, extensionPaths }
      return this.cached
    }

    let entries: string[]
    try {
      entries = readdirSync(this.pluginsDir).sort()
    } catch {
      this.cached = { manifests, extensionPaths }
      return this.cached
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
        manifests.push({
          id,
          name: id,
          path: fullPath,
          source: 'vault',
          enabled: true,
          tools: [],
          commands: []
        })
        extensionPaths.push(fullPath)
      } else if (st.isDirectory()) {
        const entryFile = this.resolveDirectoryEntry(fullPath)
        if (entryFile) {
          manifests.push({
            id: name,
            name,
            path: entryFile,
            source: 'vault',
            enabled: true,
            tools: [],
            commands: []
          })
          extensionPaths.push(entryFile)
        } else {
          manifests.push({
            id: name,
            name,
            path: fullPath,
            source: 'vault',
            enabled: false,
            tools: [],
            commands: [],
            error: 'No index.ts, index.js, or index.mjs entry point found.'
          })
        }
      }
    }

    this.cached = { manifests, extensionPaths }
    return this.cached
  }

  /**
   * Enrich discovered manifests with loaded tool/command names and load errors from pi's loader.
   */
  applyLoadResult(result: LoadExtensionsResult): PiframePluginManifest[] {
    const byPath = new Map(
      this.cached.manifests.map((m) => [resolve(m.path), { ...m, tools: [...m.tools], commands: [...m.commands] }])
    )

    for (const ext of result.extensions) {
      const target = byPath.get(resolve(ext.resolvedPath)) ?? byPath.get(resolve(ext.path))
      if (!target) continue
      target.tools = [...ext.tools.keys()]
      target.commands = [...ext.commands.keys()]
    }

    for (const err of result.errors) {
      const target = byPath.get(resolve(err.path))
      if (!target) continue
      target.enabled = false
      target.error = err.error
    }

    this.cached = {
      manifests: [...byPath.values()],
      extensionPaths: this.cached.extensionPaths
    }
    return this.cached.manifests
  }

  getManifests(): PiframePluginManifest[] {
    return this.cached.manifests
  }

  getExtensionPaths(): string[] {
    return this.cached.extensionPaths
  }

  private resolveDirectoryEntry(dirPath: string): string | null {
    const pkgPath = join(dirPath, 'package.json')
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as {
          main?: unknown
          pi?: { extensions?: unknown }
        }
        if (typeof pkg.main === 'string') {
          const candidate = resolve(dirPath, pkg.main)
          if (candidate.startsWith(resolve(dirPath)) && existsSync(candidate)) {
            return candidate
          }
        }
      } catch {
        // fall through to index candidates
      }
    }
    for (const candidate of INDEX_CANDIDATES) {
      const p = join(dirPath, candidate)
      if (existsSync(p)) return p
    }
    return null
  }
}
