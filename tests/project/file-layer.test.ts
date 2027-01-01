import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PiframeExtensionManager } from '../../src/main/extensions/manager'
import {
  createPiframeAssetHandler,
  ProjectFileLayerLockedError,
  ProjectManager,
  type ProjectFileLayer,
  type ProjectFileLayerAssetResult,
  type ProjectFileLayerStatusSnapshot
} from '../../src/main/project'
import type {
  FileBinaryWriteResult,
  FileBytesResult,
  FileLayerActionResult,
  FileStatResult,
  FileTextResult,
  FileTreeContextAction,
  FileWriteResult,
  ProjectTreeNode
} from '../../src/shared/types'

const ACTION_MAKE_FILE_PRIVATE = 'mock.makeFilePrivate'
const ACTION_MAKE_FOLDER_PRIVATE = 'mock.makeFolderPrivate'
const ACTION_MAKE_FILE_PUBLIC = 'mock.makeFilePublic'
const ENC_SUFFIX = '.enc'
const PROJECT_META = '.mock-layer-meta.json'
const FOLDER_META = '.mock-folder-meta'

function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function isInsidePiDir(relPath: string): boolean {
  return relPath === '.pi' || relPath.startsWith('.pi/')
}

function toPosix(p: string): string {
  return p.split(path.sep).join('/')
}

function canonicalPath(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return path.resolve(p)
  }
}

/**
 * Self-contained in-test ProjectFileLayer implementation for verifying core
 * ProjectManager, PiframeExtensionManager Proxy, and piframe-asset:// integration
 * without coupling core tests to any external extension package.
 */
class MockFileLayer implements ProjectFileLayer {
  readonly id = 'mock-layer'
  readonly extensionId = 'mock-layer'
  readonly label = 'Mock Protected Files'
  readonly promptEntryUrl: string | null = null

  private activeProjectPath: string | null = null
  private activeKey: Buffer | null = null
  private readonly listeners = new Set<() => void>()

  setupPassword(projectPath: string, password: string): void {
    const salt = randomBytes(16)
    const key = scryptSync(password, salt, 32, { N: 16_384, r: 8, p: 1 })
    writeFileSync(
      path.join(projectPath, PROJECT_META),
      JSON.stringify({ salt: salt.toString('base64') }),
      'utf8'
    )
    this.activeProjectPath = canonicalPath(projectPath)
    this.activeKey = key
    this.emit()
  }

  lock(): void {
    if (this.activeKey) {
      this.activeKey.fill(0)
      this.activeKey = null
    }
    this.activeProjectPath = null
    this.emit()
  }

  onProjectClosed(): void {
    this.lock()
  }

  dispose(): void {
    this.lock()
    this.listeners.clear()
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }

  private requireKey(projectPath: string): Buffer {
    if (!this.activeKey || this.activeProjectPath !== canonicalPath(projectPath)) {
      throw new ProjectFileLayerLockedError('Mock file layer is locked.')
    }
    return this.activeKey
  }

