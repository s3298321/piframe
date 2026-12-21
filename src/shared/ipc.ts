/**
 * Authoritative typed IPC channel registry and preload bridge contract (`window.piframe`).
 */

import type {
  BundledPythonStatus,
  ChatAttachment,
  ChatQuote,
  DocumentWritePayload,
  ExtensionCommandInfo,
  ExtensionDialogResponse,
  FileContentResult,
  FileWriteResult,
  NavigationEntry,
  NotebookKernelStatus,
  NotebookRunEvent,
  OfficeExportPdfResult,
  OfficeSaveCopyPayload,
  OfficeWriteResult,
  PendingExtensionDialog,
  PiChatMessage,
  PiLiveState,
  PiModelInfo,
  PiQueueMode,
  PiSessionSearchMatch,
  PiSessionSummary,
  PiStatusSnapshot,
  PiStreamEvent,
  PiStreamingBehavior,
  PiThinkingLevel,
  SketchColors,
  SketchData,
  SpreadsheetWorkbookData,
  StagedChatMediaResult,
  ThemeId,
  ThemeState,
  VaultInfo,
  VaultSettings,
  VaultState,
  VaultTreeNode,
  VaultWatchEvent,
  VenvProgressEvent,
  VenvRecord
} from './types'

export const IPC_CHANNELS = {
  vault: {
    pickFolder: 'vault:pickFolder',
    open: 'vault:open',
    getRecent: 'vault:getRecent',
    removeRecent: 'vault:removeRecent',
    getState: 'vault:getState',
    updateSettings: 'vault:updateSettings',
    getTree: 'vault:getTree',
    watch: 'vault:watch',
    onWatchEvent: 'vault:watchEvent'
  },
  files: {
    read: 'files:read',
    readForceUtf8: 'files:readForceUtf8',
    write: 'files:write',
    createFile: 'files:createFile',
    createFolder: 'files:createFolder',
    rename: 'files:rename',
    delete: 'files:delete',
    move: 'files:move',
    revealInFinder: 'files:revealInFinder',
    importDropped: 'files:importDropped'
  },
  office: {
    writeDocument: 'office:writeDocument',
    writeSpreadsheet: 'office:writeSpreadsheet',
    convertToModern: 'office:convertToModern',
    saveAsCopy: 'office:saveAsCopy',
    exportDocumentPdf: 'office:exportDocumentPdf'
  },
  assets: {
    saveImage: 'assets:saveImage',
    readSketch: 'assets:readSketch',
    saveSketch: 'assets:saveSketch',
    getAssetUrl: 'assets:getAssetUrl',
    pruneOrphans: 'assets:pruneOrphans'
  },
  nav: {
    setActiveFile: 'nav:setActiveFile',
    getHistory: 'nav:getHistory'
  },
  pi: {
    getStatus: 'pi:getStatus',
    recheckInstall: 'pi:recheckInstall',
    setBinaryPath: 'pi:setBinaryPath',
    pickBinaryPath: 'pi:pickBinaryPath',
    setVaultTrust: 'pi:setVaultTrust',
    listSessions: 'pi:listSessions',
    createSession: 'pi:createSession',
    getSessionMessages: 'pi:getSessionMessages',
    deleteSession: 'pi:deleteSession',
    renameSession: 'pi:renameSession',
    searchSessions: 'pi:searchSessions',
    setViewedSession: 'pi:setViewedSession',
    stageMedia: 'pi:stageMedia',
    stageVaultMedia: 'pi:stageVaultMedia',
    discardMedia: 'pi:discardMedia',
    sendMessage: 'pi:sendMessage',
    abort: 'pi:abort',
    clearQueue: 'pi:clearQueue',
    getPendingExtensionDialog: 'pi:getPendingExtensionDialog',
    respondExtensionDialog: 'pi:respondExtensionDialog',
    getLiveState: 'pi:getLiveState',
    listModels: 'pi:listModels',
    setModel: 'pi:setModel',
    setThinkingLevel: 'pi:setThinkingLevel',
    setSteeringMode: 'pi:setSteeringMode',
    setFollowUpMode: 'pi:setFollowUpMode',
    setAutoCompaction: 'pi:setAutoCompaction',
    compact: 'pi:compact',
    listCommands: 'pi:listCommands',
    onEvent: 'pi:event'
  },
  app: {
    getTheme: 'app:getTheme',
    setTheme: 'app:setTheme',
    onThemeChanged: 'app:themeChanged',
    openExternal: 'app:openExternal'
  },
  venvs: {
    list: 'venvs:list',
    pickLocation: 'venvs:pickLocation',
    create: 'venvs:create',
    registerExisting: 'venvs:registerExisting',
    repair: 'venvs:repair',
    remove: 'venvs:remove',
    bundledStatus: 'venvs:bundledStatus',
    progress: 'venvs:progress'
  },
  notebook: {
    getVenv: 'notebook:getVenv',
    setVenv: 'notebook:setVenv',
    getStatus: 'notebook:getStatus',
    runCell: 'notebook:runCell',
    interrupt: 'notebook:interrupt',
    restart: 'notebook:restart',
    stop: 'notebook:stop',
    event: 'notebook:event'
  }
} as const

