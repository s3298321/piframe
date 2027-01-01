/**
 * Direct-ESM extension UI mount host (`<ExtensionMount />`) and typed context
 * contracts passed to extension renderer modules loaded via `piframe-ext://`.
 */

import { Component, useEffect, useRef, useState } from 'react'
import type { ErrorInfo, JSX, ReactNode } from 'react'
import type {
  ChatQuote,
  ExtensionSecretStatus,
  ExtensionSettingsReadScope,
  ExtensionSettingsScope,
  ExtensionSettingsTarget,
  FileBinaryWriteResult,
  FileBytesResult,
  FileStatResult,
  FileTextResult,
  FileWriteContext,
  FileWriteResult,
  PendingChatBlockRequest,
  PiframeExtensionEvent,
  PiframeExtensionSettingsChangedEvent,
  SettingsTabId,
  ThemeState,
  ProjectFileLayerStatus,
  ProjectTreeNode,
  ProjectWatchEvent
} from '@shared/types'
import type { IconName } from '@piframe/ui/react'
import type {
  ExtensionNavigationApi,
  WorkspaceNavigationCommand,
  WorkspaceNavigationHandler
} from '../navigation/workspace-navigation-router'

export type { ExtensionNavigationApi, WorkspaceNavigationCommand, WorkspaceNavigationHandler }

export type ExtensionCleanup = void | (() => void | Promise<void>)
export type ExtensionMountFn<TContext = unknown> = (
  container: HTMLElement,
  context: TContext
) => ExtensionCleanup | Promise<ExtensionCleanup>

export interface ExtensionModuleExports<TContext = unknown> {
  default?: ExtensionMountFn<TContext>
  mount?: ExtensionMountFn<TContext>
}

export interface ExtensionFilesApi {
  stat: (relPath: string) => Promise<FileStatResult>
  readText: (relPath: string) => Promise<FileTextResult>
  readBytes: (relPath: string) => Promise<FileBytesResult>
  writeText: (
    relPath: string,
    content: string,
    expectedHash?: string | null
  ) => Promise<FileWriteResult>
  writeBytes: (
    relPath: string,
    bytes: Uint8Array,
    expectedHash?: string | null
  ) => Promise<FileBinaryWriteResult>
  getAssetUrl: (relPath: string) => Promise<string>
  createFile: (
    parentRelPath: string,
    name: string,
    initialContent?: string
  ) => Promise<ProjectTreeNode>
  createFolder: (parentRelPath: string, name: string) => Promise<ProjectTreeNode>
  rename: (relPath: string, newName: string) => Promise<ProjectTreeNode>
  delete: (relPath: string) => Promise<void>
  move: (sourceRelPath: string, targetFolderRelPath: string) => Promise<ProjectTreeNode>
}

export interface ExtensionRpcApi {
  call: <T = unknown>(method: string, params?: unknown) => Promise<T>
  onEvent: (handler: (event: PiframeExtensionEvent) => void) => () => void
}

export interface ExtensionSettingsApi {
  getAll: (
    scope?: ExtensionSettingsReadScope,
    target?: ExtensionSettingsTarget
  ) => Promise<Record<string, unknown>>
  get: <T = unknown>(
    key: string,
    scope?: ExtensionSettingsReadScope,
    target?: ExtensionSettingsTarget
  ) => Promise<T | undefined>
  set: (
    key: string,
    value: unknown,
    scope?: ExtensionSettingsScope,
    target?: ExtensionSettingsTarget
  ) => Promise<void>
  delete: (
    key: string,
    scope?: ExtensionSettingsScope,
    target?: ExtensionSettingsTarget
  ) => Promise<void>
  reset: (scope?: ExtensionSettingsScope, target?: ExtensionSettingsTarget) => Promise<void>
  getSecretStatus: (
    key: string,
    envVar?: string,
    target?: ExtensionSettingsTarget
  ) => Promise<ExtensionSecretStatus>
  listSecrets: (target?: ExtensionSettingsTarget) => Promise<ExtensionSecretStatus[]>
  setSecret: (
    key: string,
    value: string,
    target?: ExtensionSettingsTarget
  ) => Promise<ExtensionSecretStatus>
  deleteSecret: (key: string, target?: ExtensionSettingsTarget) => Promise<void>
  onChange: (handler: (event: PiframeExtensionSettingsChangedEvent) => void) => () => void
}

