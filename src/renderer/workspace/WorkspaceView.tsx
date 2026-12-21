/**
 * Minimal WorkspaceView — delegates opening files strictly to installed Pi+piframe
 * extension `fileHandlers`. With zero built-in file viewers, unsupported formats
 * show a clear empty state with a shortcut to Settings -> Extensions.
 */

import { useMemo } from 'react'
import type { JSX } from 'react'
import type {
  ChatQuote,
  PiframeFileHandlerContribution,
  ThemeState
} from '@shared/types'
import ActionButton, { Icon } from '../components/ActionButton'
import {
  createExtensionFilesApi,
  createExtensionRpcApi,
  ExtensionMount,
  type ExtensionModuleLoader,
  type FileHandlerContext
} from '../extensions/ExtensionHost'
import './workspace.css'

export interface WorkspaceViewProps {
  vaultPath: string
  activeFilePath: string | null
  themeState: ThemeState
  fileHandler: PiframeFileHandlerContribution | null
  externalChangeVersion: number
  onAskAbout: (quote: ChatQuote) => void
  onRevealInFinder: (relPath: string) => void
  onOpenSettings: (tab?: 'providers' | 'extensions' | 'appearance' | 'about') => void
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

export function WorkspaceView({
  vaultPath,
  activeFilePath,
  themeState,
  fileHandler,
  externalChangeVersion,
  onAskAbout,
  onRevealInFinder,
  onOpenSettings,
  moduleLoader
}: WorkspaceViewProps): JSX.Element {
  const filesApi = useMemo(() => createExtensionFilesApi(), [])

  const handlerContext = useMemo<FileHandlerContext | null>(() => {
    if (!activeFilePath || !fileHandler) return null
    return {
      kind: 'fileHandler',
      extensionId: fileHandler.extensionId,
      vaultPath,
      filePath: activeFilePath,
      externalChangeVersion,
      theme: themeState,
      files: filesApi,
      rpc: createExtensionRpcApi(fileHandler.extensionId),
      chat: {
        askAbout: onAskAbout
      },
      onOpenSettings
    }
  }, [
    activeFilePath,
    fileHandler,
    vaultPath,
    externalChangeVersion,
    themeState,
    filesApi,
    onAskAbout,
    onOpenSettings
  ])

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

  if (!fileHandler || !handlerContext) {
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
        mountKey={`${fileHandler.extensionId}:${fileHandler.id}:${activeFilePath}:${externalChangeVersion}`}
        className="workspace-extension-mount"
        moduleLoader={moduleLoader}
      />
    </main>
  )
}
