import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  powerMonitor,
  protocol,
  screen,
  session,
  shell
} from 'electron'
import { IPC_CHANNELS } from '../shared/ipc'
import {
  PROVIDER_SETTING_KEYS,
  SHARED_PROJECT_SETTING_KEYS,
  type ChatAttachment,
  type ChatBlockResponse,
  type ChatQuote,
  type CustomProviderApi,
  type CustomProviderConfig,
  type EditorContextMenuAction,
  type ExtensionDialogResponse,
  type ExtensionSettingsReadScope,
  type ExtensionSettingsScope,
  type ExtensionSettingsTarget,
  type FileWriteContext,
  type PiBuiltinExtensionId,
  type PiCodemodeSettingsPatch,
  type PiExtensionOverrideState,
  type PiMcpServerConfigInput,
  type PiMcpServerPatch,
  type PiPackageScope,
  type PiQueueMode,
  type PiStreamingBehavior,
  type PiThinkingLevel,
  type PiframeNavigationResult,
  type PiframeSettingKey,
  type PiframeSettingsScope,
  type TerminalCreateOptions,
  type ThemeId,
  type ThemeState,
  type ProjectSettings,
  type ProjectState,
  type ProjectTreeNode,
  type WindowContextInfo
} from '../shared/types'
import { DictationService } from './dictation'
import { createApplicationMenuController, type ApplicationMenuController } from './menu'
import {
  PIFRAME_EXT_SCHEME_PRIVILEGE,
  PiframeExtensionManager,
  registerPiframeExtProtocol
} from './extensions'
import {
  NavigationCoordinator,
  type InstalledWorkspaceDescriptor
} from './navigation/coordinator'
import { cleanupChatMediaStagingDir, PiAuthManager, PiSdkService } from './pi'
import {
  SpellcheckService,
  buildEditorContextMenuPayload,
  executeEditorContextMenuAction
} from './spellcheck'
import { TerminalManager } from './terminal'
import {
  PIFRAME_ASSET_SCHEME_PRIVILEGE,
  registerPiframeAssetProtocol,
  scaffoldExampleProject,
  shouldBlockProjectFrameNavigation,
  shouldBlockProjectFrameRequest,
  UNREGISTERED_FILE_LAYER_STATUS,
  PROJECT_ASSET_ORIGIN,
  ProjectFrameTrustTracker,
  ProjectManager,
  ProjectPathError
} from './project'
import { VoiceService, wantsMic } from './voice'
import { createShutdownController } from './shutdown'
import { createElectronAppUpdater, type AppUpdater } from './updates'
import { RELEASE_REPO } from '../shared/updates/release'
import { applyCustomUserDataDir } from './user-data'
import {
  computeOnboardingMinimumSize,
  computeOnboardingWindowBounds,
  computeWelcomeMinimumSize,
  computeWelcomeWindowBounds,
  computeWorkspaceMinimumSize
} from './window-bounds'
import {
  createWindowRevealGate,
  resolveWindowSurfaceOptions,
  type WindowMode
} from './window-transition'
import { promotePrimaryWorkspaceWindow } from './window-primary'

const __dirname = dirname(fileURLToPath(import.meta.url))

const BOND_SOLID_BG = '#111110'
const PANDA_SOLID_BG = '#faf8f5'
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

// Redirect Electron's userData directory when requested via PIFRAME_USER_DATA_DIR BEFORE `app.whenReady()`.
applyCustomUserDataDir(app)

// Register `piframe-asset://` and `piframe-ext://` as privileged schemes BEFORE `app.whenReady()`.
protocol.registerSchemesAsPrivileged([
  {
    scheme: PIFRAME_ASSET_SCHEME_PRIVILEGE.scheme,
    privileges: { ...PIFRAME_ASSET_SCHEME_PRIVILEGE.privileges }
  },
  {
    scheme: PIFRAME_EXT_SCHEME_PRIVILEGE.scheme,
    privileges: { ...PIFRAME_EXT_SCHEME_PRIVILEGE.privileges }
  }
])

const windows = new Set<BrowserWindow>()
const windowContexts = new Map<number, WindowContextInfo>()
const terminalOpenByWindow = new Map<number, boolean>()
const projectFrameTrustTracker = new ProjectFrameTrustTracker()
let transitioningWelcomeWindow: BrowserWindow | null = null
const opaqueWindows = new WeakSet<BrowserWindow>()
let projectOpenInFlight: Promise<ProjectState> | null = null
const pendingWindowReadyCallbacks = new Map<number, () => void>()
let currentTheme: ThemeId = 'bond'
let projectManager: ProjectManager | null = null
let navigationCoordinator: NavigationCoordinator | null = null
let authManager: PiAuthManager | null = null
let extensionManager: PiframeExtensionManager | null = null
let piService: PiSdkService | null = null
let voiceService: VoiceService | null = null
let dictationService: DictationService | null = null
let spellcheckService: SpellcheckService | null = null
let terminalManager: TerminalManager | null = null
let menuController: ApplicationMenuController | null = null
let appUpdater: AppUpdater | null = null
let unsubUpdateEvents: (() => void) | null = null
let unsubPiEvents: (() => void) | null = null
let unsubPkgProgress: (() => void) | null = null
let unsubMcpAuthEvents: (() => void) | null = null
let unsubExtEvents: (() => void) | null = null
let unsubExtSettingsEvents: (() => void) | null = null
let unsubExtServices: (() => void) | null = null
let unsubWatchEvents: (() => void) | null = null
let unsubSettingsEvents: (() => void) | null = null
let unsubFileLayerStatus: (() => void) | null = null
let shutdownPromise: Promise<void> | null = null
const isDev = Boolean(process.env['ELECTRON_RENDERER_URL'])

/**
 * Deny by default. Allow `'media'` ONLY when the request comes from the main frame,
 * requests audio-only media, and that WebContents currently holds the single-owner mic lease.
 */
function allowPermission(permission: string, details: unknown, senderId?: number): boolean {
  if (permission !== 'media') return false
  const d = (details ?? {}) as { mediaTypes?: unknown; mediaType?: unknown }
  const types = Array.isArray(d.mediaTypes)
    ? (d.mediaTypes as unknown[])
    : typeof d.mediaType === 'string'
      ? [d.mediaType]
      : []
  return (
    senderId !== undefined &&
    wantsMic(senderId) &&
    types.length > 0 &&
    types.every((t) => t === 'audio')
  )
}

function broadcastToWindows(
  channel: string,
  payload: unknown,
  options?: { excludeWindow?: BrowserWindow | null; excludeSenderId?: number }
): void {
  for (const win of windows) {
    if (win.isDestroyed() || win === transitioningWelcomeWindow) continue
    if (options?.excludeWindow && win === options.excludeWindow) continue
    if (
      options?.excludeSenderId !== undefined &&
      win.webContents.id === options.excludeSenderId
    ) {
      continue
    }
    win.webContents.send(channel, payload)
  }
}

function sendToWindow(windowId: number, channel: string, payload: unknown): void {
  for (const win of windows) {
    if (win.isDestroyed() || win.webContents.id !== windowId) continue
    win.webContents.send(channel, payload)
    return
  }
}

function findWindowById(windowId: number): BrowserWindow | null {
  for (const win of windows) {
    if (!win.isDestroyed() && win.webContents.id === windowId) return win
  }
  return null
}

function isWorkspaceWindow(win: BrowserWindow | null): win is BrowserWindow {
  return Boolean(
    win &&
      !win.isDestroyed() &&
      !opaqueWindows.has(win) &&
      win !== transitioningWelcomeWindow &&
      projectManager?.getProjectPath() !== null
  )
}

function isWorkspaceWindowById(windowId: number): boolean {
  return isWorkspaceWindow(findWindowById(windowId))
}

function syncMenuForWindow(win: BrowserWindow | null): void {
  if (!menuController) return
  const target = win && !win.isDestroyed() ? win : BrowserWindow.getFocusedWindow()
  if (!isWorkspaceWindow(target)) {
    menuController.syncTerminalMenuState({ enabled: false, checked: false })
    return
  }
  const open = terminalOpenByWindow.get(target.webContents.id) ?? false
  menuController.syncTerminalMenuState({ enabled: true, checked: open })
}

function toggleTerminalInFocusedWindow(): void {
  const focused = BrowserWindow.getFocusedWindow()
  if (!isWorkspaceWindow(focused)) return
  focused.webContents.send(IPC_CHANNELS.terminal.onToggle)
}

function requireTerminalManager(): TerminalManager {
  if (!terminalManager) {
    throw new Error('TerminalManager is not initialized.')
  }
  return terminalManager
}

function requireNavigationCoordinator(): NavigationCoordinator {
  if (!navigationCoordinator) {
    navigationCoordinator = new NavigationCoordinator({
      isWindowOpen: (windowId) => isWorkspaceWindowById(windowId),
      getFocusedWindowId: () => {
        const focused = BrowserWindow.getFocusedWindow()
        return isWorkspaceWindow(focused) ? focused.webContents.id : null
      },
      sendCommand: (windowId, command) => {
        sendToWindow(windowId, IPC_CHANNELS.nav.onCommand, command)
      },
      getSessionTargetWindowId: (sessionId) =>
        piService?.getSessionTargetWindowId(sessionId) ?? { windowId: null, wasBound: false },
      getProjectPath: () => projectManager?.getProjectPath() ?? null,
      resolveExistingProjectEntry: (relPath) =>
        requireProjectManager().validateExistingProjectPath(relPath),
      getInstalledWorkspaces: () => {
        const exts = extensionManager?.getExtensions() ?? []
        const out: InstalledWorkspaceDescriptor[] = []
        for (const ext of exts) {
          if (ext.enabled === false) continue
          for (const ws of ext.workspaces) {
            out.push({
              extensionId: ws.extensionId,
              workspaceId: ws.id,
              label: ws.label,
              ...(ws.iconUrl ? { icon: ws.iconUrl } : {}),
              extensionName: ext.name,
              ...(ws.order !== undefined ? { order: ws.order } : {})
            })
          }
        }
        return out
      },
      getHiddenRibbonWorkspaces: () =>
        projectManager?.getProjectPath() !== null
          ? (projectManager?.getSettings().hiddenRibbonWorkspaces ?? [])
          : [],
      getFallbackActiveFile: () => projectManager?.getActiveFile() ?? null
    })
  }
  return navigationCoordinator
}