  private encryptBytes(projectPath: string, plain: Buffer): Buffer {
    const key = this.requireKey(projectPath)
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()])
    const tag = cipher.getAuthTag()
    return Buffer.concat([iv, tag, ciphertext])
  }

  private decryptBytes(projectPath: string, blob: Buffer): Buffer {
    const key = this.requireKey(projectPath)
    const iv = blob.subarray(0, 12)
    const tag = blob.subarray(12, 28)
    const ciphertext = blob.subarray(28)
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()])
  }

  private isInsideProtectedFolder(projectPath: string, logicalRelPath: string): boolean {
    const parts = logicalRelPath.split('/').filter(Boolean)
    for (let i = 1; i <= parts.length; i += 1) {
      const candidate = path.join(projectPath, ...parts.slice(0, i), FOLDER_META)
      if (existsSync(candidate)) return true
    }
    return false
  }

  private countEncryptedFiles(dir: string): number {
    if (!existsSync(dir)) return 0
    let count = 0
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        count += this.countEncryptedFiles(full)
      } else if (entry.name.endsWith(ENC_SUFFIX)) {
        count += 1
      }
    }
    return count
  }

  isMetadataPath(diskRelPath: string): boolean {
    const base = path.posix.basename(diskRelPath)
    return base === PROJECT_META || base === FOLDER_META
  }

  toLogicalPath(diskRelPath: string): string | null {
    if (this.isMetadataPath(diskRelPath)) return null
    return diskRelPath.endsWith(ENC_SUFFIX)
      ? diskRelPath.slice(0, -ENC_SUFFIX.length)
      : diskRelPath
  }

  isProtectedPath(projectPath: string, logicalRelPath: string): boolean {
    if (existsSync(path.join(projectPath, `${logicalRelPath}${ENC_SUFFIX}`))) return true
    return this.isInsideProtectedFolder(projectPath, logicalRelPath)
  }

  getStatus(projectPath: string): ProjectFileLayerStatusSnapshot {
    const initialized = existsSync(path.join(projectPath, PROJECT_META))
    const locked = !this.activeKey || this.activeProjectPath !== canonicalPath(projectPath)
    return {
      initialized,
      locked,
      protectedFileCount: this.countEncryptedFiles(projectPath)
    }
  }

  transformTree(projectPath: string, nodes: ProjectTreeNode[]): ProjectTreeNode[] {
    const out: ProjectTreeNode[] = []
    for (const node of nodes) {
      if (this.isMetadataPath(node.path)) continue
      if (node.kind === 'folder') {
        const isProtected = existsSync(path.join(projectPath, node.path, FOLDER_META))
        const mapped: ProjectTreeNode = {
          ...node,
          children: this.transformTree(projectPath, node.children ?? []),
          ...(isProtected ? { badge: 'lock', protected: true } : {})
        }
        const actions = this.getContextActions(projectPath, mapped)
        if (actions.length > 0) mapped.contextActions = actions
        out.push(mapped)
        continue
      }

      const isEncrypted = node.path.endsWith(ENC_SUFFIX)
      const logicalPath = isEncrypted ? node.path.slice(0, -ENC_SUFFIX.length) : node.path
      const logicalName = path.posix.basename(logicalPath)
      const ext = path.posix.extname(logicalName).replace(/^\./, '').toLowerCase()
      const mapped: ProjectTreeNode = {
        ...node,
        path: logicalPath,
        name: logicalName,
        extension: ext,
        ...(isEncrypted ? { badge: 'lock', protected: true } : {})
      }
      const actions = this.getContextActions(projectPath, mapped)
      if (actions.length > 0) mapped.contextActions = actions
      out.push(mapped)
    }
    return out
  }

  statFile(projectPath: string, logicalRelPath: string): FileStatResult | null {
    const encAbs = path.join(projectPath, `${logicalRelPath}${ENC_SUFFIX}`)
    if (!existsSync(encAbs)) return null
    const st = statSync(encAbs)
    const plain = this.decryptBytes(projectPath, readFileSync(encAbs))
    const name = path.posix.basename(logicalRelPath)
    return {
      path: logicalRelPath,
      name,
      extension: path.posix.extname(name).replace(/^\./, '').toLowerCase(),
      size: plain.byteLength,
      mtimeMs: st.mtimeMs,
      hash: sha256Hex(plain)
    }
  }

  readText(projectPath: string, logicalRelPath: string): FileTextResult | null {
    const encAbs = path.join(projectPath, `${logicalRelPath}${ENC_SUFFIX}`)
    if (!existsSync(encAbs)) return null
    const st = statSync(encAbs)
    const plain = this.decryptBytes(projectPath, readFileSync(encAbs))
    const name = path.posix.basename(logicalRelPath)
    return {
      path: logicalRelPath,
      name,
      extension: path.posix.extname(name).replace(/^\./, '').toLowerCase(),
      size: plain.byteLength,
      mtimeMs: st.mtimeMs,
      hash: sha256Hex(plain),
      content: plain.toString('utf8')
    }
  }

  readBytes(projectPath: string, logicalRelPath: string): FileBytesResult | null {
    const encAbs = path.join(projectPath, `${logicalRelPath}${ENC_SUFFIX}`)
    if (!existsSync(encAbs)) return null
    const st = statSync(encAbs)
    const plain = this.decryptBytes(projectPath, readFileSync(encAbs))
    const name = path.posix.basename(logicalRelPath)
    return {
      path: logicalRelPath,
      name,
      extension: path.posix.extname(name).replace(/^\./, '').toLowerCase(),
      size: plain.byteLength,
      mtimeMs: st.mtimeMs,
      hash: sha256Hex(plain),
      bytes: plain
    }
  }

  readAssetBytes(projectPath: string, logicalRelPath: string): ProjectFileLayerAssetResult | null {
    const encAbs = path.join(projectPath, `${logicalRelPath}${ENC_SUFFIX}`)
    if (!existsSync(encAbs)) return null
    if (!this.activeKey || this.activeProjectPath !== canonicalPath(projectPath)) {
      return { status: 'locked' }
    }
    return {
      status: 'ok',
      bytes: this.decryptBytes(projectPath, readFileSync(encAbs)),
      isProtected: true
    }
  }

  writeText(
    projectPath: string,
    logicalRelPath: string,
    content: string,
    expectedHash?: string | null
  ): FileWriteResult | null {
    const encAbs = path.join(projectPath, `${logicalRelPath}${ENC_SUFFIX}`)
    if (!existsSync(encAbs)) return null
    const current = this.decryptBytes(projectPath, readFileSync(encAbs))
    if (expectedHash && sha256Hex(current) !== expectedHash) {
      return {
        status: 'conflict',
        diskContent: current.toString('utf8'),
        diskHash: sha256Hex(current),
        diskMtimeMs: statSync(encAbs).mtimeMs
      }
    }
    const next = Buffer.from(content, 'utf8')
    writeFileSync(encAbs, this.encryptBytes(projectPath, next))
    return {
      status: 'ok',
      hash: sha256Hex(next),
      mtimeMs: statSync(encAbs).mtimeMs
    }
  }

  writeBytes(
    projectPath: string,
    logicalRelPath: string,
    bytes: Uint8Array
  ): FileBinaryWriteResult | null {
    const encAbs = path.join(projectPath, `${logicalRelPath}${ENC_SUFFIX}`)
    if (!existsSync(encAbs)) return null
    const next = Buffer.from(bytes)
    writeFileSync(encAbs, this.encryptBytes(projectPath, next))
    return {
      status: 'ok',
      hash: sha256Hex(next),
      mtimeMs: statSync(encAbs).mtimeMs
    }
  }

  private pickDuplicateLogicalPath(projectPath: string, logicalRelPath: string): string {
    const dir = path.posix.dirname(logicalRelPath)
    const name = path.posix.basename(logicalRelPath)
    const ext = path.posix.extname(name)
    const stem = ext ? name.slice(0, -ext.length) : name
    for (let i = 1; ; i += 1) {
      const candidateName = i === 1 ? `${stem} - Copy${ext}` : `${stem} - Copy ${i}${ext}`
      const candidateRel = dir === '.' ? candidateName : `${dir}/${candidateName}`
      if (
        !existsSync(path.join(projectPath, candidateRel)) &&
        !existsSync(path.join(projectPath, `${candidateRel}${ENC_SUFFIX}`))
      ) {
        return candidateRel
      }
    }
  }

  duplicate(projectPath: string, logicalRelPath: string): ProjectTreeNode | null {
    const encAbs = path.join(projectPath, `${logicalRelPath}${ENC_SUFFIX}`)
    if (!existsSync(encAbs)) return null
    const plain = this.decryptBytes(projectPath, readFileSync(encAbs))
    const destRel = this.pickDuplicateLogicalPath(projectPath, logicalRelPath)
    const destAbs = path.join(projectPath, `${destRel}${ENC_SUFFIX}`)
    writeFileSync(destAbs, this.encryptBytes(projectPath, plain))
    const destName = path.posix.basename(destRel)
    return {
      path: destRel,
      name: destName,
      kind: 'file',
      extension: path.posix.extname(destName).replace(/^\./, '').toLowerCase(),
      size: plain.byteLength,
      mtimeMs: statSync(destAbs).mtimeMs,
      badge: 'lock',
      protected: true
    }
  }

  copy(
    projectPath: string,
    sourceLogicalRelPath: string,
    targetFolderRelPath: string
  ): ProjectTreeNode | null {
    const srcEncAbs = path.join(projectPath, `${sourceLogicalRelPath}${ENC_SUFFIX}`)
    const srcPlainAbs = path.join(projectPath, sourceLogicalRelPath)
    const sourceProtected = existsSync(srcEncAbs)
    const targetProtected = this.isInsideProtectedFolder(projectPath, targetFolderRelPath)
    if (!sourceProtected && !targetProtected) return null

    const plain = sourceProtected
      ? this.decryptBytes(projectPath, readFileSync(srcEncAbs))
      : readFileSync(srcPlainAbs)
    const baseName = path.posix.basename(sourceLogicalRelPath)
    const destRel = targetFolderRelPath ? `${targetFolderRelPath}/${baseName}` : baseName
    const destAbs = path.join(projectPath, `${destRel}${ENC_SUFFIX}`)
    mkdirSync(path.dirname(destAbs), { recursive: true })
    writeFileSync(destAbs, this.encryptBytes(projectPath, plain))
    return {
      path: destRel,
      name: baseName,
      kind: 'file',
      extension: path.posix.extname(baseName).replace(/^\./, '').toLowerCase(),
      size: plain.byteLength,
      mtimeMs: statSync(destAbs).mtimeMs,
      badge: 'lock',
      protected: true
    }
  }

  getContextActions(projectPath: string, node: ProjectTreeNode): FileTreeContextAction[] {
    if (isInsidePiDir(node.path)) return []
    if (node.kind === 'folder') {
      return existsSync(path.join(projectPath, node.path, FOLDER_META))
        ? []
        : [{ id: ACTION_MAKE_FOLDER_PRIVATE, label: 'Make Folder Private' }]
    }
    return node.protected
      ? [{ id: ACTION_MAKE_FILE_PUBLIC, label: 'Make Non-Private' }]
      : [{ id: ACTION_MAKE_FILE_PRIVATE, label: 'Make Private' }]
  }

  async runContextAction(
    projectPath: string,
    actionId: string,
    logicalRelPath: string
  ): Promise<FileLayerActionResult> {
    if (isInsidePiDir(logicalRelPath)) {
      return { status: 'error', message: 'Files inside .pi cannot be made private.' }
    }
    if (actionId === ACTION_MAKE_FILE_PRIVATE) {
      const srcAbs = path.join(projectPath, logicalRelPath)
      const plain = readFileSync(srcAbs)
      writeFileSync(`${srcAbs}${ENC_SUFFIX}`, this.encryptBytes(projectPath, plain))
      unlinkSync(srcAbs)
      this.emit()
      return { status: 'ok' }
    }
    if (actionId === ACTION_MAKE_FOLDER_PRIVATE) {
      const dirAbs = path.join(projectPath, logicalRelPath)
      writeFileSync(path.join(dirAbs, FOLDER_META), 'locked', 'utf8')
      for (const entry of readdirSync(dirAbs, { withFileTypes: true })) {
        if (!entry.isFile() || entry.name === FOLDER_META || entry.name.endsWith(ENC_SUFFIX)) {
          continue
        }
        const childRel = toPosix(path.posix.join(logicalRelPath, entry.name))
        const childAbs = path.join(projectPath, childRel)
        writeFileSync(`${childAbs}${ENC_SUFFIX}`, this.encryptBytes(projectPath, readFileSync(childAbs)))
        unlinkSync(childAbs)
      }
      this.emit()
      return { status: 'ok' }
    }
    return { status: 'error', message: `Unknown action: ${actionId}` }
  }
}

