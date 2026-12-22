/**
 * Direct-ESM extension UI mount host (`<ExtensionMount />`) and typed context
 * contracts passed to extension renderer modules loaded via `piframe-ext://`.
 */

import { Component, useEffect, useRef, useState } from 'react'
import type { ErrorInfo, JSX, ReactNode } from 'react'
import type {
  ChatQuote,
  FileBinaryWriteResult,
  FileBytesResult,
  FileStatResult,
  FileTextResult,
  FileWriteResult,
  PendingChatBlockRequest,
  PiframeExtensionEvent,
  ThemeState,
  VaultTreeNode,
  VaultWatchEvent
} from '@shared/types'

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
  ) => Promise<VaultTreeNode>
  createFolder: (parentRelPath: string, name: string) => Promise<VaultTreeNode>
  rename: (relPath: string, newName: string) => Promise<VaultTreeNode>
  delete: (relPath: string) => Promise<void>
  move: (sourceRelPath: string, targetFolderRelPath: string) => Promise<VaultTreeNode>
}

export interface ExtensionRpcApi {
  call: <T = unknown>(method: string, params?: unknown) => Promise<T>
  onEvent: (handler: (event: PiframeExtensionEvent) => void) => () => void
}

export interface FileHandlerContext {
  readonly kind: 'fileHandler'
  readonly extensionId: string
  readonly vaultPath: string
  readonly filePath: string
  readonly externalChangeVersion: number
  readonly theme: ThemeState
  readonly textScale: number
  readonly files: ExtensionFilesApi
  readonly rpc: ExtensionRpcApi
  readonly chat: {
    askAbout: (quote: ChatQuote) => void
  }
  readonly onExternalChange: (handler: () => void) => () => void
  readonly onThemeChange: (handler: (theme: ThemeState) => void) => () => void
  readonly onTextScaleChange: (handler: (scale: number) => void) => () => void
  readonly onUpdateTextScale: (scale: number) => void
  readonly onRevealInFinder: () => void
  readonly onOpenSettings: (tab?: 'providers' | 'extensions' | 'appearance' | 'about') => void
}

export interface WorkspaceExtensionContext {
  readonly kind: 'workspace'
  readonly extensionId: string
  readonly workspaceId: string
  readonly vaultPath: string
  readonly theme: ThemeState
  readonly vault: {
    getTree: () => Promise<VaultTreeNode[]>
    watch: (handler: (event: VaultWatchEvent) => void) => () => void
  }
  readonly files: ExtensionFilesApi
  readonly rpc: ExtensionRpcApi
  readonly chat: {
    askAbout: (quote: ChatQuote) => void
    openChat: () => void
  }
  readonly onSelectFile: (relPath: string) => void
  readonly onOpenSettings: (tab?: 'providers' | 'extensions' | 'appearance' | 'about') => void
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
  readonly respond?: (value: unknown) => Promise<boolean>
  readonly cancel?: () => Promise<boolean>
}

export type ExtensionModuleLoader = (entryUrl: string) => Promise<ExtensionModuleExports>

const defaultModuleLoader: ExtensionModuleLoader = async (entryUrl: string) => {
  return (await import(/* @vite-ignore */ entryUrl)) as ExtensionModuleExports
}

class ExtensionErrorBoundary extends Component<
  { label: string; children: ReactNode },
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
  /** Optional key parts that force remounting when identity changes (e.g. filePath or requestId). */
  mountKey?: string
  /** Test seam for injecting a module loader in JSDOM/Vitest. */
  moduleLoader?: ExtensionModuleLoader
}

function ExtensionMountInner<TContext>({
  entryUrl,
  label,
  context,
  className,
  mountKey,
  moduleLoader = defaultModuleLoader
}: ExtensionMountProps<TContext>): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  const contextRef = useRef<TContext>(context)
  contextRef.current = context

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
          setLoadError(err instanceof Error ? err.message : String(err))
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
      {loading && !loadError && (
        <div className="extension-mount-loading meta">Loading {label}…</div>
      )}
      {loadError && (
        <div className="extension-mount-error" role="alert">
          <strong>Failed to load extension ({label})</strong>
          <p>{loadError}</p>
        </div>
      )}
      <div
        ref={hostRef}
        className="extension-mount-canvas"
        style={{ display: loadError ? 'none' : undefined }}
      />
    </div>
  )
}

export function createExtensionFilesApi(): ExtensionFilesApi {
  return {
    stat: (relPath) => window.piframe.files.stat(relPath),
    readText: (relPath) => window.piframe.files.readText(relPath),
    readBytes: (relPath) => window.piframe.files.readBytes(relPath),
    writeText: (relPath, content, expectedHash) =>
      window.piframe.files.writeText(relPath, content, expectedHash),
    writeBytes: (relPath, bytes, expectedHash) =>
      window.piframe.files.writeBytes(relPath, bytes, expectedHash),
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

export function ExtensionMount<TContext>(props: ExtensionMountProps<TContext>): JSX.Element {
  return (
    <ExtensionErrorBoundary label={props.label}>
      <ExtensionMountInner {...props} />
    </ExtensionErrorBoundary>
  )
}
