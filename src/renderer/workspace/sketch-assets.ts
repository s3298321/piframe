import type { SketchColors, SketchData } from '@shared/types'
import {
  darkSketchColors,
  resolveRelativeAssetPath,
  sketchReferences,
  toRelativeAssetLink
} from '../../core/sketch'

/** Read active sketch surface & ink colors from root CSS custom properties. */
export function currentSketchColors(): SketchColors {
  if (typeof document === 'undefined') return darkSketchColors
  const css = getComputedStyle(document.documentElement)
  return {
    background: css.getPropertyValue('--sketch-background').trim() || darkSketchColors.background,
    brush: css.getPropertyValue('--sketch-brush').trim() || darkSketchColors.brush
  }
}

function normalizeAssetsDir(dir: string): string {
  const cleaned = dir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  return cleaned || '.assets'
}

/**
 * Immutable per-gesture sketch asset manager adapted for piframe vaults.
 * Each gesture stages a new `.sketch.svg` asset under `<assetsDir>/<uuid>.sketch.svg`
 * and writes a standard relative Markdown link from the current `.md` file.
 */
export class SketchAssets {
  private drafts = new Map<string, { model: SketchData; colors: SketchColors }>()
  private reads = new Map<string, Promise<SketchData> | SketchData>()
  private writes = new Map<string, Promise<string>>()
  private assetsDir: string

  constructor(
    private mdRelPath: string,
    assetsDir: string
  ) {
    this.assetsDir = normalizeAssetsDir(assetsDir)
  }

  setAssetsDir(assetsDir: string): void {
    this.assetsDir = normalizeAssetsDir(assetsDir)
  }

  setFilePath(mdRelPath: string): void {
    this.mdRelPath = mdRelPath
  }

  private resolveKey(linkOrRelPath: string): string | null {
    return resolveRelativeAssetPath(this.mdRelPath, linkOrRelPath)
  }

  /** Stage a new immutable sketch version and return its relative Markdown link target. */
  stage(model: SketchData): string {
    const vaultRelPath = `${this.assetsDir}/${crypto.randomUUID()}.sketch.svg`
    this.drafts.set(vaultRelPath, { model, colors: currentSketchColors() })
    return toRelativeAssetLink(this.mdRelPath, vaultRelPath)
  }

  /** Synchronously return a cached sketch model if staged or already loaded. */
  cached(linkTarget: string): SketchData | undefined {
    const key = this.resolveKey(linkTarget)
    if (!key) return undefined
    const value = this.drafts.get(key)?.model ?? this.reads.get(key)
    return value && 'version' in value ? value : undefined
  }

  /** Load a sketch model from disk via `window.piframe.assets.readSketch`. */
  load(linkTarget: string): Promise<SketchData> {
    const key = this.resolveKey(linkTarget)
    if (!key) return Promise.reject(new Error('Invalid sketch path.'))

    const cached = this.drafts.get(key)?.model ?? this.reads.get(key)
    if (cached) return Promise.resolve(cached)

    const task = window.piframe.assets
      .readSketch(key)
      .then((model) => {
        this.reads.set(key, model)
        return model
      })
      .catch((error) => {
        this.reads.delete(key)
        throw error
      })
    this.reads.set(key, task)
    return task
  }

  private persist(vaultRelPath: string): Promise<string> | undefined {
    const draft = this.drafts.get(vaultRelPath)
    if (!draft) return undefined
    let task = this.writes.get(vaultRelPath)
    if (!task) {
      task = window.piframe.assets
        .saveSketch(vaultRelPath, draft.model, draft.colors)
        .then((savedVaultRelPath) => {
          const finalPath = savedVaultRelPath || vaultRelPath
          this.drafts.delete(vaultRelPath)
          this.reads.set(vaultRelPath, draft.model)
          this.reads.set(finalPath, draft.model)
          return finalPath
        })
        .finally(() => {
          this.writes.delete(vaultRelPath)
        })
      this.writes.set(vaultRelPath, task)
    }
    return task
  }

  /**
   * Persist all staged sketches referenced in `markdown`.
   * Returns a map of `oldLinkTarget -> newLinkTarget` if the backend remapped any saved path.
   */
  async flush(markdown: string): Promise<Map<string, string>> {
    const remapped = new Map<string, string>()
    if (!this.drafts.size) return remapped

    const refs = [...sketchReferences(markdown)]
    await Promise.all(
      refs.map(async (linkTarget) => {
        const key = this.resolveKey(linkTarget)
        if (!key) return
        const task = this.persist(key)
        if (!task) return
        const savedPath = await task
        if (savedPath !== key) {
          remapped.set(linkTarget, toRelativeAssetLink(this.mdRelPath, savedPath))
        }
      })
    )
    return remapped
  }
}
