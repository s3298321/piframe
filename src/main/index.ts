import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, parse as parsePath, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  protocol,
  screen,
  session,
  shell
} from 'electron'
import { IPC_CHANNELS } from '../shared/ipc'
import type {
  ChatAttachment,
  ChatQuote,
  DocumentWritePayload,
  ExtensionDialogResponse,
  OfficeExportPdfResult,
  OfficeSaveCopyPayload,
  PiQueueMode,
  PiStreamingBehavior,
  PiThinkingLevel,
  SketchColors,
  SketchData,
  SpreadsheetWorkbookData,
  ThemeId,
  ThemeState,
  VaultSettings,
  VaultState,
  VaultTreeNode
} from '../shared/types'
import { AppConfigStore } from './app-config'
import { PiRpcService } from './pi'
import { configureBundledResources, NotebookService } from './python'
import {
  getFileExtension,
  normalizeRelPath,
  PIFRAME_ASSET_SCHEME_PRIVILEGE,
  registerPiframeAssetProtocol,
  resolveVaultPath,
  VaultManager,
  VaultPathError
} from './vault'
import {
  buildPrintableDocumentHtml,
  defaultPdfExportPath,
  readOfficeFile,
  renderPrintableHtmlToPdfBuffer,
  writePdfAtomic
} from './vault/office'
import {
  computeWelcomeMinimumSize,
  computeWelcomeWindowBounds,
  computeWorkspaceMinimumSize
} from './window-bounds'

const __dirname = dirname(fileURLToPath(import.meta.url))

const BOND_SOLID_BG = '#111110'
const PANDA_SOLID_BG = '#fbfbfa'
const APP_ICON_PATH = join(__dirname, '../../resources/icon.png')

function loadAppIcon(): Electron.NativeImage | undefined {
  if (!existsSync(APP_ICON_PATH)) return undefined
  const img = nativeImage.createFromPath(APP_ICON_PATH)
  return img.isEmpty() ? undefined : img
}

interface DroppedFilePayload {
  name?: string
  mimeType?: string
  sourcePath?: string
  bytes?: Uint8Array | ArrayBuffer
}

// Configure bundled Python and notebook worker locations BEFORE `app.whenReady()`.
configureBundledResources(app.isPackaged, app.getAppPath(), process.resourcesPath)

// Register `piframe-asset://` as a privileged standard/fetch/stream scheme BEFORE `app.whenReady()`.
protocol.registerSchemesAsPrivileged([
  {
    scheme: PIFRAME_ASSET_SCHEME_PRIVILEGE.scheme,
    privileges: { ...PIFRAME_ASSET_SCHEME_PRIVILEGE.privileges }
  }
])

let mainWindow: BrowserWindow | null = null
let currentTheme: ThemeId = 'bond'
let appConfig: AppConfigStore | null = null
let vaultManager: VaultManager | null = null
let piService: PiRpcService | null = null
let notebookService: NotebookService | null = null
let unsubPiEvents: (() => void) | null = null
let unsubWatchEvents: (() => void) | null = null
let isQuitting = false
let shutdownPromise: Promise<void> | null = null

function sendToMainWindow(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload)
  }
}

function validateExternalHttpUrl(rawUrl: string): string {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw new Error('URL must be a non-empty string.')
  }
  const parsed = new URL(rawUrl.trim())
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Blocked external URL protocol '${parsed.protocol}'. Only http:// and https:// URLs are allowed.`
    )
  }
  return parsed.toString()
}

async function openValidatedExternalUrl(rawUrl: string): Promise<void> {
  const safeUrl = validateExternalHttpUrl(rawUrl)
  await shell.openExternal(safeUrl)
}

function resolveThemeState(): ThemeState {
  const effectiveAppearance =
    currentTheme === 'system'
      ? nativeTheme.shouldUseDarkColors
        ? 'dark'
        : 'light'
      : currentTheme === 'panda'
        ? 'light'
        : 'dark'

  return {
    theme: currentTheme,
    effectiveAppearance,
    reducedTransparency: Boolean(nativeTheme.prefersReducedTransparency)
  }
}

