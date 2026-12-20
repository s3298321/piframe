import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SketchColors, SketchData, VaultWatchEvent } from '../../src/shared/types'
import {
  createPiframeAssetHandler,
  MAX_IMAGE_BYTES,
  ORPHAN_GRACE_MS,
  PIFRAME_ASSET_SCHEME_PRIVILEGE,
  pruneVaultOrphanAssets,
  readVaultSketch,
  registerPiframeAssetProtocol,
  saveVaultImage,
  saveVaultSketch,
  VaultManager
} from '../../src/main/vault'

const SAMPLE_SKETCH: SketchData = {
  version: 1,
  width: 450,
  height: 300,
  marks: [
    { kind: 'brush', width: 3, points: [[10, 20], [30, 40], [50, 35]] },
    { kind: 'rectangle', width: 2, points: [[100, 100], [200, 160]] },
    { kind: 'circle', width: 2, points: [[220, 100], [280, 160]] },
    { kind: 'arrow', width: 4, points: [[50, 200], [180, 240]] }
  ]
}

const SAMPLE_COLORS: SketchColors = {
  background: '#252525',
  brush: '#ffffff'
}

describe('vault/assets, protocol & VaultManager integration', () => {
  let tempDir: string
  let vaultDir: string
  let outsideDir: string
  let userDataDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-mgr-'))
    vaultDir = path.join(tempDir, 'my-vault')
    outsideDir = path.join(tempDir, 'outside')
    userDataDir = path.join(tempDir, 'user-data')
    mkdirSync(vaultDir, { recursive: true })
    mkdirSync(outsideDir, { recursive: true })
    mkdirSync(userDataDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  describe('assets (images, sketches, orphan pruning)', () => {
    it('saves images atomically, sniffs magic bytes, and rejects oversized or invalid MIME', () => {
      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
      const savedPng = saveVaultImage(vaultDir, '.assets', pngBytes)
      expect(savedPng).toMatch(/^\.assets\/[0-9a-f-]{36}\.png$/)
      expect(readFileSync(path.join(vaultDir, savedPng))).toEqual(Buffer.from(pngBytes))

      const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00])
      const savedJpg = saveVaultImage(vaultDir, 'attachments', jpgBytes, 'image/jpeg')
      expect(savedJpg).toMatch(/^attachments\/[0-9a-f-]{36}\.jpg$/)

      expect(() => saveVaultImage(vaultDir, '.assets', new Uint8Array(0), 'image/png')).toThrow()
      expect(() =>
        saveVaultImage(vaultDir, '.assets', new Uint8Array([1, 2, 3]), 'text/html')
      ).toThrow()
      expect(() =>
        saveVaultImage(vaultDir, '.assets', new Uint8Array(MAX_IMAGE_BYTES + 1), 'image/png')
      ).toThrow()
    })

    it('round-trips sketch SVGs with immutable versioning and supports legacy opencourse-sketch metadata', () => {
      const path1 = saveVaultSketch(vaultDir, '.assets', '', SAMPLE_SKETCH, SAMPLE_COLORS)
      expect(path1).toMatch(/^\.assets\/[0-9a-f-]{36}\.sketch\.svg$/)

      const svg1 = readFileSync(path.join(vaultDir, path1), 'utf8')
      expect(svg1).toContain('<metadata id="piframe-sketch">')
      expect(readVaultSketch(vaultDir, path1)).toEqual(SAMPLE_SKETCH)

      // Saving again produces a NEW immutable version without overwriting path1.
      const updatedSketch: SketchData = {
        ...SAMPLE_SKETCH,
        marks: SAMPLE_SKETCH.marks.slice(0, 2)
      }
      const path2 = saveVaultSketch(vaultDir, '.assets', path1, updatedSketch, SAMPLE_COLORS)
      expect(path2).not.toBe(path1)
      expect(readVaultSketch(vaultDir, path1)).toEqual(SAMPLE_SKETCH)
      expect(readVaultSketch(vaultDir, path2)).toEqual(updatedSketch)

      // Fresh staged <assetsDir>/<uuid>.sketch.svg paths are written directly without remapping,
      // while saving to that same path a second time still mints a new immutable UUID.
      const stagedPath = '.assets/11111111-2222-3333-4444-555555555555.sketch.svg'
      const savedStaged = saveVaultSketch(vaultDir, '.assets', stagedPath, SAMPLE_SKETCH, SAMPLE_COLORS)
      expect(savedStaged).toBe(stagedPath)
      expect(readVaultSketch(vaultDir, stagedPath)).toEqual(SAMPLE_SKETCH)

      const savedStagedAgain = saveVaultSketch(
        vaultDir,
        '.assets',
        stagedPath,
        updatedSketch,
        SAMPLE_COLORS
      )
      expect(savedStagedAgain).not.toBe(stagedPath)
      expect(readVaultSketch(vaultDir, stagedPath)).toEqual(SAMPLE_SKETCH)
      expect(readVaultSketch(vaultDir, savedStagedAgain)).toEqual(updatedSketch)

      // Legacy opencourse-sketch compatibility.
      const legacyPath = '.assets/legacy.sketch.svg'
      writeFileSync(
        path.join(vaultDir, legacyPath),
        `<svg xmlns="http://www.w3.org/2000/svg" width="450" height="300"><metadata id="opencourse-sketch">${JSON.stringify(SAMPLE_SKETCH)}</metadata></svg>`,
        'utf8'
      )
      expect(readVaultSketch(vaultDir, legacyPath)).toEqual(SAMPLE_SKETCH)

      // Rejects XSS/invalid colors and traversal.
      expect(() =>
        saveVaultSketch(vaultDir, '.assets', '', SAMPLE_SKETCH, {
          background: 'red"/><script>alert(1)</script>',
          brush: '#fff'
        })
      ).toThrow()
      expect(() =>
        saveVaultSketch(vaultDir, '.assets', '../escape.svg', SAMPLE_SKETCH, SAMPLE_COLORS)
      ).toThrow()
    })

    it('prunes unreferenced orphan assets older than 24 hours while preserving referenced and recent files', () => {
      mkdirSync(path.join(vaultDir, 'notes'), { recursive: true })
      const referencedAsset = saveVaultSketch(vaultDir, '.assets', '', SAMPLE_SKETCH, SAMPLE_COLORS)
      const oldOrphan = saveVaultSketch(vaultDir, '.assets', '', SAMPLE_SKETCH, SAMPLE_COLORS)
      const recentOrphan = saveVaultImage(
        vaultDir,
        '.assets',
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]),
        'image/png'
      )

      writeFileSync(
        path.join(vaultDir, 'notes/page.md'),
        `# Page\n![diagram](../${referencedAsset})\n`,
        'utf8'
      )

      // Backdate referencedAsset AND oldOrphan to 48 hours ago.
      const oldDate = new Date(Date.now() - ORPHAN_GRACE_MS * 2)
      utimesSync(path.join(vaultDir, referencedAsset), oldDate, oldDate)
      utimesSync(path.join(vaultDir, oldOrphan), oldDate, oldDate)

      const { removedCount } = pruneVaultOrphanAssets(vaultDir, '.assets')
      expect(removedCount).toBe(1)
      expect(existsSync(path.join(vaultDir, referencedAsset))).toBe(true)
      expect(existsSync(path.join(vaultDir, recentOrphan))).toBe(true)
      expect(existsSync(path.join(vaultDir, oldOrphan))).toBe(false)
    })
  })

  describe('protocol (piframe-asset://vault/...)', () => {
    it('serves vault assets with MIME headers, supports byte ranges, and blocks traversal & .piframe', async () => {
      mkdirSync(path.join(vaultDir, '.piframe'), { recursive: true })
      writeFileSync(path.join(vaultDir, '.piframe/secret.db'), 'sqlite', 'utf8')
      writeFileSync(path.join(vaultDir, 'sample.mp4'), '0123456789abcdefghij', 'utf8')
      const outsideSecret = path.join(outsideDir, 'secret.png')
      writeFileSync(outsideSecret, 'nope', 'utf8')
      symlinkSync(outsideSecret, path.join(vaultDir, 'escape.png'))

      let activeVault: string | null = vaultDir
      const handler = createPiframeAssetHandler(() => activeVault)

      // Full response (including CORS headers for file:// renderer fetches such as pdfjs-dist).
      const fullRes = await handler(new Request('piframe-asset://vault/sample.mp4'))
      expect(fullRes.status).toBe(200)
      expect(fullRes.headers.get('content-type')).toBe('video/mp4')
      expect(fullRes.headers.get('x-content-type-options')).toBe('nosniff')
      expect(fullRes.headers.get('access-control-allow-origin')).toBe('*')
      expect(fullRes.headers.get('access-control-expose-headers')).toContain('Content-Range')
      expect(await fullRes.text()).toBe('0123456789abcdefghij')

      // CORS preflight OPTIONS and HEAD requests.
      const optionsRes = await handler(
        new Request('piframe-asset://vault/sample.mp4', { method: 'OPTIONS' })
      )
      expect(optionsRes.status).toBe(204)
      expect(optionsRes.headers.get('access-control-allow-origin')).toBe('*')
      expect(optionsRes.headers.get('access-control-allow-headers')).toContain('Range')

      const headRes = await handler(
        new Request('piframe-asset://vault/sample.mp4', { method: 'HEAD' })
      )
      expect(headRes.status).toBe(200)
      expect(headRes.headers.get('content-length')).toBe('20')
      expect(headRes.headers.get('access-control-allow-origin')).toBe('*')

      // Partial range response.
      const rangeRes = await handler(
        new Request('piframe-asset://vault/sample.mp4', { headers: { range: 'bytes=4-9' } })
      )
      expect(rangeRes.status).toBe(206)
      expect(rangeRes.headers.get('content-range')).toBe('bytes 4-9/20')
      expect(rangeRes.headers.get('access-control-allow-origin')).toBe('*')
      expect(await rangeRes.text()).toBe('456789')

      // Out-of-bounds range -> 416.
      const badRangeRes = await handler(
        new Request('piframe-asset://vault/sample.mp4', { headers: { range: 'bytes=100-200' } })
      )
      expect(badRangeRes.status).toBe(416)

      // Blocked paths -> 403.
      expect((await handler(new Request('piframe-asset://vault/.piframe/secret.db'))).status).toBe(403)
      expect(
        (await handler(new Request('piframe-asset://vault/%2e%2e%2foutside%2fsecret.png'))).status
      ).toBe(403)
      expect((await handler(new Request('piframe-asset://vault/escape.png'))).status).toBe(403)

      // Missing file -> 404.
      expect((await handler(new Request('piframe-asset://vault/missing.png'))).status).toBe(404)

      // No active vault -> 404.
      activeVault = null
      expect((await handler(new Request('piframe-asset://vault/sample.mp4'))).status).toBe(404)

      // Scheme privilege and register helper.
      expect(PIFRAME_ASSET_SCHEME_PRIVILEGE.scheme).toBe('piframe-asset')
      expect(PIFRAME_ASSET_SCHEME_PRIVILEGE.privileges.corsEnabled).toBe(true)
      expect(PIFRAME_ASSET_SCHEME_PRIVILEGE.privileges.stream).toBe(true)

      let registeredScheme: string | null = null
      registerPiframeAssetProtocol(
        () => vaultDir,
        {
          handle: (scheme) => {
            registeredScheme = scheme
          }
        }
      )
      expect(registeredScheme).toBe('piframe-asset')
    })
  })

  describe('VaultManager', () => {
    let manager: VaultManager

    beforeEach(() => {
      manager = new VaultManager({ userDataDir, watchDebounceMs: 40 })
    })

    afterEach(() => {
      manager.close()
    })

    it('opens a vault, persists recent vaults, manages context/nav/sessions, and syncs renames', () => {
      writeFileSync(path.join(vaultDir, 'intro.md'), '# Intro', 'utf8')
      writeFileSync(path.join(vaultDir, 'private.md'), '# Private', 'utf8')

      const state = manager.open(vaultDir)
      expect(state.vault.name).toBe('my-vault')
      expect(state.settings.assetsDir).toBe('.assets')
      expect(state.contextScope.entries).toEqual([])
      expect(state.tree.map((n) => n.name)).toEqual(['intro.md', 'private.md'])

      // Recent vaults persisted.
      expect(manager.getRecent()).toHaveLength(1)
      expect(manager.getRecent()[0]!.name).toBe('my-vault')

      // Navigation & active file reflect context dynamically.
      manager.setActiveFile('intro.md')
      manager.setActiveFile('private.md')
      expect(manager.getActiveFile()).toEqual({ path: 'private.md', inContext: false })
      expect(manager.getNavigationHistory(10).map((e) => ({ path: e.path, inContext: e.inContext }))).toEqual([
        { path: 'private.md', inContext: false },
        { path: 'intro.md', inContext: false }
      ])

      const contextEvents: number[] = []
      const unsub = manager.onContextChanged((scope) => {
        contextEvents.push(scope.resolvedFiles.length)
      })

      manager.addPathToContext('intro.md')
      expect(contextEvents).toEqual([1])
      expect(manager.getNavigationHistory(10).find((e) => e.path === 'intro.md')?.inContext).toBe(true)
      expect(manager.getNavigationHistory(10).find((e) => e.path === 'private.md')?.inContext).toBe(false)

      // Renaming active file updates activeFilePath and navigation history.
      manager.rename('private.md', 'journal.md')
      expect(manager.getActiveFile()).toEqual({ path: 'journal.md', inContext: false })
      expect(manager.getNavigationHistory(10)[0]!.path).toBe('journal.md')

      // Deleting active file clears activeFilePath.
      manager.delete('journal.md')
      expect(manager.getActiveFile()).toBeNull()

      // Session metadata works through manager.
      manager.upsertSessionMeta({
        id: 's1',
        sessionFile: path.join(vaultDir, '.piframe/sessions/s1.jsonl'),
        title: 'Chat 1',
        createdAt: 100,
        updatedAt: 200,
        provider: null,
        modelId: null,
        thinkingLevel: 'medium'
      })
      expect(manager.listSessionMeta()).toHaveLength(1)
      expect(manager.deleteSessionMeta('s1')).toBe(true)

      unsub()
    })

    it('emits watch events on external file edits and AI modifications, while ignoring .piframe writes', async () => {
      writeFileSync(path.join(vaultDir, 'watch-me.md'), 'initial', 'utf8')
      manager.open(vaultDir)

      const events: VaultWatchEvent[] = []
      const unsub = manager.onWatchEvent((event) => {
        events.push(event)
      })

      // onFilesModifiedByAi emits immediately.
      manager.onFilesModifiedByAi(['watch-me.md'])
      expect(events.some((e) => e.type === 'file-changed' && e.path === 'watch-me.md')).toBe(true)
      expect(events.some((e) => e.type === 'tree-changed')).toBe(true)

      events.length = 0

      // Writing inside .piframe must NOT emit watch events.
      writeFileSync(path.join(vaultDir, '.piframe/internal.txt'), 'internal', 'utf8')
      await new Promise((resolve) => setTimeout(resolve, 120))
      expect(events.filter((e) => e.path?.startsWith('.piframe'))).toEqual([])

      // External edit to a real vault file triggers debounced watcher event.
      writeFileSync(path.join(vaultDir, 'watch-me.md'), 'updated externally', 'utf8')
      await new Promise((resolve) => setTimeout(resolve, 250))
      expect(events.some((e) => e.type === 'file-changed' && e.path === 'watch-me.md')).toBe(true)

      unsub()
    })

    it('supports revealInFinder via injected callback and rejects traversal', () => {
      const revealed: string[] = []
      const customManager = new VaultManager({
        userDataDir,
        showItemInFolder: (fullPath) => {
          revealed.push(fullPath)
        }
      })
      try {
        writeFileSync(path.join(vaultDir, 'doc.md'), 'hi', 'utf8')
        customManager.open(vaultDir)
        customManager.revealInFinder('doc.md')
        expect(revealed).toHaveLength(1)
        expect(revealed[0]!.endsWith(path.join('my-vault', 'doc.md'))).toBe(true)

        customManager.revealInFinder('')
        expect(revealed).toHaveLength(2)
        expect(revealed[1]!.endsWith('my-vault')).toBe(true)

        expect(() => customManager.revealInFinder('../outside')).toThrow()
        expect(() => customManager.revealInFinder('.piframe/piframe.db')).toThrow()
      } finally {
        customManager.close()
      }
    })
  })
})
