/**
 * Authoritative typed IPC channel registry and preload bridge contract (`window.piframe`).
 */

import type {
  BundledPythonStatus,
  ChatAttachment,
  ChatQuote,
  ContextScopeState,
  CustomProviderApi,
  CustomProviderConfig,
  DiscoveredEndpointModel,
  DocumentWritePayload,
  ExtensionCommandInfo,
  ExtensionDialogResponse,
  FileContentResult,
  FileWriteResult,
  LlamaRouterState,
  MicPermissionResult,
  NavigationEntry,
  NotebookKernelStatus,
  NotebookRunEvent,
  OfficeExportPdfResult,
  OfficeSaveCopyPayload,
  OfficeWriteResult,
  PendingExtensionDialog,
  PendingUserQuestions,
  PiChatMessage,
  PiModelInfo,
  PiProviderInfo,
  PiSessionSearchMatch,
  PiSessionSummary,
  PiStreamEvent,
  PiThinkingLevel,
  PiframePluginManifest,
  PluginPackageInfo,
  PluginPackageProgressEvent,
  SketchColors,
  SketchData,
  SpreadsheetWorkbookData,
  StagedChatMediaResult,
  ThemeId,
  ThemeState,
  UserQuestionAnswers,
  UserQuestionProgress,
  UserQuestionStep,
  VaultInfo,
  VaultSettings,
  VaultState,
  VaultTreeNode,
  VaultWatchEvent,
  VenvProgressEvent,
  VenvRecord,
  VoiceConnectArgs,
  VoiceConnectResult,
  VoiceDelegationResult,
  VoiceProviderInfo,
  VoiceTurnCommit
} from './types'