function extractSharedSettingsPatch(
  patch: Partial<ProjectSettings>,
  updated: ProjectSettings
): Partial<ProjectSettings> {
  const shared: Partial<ProjectSettings> = {}
  for (const key of SHARED_PROJECT_SETTING_KEYS) {
    if (patch[key] !== undefined) {
      ;(shared as Record<string, unknown>)[key] = updated[key]
    }
  }
  return shared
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
  const surface = resolveWindowSurfaceOptions({
    mode: opaqueWindows.has(win) ? 'welcome' : 'workspace',
    platform: process.platform,
    solidBackgroundColor: solidBg,
    reducedTransparency: state.reducedTransparency
  })
  if (process.platform === 'darwin') {
    win.setVibrancy(surface.vibrancy ?? null)
  }
  win.setBackgroundColor(surface.backgroundColor)
}

function applyTheme(
  theme: ThemeId,
  persistToProject: boolean,
  options?: { syncWindows?: boolean }
): ThemeState {
  currentTheme = theme
  nativeTheme.themeSource =
    theme === 'system' ? 'system' : theme === 'panda' ? 'light' : 'dark'

  const state = resolveThemeState()
  const shouldSyncWindows = options?.syncWindows !== false
  if (shouldSyncWindows) {
    for (const win of windows) {
      if (win === transitioningWelcomeWindow) continue
      syncWindowAppearance(win, state)
    }
  }

  if (
    persistToProject &&
    projectManager !== null &&
    projectManager.getProjectPath() !== null &&
    projectManager.getSettings().theme !== theme
  ) {
    projectManager.updateSettings({ theme })
  }

  if (shouldSyncWindows) {
    broadcastToWindows(IPC_CHANNELS.app.onThemeChanged, state)
  }
  return state
}

function requireProjectManager(): ProjectManager {
  if (!projectManager) {
    throw new Error('ProjectManager is not initialized.')
  }
  return projectManager
}

async function clearProjectAssetOriginStorage(): Promise<void> {
  try {
    if (!app.isReady()) return
    const defaultSession = session?.defaultSession
    if (!defaultSession || typeof defaultSession.clearStorageData !== 'function') return
    await defaultSession.clearStorageData({ origin: PROJECT_ASSET_ORIGIN })
  } catch {
    // Best-effort storage clearing.
  }
}

function requireAuthManager(): PiAuthManager {
  if (!authManager) {
    authManager = new PiAuthManager({
      onAuthFlowEvent: (event) => {
        broadcastToWindows(IPC_CHANNELS.pi.onAuthFlowEvent, event)
      },
      openExternal: openValidatedExternalUrl
    })
  }
  return authManager
}

