/**
 * Authoritative typed IPC channel registry and preload bridge contract (`window.piframe`).
 */

import type {
  AppRuntimeInfo,
  AppUpdateInfo,
  ChatAttachment,
  ChatAttachmentCleanupResult,
  ChatAttachmentStorageStats,
  ChatBlockResponse,
  ChatQuote,
  CustomProviderApi,
  CustomProviderConfig,
  DictationBeginResult,
  DictationConnectArgs,
  DictationConnectResult,
  DictationProviderInfo,
  DictationTranscribeArgs,
  DictationTranscribeResult,
  DiscoveredEndpointModel,
  EditorContextMenuAction,
  EditorContextMenuPayload,
  ExtensionCommandInfo,
  ExtensionDialogResponse,
  ExtensionSecretStatus,
  ExtensionSettingsReadScope,
  ExtensionSettingsScope,
  ExtensionSettingsTarget,
  FileBinaryWriteResult,
  FileBytesResult,
  FileLayerActionResult,
  FileStatResult,
  FileTextResult,
  FileTreeContextAction,
  FileWriteContext,
  FileWriteResult,
  HostNavigationCommand,
  MicPermissionResult,
  NavigationEntry,
  OfficialExtensionCatalogResult,
  PendingChatBlockRequest,
  PendingExtensionDialog,
  PiAuthFlowEvent,
  PiBuiltinExtensionId,
  PiBuiltinExtensionStatus,
  PiChatMessage,
  PiCodemodeSettingsPatch,
  PiCodemodeSettingsState,
  PiEnvironmentInfo,
  PiExtensionOverrideState,
  PiLiveState,
  PiMcpAuthFlowEvent,
  PiMcpServerConfigInput,
  PiMcpServerPatch,
  PiMcpState,
  PiModelInfo,
  PiPackageInfo,
  PiPackageProgressEvent,
  PiPackageScope,
  PiProviderInfo,
  PiQueueMode,
  PiQueueMutationResult,
  PiSessionSearchMatch,
  PiSessionSummary,
  PiSkillDescriptor,
  PiStreamEvent,
  PiStreamingBehavior,
  PiThinkingLevel,
  ProviderSubscriptionLimits,
  PiframeExtensionDescriptor,
  PiframeExtensionEvent,
  PiframeExtensionSettingsChangedEvent,
  PiframeNavigationResult,
  PiframeSettingKey,
  PiframeSettingsScope,
  ResolvedPiframeSettings,
  SessionClaimResult,
  SpellcheckAddWordResult,
  SpellcheckState,
  StagedChatMediaResult,
  TerminalCreateOptions,
  TerminalDataEvent,
  TerminalExitEvent,
  TerminalSessionInfo,
  ThemeId,
  ThemeState,
  ProjectFileLayerStatus,
  ProjectInfo,
  ProjectSettings,
  ProjectState,
  ProjectTreeNode,
  ProjectWatchEvent,
  VoiceConnectArgs,
  VoiceConnectResult,
  VoiceDelegationResult,
  VoiceProviderInfo,
  VoiceTurnCommit,
  WindowContextInfo
} from './types'

