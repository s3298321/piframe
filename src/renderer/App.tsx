import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, JSX } from 'react'
import type {
  ChatQuote,
  ThemeId,
  ThemeState,
  VaultInfo,
  VaultSettings,
  VaultState,
  VaultTreeNode
} from '@shared/types'
import { applyThemeVariables } from '../core'
import ActionButton, { Icon } from './components/ActionButton'
import ConfirmDialog, { type ConfirmRequest } from './components/ConfirmDialog'
import LeftRibbon from './components/LeftRibbon'
import PiframeLogo from './components/PiframeLogo'
import TitleBar from './components/TitleBar'
import {
  createExtensionFilesApi,
  createExtensionRpcApi,
  ExtensionMount,
  type WorkspaceExtensionContext
} from './extensions/ExtensionHost'
import { useExtensions } from './extensions/useExtensions'
import SettingsModal, { type SettingsTab } from './settings/SettingsModal'
import FileTreeSidebar from './sidebar/FileTreeSidebar'
import SideChatPanel from './sidechat/SideChatPanel'
import { usePiChat } from './sidechat/usePiChat'
import { WorkspaceView } from './workspace/WorkspaceView'

function applyDocumentTheme(state: ThemeState): void {
  const root = document.documentElement
  root.dataset['theme'] = state.theme
  root.dataset['appearance'] = state.effectiveAppearance
  root.dataset['reducedTransparency'] = String(state.reducedTransparency)
  applyThemeVariables(state.theme, state.effectiveAppearance, state.reducedTransparency)
}

function findNode(nodes: VaultTreeNode[], relPath: string): VaultTreeNode | null {
  for (const node of nodes) {
    if (node.path === relPath) return node
    if (node.kind === 'folder' && node.children) {
      const hit = findNode(node.children, relPath)
      if (hit) return hit
    }
  }
  return null
}

function firstFileInTree(nodes: VaultTreeNode[]): string | null {
  for (const node of nodes) {
    if (node.kind === 'file') return node.path
  }
  for (const node of nodes) {
    if (node.kind === 'folder' && node.children) {
      const hit = firstFileInTree(node.children)
      if (hit) return hit
    }
  }
  return null
}

function fileBasename(relPath: string | null): string | null {
  if (!relPath) return null
  const idx = relPath.lastIndexOf('/')
  return idx >= 0 ? relPath.slice(idx + 1) : relPath
}