function requireExtensionManager(): PiframeExtensionManager {
  if (!extensionManager) {
    const nav = requireNavigationCoordinator()
    extensionManager = new PiframeExtensionManager({
      navigation: {
        getActiveFile: (options) => nav.getActiveFile(options),
        getNavigationHistory: (limit) => projectManager?.getNavigationHistory(limit) ?? [],
        listWorkspaces: (options) => nav.listWorkspaces(options),
        getActiveWorkspace: (options) => nav.getActiveWorkspace(options),
        openFile: (relPath, options) => nav.openFile(relPath, options),
        openWorkspace: (target, options) => nav.openWorkspace(target, options),
        navigateWorkspace: (req, options) => nav.navigateWorkspace(req, options)
      },
      project: {
        files: {
          stat: (relPath) => requireProjectManager().statFile(relPath),
          readText: (relPath) => requireProjectManager().readText(relPath),
          readBytes: (relPath) => requireProjectManager().readBytes(relPath),
          writeText: (relPath, content, expectedHash) =>
            requireProjectManager().writeText(relPath, content, expectedHash),
          writeBytes: (relPath, bytes, expectedHash) =>
            requireProjectManager().writeBytes(relPath, bytes, expectedHash)
        },
        setFileLayer: (layer) => {
          projectManager?.setFileLayer(layer)
        },
        getFileLayerStatus: () =>
          projectManager?.getFileLayerStatus() ?? { ...UNREGISTERED_FILE_LAYER_STATUS },
        onFileLayerStatusChanged: (listener) =>
          projectManager?.onFileLayerStatusChanged(listener) ?? (() => {}),
        lockFileLayer: () => {
          projectManager?.lockFileLayer()
          projectFrameTrustTracker.clearAll()
          void clearProjectAssetOriginStorage()
        },
        registerContextActionProvider: (extensionId, provider) =>
          requireProjectManager().registerContextActionProvider(extensionId, provider)
      },
      system: {
        onResume: (handler) => {
          powerMonitor.on('resume', handler)
          return () => {
            powerMonitor.off('resume', handler)
          }
        }
      }
    })
    unsubExtEvents = extensionManager.onEvent((event) => {
      broadcastToWindows(IPC_CHANNELS.extensions.onEvent, event)
    })
    unsubExtSettingsEvents = extensionManager.onSettingsChanged((event) => {
      broadcastToWindows(IPC_CHANNELS.extensions.onSettingsChanged, event)
    })
    unsubExtServices = extensionManager.onServicesChanged((services) => {
      broadcastToWindows(IPC_CHANNELS.extensions.onServicesChanged, services)
    })
  }
  return extensionManager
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

function createPiService(vm: ProjectManager): PiSdkService {
  const service = new PiSdkService(vm, {
    authManager: requireAuthManager(),
    extensionManager: requireExtensionManager(),
    normalizeImage: normalizeImageWithElectron,
    openExternal: openValidatedExternalUrl
  })
  unsubPiEvents = service.onEvent((event) => {
    broadcastToWindows(IPC_CHANNELS.pi.onEvent, event)
  })
  unsubPkgProgress = service.onPackageProgress((event) => {
    broadcastToWindows(IPC_CHANNELS.pi.onPackageProgress, event)
  })
  unsubMcpAuthEvents = service.onMcpAuthFlowEvent((event) => {
    broadcastToWindows(IPC_CHANNELS.pi.onMcpAuthFlowEvent, event)
  })
  return service
}

async function disposePiService(): Promise<void> {
  if (unsubPiEvents) {
    unsubPiEvents()
    unsubPiEvents = null
  }
  if (unsubPkgProgress) {
    unsubPkgProgress()
    unsubPkgProgress = null
  }
  if (unsubMcpAuthEvents) {
    unsubMcpAuthEvents()
    unsubMcpAuthEvents = null
  }
  if (piService) {
    const current = piService
    piService = null
    await current.dispose()
  }
}

function ensurePiService(): PiSdkService {
  const vm = requireProjectManager()
  if (!piService) {
    piService = createPiService(vm)
  }
  return piService
}

function transitionWelcomeToWorkspace(welcomeWin: BrowserWindow): Promise<void> {
  const { workArea } = screen.getDisplayMatching(welcomeWin.getBounds())
  transitioningWelcomeWindow = welcomeWin

  return new Promise<void>((resolve) => {
    let finished = false
    let workspaceWin: BrowserWindow | null = null

    const finish = (): void => {
      if (finished) return
      finished = true
      if (transitioningWelcomeWindow === welcomeWin) {
        transitioningWelcomeWindow = null
      }
      welcomeWin.removeListener('closed', onWelcomeClosedEarly)
      resolve()
    }

    const onWelcomeClosedEarly = (): void => {
      if (finished) return
      if (workspaceWin && !workspaceWin.isDestroyed()) {
        workspaceWin.destroy()
      }
      finish()
    }

    welcomeWin.once('closed', onWelcomeClosedEarly)

    workspaceWin = createWindow({
      mode: 'workspace',
      workArea,
      onReadyToReveal: (win) => {
        if (finished) return
        if (shutdownPromise !== null || welcomeWin.isDestroyed() || win.isDestroyed()) {
          if (!win.isDestroyed()) {
            win.destroy()
          }
          finish()
          return
        }

        win.show()
        win.focus()
        finish()
        syncMenuForWindow(win)

        if (!welcomeWin.isDestroyed()) {
          welcomeWin.destroy()
        }
      }
    })

    workspaceWin.once('closed', () => {
      if (!finished) {
        finish()
      }
    })
  })
}

function computeCascadedWorkspaceBounds(
  sourceWin: BrowserWindow | null,
  workArea: Electron.Rectangle
): Electron.Rectangle {
  if (!sourceWin || sourceWin.isDestroyed() || sourceWin.isFullScreen() || sourceWin.isMaximized()) {
    return workArea
  }
  const source = sourceWin.getBounds()
  const fillsWorkArea =
    Math.abs(source.width - workArea.width) <= 8 && Math.abs(source.height - workArea.height) <= 8
  if (fillsWorkArea) {
    return workArea
  }
  const width = Math.min(source.width, workArea.width)
  const height = Math.min(source.height, workArea.height)
  const offset = 28
  const maxX = workArea.x + Math.max(0, workArea.width - width)
  const maxY = workArea.y + Math.max(0, workArea.height - height)
  const nextX = source.x + offset <= maxX ? source.x + offset : workArea.x + Math.min(offset, maxX - workArea.x)
  const nextY = source.y + offset <= maxY ? source.y + offset : workArea.y + Math.min(offset, maxY - workArea.y)
  return { x: Math.round(nextX), y: Math.round(nextY), width, height }
}

function openWorkspaceWindow(sourceWin: BrowserWindow | null, workspaceId: string): void {
  const vm = requireProjectManager()
  if (vm.getProjectPath() === null) {
    throw new Error('No project is currently open.')
  }
  const cleanWorkspaceId =
    typeof workspaceId === 'string' && workspaceId.trim().length > 0 ? workspaceId.trim() : 'files'
  const workArea =
    sourceWin && !sourceWin.isDestroyed()
      ? screen.getDisplayMatching(sourceWin.getBounds()).workArea
      : screen.getPrimaryDisplay().workArea
  const bounds = computeCascadedWorkspaceBounds(sourceWin, workArea)

  createWindow({
    mode: 'workspace',
    workArea,
    bounds,
    initialWorkspaceId: cleanWorkspaceId,
    isSecondaryWindow: true
  })
}

async function openProjectWithLifecycleInner(
  projectPath: string,
  requestingWindow?: BrowserWindow | null
): Promise<ProjectState> {
  const vm = requireProjectManager()
  if (typeof projectPath !== 'string' || projectPath.trim().length === 0) {
    throw new ProjectPathError('EINVAL', 'Project path must not be empty.')
  }
  if (!existsSync(projectPath) || !statSync(projectPath).isDirectory()) {
    throw new ProjectPathError('ENOENT', `Project directory does not exist: ${projectPath}`)
  }

  const hadProjectOpen = vm.getProjectPath() !== null
  const targetWin =
    requestingWindow && !requestingWindow.isDestroyed()
      ? requestingWindow
      : [...windows].find((w) => !w.isDestroyed()) ?? null

  if (hadProjectOpen) {
    // Option B: switching projects switches the requesting window and closes all other windows from the previous project.
    for (const win of [...windows]) {
      if (win !== targetWin && !win.isDestroyed()) {
        win.close()
      }
    }
    if (targetWin && !targetWin.isDestroyed()) {
      const targetWcId = targetWin.webContents.id
      const nextContext: WindowContextInfo = {
        windowId: targetWcId,
        initialWorkspaceId: null,
        isSecondaryWindow: false
      }
      windowContexts.set(targetWcId, nextContext)
      sendToWindow(targetWcId, IPC_CHANNELS.app.onWindowContextChanged, nextContext)
    }
    navigationCoordinator?.handleProjectChanged()
  }

  dictationService?.stop(true)
  await voiceService?.stopAllVoice(true)
  terminalManager?.disposeAll()
  terminalOpenByWindow.clear()
  if (!hadProjectOpen && piService) {
    // Allow any in-flight onboarding extension install to finish persisting before switching to workspace.
    await piService.waitForPackageMutations().catch(() => undefined)
  }
  await disposePiService()
  projectFrameTrustTracker.clearAll()
  await clearProjectAssetOriginStorage()

  let state: ProjectState
  try {
    state = vm.open(projectPath)
  } finally {
    piService = createPiService(vm)
  }

  // Eagerly discover extensions so the left ribbon, file handlers, and file layers populate immediately.
  await piService.ensureResourcesLoaded(true).catch(() => undefined)
  // Re-read state so `state.tree` reflects any registered file layer (e.g. lock badges, suffix mapping).
  state = vm.getState() ?? state

  if (!hadProjectOpen && targetWin && !targetWin.isDestroyed()) {
    const welcomeWin = targetWin
    transitioningWelcomeWindow = welcomeWin
    try {
      applyTheme(state.settings.theme, false, { syncWindows: false })
      await transitionWelcomeToWorkspace(welcomeWin)
    } finally {
      if (transitioningWelcomeWindow === welcomeWin) {
        transitioningWelcomeWindow = null
      }
    }
  } else {
    applyTheme(state.settings.theme, false)
    if (!hadProjectOpen && (!targetWin || targetWin.isDestroyed())) {
      createWindow({ mode: 'workspace' })
    }
  }

  syncMenuForWindow(BrowserWindow.getFocusedWindow())

  return state
}

async function openProjectWithLifecycle(
  projectPath: string,
  requestingWindow?: BrowserWindow | null
): Promise<ProjectState> {
  if (projectOpenInFlight) {
    return projectOpenInFlight
  }
  const run = openProjectWithLifecycleInner(projectPath, requestingWindow).finally(() => {
    if (projectOpenInFlight === run) {
      projectOpenInFlight = null
    }
  })
  projectOpenInFlight = run
  return run
}

function normalizeBytesInput(input: Uint8Array | ArrayBuffer): Uint8Array {
  if (input instanceof Uint8Array) return input
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  if (ArrayBuffer.isView(input)) {
    const view = input as ArrayBufferView
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
  }
  throw new Error('Expected Uint8Array or ArrayBuffer for binary payload.')
}

function handleImportDropped(
  vm: ProjectManager,
  targetFolderRelPath: string,
  entries: Array<string | DroppedFilePayload>
): ProjectTreeNode[] {
  if (!Array.isArray(entries) || entries.length === 0) {
    return []
  }

  const sourcePaths: string[] = []
  let stagingDir: string | null = null

  try {
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]
      if (typeof entry === 'string') {
        if (entry.trim().length > 0) sourcePaths.push(entry)
        continue
      }
      if (!entry || typeof entry !== 'object') continue
      if (typeof entry.sourcePath === 'string' && entry.sourcePath.trim().length > 0) {
        sourcePaths.push(entry.sourcePath)
        continue
      }
      if (entry.bytes !== undefined) {
        const bytes = normalizeBytesInput(entry.bytes)
        if (!stagingDir) {
          stagingDir = mkdtempSync(join(tmpdir(), 'piframe-drop-'))
        }
        const rawName =
          typeof entry.name === 'string' && entry.name.trim().length > 0
            ? basename(entry.name.trim())
            : `dropped-file-${i + 1}`
        if (rawName === '.' || rawName === '..') {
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

    if (sourcePaths.length === 0) return []
    return vm.importDropped(targetFolderRelPath, sourcePaths)
  } finally {
    if (stagingDir) {
      try {
        rmSync(stagingDir, { recursive: true, force: true })
      } catch {
        // Best-effort cleanup.
      }
    }
  }
}

function initializeServices(): void {
  const vm = new ProjectManager({
    showItemInFolder: (fullPath) => {
      shell.showItemInFolder(fullPath)
    }
  })
  projectManager = vm

  unsubWatchEvents = vm.onWatchEvent((event) => {
    broadcastToWindows(IPC_CHANNELS.project.onWatchEvent, event)
  })
  unsubSettingsEvents = vm.onSettingsChanged(({ settings }) => {
    applyTheme(settings.theme, false)
    const sharedPatch: Partial<ProjectSettings> = {}
    for (const key of SHARED_PROJECT_SETTING_KEYS) {
      ;(sharedPatch as Record<string, unknown>)[key] = settings[key]
    }
    broadcastToWindows(IPC_CHANNELS.project.onSettingsChanged, sharedPatch)
  })
  unsubFileLayerStatus = vm.onFileLayerStatusChanged((status) => {
    if (status.registered && status.locked) {
      projectFrameTrustTracker.clearAll()
      void clearProjectAssetOriginStorage()
    }
    broadcastToWindows(IPC_CHANNELS.project.onFileLayerStatusChanged, status)
  })

  requireAuthManager()
  requireExtensionManager()
  piService = createPiService(vm)
  void piService.ensureResourcesLoaded().catch(() => undefined)

  voiceService = new VoiceService({
    getAuth: async () => requireAuthManager(),
    getSettings: () => (vm.getProjectPath() === null ? null : vm.getSettings()),
    getVoiceContext: (sessionId, windowId) => ensurePiService().getVoiceContext(sessionId, windowId),
    runDelegation: (sessionId, callId, task) =>
      ensurePiService().runVoiceDelegation(sessionId, callId, task),
    cancelDelegation: (sessionId, callId) =>
      ensurePiService().cancelVoiceDelegation(sessionId, callId),
    commitTurn: (sessionId, turn) => ensurePiService().commitVoiceTurn(sessionId, turn)
  })

  dictationService = new DictationService({
    getAuth: async () => requireAuthManager(),
    getSettings: () => (vm.getProjectPath() === null ? null : vm.getSettings())
  })

  spellcheckService = new SpellcheckService({
    session: session.defaultSession,
    getEnabled: () => vm.getScopedSettings().globalSettings.spellcheckEnabled ?? true,
    setEnabled: (enabled) => {
      vm.updateSettings({ spellcheckEnabled: enabled }, 'global')
      broadcastToWindows(IPC_CHANNELS.project.onSettingsChanged, { spellcheckEnabled: enabled })
    },
    onChanged: (state) => {
      broadcastToWindows(IPC_CHANNELS.spellcheck.onChanged, state)
    }
  })

  terminalManager = new TerminalManager({
    getProjectPath: () => projectManager?.getProjectPath() ?? null,
    onData: (ownerWindowId, event) => {
      sendToWindow(ownerWindowId, IPC_CHANNELS.terminal.onData, event)
    },
    onExit: (ownerWindowId, event) => {
      sendToWindow(ownerWindowId, IPC_CHANNELS.terminal.onExit, event)
    }
  })

  appUpdater = createElectronAppUpdater({
    isDev,
    whyNotNow: async () => {
      if (piService?.hasActiveTurn()) {
        return 'A chat response is still running. Wait for it to finish, then install the update.'
      }
      if (voiceService?.isActive()) {
        return 'A voice session is active. End it, then install the update.'
      }
      if (dictationService?.isActive()) {
        return 'Dictation is active. Stop it, then install the update.'
      }
      return null
    }
  })
  unsubUpdateEvents = appUpdater.onChanged((info) => {
    broadcastToWindows(IPC_CHANNELS.app.onUpdateChanged, info)
  })
}

async function shutdownServices(): Promise<void> {
  if (shutdownPromise) return shutdownPromise
  shutdownPromise = (async () => {
    try {
      appUpdater?.dispose()
    } catch {
      // Best-effort cleanup during shutdown.
    }
    if (unsubUpdateEvents) {
      unsubUpdateEvents()
      unsubUpdateEvents = null
    }
    try {
      navigationCoordinator?.dispose()
    } catch {
      // Best-effort cleanup during shutdown.
    }
    try {
      dictationService?.stop(false)
    } catch {
      // Best-effort cleanup during shutdown.
    }
    try {
      terminalManager?.disposeAll()
      terminalOpenByWindow.clear()
    } catch {
      // Best-effort cleanup during shutdown.
    }
    try {
      await voiceService?.stopAllVoice(false)
    } catch {
      // Best-effort cleanup during shutdown.
    }
    try {
      await disposePiService()
    } catch {
      // Best-effort cleanup during shutdown.
    }
    if (unsubExtEvents) {
      unsubExtEvents()
      unsubExtEvents = null
    }
    if (unsubExtSettingsEvents) {
      unsubExtSettingsEvents()
      unsubExtSettingsEvents = null
    }
    if (unsubExtServices) {
      unsubExtServices()
      unsubExtServices = null
    }
    try {
      await extensionManager?.dispose()
    } catch {
      // Best-effort cleanup during shutdown.
    }
    try {
      await authManager?.dispose()
    } catch {
      // Best-effort cleanup during shutdown.
    }
    if (unsubWatchEvents) {
      unsubWatchEvents()
      unsubWatchEvents = null
    }
    if (unsubSettingsEvents) {
      unsubSettingsEvents()
      unsubSettingsEvents = null
    }
    if (unsubFileLayerStatus) {
      unsubFileLayerStatus()
      unsubFileLayerStatus = null
    }
    try {
      projectManager?.close()
    } catch {
      // Best-effort cleanup during shutdown.
    }
    try {
      projectFrameTrustTracker.clearAll()
    } catch {
      // Best-effort cleanup during shutdown.
    }
    try {
      await clearProjectAssetOriginStorage()
    } catch {
      // Best-effort cleanup during shutdown.
    }
    cleanupChatMediaStagingDir()
  })()
  return shutdownPromise
}

function registerIpcHandlers(): void {
  // --- project.* ---
  ipcMain.handle(IPC_CHANNELS.project.pickFolder, async (event) => {
    const options: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory']
    }
    const parentWin = BrowserWindow.fromWebContents(event.sender)
    const result =
      parentWin && !parentWin.isDestroyed()
        ? await dialog.showOpenDialog(parentWin, options)
        : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  ipcMain.handle(IPC_CHANNELS.project.createExampleProject, async () => {
    const svc = ensurePiService()
    await svc.waitForPackageMutations().catch(() => undefined)
    await svc.ensureResourcesLoaded(true).catch(() => undefined)
    const extensions = requireExtensionManager()
      .getExtensions()
      .filter((ext) => ext.enabled !== false)
      .map((ext) => ({ id: ext.id, rootDir: ext.rootDir }))
    const result = await scaffoldExampleProject({ extensions })
    return result.projectPath
  })

  ipcMain.handle(IPC_CHANNELS.project.open, async (event, projectPath: string) =>
    openProjectWithLifecycle(projectPath, BrowserWindow.fromWebContents(event.sender))
  )
  ipcMain.handle(IPC_CHANNELS.project.getRecent, () => requireProjectManager().getRecent())
  ipcMain.handle(IPC_CHANNELS.project.removeRecent, (_event, projectPath: string) =>
    requireProjectManager().removeRecent(projectPath)
  )
  ipcMain.handle(IPC_CHANNELS.project.getState, () => requireProjectManager().getState())
  ipcMain.handle(IPC_CHANNELS.project.getScopedSettings, () =>
    requireProjectManager().getScopedSettings()
  )
  ipcMain.handle(
    IPC_CHANNELS.project.updateSettings,
    (event, patch: Partial<ProjectSettings>, scope?: PiframeSettingsScope) => {
      if (
        scope === 'project' &&
        PROVIDER_SETTING_KEYS.some((key) => patch[key] !== undefined)
      ) {
        ensurePiService().ensureProjectTrustForExplicitWrite('project')
      }
      const updated = requireProjectManager().updateSettings(patch, scope)
      if (patch.theme !== undefined) {
        applyTheme(updated.theme, false)
      }
      if (patch.dictationProvider !== undefined || patch.dictationModel !== undefined) {
        dictationService?.stop(true)
      }
      if (patch.spellcheckEnabled !== undefined) {
        spellcheckService?.syncEnabledFromSettings()
      }
      const sharedPatch = extractSharedSettingsPatch(patch, updated)
      if (Object.keys(sharedPatch).length > 0) {
        broadcastToWindows(IPC_CHANNELS.project.onSettingsChanged, sharedPatch, {
          excludeSenderId: event.sender.id
        })
      }
      return updated
    }
  )
  ipcMain.handle(
    IPC_CHANNELS.project.resetProjectSettingOverride,
    (_event, keys: PiframeSettingKey | PiframeSettingKey[]) => {
      const resolved = requireProjectManager().resetProjectSettingOverride(keys)
      const keyList = Array.isArray(keys) ? keys : [keys]
      if (keyList.includes('theme')) {
        applyTheme(resolved.settings.theme, false)
      }
      if (keyList.includes('dictationProvider') || keyList.includes('dictationModel')) {
        dictationService?.stop(true)
      }
      const sharedPatch: Partial<ProjectSettings> = {}
      for (const key of keyList) {
        ;(sharedPatch as Record<string, unknown>)[key] = resolved.settings[key]
      }
      if (Object.keys(sharedPatch).length > 0) {
        broadcastToWindows(IPC_CHANNELS.project.onSettingsChanged, sharedPatch)
      }
      return resolved
    }
  )
  ipcMain.handle(IPC_CHANNELS.project.getTree, () => requireProjectManager().getTree())
  ipcMain.handle(IPC_CHANNELS.project.getFileLayerStatus, () =>
    requireProjectManager().getFileLayerStatus()
  )
  ipcMain.handle(IPC_CHANNELS.project.lockFileLayer, async () => {
    requireProjectManager().lockFileLayer()
    projectFrameTrustTracker.clearAll()
    await clearProjectAssetOriginStorage()
  })
  ipcMain.handle(IPC_CHANNELS.project.getNodeContextActions, async (_event, relPath: string) =>
    requireProjectManager().getNodeContextActions(relPath)
  )
  ipcMain.handle(
    IPC_CHANNELS.project.runNodeContextAction,
    async (_event, actionId: string, relPath: string) =>
      requireProjectManager().runNodeContextAction(actionId, relPath)
  )

  // --- files.* ---
  ipcMain.handle(IPC_CHANNELS.files.stat, (_event, relPath: string) =>
    requireProjectManager().statFile(relPath)
  )
  ipcMain.handle(IPC_CHANNELS.files.readText, (_event, relPath: string) =>
    requireProjectManager().readText(relPath)
  )
  ipcMain.handle(IPC_CHANNELS.files.readBytes, (_event, relPath: string) =>
    requireProjectManager().readBytes(relPath)
  )
  ipcMain.handle(
    IPC_CHANNELS.files.writeText,
    (
      _event,
      relPath: string,
      content: string,
      expectedHash?: string | null,
      context?: FileWriteContext
    ) => requireProjectManager().writeText(relPath, content, expectedHash ?? null, context)
  )
  ipcMain.handle(
    IPC_CHANNELS.files.writeBytes,
    (
      _event,
      relPath: string,
      bytes: Uint8Array | ArrayBuffer,
      expectedHash?: string | null,
      context?: FileWriteContext
    ) =>
      requireProjectManager().writeBytes(
        relPath,
        normalizeBytesInput(bytes),
        expectedHash ?? null,
        context
      )
  )
  ipcMain.handle(IPC_CHANNELS.files.getAssetUrl, (_event, relPath: string) =>
    requireProjectManager().getAssetUrl(relPath)
  )
  ipcMain.handle(
    IPC_CHANNELS.files.createFile,
    (_event, parentRelPath: string, name: string, initialContent?: string) =>
      requireProjectManager().createFile(parentRelPath, name, initialContent)
  )
  ipcMain.handle(
    IPC_CHANNELS.files.createFolder,
    (_event, parentRelPath: string, name: string) =>
      requireProjectManager().createFolder(parentRelPath, name)
  )
  ipcMain.handle(IPC_CHANNELS.files.rename, (_event, relPath: string, newName: string) =>
    requireProjectManager().rename(relPath, newName)
  )
  ipcMain.handle(IPC_CHANNELS.files.duplicate, (_event, relPath: string) =>
    requireProjectManager().duplicate(relPath)
  )
  ipcMain.handle(
    IPC_CHANNELS.files.copy,
    (_event, sourceRelPath: string, targetFolderRelPath: string) =>
      requireProjectManager().copy(sourceRelPath, targetFolderRelPath)
  )
  ipcMain.handle(IPC_CHANNELS.files.delete, (_event, relPath: string) => {
    requireProjectManager().delete(relPath)
  })
  ipcMain.handle(
    IPC_CHANNELS.files.move,
    (_event, sourceRelPath: string, targetFolderRelPath: string) =>
      requireProjectManager().move(sourceRelPath, targetFolderRelPath)
  )
  ipcMain.handle(IPC_CHANNELS.files.revealInFinder, (_event, relPath: string) => {
    requireProjectManager().revealInFinder(relPath)
  })
  ipcMain.handle(
    IPC_CHANNELS.files.importDropped,
    (_event, targetFolderRelPath: string, entries: Array<string | DroppedFilePayload>) =>
      handleImportDropped(requireProjectManager(), targetFolderRelPath, entries)
  )

  // --- nav.* ---
  ipcMain.handle(IPC_CHANNELS.nav.setActiveFile, (event, relPath: string | null) => {
    const vm = requireProjectManager()
    if (vm.getProjectPath() === null) return
    vm.setActiveFile(relPath)
    const normalized = relPath === null ? null : (vm.getActiveFile()?.path ?? relPath)
    requireNavigationCoordinator().setWindowActiveFile(event.sender.id, normalized)
  })
  ipcMain.handle(IPC_CHANNELS.nav.setActiveWorkspace, (event, workspaceId: string) => {
    const vm = requireProjectManager()
    if (vm.getProjectPath() === null) return
    if (typeof workspaceId !== 'string' || workspaceId.trim().length === 0) return
    requireNavigationCoordinator().setWindowActiveWorkspace(event.sender.id, workspaceId.trim())
  })
  ipcMain.handle(IPC_CHANNELS.nav.getHistory, (_event, limit?: number) =>
    requireProjectManager().getNavigationHistory(limit)
  )
  ipcMain.handle(
    IPC_CHANNELS.nav.resolveCommand,
    (event, requestId: string, result: PiframeNavigationResult) => {
      if (typeof requestId !== 'string' || !result || typeof result !== 'object') return
      requireNavigationCoordinator().resolveCommand(requestId, result, event.sender.id)
    }
  )

  // --- pi.* ---
  ipcMain.handle(IPC_CHANNELS.pi.getEnvironment, async () => ensurePiService().getEnvironment())
  ipcMain.handle(
    IPC_CHANNELS.pi.setProjectTrust,
    async (_event, decision: 'approved' | 'denied' | null) =>
      ensurePiService().setProjectTrust(decision)
  )
  ipcMain.handle(IPC_CHANNELS.pi.reloadResources, async () =>
    ensurePiService().reloadResources()
  )

  // Global providers & auth (~/.pi/agent/)
  ipcMain.handle(IPC_CHANNELS.pi.listProviders, async () => requireAuthManager().listProviders())
  ipcMain.handle(IPC_CHANNELS.pi.setApiKey, async (_event, providerId: string, apiKey: string) =>
    requireAuthManager().setApiKey(providerId, apiKey)
  )
  ipcMain.handle(IPC_CHANNELS.pi.logoutProvider, async (_event, providerId: string) => {
    const info = await requireAuthManager().logoutProvider(providerId)
    piService?.clearSubscriptionLimits(providerId)
    return info
  })
  ipcMain.handle(IPC_CHANNELS.pi.startOAuthLogin, async (_event, providerId: string) =>
    requireAuthManager().startOAuthLogin(providerId)
  )
  ipcMain.handle(
    IPC_CHANNELS.pi.submitOAuthCode,
    (_event, flowId: string, promptId: string, value: string) => {
      requireAuthManager().submitOAuthCode(flowId, promptId, value)
    }
  )
  ipcMain.handle(IPC_CHANNELS.pi.cancelOAuthFlow, (_event, flowId: string) => {
    requireAuthManager().cancelOAuthFlow(flowId)
  })
  ipcMain.handle(IPC_CHANNELS.pi.listCustomProviders, async () =>
    requireAuthManager().listCustomProviders()
  )
  ipcMain.handle(
    IPC_CHANNELS.pi.saveCustomProvider,
    async (_event, config: CustomProviderConfig) => requireAuthManager().saveCustomProvider(config)
  )
  ipcMain.handle(IPC_CHANNELS.pi.deleteCustomProvider, async (_event, providerId: string) =>
    requireAuthManager().deleteCustomProvider(providerId)
  )
  ipcMain.handle(
    IPC_CHANNELS.pi.discoverEndpointModels,
    async (_event, baseUrl: string, api: CustomProviderApi, apiKey?: string) =>
      requireAuthManager().discoverEndpointModels(baseUrl, api, apiKey)
  )

  // Packages & extensions
  ipcMain.handle(IPC_CHANNELS.pi.getOfficialCatalog, async () =>
    ensurePiService().getOfficialCatalog()
  )
  ipcMain.handle(IPC_CHANNELS.pi.listPackages, async () => ensurePiService().listPackages())
  ipcMain.handle(
    IPC_CHANNELS.pi.installPackage,
    async (_event, source: string, scope: PiPackageScope) =>
      ensurePiService().installPackage(source, scope)
  )
  ipcMain.handle(
    IPC_CHANNELS.pi.removePackage,
    async (_event, source: string, scope: PiPackageScope) =>
      ensurePiService().removePackage(source, scope)
  )
  ipcMain.handle(IPC_CHANNELS.pi.updatePackages, async (_event, source?: string) =>
    ensurePiService().updatePackages(source)
  )
  ipcMain.handle(IPC_CHANNELS.pi.listBuiltinExtensions, async () =>
    ensurePiService().listBuiltinExtensions()
  )
  ipcMain.handle(
    IPC_CHANNELS.pi.setBuiltinExtensionState,
    async (_event, id: PiBuiltinExtensionId, scope: PiPackageScope, state: PiExtensionOverrideState) =>
      ensurePiService().setBuiltinExtensionState(id, scope, state)
  )
  ipcMain.handle(
    IPC_CHANNELS.pi.setExtensionEnabled,
    async (_event, extensionId: string, scope: PiPackageScope, enabled: boolean) =>
      ensurePiService().setExtensionEnabled(extensionId, scope, enabled)
  )
  ipcMain.handle(IPC_CHANNELS.pi.listSkills, async () => ensurePiService().listSkills())
  ipcMain.handle(
    IPC_CHANNELS.pi.setSkillEnabled,
    async (_event, filePath: string, scope: PiPackageScope, enabled: boolean) =>
      ensurePiService().setSkillEnabled(filePath, scope, enabled)
  )
  ipcMain.handle(IPC_CHANNELS.pi.getCodemodeSettings, async () =>
    ensurePiService().getCodemodeSettings()
  )
  ipcMain.handle(
    IPC_CHANNELS.pi.updateCodemodeSettings,
    async (_event, scope: PiPackageScope, patch: PiCodemodeSettingsPatch) =>
      ensurePiService().updateCodemodeSettings(scope, patch)
  )
  ipcMain.handle(IPC_CHANNELS.pi.getMcpState, async () => ensurePiService().getMcpState())
  ipcMain.handle(IPC_CHANNELS.pi.probeMcpServers, async (_event, serverName?: string) =>
    ensurePiService().probeMcpServers(serverName)
  )
  ipcMain.handle(IPC_CHANNELS.pi.closeMcpProbes, async () =>
    ensurePiService().closeMcpProbes()
  )
  ipcMain.handle(
    IPC_CHANNELS.pi.saveMcpServer,
    async (
      _event,
      name: string,
      scope: PiPackageScope,
      config: PiMcpServerConfigInput,
      previousName?: string
    ) => ensurePiService().saveMcpServer(name, scope, config, previousName)
  )
  ipcMain.handle(
    IPC_CHANNELS.pi.removeMcpServer,
    async (_event, name: string, scope: PiPackageScope) =>
      ensurePiService().removeMcpServer(name, scope)
  )
  ipcMain.handle(
    IPC_CHANNELS.pi.updateMcpServerPatch,
    async (
      _event,
      name: string,
      patch: PiMcpServerPatch,
      asProjectOverride?: boolean
    ) => ensurePiService().updateMcpServerPatch(name, patch, asProjectOverride)
  )
  ipcMain.handle(
    IPC_CHANNELS.pi.setMcpAutoEnableCodemode,
    async (_event, scope: PiPackageScope, value: boolean | null) =>
      ensurePiService().setMcpAutoEnableCodemode(scope, value)
  )
  ipcMain.handle(IPC_CHANNELS.pi.startMcpOAuthLogin, async (_event, serverName: string) =>
    ensurePiService().startMcpOAuthLogin(serverName)
  )
  ipcMain.handle(
    IPC_CHANNELS.pi.submitMcpOAuthRedirect,
    async (_event, flowId: string, redirectUrl: string) => {
      ensurePiService().submitMcpOAuthRedirect(flowId, redirectUrl)
    }
  )
  ipcMain.handle(IPC_CHANNELS.pi.cancelMcpOAuthLogin, async (_event, flowId: string) => {
    ensurePiService().cancelMcpOAuthLogin(flowId)
  })
  ipcMain.handle(IPC_CHANNELS.pi.logoutMcpServer, async (_event, serverName: string) =>
    ensurePiService().logoutMcpServer(serverName)
  )

  // Sessions & chat
  ipcMain.handle(IPC_CHANNELS.pi.listSessions, async () => {
    if (requireProjectManager().getProjectPath() === null) return []
    return ensurePiService().listSessions()
  })
  ipcMain.handle(IPC_CHANNELS.pi.createSession, async (event, title?: string) =>
    ensurePiService().createSession(title, event.sender.id)
  )
  ipcMain.handle(IPC_CHANNELS.pi.getSessionMessages, async (event, sessionId: string) =>
    ensurePiService().getSessionMessages(sessionId, event.sender.id)
  )
  ipcMain.handle(
    IPC_CHANNELS.pi.getToolResultOutput,
    async (event, sessionId: string, toolCallId: string) =>
      ensurePiService().getToolResultOutput(sessionId, toolCallId, event.sender.id)
  )
  ipcMain.handle(IPC_CHANNELS.pi.deleteSession, async (event, sessionId: string) =>
    ensurePiService().deleteSession(sessionId, event.sender.id)
  )
  ipcMain.handle(IPC_CHANNELS.pi.renameSession, async (event, sessionId: string, title: string) =>
    ensurePiService().renameSession(sessionId, title, event.sender.id)
  )
  ipcMain.handle(IPC_CHANNELS.pi.searchSessions, async (_event, query: string) => {
    if (requireProjectManager().getProjectPath() === null) return []
    return ensurePiService().searchSessions(query)
  })
  ipcMain.handle(IPC_CHANNELS.pi.claimSession, (event, sessionId: string | null) => {
    if (requireProjectManager().getProjectPath() === null) {
      return { claimed: false, ownerWindowId: null }
    }
    return ensurePiService().claimSession(event.sender.id, sessionId)
  })
  ipcMain.handle(IPC_CHANNELS.pi.setViewedSession, async (event, sessionId: string | null) => {
    if (requireProjectManager().getProjectPath() === null) return
    await ensurePiService().setViewedSession(sessionId, event.sender.id)
  })
  ipcMain.handle(IPC_CHANNELS.pi.stageMedia, async (_event, entries: DroppedFilePayload[]) =>
    ensurePiService().stageChatMedia(Array.isArray(entries) ? entries : [])
  )
  ipcMain.handle(IPC_CHANNELS.pi.stageProjectMedia, async (_event, relPath: string) => {
    if (requireProjectManager().isProtectedPath(relPath)) {
      return {
        attachments: [],
        rejected: [
          {
            name: basename(relPath),
            reason: 'Protected files cannot be attached directly to chat.'
          }
        ]
      }
    }
    return ensurePiService().stageProjectChatMedia(relPath)
  })
  ipcMain.handle(IPC_CHANNELS.pi.discardMedia, async (_event, storageName: string) =>
    ensurePiService().discardChatMedia(storageName)
  )
  ipcMain.handle(IPC_CHANNELS.pi.pickAttachments, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined
    const dialogOpts: Electron.OpenDialogOptions = {
      title: 'Attach Files',
      properties: ['openFile', 'multiSelections']
    }
    const result = win
      ? await dialog.showOpenDialog(win, dialogOpts)
      : await dialog.showOpenDialog(dialogOpts)
    if (result.canceled || result.filePaths.length === 0) {
      return { attachments: [], rejected: [] }
    }
    return ensurePiService().stageChatMedia(
      result.filePaths.map((sourcePath) => ({
        name: basename(sourcePath),
        sourcePath
      }))
    )
  })
  ipcMain.handle(IPC_CHANNELS.pi.getSessionAttachmentStats, async (_event, sessionId: string) =>
    ensurePiService().getSessionAttachmentStats(sessionId)
  )
  ipcMain.handle(IPC_CHANNELS.pi.cleanupSessionAttachments, async (_event, sessionId: string) =>
    ensurePiService().cleanupSessionAttachments(sessionId)
  )
  ipcMain.handle(IPC_CHANNELS.pi.getAllAttachmentStats, async () =>
    ensurePiService().getAllAttachmentStats()
  )
  ipcMain.handle(IPC_CHANNELS.pi.cleanupAllAttachments, async () =>
    ensurePiService().cleanupAllAttachments()
  )
  ipcMain.handle(IPC_CHANNELS.pi.revealAttachment, async (_event, filePath: string) => {
    const resolved = ensurePiService().revealAttachment(filePath)
    if (!resolved) return false
    shell.showItemInFolder(resolved)
    return true
  })
  ipcMain.handle(
    IPC_CHANNELS.pi.sendMessage,
    async (
      event,
      sessionId: string,
      text: string,
      quote?: ChatQuote,
      attachments?: ChatAttachment[],
      streamingBehavior?: PiStreamingBehavior
    ) =>
      ensurePiService().sendMessage(
        sessionId,
        text,
        quote,
        attachments,
        streamingBehavior,
        event.sender.id
      )
  )
  ipcMain.handle(IPC_CHANNELS.pi.abort, async (event, sessionId: string) =>
    ensurePiService().abort(sessionId, event.sender.id)
  )
  ipcMain.handle(IPC_CHANNELS.pi.clearQueue, async (event, sessionId: string) =>
    ensurePiService().clearQueue(sessionId, event.sender.id)
  )
  ipcMain.handle(IPC_CHANNELS.pi.getPendingExtensionDialog, (_event, sessionId: string) => {
    if (requireProjectManager().getProjectPath() === null) return null
    return ensurePiService().getPendingExtensionDialog(sessionId)
  })
  ipcMain.handle(
    IPC_CHANNELS.pi.respondExtensionDialog,
    async (event, sessionId: string, requestId: string, response: ExtensionDialogResponse) =>
      ensurePiService().respondExtensionDialog(sessionId, requestId, response, event.sender.id)
  )
  ipcMain.handle(IPC_CHANNELS.pi.getPendingChatBlockRequest, (_event, sessionId: string) => {
    if (requireProjectManager().getProjectPath() === null) return null
    return ensurePiService().getPendingChatBlockRequest(sessionId)
  })
  ipcMain.handle(
    IPC_CHANNELS.pi.respondChatBlockRequest,
    async (event, sessionId: string, requestId: string, response: ChatBlockResponse) =>
      ensurePiService().respondChatBlockRequest(sessionId, requestId, response, event.sender.id)
  )
  ipcMain.handle(IPC_CHANNELS.pi.getLiveState, async (_event, sessionId?: string) => {
    if (requireProjectManager().getProjectPath() === null) return null
    return ensurePiService().getLiveState(sessionId)
  })
  ipcMain.handle(
    IPC_CHANNELS.pi.refreshSubscriptionLimits,
    async (_event, providerId?: string, force?: boolean) => {
      if (requireProjectManager().getProjectPath() === null) return null
      return ensurePiService().refreshSubscriptionLimits(providerId, Boolean(force))
    }
  )
  ipcMain.handle(IPC_CHANNELS.pi.listModels, async () => ensurePiService().listModels())
  ipcMain.handle(
    IPC_CHANNELS.pi.setModel,
    async (event, sessionId: string, provider: string, modelId: string) =>
      ensurePiService().setModel(sessionId, provider, modelId, event.sender.id)
  )
  ipcMain.handle(
    IPC_CHANNELS.pi.setThinkingLevel,
    async (event, sessionId: string, level: PiThinkingLevel) =>
      ensurePiService().setThinkingLevel(sessionId, level, event.sender.id)
  )
  ipcMain.handle(
    IPC_CHANNELS.pi.setSteeringMode,
    async (event, sessionId: string, mode: PiQueueMode) =>
      ensurePiService().setSteeringMode(sessionId, mode, event.sender.id)
  )
  ipcMain.handle(
    IPC_CHANNELS.pi.setFollowUpMode,
    async (event, sessionId: string, mode: PiQueueMode) =>
      ensurePiService().setFollowUpMode(sessionId, mode, event.sender.id)
  )
  ipcMain.handle(
    IPC_CHANNELS.pi.setAutoCompaction,
    async (event, sessionId: string, enabled: boolean) =>
      ensurePiService().setAutoCompaction(sessionId, enabled, event.sender.id)
  )
  ipcMain.handle(
    IPC_CHANNELS.pi.compact,
    async (event, sessionId: string, customInstructions?: string) =>
      ensurePiService().compact(sessionId, customInstructions, event.sender.id)
  )
  ipcMain.handle(IPC_CHANNELS.pi.listCommands, async (_event, sessionId?: string) => {
    if (requireProjectManager().getProjectPath() === null) return []
    return ensurePiService().listCommands(sessionId)
  })

  // --- extensions.* ---
  ipcMain.handle(IPC_CHANNELS.extensions.list, async () => {
    await ensurePiService().ensureResourcesLoaded()
    return requireExtensionManager().getExtensions()
  })
  ipcMain.handle(
    IPC_CHANNELS.extensions.callBackend,
    async (_event, extensionId: string, method: string, params?: unknown) =>
      requireExtensionManager().callBackend(extensionId, method, params)
  )
  ipcMain.handle(IPC_CHANNELS.extensions.listServices, () =>
    requireExtensionManager().listServices()
  )
  ipcMain.handle(
    IPC_CHANNELS.extensions.callService,
    async (_event, serviceName: string, method: string, params?: unknown) =>
      requireExtensionManager().callService(serviceName, method, params)
  )
  ipcMain.handle(
    IPC_CHANNELS.extensions.getAllSettings,
    async (
      _event,
      extensionId: string,
      scope?: ExtensionSettingsReadScope,
      target?: ExtensionSettingsTarget
    ) => requireExtensionManager().getSettingsStore().getAll(extensionId, scope, target)
  )
  ipcMain.handle(
    IPC_CHANNELS.extensions.getSetting,
    async (
      _event,
      extensionId: string,
      key: string,
      scope?: ExtensionSettingsReadScope,
      target?: ExtensionSettingsTarget
    ) => requireExtensionManager().getSettingsStore().get(extensionId, key, scope, target)
  )
  ipcMain.handle(
    IPC_CHANNELS.extensions.setSetting,
    async (
      _event,
      extensionId: string,
      key: string,
      value: unknown,
      scope?: ExtensionSettingsScope,
      target?: ExtensionSettingsTarget
    ) => requireExtensionManager().getSettingsStore().set(extensionId, key, value, scope, target)
  )
  ipcMain.handle(
    IPC_CHANNELS.extensions.deleteSetting,
    async (
      _event,
      extensionId: string,
      key: string,
      scope?: ExtensionSettingsScope,
      target?: ExtensionSettingsTarget
    ) => requireExtensionManager().getSettingsStore().delete(extensionId, key, scope, target)
  )
  ipcMain.handle(
    IPC_CHANNELS.extensions.resetSettings,
    async (
      _event,
      extensionId: string,
      scope?: ExtensionSettingsScope,
      target?: ExtensionSettingsTarget
    ) => requireExtensionManager().getSettingsStore().reset(extensionId, scope, target)
  )
  ipcMain.handle(
    IPC_CHANNELS.extensions.getSecretStatus,
    async (
      _event,
      extensionId: string,
      key: string,
      envVar?: string,
      target?: ExtensionSettingsTarget
    ) =>
      requireExtensionManager().getSettingsStore().getSecretStatus(extensionId, key, envVar, target)
  )
  ipcMain.handle(
    IPC_CHANNELS.extensions.listSecrets,
    async (_event, extensionId: string, target?: ExtensionSettingsTarget) =>
      requireExtensionManager().getSettingsStore().listSecrets(extensionId, target)
  )
  ipcMain.handle(
    IPC_CHANNELS.extensions.setSecret,
    async (
      _event,
      extensionId: string,
      key: string,
      value: string,
      target?: ExtensionSettingsTarget
    ) => requireExtensionManager().getSettingsStore().setSecret(extensionId, key, value, target)
  )
  ipcMain.handle(
    IPC_CHANNELS.extensions.deleteSecret,
    async (_event, extensionId: string, key: string, target?: ExtensionSettingsTarget) =>
      requireExtensionManager().getSettingsStore().deleteSecret(extensionId, key, target)
  )

  // --- app.* ---
  ipcMain.handle(IPC_CHANNELS.app.getTheme, () => resolveThemeState())
  ipcMain.handle(IPC_CHANNELS.app.setTheme, (_event, theme: ThemeId) => applyTheme(theme, true))
  ipcMain.handle(IPC_CHANNELS.app.openExternal, async (_event, rawUrl: string) => {
    await openValidatedExternalUrl(rawUrl)
  })
  ipcMain.handle(IPC_CHANNELS.app.getWindowContext, (event): WindowContextInfo => {
    return (
      windowContexts.get(event.sender.id) ?? {
        windowId: event.sender.id,
        initialWorkspaceId: null,
        isSecondaryWindow: false
      }
    )
  })
  ipcMain.handle(IPC_CHANNELS.app.openWorkspaceWindow, (event, workspaceId: string) => {
    openWorkspaceWindow(BrowserWindow.fromWebContents(event.sender), workspaceId)
  })
  ipcMain.handle(IPC_CHANNELS.app.resizeWelcomeWindow, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed() || !opaqueWindows.has(win) || projectManager?.getProjectPath() !== null) {
      return
    }
    const { workArea } = screen.getDisplayMatching(win.getBounds())
    const recentCount = projectManager?.getRecent().length ?? 0
    const minSize = computeWelcomeMinimumSize(workArea)
    const bounds = computeWelcomeWindowBounds(workArea, recentCount)
    win.setMinimumSize(minSize.width, minSize.height)
    win.setBounds(bounds, true)
  })
  ipcMain.handle(IPC_CHANNELS.app.fitOnboardingWindow, (event, contentHeight: number) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed() || !opaqueWindows.has(win) || projectManager?.getProjectPath() !== null) {
      return
    }
    if (typeof contentHeight !== 'number' || !Number.isFinite(contentHeight) || contentHeight <= 0) {
      return
    }
    const { workArea } = screen.getDisplayMatching(win.getBounds())
    const frameHeightDelta = Math.max(0, win.getSize()[1] - win.getContentSize()[1])
    const minSize = computeOnboardingMinimumSize(workArea)
    const bounds = computeOnboardingWindowBounds(workArea, contentHeight + frameHeightDelta)
    win.setMinimumSize(minSize.width, minSize.height)
    win.setBounds(bounds, true)
  })
  ipcMain.handle(IPC_CHANNELS.app.getUpdate, () => {
    if (!appUpdater) throw new Error('AppUpdater is not initialized.')
    return appUpdater.getInfo()
  })
  ipcMain.handle(IPC_CHANNELS.app.getRuntimeInfo, () => ({
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron ?? '',
    chromeVersion: process.versions.chrome ?? '',
    nodeVersion: process.versions.node ?? '',
    platform: process.platform,
    arch: process.arch,
    license: 'MIT',
    repositoryUrl: `https://github.com/${RELEASE_REPO.owner}/${RELEASE_REPO.repo}`
  }))
  ipcMain.handle(IPC_CHANNELS.app.checkUpdate, () => {
    if (!appUpdater) throw new Error('AppUpdater is not initialized.')
    return appUpdater.check(true)
  })
  ipcMain.handle(IPC_CHANNELS.app.setUpdateAutomatic, (_event, automatic: boolean) => {
    if (!appUpdater) throw new Error('AppUpdater is not initialized.')
    return appUpdater.setAutomatic(Boolean(automatic))
  })
  ipcMain.handle(IPC_CHANNELS.app.installUpdate, () => {
    if (!appUpdater) throw new Error('AppUpdater is not initialized.')
    return appUpdater.install()
  })
  ipcMain.on(IPC_CHANNELS.app.windowReady, (event) => {
    const onReady = pendingWindowReadyCallbacks.get(event.sender.id)
    if (onReady) {
      pendingWindowReadyCallbacks.delete(event.sender.id)
      onReady()
    }
  })

  // --- voice.* & dictation.* ---
  voiceService?.registerIpc()
  dictationService?.registerIpc()

  // --- terminal.* ---
  ipcMain.handle(IPC_CHANNELS.terminal.create, (event, options?: TerminalCreateOptions) =>
    requireTerminalManager().create(event.sender.id, options)
  )
  ipcMain.on(IPC_CHANNELS.terminal.write, (event, id: string, data: string) => {
    terminalManager?.write(event.sender.id, id, data)
  })
  ipcMain.on(IPC_CHANNELS.terminal.resize, (event, id: string, cols: number, rows: number) => {
    terminalManager?.resize(event.sender.id, id, cols, rows)
  })
  ipcMain.handle(IPC_CHANNELS.terminal.kill, (event, id: string) => {
    terminalManager?.kill(event.sender.id, id)
  })
  ipcMain.on(IPC_CHANNELS.terminal.setVisibility, (event, open: boolean) => {
    terminalOpenByWindow.set(event.sender.id, Boolean(open))
    const focused = BrowserWindow.getFocusedWindow()
    if (focused && !focused.isDestroyed() && focused.webContents.id === event.sender.id) {
      syncMenuForWindow(focused)
    }
  })

  // --- spellcheck.* ---
  ipcMain.handle(IPC_CHANNELS.spellcheck.getState, () => {
    if (!spellcheckService) throw new Error('SpellcheckService is not initialized.')
    return spellcheckService.getState()
  })
  ipcMain.handle(IPC_CHANNELS.spellcheck.setEnabled, (_event, enabled: boolean) => {
    if (!spellcheckService) throw new Error('SpellcheckService is not initialized.')
    return spellcheckService.setEnabled(Boolean(enabled))
  })
  ipcMain.handle(IPC_CHANNELS.spellcheck.addWord, (_event, word: string) => {
    if (!spellcheckService) throw new Error('SpellcheckService is not initialized.')
    return spellcheckService.addWord(word)
  })
  ipcMain.handle(IPC_CHANNELS.spellcheck.removeWord, (_event, word: string) => {
    if (!spellcheckService) throw new Error('SpellcheckService is not initialized.')
    return spellcheckService.removeWord(word)
  })
  ipcMain.handle(
    IPC_CHANNELS.spellcheck.executeContextAction,
    (event, action: EditorContextMenuAction) => {
      if (!spellcheckService) return
      executeEditorContextMenuAction(event.sender, action, spellcheckService)
    }
  )
}