function syncWindowAppearance(win: BrowserWindow | null, state: ThemeState): void {
  if (!win || win.isDestroyed()) return
  const solidBg = state.effectiveAppearance === 'light' ? PANDA_SOLID_BG : BOND_SOLID_BG
  if (process.platform === 'darwin') {
    if (state.reducedTransparency) {
      win.setVibrancy(null)
      win.setBackgroundColor(solidBg)
    } else {
      win.setVibrancy('under-window')
      win.setBackgroundColor('#00000000')
    }
  } else {
    win.setBackgroundColor(solidBg)
  }
}

function applyTheme(theme: ThemeId, persistToVault: boolean): ThemeState {
  currentTheme = theme
  nativeTheme.themeSource =
    theme === 'system' ? 'system' : theme === 'panda' ? 'light' : 'dark'

  const state = resolveThemeState()
  syncWindowAppearance(mainWindow, state)

  if (
    persistToVault &&
    vaultManager !== null &&
    vaultManager.getVaultPath() !== null &&
    vaultManager.getSettings().theme !== theme
  ) {
    vaultManager.updateSettings({ theme })
  }

  sendToMainWindow(IPC_CHANNELS.app.onThemeChanged, state)
  return state
}

function requireAppConfig(): AppConfigStore {
  if (!appConfig) {
    appConfig = new AppConfigStore(app.getPath('userData'))
  }
  return appConfig
}

function requireVaultManager(): VaultManager {
  if (!vaultManager) {
    throw new Error('VaultManager is not initialized.')
  }
  return vaultManager
}

function requireNotebookService(): NotebookService {
  if (!notebookService) {
    throw new Error('NotebookService is not initialized.')
  }
  return notebookService
}

const NATIVE_PASSTHROUGH_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp'
])
const MAX_INLINE_IMAGE_BASE64_BYTES = 4.5 * 1024 * 1024
const MAX_INLINE_IMAGE_DIMENSION = 2000

function normalizeImageWithElectron(
  bytes: Uint8Array,
  mimeType: string
): { bytes: Uint8Array; mimeType: string } | null {
  const baseMime = mimeType.split(';')[0]?.trim().toLowerCase() ?? ''
  const approxBase64Bytes = Math.ceil(bytes.byteLength / 3) * 4
  if (
    NATIVE_PASSTHROUGH_IMAGE_MIMES.has(baseMime) &&
    approxBase64Bytes <= MAX_INLINE_IMAGE_BASE64_BYTES
  ) {
    return null
  }
  try {
    let img = nativeImage.createFromBuffer(Buffer.from(bytes))
    if (img.isEmpty()) return null
    const size = img.getSize()
    if (size.width > MAX_INLINE_IMAGE_DIMENSION || size.height > MAX_INLINE_IMAGE_DIMENSION) {
      const scale = Math.min(
        MAX_INLINE_IMAGE_DIMENSION / size.width,
        MAX_INLINE_IMAGE_DIMENSION / size.height
      )
      img = img.resize({
        width: Math.max(1, Math.round(size.width * scale)),
        height: Math.max(1, Math.round(size.height * scale)),
        quality: 'good'
      })
    }
    const pngBuf = img.toPNG()
    if (Math.ceil(pngBuf.byteLength / 3) * 4 <= MAX_INLINE_IMAGE_BASE64_BYTES) {
      return { bytes: new Uint8Array(pngBuf), mimeType: 'image/png' }
    }
    for (const quality of [85, 70, 55]) {
      const jpegBuf = img.toJPEG(quality)
      if (Math.ceil(jpegBuf.byteLength / 3) * 4 <= MAX_INLINE_IMAGE_BASE64_BYTES) {
        return { bytes: new Uint8Array(jpegBuf), mimeType: 'image/jpeg' }
      }
    }
    const fallback = img.toJPEG(50)
    return { bytes: new Uint8Array(fallback), mimeType: 'image/jpeg' }
  } catch {
    return null
  }
}

function createPiService(vm: VaultManager): PiRpcService {
  const service = new PiRpcService(vm, {
    appConfig: requireAppConfig(),
    normalizeImage: normalizeImageWithElectron
  })
  unsubPiEvents = service.onEvent((event) => {
    sendToMainWindow(IPC_CHANNELS.pi.onEvent, event)
  })
  return service
}

async function disposePiService(): Promise<void> {
  if (unsubPiEvents) {
    unsubPiEvents()
    unsubPiEvents = null
  }
  if (piService) {
    const current = piService
    piService = null
    await current.dispose()
  }
}

