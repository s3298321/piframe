import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC_CHANNELS, type PiframeApi } from '../shared/ipc'
import type {
  ChatAttachment,
  ChatQuote,
  DocumentWritePayload,
  ExtensionDialogResponse,
  NotebookRunEvent,
  OfficeSaveCopyPayload,
  PiQueueMode,
  PiStreamEvent,
  PiStreamingBehavior,
  PiThinkingLevel,
  SketchColors,
  SketchData,
  SpreadsheetWorkbookData,
  ThemeId,
  ThemeState,
  VaultSettings,
  VaultWatchEvent,
  VenvProgressEvent
} from '../shared/types'

interface SerializedDroppedFile {
  name: string
  mimeType?: string
  sourcePath?: string
  bytes?: Uint8Array
}

function subscribe<T>(channel: string, handler: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T): void => {
    handler(payload)
  }
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

async function serializeDroppedFile(file: File): Promise<SerializedDroppedFile> {
  const mimeType = file.type || undefined
  let sourcePath = ''
  try {
    sourcePath = webUtils.getPathForFile(file)
  } catch {
    sourcePath = ''
  }

  if (sourcePath.length > 0) {
    return { name: file.name, ...(mimeType ? { mimeType } : {}), sourcePath }
  }

  const buffer = await file.arrayBuffer()
  return {
    name: file.name,
    ...(mimeType ? { mimeType } : {}),
    bytes: new Uint8Array(buffer)
  }
}

