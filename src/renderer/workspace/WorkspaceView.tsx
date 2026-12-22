/**
 * Minimal WorkspaceView — delegates opening files strictly to installed Pi+piframe
 * extension `fileHandlers`. With zero built-in file viewers, unsupported formats
 * show a clear empty state with a shortcut to Settings -> Extensions.
 */

import { useEffect, useMemo, useRef } from 'react'
import type { JSX } from 'react'
import type {
  ChatQuote,
  PiframeFileHandlerContribution,
  SettingsTabId,
  ThemeState
} from '@shared/types'
import ActionButton, { Icon } from '../components/ActionButton'
import {
  createExtensionFilesApi,
  createExtensionRpcApi,
  createExtensionSettingsApi,
  ExtensionMount,
  type ExtensionModuleLoader,
  type FileHandlerContext,
  type FileLayerPromptContext
} from '../extensions/ExtensionHost'
import './workspace.css'

export interface WorkspaceViewProps {
  vaultPath: string
  activeFilePath: string | null
  activeNodeLocked?: boolean
  fileLayerPrompt?: {
    extensionId: string
    label: string
    entryUrl: string
  } | null
  onFileLayerUnlocked?: () => void
  themeState: ThemeState
  textScale?: number
  fileHandler: PiframeFileHandlerContribution | null
  extensionsLoading?: boolean
  externalChangeVersion: number
  onAskAbout: (quote: ChatQuote) => void
  onUpdateTextScale?: (scale: number) => void
  onRevealInFinder: (relPath: string) => void
  onOpenSettings: (tab?: SettingsTabId) => void
  /** Test seam for injecting a module loader in JSDOM/Vitest. */
  moduleLoader?: ExtensionModuleLoader
}

function fileDisplayName(relPath: string): string {
  const idx = relPath.lastIndexOf('/')
  return idx >= 0 ? relPath.slice(idx + 1) : relPath
}

function fileExtensionLabel(relPath: string): string | null {
  const name = fileDisplayName(relPath)
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return null
  return name.slice(dot).toLowerCase()
}

const NOOP_UPDATE_SCALE = (): void => {}