describe('ProjectManager + ProjectFileLayer + piframe-asset:// integration', () => {
  let projectDir: string
  let userDataDir: string
  let vm: ProjectManager
  let layer: MockFileLayer

  beforeEach(() => {
    projectDir = mkdtempSync(path.join(tmpdir(), 'piframe-fl-project-'))
    userDataDir = mkdtempSync(path.join(tmpdir(), 'piframe-fl-userdata-'))
    vm = new ProjectManager({ piframeHomeDir: userDataDir })
    layer = new MockFileLayer()
    vm.open(projectDir)
    vm.setFileLayer(layer)
  })

  afterEach(() => {
    vm.close()
    layer.dispose()
    rmSync(projectDir, { recursive: true, force: true })
    rmSync(userDataDir, { recursive: true, force: true })
  })

  it('transparently serves private files through ProjectManager and piframe-asset:// with no-store & range support', async () => {
    writeFileSync(path.join(projectDir, 'report.md'), '# Private Report', 'utf8')
    const pdfPayload = Buffer.from('%PDF-1.7\n0123456789abcdefghijklmnopqrstuvwxyz', 'utf8')
    writeFileSync(path.join(projectDir, 'scan.pdf'), pdfPayload)

    layer.setupPassword(projectDir, 'project-pass')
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

    // Normal ProjectManager read/write works transparently
    const text = vm.readText('report.md')
    expect(text.content).toBe('# Private Report')
    const writeRes = vm.writeText('report.md', '# Updated Private Report', text.hash)
    expect(writeRes.status).toBe('ok')
    expect(vm.readText('report.md').content).toBe('# Updated Private Report')

    // On disk, only ciphertext exists
    expect(existsSync(path.join(projectDir, 'report.md'))).toBe(false)
    expect(readFileSync(path.join(projectDir, 'report.md.enc'), 'utf8')).not.toContain(
      'Updated Private Report'
    )

    // Duplicating a private file creates an encrypted sibling copy with fresh ciphertext
    const dup1 = vm.duplicate('report.md')
    expect(dup1.path).toBe('report - Copy.md')
    expect(dup1.protected).toBe(true)
    expect(dup1.badge).toBe('lock')
    expect(existsSync(path.join(projectDir, 'report - Copy.md'))).toBe(false)
    expect(existsSync(path.join(projectDir, 'report - Copy.md.enc'))).toBe(true)
    expect(vm.readText('report - Copy.md').content).toBe('# Updated Private Report')
    expect(
      readFileSync(path.join(projectDir, 'report - Copy.md.enc')).equals(
        readFileSync(path.join(projectDir, 'report.md.enc'))
      )
    ).toBe(false)

    const dup2 = vm.duplicate('report.md')
    expect(dup2.path).toBe('report - Copy 2.md')
    expect(vm.readText('report - Copy 2.md').content).toBe('# Updated Private Report')

    // Copying a private file into another folder preserves encryption with fresh ciphertext
    mkdirSync(path.join(projectDir, 'archive'), { recursive: true })
    const copiedPriv = vm.copy('report.md', 'archive')
    expect(copiedPriv.path).toBe('archive/report.md')
    expect(copiedPriv.protected).toBe(true)
    expect(existsSync(path.join(projectDir, 'archive/report.md'))).toBe(false)
    expect(existsSync(path.join(projectDir, 'archive/report.md.enc'))).toBe(true)
    expect(vm.readText('archive/report.md').content).toBe('# Updated Private Report')

    // Copying a plaintext file into a private folder encrypts the copy
    mkdirSync(path.join(projectDir, 'secret-dir'), { recursive: true })
    expect(await vm.runNodeContextAction(ACTION_MAKE_FOLDER_PRIVATE, 'secret-dir')).toEqual({
      status: 'ok'
    })
    writeFileSync(path.join(projectDir, 'public.md'), '# Public', 'utf8')
    const copiedIntoPriv = vm.copy('public.md', 'secret-dir')
    expect(copiedIntoPriv.path).toBe('secret-dir/public.md')
    expect(copiedIntoPriv.protected).toBe(true)
    expect(existsSync(path.join(projectDir, 'public.md'))).toBe(true)
    expect(existsSync(path.join(projectDir, 'secret-dir/public.md'))).toBe(false)
    expect(existsSync(path.join(projectDir, 'secret-dir/public.md.enc'))).toBe(true)
    expect(vm.readText('secret-dir/public.md').content).toBe('# Public')

    // piframe-asset:// serves full & range responses with Cache-Control: no-store
    const assetHandler = createPiframeAssetHandler(() => vm.getProjectPath(), {
      readProtectedAsset: (relPath) => vm.readAssetForProtocol(relPath)
    })

    const fullRes = await assetHandler(new Request('piframe-asset://project/scan.pdf'))
    expect(fullRes.status).toBe(200)
    expect(fullRes.headers.get('cache-control')).toBe('no-store')
    expect(fullRes.headers.get('content-type')).toBe('application/pdf')
    expect(Buffer.from(await fullRes.arrayBuffer()).equals(pdfPayload)).toBe(true)

    const rangeRes = await assetHandler(
      new Request('piframe-asset://project/scan.pdf', {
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
    const lockedRes = await assetHandler(new Request('piframe-asset://project/scan.pdf'))
    expect(lockedRes.status).toBe(423)
    expect(lockedRes.headers.get('cache-control')).toBe('no-store')
  })

  it('allows reading and editing inside .pi while forbidding making anything inside .pi private', async () => {
    layer.setupPassword(projectDir, 'project-pass')
    mkdirSync(path.join(projectDir, '.pi'), { recursive: true })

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
    expect(existsSync(path.join(projectDir, '.pi', 'notes.txt'))).toBe(true)
    expect(existsSync(path.join(projectDir, '.pi', 'notes.txt.enc'))).toBe(false)
  })

  it('delegates lockFileLayer through the active file layer and handles missing layers safely', () => {
    const lock = vi.fn()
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
        lock
      })
      statusListener.mockClear()

      vm.lockFileLayer()
      expect(lock).toHaveBeenCalledTimes(1)
      expect(statusListener).toHaveBeenCalledTimes(1)

      vm.setFileLayer(null)
      statusListener.mockClear()
      expect(() => vm.lockFileLayer()).not.toThrow()
      expect(statusListener).toHaveBeenCalledTimes(1)
    } finally {
      unsub()
    }
  })

  it('wipes key on project switch / close', async () => {
    const otherProject = mkdtempSync(path.join(tmpdir(), 'piframe-fl-project2-'))
    try {
      layer.setupPassword(projectDir, 'pw-switch')
      expect(vm.getFileLayerStatus().locked).toBe(false)

      // Switching projects calls onProjectClosed() -> key is wiped
      vm.open(otherProject)
      expect(layer.getStatus(projectDir).locked).toBe(true)
    } finally {
      rmSync(otherProject, { recursive: true, force: true })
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
            apiVersion: 2,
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
        project: {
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
        projectPath: projectDir,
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

  it('loads a class-based fileLayer extension via PiframeExtensionManager preserving class prototype methods', async () => {
    const extRoot = mkdtempSync(path.join(tmpdir(), 'piframe-class-layer-'))
    const extDir = path.join(extRoot, 'extensions', 'sample-file-layer')
    mkdirSync(extDir, { recursive: true })
    writeFileSync(path.join(extDir, 'prompt.mjs'), 'export default function() {}', 'utf8')
    writeFileSync(
      path.join(extDir, 'main.mjs'),
      `
      import { existsSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
      import { createHash } from 'node:crypto'
      import path from 'node:path'

      const ENC = '.enc'
      const META = '.sample-meta.json'
      const ACTION_PROTECT = 'sample.makeFilePrivate'
      const canon = (p) => { try { return realpathSync(p) } catch { return path.resolve(p) } }

      class SampleFileLayer {
        id = 'sample-layer'
        label = 'Sample Protected Files'
        constructor() {
          this.unlockedProject = null
          this.secret = null
          this.listeners = new Set()
        }
        setup(projectPath, password) {
          this.secret = password
          this.unlockedProject = canon(projectPath)
          writeFileSync(path.join(projectPath, META), JSON.stringify({ ok: true }), 'utf8')
          this.notify()
        }
        lock() {
          this.secret = null
          this.unlockedProject = null
          this.notify()
        }
        onProjectClosed() {
          this.lock()
        }
        onChange(listener) {
          this.listeners.add(listener)
          return () => this.listeners.delete(listener)
        }
        notify() {
          for (const listener of this.listeners) listener()
        }
        isMetadataPath(diskRelPath) {
          return path.posix.basename(diskRelPath) === META
        }
        toLogicalPath(diskRelPath) {
          if (this.isMetadataPath(diskRelPath)) return null
          return diskRelPath.endsWith(ENC) ? diskRelPath.slice(0, -ENC.length) : diskRelPath
        }
        isProtectedPath(projectPath, logicalRelPath) {
          return existsSync(path.join(projectPath, logicalRelPath + ENC))
        }
        getStatus(projectPath) {
          return {
            initialized: existsSync(path.join(projectPath, META)),
            locked: this.secret === null || this.unlockedProject !== canon(projectPath),
            protectedFileCount: 0
          }
        }
        transformTree(projectPath, nodes) {
          return nodes
            .filter((n) => !this.isMetadataPath(n.path))
            .map((n) => {
              if (n.kind === 'file' && n.path.endsWith(ENC)) {
                const logical = n.path.slice(0, -ENC.length)
                return { ...n, path: logical, name: path.posix.basename(logical), protected: true, badge: 'lock' }
              }
              return n
            })
        }
        encode(text) {
          return Buffer.from('ENC:' + this.secret + ':' + Buffer.from(text, 'utf8').toString('base64'), 'utf8')
        }
        decode(buf) {
          const raw = buf.toString('utf8')
          const prefix = 'ENC:' + this.secret + ':'
          if (!raw.startsWith(prefix)) throw new Error('PIFRAME_FILE_LAYER_LOCKED: Locked')
          return Buffer.from(raw.slice(prefix.length), 'base64').toString('utf8')
        }
        readText(projectPath, logicalRelPath) {
          const encAbs = path.join(projectPath, logicalRelPath + ENC)
          if (!existsSync(encAbs)) return null
          if (this.secret === null || this.unlockedProject !== canon(projectPath)) {
            throw new Error('PIFRAME_FILE_LAYER_LOCKED: Locked')
          }
          const content = this.decode(readFileSync(encAbs))
          const name = path.posix.basename(logicalRelPath)
          return {
            path: logicalRelPath,
            name,
            extension: path.posix.extname(name).replace(/^\\./, '').toLowerCase(),
            size: Buffer.byteLength(content, 'utf8'),
            mtimeMs: Date.now(),
            hash: createHash('sha256').update(content).digest('hex'),
            content
          }
        }
        readAssetBytes(projectPath, logicalRelPath) {
          const encAbs = path.join(projectPath, logicalRelPath + ENC)
          if (!existsSync(encAbs)) return null
          if (this.secret === null || this.unlockedProject !== canon(projectPath)) {
            return { status: 'locked' }
          }
          return {
            status: 'ok',
            bytes: Buffer.from(this.decode(readFileSync(encAbs)), 'utf8'),
            isProtected: true
          }
        }
        getContextActions(_projectPath, node) {
          if (node.kind === 'file' && !node.protected) {
            return [{ id: ACTION_PROTECT, label: 'Make Private' }]
          }
          return []
        }
        async runContextAction(projectPath, actionId, logicalRelPath) {
          if (actionId !== ACTION_PROTECT) return { status: 'error', message: 'Unknown action' }
          const srcAbs = path.join(projectPath, logicalRelPath)
          const plain = readFileSync(srcAbs, 'utf8')
          writeFileSync(srcAbs + ENC, this.encode(plain))
          unlinkSync(srcAbs)
          this.notify()
          return { status: 'ok' }
        }
      }

      export function activate(ctx) {
        const layer = new SampleFileLayer()
        ctx.registerFileLayer(layer)
        ctx.registerRpc('sample.setup', (params) => {
          layer.setup(ctx.projectPath, String(params?.password ?? ''))
          return { ok: true }
        })
        ctx.registerRpc('sample.lock', () => {
          layer.lock()
          return { ok: true }
        })
      }
      `,
      'utf8'
    )
    writeFileSync(
      path.join(extDir, 'package.json'),
      JSON.stringify({
        name: 'sample-file-layer',
        piframe: {
          apiVersion: 2,
          main: './main.mjs',
          fileLayer: {
            id: 'sample-layer',
            label: 'Sample Protected Files',
            promptEntry: './prompt.mjs'
          }
        }
      }),
      'utf8'
    )

    const manager = new PiframeExtensionManager({
      project: {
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
        agentDir: extRoot,
        projectPath: projectDir,
        projectTrusted: true
      })

      const sampleDesc = descriptors.find((d) => d.id === 'sample-file-layer')
      expect(sampleDesc?.error).toBeUndefined()
      expect(sampleDesc?.fileLayer?.promptEntryUrl).toMatch(
        /^piframe-ext:\/\/sample-file-layer\/prompt\.mjs\?v=\d+$/
      )

      // Status, tree, and context actions work through the Proxy-wrapped SampleFileLayer instance
      const status = vm.getFileLayerStatus()
      expect(status.registered).toBe(true)
      expect(status.extensionId).toBe('sample-file-layer')
      expect(status.initialized).toBe(false)

      writeFileSync(path.join(projectDir, 'secret-e2e.md'), '# E2E Secret', 'utf8')
      const setupRes = (await manager.callBackend('sample-file-layer', 'sample.setup', {
        password: 'e2e-password'
      })) as { ok: boolean }
      expect(setupRes.ok).toBe(true)

      const makePriv = await vm.runNodeContextAction('sample.makeFilePrivate', 'secret-e2e.md')
      expect(makePriv).toEqual({ status: 'ok' })
      expect(vm.readText('secret-e2e.md').content).toBe('# E2E Secret')

      // Lock via extension RPC and verify state is cleared on the underlying class instance
      const lockRes = (await manager.callBackend('sample-file-layer', 'sample.lock')) as {
        ok: boolean
      }
      expect(lockRes.ok).toBe(true)
      expect(vm.getFileLayerStatus().locked).toBe(true)
      expect(vm.readAssetForProtocol('secret-e2e.md')).toEqual({ status: 'locked' })
    } finally {
      await manager.dispose()
      rmSync(extRoot, { recursive: true, force: true })
    }
  })

  it('detects protected backing disk paths and metadata paths via isProtectedDiskPath', () => {
    expect(vm.isProtectedDiskPath('plain.md')).toBe(false)

    vm.setFileLayer({
      id: 'test-layer',
      extensionId: 'test-ext',
      label: 'Test Layer',
      transformTree: (_v, nodes) => nodes,
      isMetadataPath: (diskRelPath) => diskRelPath === '.test-layer-meta.json',
      toLogicalPath: (diskRelPath) =>
        diskRelPath.endsWith('.enc') ? diskRelPath.slice(0, -4) : diskRelPath,
      isProtectedPath: (_v, logical) => logical === 'secret.pdf' || logical.startsWith('private/'),
      getStatus: () => ({ initialized: true, locked: false, protectedFileCount: 2 })
    })

    expect(vm.isProtectedDiskPath('.test-layer-meta.json')).toBe(true)
    expect(vm.isProtectedDiskPath('secret.pdf.enc')).toBe(true)
    expect(vm.isProtectedDiskPath('secret.pdf')).toBe(true)
    expect(vm.isProtectedDiskPath('private/note.md.enc')).toBe(true)
    expect(vm.isProtectedDiskPath('public/readme.md')).toBe(false)
    expect(vm.isProtectedDiskPath('../outside.md')).toBe(false)
  })
})