const api: PiframeApi = {
  vault: {
    pickFolder: () => ipcRenderer.invoke(IPC_CHANNELS.vault.pickFolder),
    open: (vaultPath: string) => ipcRenderer.invoke(IPC_CHANNELS.vault.open, vaultPath),
    getRecent: () => ipcRenderer.invoke(IPC_CHANNELS.vault.getRecent),
    removeRecent: (vaultPath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.vault.removeRecent, vaultPath),
    getState: () => ipcRenderer.invoke(IPC_CHANNELS.vault.getState),
    updateSettings: (patch: Partial<VaultSettings>) =>
      ipcRenderer.invoke(IPC_CHANNELS.vault.updateSettings, patch),
    getTree: () => ipcRenderer.invoke(IPC_CHANNELS.vault.getTree),
    watch: (handler: (event: VaultWatchEvent) => void) =>
      subscribe<VaultWatchEvent>(IPC_CHANNELS.vault.onWatchEvent, handler)
  },
  files: {
    read: (relPath: string) => ipcRenderer.invoke(IPC_CHANNELS.files.read, relPath),
    readForceUtf8: (relPath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.files.readForceUtf8, relPath),
    write: (relPath: string, content: string, expectedHash?: string | null) =>
      ipcRenderer.invoke(IPC_CHANNELS.files.write, relPath, content, expectedHash ?? null),
    createFile: (parentRelPath: string, name: string, initialContent?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.files.createFile, parentRelPath, name, initialContent),
    createFolder: (parentRelPath: string, name: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.files.createFolder, parentRelPath, name),
    rename: (relPath: string, newName: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.files.rename, relPath, newName),
    delete: (relPath: string) => ipcRenderer.invoke(IPC_CHANNELS.files.delete, relPath),
    move: (sourceRelPath: string, targetFolderRelPath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.files.move, sourceRelPath, targetFolderRelPath),
    revealInFinder: (relPath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.files.revealInFinder, relPath),
    importDropped: async (targetFolderRelPath: string, files: File[]) => {
      const serialized = await Promise.all(files.map(serializeDroppedFile))
      return ipcRenderer.invoke(IPC_CHANNELS.files.importDropped, targetFolderRelPath, serialized)
    }
  },
  office: {
    writeDocument: (
      relPath: string,
      payload: DocumentWritePayload,
      expectedHash?: string | null
    ) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.office.writeDocument,
        relPath,
        payload,
        expectedHash ?? null
      ),
    writeSpreadsheet: (
      relPath: string,
      workbook: SpreadsheetWorkbookData,
      expectedHash?: string | null
    ) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.office.writeSpreadsheet,
        relPath,
        workbook,
        expectedHash ?? null
      ),
    convertToModern: (relPath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.office.convertToModern, relPath),
    saveAsCopy: (relPath: string, payload: OfficeSaveCopyPayload) =>
      ipcRenderer.invoke(IPC_CHANNELS.office.saveAsCopy, relPath, payload),
    exportDocumentPdf: (relPath: string, payload?: DocumentWritePayload) =>
      ipcRenderer.invoke(IPC_CHANNELS.office.exportDocumentPdf, relPath, payload)
  },
  assets: {
    saveImage: (bytes: Uint8Array, mimeType?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.assets.saveImage, bytes, mimeType),
    readSketch: (relAssetPath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.assets.readSketch, relAssetPath),
    saveSketch: (relAssetPath: string, data: SketchData, colors: SketchColors) =>
      ipcRenderer.invoke(IPC_CHANNELS.assets.saveSketch, relAssetPath, data, colors),
    getAssetUrl: (relPath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.assets.getAssetUrl, relPath),
    pruneOrphans: () => ipcRenderer.invoke(IPC_CHANNELS.assets.pruneOrphans)
  },
  nav: {
    setActiveFile: (relPath: string | null) =>
      ipcRenderer.invoke(IPC_CHANNELS.nav.setActiveFile, relPath),
    getHistory: (limit?: number) => ipcRenderer.invoke(IPC_CHANNELS.nav.getHistory, limit)
  },
  pi: {
    getStatus: () => ipcRenderer.invoke(IPC_CHANNELS.pi.getStatus),
    recheckInstall: () => ipcRenderer.invoke(IPC_CHANNELS.pi.recheckInstall),
    setBinaryPath: (binaryPath: string | null) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.setBinaryPath, binaryPath),
    pickBinaryPath: () => ipcRenderer.invoke(IPC_CHANNELS.pi.pickBinaryPath),
    setVaultTrust: (decision: 'approved' | 'denied' | null) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.setVaultTrust, decision),
    listSessions: () => ipcRenderer.invoke(IPC_CHANNELS.pi.listSessions),
    createSession: (title?: string) => ipcRenderer.invoke(IPC_CHANNELS.pi.createSession, title),
    getSessionMessages: (sessionId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.getSessionMessages, sessionId),
    deleteSession: (sessionId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.deleteSession, sessionId),
    renameSession: (sessionId: string, title: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.renameSession, sessionId, title),
    searchSessions: (query: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.searchSessions, query),
    setViewedSession: (sessionId: string | null) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.setViewedSession, sessionId),
    stageMedia: async (files: File[]) => {
      const serialized = await Promise.all(files.map(serializeDroppedFile))
      return ipcRenderer.invoke(IPC_CHANNELS.pi.stageMedia, serialized)
    },
    stageVaultMedia: (relPath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.stageVaultMedia, relPath),
    discardMedia: (storageName: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.discardMedia, storageName),
    sendMessage: (
      sessionId: string,
      text: string,
      quote?: ChatQuote,
      attachments?: ChatAttachment[],
      streamingBehavior?: PiStreamingBehavior
    ) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.pi.sendMessage,
        sessionId,
        text,
        quote,
        attachments,
        streamingBehavior
      ),
    abort: (sessionId: string) => ipcRenderer.invoke(IPC_CHANNELS.pi.abort, sessionId),
    clearQueue: (sessionId: string) => ipcRenderer.invoke(IPC_CHANNELS.pi.clearQueue, sessionId),
    getPendingExtensionDialog: (sessionId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.getPendingExtensionDialog, sessionId),
    respondExtensionDialog: (
      sessionId: string,
      requestId: string,
      response: ExtensionDialogResponse
    ) => ipcRenderer.invoke(IPC_CHANNELS.pi.respondExtensionDialog, sessionId, requestId, response),
    getLiveState: (sessionId?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.getLiveState, sessionId),
    listModels: (sessionId?: string) => ipcRenderer.invoke(IPC_CHANNELS.pi.listModels, sessionId),
    setModel: (sessionId: string, provider: string, modelId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.setModel, sessionId, provider, modelId),
    setThinkingLevel: (sessionId: string, level: PiThinkingLevel) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.setThinkingLevel, sessionId, level),
    setSteeringMode: (sessionId: string, mode: PiQueueMode) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.setSteeringMode, sessionId, mode),
    setFollowUpMode: (sessionId: string, mode: PiQueueMode) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.setFollowUpMode, sessionId, mode),
    setAutoCompaction: (sessionId: string, enabled: boolean) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.setAutoCompaction, sessionId, enabled),
    compact: (sessionId: string, customInstructions?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.compact, sessionId, customInstructions),
    listCommands: (sessionId?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.listCommands, sessionId),
    onEvent: (handler: (event: PiStreamEvent) => void) =>
      subscribe<PiStreamEvent>(IPC_CHANNELS.pi.onEvent, handler)
  },
  app: {
    getTheme: () => ipcRenderer.invoke(IPC_CHANNELS.app.getTheme),
    setTheme: (theme: ThemeId) => ipcRenderer.invoke(IPC_CHANNELS.app.setTheme, theme),
    onThemeChanged: (handler: (state: ThemeState) => void) =>
      subscribe<ThemeState>(IPC_CHANNELS.app.onThemeChanged, handler),
    openExternal: (url: string) => ipcRenderer.invoke(IPC_CHANNELS.app.openExternal, url)
  },
  venvs: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.venvs.list),
    pickLocation: (defaultPath?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.venvs.pickLocation, defaultPath),
    create: (args: { parentDir: string; name: string }) =>
      ipcRenderer.invoke(IPC_CHANNELS.venvs.create, args),
    registerExisting: (venvPath: string, name?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.venvs.registerExisting, venvPath, name),
    repair: (venvPath: string) => ipcRenderer.invoke(IPC_CHANNELS.venvs.repair, venvPath),
    remove: (venvPath: string) => ipcRenderer.invoke(IPC_CHANNELS.venvs.remove, venvPath),
    bundledStatus: () => ipcRenderer.invoke(IPC_CHANNELS.venvs.bundledStatus),
    onProgress: (handler: (event: VenvProgressEvent) => void) =>
      subscribe<VenvProgressEvent>(IPC_CHANNELS.venvs.progress, handler)
  },
  notebook: {
    getVenv: (notebookPath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.notebook.getVenv, notebookPath),
    setVenv: (notebookPath: string, venvPath: string | null) =>
      ipcRenderer.invoke(IPC_CHANNELS.notebook.setVenv, notebookPath, venvPath),
    getStatus: (notebookPath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.notebook.getStatus, notebookPath),
    runCell: (args: { notebookPath: string; cellId: string; code: string }) =>
      ipcRenderer.invoke(IPC_CHANNELS.notebook.runCell, args),
    interrupt: (notebookPath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.notebook.interrupt, notebookPath),
    restart: (notebookPath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.notebook.restart, notebookPath),
    stop: (notebookPath: string) => ipcRenderer.invoke(IPC_CHANNELS.notebook.stop, notebookPath),
    onEvent: (handler: (event: NotebookRunEvent) => void) =>
      subscribe<NotebookRunEvent>(IPC_CHANNELS.notebook.event, handler)
  }
}

contextBridge.exposeInMainWorld('piframe', api)