interface CreateWindowOptions {
  mode?: 'welcome' | 'workspace'
  workArea?: Electron.Rectangle
  bounds?: Electron.Rectangle
  initialWorkspaceId?: string | null
  isSecondaryWindow?: boolean
  onReadyToReveal?: (win: BrowserWindow) => void
}

function createWindow(options?: CreateWindowOptions): BrowserWindow {
  const state = resolveThemeState()
  const isMac = process.platform === 'darwin'
  const solidBg = state.effectiveAppearance === 'light' ? PANDA_SOLID_BG : BOND_SOLID_BG
  const workArea = options?.workArea ?? screen.getPrimaryDisplay().workArea
  const isWorkspace =
    options?.mode !== undefined
      ? options.mode === 'workspace'
      : projectManager?.getProjectPath() !== null
  const mode: WindowMode = isWorkspace ? 'workspace' : 'welcome'
  const recentCount = isWorkspace ? 0 : (projectManager?.getRecent().length ?? 0)
  const forceOnboarding = !isWorkspace && process.env['PIFRAME_SHOW_ONBOARDING'] === '1'
  const onboardingCompleted =
    projectManager?.getScopedSettings().globalSettings.onboardingCompleted ?? false
  const shouldShowOnboarding =
    !isWorkspace && (forceOnboarding || (!onboardingCompleted && recentCount === 0))
  const initialBounds = isWorkspace
    ? (options?.bounds ?? workArea)
    : shouldShowOnboarding
      ? computeOnboardingWindowBounds(workArea)
      : computeWelcomeWindowBounds(workArea, recentCount)
  const initialMinSize = isWorkspace
    ? computeWorkspaceMinimumSize(workArea)
    : shouldShowOnboarding
      ? computeOnboardingMinimumSize(workArea)
      : computeWelcomeMinimumSize(workArea)
  const surface = resolveWindowSurfaceOptions({
    mode,
    platform: process.platform,
    solidBackgroundColor: solidBg,
    reducedTransparency: state.reducedTransparency
  })

  const win = new BrowserWindow({
    x: initialBounds.x,
    y: initialBounds.y,
    width: initialBounds.width,
    height: initialBounds.height,
    minWidth: initialMinSize.width,
    minHeight: initialMinSize.height,
    title: 'piframe',
    icon: loadAppIcon(),
    show: false,
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const
        }
      : {}),
    ...surface,
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  windows.add(win)
  if (!isWorkspace) {
    opaqueWindows.add(win)
  }

  const wcId = win.webContents.id
  windowContexts.set(wcId, {
    windowId: wcId,
    initialWorkspaceId: options?.initialWorkspaceId ?? null,
    isSecondaryWindow: Boolean(options?.isSecondaryWindow),
    ...(forceOnboarding ? { forceOnboarding: true } : {})
  })
  if (isWorkspace) {
    const initialWsId =
      options?.initialWorkspaceId ??
      (projectManager?.getProjectPath() !== null
        ? projectManager?.getSettings().activeWorkspaceId
        : undefined) ??
      'files'
    requireNavigationCoordinator().setWindowActiveWorkspace(wcId, initialWsId)
  }

  const revealGate = createWindowRevealGate({
    onReveal: () => {
      pendingWindowReadyCallbacks.delete(wcId)
      if (options?.onReadyToReveal) {
        options.onReadyToReveal(win)
        return
      }
      if (!win.isDestroyed() && shutdownPromise === null) {
        win.show()
      }
    }
  })

  pendingWindowReadyCallbacks.set(wcId, () => {
    revealGate.markRendererReady()
  })

  const releaseWindowState = (): void => {
    navigationCoordinator?.handleWindowClosed(wcId)
    terminalOpenByWindow.delete(wcId)
    terminalManager?.disposeWindow(wcId)
    piService?.releaseWindow(wcId)
  }

  win.once('ready-to-show', () => {
    revealGate.markReadyToShow()
  })
  win.webContents.once('did-fail-load', () => {
    revealGate.markFailed()
  })
  win.webContents.once('render-process-gone', () => {
    revealGate.markFailed()
    releaseWindowState()
  })
  win.webContents.on('did-start-navigation', (navEvent) => {
    if (navEvent.isMainFrame && !navEvent.isSameDocument) {
      releaseWindowState()
    }
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const safe = validateExternalHttpUrl(url)
      void shell.openExternal(safe)
    } catch {
      // Block non-http(s) popups.
    }
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (event, targetUrl) => {
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    const isAllowedLocal =
      (devUrl && targetUrl.startsWith(devUrl)) || targetUrl.startsWith('file://')
    if (!isAllowedLocal) {
      event.preventDefault()
      try {
        const safe = validateExternalHttpUrl(targetUrl)
        void shell.openExternal(safe)
      } catch {
        // Ignore disallowed navigation schemes.
      }
    }
  })

  win.webContents.on('context-menu', (_event, params) => {
    const payload = buildEditorContextMenuPayload(params, {
      spellcheckEnabled: spellcheckService?.getState().enabled ?? true,
      zoomFactor: win.webContents.getZoomFactor()
    })
    if (payload && !win.webContents.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.spellcheck.onContextMenu, payload)
    }
  })

  win.webContents.on(
    'did-frame-navigate',
    (_event, url, _code, _status, isMainFrame, frameProcessId, frameRoutingId) => {
      if (!isMainFrame) {
        projectFrameTrustTracker.recordCommittedNavigation(frameProcessId, frameRoutingId, url, {
          isProtectedPath: (relPath) => projectManager?.isProtectedPath(relPath) ?? false
        })
      }
    }
  )

  win.webContents.on('will-frame-navigate', (details) => {
    if (
      shouldBlockProjectFrameNavigation(details, {
        isProtectedPath: (relPath) => projectManager?.isProtectedPath(relPath) ?? false,
        trustTracker: projectFrameTrustTracker
      })
    ) {
      details.preventDefault()
    }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  win.on('closed', () => {
    const closedContext = windowContexts.get(wcId)
    pendingWindowReadyCallbacks.delete(wcId)
    windowContexts.delete(wcId)
    releaseWindowState()
    revealGate.dispose()
    windows.delete(win)
    const promoted = promotePrimaryWorkspaceWindow(
      wcId,
      closedContext,
      [...windows].map((candidate) => ({
        windowId: candidate.isDestroyed() ? -1 : candidate.webContents.id,
        isWorkspace: isWorkspaceWindow(candidate),
        context: candidate.isDestroyed() ? undefined : windowContexts.get(candidate.webContents.id)
      }))
    )
    if (promoted) {
      windowContexts.set(promoted.windowId, promoted)
      sendToWindow(promoted.windowId, IPC_CHANNELS.app.onWindowContextChanged, promoted)
    }
    syncMenuForWindow(BrowserWindow.getFocusedWindow())
  })

  return win
}

app.whenReady().then(async () => {
  if (process.platform === 'darwin' && app.dock) {
    const dockIcon = loadAppIcon()
    if (dockIcon) app.dock.setIcon(dockIcon)
  }

  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const reqDetails = details as { isMainFrame?: boolean } | undefined
    const isMain = reqDetails?.isMainFrame !== false
    callback(isMain && allowPermission(permission, details, wc.id))
  })
  session.defaultSession.setPermissionCheckHandler((wc, permission, _origin, details) => {
    const checkDetails = details as { isMainFrame?: boolean } | undefined
    const isMain = checkDetails?.isMainFrame !== false
    return isMain && allowPermission(permission, details, wc?.id)
  })

  initializeServices()
  void spellcheckService?.init().catch(() => undefined)

  registerPiframeAssetProtocol(() => projectManager?.getProjectPath() ?? null, undefined, {
    readProtectedAsset: (relPath) => projectManager?.readAssetForProtocol(relPath) ?? null,
    isProtectedPath: (relPath) => projectManager?.isProtectedPath(relPath) ?? false
  })
  registerPiframeExtProtocol((extId) => requireExtensionManager().getExtensionRootDir(extId))

  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    callback({
      cancel: shouldBlockProjectFrameRequest(details, {
        isProtectedPath: (relPath) => projectManager?.isProtectedPath(relPath) ?? false,
        trustTracker: projectFrameTrustTracker
      })
    })
  })

  registerIpcHandlers()
  appUpdater?.start()

  menuController = createApplicationMenuController({
    appName: app.name,
    platform: process.platform,
    onToggleTerminal: toggleTerminalInFocusedWindow
  })

  app.on('browser-window-focus', (_event, win) => {
    if (isWorkspaceWindow(win)) {
      navigationCoordinator?.markWindowFocused(win.webContents.id)
    }
    syncMenuForWindow(win)
  })
  app.on('browser-window-blur', () => {
    syncMenuForWindow(BrowserWindow.getFocusedWindow())
  })

  nativeTheme.themeSource =
    currentTheme === 'system' ? 'system' : currentTheme === 'panda' ? 'light' : 'dark'

  nativeTheme.on('updated', () => {
    const state = resolveThemeState()
    for (const win of windows) {
      if (win === transitioningWelcomeWindow) continue
      syncWindowAppearance(win, state)
    }
    broadcastToWindows(IPC_CHANNELS.app.onThemeChanged, state)
  })

  await clearProjectAssetOriginStorage()
  createWindow()

  app.on('activate', (_event, hasVisibleWindows) => {
    if (shutdownPromise !== null || shutdownController.isQuitting()) {
      return
    }
    const liveWindows = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed())
    if (liveWindows.length === 0) {
      createWindow()
      return
    }
    if (!hasVisibleWindows) {
      const restorable = liveWindows.find(
        (w) =>
          w !== transitioningWelcomeWindow &&
          !pendingWindowReadyCallbacks.has(w.webContents.id)
      )
      if (restorable) {
        if (restorable.isMinimized()) {
          restorable.restore()
        }
        restorable.show()
        restorable.focus()
      }
    }
  })
})

const shutdownController = createShutdownController({
  shutdown: shutdownServices,
  quit: () => app.quit(),
  exit: (code) => app.exit(code)
})

for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
  process.on(signal, () => {
    shutdownController.onTerminationSignal()
  })
}

app.on('window-all-closed', () => {
  shutdownController.onWindowAllClosed(process.platform, {
    isDev,
    isPackaged: app.isPackaged
  })
})

app.on('before-quit', (event) => {
  shutdownController.onBeforeQuit(event)
})

app.on('will-quit', () => {
  appUpdater?.runPendingInstall()
})