export interface FileHandlerHeaderMenuItem {
  id: string
  label: string
  icon?: IconName
  hint?: string
  checked?: boolean
  checkType?: 'checkbox' | 'radio'
  hideCheck?: boolean
  closeOnSelect?: boolean
  disabled?: boolean
  danger?: boolean
  separatorBefore?: boolean
  className?: string
  onSelect: () => void
}

export interface FileHandlerHeaderApi {
  /** Live DOM container mounted immediately to the left of the three-dot menu for extension controls. */
  readonly actionsEl: HTMLDivElement
  /** Set or clear the monospace badge next to the file name (e.g. 'PDF', 'SVG', 'DOCX', 'TS'). */
  setBadge: (label: string | null) => void
  /** Set or clear the status indicator next to the actions cluster (e.g. 'Saving…', 'Not saved'). */
  setStatus: (text: string | null, tone?: 'muted' | 'dirty' | 'err') => void
  /** Register extension-specific items for the core three-dot menu (array or lazy getter). */
  setMenuItems: (
    items: FileHandlerHeaderMenuItem[] | (() => FileHandlerHeaderMenuItem[])
  ) => void
}

export interface FileHandlerContext {
  readonly kind: 'fileHandler'
  readonly extensionId: string
  readonly projectPath: string
  readonly filePath: string
  /** True when the host just created this file and wants the handler to focus at the start for immediate typing. */
  readonly autoFocus?: boolean
  readonly externalChangeVersion: number
  readonly theme: ThemeState
  readonly textScale: number
  readonly files: ExtensionFilesApi
  readonly rpc: ExtensionRpcApi
  readonly settings: ExtensionSettingsApi
  readonly header: FileHandlerHeaderApi
  readonly chat: {
    askAbout: (quote: ChatQuote) => void
  }
  readonly onExternalChange: (handler: () => void) => () => void
  readonly onProjectChange?: (handler: (event: ProjectWatchEvent) => void) => () => void
  readonly onThemeChange: (handler: (theme: ThemeState) => void) => () => void
  readonly onTextScaleChange: (handler: (scale: number) => void) => () => void
  readonly onUpdateTextScale: (scale: number) => void
  readonly onRevealInFinder: () => void
  readonly onOpenSettings: (tab?: SettingsTabId) => void
}

export interface ExtensionServicesApi {
  has: (name: string) => Promise<boolean>
  list: () => Promise<string[]>
  call: <T = unknown>(name: string, method: string, params?: unknown) => Promise<T>
  onChanged: (cb: (services: string[]) => void) => () => void
}

export interface ExtensionFileLayerApi {
  getStatus: () => Promise<ProjectFileLayerStatus>
  onStatusChanged: (cb: (status: ProjectFileLayerStatus) => void) => () => void
  requestAuth: (opts?: { mode?: 'unlock' | 'setup'; reason?: string }) => Promise<boolean>
  lock: () => Promise<void>
}

export interface WorkspaceExtensionContext {
  readonly kind: 'workspace'
  readonly extensionId: string
  readonly workspaceId: string
  readonly projectPath: string
  readonly theme: ThemeState
  readonly textScale: number
  readonly project: {
    getTree: () => Promise<ProjectTreeNode[]>
    watch: (handler: (event: ProjectWatchEvent) => void) => () => void
  }
  readonly files: ExtensionFilesApi
  readonly rpc: ExtensionRpcApi
  readonly settings: ExtensionSettingsApi
  readonly services: ExtensionServicesApi
  readonly fileLayer: ExtensionFileLayerApi
  readonly navigation: ExtensionNavigationApi
  readonly chat: {
    askAbout: (quote: ChatQuote) => void
    openChat: () => void
  }
  readonly onThemeChange: (handler: (theme: ThemeState) => void) => () => void
  readonly onTextScaleChange: (handler: (scale: number) => void) => () => void
  readonly onUpdateTextScale: (scale: number) => void
  readonly onRevealInFinder: (relPath: string) => void
  readonly onOpenExternal: (url: string) => Promise<void>
  readonly onSelectFile: (relPath: string) => void
  readonly onOpenWorkspace: (extensionId: string, workspaceId: string) => void
  readonly onOpenSettings: (tab?: SettingsTabId) => void
}

