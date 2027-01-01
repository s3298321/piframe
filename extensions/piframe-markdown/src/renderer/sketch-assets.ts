import type { ExtensionFilesApi, SketchColors, SketchData } from '../shared/types'
import {
  darkSketchColors,
  decodeSketch,
  MAX_SKETCH_BYTES,
  normalizeAssetsDir,
  resolveRelativeAssetPath,
  sketchReferences,
  sketchSvg,
  toRelativeAssetLink
} from '../core/sketch'

/** Read active sketch surface & ink colors from root CSS custom properties. */
export function currentSketchColors(): SketchColors {
  if (typeof document === 'undefined') return darkSketchColors
  const css = getComputedStyle(document.documentElement)
  return {
    background: css.getPropertyValue('--sketch-background').trim() || darkSketchColors.background,
    brush: css.getPropertyValue('--sketch-brush').trim() || darkSketchColors.brush
  }
}

/**
 * Immutable per-gesture sketch asset manager backed by piframe's format-agnostic
 * `ctx.files` primitives (`readText` / `writeText` / `delete`).
 * Each gesture stages a new `.sketch.svg` asset under `<assetsDir>/<uuid>.sketch.svg`
 * and writes a standard relative Markdown link from the current `.md` file.
 * Tracks all versions created or superseded during the session so evicted rollbacks,
 * abandoned redo branches, and superseded versions on file close are deleted cleanly.
 */
export class SketchAssets {
  private drafts = new Map<string, { model: SketchData; colors: SketchColors }>()
  private reads = new Map<string, Promise<SketchData> | SketchData>()
  private writes = new Map<string, Promise<string>>()
  private onDisk = new Set<string>()
  private knownVersions = new Set<string>()
  private assetsDir: string

  constructor(
    private mdRelPath: string,
    assetsDir: string,
    private files: ExtensionFilesApi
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

  private referencedKeys(markdown: string): Set<string> {
    const keys = new Set<string>()
    for (const ref of sketchReferences(markdown)) {
      const key = this.resolveKey(ref)
      if (key) keys.add(key)
    }
    return keys
  }

  /** Record a pre-existing or superseded sketch version so it is eligible for rollback/close cleanup. */
  trackVersion(linkTarget: string): void {
    const key = this.resolveKey(linkTarget)
    if (!key) return
    this.knownVersions.add(key)
    if (!this.drafts.has(key)) {
      this.onDisk.add(key)
    }
  }

  /** Stage a new immutable sketch version and return its relative Markdown link target. */
  stage(model: SketchData): string {
    const projectRelPath = `${this.assetsDir}/${crypto.randomUUID()}.sketch.svg`
    this.drafts.set(projectRelPath, { model, colors: currentSketchColors() })
    this.knownVersions.add(projectRelPath)
    return toRelativeAssetLink(this.mdRelPath, projectRelPath)
  }

  /** Synchronously return a cached sketch model if staged or already loaded. */
  cached(linkTarget: string): SketchData | undefined {
    const key = this.resolveKey(linkTarget)
    if (!key) return undefined
    const value = this.drafts.get(key)?.model ?? this.reads.get(key)
    return value && 'version' in value ? value : undefined
  }

  /** Load a sketch model from disk via `ctx.files.readText`. */
  load(linkTarget: string): Promise<SketchData> {
    const key = this.resolveKey(linkTarget)
    if (!key) return Promise.reject(new Error('Invalid sketch path.'))

    const cached = this.drafts.get(key)?.model ?? this.reads.get(key)
    if (cached) return Promise.resolve(cached)

    const task = this.files
      .readText(key)
      .then((res) => {
        if (res.size > MAX_SKETCH_BYTES || res.content.length > MAX_SKETCH_BYTES) {
          throw new Error('Sketch file exceeds maximum supported size.')
        }
        const model = decodeSketch(res.content)
        this.reads.set(key, model)
        this.onDisk.add(key)
        return model
      })
      .catch((error) => {
        this.reads.delete(key)
        throw error
      })
    this.reads.set(key, task)
    return task
  }

  private persist(projectRelPath: string): Promise<string> | undefined {
    const draft = this.drafts.get(projectRelPath)
    if (!draft) return undefined
    let task = this.writes.get(projectRelPath)
    if (!task) {
      const svg = sketchSvg(draft.model, draft.colors, true)
      task = this.files
        .writeText(projectRelPath, svg, null)
        .then(() => {
          this.drafts.delete(projectRelPath)
          this.reads.set(projectRelPath, draft.model)
          this.onDisk.add(projectRelPath)
          this.knownVersions.add(projectRelPath)
          return projectRelPath
        })
        .finally(() => {
          this.writes.delete(projectRelPath)
        })
      this.writes.set(projectRelPath, task)
    }
    return task
  }

  private async deleteKeyIfUnused(key: string, referenced: ReadonlySet<string>): Promise<void> {
    if (referenced.has(key)) return
    this.drafts.delete(key)
    this.reads.delete(key)
    this.knownVersions.delete(key)

    const pendingWrite = this.writes.get(key)
    if (pendingWrite) {
      try {
        await pendingWrite
      } catch {
        // Ignore failed write; attempt cleanup below if it landed on disk.
      }
      this.drafts.delete(key)
      this.reads.delete(key)
      this.knownVersions.delete(key)
    }

    if (!this.onDisk.has(key)) return
    this.onDisk.delete(key)
    if (typeof this.files.delete !== 'function') return
    try {
      await this.files.delete(key)
    } catch {
      // Best-effort cleanup (file may already be missing).
    }
  }

  /**
   * Discard specific superseded sketch versions (e.g. evicted undo entries beyond the rollback limit
   * or abandoned redo branches after a new edit), deleting them from disk if persisted and not
   * still referenced anywhere in `currentMarkdown`.
   */
  async discard(linkTargets: Iterable<string>, currentMarkdown: string): Promise<void> {
    const referenced = this.referencedKeys(currentMarkdown)
    const keys = new Set<string>()
    for (const target of linkTargets) {
      const key = this.resolveKey(target)
      if (key && !referenced.has(key)) {
        keys.add(key)
      }
    }
    if (!keys.size) return
    await Promise.all([...keys].map((key) => this.deleteKeyIfUnused(key, referenced)))
  }

  /**
   * Delete every previous/superseded sketch version tracked during this editing session that is not
   * referenced in `currentMarkdown`, leaving only the active sketch file(s) on disk.
   */
  async cleanupUnused(currentMarkdown: string): Promise<void> {
    const referenced = this.referencedKeys(currentMarkdown)
    const candidates = new Set<string>([...this.knownVersions, ...this.drafts.keys()])
    const unused = [...candidates].filter((key) => !referenced.has(key))
    if (!unused.length) return
    await Promise.all(unused.map((key) => this.deleteKeyIfUnused(key, referenced)))
  }

  /**
   * Persist all staged sketches referenced in `markdown`.
   * Returns a map of `oldLinkTarget -> newLinkTarget` if any saved path was remapped.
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