function createNotebookService(vm: VaultManager): NotebookService {
  return new NotebookService({
    vault: vm,
    onNotebookEvent: (event) => {
      sendToMainWindow(IPC_CHANNELS.notebook.event, event)
    },
    onVenvProgress: (event) => {
      sendToMainWindow(IPC_CHANNELS.venvs.progress, event)
    }
  })
}

function ensurePiService(): PiRpcService {
  const vm = requireVaultManager()
  if (!piService) {
    piService = createPiService(vm)
  }
  return piService
}

function expandWindowToWorkspace(win: BrowserWindow | null): void {
  if (!win || win.isDestroyed()) return
  const { workArea } = screen.getDisplayMatching(win.getBounds())
  const minSize = computeWorkspaceMinimumSize(workArea)
  win.setMinimumSize(minSize.width, minSize.height)
  win.setBounds(workArea)
}

async function openVaultWithLifecycle(vaultPath: string): Promise<VaultState> {
  const vm = requireVaultManager()
  if (typeof vaultPath !== 'string' || vaultPath.trim().length === 0) {
    throw new VaultPathError('EINVAL', 'Vault path must not be empty.')
  }
  if (!existsSync(vaultPath) || !statSync(vaultPath).isDirectory()) {
    throw new VaultPathError('ENOENT', `Vault directory does not exist: ${vaultPath}`)
  }

  const hadVaultOpen = vm.getVaultPath() !== null

  // Stop active notebook kernels and external pi RPC processes before tearing down the previous vault.
  await notebookService?.disposeAll()
  await disposePiService()

  let state: VaultState
  try {
    state = vm.open(vaultPath)
  } finally {
    piService = createPiService(vm)
    notebookService = createNotebookService(vm)
  }

  // Sync Electron nativeTheme, macOS vibrancy/background, and renderer theme with vault settings.
  applyTheme(state.settings.theme, false)

  if (!hadVaultOpen) {
    expandWindowToWorkspace(mainWindow)
  }

  return state
}

function normalizeBytesInput(input: Uint8Array | ArrayBuffer): Uint8Array {
  if (input instanceof Uint8Array) {
    return input
  }
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input)
  }
  if (ArrayBuffer.isView(input)) {
    const view = input as ArrayBufferView
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
  }
  throw new Error('Expected Uint8Array or ArrayBuffer for binary payload.')
}

function handleImportDropped(
  vm: VaultManager,
  targetFolderRelPath: string,
  entries: Array<string | DroppedFilePayload>
): VaultTreeNode[] {
  if (!Array.isArray(entries) || entries.length === 0) {
    return []
  }

  const sourcePaths: string[] = []
  let stagingDir: string | null = null

  try {
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]
      if (typeof entry === 'string') {
        if (entry.trim().length > 0) {
          sourcePaths.push(entry)
        }
        continue
      }
      if (!entry || typeof entry !== 'object') {
        continue
      }
      if (typeof entry.sourcePath === 'string' && entry.sourcePath.trim().length > 0) {
        sourcePaths.push(entry.sourcePath)
        continue
      }
      if (entry.bytes !== undefined) {
        const bytes = normalizeBytesInput(entry.bytes)
        if (!stagingDir) {
          stagingDir = mkdtempSync(join(tmpdir(), 'piframe-drop-'))
        }
        const rawName = typeof entry.name === 'string' && entry.name.trim().length > 0
          ? basename(entry.name.trim())
          : `dropped-file-${i + 1}`
        if (rawName === '.' || rawName === '..' || rawName === '.piframe' || rawName === '.git') {
          continue
        }
        let stagedPath = join(stagingDir, rawName)
        if (existsSync(stagedPath)) {
          stagedPath = join(stagingDir, `${i + 1}-${rawName}`)
        }
        writeFileSync(stagedPath, bytes)
        sourcePaths.push(stagedPath)
      }
    }

    if (sourcePaths.length === 0) {
      return []
    }
    return vm.importDropped(targetFolderRelPath, sourcePaths)
  } finally {
    if (stagingDir) {
      try {
        rmSync(stagingDir, { recursive: true, force: true })
      } catch {
        // Best-effort cleanup of dropped-file staging dir.
      }
    }
  }
}

function initializeServices(): void {
  appConfig = new AppConfigStore(app.getPath('userData'))

  const vm = new VaultManager({
    userDataDir: app.getPath('userData'),
    showItemInFolder: (fullPath) => {
      shell.showItemInFolder(fullPath)
    }
  })
  vaultManager = vm

  unsubWatchEvents = vm.onWatchEvent((event) => {
    sendToMainWindow(IPC_CHANNELS.vault.onWatchEvent, event)
  })

  piService = createPiService(vm)
  notebookService = createNotebookService(vm)
}