export function WorkspaceView({
  vaultPath,
  activeFilePath,
  activeNodeLocked = false,
  fileLayerPrompt = null,
  onFileLayerUnlocked,
  themeState,
  textScale = 1,
  fileHandler,
  extensionsLoading = false,
  externalChangeVersion,
  onAskAbout,
  onUpdateTextScale = NOOP_UPDATE_SCALE,
  onRevealInFinder,
  onOpenSettings,
  moduleLoader
}: WorkspaceViewProps): JSX.Element {
  const filesApi = useMemo(
    () =>
      createExtensionFilesApi(activeFilePath ? { sourceFilePath: activeFilePath } : undefined),
    [activeFilePath]
  )

  const externalChangeListeners = useRef(new Set<() => void>())
  const themeListeners = useRef(new Set<(theme: ThemeState) => void>())
  const textScaleListeners = useRef(new Set<(scale: number) => void>())

  const prevExternalVersion = useRef(externalChangeVersion)
  useEffect(() => {
    if (externalChangeVersion === prevExternalVersion.current) return
    prevExternalVersion.current = externalChangeVersion
    for (const listener of externalChangeListeners.current) {
      try {
        listener()
      } catch {
        // Isolate extension listener failures.
      }
    }
  }, [externalChangeVersion])

  const prevTheme = useRef(themeState)
  useEffect(() => {
    if (
      prevTheme.current.theme === themeState.theme &&
      prevTheme.current.effectiveAppearance === themeState.effectiveAppearance &&
      prevTheme.current.reducedTransparency === themeState.reducedTransparency
    ) {
      return
    }
    prevTheme.current = themeState
    for (const listener of themeListeners.current) {
      try {
        listener(themeState)
      } catch {
        // Isolate extension listener failures.
      }
    }
  }, [themeState])

  const prevTextScale = useRef(textScale)
  useEffect(() => {
    if (prevTextScale.current === textScale) return
    prevTextScale.current = textScale
    for (const listener of textScaleListeners.current) {
      try {
        listener(textScale)
      } catch {
        // Isolate extension listener failures.
      }
    }
  }, [textScale])

  const handlerContext = useMemo<FileHandlerContext | null>(() => {
    if (!activeFilePath || !fileHandler) return null
    return {
      kind: 'fileHandler',
      extensionId: fileHandler.extensionId,
      vaultPath,
      filePath: activeFilePath,
      externalChangeVersion,
      theme: themeState,
      textScale,
      files: filesApi,
      rpc: createExtensionRpcApi(fileHandler.extensionId),
      settings: createExtensionSettingsApi(fileHandler.extensionId),
      chat: {
        askAbout: onAskAbout
      },
      onExternalChange: (handler) => {
        externalChangeListeners.current.add(handler)
        return () => {
          externalChangeListeners.current.delete(handler)
        }
      },
      onThemeChange: (handler) => {
        themeListeners.current.add(handler)
        return () => {
          themeListeners.current.delete(handler)
        }
      },
      onTextScaleChange: (handler) => {
        textScaleListeners.current.add(handler)
        return () => {
          textScaleListeners.current.delete(handler)
        }
      },
      onUpdateTextScale,
      onRevealInFinder: () => onRevealInFinder(activeFilePath),
      onOpenSettings
    }
  }, [
    activeFilePath,
    fileHandler,
    vaultPath,
    externalChangeVersion,
    themeState,
    textScale,
    filesApi,
    onAskAbout,
    onUpdateTextScale,
    onRevealInFinder,
    onOpenSettings
  ])

  const lockPromptContext = useMemo<FileLayerPromptContext | null>(() => {
    if (!activeFilePath || !activeNodeLocked || !fileLayerPrompt) return null
    return {
      kind: 'fileLayerPrompt',
      extensionId: fileLayerPrompt.extensionId,
      mode: 'unlock',
      vaultPath,
      targetPath: activeFilePath,
      theme: themeState,
      rpc: createExtensionRpcApi(fileLayerPrompt.extensionId),
      onComplete: () => {
        onFileLayerUnlocked?.()
      }
    }
  }, [activeFilePath, activeNodeLocked, fileLayerPrompt, vaultPath, themeState, onFileLayerUnlocked])

  if (!activeFilePath) {
    return (
      <main className="workspace-pane workspace-empty-state" aria-label="Workspace">
        <div className="workspace-empty-card">
          <Icon name="folderOpen" className="workspace-empty-icon" />
          <h2>No file selected</h2>
          <p className="meta">
            Select a file in the sidebar, install an extension to view files, or chat with pi.
          </p>
        </div>
      </main>
    )
  }

  if (activeNodeLocked) {
    if (fileLayerPrompt && lockPromptContext) {
      return (
        <main className="workspace-pane workspace-locked-state" aria-label="Workspace">
          <ExtensionMount
            entryUrl={fileLayerPrompt.entryUrl}
            label={fileLayerPrompt.label}
            context={lockPromptContext}
            mountKey={`lock:${fileLayerPrompt.extensionId}:${vaultPath}:${activeFilePath}`}
            className="file-layer-prompt-workspace"
            moduleLoader={moduleLoader}
          />
        </main>
      )
    }
    return (
      <main className="workspace-pane workspace-empty-state" aria-label="Workspace">
        <div className="workspace-empty-card">
          <Icon name="lock" className="workspace-empty-icon" />
          <h2>File locked</h2>
          <p className="meta">
            Unlock to view <code>{fileDisplayName(activeFilePath)}</code>.
          </p>
        </div>
      </main>
    )
  }

  if (!fileHandler || !handlerContext) {
    if (extensionsLoading) {
      return <main className="workspace-pane" aria-label="Workspace" />
    }
    const extLabel = fileExtensionLabel(activeFilePath)
    return (
      <main className="workspace-pane workspace-unsupported-state" aria-label="Workspace">
        <div className="workspace-empty-card">
          <Icon name="file" className="workspace-empty-icon" />
          <h2>This file format can&apos;t be opened</h2>
          <p className="meta">
            <code>{fileDisplayName(activeFilePath)}</code>
            {extLabel ? (
              <>
                {' '}
                (<code>{extLabel}</code>)
              </>
            ) : null}{' '}
            has no installed extension registered to open it.
          </p>
          <div className="workspace-empty-actions">
            <ActionButton icon="puzzle" onClick={() => onOpenSettings('extensions')}>
              Manage Extensions
            </ActionButton>
            <ActionButton
              icon="folderOpen"
              className="secondary"
              onClick={() => onRevealInFinder(activeFilePath)}
            >
              Reveal in Finder
            </ActionButton>
          </div>
        </div>
      </main>
    )
  }

  return (
    <main className="workspace-pane workspace-extension-pane" aria-label="Workspace">
      <ExtensionMount
        entryUrl={fileHandler.entryUrl}
        label={fileHandler.label}
        context={handlerContext}
        mountKey={`${fileHandler.extensionId}:${fileHandler.id}:${activeFilePath}`}
        className="workspace-extension-mount"
        moduleLoader={moduleLoader}
      />
    </main>
  )
}