export interface PiframeApi {
  vault: {
    pickFolder: () => Promise<string | null>
    open: (vaultPath: string) => Promise<VaultState>
    getRecent: () => Promise<VaultInfo[]>
    removeRecent: (vaultPath: string) => Promise<VaultInfo[]>
    getState: () => Promise<VaultState | null>
    updateSettings: (patch: Partial<VaultSettings>) => Promise<VaultSettings>
    getTree: () => Promise<VaultTreeNode[]>
    watch: (handler: (event: VaultWatchEvent) => void) => () => void
  }
  files: {
    read: (relPath: string) => Promise<FileContentResult>
    readForceUtf8: (relPath: string) => Promise<FileContentResult>
    write: (relPath: string, content: string, expectedHash?: string | null) => Promise<FileWriteResult>
    createFile: (parentRelPath: string, name: string, initialContent?: string) => Promise<VaultTreeNode>
    createFolder: (parentRelPath: string, name: string) => Promise<VaultTreeNode>
    rename: (relPath: string, newName: string) => Promise<VaultTreeNode>
    delete: (relPath: string) => Promise<void>
    move: (sourceRelPath: string, targetFolderRelPath: string) => Promise<VaultTreeNode>
    revealInFinder: (relPath: string) => Promise<void>
    importDropped: (targetFolderRelPath: string, files: File[]) => Promise<VaultTreeNode[]>
  }
  office: {
    writeDocument: (
      relPath: string,
      payload: DocumentWritePayload,
      expectedHash?: string | null
    ) => Promise<OfficeWriteResult>
    writeSpreadsheet: (
      relPath: string,
      workbook: SpreadsheetWorkbookData,
      expectedHash?: string | null
    ) => Promise<OfficeWriteResult>
    convertToModern: (relPath: string) => Promise<VaultTreeNode>
    saveAsCopy: (relPath: string, payload: OfficeSaveCopyPayload) => Promise<VaultTreeNode>
    exportDocumentPdf: (
      relPath: string,
      payload?: DocumentWritePayload
    ) => Promise<OfficeExportPdfResult>
  }
  assets: {
    /** Saves raw image bytes into the vault's configured assetsDir and returns the vault-relative path. */
    saveImage: (bytes: Uint8Array, mimeType?: string) => Promise<string>
    readSketch: (relAssetPath: string) => Promise<SketchData>
    saveSketch: (relAssetPath: string, data: SketchData, colors: SketchColors) => Promise<string>
    getAssetUrl: (relPath: string) => Promise<string>
    pruneOrphans: () => Promise<{ removedCount: number }>
  }
  nav: {
    setActiveFile: (relPath: string | null) => Promise<void>
    getHistory: (limit?: number) => Promise<NavigationEntry[]>
  }
  pi: {
    getStatus: () => Promise<PiStatusSnapshot>
    recheckInstall: () => Promise<PiStatusSnapshot>
    setBinaryPath: (binaryPath: string | null) => Promise<PiStatusSnapshot>
    pickBinaryPath: () => Promise<string | null>
    setVaultTrust: (decision: 'approved' | 'denied' | null) => Promise<PiStatusSnapshot>
    listSessions: () => Promise<PiSessionSummary[]>
    createSession: (title?: string) => Promise<PiSessionSummary>
    getSessionMessages: (sessionId: string) => Promise<PiChatMessage[]>
    deleteSession: (sessionId: string) => Promise<void>
    renameSession: (sessionId: string, title: string) => Promise<PiSessionSummary>
    searchSessions: (query: string) => Promise<PiSessionSearchMatch[]>
    setViewedSession: (sessionId: string | null) => Promise<void>
    stageMedia: (files: File[]) => Promise<StagedChatMediaResult>
    stageVaultMedia: (relPath: string) => Promise<StagedChatMediaResult>
    discardMedia: (storageName: string) => Promise<void>
    sendMessage: (
      sessionId: string,
      text: string,
      quote?: ChatQuote,
      attachments?: ChatAttachment[],
      streamingBehavior?: PiStreamingBehavior
    ) => Promise<void>
    abort: (sessionId: string) => Promise<void>
    clearQueue: (sessionId: string) => Promise<{ steering: string[]; followUp: string[] }>
    getPendingExtensionDialog: (sessionId: string) => Promise<PendingExtensionDialog | null>
    respondExtensionDialog: (
      sessionId: string,
      requestId: string,
      response: ExtensionDialogResponse
    ) => Promise<boolean>
    getLiveState: (sessionId?: string) => Promise<PiLiveState | null>
    listModels: (sessionId?: string) => Promise<PiModelInfo[]>
    setModel: (sessionId: string, provider: string, modelId: string) => Promise<PiSessionSummary>
    setThinkingLevel: (sessionId: string, level: PiThinkingLevel) => Promise<PiSessionSummary>
    setSteeringMode: (sessionId: string, mode: PiQueueMode) => Promise<PiLiveState | null>
    setFollowUpMode: (sessionId: string, mode: PiQueueMode) => Promise<PiLiveState | null>
    setAutoCompaction: (sessionId: string, enabled: boolean) => Promise<PiLiveState | null>
    compact: (sessionId: string, customInstructions?: string) => Promise<void>
    listCommands: (sessionId?: string) => Promise<ExtensionCommandInfo[]>
    onEvent: (handler: (event: PiStreamEvent) => void) => () => void
  }
  app: {
    getTheme: () => Promise<ThemeState>
    setTheme: (theme: ThemeId) => Promise<ThemeState>
    onThemeChanged: (handler: (state: ThemeState) => void) => () => void
    openExternal: (url: string) => Promise<void>
  }
  venvs: {
    list: () => Promise<VenvRecord[]>
    pickLocation: (defaultPath?: string) => Promise<string | null>
    create: (args: { parentDir: string; name: string }) => Promise<VenvRecord>
    registerExisting: (venvPath: string, name?: string) => Promise<VenvRecord>
    repair: (venvPath: string) => Promise<VenvRecord>
    remove: (venvPath: string) => Promise<void>
    bundledStatus: () => Promise<BundledPythonStatus>
    onProgress: (handler: (event: VenvProgressEvent) => void) => () => void
  }
  notebook: {
    getVenv: (notebookPath: string) => Promise<VenvRecord | null>
    setVenv: (notebookPath: string, venvPath: string | null) => Promise<NotebookKernelStatus>
    getStatus: (notebookPath: string) => Promise<NotebookKernelStatus>
    runCell: (args: {
      notebookPath: string
      cellId: string
      code: string
    }) => Promise<NotebookKernelStatus>
    interrupt: (notebookPath: string) => Promise<NotebookKernelStatus>
    restart: (notebookPath: string) => Promise<NotebookKernelStatus>
    stop: (notebookPath: string) => Promise<NotebookKernelStatus>
    onEvent: (handler: (event: NotebookRunEvent) => void) => () => void
  }
}

declare global {
  interface Window {
    piframe: PiframeApi
  }
}
