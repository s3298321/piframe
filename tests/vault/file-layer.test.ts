import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PiframeExtensionManager } from '../../src/main/extensions/manager'
import { createPiframeAssetHandler, VaultManager } from '../../src/main/vault'
import {
  ACTION_MAKE_FILE_PRIVATE,
  ACTION_MAKE_FOLDER_PRIVATE,
  PrivateFileLayer
} from '../../extensions/piframe-private/src/main/private-layer'

const FAST_SCRYPT = { N: 16_384, r: 8, p: 1, dkLen: 32 }

describe('VaultManager + VaultFileLayer + piframe-asset:// integration', () => {
  let vaultDir: string
  let userDataDir: string
  let vm: VaultManager
  let layer: PrivateFileLayer

  beforeEach(() => {
    vaultDir = mkdtempSync(path.join(tmpdir(), 'piframe-fl-vault-'))
    userDataDir = mkdtempSync(path.join(tmpdir(), 'piframe-fl-userdata-'))
    vm = new VaultManager({ piframeHomeDir: userDataDir })
    layer = new PrivateFileLayer({ kdfParams: FAST_SCRYPT })
    vm.open(vaultDir)
    vm.setFileLayer(Object.assign(layer, { extensionId: 'piframe-private', promptEntryUrl: null }))
  })

  afterEach(() => {
    vm.close()
    layer.dispose()
    rmSync(vaultDir, { recursive: true, force: true })
    rmSync(userDataDir, { recursive: true, force: true })
  })

  it('transparently serves private files through VaultManager and piframe-asset:// with no-store & range support', async () => {
    writeFileSync(path.join(vaultDir, 'report.md'), '# Private Report', 'utf8')
    const pdfPayload = Buffer.from('%PDF-1.7\n0123456789abcdefghijklmnopqrstuvwxyz', 'utf8')
    writeFileSync(path.join(vaultDir, 'scan.pdf'), pdfPayload)

    layer.setupPassword(vaultDir, 'vault-pass')
    expect(await vm.runNodeContextAction(ACTION_MAKE_FILE_PRIVATE, 'report.md')).toEqual({
      status: 'ok'
    })
    expect(await vm.runNodeContextAction(ACTION_MAKE_FILE_PRIVATE, 'scan.pdf')).toEqual({
      status: 'ok'
    })

    // Tree contains only the logical encrypted files with lock badges (zero .piframe/ directory)
    const tree = vm.getTree()
    expect(tree.map((n) => ({ path: n.path, badge: n.badge, protected: n.protected }))).toEqual([
      { path: 'report.md', badge: 'lock', protected: true },
      { path: 'scan.pdf', badge: 'lock', protected: true }
    ])
    expect(tree[0]!.contextActions?.[0]?.label).toBe('Make Non-Private')

    // Normal VaultManager read/write works transparently
    const text = vm.readText('report.md')
    expect(text.content).toBe('# Private Report')
    const writeRes = vm.writeText('report.md', '# Updated Private Report', text.hash)
    expect(writeRes.status).toBe('ok')
    expect(vm.readText('report.md').content).toBe('# Updated Private Report')

    // On disk, only ciphertext exists
    expect(existsSync(path.join(vaultDir, 'report.md'))).toBe(false)
    expect(readFileSync(path.join(vaultDir, 'report.md.pifenc'), 'utf8')).not.toContain(
      'Updated Private Report'
    )

    // Duplicating a private file creates an encrypted sibling copy with fresh ciphertext
    const dup1 = vm.duplicate('report.md')
    expect(dup1.path).toBe('report - Copy.md')
    expect(dup1.protected).toBe(true)
    expect(dup1.badge).toBe('lock')
    expect(existsSync(path.join(vaultDir, 'report - Copy.md'))).toBe(false)
    expect(existsSync(path.join(vaultDir, 'report - Copy.md.pifenc'))).toBe(true)
    expect(vm.readText('report - Copy.md').content).toBe('# Updated Private Report')
    expect(
      readFileSync(path.join(vaultDir, 'report - Copy.md.pifenc')).equals(
        readFileSync(path.join(vaultDir, 'report.md.pifenc'))
      )
    ).toBe(false)

    const dup2 = vm.duplicate('report.md')
    expect(dup2.path).toBe('report - Copy 2.md')
    expect(vm.readText('report - Copy 2.md').content).toBe('# Updated Private Report')

    // Copying a private file into another folder preserves encryption with fresh ciphertext
    mkdirSync(path.join(vaultDir, 'archive'), { recursive: true })
    const copiedPriv = vm.copy('report.md', 'archive')
    expect(copiedPriv.path).toBe('archive/report.md')
    expect(copiedPriv.protected).toBe(true)
    expect(existsSync(path.join(vaultDir, 'archive/report.md'))).toBe(false)
    expect(existsSync(path.join(vaultDir, 'archive/report.md.pifenc'))).toBe(true)
    expect(vm.readText('archive/report.md').content).toBe('# Updated Private Report')

    // Copying a plaintext file into a private folder encrypts the copy
    mkdirSync(path.join(vaultDir, 'secret-dir'), { recursive: true })
    expect(await vm.runNodeContextAction(ACTION_MAKE_FOLDER_PRIVATE, 'secret-dir')).toEqual({
      status: 'ok'
    })
    writeFileSync(path.join(vaultDir, 'public.md'), '# Public', 'utf8')
    const copiedIntoPriv = vm.copy('public.md', 'secret-dir')
    expect(copiedIntoPriv.path).toBe('secret-dir/public.md')
    expect(copiedIntoPriv.protected).toBe(true)
    expect(existsSync(path.join(vaultDir, 'public.md'))).toBe(true)
    expect(existsSync(path.join(vaultDir, 'secret-dir/public.md'))).toBe(false)
    expect(existsSync(path.join(vaultDir, 'secret-dir/public.md.pifenc'))).toBe(true)
    expect(vm.readText('secret-dir/public.md').content).toBe('# Public')

    // piframe-asset:// serves full & range responses with Cache-Control: no-store
    const assetHandler = createPiframeAssetHandler(() => vm.getVaultPath(), {
      readProtectedAsset: (relPath) => vm.readAssetForProtocol(relPath)
    })

    const fullRes = await assetHandler(new Request('piframe-asset://vault/scan.pdf'))
    expect(fullRes.status).toBe(200)
    expect(fullRes.headers.get('cache-control')).toBe('no-store')
    expect(fullRes.headers.get('content-type')).toBe('application/pdf')
    expect(Buffer.from(await fullRes.arrayBuffer()).equals(pdfPayload)).toBe(true)

    const rangeRes = await assetHandler(
      new Request('piframe-asset://vault/scan.pdf', {
        headers: { range: 'bytes=0-7' }
      })
    )
    expect(rangeRes.status).toBe(206)
    expect(rangeRes.headers.get('cache-control')).toBe('no-store')
    expect(rangeRes.headers.get('content-range')).toBe(`bytes 0-7/${pdfPayload.byteLength}`)
    expect(Buffer.from(await rangeRes.arrayBuffer()).toString('utf8')).toBe('%PDF-1.7')

    // Locking via the layer blocks asset handler with 423 Locked and blocks duplicating private files
    layer.lock()
    expect(() => vm.duplicate('report.md')).toThrow(/PIFRAME_FILE_LAYER_LOCKED/)
    const lockedRes = await assetHandler(new Request('piframe-asset://vault/scan.pdf'))
    expect(lockedRes.status).toBe(423)
    expect(lockedRes.headers.get('cache-control')).toBe('no-store')
  })

  it('allows reading and editing inside .pi while forbidding making anything inside .pi private', async () => {
    layer.setupPassword(vaultDir, 'vault-pass')
    mkdirSync(path.join(vaultDir, '.pi'), { recursive: true })

    const created = vm.createFile('.pi', 'notes.txt', 'hello')
    expect(created.path).toBe('.pi/notes.txt')
    expect(vm.readText('.pi/notes.txt').content).toBe('hello')
    expect(vm.writeText('.pi/notes.txt', 'edited').status).toBe('ok')
    expect(vm.readText('.pi/notes.txt').content).toBe('edited')

    // Context menu omits Make Private / Make Folder Private for .pi and its contents
    expect(await vm.getNodeContextActions('.pi')).toEqual([])
    expect(await vm.getNodeContextActions('.pi/notes.txt')).toEqual([])

    // Direct action attempts against .pi or children are rejected
    const folderAttempt = await vm.runNodeContextAction(ACTION_MAKE_FOLDER_PRIVATE, '.pi')
    expect(folderAttempt.status).toBe('error')
    const fileAttempt = await vm.runNodeContextAction(ACTION_MAKE_FILE_PRIVATE, '.pi/notes.txt')
    expect(fileAttempt.status).toBe('error')
    expect(existsSync(path.join(vaultDir, '.pi', 'notes.txt'))).toBe(true)
    expect(existsSync(path.join(vaultDir, '.pi', 'notes.txt.pifenc'))).toBe(false)
  })

  it('delegates encryptPayload, decryptPayload, and lockFileLayer through the active file layer', () => {
    const lock = vi.fn()
    const encryptPayload = vi.fn((_vp: string, pt: Uint8Array, aad: string) =>
      new Uint8Array([...pt, aad.length])
    )
    const decryptPayload = vi.fn((_vp: string, env: Uint8Array) => env.slice(0, -1))
    const statusListener = vi.fn()
    const unsub = vm.onFileLayerStatusChanged(statusListener)

    try {
      vm.setFileLayer({
        id: 'stub-layer',
        extensionId: 'stub-ext',
        label: 'Stub Layer',
        transformTree: (_vp, nodes) => nodes,
        isMetadataPath: () => false,
        toLogicalPath: (p) => p,
        isProtectedPath: () => false,
        getStatus: () => ({ initialized: true, locked: false, protectedFileCount: 0 }),
        lock,
        encryptPayload,
        decryptPayload
      })
      statusListener.mockClear()

      const activeVaultPath = vm.getVaultPath()
      const enc = vm.encryptFileLayerPayload(new Uint8Array([1, 2, 3]), 'aad-key')
      expect(encryptPayload).toHaveBeenCalledWith(
        activeVaultPath,
        new Uint8Array([1, 2, 3]),
        'aad-key'
      )
      expect(vm.decryptFileLayerPayload(enc, 'aad-key')).toEqual(new Uint8Array([1, 2, 3]))
      expect(decryptPayload).toHaveBeenCalledWith(activeVaultPath, enc, 'aad-key')

      vm.lockFileLayer()
      expect(lock).toHaveBeenCalledTimes(1)
      expect(statusListener).toHaveBeenCalledTimes(1)

      // Unimplemented payload methods throw descriptive errors
      vm.setFileLayer({
        id: 'basic-layer',
        extensionId: 'basic-ext',
        label: 'Basic Layer',
        transformTree: (_vp, nodes) => nodes,
        isMetadataPath: () => false,
        toLogicalPath: (p) => p,
        isProtectedPath: () => false,
        getStatus: () => ({ initialized: false, locked: false, protectedFileCount: 0 })
      })
      expect(() => vm.encryptFileLayerPayload(new Uint8Array([1]), 'aad')).toThrow(
        /does not support payload encryption/i
      )
      expect(() => vm.decryptFileLayerPayload(new Uint8Array([1]), 'aad')).toThrow(
        /does not support payload decryption/i
      )

      // Missing layer throws descriptive errors and lockFileLayer is a safe no-op
      vm.setFileLayer(null)
      statusListener.mockClear()
      expect(() => vm.encryptFileLayerPayload(new Uint8Array([1]), 'aad')).toThrow(
        /no file layer is active/i
      )
      expect(() => vm.decryptFileLayerPayload(new Uint8Array([1]), 'aad')).toThrow(
        /no file layer is active/i
      )
      expect(() => vm.lockFileLayer()).not.toThrow()
      expect(statusListener).toHaveBeenCalledTimes(1)
    } finally {
      unsub()
    }
  })

  it('wipes key on vault switch / close', async () => {
    const otherVault = mkdtempSync(path.join(tmpdir(), 'piframe-fl-vault2-'))
    try {
      layer.setupPassword(vaultDir, 'pw-switch')
      expect(vm.getFileLayerStatus().locked).toBe(false)

      // Switching vaults calls onVaultClosed() -> key is wiped
      vm.open(otherVault)
      expect(layer.getStatus(vaultDir).locked).toBe(true)
    } finally {
      rmSync(otherVault, { recursive: true, force: true })
    }
  })

  it('parses fileLayer manifest and exposes ctx.files + ctx.registerFileLayer ONLY to piframe.main (never globalThis.__PIFRAME__)', async () => {
    const extRoot = mkdtempSync(path.join(tmpdir(), 'piframe-fl-ext-'))
    const extDir = path.join(extRoot, 'extensions', 'mock-layer')
    mkdirSync(extDir, { recursive: true })
    try {
      writeFileSync(path.join(extDir, 'prompt.mjs'), 'export default function() {}', 'utf8')
      writeFileSync(
        path.join(extDir, 'main.mjs'),
        `
        export function activate(ctx) {
          ctx.registerRpc('check', () => ({
            hasFiles: typeof ctx.files?.readBytes === 'function',
            hasRegisterFileLayer: typeof ctx.registerFileLayer === 'function',
            globalHasFiles: Boolean(globalThis.__PIFRAME__?.files),
            globalHasRegisterFileLayer: Boolean(globalThis.__PIFRAME__?.registerFileLayer)
          }))
        }
        `,
        'utf8'
      )
      writeFileSync(
        path.join(extDir, 'package.json'),
        JSON.stringify({
          name: 'mock-layer',
          piframe: {
            apiVersion: 1,
            main: './main.mjs',
            fileLayer: {
              id: 'mock',
              label: 'Mock Layer',
              promptEntry: './prompt.mjs'
            }
          }
        }),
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
          setFileLayer: (next) => vm.setFileLayer(next)
        }
      })

      const descriptors = await manager.reload({
        agentDir: extRoot,
        vaultPath: vaultDir,
        projectTrusted: true
      })

      const desc = descriptors.find((d) => d.id === 'mock-layer')
      expect(desc?.fileLayer).toEqual({
        extensionId: 'mock-layer',
        id: 'mock',
        label: 'Mock Layer',
        promptEntryUrl: expect.stringMatching(/^piframe-ext:\/\/mock-layer\/prompt\.mjs\?v=\d+$/)
      })

      const check = (await manager.callBackend('mock-layer', 'check')) as Record<string, boolean>
      expect(check).toEqual({
        hasFiles: true,
        hasRegisterFileLayer: true,
        globalHasFiles: false,
        globalHasRegisterFileLayer: false
      })

      await manager.dispose()
    } finally {
      rmSync(extRoot, { recursive: true, force: true })
    }
  })

  it('loads the built piframe-private extension via PiframeExtensionManager preserving class prototype methods', async () => {
    const extPath = path.resolve(process.cwd(), 'extensions/piframe-private')
    const agentDir = mkdtempSync(path.join(tmpdir(), 'piframe-priv-agent-'))
    const manager = new PiframeExtensionManager({
      vault: {
        files: {
          stat: (p) => vm.statFile(p),
          readText: (p) => vm.readText(p),
          readBytes: (p) => vm.readBytes(p),
          writeText: (p, c, h) => vm.writeText(p, c, h),
          writeBytes: (p, b, h) => vm.writeBytes(p, b, h)
        },
        setFileLayer: (next) => vm.setFileLayer(next)
      }
    })

    try {
      const descriptors = await manager.reload({
        agentDir,
        vaultPath: vaultDir,
        projectTrusted: true,
        configuredPackages: [
          {
            source: extPath,
            scope: 'user',
            filtered: false,
            installedPath: extPath
          }
        ]
      })

      const privDesc = descriptors.find((d) => d.id === 'piframe-private')
      expect(privDesc?.error).toBeUndefined()
      expect(privDesc?.fileLayer?.promptEntryUrl).toMatch(
        /^piframe-ext:\/\/piframe-private\/dist\/piframe\/prompt\.mjs\?v=\d+$/
      )

      // Status, tree, and context actions work through the Proxy-wrapped PrivateFileLayer instance
      const status = vm.getFileLayerStatus()
      expect(status.registered).toBe(true)
      expect(status.extensionId).toBe('piframe-private')
      expect(status.initialized).toBe(false)

      writeFileSync(path.join(vaultDir, 'secret-e2e.md'), '# E2E Secret', 'utf8')
      const setupRes = (await manager.callBackend('piframe-private', 'private.setupPassword', {
        password: 'e2e-password'
      })) as { ok: boolean }
      expect(setupRes.ok).toBe(true)

      const makePriv = await vm.runNodeContextAction(ACTION_MAKE_FILE_PRIVATE, 'secret-e2e.md')
      expect(makePriv).toEqual({ status: 'ok' })
      expect(vm.readText('secret-e2e.md').content).toBe('# E2E Secret')

      // Lock via extension RPC and verify key is wiped on the underlying class instance
      const lockRes = (await manager.callBackend('piframe-private', 'private.lock')) as {
        ok: boolean
      }
      expect(lockRes.ok).toBe(true)
      expect(vm.getFileLayerStatus().locked).toBe(true)
      expect(vm.readAssetForProtocol('secret-e2e.md')).toEqual({ status: 'locked' })
    } finally {
      await manager.dispose()
      rmSync(agentDir, { recursive: true, force: true })
    }
  })
})