export const IPC_CHANNELS = {
  vault: {
    pickFolder: 'vault:pickFolder',
    open: 'vault:open',
    getRecent: 'vault:getRecent',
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
  context: {
    getScope: 'context:getScope',
    addPath: 'context:addPath',
    removePath: 'context:removePath',
    isInContext: 'context:isInContext',
    onChanged: 'context:changed'
  },
  nav: {
    setActiveFile: 'nav:setActiveFile',
    getHistory: 'nav:getHistory'
  },
  pi: {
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
    getPendingQuestions: 'pi:getPendingQuestions',
    advanceQuestion: 'pi:advanceQuestion',
    submitQuestions: 'pi:submitQuestions',
    getPendingExtensionDialog: 'pi:getPendingExtensionDialog',
    respondExtensionDialog: 'pi:respondExtensionDialog',
    listProviders: 'pi:listProviders',
    listModels: 'pi:listModels',
    setModel: 'pi:setModel',
    setThinkingLevel: 'pi:setThinkingLevel',
    startOAuthLogin: 'pi:startOAuthLogin',
    submitOAuthCode: 'pi:submitOAuthCode',
    setApiKey: 'pi:setApiKey',
    logoutProvider: 'pi:logoutProvider',
    listCustomProviders: 'pi:listCustomProviders',
    saveCustomProvider: 'pi:saveCustomProvider',
    deleteCustomProvider: 'pi:deleteCustomProvider',
    discoverEndpointModels: 'pi:discoverEndpointModels',
    getLlamaState: 'pi:getLlamaState',
    connectLlama: 'pi:connectLlama',
    disconnectLlama: 'pi:disconnectLlama',
    loadLlamaModel: 'pi:loadLlamaModel',
    unloadLlamaModel: 'pi:unloadLlamaModel',
    onEvent: 'pi:event'
  },
  plugins: {
    list: 'plugins:list',
    reload: 'plugins:reload',
    listPackages: 'plugins:listPackages',
    installPackage: 'plugins:installPackage',
    removePackage: 'plugins:removePackage',
    updatePackages: 'plugins:updatePackages',
    checkUpdates: 'plugins:checkUpdates',
    setEnabled: 'plugins:setEnabled',
    listCommands: 'plugins:listCommands',
    completeCommandArgs: 'plugins:completeCommandArgs',
    onProgress: 'plugins:progress'
  },
  dictation: {
    begin: 'dictation:begin',
    connect: 'dictation:connect',
    end: 'dictation:end',
    onEnded: 'dictation:ended'
  },
  voice: {
    listProviders: 'voice:listProviders',
    begin: 'voice:begin',
    connect: 'voice:connect',
    end: 'voice:end',
    onEnded: 'voice:ended',
    delegate: 'voice:delegate',
    cancelDelegation: 'voice:cancelDelegation',
    commitTurn: 'voice:commitTurn'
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
  context: {
    getScope: () => Promise<ContextScopeState>
    addPath: (relPath: string) => Promise<ContextScopeState>
    removePath: (relPath: string) => Promise<ContextScopeState>
    isInContext: (relPath: string) => Promise<boolean>
    onChanged: (handler: (scope: ContextScopeState) => void) => () => void
  }
  nav: {
    setActiveFile: (relPath: string | null) => Promise<void>
    getHistory: (limit?: number) => Promise<NavigationEntry[]>
  }
  pi: {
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
      attachments?: ChatAttachment[]
    ) => Promise<void>
    abort: (sessionId: string) => Promise<void>
    getPendingQuestions: (sessionId: string) => Promise<PendingUserQuestions | null>
    advanceQuestion: (sessionId: string, step: UserQuestionStep) => Promise<UserQuestionProgress>
    submitQuestions: (
      sessionId: string,
      response: UserQuestionAnswers,
      revision: number
    ) => Promise<boolean>
    getPendingExtensionDialog: (sessionId: string) => Promise<PendingExtensionDialog | null>
    respondExtensionDialog: (
      sessionId: string,
      requestId: string,
      response: ExtensionDialogResponse
    ) => Promise<boolean>
    listProviders: () => Promise<PiProviderInfo[]>
    listModels: (providerId?: string) => Promise<PiModelInfo[]>
    setModel: (sessionId: string, provider: string, modelId: string) => Promise<PiSessionSummary>
    setThinkingLevel: (sessionId: string, level: PiThinkingLevel) => Promise<PiSessionSummary>
    startOAuthLogin: (providerId: string) => Promise<{ flowId: string }>
    submitOAuthCode: (flowId: string, promptId: string, value: string) => Promise<void>
    setApiKey: (providerId: string, apiKey: string) => Promise<PiProviderInfo>
    logoutProvider: (providerId: string) => Promise<PiProviderInfo>
    listCustomProviders: () => Promise<CustomProviderConfig[]>
    saveCustomProvider: (config: CustomProviderConfig) => Promise<CustomProviderConfig>
    deleteCustomProvider: (providerId: string) => Promise<void>
    discoverEndpointModels: (args: {
      baseUrl: string
      api: CustomProviderApi
      apiKey?: string
    }) => Promise<DiscoveredEndpointModel[]>
    getLlamaState: () => Promise<LlamaRouterState>
    connectLlama: (args: { serverUrl: string; apiKey?: string }) => Promise<LlamaRouterState>
    disconnectLlama: () => Promise<LlamaRouterState>
    loadLlamaModel: (modelId: string) => Promise<LlamaRouterState>
    unloadLlamaModel: (modelId: string) => Promise<LlamaRouterState>
    onEvent: (handler: (event: PiStreamEvent) => void) => () => void
  }
  plugins: {
    list: () => Promise<PiframePluginManifest[]>
    reload: () => Promise<PiframePluginManifest[]>
    listPackages: () => Promise<PluginPackageInfo[]>
    installPackage: (
      source: string
    ) => Promise<{ packages: PluginPackageInfo[]; plugins: PiframePluginManifest[] }>
    removePackage: (
      source: string
    ) => Promise<{ removed: boolean; packages: PluginPackageInfo[]; plugins: PiframePluginManifest[] }>
    updatePackages: (
      source?: string
    ) => Promise<{ packages: PluginPackageInfo[]; plugins: PiframePluginManifest[] }>
    checkUpdates: () => Promise<PluginPackageInfo[]>
    setEnabled: (pluginIdOrPath: string, enabled: boolean) => Promise<PiframePluginManifest[]>
    listCommands: (sessionId?: string) => Promise<ExtensionCommandInfo[]>
    completeCommandArgs: (
      sessionId: string,
      commandName: string,
      prefix: string
    ) => Promise<Array<{ value: string; label: string; description?: string }> | null>
    onProgress: (handler: (event: PluginPackageProgressEvent) => void) => () => void
  }
  dictation: {
    begin: (id: string) => Promise<{ ok: true }>
    connect: (id: string, offerSdp: string) => Promise<{ answerSdp: string }>
    end: (id: string) => Promise<void>
    onEnded: (listener: () => void) => () => void
  }
  voice: {
    listProviders: () => Promise<VoiceProviderInfo[]>
    begin: (id: string) => Promise<MicPermissionResult>
    connect: (id: string, args: VoiceConnectArgs) => Promise<VoiceConnectResult>
    end: (id: string) => Promise<void>
    onEnded: (listener: () => void) => () => void
    delegate: (args: { sessionId: string; callId: string; task: string }) => Promise<VoiceDelegationResult>
    cancelDelegation: (args: { sessionId: string; callId?: string }) => Promise<void>
    commitTurn: (args: { sessionId: string; turn: VoiceTurnCommit }) => Promise<PiChatMessage[]>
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