export interface ChatBlockContext {
  readonly kind: 'chatBlock'
  readonly extensionId: string
  readonly mode: 'pending' | 'tool' | 'custom'
  readonly sessionId: string | null
  readonly toolCallId?: string
  readonly toolName?: string
  readonly args?: Record<string, unknown>
  readonly details?: unknown
  readonly status?: 'running' | 'done' | 'error' | 'blocked'
  readonly customType?: string
  readonly customData?: unknown
  readonly text?: string
  readonly request?: PendingChatBlockRequest
  readonly theme?: ThemeState
  readonly rpc: ExtensionRpcApi
  readonly settings: ExtensionSettingsApi
  readonly respond?: (value: unknown) => Promise<boolean>
  readonly cancel?: () => Promise<boolean>
}

export interface SettingsTabExtensionContext {
  readonly kind: 'settingsTab'
  readonly extensionId: string
  readonly tabId: string
  readonly tabKey: `ext:${string}:${string}`
  readonly projectPath: string | null
  readonly projectTrusted: boolean
  readonly theme: ThemeState
  readonly rpc: ExtensionRpcApi
  readonly settings: ExtensionSettingsApi
  readonly onThemeChange: (handler: (theme: ThemeState) => void) => () => void
  readonly onOpenSettings: (tab?: SettingsTabId) => void
  readonly onClose: () => void
}

export interface TitleBarItemExtensionContext {
  readonly kind: 'titleBarItem'
  readonly extensionId: string
  readonly itemId: string
  readonly windowId: number
  readonly isMainWindow: boolean
  readonly projectPath: string
  readonly theme: ThemeState
  readonly rpc: ExtensionRpcApi
  readonly settings: ExtensionSettingsApi
  readonly services: ExtensionServicesApi
  readonly onThemeChange: (handler: (theme: ThemeState) => void) => () => void
  readonly onOpenWorkspace: (extensionId: string, workspaceId: string) => void
  readonly onOpenSettings: (tab?: SettingsTabId) => void
  readonly onOpenExternal: (url: string) => Promise<void>
}

export interface FileLayerPromptContext {
  readonly kind: 'fileLayerPrompt'
  readonly extensionId: string
  readonly mode: 'unlock' | 'setup'
  readonly projectPath: string
  readonly targetPath?: string | null
  readonly reason?: string
  readonly theme: ThemeState
  readonly rpc: ExtensionRpcApi
  readonly onComplete: () => void
  readonly onCancel?: () => void
}

export type ExtensionModuleLoader = (entryUrl: string) => Promise<ExtensionModuleExports>

const defaultModuleLoader: ExtensionModuleLoader = async (entryUrl: string) => {
  return (await import(/* @vite-ignore */ entryUrl)) as ExtensionModuleExports
}

class ExtensionErrorBoundary extends Component<
  { label: string; compact?: boolean; children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error rendered inline via state.
  }

  render(): ReactNode {
    if (this.state.error) {
      if (this.props.compact) {
        return (
          <span
            className="extension-mount-error-compact"
            role="alert"
            title={`Extension error (${this.props.label}): ${this.state.error.message}`}
          >
            !
          </span>
        )
      }
      return (
        <div className="extension-mount-error" role="alert">
          <strong>Extension error ({this.props.label})</strong>
          <p>{this.state.error.message}</p>
        </div>
      )
    }
    return this.props.children
  }
}