export const IPC_CHANNELS = {
  project: {
    pickFolder: 'project:pickFolder',
    createExampleProject: 'project:createExampleProject',
    open: 'project:open',
    getRecent: 'project:getRecent',
    removeRecent: 'project:removeRecent',
    getState: 'project:getState',
    getScopedSettings: 'project:getScopedSettings',
    updateSettings: 'project:updateSettings',
    resetProjectSettingOverride: 'project:resetProjectSettingOverride',
    onSettingsChanged: 'project:settingsChanged',
    getTree: 'project:getTree',
    watch: 'project:watch',
    onWatchEvent: 'project:watchEvent',
    getFileLayerStatus: 'project:getFileLayerStatus',
    onFileLayerStatusChanged: 'project:fileLayerStatusChanged',
    lockFileLayer: 'project:lockFileLayer',
    getNodeContextActions: 'project:getNodeContextActions',
    runNodeContextAction: 'project:runNodeContextAction'
  },
  files: {
    stat: 'files:stat',
    readText: 'files:readText',
    readBytes: 'files:readBytes',
    writeText: 'files:writeText',
    writeBytes: 'files:writeBytes',
    getAssetUrl: 'files:getAssetUrl',
    createFile: 'files:createFile',
    createFolder: 'files:createFolder',
    rename: 'files:rename',
    duplicate: 'files:duplicate',
    copy: 'files:copy',
    delete: 'files:delete',
    move: 'files:move',
    revealInFinder: 'files:revealInFinder',
    importDropped: 'files:importDropped'
  },
  nav: {
    setActiveFile: 'nav:setActiveFile',
    setActiveWorkspace: 'nav:setActiveWorkspace',
    getHistory: 'nav:getHistory',
    onCommand: 'nav:command',
    resolveCommand: 'nav:resolveCommand'
  },
  pi: {
    getEnvironment: 'pi:getEnvironment',
    setProjectTrust: 'pi:setProjectTrust',
    reloadResources: 'pi:reloadResources',
    // Global providers & auth (~/.pi/agent/auth.json & models.json)
    listProviders: 'pi:listProviders',
    setApiKey: 'pi:setApiKey',
    logoutProvider: 'pi:logoutProvider',
    startOAuthLogin: 'pi:startOAuthLogin',
    submitOAuthCode: 'pi:submitOAuthCode',
    cancelOAuthFlow: 'pi:cancelOAuthFlow',
    onAuthFlowEvent: 'pi:authFlowEvent',
    listCustomProviders: 'pi:listCustomProviders',
    saveCustomProvider: 'pi:saveCustomProvider',
    deleteCustomProvider: 'pi:deleteCustomProvider',
    discoverEndpointModels: 'pi:discoverEndpointModels',
    // Packages & extensions (global ~/.pi/agent & project-local <project>/.pi)
    getOfficialCatalog: 'pi:getOfficialCatalog',
    listPackages: 'pi:listPackages',
    installPackage: 'pi:installPackage',
    removePackage: 'pi:removePackage',
    updatePackages: 'pi:updatePackages',
    onPackageProgress: 'pi:packageProgress',
    listBuiltinExtensions: 'pi:listBuiltinExtensions',
    setBuiltinExtensionState: 'pi:setBuiltinExtensionState',
    setExtensionEnabled: 'pi:setExtensionEnabled',
    listSkills: 'pi:listSkills',
    setSkillEnabled: 'pi:setSkillEnabled',
    // Codemode & Tool Search settings (global ~/.pi/agent/settings.json & <project>/.pi/settings.json)
    getCodemodeSettings: 'pi:getCodemodeSettings',
    updateCodemodeSettings: 'pi:updateCodemodeSettings',
    // MCP servers (global ~/.pi/agent/mcp.json & <project>/.pi/mcp.json)
    getMcpState: 'pi:getMcpState',
    probeMcpServers: 'pi:probeMcpServers',
    closeMcpProbes: 'pi:closeMcpProbes',
    saveMcpServer: 'pi:saveMcpServer',
    removeMcpServer: 'pi:removeMcpServer',
    updateMcpServerPatch: 'pi:updateMcpServerPatch',
    setMcpAutoEnableCodemode: 'pi:setMcpAutoEnableCodemode',
    startMcpOAuthLogin: 'pi:startMcpOAuthLogin',
    submitMcpOAuthRedirect: 'pi:submitMcpOAuthRedirect',
    cancelMcpOAuthLogin: 'pi:cancelMcpOAuthLogin',
    logoutMcpServer: 'pi:logoutMcpServer',
    onMcpAuthFlowEvent: 'pi:mcpAuthFlowEvent',
    // Sessions & live chat
    listSessions: 'pi:listSessions',
    createSession: 'pi:createSession',
    getSessionMessages: 'pi:getSessionMessages',
    getToolResultOutput: 'pi:getToolResultOutput',
    deleteSession: 'pi:deleteSession',
    renameSession: 'pi:renameSession',
    searchSessions: 'pi:searchSessions',
    claimSession: 'pi:claimSession',
    setViewedSession: 'pi:setViewedSession',
    stageMedia: 'pi:stageMedia',
    stageProjectMedia: 'pi:stageProjectMedia',
    discardMedia: 'pi:discardMedia',
    pickAttachments: 'pi:pickAttachments',
    getSessionAttachmentStats: 'pi:getSessionAttachmentStats',
    cleanupSessionAttachments: 'pi:cleanupSessionAttachments',
    getAllAttachmentStats: 'pi:getAllAttachmentStats',
    cleanupAllAttachments: 'pi:cleanupAllAttachments',
    revealAttachment: 'pi:revealAttachment',
    sendMessage: 'pi:sendMessage',
    abort: 'pi:abort',
    clearQueue: 'pi:clearQueue',
    updateQueuedFollowUp: 'pi:updateQueuedFollowUp',
    getPendingExtensionDialog: 'pi:getPendingExtensionDialog',
    respondExtensionDialog: 'pi:respondExtensionDialog',
    getPendingChatBlockRequest: 'pi:getPendingChatBlockRequest',
    respondChatBlockRequest: 'pi:respondChatBlockRequest',
    getLiveState: 'pi:getLiveState',
    refreshSubscriptionLimits: 'pi:refreshSubscriptionLimits',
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
  extensions: {
    list: 'extensions:list',
    callBackend: 'extensions:callBackend',
    listServices: 'extensions:listServices',
    callService: 'extensions:callService',
    onServicesChanged: 'extensions:servicesChanged',
    onEvent: 'extensions:event',
    getAllSettings: 'extensions:settings:getAll',
    getSetting: 'extensions:settings:get',
    setSetting: 'extensions:settings:set',
    deleteSetting: 'extensions:settings:delete',
    resetSettings: 'extensions:settings:reset',
    getSecretStatus: 'extensions:secrets:getStatus',
    listSecrets: 'extensions:secrets:list',
    setSecret: 'extensions:secrets:set',
    deleteSecret: 'extensions:secrets:delete',
    onSettingsChanged: 'extensions:settings:changed'
  },
  app: {
    getTheme: 'app:getTheme',
    setTheme: 'app:setTheme',
    onThemeChanged: 'app:themeChanged',
    openExternal: 'app:openExternal',
    windowReady: 'app:windowReady',
    getWindowContext: 'app:getWindowContext',
    onWindowContextChanged: 'app:windowContextChanged',
    openWorkspaceWindow: 'app:openWorkspaceWindow',
    resizeWelcomeWindow: 'app:resizeWelcomeWindow',
    fitOnboardingWindow: 'app:fitOnboardingWindow',
    getUpdate: 'app:getUpdate',
    getRuntimeInfo: 'app:getRuntimeInfo',
    checkUpdate: 'app:checkUpdate',
    setUpdateAutomatic: 'app:setUpdateAutomatic',
    installUpdate: 'app:installUpdate',
    onUpdateChanged: 'app:updateChanged'
  },
  voice: {
    listProviders: 'voice:listProviders',
    begin: 'voice:begin',
    connect: 'voice:connect',
    end: 'voice:end',
    delegate: 'voice:delegate',
    cancelDelegation: 'voice:cancelDelegation',
    commitTurn: 'voice:commitTurn',
    onEnded: 'voice:ended'
  },
  dictation: {
    listProviders: 'dictation:listProviders',
    begin: 'dictation:begin',
    connect: 'dictation:connect',
    transcribe: 'dictation:transcribe',
    end: 'dictation:end',
    onEnded: 'dictation:ended'
  },
  terminal: {
    create: 'terminal:create',
    write: 'terminal:write',
    resize: 'terminal:resize',
    kill: 'terminal:kill',
    onData: 'terminal:data',
    onExit: 'terminal:exit',
    onToggle: 'terminal:toggle',
    setVisibility: 'terminal:setVisibility'
  },
  spellcheck: {
    getState: 'spellcheck:getState',
    setEnabled: 'spellcheck:setEnabled',
    addWord: 'spellcheck:addWord',
    removeWord: 'spellcheck:removeWord',
    executeContextAction: 'spellcheck:executeContextAction',
    onChanged: 'spellcheck:changed',
    onContextMenu: 'spellcheck:contextMenu'
  }
} as const

export interface PiframeApi {
  project: {
    pickFolder: () => Promise<string | null>
    createExampleProject: () => Promise<string>
    open: (projectPath: string) => Promise<ProjectState>
    getRecent: () => Promise<ProjectInfo[]>
    removeRecent: (projectPath: string) => Promise<ProjectInfo[]>
    getState: () => Promise<ProjectState | null>
    getScopedSettings: () => Promise<ResolvedPiframeSettings>
    updateSettings: (
      patch: Partial<ProjectSettings>,
      scope?: PiframeSettingsScope
    ) => Promise<ProjectSettings>
    resetProjectSettingOverride: (
      keys: PiframeSettingKey | PiframeSettingKey[]
    ) => Promise<ResolvedPiframeSettings>
    onSettingsChanged: (handler: (patch: Partial<ProjectSettings>) => void) => () => void
    getTree: () => Promise<ProjectTreeNode[]>
    watch: (handler: (event: ProjectWatchEvent) => void) => () => void
    getFileLayerStatus: () => Promise<ProjectFileLayerStatus>
    onFileLayerStatusChanged: (handler: (status: ProjectFileLayerStatus) => void) => () => void
    lockFileLayer: () => Promise<void>
    getNodeContextActions: (relPath: string) => Promise<FileTreeContextAction[]>
    runNodeContextAction: (actionId: string, relPath: string) => Promise<FileLayerActionResult>
  }
  files: {
    stat: (relPath: string) => Promise<FileStatResult>
    readText: (relPath: string) => Promise<FileTextResult>
    readBytes: (relPath: string) => Promise<FileBytesResult>
    writeText: (
      relPath: string,
      content: string,
      expectedHash?: string | null,
      context?: FileWriteContext
    ) => Promise<FileWriteResult>
    writeBytes: (
      relPath: string,
      bytes: Uint8Array,
      expectedHash?: string | null,
      context?: FileWriteContext
    ) => Promise<FileBinaryWriteResult>
    getAssetUrl: (relPath: string) => Promise<string>
    createFile: (
      parentRelPath: string,
      name: string,
      initialContent?: string
    ) => Promise<ProjectTreeNode>
    createFolder: (parentRelPath: string, name: string) => Promise<ProjectTreeNode>
    rename: (relPath: string, newName: string) => Promise<ProjectTreeNode>
    duplicate: (relPath: string) => Promise<ProjectTreeNode>
    copy: (sourceRelPath: string, targetFolderRelPath: string) => Promise<ProjectTreeNode>
    delete: (relPath: string) => Promise<void>
    move: (sourceRelPath: string, targetFolderRelPath: string) => Promise<ProjectTreeNode>
    revealInFinder: (relPath: string) => Promise<void>
    importDropped: (targetFolderRelPath: string, files: File[]) => Promise<ProjectTreeNode[]>
  }
  nav: {
    setActiveFile: (relPath: string | null) => Promise<void>
    setActiveWorkspace: (workspaceId: string) => Promise<void>
    getHistory: (limit?: number) => Promise<NavigationEntry[]>
    onCommand: (handler: (command: HostNavigationCommand) => void) => () => void
    resolveCommand: (requestId: string, result: PiframeNavigationResult) => Promise<void>
  }
  pi: {
    getEnvironment: () => Promise<PiEnvironmentInfo>
    setProjectTrust: (decision: 'approved' | 'denied' | null) => Promise<PiEnvironmentInfo>
    reloadResources: () => Promise<PiEnvironmentInfo>
    listProviders: () => Promise<PiProviderInfo[]>
    setApiKey: (providerId: string, apiKey: string) => Promise<PiProviderInfo>
    logoutProvider: (providerId: string) => Promise<PiProviderInfo>
    startOAuthLogin: (providerId: string) => Promise<{ flowId: string }>
    submitOAuthCode: (flowId: string, promptId: string, value: string) => Promise<void>
    cancelOAuthFlow: (flowId: string) => Promise<void>
    onAuthFlowEvent: (handler: (event: PiAuthFlowEvent) => void) => () => void
    listCustomProviders: () => Promise<CustomProviderConfig[]>
    saveCustomProvider: (config: CustomProviderConfig) => Promise<CustomProviderConfig>
    deleteCustomProvider: (providerId: string) => Promise<void>
    discoverEndpointModels: (
      baseUrl: string,
      api: CustomProviderApi,
      apiKey?: string
    ) => Promise<DiscoveredEndpointModel[]>
    getOfficialCatalog: () => Promise<OfficialExtensionCatalogResult>
    listPackages: () => Promise<PiPackageInfo[]>
    installPackage: (source: string, scope: PiPackageScope) => Promise<PiPackageInfo[]>
    removePackage: (source: string, scope: PiPackageScope) => Promise<PiPackageInfo[]>
    updatePackages: (source?: string) => Promise<PiPackageInfo[]>
    onPackageProgress: (handler: (event: PiPackageProgressEvent) => void) => () => void
    listBuiltinExtensions: () => Promise<PiBuiltinExtensionStatus[]>
    setBuiltinExtensionState: (
      id: PiBuiltinExtensionId,
      scope: PiPackageScope,
      state: PiExtensionOverrideState
    ) => Promise<PiBuiltinExtensionStatus[]>
    setExtensionEnabled: (
      extensionId: string,
      scope: PiPackageScope,
      enabled: boolean
    ) => Promise<PiframeExtensionDescriptor[]>
    listSkills: () => Promise<PiSkillDescriptor[]>
    setSkillEnabled: (
      filePath: string,
      scope: PiPackageScope,
      enabled: boolean
    ) => Promise<PiSkillDescriptor[]>
    getCodemodeSettings: () => Promise<PiCodemodeSettingsState>
    updateCodemodeSettings: (
      scope: PiPackageScope,
      patch: PiCodemodeSettingsPatch
    ) => Promise<PiCodemodeSettingsState>
    getMcpState: () => Promise<PiMcpState>
    probeMcpServers: (serverName?: string) => Promise<PiMcpState>
    closeMcpProbes: () => Promise<void>
    saveMcpServer: (
      name: string,
      scope: PiPackageScope,
      config: PiMcpServerConfigInput,
      previousName?: string
    ) => Promise<PiMcpState>
    removeMcpServer: (name: string, scope: PiPackageScope) => Promise<PiMcpState>
    updateMcpServerPatch: (
      name: string,
      patch: PiMcpServerPatch,
      asProjectOverride?: boolean
    ) => Promise<PiMcpState>
    setMcpAutoEnableCodemode: (
      scope: PiPackageScope,
      value: boolean | null
    ) => Promise<PiMcpState>
    startMcpOAuthLogin: (serverName: string) => Promise<{ flowId: string }>
    submitMcpOAuthRedirect: (flowId: string, redirectUrl: string) => Promise<void>
    cancelMcpOAuthLogin: (flowId: string) => Promise<void>
    logoutMcpServer: (serverName: string) => Promise<PiMcpState>
    onMcpAuthFlowEvent: (handler: (event: PiMcpAuthFlowEvent) => void) => () => void
    listSessions: () => Promise<PiSessionSummary[]>
    createSession: (title?: string) => Promise<PiSessionSummary>
    getSessionMessages: (sessionId: string) => Promise<PiChatMessage[]>
    getToolResultOutput: (sessionId: string, toolCallId: string) => Promise<string | null>
    deleteSession: (sessionId: string) => Promise<void>
    renameSession: (sessionId: string, title: string) => Promise<PiSessionSummary>
    searchSessions: (query: string) => Promise<PiSessionSearchMatch[]>
    claimSession: (sessionId: string | null) => Promise<SessionClaimResult>
    setViewedSession: (sessionId: string | null) => Promise<void>
    stageMedia: (files: File[]) => Promise<StagedChatMediaResult>
    stageProjectMedia: (relPath: string) => Promise<StagedChatMediaResult>
    discardMedia: (storageName: string) => Promise<void>
    pickAttachments: () => Promise<StagedChatMediaResult>
    getSessionAttachmentStats: (sessionId: string) => Promise<ChatAttachmentStorageStats>
    cleanupSessionAttachments: (sessionId: string) => Promise<ChatAttachmentCleanupResult>
    getAllAttachmentStats: () => Promise<ChatAttachmentStorageStats>
    cleanupAllAttachments: () => Promise<ChatAttachmentCleanupResult>
    revealAttachment: (filePath: string) => Promise<boolean>
    sendMessage: (
      sessionId: string,
      text: string,
      quote?: ChatQuote,
      attachments?: ChatAttachment[],
      streamingBehavior?: PiStreamingBehavior
    ) => Promise<void>
    abort: (sessionId: string) => Promise<void>
    clearQueue: (sessionId: string) => Promise<{ steering: string[]; followUp: string[] }>
    updateQueuedFollowUp: (
      sessionId: string,
      index: number,
      action: 'remove' | 'steer'
    ) => Promise<PiQueueMutationResult>
    getPendingExtensionDialog: (sessionId: string) => Promise<PendingExtensionDialog | null>
    respondExtensionDialog: (
      sessionId: string,
      requestId: string,
      response: ExtensionDialogResponse
    ) => Promise<boolean>
    getPendingChatBlockRequest: (sessionId: string) => Promise<PendingChatBlockRequest | null>
    respondChatBlockRequest: (
      sessionId: string,
      requestId: string,
      response: ChatBlockResponse
    ) => Promise<boolean>
    getLiveState: (sessionId?: string) => Promise<PiLiveState | null>
    refreshSubscriptionLimits: (
      providerId?: string,
      force?: boolean
    ) => Promise<ProviderSubscriptionLimits | null>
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
  extensions: {
    list: () => Promise<PiframeExtensionDescriptor[]>
    callBackend: (extensionId: string, method: string, params?: unknown) => Promise<unknown>
    listServices: () => Promise<string[]>
    callService: (serviceName: string, method: string, params?: unknown) => Promise<unknown>
    onServicesChanged: (handler: (services: string[]) => void) => () => void
    onEvent: (handler: (event: PiframeExtensionEvent) => void) => () => void
    settings: {
      getAll: (
        extensionId: string,
        scope?: ExtensionSettingsReadScope,
        target?: ExtensionSettingsTarget
      ) => Promise<Record<string, unknown>>
      get: (
        extensionId: string,
        key: string,
        scope?: ExtensionSettingsReadScope,
        target?: ExtensionSettingsTarget
      ) => Promise<unknown>
      set: (
        extensionId: string,
        key: string,
        value: unknown,
        scope?: ExtensionSettingsScope,
        target?: ExtensionSettingsTarget
      ) => Promise<void>
      delete: (
        extensionId: string,
        key: string,
        scope?: ExtensionSettingsScope,
        target?: ExtensionSettingsTarget
      ) => Promise<void>
      reset: (
        extensionId: string,
        scope?: ExtensionSettingsScope,
        target?: ExtensionSettingsTarget
      ) => Promise<void>
      getSecretStatus: (
        extensionId: string,
        key: string,
        envVar?: string,
        target?: ExtensionSettingsTarget
      ) => Promise<ExtensionSecretStatus>
      listSecrets: (
        extensionId: string,
        target?: ExtensionSettingsTarget
      ) => Promise<ExtensionSecretStatus[]>
      setSecret: (
        extensionId: string,
        key: string,
        value: string,
        target?: ExtensionSettingsTarget
      ) => Promise<ExtensionSecretStatus>
      deleteSecret: (
        extensionId: string,
        key: string,
        target?: ExtensionSettingsTarget
      ) => Promise<void>
      onChange: (handler: (event: PiframeExtensionSettingsChangedEvent) => void) => () => void
    }
  }
  app: {
    getTheme: () => Promise<ThemeState>
    setTheme: (theme: ThemeId) => Promise<ThemeState>
    onThemeChanged: (handler: (state: ThemeState) => void) => () => void
    openExternal: (url: string) => Promise<void>
    windowReady: () => void
    getWindowContext: () => Promise<WindowContextInfo>
    onWindowContextChanged: (handler: (ctx: WindowContextInfo) => void) => () => void
    openWorkspaceWindow: (workspaceId: string) => Promise<void>
    resizeWelcomeWindow: () => Promise<void>
    fitOnboardingWindow: (contentHeight: number) => Promise<void>
    getUpdate: () => Promise<AppUpdateInfo>
    getRuntimeInfo: () => Promise<AppRuntimeInfo>
    checkUpdate: () => Promise<AppUpdateInfo>
    setUpdateAutomatic: (automatic: boolean) => Promise<AppUpdateInfo>
    installUpdate: () => Promise<AppUpdateInfo>
    onUpdateChanged: (handler: (info: AppUpdateInfo) => void) => () => void
  }
  voice: {
    listProviders: () => Promise<VoiceProviderInfo[]>
    begin: (id: string) => Promise<MicPermissionResult>
    connect: (id: string, args: VoiceConnectArgs) => Promise<VoiceConnectResult>
    end: (id: string) => Promise<void>
    delegate: (args: {
      sessionId: string
      callId: string
      task: string
    }) => Promise<VoiceDelegationResult>
    cancelDelegation: (args: { sessionId: string; callId?: string }) => Promise<void>
    commitTurn: (args: { sessionId: string; turn: VoiceTurnCommit }) => Promise<PiChatMessage[]>
    onEnded: (handler: () => void) => () => void
  }
  dictation: {
    listProviders: () => Promise<DictationProviderInfo[]>
    begin: (id: string) => Promise<DictationBeginResult>
    connect: (id: string, args?: DictationConnectArgs) => Promise<DictationConnectResult>
    transcribe: (id: string, args: DictationTranscribeArgs) => Promise<DictationTranscribeResult>
    end: (id: string) => Promise<void>
    onEnded: (handler: () => void) => () => void
  }
  terminal: {
    create: (options?: TerminalCreateOptions) => Promise<TerminalSessionInfo>
    write: (id: string, data: string) => void
    resize: (id: string, cols: number, rows: number) => void
    kill: (id: string) => Promise<void>
    setVisibility: (open: boolean) => void
    onData: (handler: (event: TerminalDataEvent) => void) => () => void
    onExit: (handler: (event: TerminalExitEvent) => void) => () => void
    onToggle: (handler: () => void) => () => void
  }
  spellcheck: {
    getState: () => Promise<SpellcheckState>
    setEnabled: (enabled: boolean) => Promise<SpellcheckState>
    addWord: (word: string) => Promise<SpellcheckAddWordResult>
    removeWord: (word: string) => Promise<SpellcheckState>
    executeContextAction: (action: EditorContextMenuAction) => Promise<void>
    onChanged: (handler: (state: SpellcheckState) => void) => () => void
    onContextMenu: (handler: (payload: EditorContextMenuPayload) => void) => () => void
  }
}

declare global {
  interface Window {
    piframe: PiframeApi
  }
}
