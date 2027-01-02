import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC_CHANNELS, type PiframeApi } from '../shared/ipc'
import type {
  AppUpdateInfo,
  ChatAttachment,
  ChatBlockResponse,
  ChatQuote,
  CustomProviderApi,
  CustomProviderConfig,
  DictationConnectArgs,
  DictationTranscribeArgs,
  EditorContextMenuAction,
  EditorContextMenuPayload,
  ExtensionDialogResponse,
  ExtensionSettingsReadScope,
  ExtensionSettingsScope,
  ExtensionSettingsTarget,
  FileWriteContext,
  HostNavigationCommand,
  PiAuthFlowEvent,
  PiBuiltinExtensionId,
  PiCodemodeSettingsPatch,
  PiExtensionOverrideState,
  PiMcpAuthFlowEvent,
  PiMcpServerConfigInput,
  PiMcpServerPatch,
  PiPackageProgressEvent,
  PiPackageScope,
  PiQueueMode,
  PiStreamEvent,
  PiStreamingBehavior,
  PiThinkingLevel,
  PiframeExtensionEvent,
  PiframeExtensionSettingsChangedEvent,
  PiframeNavigationResult,
  PiframeSettingKey,
  PiframeSettingsScope,
  SpellcheckState,
  TerminalCreateOptions,
  TerminalDataEvent,
  TerminalExitEvent,
  ThemeId,
  ThemeState,
  ProjectFileLayerStatus,
  ProjectSettings,
  ProjectWatchEvent,
  VoiceConnectArgs,
  VoiceTurnCommit,
  WindowContextInfo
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
  project: {
    pickFolder: () => ipcRenderer.invoke(IPC_CHANNELS.project.pickFolder),
    createExampleProject: () => ipcRenderer.invoke(IPC_CHANNELS.project.createExampleProject),
    open: (projectPath: string) => ipcRenderer.invoke(IPC_CHANNELS.project.open, projectPath),
    getRecent: () => ipcRenderer.invoke(IPC_CHANNELS.project.getRecent),
    removeRecent: (projectPath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.project.removeRecent, projectPath),
    getState: () => ipcRenderer.invoke(IPC_CHANNELS.project.getState),
    getScopedSettings: () => ipcRenderer.invoke(IPC_CHANNELS.project.getScopedSettings),
    updateSettings: (patch: Partial<ProjectSettings>, scope?: PiframeSettingsScope) =>
      ipcRenderer.invoke(IPC_CHANNELS.project.updateSettings, patch, scope),
    resetProjectSettingOverride: (keys: PiframeSettingKey | PiframeSettingKey[]) =>
      ipcRenderer.invoke(IPC_CHANNELS.project.resetProjectSettingOverride, keys),
    onSettingsChanged: (handler: (patch: Partial<ProjectSettings>) => void) =>
      subscribe<Partial<ProjectSettings>>(IPC_CHANNELS.project.onSettingsChanged, handler),
    getTree: () => ipcRenderer.invoke(IPC_CHANNELS.project.getTree),
    watch: (handler: (event: ProjectWatchEvent) => void) =>
      subscribe<ProjectWatchEvent>(IPC_CHANNELS.project.onWatchEvent, handler),
    getFileLayerStatus: () => ipcRenderer.invoke(IPC_CHANNELS.project.getFileLayerStatus),
    onFileLayerStatusChanged: (handler: (status: ProjectFileLayerStatus) => void) =>
      subscribe<ProjectFileLayerStatus>(IPC_CHANNELS.project.onFileLayerStatusChanged, handler),
    lockFileLayer: () => ipcRenderer.invoke(IPC_CHANNELS.project.lockFileLayer),
    getNodeContextActions: (relPath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.project.getNodeContextActions, relPath),
    runNodeContextAction: (actionId: string, relPath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.project.runNodeContextAction, actionId, relPath)
  },
  files: {
    stat: (relPath: string) => ipcRenderer.invoke(IPC_CHANNELS.files.stat, relPath),
    readText: (relPath: string) => ipcRenderer.invoke(IPC_CHANNELS.files.readText, relPath),
    readBytes: (relPath: string) => ipcRenderer.invoke(IPC_CHANNELS.files.readBytes, relPath),
    writeText: (
      relPath: string,
      content: string,
      expectedHash?: string | null,
      context?: FileWriteContext
    ) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.files.writeText,
        relPath,
        content,
        expectedHash ?? null,
        context
      ),
    writeBytes: (
      relPath: string,
      bytes: Uint8Array,
      expectedHash?: string | null,
      context?: FileWriteContext
    ) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.files.writeBytes,
        relPath,
        bytes,
        expectedHash ?? null,
        context
      ),
    getAssetUrl: (relPath: string) => ipcRenderer.invoke(IPC_CHANNELS.files.getAssetUrl, relPath),
    createFile: (parentRelPath: string, name: string, initialContent?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.files.createFile, parentRelPath, name, initialContent),
    createFolder: (parentRelPath: string, name: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.files.createFolder, parentRelPath, name),
    rename: (relPath: string, newName: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.files.rename, relPath, newName),
    duplicate: (relPath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.files.duplicate, relPath),
    copy: (sourceRelPath: string, targetFolderRelPath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.files.copy, sourceRelPath, targetFolderRelPath),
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
  nav: {
    setActiveFile: (relPath: string | null) =>
      ipcRenderer.invoke(IPC_CHANNELS.nav.setActiveFile, relPath),
    setActiveWorkspace: (workspaceId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.nav.setActiveWorkspace, workspaceId),
    getHistory: (limit?: number) => ipcRenderer.invoke(IPC_CHANNELS.nav.getHistory, limit),
    onCommand: (handler: (command: HostNavigationCommand) => void) =>
      subscribe<HostNavigationCommand>(IPC_CHANNELS.nav.onCommand, handler),
    resolveCommand: (requestId: string, result: PiframeNavigationResult) =>
      ipcRenderer.invoke(IPC_CHANNELS.nav.resolveCommand, requestId, result)
  },
  pi: {
    getEnvironment: () => ipcRenderer.invoke(IPC_CHANNELS.pi.getEnvironment),
    setProjectTrust: (decision: 'approved' | 'denied' | null) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.setProjectTrust, decision),
    reloadResources: () => ipcRenderer.invoke(IPC_CHANNELS.pi.reloadResources),
    listProviders: () => ipcRenderer.invoke(IPC_CHANNELS.pi.listProviders),
    setApiKey: (providerId: string, apiKey: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.setApiKey, providerId, apiKey),
    logoutProvider: (providerId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.logoutProvider, providerId),
    startOAuthLogin: (providerId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.startOAuthLogin, providerId),
    submitOAuthCode: (flowId: string, promptId: string, value: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.submitOAuthCode, flowId, promptId, value),
    cancelOAuthFlow: (flowId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.cancelOAuthFlow, flowId),
    onAuthFlowEvent: (handler: (event: PiAuthFlowEvent) => void) =>
      subscribe<PiAuthFlowEvent>(IPC_CHANNELS.pi.onAuthFlowEvent, handler),
    listCustomProviders: () => ipcRenderer.invoke(IPC_CHANNELS.pi.listCustomProviders),
    saveCustomProvider: (config: CustomProviderConfig) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.saveCustomProvider, config),
    deleteCustomProvider: (providerId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.deleteCustomProvider, providerId),
    discoverEndpointModels: (baseUrl: string, api: CustomProviderApi, apiKey?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.discoverEndpointModels, baseUrl, api, apiKey),
    getOfficialCatalog: () => ipcRenderer.invoke(IPC_CHANNELS.pi.getOfficialCatalog),
    listPackages: () => ipcRenderer.invoke(IPC_CHANNELS.pi.listPackages),
    installPackage: (source: string, scope: PiPackageScope) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.installPackage, source, scope),
    removePackage: (source: string, scope: PiPackageScope) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.removePackage, source, scope),
    updatePackages: (source?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.updatePackages, source),
    onPackageProgress: (handler: (event: PiPackageProgressEvent) => void) =>
      subscribe<PiPackageProgressEvent>(IPC_CHANNELS.pi.onPackageProgress, handler),
    listBuiltinExtensions: () => ipcRenderer.invoke(IPC_CHANNELS.pi.listBuiltinExtensions),
    setBuiltinExtensionState: (
      id: PiBuiltinExtensionId,
      scope: PiPackageScope,
      state: PiExtensionOverrideState
    ) => ipcRenderer.invoke(IPC_CHANNELS.pi.setBuiltinExtensionState, id, scope, state),
    setExtensionEnabled: (extensionId: string, scope: PiPackageScope, enabled: boolean) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.setExtensionEnabled, extensionId, scope, enabled),
    listSkills: () => ipcRenderer.invoke(IPC_CHANNELS.pi.listSkills),
    setSkillEnabled: (filePath: string, scope: PiPackageScope, enabled: boolean) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.setSkillEnabled, filePath, scope, enabled),
    getCodemodeSettings: () => ipcRenderer.invoke(IPC_CHANNELS.pi.getCodemodeSettings),
    updateCodemodeSettings: (scope: PiPackageScope, patch: PiCodemodeSettingsPatch) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.updateCodemodeSettings, scope, patch),
    getMcpState: () => ipcRenderer.invoke(IPC_CHANNELS.pi.getMcpState),
    probeMcpServers: (serverName?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.probeMcpServers, serverName),
    closeMcpProbes: () => ipcRenderer.invoke(IPC_CHANNELS.pi.closeMcpProbes),
    saveMcpServer: (
      name: string,
      scope: PiPackageScope,
      config: PiMcpServerConfigInput,
      previousName?: string
    ) => ipcRenderer.invoke(IPC_CHANNELS.pi.saveMcpServer, name, scope, config, previousName),
    removeMcpServer: (name: string, scope: PiPackageScope) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.removeMcpServer, name, scope),
    updateMcpServerPatch: (
      name: string,
      patch: PiMcpServerPatch,
      asProjectOverride?: boolean
    ) => ipcRenderer.invoke(IPC_CHANNELS.pi.updateMcpServerPatch, name, patch, asProjectOverride),
    setMcpAutoEnableCodemode: (scope: PiPackageScope, value: boolean | null) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.setMcpAutoEnableCodemode, scope, value),
    startMcpOAuthLogin: (serverName: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.startMcpOAuthLogin, serverName),
    submitMcpOAuthRedirect: (flowId: string, redirectUrl: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.submitMcpOAuthRedirect, flowId, redirectUrl),
    cancelMcpOAuthLogin: (flowId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.cancelMcpOAuthLogin, flowId),
    logoutMcpServer: (serverName: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.logoutMcpServer, serverName),
    onMcpAuthFlowEvent: (handler: (event: PiMcpAuthFlowEvent) => void) =>
      subscribe<PiMcpAuthFlowEvent>(IPC_CHANNELS.pi.onMcpAuthFlowEvent, handler),
    listSessions: () => ipcRenderer.invoke(IPC_CHANNELS.pi.listSessions),
    createSession: (title?: string) => ipcRenderer.invoke(IPC_CHANNELS.pi.createSession, title),
    getSessionMessages: (sessionId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.getSessionMessages, sessionId),
    getToolResultOutput: (sessionId: string, toolCallId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.getToolResultOutput, sessionId, toolCallId),
    deleteSession: (sessionId: string) => ipcRenderer.invoke(IPC_CHANNELS.pi.deleteSession, sessionId),
    renameSession: (sessionId: string, title: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.renameSession, sessionId, title),
    searchSessions: (query: string) => ipcRenderer.invoke(IPC_CHANNELS.pi.searchSessions, query),
    claimSession: (sessionId: string | null) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.claimSession, sessionId),
    setViewedSession: (sessionId: string | null) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.setViewedSession, sessionId),
    stageMedia: async (files: File[]) => {
      const serialized = await Promise.all(files.map(serializeDroppedFile))
      return ipcRenderer.invoke(IPC_CHANNELS.pi.stageMedia, serialized)
    },
    stageProjectMedia: (relPath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.stageProjectMedia, relPath),
    discardMedia: (storageName: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.discardMedia, storageName),
    pickAttachments: () => ipcRenderer.invoke(IPC_CHANNELS.pi.pickAttachments),
    getSessionAttachmentStats: (sessionId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.getSessionAttachmentStats, sessionId),
    cleanupSessionAttachments: (sessionId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.cleanupSessionAttachments, sessionId),
    getAllAttachmentStats: () => ipcRenderer.invoke(IPC_CHANNELS.pi.getAllAttachmentStats),
    cleanupAllAttachments: () => ipcRenderer.invoke(IPC_CHANNELS.pi.cleanupAllAttachments),
    revealAttachment: (filePath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.revealAttachment, filePath),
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
    updateQueuedFollowUp: (sessionId: string, index: number, action: 'remove' | 'steer') =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.updateQueuedFollowUp, sessionId, index, action),
    getPendingExtensionDialog: (sessionId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.getPendingExtensionDialog, sessionId),
    respondExtensionDialog: (
      sessionId: string,
      requestId: string,
      response: ExtensionDialogResponse
    ) => ipcRenderer.invoke(IPC_CHANNELS.pi.respondExtensionDialog, sessionId, requestId, response),
    getPendingChatBlockRequest: (sessionId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.getPendingChatBlockRequest, sessionId),
    respondChatBlockRequest: (
      sessionId: string,
      requestId: string,
      response: ChatBlockResponse
    ) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.respondChatBlockRequest, sessionId, requestId, response),
    getLiveState: (sessionId?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.getLiveState, sessionId),
    refreshSubscriptionLimits: (providerId?: string, force?: boolean) =>
      ipcRenderer.invoke(IPC_CHANNELS.pi.refreshSubscriptionLimits, providerId, force),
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
  extensions: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.extensions.list),
    callBackend: (extensionId: string, method: string, params?: unknown) =>
      ipcRenderer.invoke(IPC_CHANNELS.extensions.callBackend, extensionId, method, params),
    listServices: () => ipcRenderer.invoke(IPC_CHANNELS.extensions.listServices),
    callService: (serviceName: string, method: string, params?: unknown) =>
      ipcRenderer.invoke(IPC_CHANNELS.extensions.callService, serviceName, method, params),
    onServicesChanged: (handler: (services: string[]) => void) =>
      subscribe<string[]>(IPC_CHANNELS.extensions.onServicesChanged, handler),
    onEvent: (handler: (event: PiframeExtensionEvent) => void) =>
      subscribe<PiframeExtensionEvent>(IPC_CHANNELS.extensions.onEvent, handler),
    settings: {
      getAll: (
        extensionId: string,
        scope?: ExtensionSettingsReadScope,
        target?: ExtensionSettingsTarget
      ) => ipcRenderer.invoke(IPC_CHANNELS.extensions.getAllSettings, extensionId, scope, target),
      get: (
        extensionId: string,
        key: string,
        scope?: ExtensionSettingsReadScope,
        target?: ExtensionSettingsTarget
      ) =>
        ipcRenderer.invoke(IPC_CHANNELS.extensions.getSetting, extensionId, key, scope, target),
      set: (
        extensionId: string,
        key: string,
        value: unknown,
        scope?: ExtensionSettingsScope,
        target?: ExtensionSettingsTarget
      ) =>
        ipcRenderer.invoke(
          IPC_CHANNELS.extensions.setSetting,
          extensionId,
          key,
          value,
          scope,
          target
        ),
      delete: (
        extensionId: string,
        key: string,
        scope?: ExtensionSettingsScope,
        target?: ExtensionSettingsTarget
      ) =>
        ipcRenderer.invoke(
          IPC_CHANNELS.extensions.deleteSetting,
          extensionId,
          key,
          scope,
          target
        ),
      reset: (
        extensionId: string,
        scope?: ExtensionSettingsScope,
        target?: ExtensionSettingsTarget
      ) => ipcRenderer.invoke(IPC_CHANNELS.extensions.resetSettings, extensionId, scope, target),
      getSecretStatus: (
        extensionId: string,
        key: string,
        envVar?: string,
        target?: ExtensionSettingsTarget
      ) =>
        ipcRenderer.invoke(
          IPC_CHANNELS.extensions.getSecretStatus,
          extensionId,
          key,
          envVar,
          target
        ),
      listSecrets: (extensionId: string, target?: ExtensionSettingsTarget) =>
        ipcRenderer.invoke(IPC_CHANNELS.extensions.listSecrets, extensionId, target),
      setSecret: (
        extensionId: string,
        key: string,
        value: string,
        target?: ExtensionSettingsTarget
      ) => ipcRenderer.invoke(IPC_CHANNELS.extensions.setSecret, extensionId, key, value, target),
      deleteSecret: (extensionId: string, key: string, target?: ExtensionSettingsTarget) =>
        ipcRenderer.invoke(IPC_CHANNELS.extensions.deleteSecret, extensionId, key, target),
      onChange: (handler: (event: PiframeExtensionSettingsChangedEvent) => void) =>
        subscribe<PiframeExtensionSettingsChangedEvent>(
          IPC_CHANNELS.extensions.onSettingsChanged,
          handler
        )
    }
  },
  app: {
    getTheme: () => ipcRenderer.invoke(IPC_CHANNELS.app.getTheme),
    setTheme: (theme: ThemeId) => ipcRenderer.invoke(IPC_CHANNELS.app.setTheme, theme),
    onThemeChanged: (handler: (state: ThemeState) => void) =>
      subscribe<ThemeState>(IPC_CHANNELS.app.onThemeChanged, handler),
    openExternal: (url: string) => ipcRenderer.invoke(IPC_CHANNELS.app.openExternal, url),
    windowReady: () => ipcRenderer.send(IPC_CHANNELS.app.windowReady),
    getWindowContext: () => ipcRenderer.invoke(IPC_CHANNELS.app.getWindowContext),
    onWindowContextChanged: (handler: (ctx: WindowContextInfo) => void) =>
      subscribe<WindowContextInfo>(IPC_CHANNELS.app.onWindowContextChanged, handler),
    openWorkspaceWindow: (workspaceId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.app.openWorkspaceWindow, workspaceId),
    resizeWelcomeWindow: () => ipcRenderer.invoke(IPC_CHANNELS.app.resizeWelcomeWindow),
    fitOnboardingWindow: (contentHeight: number) =>
      ipcRenderer.invoke(IPC_CHANNELS.app.fitOnboardingWindow, contentHeight),
    getUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.app.getUpdate),
    getRuntimeInfo: () => ipcRenderer.invoke(IPC_CHANNELS.app.getRuntimeInfo),
    checkUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.app.checkUpdate),
    setUpdateAutomatic: (automatic: boolean) =>
      ipcRenderer.invoke(IPC_CHANNELS.app.setUpdateAutomatic, automatic),
    installUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.app.installUpdate),
    onUpdateChanged: (handler: (info: AppUpdateInfo) => void) =>
      subscribe<AppUpdateInfo>(IPC_CHANNELS.app.onUpdateChanged, handler)
  },
  voice: {
    listProviders: () => ipcRenderer.invoke(IPC_CHANNELS.voice.listProviders),
    begin: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.voice.begin, id),
    connect: (id: string, args: VoiceConnectArgs) =>
      ipcRenderer.invoke(IPC_CHANNELS.voice.connect, id, args),
    end: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.voice.end, id),
    delegate: (args: { sessionId: string; callId: string; task: string }) =>
      ipcRenderer.invoke(IPC_CHANNELS.voice.delegate, args),
    cancelDelegation: (args: { sessionId: string; callId?: string }) =>
      ipcRenderer.invoke(IPC_CHANNELS.voice.cancelDelegation, args),
    commitTurn: (args: { sessionId: string; turn: VoiceTurnCommit }) =>
      ipcRenderer.invoke(IPC_CHANNELS.voice.commitTurn, args),
    onEnded: (handler: () => void) => {
      const listener = (): void => {
        handler()
      }
      ipcRenderer.on(IPC_CHANNELS.voice.onEnded, listener)
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.voice.onEnded, listener)
      }
    }
  },
  dictation: {
    listProviders: () => ipcRenderer.invoke(IPC_CHANNELS.dictation.listProviders),
    begin: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.dictation.begin, id),
    connect: (id: string, args?: DictationConnectArgs) =>
      ipcRenderer.invoke(IPC_CHANNELS.dictation.connect, id, args),
    transcribe: (id: string, args: DictationTranscribeArgs) =>
      ipcRenderer.invoke(IPC_CHANNELS.dictation.transcribe, id, args),
    end: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.dictation.end, id),
    onEnded: (handler: () => void) => {
      const listener = (): void => {
        handler()
      }
      ipcRenderer.on(IPC_CHANNELS.dictation.onEnded, listener)
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.dictation.onEnded, listener)
      }
    }
  },
  terminal: {
    create: (options?: TerminalCreateOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.terminal.create, options),
    write: (id: string, data: string) => {
      ipcRenderer.send(IPC_CHANNELS.terminal.write, id, data)
    },
    resize: (id: string, cols: number, rows: number) => {
      ipcRenderer.send(IPC_CHANNELS.terminal.resize, id, cols, rows)
    },
    kill: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.terminal.kill, id),
    setVisibility: (open: boolean) => {
      ipcRenderer.send(IPC_CHANNELS.terminal.setVisibility, open)
    },
    onData: (handler: (event: TerminalDataEvent) => void) =>
      subscribe<TerminalDataEvent>(IPC_CHANNELS.terminal.onData, handler),
    onExit: (handler: (event: TerminalExitEvent) => void) =>
      subscribe<TerminalExitEvent>(IPC_CHANNELS.terminal.onExit, handler),
    onToggle: (handler: () => void) => {
      const listener = (): void => {
        handler()
      }
      ipcRenderer.on(IPC_CHANNELS.terminal.onToggle, listener)
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.terminal.onToggle, listener)
      }
    }
  },
  spellcheck: {
    getState: () => ipcRenderer.invoke(IPC_CHANNELS.spellcheck.getState),
    setEnabled: (enabled: boolean) =>
      ipcRenderer.invoke(IPC_CHANNELS.spellcheck.setEnabled, enabled),
    addWord: (word: string) => ipcRenderer.invoke(IPC_CHANNELS.spellcheck.addWord, word),
    removeWord: (word: string) => ipcRenderer.invoke(IPC_CHANNELS.spellcheck.removeWord, word),
    executeContextAction: (action: EditorContextMenuAction) =>
      ipcRenderer.invoke(IPC_CHANNELS.spellcheck.executeContextAction, action),
    onChanged: (handler: (state: SpellcheckState) => void) =>
      subscribe<SpellcheckState>(IPC_CHANNELS.spellcheck.onChanged, handler),
    onContextMenu: (handler: (payload: EditorContextMenuPayload) => void) =>
      subscribe<EditorContextMenuPayload>(IPC_CHANNELS.spellcheck.onContextMenu, handler)
  }
}

contextBridge.exposeInMainWorld('piframe', api)