export interface ExtensionMountProps<TContext> {
  entryUrl: string
  label: string
  context: TContext
  className?: string
  /** Compact inline mode (e.g. title bar): omits loading placeholder and collapses errors to an alert badge. */
  compact?: boolean
  /** Optional key parts that force remounting when identity changes (e.g. filePath or requestId). */
  mountKey?: string
  /** Test seam for injecting a module loader in JSDOM/Vitest. */
  moduleLoader?: ExtensionModuleLoader
  /** Optional callback invoked when the extension module fails to load or mount. */
  onLoadError?: (message: string) => void
}

function ExtensionMountInner<TContext>({
  entryUrl,
  label,
  context,
  className,
  compact = false,
  mountKey,
  moduleLoader = defaultModuleLoader,
  onLoadError
}: ExtensionMountProps<TContext>): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  const contextRef = useRef<TContext>(context)
  contextRef.current = context
  const onLoadErrorRef = useRef(onLoadError)
  onLoadErrorRef.current = onLoadError

  const [loadError, setLoadError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const container = hostRef.current
    if (!container) return

    let disposed = false
    let cleanup: ExtensionCleanup = undefined

    setLoadError(null)
    setLoading(true)
    container.innerHTML = ''

    void (async () => {
      try {
        const mod = await moduleLoader(entryUrl)
        if (disposed) return
        const mountFn =
          typeof mod.default === 'function'
            ? mod.default
            : typeof mod.mount === 'function'
              ? mod.mount
              : null
        if (!mountFn) {
          throw new Error(
            `Extension module '${entryUrl}' must export a default or named 'mount(container, ctx)' function.`
          )
        }
        cleanup = await mountFn(container, contextRef.current)
        if (disposed && typeof cleanup === 'function') {
          await cleanup()
          cleanup = undefined
        }
      } catch (err) {
        if (!disposed) {
          const message = err instanceof Error ? err.message : String(err)
          setLoadError(message)
          onLoadErrorRef.current?.(message)
        }
      } finally {
        if (!disposed) {
          setLoading(false)
        }
      }
    })()

    return () => {
      disposed = true
      if (typeof cleanup === 'function') {
        try {
          void cleanup()
        } catch {
          // Best-effort cleanup.
        }
      }
      container.innerHTML = ''
    }
  }, [entryUrl, mountKey, moduleLoader])

  return (
    <div className={`extension-mount-host ${className ?? ''}`.trim()}>
      {!compact && loading && !loadError && (
        <div className="extension-mount-loading meta">Loading {label}…</div>
      )}
      {loadError &&
        (compact ? (
          <span
            className="extension-mount-error-compact"
            role="alert"
            title={`Failed to load extension (${label}): ${loadError}`}
          >
            !
          </span>
        ) : (
          <div className="extension-mount-error" role="alert">
            <strong>Failed to load extension ({label})</strong>
            <p>{loadError}</p>
          </div>
        ))}
      <div
        ref={hostRef}
        className="extension-mount-canvas"
        style={{ display: loadError ? 'none' : undefined }}
      />
    </div>
  )
}

export function createExtensionFilesApi(defaultWriteContext?: FileWriteContext): ExtensionFilesApi {
  return {
    stat: (relPath) => window.piframe.files.stat(relPath),
    readText: (relPath) => window.piframe.files.readText(relPath),
    readBytes: (relPath) => window.piframe.files.readBytes(relPath),
    writeText: (relPath, content, expectedHash) =>
      defaultWriteContext
        ? window.piframe.files.writeText(relPath, content, expectedHash, defaultWriteContext)
        : window.piframe.files.writeText(relPath, content, expectedHash),
    writeBytes: (relPath, bytes, expectedHash) =>
      defaultWriteContext
        ? window.piframe.files.writeBytes(relPath, bytes, expectedHash, defaultWriteContext)
        : window.piframe.files.writeBytes(relPath, bytes, expectedHash),
    getAssetUrl: (relPath) => window.piframe.files.getAssetUrl(relPath),
    createFile: (parentRelPath, name, initialContent) =>
      window.piframe.files.createFile(parentRelPath, name, initialContent),
    createFolder: (parentRelPath, name) => window.piframe.files.createFolder(parentRelPath, name),
    rename: (relPath, newName) => window.piframe.files.rename(relPath, newName),
    delete: (relPath) => window.piframe.files.delete(relPath),
    move: (sourceRelPath, targetFolderRelPath) =>
      window.piframe.files.move(sourceRelPath, targetFolderRelPath)
  }
}