async function shutdownServices(): Promise<void> {
  if (shutdownPromise) {
    return shutdownPromise
  }
  shutdownPromise = (async () => {
    await notebookService?.disposeAll()
    await disposePiService()
    if (unsubWatchEvents) {
      unsubWatchEvents()
      unsubWatchEvents = null
    }
    if (vaultManager) {
      vaultManager.close()
    }
  })()
  return shutdownPromise
}

function registerIpcHandlers(): void {
  // --- vault.* ---
  ipcMain.handle(IPC_CHANNELS.vault.pickFolder, async () => {
    const options: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory']
    }
    const result =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  ipcMain.handle(IPC_CHANNELS.vault.open, async (_event, vaultPath: string) =>
    openVaultWithLifecycle(vaultPath)
  )

  ipcMain.handle(IPC_CHANNELS.vault.getRecent, () => requireVaultManager().getRecent())

  ipcMain.handle(IPC_CHANNELS.vault.removeRecent, (_event, vaultPath: string) =>
    requireVaultManager().removeRecent(vaultPath)
  )

  ipcMain.handle(IPC_CHANNELS.vault.getState, () => requireVaultManager().getState())

  ipcMain.handle(
    IPC_CHANNELS.vault.updateSettings,
    (_event, patch: Partial<VaultSettings>) => {
      const updated = requireVaultManager().updateSettings(patch)
      if (patch.theme !== undefined) {
        applyTheme(updated.theme, false)
      }
      return updated
    }
  )

  ipcMain.handle(IPC_CHANNELS.vault.getTree, () => requireVaultManager().getTree())

  // --- files.* ---
  ipcMain.handle(IPC_CHANNELS.files.read, (_event, relPath: string) =>
    requireVaultManager().readFile(relPath)
  )

  ipcMain.handle(IPC_CHANNELS.files.readForceUtf8, (_event, relPath: string) =>
    requireVaultManager().readFileForceUtf8(relPath)
  )

  ipcMain.handle(
    IPC_CHANNELS.files.write,
    (_event, relPath: string, content: string, expectedHash?: string | null) =>
      requireVaultManager().writeFile(relPath, content, expectedHash ?? null)
  )

  ipcMain.handle(
    IPC_CHANNELS.files.createFile,
    (_event, parentRelPath: string, name: string, initialContent?: string) =>
      requireVaultManager().createFile(parentRelPath, name, initialContent)
  )

  ipcMain.handle(
    IPC_CHANNELS.files.createFolder,
    (_event, parentRelPath: string, name: string) =>
      requireVaultManager().createFolder(parentRelPath, name)
  )

  ipcMain.handle(IPC_CHANNELS.files.rename, async (_event, relPath: string, newName: string) => {
    await notebookService?.stopSessionsForPrefix(relPath)
    return requireVaultManager().rename(relPath, newName)
  })

  ipcMain.handle(IPC_CHANNELS.files.delete, async (_event, relPath: string) => {
    await notebookService?.stopSessionsForPrefix(relPath)
    requireVaultManager().delete(relPath)
  })

  ipcMain.handle(
    IPC_CHANNELS.files.move,
    async (_event, sourceRelPath: string, targetFolderRelPath: string) => {
      await notebookService?.stopSessionsForPrefix(sourceRelPath)
      return requireVaultManager().move(sourceRelPath, targetFolderRelPath)
    }
  )

  ipcMain.handle(IPC_CHANNELS.files.revealInFinder, (_event, relPath: string) => {
    requireVaultManager().revealInFinder(relPath)
  })

  ipcMain.handle(
    IPC_CHANNELS.files.importDropped,
    (_event, targetFolderRelPath: string, entries: Array<string | DroppedFilePayload>) =>
      handleImportDropped(requireVaultManager(), targetFolderRelPath, entries)
  )

  // --- office.* ---
  ipcMain.handle(
    IPC_CHANNELS.office.writeDocument,
    (_event, relPath: string, payload: DocumentWritePayload, expectedHash?: string | null) =>
      requireVaultManager().writeOfficeDocument(relPath, payload, expectedHash ?? null)
  )

  ipcMain.handle(
    IPC_CHANNELS.office.writeSpreadsheet,
    (_event, relPath: string, workbook: SpreadsheetWorkbookData, expectedHash?: string | null) =>
      requireVaultManager().writeOfficeSpreadsheet(relPath, workbook, expectedHash ?? null)
  )

  ipcMain.handle(IPC_CHANNELS.office.convertToModern, (_event, relPath: string) =>
    requireVaultManager().convertOfficeToModern(relPath)
  )

  ipcMain.handle(
    IPC_CHANNELS.office.saveAsCopy,
    (_event, relPath: string, payload: OfficeSaveCopyPayload) =>
      requireVaultManager().saveOfficeCopy(relPath, payload)
  )

  ipcMain.handle(
    IPC_CHANNELS.office.exportDocumentPdf,
    async (
      _event,
      relPath: string,
      payload?: DocumentWritePayload
    ): Promise<OfficeExportPdfResult> => {
      const vm = requireVaultManager()
      const vaultPath = vm.getVaultPath()
      if (!vaultPath) {
        throw new VaultPathError('ENOENT', 'No vault is currently open.')
      }
      const normalized = normalizeRelPath(relPath)
      const absPath = resolveVaultPath(vaultPath, normalized, { mustExist: true })
      if (!statSync(absPath).isFile()) {
        throw new VaultPathError('EINVAL', `Not a file: ${normalized}`)
      }
      const ext = getFileExtension(posix.basename(normalized))
      if (ext !== 'doc' && ext !== 'docx') {
        throw new VaultPathError(
          'EINVAL',
          `PDF export is only supported for .doc and .docx files: ${normalized}`
        )
      }

      const defaultPath = defaultPdfExportPath(vaultPath, normalized)
      const saveOptions: Electron.SaveDialogOptions = {
        title: 'Export as PDF',
        defaultPath,
        filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
        properties: ['createDirectory', 'showOverwriteConfirmation']
      }
      const dialogResult =
        mainWindow && !mainWindow.isDestroyed()
          ? await dialog.showSaveDialog(mainWindow, saveOptions)
          : await dialog.showSaveDialog(saveOptions)
      if (dialogResult.canceled || !dialogResult.filePath) {
        return { status: 'canceled' }
      }

      let docPayload: DocumentWritePayload
      if (payload !== undefined) {
        docPayload = payload
      } else {
        const loaded = await readOfficeFile(vaultPath, normalized)
        if (loaded.kind !== 'document') {
          throw new VaultPathError('EINVAL', `Not a Word document: ${normalized}`)
        }
        docPayload = { html: loaded.html, pageMargins: loaded.pageMargins }
      }

      const title = parsePath(posix.basename(normalized)).name
      const printableHtml = buildPrintableDocumentHtml(docPayload, title)
      const pdfBytes = await renderPrintableHtmlToPdfBuffer(printableHtml, docPayload.pageMargins)
      const writtenPath = writePdfAtomic(dialogResult.filePath, pdfBytes)
      return { status: 'ok', filePath: writtenPath }
    }
  )

  // --- assets.* ---
  ipcMain.handle(
    IPC_CHANNELS.assets.saveImage,
    (_event, bytes: Uint8Array | ArrayBuffer, mimeType?: string) =>
      requireVaultManager().saveImage(normalizeBytesInput(bytes), mimeType)
  )

  ipcMain.handle(IPC_CHANNELS.assets.readSketch, (_event, relAssetPath: string) =>
    requireVaultManager().readSketch(relAssetPath)
  )

  ipcMain.handle(
    IPC_CHANNELS.assets.saveSketch,
    (_event, relAssetPath: string, data: SketchData, colors: SketchColors) =>
      requireVaultManager().saveSketch(relAssetPath, data, colors)
  )

  ipcMain.handle(IPC_CHANNELS.assets.getAssetUrl, (_event, relPath: string) =>
    requireVaultManager().getAssetUrl(relPath)
  )

  ipcMain.handle(IPC_CHANNELS.assets.pruneOrphans, () => requireVaultManager().pruneOrphans())

  // --- nav.* ---
  ipcMain.handle(IPC_CHANNELS.nav.setActiveFile, (_event, relPath: string | null) => {
    const vm = requireVaultManager()
    if (vm.getVaultPath() === null) return
    vm.setActiveFile(relPath)
  })

  ipcMain.handle(IPC_CHANNELS.nav.getHistory, (_event, limit?: number) =>
    requireVaultManager().getNavigationHistory(limit)
  )

  // --- pi.* ---
  ipcMain.handle(IPC_CHANNELS.pi.getStatus, async () => ensurePiService().getStatus())

  ipcMain.handle(IPC_CHANNELS.pi.recheckInstall, async () => ensurePiService().recheckInstall(true))

  ipcMain.handle(IPC_CHANNELS.pi.setBinaryPath, async (_event, binaryPath: string | null) =>
    ensurePiService().setBinaryPath(binaryPath)
  )

  ipcMain.handle(IPC_CHANNELS.pi.pickBinaryPath, async () => {
    const options: Electron.OpenDialogOptions = {
      title: 'Select pi executable',
      properties: ['openFile', 'showHiddenFiles']
    }
    const result =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  ipcMain.handle(
    IPC_CHANNELS.pi.setVaultTrust,
    async (_event, decision: 'approved' | 'denied' | null) =>
      ensurePiService().setVaultTrust(decision)
  )

  ipcMain.handle(IPC_CHANNELS.pi.listSessions, async () => {
    if (requireVaultManager().getVaultPath() === null) return []
    return ensurePiService().listSessions()
  })

  ipcMain.handle(IPC_CHANNELS.pi.createSession, async (_event, title?: string) =>
    ensurePiService().createSession(title)
  )

  ipcMain.handle(IPC_CHANNELS.pi.getSessionMessages, async (_event, sessionId: string) =>
    ensurePiService().getSessionMessages(sessionId)
  )

  ipcMain.handle(IPC_CHANNELS.pi.deleteSession, async (_event, sessionId: string) =>
    ensurePiService().deleteSession(sessionId)
  )

  ipcMain.handle(
    IPC_CHANNELS.pi.renameSession,
    async (_event, sessionId: string, title: string) =>
      ensurePiService().renameSession(sessionId, title)
  )

  ipcMain.handle(IPC_CHANNELS.pi.searchSessions, async (_event, query: string) => {
    if (requireVaultManager().getVaultPath() === null) return []
    return ensurePiService().searchSessions(query)
  })

  ipcMain.handle(IPC_CHANNELS.pi.setViewedSession, async (_event, sessionId: string | null) => {
    if (requireVaultManager().getVaultPath() === null) return
    await ensurePiService().setViewedSession(sessionId)
  })

  ipcMain.handle(
    IPC_CHANNELS.pi.stageMedia,
    async (_event, entries: DroppedFilePayload[]) =>
      ensurePiService().stageChatMedia(Array.isArray(entries) ? entries : [])
  )

  ipcMain.handle(IPC_CHANNELS.pi.stageVaultMedia, async (_event, relPath: string) =>
    ensurePiService().stageVaultChatMedia(relPath)
  )

  ipcMain.handle(IPC_CHANNELS.pi.discardMedia, async (_event, storageName: string) =>
    ensurePiService().discardChatMedia(storageName)
  )

  ipcMain.handle(
    IPC_CHANNELS.pi.sendMessage,
    async (
      _event,
      sessionId: string,
      text: string,
      quote?: ChatQuote,
      attachments?: ChatAttachment[],
      streamingBehavior?: PiStreamingBehavior
    ) => ensurePiService().sendMessage(sessionId, text, quote, attachments, streamingBehavior)
  )

  ipcMain.handle(IPC_CHANNELS.pi.abort, async (_event, sessionId: string) =>
    ensurePiService().abort(sessionId)
  )

  ipcMain.handle(IPC_CHANNELS.pi.clearQueue, async (_event, sessionId: string) =>
    ensurePiService().clearQueue(sessionId)
  )

  ipcMain.handle(IPC_CHANNELS.pi.getPendingExtensionDialog, async (_event, sessionId: string) => {
    if (requireVaultManager().getVaultPath() === null) return null
    return ensurePiService().getPendingExtensionDialog(sessionId)
  })

  ipcMain.handle(
    IPC_CHANNELS.pi.respondExtensionDialog,
    async (_event, sessionId: string, requestId: string, response: ExtensionDialogResponse) =>
      ensurePiService().respondExtensionDialog(sessionId, requestId, response)
  )

  ipcMain.handle(IPC_CHANNELS.pi.getLiveState, async (_event, sessionId?: string) => {
    if (requireVaultManager().getVaultPath() === null) return null
    return ensurePiService().getLiveState(sessionId)
  })

  ipcMain.handle(IPC_CHANNELS.pi.listModels, async (_event, sessionId?: string) => {
    if (requireVaultManager().getVaultPath() === null) return []
    return ensurePiService().listModels(sessionId)
  })

  ipcMain.handle(
    IPC_CHANNELS.pi.setModel,
    async (_event, sessionId: string, provider: string, modelId: string) =>
      ensurePiService().setModel(sessionId, provider, modelId)
  )

  ipcMain.handle(
    IPC_CHANNELS.pi.setThinkingLevel,
    async (_event, sessionId: string, level: PiThinkingLevel) =>
      ensurePiService().setThinkingLevel(sessionId, level)
  )

  ipcMain.handle(
    IPC_CHANNELS.pi.setSteeringMode,
    async (_event, sessionId: string, mode: PiQueueMode) =>
      ensurePiService().setSteeringMode(sessionId, mode)
  )

  ipcMain.handle(
    IPC_CHANNELS.pi.setFollowUpMode,
    async (_event, sessionId: string, mode: PiQueueMode) =>
      ensurePiService().setFollowUpMode(sessionId, mode)
  )

  ipcMain.handle(
    IPC_CHANNELS.pi.setAutoCompaction,
    async (_event, sessionId: string, enabled: boolean) =>
      ensurePiService().setAutoCompaction(sessionId, enabled)
  )

  ipcMain.handle(
    IPC_CHANNELS.pi.compact,
    async (_event, sessionId: string, customInstructions?: string) =>
      ensurePiService().compact(sessionId, customInstructions)
  )

  ipcMain.handle(IPC_CHANNELS.pi.listCommands, async (_event, sessionId?: string) => {
    if (requireVaultManager().getVaultPath() === null) return []
    return ensurePiService().listCommands(sessionId)
  })

  // --- app.* ---
  ipcMain.handle(IPC_CHANNELS.app.getTheme, () => resolveThemeState())

  ipcMain.handle(IPC_CHANNELS.app.setTheme, (_event, theme: ThemeId) => applyTheme(theme, true))

  ipcMain.handle(IPC_CHANNELS.app.openExternal, async (_event, url: string) => {
    await openValidatedExternalUrl(url)
  })

  // --- venvs.* ---
  ipcMain.handle(IPC_CHANNELS.venvs.list, async () => requireNotebookService().listVenvs())

  ipcMain.handle(IPC_CHANNELS.venvs.pickLocation, async (_event, defaultPath?: string) => {
    const activeVaultPath = vaultManager?.getVaultPath() ?? undefined
    const resolvedDefault =
      typeof defaultPath === 'string' && defaultPath.trim().length > 0
        ? defaultPath
        : activeVaultPath
    const options: Electron.OpenDialogOptions = {
      ...(resolvedDefault ? { defaultPath: resolvedDefault } : {}),
      properties: ['openDirectory', 'createDirectory']
    }
    const result =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  ipcMain.handle(
    IPC_CHANNELS.venvs.create,
    async (_event, args: { parentDir: string; name: string }) =>
      requireNotebookService().createVenv(args.parentDir, args.name)
  )

  ipcMain.handle(
    IPC_CHANNELS.venvs.registerExisting,
    async (_event, venvPath: string, name?: string) =>
      requireNotebookService().registerExistingVenv(venvPath, name)
  )

  ipcMain.handle(IPC_CHANNELS.venvs.repair, async (_event, venvPath: string) =>
    requireNotebookService().repairVenv(venvPath)
  )

  ipcMain.handle(IPC_CHANNELS.venvs.remove, async (_event, venvPath: string) =>
    requireNotebookService().removeVenv(venvPath)
  )

  ipcMain.handle(IPC_CHANNELS.venvs.bundledStatus, async () =>
    requireNotebookService().getBundledPythonStatus()
  )

  // --- notebook.* ---
  ipcMain.handle(IPC_CHANNELS.notebook.getVenv, async (_event, notebookPath: string) =>
    requireNotebookService().getNotebookVenv(notebookPath)
  )

  ipcMain.handle(
    IPC_CHANNELS.notebook.setVenv,
    async (_event, notebookPath: string, venvPath: string | null) =>
      requireNotebookService().setNotebookVenv(notebookPath, venvPath)
  )

  ipcMain.handle(IPC_CHANNELS.notebook.getStatus, async (_event, notebookPath: string) =>
    requireNotebookService().getStatus(notebookPath)
  )

  ipcMain.handle(
    IPC_CHANNELS.notebook.runCell,
    async (_event, args: { notebookPath: string; cellId: string; code: string }) =>
      requireNotebookService().runCell(args)
  )

  ipcMain.handle(IPC_CHANNELS.notebook.interrupt, async (_event, notebookPath: string) =>
    requireNotebookService().interrupt(notebookPath)
  )

  ipcMain.handle(IPC_CHANNELS.notebook.restart, async (_event, notebookPath: string) =>
    requireNotebookService().restart(notebookPath)
  )

  ipcMain.handle(IPC_CHANNELS.notebook.stop, async (_event, notebookPath: string) =>
    requireNotebookService().stop(notebookPath)
  )
}

function createWindow(): BrowserWindow {
  const isMac = process.platform === 'darwin'
  const themeState = resolveThemeState()
  const solidBg = themeState.effectiveAppearance === 'light' ? PANDA_SOLID_BG : BOND_SOLID_BG
  const hasOpenVault = (vaultManager?.getVaultPath() ?? null) !== null
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const bounds = hasOpenVault
    ? workArea
    : computeWelcomeWindowBounds(workArea, vaultManager?.getRecent().length ?? 0)
  const minSize = hasOpenVault
    ? computeWorkspaceMinimumSize(workArea)
    : computeWelcomeMinimumSize(workArea)

  const appIcon = loadAppIcon()
  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: minSize.width,
    minHeight: minSize.height,
    show: false,
    ...(appIcon ? { icon: appIcon } : {}),
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    ...(isMac && !themeState.reducedTransparency
      ? {
          vibrancy: 'under-window' as const,
          visualEffectState: 'followWindow' as const,
          backgroundColor: '#00000000'
        }
      : { backgroundColor: solidBg }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false
    }
  })

  win.once('ready-to-show', () => {
    win.show()
  })

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null
    }
    void notebookService?.disposeAll().catch(() => {
      // Best-effort cleanup on window close.
    })
    void disposePiService().catch(() => {
      // Best-effort cleanup on window close.
    })
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    void openValidatedExternalUrl(url).catch(() => {
      // Ignore disallowed external protocols.
    })
    return { action: 'deny' }
  })

  const devServerOrigin = process.env.ELECTRON_RENDERER_URL
    ? new URL(process.env.ELECTRON_RENDERER_URL).origin
    : null

  win.webContents.on('will-navigate', (event, targetUrl) => {
    try {
      const parsed = new URL(targetUrl)
      if (devServerOrigin && parsed.origin === devServerOrigin) {
        return
      }
      if (parsed.protocol === 'file:' && targetUrl.endsWith('/renderer/index.html')) {
        return
      }
      event.preventDefault()
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        void openValidatedExternalUrl(targetUrl).catch(() => {})
      }
    } catch {
      event.preventDefault()
    }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return win
}

app.whenReady().then(() => {
  nativeTheme.themeSource = 'dark'

  if (process.platform === 'darwin') {
    const dockIcon = loadAppIcon()
    if (dockIcon) app.dock?.setIcon(dockIcon)
  }

  initializeServices()
  registerPiframeAssetProtocol(() => vaultManager?.getVaultPath() ?? null)
  registerIpcHandlers()

  // Deny all browser permissions by default.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(false)
  })
  session.defaultSession.setPermissionCheckHandler(() => false)

  nativeTheme.on('updated', () => {
    const state = resolveThemeState()
    syncWindowAppearance(mainWindow, state)
    sendToMainWindow(IPC_CHANNELS.app.onThemeChanged, state)
  })

  mainWindow = createWindow()

  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      ensurePiService()
      mainWindow = createWindow()
    }
  })
})

const SHUTDOWN_TIMEOUT_MS = 3_000

app.on('before-quit', (event) => {
  event.preventDefault()
  if (isQuitting) return
  isQuitting = true

  const forceExitTimer = setTimeout(() => {
    app.exit(0)
  }, SHUTDOWN_TIMEOUT_MS)
  forceExitTimer.unref()

  void shutdownServices()
    .catch(() => {
      // Best-effort cleanup on app exit.
    })
    .finally(() => {
      clearTimeout(forceExitTimer)
      app.exit(0)
    })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

export { mainWindow }