export function App(): JSX.Element {
  const [vaultState, setVaultState] = useState<VaultState | null>(null)
  const [recentVaults, setRecentVaults] = useState<VaultInfo[]>([])
  const [themeState, setThemeState] = useState<ThemeState>({
    theme: 'bond',
    effectiveAppearance: 'dark',
    reducedTransparency: false
  })
  const [booting, setBooting] = useState(true)
  const [bootError, setBootError] = useState<string | null>(null)
  const [settingsModal, setSettingsModal] = useState<{ open: boolean; tab: SettingsTab }>({
    open: false,
    tab: 'providers'
  })

  const refreshRecent = useCallback(async (): Promise<void> => {
    try {
      setRecentVaults(await window.piframe.vault.getRecent())
    } catch {
      // Non-fatal.
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [theme, state, recent] = await Promise.all([
          window.piframe.app.getTheme(),
          window.piframe.vault.getState(),
          window.piframe.vault.getRecent()
        ])
        if (cancelled) return
        setThemeState(theme)
        applyDocumentTheme(theme)
        setVaultState(state)
        setRecentVaults(recent)
      } catch (err) {
        if (!cancelled) setBootError((err as Error).message)
      } finally {
        if (!cancelled) setBooting(false)
      }
    })()

    const offTheme = window.piframe.app.onThemeChanged((next) => {
      setThemeState(next)
      applyDocumentTheme(next)
    })
    return () => {
      cancelled = true
      offTheme()
    }
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key === ',' && vaultState !== null) {
        event.preventDefault()
        setSettingsModal((current) => ({ open: !current.open, tab: current.tab }))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [vaultState])

  const openVault = useCallback(
    async (vaultPath: string): Promise<void> => {
      setBootError(null)
      try {
        const opened = await window.piframe.vault.open(vaultPath)
        setVaultState(opened)
        await refreshRecent()
      } catch (err) {
        setBootError((err as Error).message)
      }
    },
    [refreshRecent]
  )

  const pickVault = useCallback(async (): Promise<void> => {
    const picked = await window.piframe.vault.pickFolder()
    if (picked) await openVault(picked)
  }, [openVault])

  const removeRecentVault = useCallback(async (vaultPath: string): Promise<void> => {
    try {
      const updated = await window.piframe.vault.removeRecent(vaultPath)
      setRecentVaults(updated)
    } catch {
      // Non-fatal.
    }
  }, [])

  const handleThemeChange = useCallback(
    async (theme: ThemeId): Promise<void> => {
      const next = await window.piframe.app.setTheme(theme)
      setThemeState(next)
      applyDocumentTheme(next)
      setVaultState((current) =>
        current ? { ...current, settings: { ...current.settings, theme } } : current
      )
      if (vaultState) {
        await window.piframe.vault.updateSettings({ theme }).catch(() => undefined)
      }
    },
    [vaultState]
  )

  if (booting) {
    return (
      <div className="app welcome-window">
        <div className="welcome-dragbar" />
        <main className="welcome-screen welcome-loading">
          <div className="meta">Loading workspace…</div>
        </main>
      </div>
    )
  }

  if (!vaultState) {
    return (
      <div className="app welcome-window">
        <div className="welcome-dragbar" />
        <main className="welcome-screen">
          <div className="welcome-content">
            <div className="welcome-brand">
              <PiframeLogo size={28} decorative />
              <h1>piframe</h1>
            </div>
            {bootError && (
              <div
                className="sidechat-error"
                role="alert"
                style={{ marginTop: 0, marginBottom: '0.9rem' }}
              >
                {bootError}
              </div>
            )}
            <ActionButton
              icon="folderOpen"
              className="welcome-primary"
              onClick={() => void pickVault()}
            >
              Open Vault Folder
            </ActionButton>
            {recentVaults.length > 0 && (
              <div className="welcome-recent">
                <h2>Recent vaults</h2>
                <div className="welcome-recent-list">
                  {recentVaults.map((entry) => (
                    <div key={entry.path} className="welcome-recent-item">
                      <button
                        type="button"
                        className="welcome-recent-row"
                        onClick={() => void openVault(entry.path)}
                      >
                        <strong>{entry.name}</strong>
                        <span>{entry.path}</span>
                      </button>
                      <button
                        type="button"
                        className="welcome-recent-remove"
                        aria-label={`Remove ${entry.name} from recent vaults`}
                        title="Remove from recent vaults"
                        onClick={() => void removeRecentVault(entry.path)}
                      >
                        <Icon name="close" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </main>
      </div>
    )
  }

  return (
    <VaultWorkspaceShell
      key={vaultState.vault.path}
      initialVaultState={vaultState}
      recentVaults={recentVaults}
      themeState={themeState}
      settingsModal={settingsModal}
      onSetSettingsModal={setSettingsModal}
      onThemeChange={handleThemeChange}
      onPickVault={pickVault}
      onSelectVault={openVault}
    />
  )
}

function VaultWorkspaceShell({
  initialVaultState,
  recentVaults,
  themeState,
  settingsModal,
  onSetSettingsModal,
  onThemeChange,
  onPickVault,
  onSelectVault
}: {
  initialVaultState: VaultState
  recentVaults: VaultInfo[]
  themeState: ThemeState
  settingsModal: { open: boolean; tab: SettingsTab }
  onSetSettingsModal: (next: { open: boolean; tab: SettingsTab }) => void
  onThemeChange: (theme: ThemeId) => Promise<void>
  onPickVault: () => Promise<void>
  onSelectVault: (vaultPath: string) => Promise<void>
}): JSX.Element {
  const vault = initialVaultState.vault
  const [settings, setSettings] = useState<VaultSettings>(initialVaultState.settings)
  const [tree, setTree] = useState<VaultTreeNode[]>(initialVaultState.tree)
  const [activeFilePath, setActiveFilePath] = useState<string | null>(() => {
    const saved = initialVaultState.settings.activeFilePath
    if (saved && findNode(initialVaultState.tree, saved)) return saved
    return firstFileInTree(initialVaultState.tree)
  })
  const [quote, setQuote] = useState<ChatQuote | null>(null)
  const [externalChangeVersion, setExternalChangeVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const [errorBanner, setErrorBanner] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<VaultTreeNode | null>(null)

  const widthSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const activeFileRef = useRef<string | null>(activeFilePath)
  activeFileRef.current = activeFilePath

  const chat = usePiChat(vault.path, settings.chatOpen)
  const extensions = useExtensions(vault.path)
  const filesApi = useMemo(() => createExtensionFilesApi(), [])

  const activeExtensionWorkspace = useMemo(
    () =>
      settings.activeWorkspaceId !== 'files'
        ? extensions.findWorkspace(settings.activeWorkspaceId)
        : null,
    [settings.activeWorkspaceId, extensions]
  )

  // Fall back to 'files' if a previously selected extension workspace is no longer installed.
  const effectiveWorkspaceId = activeExtensionWorkspace ? activeExtensionWorkspace.id : 'files'

  const refreshTree = useCallback(async (): Promise<VaultTreeNode[]> => {
    const next = await window.piframe.vault.getTree()
    setTree(next)
    return next
  }, [])

  const updateSettings = useCallback(async (patch: Partial<VaultSettings>): Promise<void> => {
    setSettings((current) => ({ ...current, ...patch }))
    try {
      const persisted = await window.piframe.vault.updateSettings(patch)
      setSettings(persisted)
    } catch (err) {
      setErrorBanner((err as Error).message)
    }
  }, [])

  const persistWidthDebounced = useCallback((patch: Partial<VaultSettings>): void => {
    setSettings((current) => ({ ...current, ...patch }))
    if (widthSaveTimer.current) clearTimeout(widthSaveTimer.current)
    widthSaveTimer.current = setTimeout(() => {
      void window.piframe.vault.updateSettings(patch).catch(() => undefined)
    }, 250)
  }, [])

  useEffect(() => {
    return () => {
      if (widthSaveTimer.current) clearTimeout(widthSaveTimer.current)
    }
  }, [])

  useEffect(() => {
    void window.piframe.nav.setActiveFile(activeFilePath).catch(() => undefined)
  }, [activeFilePath])

  useEffect(() => {
    const offWatch = window.piframe.vault.watch((event) => {
      if (event.type === 'tree-changed' || event.type === 'file-removed') {
        void refreshTree().then((nextTree) => {
          const current = activeFileRef.current
          if (current && !findNode(nextTree, current)) {
            setActiveFilePath(firstFileInTree(nextTree))
          }
        })
      }
      if (event.type === 'file-changed') {
        if (!event.path || event.path === activeFileRef.current) {
          setExternalChangeVersion((v) => v + 1)
        }
      }
    })
    return () => {
      offWatch()
    }
  }, [refreshTree])

  const selectFile = useCallback(
    (relPath: string): void => {
      setActiveFilePath(relPath)
      void updateSettings({ activeFilePath: relPath, activeWorkspaceId: 'files' })
    },
    [updateSettings]
  )

  const handleSelectWorkspace = useCallback(
    (workspaceId: string): void => {
      void updateSettings({ activeWorkspaceId: workspaceId })
    },
    [updateSettings]
  )

  const handleCreateFile = useCallback(
    async (parentRelPath: string, name: string): Promise<void> => {
      setBusy(true)
      setErrorBanner(null)
      try {
        const created = await window.piframe.files.createFile(parentRelPath, name, '')
        await refreshTree()
        selectFile(created.path)
      } catch (err) {
        setErrorBanner((err as Error).message)
      } finally {
        setBusy(false)
      }
    },
    [refreshTree, selectFile]
  )

  const handleCreateFolder = useCallback(
    async (parentRelPath: string, name: string): Promise<void> => {
      setBusy(true)
      setErrorBanner(null)
      try {
        await window.piframe.files.createFolder(parentRelPath, name)
        await refreshTree()
      } catch (err) {
        setErrorBanner((err as Error).message)
      } finally {
        setBusy(false)
      }
    },
    [refreshTree]
  )

  const handleRename = useCallback(
    async (relPath: string, newName: string): Promise<void> => {
      setBusy(true)
      setErrorBanner(null)
      try {
        const renamed = await window.piframe.files.rename(relPath, newName)
        await refreshTree()
        if (activeFileRef.current === relPath) {
          selectFile(renamed.path)
        } else if (activeFileRef.current && activeFileRef.current.startsWith(`${relPath}/`)) {
          selectFile(`${renamed.path}${activeFileRef.current.slice(relPath.length)}`)
        }
      } catch (err) {
        setErrorBanner((err as Error).message)
      } finally {
        setBusy(false)
      }
    },
    [refreshTree, selectFile]
  )

  const handleDeleteConfirmed = useCallback(
    async (node: VaultTreeNode): Promise<void> => {
      setBusy(true)
      setErrorBanner(null)
      try {
        await window.piframe.files.delete(node.path)
        const nextTree = await refreshTree()
        if (
          activeFileRef.current === node.path ||
          (activeFileRef.current && activeFileRef.current.startsWith(`${node.path}/`))
        ) {
          const fallback = firstFileInTree(nextTree)
          setActiveFilePath(fallback)
          void window.piframe.vault
            .updateSettings({ activeFilePath: fallback })
            .catch(() => undefined)
        }
      } catch (err) {
        setErrorBanner((err as Error).message)
      } finally {
        setBusy(false)
      }
    },
    [refreshTree]
  )

  const handleMove = useCallback(
    async (sourceRelPath: string, targetFolderRelPath: string): Promise<void> => {
      setBusy(true)
      setErrorBanner(null)
      try {
        const moved = await window.piframe.files.move(sourceRelPath, targetFolderRelPath)
        await refreshTree()
        if (activeFileRef.current === sourceRelPath) {
          selectFile(moved.path)
        } else if (activeFileRef.current && activeFileRef.current.startsWith(`${sourceRelPath}/`)) {
          selectFile(`${moved.path}${activeFileRef.current.slice(sourceRelPath.length)}`)
        }
      } catch (err) {
        setErrorBanner((err as Error).message)
      } finally {
        setBusy(false)
      }
    },
    [refreshTree, selectFile]
  )

  const handleImportDropped = useCallback(
    async (targetFolderRelPath: string, files: File[]): Promise<void> => {
      setBusy(true)
      setErrorBanner(null)
      try {
        const imported = await window.piframe.files.importDropped(targetFolderRelPath, files)
        await refreshTree()
        if (imported.length === 1 && imported[0]?.kind === 'file') {
          selectFile(imported[0].path)
        }
      } catch (err) {
        setErrorBanner((err as Error).message)
      } finally {
        setBusy(false)
      }
    },
    [refreshTree, selectFile]
  )

  const handleAskAbout = useCallback(
    (nextQuote: ChatQuote): void => {
      setQuote(nextQuote)
      if (!settings.chatOpen) {
        void updateSettings({ chatOpen: true })
      }
    },
    [settings.chatOpen, updateSettings]
  )

  const activeFileHandler = useMemo(
    () => extensions.findFileHandler(activeFilePath),
    [extensions, activeFilePath]
  )

  const workspaceExtensionContext = useMemo<WorkspaceExtensionContext | null>(() => {
    if (!activeExtensionWorkspace) return null
    return {
      kind: 'workspace',
      extensionId: activeExtensionWorkspace.extensionId,
      workspaceId: activeExtensionWorkspace.id,
      vaultPath: vault.path,
      theme: themeState,
      vault: {
        getTree: () => window.piframe.vault.getTree(),
        watch: (handler) => window.piframe.vault.watch(handler)
      },
      files: filesApi,
      rpc: createExtensionRpcApi(activeExtensionWorkspace.extensionId),
      chat: {
        askAbout: handleAskAbout,
        openChat: () => {
          if (!settings.chatOpen) void updateSettings({ chatOpen: true })
        }
      },
      onSelectFile: selectFile,
      onOpenSettings: (tab = 'extensions') => onSetSettingsModal({ open: true, tab })
    }
  }, [
    activeExtensionWorkspace,
    vault.path,
    themeState,
    filesApi,
    handleAskAbout,
    settings.chatOpen,
    updateSettings,
    selectFile,
    onSetSettingsModal
  ])

  const deleteRequest: ConfirmRequest | null = pendingDelete
    ? {
        title: pendingDelete.kind === 'folder' ? 'Delete this folder?' : 'Delete this file?',
        detail:
          pendingDelete.kind === 'folder'
            ? `“${pendingDelete.name}” and everything inside it will be permanently deleted from disk.`
            : `“${pendingDelete.name}” will be permanently deleted from disk.`,
        confirmLabel: 'Delete',
        cancelLabel: 'Cancel',
        danger: true
      }
    : null

  const activeTitle = activeExtensionWorkspace
    ? activeExtensionWorkspace.label
    : fileBasename(activeFilePath)

  return (
    <div
      className="app writing-window"
      style={{ '--reading-scale': settings.textScale } as CSSProperties}
    >
      <TitleBar
        vault={vault}
        activeTitle={activeTitle}
        chatOpen={settings.chatOpen}
        onToggleChat={() => void updateSettings({ chatOpen: !settings.chatOpen })}
      />

      {errorBanner && (
        <div className="writing-error" role="alert">
          <span>{errorBanner}</span>
          <button type="button" className="ghost" onClick={() => setErrorBanner(null)}>
            Dismiss
          </button>
        </div>
      )}

      <div className="body">
        <LeftRibbon
          activeWorkspaceId={effectiveWorkspaceId}
          workspaces={extensions.workspaces}
          onSelectWorkspace={handleSelectWorkspace}
          onOpenSettings={() => onSetSettingsModal({ open: true, tab: 'providers' })}
        />

        {effectiveWorkspaceId === 'files' ? (
          <>
            <FileTreeSidebar
              vault={vault}
              recentVaults={recentVaults}
              tree={tree}
              activeFilePath={activeFilePath}
              width={settings.sidebarWidth}
              busy={busy}
              onWidthChange={(sidebarWidth) => persistWidthDebounced({ sidebarWidth })}
              onSelectFile={selectFile}
              onCreateFile={handleCreateFile}
              onCreateFolder={handleCreateFolder}
              onRename={handleRename}
              onDelete={(node) => setPendingDelete(node)}
              onMove={handleMove}
              onRevealInFinder={(relPath) => void window.piframe.files.revealInFinder(relPath)}
              onImportDropped={handleImportDropped}
              onPickVault={() => void onPickVault()}
              onSelectVault={(path) => void onSelectVault(path)}
            />

            <WorkspaceView
              vaultPath={vault.path}
              activeFilePath={activeFilePath}
              themeState={themeState}
              fileHandler={activeFileHandler}
              externalChangeVersion={externalChangeVersion}
              onAskAbout={handleAskAbout}
              onRevealInFinder={(relPath) => void window.piframe.files.revealInFinder(relPath)}
              onOpenSettings={(tab = 'extensions') => onSetSettingsModal({ open: true, tab })}
            />
          </>
        ) : (
          activeExtensionWorkspace &&
          workspaceExtensionContext && (
            <main className="workspace-pane workspace-extension-pane" aria-label={activeExtensionWorkspace.label}>
              <ExtensionMount
                entryUrl={activeExtensionWorkspace.entryUrl}
                label={activeExtensionWorkspace.label}
                context={workspaceExtensionContext}
                mountKey={`ws:${activeExtensionWorkspace.extensionId}:${activeExtensionWorkspace.id}:${vault.path}`}
                className="workspace-extension-mount"
              />
            </main>
          )
        )}

        <div
          className="piframe-chat-host"
          data-open={String(settings.chatOpen)}
          inert={!settings.chatOpen}
          aria-hidden={!settings.chatOpen}
        >
          <SideChatPanel
            vaultPath={vault.path}
            visible={settings.chatOpen}
            width={settings.chatWidth}
            textScale={settings.textScale}
            chat={chat}
            quote={quote}
            extensions={extensions}
            themeState={themeState}
            onQuoteClear={() => setQuote(null)}
            onAskAbout={handleAskAbout}
            onWidthChange={(chatWidth) => persistWidthDebounced({ chatWidth })}
            onOpenSettings={(tab = 'providers') => onSetSettingsModal({ open: true, tab })}
          />
        </div>
      </div>

      {deleteRequest && pendingDelete && (
        <ConfirmDialog
          request={deleteRequest}
          onResult={(confirmed) => {
            const target = pendingDelete
            setPendingDelete(null)
            if (confirmed) void handleDeleteConfirmed(target)
          }}
        />
      )}

      {settingsModal.open && (
        <SettingsModal
          initialTab={settingsModal.tab}
          vaultPath={vault.path}
          settings={settings}
          theme={themeState.theme}
          onThemeChange={onThemeChange}
          onUpdateSettings={updateSettings}
          onPiStateChanged={() => {
            void chat.refreshCatalog()
            void extensions.refresh()
          }}
          onClose={() => onSetSettingsModal({ ...settingsModal, open: false })}
        />
      )}
    </div>
  )
}