export function createExtensionRpcApi(extensionId: string): ExtensionRpcApi {
  return {
    call: <T = unknown>(method: string, params?: unknown) =>
      window.piframe.extensions.callBackend(extensionId, method, params) as Promise<T>,
    onEvent: (handler) =>
      window.piframe.extensions.onEvent((event) => {
        if (event.extensionId === extensionId) {
          handler(event)
        }
      })
  }
}

export function createExtensionServicesApi(): ExtensionServicesApi {
  return {
    has: async (name) => {
      const list = (await window.piframe?.extensions?.listServices?.()) ?? []
      return list.includes(name)
    },
    list: async () => (await window.piframe?.extensions?.listServices?.()) ?? [],
    call: <T = unknown>(name: string, method: string, params?: unknown) => {
      const fn = window.piframe?.extensions?.callService
      if (!fn) {
        return Promise.reject(new Error('Extension service bus is unavailable.'))
      }
      return fn(name, method, params) as Promise<T>
    },
    onChanged: (cb) => {
      const fn = window.piframe?.extensions?.onServicesChanged
      return fn ? fn(cb) : () => {}
    }
  }
}

export function createExtensionSettingsApi(extensionId: string): ExtensionSettingsApi {
  const api = () => window.piframe?.extensions?.settings
  return {
    getAll: async (scope, target) =>
      (await (target !== undefined
        ? api()?.getAll(extensionId, scope, target)
        : api()?.getAll(extensionId, scope))) ?? {},
    get: async <T = unknown>(
      key: string,
      scope?: ExtensionSettingsReadScope,
      target?: ExtensionSettingsTarget
    ) =>
      (await (target !== undefined
        ? api()?.get(extensionId, key, scope, target)
        : api()?.get(extensionId, key, scope))) as T | undefined,
    set: async (key, value, scope, target) => {
      if (target !== undefined) {
        await api()?.set(extensionId, key, value, scope, target)
      } else {
        await api()?.set(extensionId, key, value, scope)
      }
    },
    delete: async (key, scope, target) => {
      if (target !== undefined) {
        await api()?.delete(extensionId, key, scope, target)
      } else {
        await api()?.delete(extensionId, key, scope)
      }
    },
    reset: async (scope, target) => {
      if (target !== undefined) {
        await api()?.reset(extensionId, scope, target)
      } else {
        await api()?.reset(extensionId, scope)
      }
    },
    getSecretStatus: async (key, envVar, target) =>
      (await (target !== undefined
        ? api()?.getSecretStatus(extensionId, key, envVar, target)
        : api()?.getSecretStatus(extensionId, key, envVar))) ?? {
        key,
        configured: false,
        source: 'none'
      },
    listSecrets: async (target) =>
      (await (target !== undefined
        ? api()?.listSecrets(extensionId, target)
        : api()?.listSecrets(extensionId))) ?? [],
    setSecret: async (key, value, target) => {
      const targetApi = api()
      if (!targetApi) {
        throw new Error('Extension settings API is unavailable.')
      }
      return target !== undefined
        ? await targetApi.setSecret(extensionId, key, value, target)
        : await targetApi.setSecret(extensionId, key, value)
    },
    deleteSecret: async (key, target) => {
      if (target !== undefined) {
        await api()?.deleteSecret(extensionId, key, target)
      } else {
        await api()?.deleteSecret(extensionId, key)
      }
    },
    onChange: (handler) => {
      const target = api()
      if (!target) return () => {}
      return target.onChange((event) => {
        if (event.extensionId === extensionId) {
          handler(event)
        }
      })
    }
  }
}

export function ExtensionMount<TContext>(props: ExtensionMountProps<TContext>): JSX.Element {
  return (
    <ExtensionErrorBoundary label={props.label} compact={props.compact}>
      <ExtensionMountInner {...props} />
    </ExtensionErrorBoundary>
  )
}
