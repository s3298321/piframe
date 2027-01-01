import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, JSX } from 'react'
import { createPortal } from 'react-dom'
import { getFileHandlerKey } from '@shared/file-handlers'
import type {
  ChatQuote,
  HostNavigationCommand,
  PiframeExtensionDescriptor,
  PiframeNavigationResult,
  PiframeSettingsScope,
  PiframeTitleBarItemContribution,
  PiframeWorkspaceContribution,
  ThemeId,
  ThemeState,
  ProjectFileLayerStatus,
  ProjectInfo,
  ProjectSettings,
  ProjectState,
  ProjectTreeNode,
  WindowContextInfo
} from '@shared/types'
import { Banner } from '@piframe/ui/react'
import { applyThemeVariables, findProjectFileNode } from '../core'
import ActionButton, { Icon } from './components/ActionButton'
import ConfirmDialog, { type ConfirmRequest } from './components/ConfirmDialog'
import LeftRibbon, { getRibbonWorkspaceKey } from './components/LeftRibbon'
import OpenWithDialog from './components/OpenWithDialog'
import OnboardingScreen from './components/OnboardingScreen'
import PiframeLogo from './components/PiframeLogo'
import TitleBar, { filterTitleBarItemsForWindow } from './components/TitleBar'
import ProjectTrustDialog from './components/ProjectTrustDialog'
import {
  createExtensionFilesApi,
  createExtensionRpcApi,
  createExtensionServicesApi,
  createExtensionSettingsApi,
  ExtensionMount,
  type ExtensionFileLayerApi,
  type FileLayerPromptContext,
  type TitleBarItemExtensionContext,
  type WorkspaceExtensionContext
} from './extensions/ExtensionHost'
import { useExtensions } from './extensions/useExtensions'
import { WorkspaceNavigationRouter } from './navigation/workspace-navigation-router'
import SettingsModal, { type SettingsTab } from './settings/SettingsModal'
import EditorContextMenu from './components/EditorContextMenu'
import FileTreeSidebar from './sidebar/FileTreeSidebar'
import SideChatPanel from './sidechat/SideChatPanel'
import { usePiChat } from './sidechat/usePiChat'
import TerminalPanel from './terminal/TerminalPanel'
import { createWindowContextHydrator } from './window-context'
import { WorkspaceView } from './workspace/WorkspaceView'

function applyDocumentTheme(state: ThemeState): void {
  const root = document.documentElement
  root.dataset['theme'] = state.theme
  root.dataset['appearance'] = state.effectiveAppearance
  root.dataset['reducedTransparency'] = String(state.reducedTransparency)
  applyThemeVariables(state.theme, state.effectiveAppearance, state.reducedTransparency)
}

const FILE_LAYER_LOCKED_MARKER = 'PIFRAME_FILE_LAYER_LOCKED:'

function isLockedLayerError(err: unknown): boolean {
  return err instanceof Error && err.message.includes(FILE_LAYER_LOCKED_MARKER)
}

function findNode(nodes: ProjectTreeNode[], relPath: string): ProjectTreeNode | null {
  for (const node of nodes) {
    if (node.path === relPath) return node
    if (node.kind === 'folder' && node.children) {
      const hit = findNode(node.children, relPath)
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

function ancestorFolders(relPath: string): string[] {
  const parts = relPath.split('/')
  if (parts.length <= 1) return []
  const out: string[] = []
  for (let i = 1; i < parts.length; i += 1) {
    out.push(parts.slice(0, i).join('/'))
  }
  return out
}

function projectNameFromPath(projectPath: string): string {
  const trimmed = projectPath.replace(/[\\/]+$/, '')
  const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed
}

function waitForNextPaint(): Promise<void> {
  return new Promise((resolve) => {
    let done = false
    let raf1 = 0
    let raf2 = 0
    const finish = (): void => {
      if (done) return
      done = true
      window.clearTimeout(timer)
      window.cancelAnimationFrame(raf1)
      window.cancelAnimationFrame(raf2)
      resolve()
    }
    const timer = window.setTimeout(finish, 48)
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(finish)
    })
  })
}

function WelcomeLoader({ label }: { label: string }): JSX.Element {
  return (
    <div className="app welcome-window">
      <div className="welcome-dragbar" />
      <main className="welcome-screen welcome-loading" role="status" aria-live="polite">
        <div className="welcome-loader">
          <PiframeLogo size={28} decorative />
          <div className="welcome-loader-row">
            <svg
              className="welcome-loader-spinner"
              viewBox="0 0 16 16"
              width="15"
              height="15"
              aria-hidden="true"
            >
              <circle
                className="welcome-loader-spinner-track"
                cx="8"
                cy="8"
                r="5.5"
                fill="none"
                strokeWidth="1.8"
              />
              <path
                className="welcome-loader-spinner-arc"
                d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5"
                fill="none"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </svg>
            <span className="welcome-loader-label">{label}</span>
          </div>
        </div>
      </main>
    </div>
  )
}

function remapPathKeyedRecord(
  record: Record<string, string>,
  oldRelPath: string,
  newRelPath: string
): Record<string, string> {
  if (oldRelPath === newRelPath) return record
  let changed = false
  const next: Record<string, string> = {}
  const prefix = `${oldRelPath}/`
  for (const [key, value] of Object.entries(record)) {
    if (key === oldRelPath) {
      next[newRelPath] = value
      changed = true
    } else if (key.startsWith(prefix)) {
      next[`${newRelPath}/${key.slice(prefix.length)}`] = value
      changed = true
    } else {
      next[key] = value
    }
  }
  return changed ? next : record
}

function deletePathKeyedRecord(
  record: Record<string, string>,
  deletedRelPath: string
): Record<string, string> {
  let changed = false
  const next: Record<string, string> = {}
  const prefix = `${deletedRelPath}/`
  for (const [key, value] of Object.entries(record)) {
    if (key === deletedRelPath || key.startsWith(prefix)) {
      changed = true
    } else {
      next[key] = value
    }
  }
  return changed ? next : record
}

function remapPathList(paths: string[], oldRelPath: string, newRelPath: string): string[] {
  if (oldRelPath === newRelPath) return paths
  let changed = false
  const next = new Set<string>()
  const prefix = `${oldRelPath}/`
  for (const p of paths) {
    if (p === oldRelPath) {
      next.add(newRelPath)
      changed = true
    } else if (p.startsWith(prefix)) {
      next.add(`${newRelPath}/${p.slice(prefix.length)}`)
      changed = true
    } else {
      next.add(p)
    }
  }
  return changed ? [...next] : paths
}

function deletePathList(paths: string[], deletedRelPath: string): string[] {
  const prefix = `${deletedRelPath}/`
  const next = paths.filter((p) => p !== deletedRelPath && !p.startsWith(prefix))
  return next.length === paths.length ? paths : next
}

export function App(): JSX.Element {
  const [projectState, setProjectState] = useState<ProjectState | null>(null)
  const [initialExtensions, setInitialExtensions] = useState<
    PiframeExtensionDescriptor[] | undefined
  >(undefined)
  const [recentProjects, setRecentProjects] = useState<ProjectInfo[]>([])
  const [themeState, setThemeState] = useState<ThemeState>({
    theme: 'bond',
    effectiveAppearance: 'dark',
    reducedTransparency: false
  })
  const [windowContext, setWindowContext] = useState<WindowContextInfo>({
    windowId: 0,
    initialWorkspaceId: null,
    isSecondaryWindow: false
  })
  const [onboardingCompleted, setOnboardingCompleted] = useState<boolean>(true)
  const [onboardingDismissed, setOnboardingDismissed] = useState(false)
  const [booting, setBooting] = useState(true)
  const [bootError, setBootError] = useState<string | null>(null)
  const [openingProject, setOpeningProject] = useState<{ path: string; name: string } | null>(null)
  const [settingsModal, setSettingsModal] = useState<{ open: boolean; tab: SettingsTab }>({
    open: false,
    tab: 'providers'
  })
  const projectStateRef = useRef<ProjectState | null>(projectState)
  projectStateRef.current = projectState
  const openingProjectRef = useRef(false)
  const windowReadySignaledRef = useRef(false)

  useEffect(() => {
    let cancelled = false
    const windowContextHydrator = createWindowContextHydrator((next) => {
      if (!cancelled) setWindowContext(next)
    })
    const offWindowContext =
      typeof window.piframe.app.onWindowContextChanged === 'function'
        ? window.piframe.app.onWindowContextChanged((next) => {
            windowContextHydrator.applyLive(next)
          })
        : () => {}

    void (async () => {
      try {
        const [theme, state, recent, ctx, scopedSettings] = await Promise.all([
          window.piframe.app.getTheme(),
          window.piframe.project.getState(),
          window.piframe.project.getRecent(),
          typeof window.piframe.app.getWindowContext === 'function'
            ? window.piframe.app.getWindowContext().catch(() => null)
            : Promise.resolve(null),
          typeof window.piframe.project.getScopedSettings === 'function'
            ? window.piframe.project.getScopedSettings().catch(() => null)
            : Promise.resolve(null)
        ])
        const exts = state
          ? await window.piframe.extensions.list().catch(() => [] as PiframeExtensionDescriptor[])
          : undefined
        if (cancelled) return
        if (ctx) windowContextHydrator.applyInitial(ctx)
        if (scopedSettings) {
          setOnboardingCompleted(Boolean(scopedSettings.globalSettings.onboardingCompleted))
        }
        setThemeState(theme)
        applyDocumentTheme(theme)
        setInitialExtensions(exts)
        setProjectState(state)
        setRecentProjects(recent)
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
      offWindowContext()
    }
  }, [])

  useEffect(() => {
    if (booting || windowReadySignaledRef.current) return

    let rAF1 = 0
    let rAF2 = 0
    const signalReady = (): void => {
      if (windowReadySignaledRef.current) return
      windowReadySignaledRef.current = true
      window.piframe.app.windowReady?.()
    }

    const fallbackTimer = window.setTimeout(signalReady, 150)
    rAF1 = window.requestAnimationFrame(() => {
      rAF2 = window.requestAnimationFrame(() => {
        window.clearTimeout(fallbackTimer)
        signalReady()
      })
    })

    return () => {
      window.clearTimeout(fallbackTimer)
      window.cancelAnimationFrame(rAF1)
      window.cancelAnimationFrame(rAF2)
    }
  }, [booting])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key === ',' && projectState !== null) {
        event.preventDefault()
        setSettingsModal((current) => ({ open: !current.open, tab: current.tab }))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [projectState])

  const openProject = useCallback(
    async (
      projectPath: string,
      options?: { skipWelcomeLoader?: boolean; rethrow?: boolean }
    ): Promise<void> => {
      if (openingProjectRef.current) return
      openingProjectRef.current = true
      setBootError(null)
      const openingFromWelcome = projectStateRef.current === null
      const showWelcomeLoader = openingFromWelcome && !options?.skipWelcomeLoader
      if (showWelcomeLoader) {
        setOpeningProject({ path: projectPath, name: projectNameFromPath(projectPath) })
      }
      try {
        if (showWelcomeLoader) {
          await waitForNextPaint()
        }
        const opened = await window.piframe.project.open(projectPath)
        const [recent, exts] = await Promise.all([
          window.piframe.project.getRecent().catch(() => null),
          window.piframe.extensions.list().catch(() => [] as PiframeExtensionDescriptor[])
        ])
        setInitialExtensions(exts)
        if (recent !== null) {
          setRecentProjects(recent)
        }
        setWindowContext((current) => ({
          ...current,
          initialWorkspaceId: null,
          isSecondaryWindow: false
        }))
        setProjectState(opened)
        setOpeningProject(null)
      } catch (err) {
        setOpeningProject(null)
        if (options?.rethrow) {
          throw err
        }
        setBootError((err as Error).message)
      } finally {
        openingProjectRef.current = false
      }
    },
    []
  )

  const pickProject = useCallback(async (): Promise<void> => {
    if (openingProjectRef.current) return
    const picked = await window.piframe.project.pickFolder()
    if (picked) await openProject(picked)
  }, [openProject])

  const handleOnboardingSkip = useCallback(async (): Promise<void> => {
    setOnboardingDismissed(true)
    setOnboardingCompleted(true)
    await window.piframe.project
      .updateSettings({ onboardingCompleted: true }, 'global')
      .catch(() => undefined)
    void window.piframe.app.resizeWelcomeWindow?.().catch(() => undefined)
  }, [])

  const handleOnboardingOpenProjectPath = useCallback(
    async (projectPath: string): Promise<void> => {
      if (openingProjectRef.current) return
      await window.piframe.project
        .updateSettings({ onboardingCompleted: true }, 'global')
        .catch(() => undefined)
      await openProject(projectPath, { skipWelcomeLoader: true, rethrow: true })
      setOnboardingCompleted(true)
      setOnboardingDismissed(true)
    },
    [openProject]
  )

  const removeRecentProject = useCallback(async (projectPath: string): Promise<void> => {
    try {
      const updated = await window.piframe.project.removeRecent(projectPath)
      setRecentProjects(updated)
    } catch {
      // Non-fatal.
    }
  }, [])

  const handleThemeChange = useCallback(
    async (theme: ThemeId, scope?: PiframeSettingsScope): Promise<void> => {
      // The update IPC already applies the effective theme to every window.
      const { theme: effectiveTheme } = await window.piframe.project.updateSettings({ theme }, scope)
      setProjectState((current) =>
        current
          ? { ...current, settings: { ...current.settings, theme: effectiveTheme } }
          : current
      )
    },
    []
  )

  if (booting) {
    return <WelcomeLoader label="Loading workspace…" />
  }

  if (!projectState && openingProject) {
    return (
      <WelcomeLoader
        label={openingProject.name ? `Opening ${openingProject.name}…` : 'Opening project…'}
      />
    )
  }

  if (!projectState) {
    const showOnboarding =
      !onboardingDismissed &&
      (Boolean(windowContext.forceOnboarding) ||
        (!onboardingCompleted && recentProjects.length === 0))

    if (showOnboarding) {
      return (
        <>
          <OnboardingScreen
            onSkip={handleOnboardingSkip}
            onOpenProjectPath={handleOnboardingOpenProjectPath}
            bootError={bootError}
          />
          <EditorContextMenu />
        </>
      )
    }

    return (
      <>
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
              onClick={() => void pickProject()}
            >
              Open Project
            </ActionButton>
            {recentProjects.length > 0 && (
              <div className="welcome-recent">
                <h2>Recent projects</h2>
                <div className="welcome-recent-list">
                  {recentProjects.map((entry) => (
                    <div key={entry.path} className="welcome-recent-item">
                      <button
                        type="button"
                        className="welcome-recent-row"
                        onClick={() => void openProject(entry.path)}
                      >
                        <strong>{entry.name}</strong>
                        <span>{entry.path}</span>
                      </button>
                      <button
                        type="button"
                        className="welcome-recent-remove"
                        aria-label={`Remove ${entry.name} from recent projects`}
                        title="Remove from recent projects"
                        onClick={() => void removeRecentProject(entry.path)}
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
      <EditorContextMenu />
      </>
    )
  }

  return (
    <>
      <ProjectWorkspaceShell
        key={projectState.project.path}
        initialProjectState={projectState}
        initialExtensions={initialExtensions}
        windowContext={windowContext}
        recentProjects={recentProjects}
        themeState={themeState}
        settingsModal={settingsModal}
        onSetSettingsModal={setSettingsModal}
        onThemeChange={handleThemeChange}
        onPickProject={pickProject}
        onSelectProject={openProject}
      />
      <EditorContextMenu />
    </>
  )
}

function ProjectWorkspaceShell({
  initialProjectState,
  initialExtensions,
  windowContext,
  recentProjects,
  themeState,
  settingsModal,
  onSetSettingsModal,
  onThemeChange,
  onPickProject,
  onSelectProject
}: {
  initialProjectState: ProjectState
  initialExtensions?: PiframeExtensionDescriptor[]
  windowContext: WindowContextInfo
  recentProjects: ProjectInfo[]
  themeState: ThemeState
  settingsModal: { open: boolean; tab: SettingsTab }
  onSetSettingsModal: (next: { open: boolean; tab: SettingsTab }) => void
  onThemeChange: (theme: ThemeId, scope?: PiframeSettingsScope) => Promise<void>
  onPickProject: () => Promise<void>
  onSelectProject: (projectPath: string) => Promise<void>
}): JSX.Element {
  const project = initialProjectState.project
  const [settings, setSettings] = useState<ProjectSettings>(() => ({
    ...initialProjectState.settings,
    ...(windowContext.initialWorkspaceId
      ? { activeWorkspaceId: windowContext.initialWorkspaceId }
      : {})
  }))
  const [tree, setTree] = useState<ProjectTreeNode[]>(initialProjectState.tree)
  const [activeFilePath, setActiveFilePath] = useState<string | null>(() => {
    const saved = initialProjectState.settings.activeFilePath
    if (saved && findNode(initialProjectState.tree, saved)) return saved
    return null
  })
  const [closingCenter, setClosingCenter] = useState<{
    filePath: string | null
    width: number
    locked: boolean
  } | null>(null)
  const centerColumnRef = useRef<HTMLDivElement | null>(null)
  const closingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [autoFocusFilePath, setAutoFocusFilePath] = useState<string | null>(null)
  const [quote, setQuote] = useState<ChatQuote | null>(null)
  const [externalChangeVersion, setExternalChangeVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const [errorBanner, setErrorBanner] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<ProjectTreeNode[] | null>(null)
  const [pendingOpenWith, setPendingOpenWith] = useState<ProjectTreeNode | null>(null)
  const [pendingRename, setPendingRename] = useState<{
    path: string
    afterPath?: string
    initialName?: string
  } | null>(null)
  const [revealPath, setRevealPath] = useState<string | null>(null)
  const [fileLayerStatus, setFileLayerStatus] = useState<ProjectFileLayerStatus | null>(null)
  const [pendingFileLayerPrompt, setPendingFileLayerPrompt] = useState<{
    id: number
    mode: 'setup' | 'unlock'
    targetPath?: string | null
    reason?: string
    onUnlocked?: () => Promise<void> | void
  } | null>(null)
  const pendingFileLayerCancelRef = useRef<(() => void) | null>(null)
  const pendingFileLayerIdRef = useRef(0)
  const openFileLayerPrompt = useCallback(
    (
      nextPrompt: {
        mode: 'setup' | 'unlock'
        targetPath?: string | null
        reason?: string
        onUnlocked?: () => Promise<void> | void
      },
      cancelHandler?: () => void
    ): number => {
      const id = ++pendingFileLayerIdRef.current
      const prevCancel = pendingFileLayerCancelRef.current
      pendingFileLayerCancelRef.current = cancelHandler ?? null
      prevCancel?.()
      setPendingFileLayerPrompt({ id, ...nextPrompt })
      return id
    },
    []
  )
  const clearFileLayerPrompt = useCallback((expectedId?: number): void => {
    if (expectedId !== undefined && pendingFileLayerIdRef.current !== expectedId) return
    pendingFileLayerCancelRef.current = null
    setPendingFileLayerPrompt(null)
  }, [])
  const dismissFileLayerPrompt = useCallback((expectedId?: number): void => {
    if (expectedId !== undefined && pendingFileLayerIdRef.current !== expectedId) return
    const cancel = pendingFileLayerCancelRef.current
    pendingFileLayerCancelRef.current = null
    setPendingFileLayerPrompt(null)
    cancel?.()
  }, [])
  const fileLayerStatusRef = useRef<ProjectFileLayerStatus | null>(fileLayerStatus)
  fileLayerStatusRef.current = fileLayerStatus
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      pendingFileLayerIdRef.current += 1
      const cancel = pendingFileLayerCancelRef.current
      pendingFileLayerCancelRef.current = null
      cancel?.()
    }
  }, [])
  const [sessionFileOverrides, setSessionFileOverrides] = useState<Record<string, string>>({})
  const [trustDecisionBusy, setTrustDecisionBusy] = useState(false)

  const widthSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const treeRef = useRef<ProjectTreeNode[]>(tree)
  treeRef.current = tree
  const activeFileRef = useRef<string | null>(activeFilePath)
  activeFileRef.current = activeFilePath
  const expandedFoldersRef = useRef<string[]>(settings.expandedFolders)
  expandedFoldersRef.current = settings.expandedFolders
  const chatOpenRef = useRef(settings.chatOpen)
  chatOpenRef.current = settings.chatOpen
  const terminalOpenRef = useRef(settings.terminalOpen)
  terminalOpenRef.current = settings.terminalOpen

  const extensions = useExtensions(project.path, settings.fileHandlerOverrides, initialExtensions)
  const filesApi = useMemo(() => createExtensionFilesApi(), [])
  const servicesApi = useMemo(() => createExtensionServicesApi(), [])

  const hiddenRibbonWorkspaceSet = useMemo(
    () => new Set(settings.hiddenRibbonWorkspaces),
    [settings.hiddenRibbonWorkspaces]
  )

  const activeExtensionWorkspace = useMemo(() => {
    if (settings.activeWorkspaceId === 'files') return null
    const ws = extensions.findWorkspace(settings.activeWorkspaceId)
    if (!ws || hiddenRibbonWorkspaceSet.has(getRibbonWorkspaceKey(ws))) return null
    return ws
  }, [settings.activeWorkspaceId, extensions, hiddenRibbonWorkspaceSet])

  // Fall back to 'files' if a previously selected extension workspace is hidden or no longer installed.
  const effectiveWorkspaceId = activeExtensionWorkspace ? activeExtensionWorkspace.id : 'files'
  const isFilesNoFile = effectiveWorkspaceId === 'files' && activeFilePath === null
  const effectiveChatOpen = isFilesNoFile ? true : settings.chatOpen

  const chat = usePiChat(project.path, effectiveChatOpen, {
    windowId: windowContext.windowId > 0 ? windowContext.windowId : null,
    isSecondaryWindow: windowContext.isSecondaryWindow
  })

  const effectiveWorkspaceIdRef = useRef(effectiveWorkspaceId)
  effectiveWorkspaceIdRef.current = effectiveWorkspaceId
  const extensionsRef = useRef(extensions)
  extensionsRef.current = extensions
  const hiddenRibbonWorkspaceSetRef = useRef(hiddenRibbonWorkspaceSet)
  hiddenRibbonWorkspaceSetRef.current = hiddenRibbonWorkspaceSet

  const navRouterRef = useRef<WorkspaceNavigationRouter | null>(null)
  if (navRouterRef.current === null) {
    navRouterRef.current = new WorkspaceNavigationRouter()
  }

  const resolveNavCommand = useCallback(
    (requestId: string, result: PiframeNavigationResult): void => {
      void window.piframe.nav?.resolveCommand?.(requestId, result)?.catch?.(() => undefined)
    },
    []
  )

  // Keep visited extension workspaces mounted (parked) so switching between spaces
  // preserves exact navigation, scroll positions, editors, and iframes.
  const [visitedWorkspaceIds, setVisitedWorkspaceIds] = useState<string[]>(() =>
    effectiveWorkspaceId !== 'files' ? [effectiveWorkspaceId] : []
  )
  useEffect(() => {
    setVisitedWorkspaceIds(effectiveWorkspaceId !== 'files' ? [effectiveWorkspaceId] : [])
  }, [project.path])
  useEffect(() => {
    if (effectiveWorkspaceId === 'files') return
    setVisitedWorkspaceIds((prev) =>
      prev.includes(effectiveWorkspaceId) ? prev : [...prev, effectiveWorkspaceId]
    )
  }, [effectiveWorkspaceId])
  const mountedExtensionWorkspaces = useMemo(
    () =>
      visitedWorkspaceIds
        .map((id) => extensions.findWorkspace(id))
        .filter((ws): ws is NonNullable<typeof ws> => ws !== null),
    [visitedWorkspaceIds, extensions]
  )

  const refreshTree = useCallback(async (): Promise<ProjectTreeNode[]> => {
    const next = await window.piframe.project.getTree()
    treeRef.current = next
    setTree(next)
    return next
  }, [])

  const updateSettings = useCallback(
    async (patch: Partial<ProjectSettings>, scope?: PiframeSettingsScope): Promise<void> => {
      try {
        const persisted = await window.piframe.project.updateSettings(patch, scope)
        setSettings((current) => {
          // Apply only the patched keys from the persisted effective response so per-window layout
          // fields (`activeWorkspaceId`, `activeFilePath`, etc.) are not overwritten by another window.
          const next: ProjectSettings = { ...current }
          for (const key of Object.keys(patch) as Array<keyof ProjectSettings>) {
            if (patch[key] !== undefined) {
              ;(next as unknown as Record<string, unknown>)[key] = persisted[key]
            }
          }
          return next
        })
      } catch (err) {
        setErrorBanner((err as Error).message)
      }
    },
    []
  )

  useEffect(() => {
    const offShared = window.piframe.project.onSettingsChanged?.((patch) => {
      setSettings((current) => ({ ...current, ...patch }))
    })
    return () => {
      offShared?.()
    }
  }, [])

  const persistWidthDebounced = useCallback((patch: Partial<ProjectSettings>): void => {
    setSettings((current) => ({ ...current, ...patch }))
    if (widthSaveTimer.current) clearTimeout(widthSaveTimer.current)
    widthSaveTimer.current = setTimeout(() => {
      void window.piframe.project.updateSettings(patch).catch(() => undefined)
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
    void window.piframe.nav?.setActiveWorkspace?.(effectiveWorkspaceId)?.catch?.(() => undefined)
  }, [effectiveWorkspaceId])

  useEffect(() => {
    const router = navRouterRef.current!
    return () => {
      router.clear(resolveNavCommand, 'Navigation cancelled because the workspace closed.')
    }
  }, [project.path, resolveNavCommand])

  useEffect(() => {
    window.piframe.terminal?.setVisibility?.(settings.terminalOpen)
  }, [settings.terminalOpen])

  useEffect(() => {
    const offToggle = window.piframe.terminal?.onToggle?.(() => {
      void updateSettings({ terminalOpen: !terminalOpenRef.current })
    })
    return () => {
      offToggle?.()
      window.piframe.terminal?.setVisibility?.(false)
    }
  }, [updateSettings])

  useEffect(() => {
    let cancelled = false
    void window.piframe.project
      .getFileLayerStatus?.()
      .then((status) => {
        if (!cancelled) setFileLayerStatus(status)
      })
      .catch(() => undefined)

    const offStatus = window.piframe.project.onFileLayerStatusChanged?.((status) => {
      if (!cancelled) setFileLayerStatus(status)
    })
    return () => {
      cancelled = true
      offStatus?.()
    }
  }, [project.path])

  useEffect(() => {
    const offWatch = window.piframe.project.watch((event) => {
      if (event.type === 'tree-changed' || event.type === 'file-removed') {
        void refreshTree().then((nextTree) => {
          const current = activeFileRef.current
          if (current && !findNode(nextTree, current)) {
            beginCollapseTransition(null, false)
            setAutoFocusFilePath(null)
            setActiveFilePath(null)
            const patch: Partial<ProjectSettings> = {
              activeFilePath: null,
              ...(chatOpenRef.current ? {} : { chatOpen: true })
            }
            setSettings((prev) => ({ ...prev, ...patch }))
            void window.piframe.project.updateSettings(patch).catch(() => undefined)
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

  useEffect(() => {
    if (autoFocusFilePath !== null && activeFilePath !== autoFocusFilePath) {
      setAutoFocusFilePath(null)
    }
  }, [activeFilePath, autoFocusFilePath])

  const clearClosingTransition = useCallback((): void => {
    if (closingTimerRef.current !== null) {
      clearTimeout(closingTimerRef.current)
      closingTimerRef.current = null
    }
    setClosingCenter(null)
  }, [])

  useEffect(() => {
    return () => {
      if (closingTimerRef.current !== null) {
        clearTimeout(closingTimerRef.current)
        closingTimerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (!isFilesNoFile) {
      clearClosingTransition()
    }
  }, [isFilesNoFile, clearClosingTransition])

  const beginCollapseTransition = useCallback(
    (outgoingFilePath: string | null, outgoingLocked = false): void => {
      const reducedMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      if (reducedMotion) return
      const width = Math.round(centerColumnRef.current?.getBoundingClientRect().width ?? 0)
      if (width <= 0) return
      if (closingTimerRef.current !== null) {
        clearTimeout(closingTimerRef.current)
      }
      setClosingCenter({ filePath: outgoingFilePath, width, locked: outgoingLocked })
      closingTimerRef.current = setTimeout(() => {
        closingTimerRef.current = null
        setClosingCenter(null)
      }, 380)
    },
    []
  )

  const handleCloseFile = useCallback((): void => {
    const outgoing = activeFileRef.current
    if (!outgoing) return
    const outgoingNode = findNode(treeRef.current, outgoing)
    const outgoingLocked = Boolean(
      outgoingNode?.kind === 'file' && outgoingNode.protected && fileLayerStatusRef.current?.locked
    )
    beginCollapseTransition(outgoing, outgoingLocked)
    setAutoFocusFilePath(null)
    setActiveFilePath(null)
    void updateSettings({
      activeFilePath: null,
      ...(chatOpenRef.current ? {} : { chatOpen: true })
    })
  }, [beginCollapseTransition, updateSettings])

  const handleDeleteActiveFile = useCallback((relPath: string): void => {
    const existing = findNode(treeRef.current, relPath)
    const name = fileBasename(relPath) ?? relPath
    const dot = name.lastIndexOf('.')
    const targetNode: ProjectTreeNode = existing ?? {
      path: relPath,
      name,
      kind: 'file',
      extension: dot > 0 ? name.slice(dot + 1) : ''
    }
    setPendingDelete([targetNode])
  }, [])

  const selectFile = useCallback(
    (relPath: string, options?: { autoFocus?: boolean }): void => {
      const targetNode = findNode(treeRef.current, relPath)
      const currentExpanded = expandedFoldersRef.current
      if (targetNode?.kind === 'folder') {
        const toExpand = [...ancestorFolders(relPath), relPath]
        const missing = toExpand.filter((folder) => !currentExpanded.includes(folder))
        void updateSettings({
          activeWorkspaceId: 'files',
          ...(missing.length > 0 ? { expandedFolders: [...currentExpanded, ...missing] } : {})
        })
        setRevealPath(relPath)
        return
      }
      clearClosingTransition()
      setAutoFocusFilePath(options?.autoFocus ? relPath : null)
      setActiveFilePath(relPath)
      const ancestors = ancestorFolders(relPath)
      const missingAncestors = ancestors.filter((folder) => !currentExpanded.includes(folder))
      void updateSettings({
        activeFilePath: relPath,
        activeWorkspaceId: 'files',
        ...(missingAncestors.length > 0
          ? { expandedFolders: [...currentExpanded, ...missingAncestors] }
          : {})
      })
    },
    [clearClosingTransition, updateSettings]
  )

  const handleOpenProjectFile = useCallback(
    async (candidateRelPath: string): Promise<boolean> => {
      let match = findProjectFileNode(treeRef.current, candidateRelPath)
      if (!match) {
        try {
          const latestTree = await refreshTree()
          match = findProjectFileNode(latestTree, candidateRelPath)
        } catch {
          return false
        }
      }
      if (!match) return false
      selectFile(match.path)
      return true
    },
    [refreshTree, selectFile]
  )

  const handleSelectWorkspace = useCallback(
    (workspaceId: string): void => {
      void updateSettings({ activeWorkspaceId: workspaceId })
    },
    [updateSettings]
  )

  const handleSelectWorkspaceRef = useRef(handleSelectWorkspace)
  handleSelectWorkspaceRef.current = handleSelectWorkspace

  const getNavRouterDeps = useCallback(
    () => ({
      getCurrentWorkspaceId: () => effectiveWorkspaceIdRef.current,
      switchWorkspace: (workspaceId: string) => {
        handleSelectWorkspaceRef.current(workspaceId)
      },
      resolveCommand: resolveNavCommand
    }),
    [resolveNavCommand]
  )

  useEffect(() => {
    const offCommand = window.piframe.nav?.onCommand?.((cmd: HostNavigationCommand) => {
      if (cmd.kind === 'openFile') {
        void (async () => {
          try {
            let match =
              findNode(treeRef.current, cmd.relPath) ??
              findProjectFileNode(treeRef.current, cmd.relPath)
            if (!match) {
              const latestTree = await refreshTree()
              match =
                findNode(latestTree, cmd.relPath) ??
                findProjectFileNode(latestTree, cmd.relPath)
            }
            if (!match) {
              resolveNavCommand(cmd.requestId, {
                ok: false,
                error: `Path '${cmd.relPath}' was not found in the project.`
              })
              return
            }
            selectFile(match.path)
            resolveNavCommand(cmd.requestId, {
              ok: true,
              state: { path: match.path, kind: match.kind }
            })
          } catch (err) {
            resolveNavCommand(cmd.requestId, {
              ok: false,
              error: err instanceof Error ? err.message : String(err)
            })
          }
        })()
        return
      }

      if (cmd.kind === 'openWorkspace') {
        if (cmd.workspaceId === 'files') {
          handleSelectWorkspaceRef.current('files')
          resolveNavCommand(cmd.requestId, {
            ok: true,
            state: { workspaceId: 'files', label: 'Files' }
          })
          return
        }
        const ws = extensionsRef.current.findWorkspace(cmd.workspaceId)
        if (!ws) {
          resolveNavCommand(cmd.requestId, {
            ok: false,
            error: `Workspace '${cmd.workspaceId}' is not installed.`
          })
          return
        }
        if (hiddenRibbonWorkspaceSetRef.current.has(getRibbonWorkspaceKey(ws))) {
          resolveNavCommand(cmd.requestId, {
            ok: false,
            error: `Workspace '${ws.label}' is hidden from the ribbon.`
          })
          return
        }
        handleSelectWorkspaceRef.current(ws.id)
        resolveNavCommand(cmd.requestId, {
          ok: true,
          state: { workspaceId: ws.id, extensionId: ws.extensionId, label: ws.label }
        })
        return
      }

      if (cmd.kind === 'workspaceAction') {
        const ws = extensionsRef.current.workspaces.find(
          (item) => item.extensionId === cmd.extensionId && item.id === cmd.workspaceId
        )
        if (!ws) {
          resolveNavCommand(cmd.requestId, {
            ok: false,
            error: `Workspace '${cmd.extensionId}:${cmd.workspaceId}' is not installed.`
          })
          return
        }
        if (hiddenRibbonWorkspaceSetRef.current.has(getRibbonWorkspaceKey(ws))) {
          resolveNavCommand(cmd.requestId, {
            ok: false,
            error: `Workspace '${ws.label}' is hidden from the ribbon.`
          })
          return
        }
        void navRouterRef.current!.dispatchWorkspaceAction(cmd, getNavRouterDeps())
      }
    })
    return () => {
      offCommand?.()
    }
  }, [refreshTree, selectFile, resolveNavCommand, getNavRouterDeps])

  const handleHideRibbonWorkspace = useCallback(
    (workspaceKey: string): void => {
      const nextHidden = settings.hiddenRibbonWorkspaces.includes(workspaceKey)
        ? settings.hiddenRibbonWorkspaces
        : [...settings.hiddenRibbonWorkspaces, workspaceKey]
      const patch: Partial<ProjectSettings> = { hiddenRibbonWorkspaces: nextHidden }
      if (
        activeExtensionWorkspace &&
        getRibbonWorkspaceKey(activeExtensionWorkspace) === workspaceKey
      ) {
        patch.activeWorkspaceId = 'files'
      }
      void updateSettings(patch, 'project')
    },
    [settings.hiddenRibbonWorkspaces, activeExtensionWorkspace, updateSettings]
  )

  const handleShowAllHiddenRibbonWorkspaces = useCallback((): void => {
    if (settings.hiddenRibbonWorkspaces.length === 0) return
    void updateSettings({ hiddenRibbonWorkspaces: [] }, 'project')
  }, [settings.hiddenRibbonWorkspaces.length, updateSettings])

  const ribbonOrderSeqRef = useRef(0)
  const handleReorderRibbonWorkspaces = useCallback((ribbonWorkspaceOrder: string[]): void => {
    const seq = ++ribbonOrderSeqRef.current
    let previousOrder: string[] = []
    setSettings((current) => {
      previousOrder = current.ribbonWorkspaceOrder
      return { ...current, ribbonWorkspaceOrder }
    })
    void window.piframe.project
      .updateSettings({ ribbonWorkspaceOrder }, 'project')
      .then((persisted) => {
        if (seq !== ribbonOrderSeqRef.current) return
        setSettings((current) => ({
          ...current,
          ribbonWorkspaceOrder: persisted.ribbonWorkspaceOrder
        }))
      })
      .catch((err) => {
        if (seq !== ribbonOrderSeqRef.current) return
        setSettings((current) => ({ ...current, ribbonWorkspaceOrder: previousOrder }))
        setErrorBanner((err as Error).message)
      })
  }, [])

  const handleCreateFile = useCallback(
    async (parentRelPath: string, name: string): Promise<void> => {
      setBusy(true)
      setErrorBanner(null)
      try {
        const created = await window.piframe.files.createFile(parentRelPath, name, '')
        await refreshTree()
        selectFile(created.path, { autoFocus: true })
      } catch (err) {
        if (isLockedLayerError(err)) {
          openFileLayerPrompt({
            mode: 'unlock',
            targetPath: parentRelPath || name,
            onUnlocked: async () => {
              await handleCreateFile(parentRelPath, name)
            }
          })
          return
        }
        setErrorBanner((err as Error).message)
      } finally {
        setBusy(false)
      }
    },
    [refreshTree, selectFile, openFileLayerPrompt]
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
        setSessionFileOverrides((prev) => remapPathKeyedRecord(prev, relPath, renamed.path))
        setSettings((prev) => {
          const nextExpanded = remapPathList(prev.expandedFolders, relPath, renamed.path)
          return nextExpanded === prev.expandedFolders
            ? prev
            : { ...prev, expandedFolders: nextExpanded }
        })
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

  const handleDuplicate = useCallback(
    async (relPath: string): Promise<ProjectTreeNode | null> => {
      setBusy(true)
      setErrorBanner(null)
      try {
        const duplicated = await window.piframe.files.duplicate(relPath)
        await refreshTree()
        return duplicated
      } catch (err) {
        if (isLockedLayerError(err)) {
          openFileLayerPrompt({
            mode: 'unlock',
            targetPath: relPath,
            onUnlocked: async () => {
              const duplicated = await handleDuplicate(relPath)
              if (duplicated) {
                setPendingRename({
                  path: duplicated.path,
                  afterPath: relPath,
                  initialName: duplicated.name
                })
              }
            }
          })
          return null
        }
        setErrorBanner((err as Error).message)
        return null
      } finally {
        setBusy(false)
      }
    },
    [refreshTree, openFileLayerPrompt]
  )

  const handleDuplicateMany = useCallback(
    async (relPaths: string[]): Promise<ProjectTreeNode[]> => {
      if (relPaths.length === 0) return []
      setBusy(true)
      setErrorBanner(null)
      const created: ProjectTreeNode[] = []
      try {
        for (let i = 0; i < relPaths.length; i += 1) {
          const relPath = relPaths[i]!
          try {
            created.push(await window.piframe.files.duplicate(relPath))
          } catch (err) {
            if (isLockedLayerError(err)) {
              const remaining = relPaths.slice(i)
              openFileLayerPrompt({
                mode: 'unlock',
                targetPath: relPath,
                onUnlocked: async () => {
                  await handleDuplicateMany(remaining)
                }
              })
              return created
            }
            throw err
          }
        }
        await refreshTree()
        return created
      } catch (err) {
        if (created.length > 0) await refreshTree()
        setErrorBanner((err as Error).message)
        return created
      } finally {
        setBusy(false)
      }
    },
    [refreshTree, openFileLayerPrompt]
  )

  const handleCopyEntries = useCallback(
    async (sourceRelPaths: string[], targetFolderRelPath: string): Promise<ProjectTreeNode[]> => {
      if (sourceRelPaths.length === 0) return []
      setBusy(true)
      setErrorBanner(null)
      const copied: ProjectTreeNode[] = []
      try {
        for (let i = 0; i < sourceRelPaths.length; i += 1) {
          const sourceRelPath = sourceRelPaths[i]!
          try {
            copied.push(await window.piframe.files.copy(sourceRelPath, targetFolderRelPath))
          } catch (err) {
            if (isLockedLayerError(err)) {
              const remaining = sourceRelPaths.slice(i)
              openFileLayerPrompt({
                mode: 'unlock',
                targetPath: sourceRelPath,
                onUnlocked: async () => {
                  await handleCopyEntries(remaining, targetFolderRelPath)
                }
              })
              return copied
            }
            throw err
          }
        }
        await refreshTree()
        return copied
      } catch (err) {
        if (copied.length > 0) await refreshTree()
        setErrorBanner((err as Error).message)
        return copied
      } finally {
        setBusy(false)
      }
    },
    [refreshTree, openFileLayerPrompt]
  )

  const handleDeleteConfirmed = useCallback(
    async (nodes: ProjectTreeNode[]): Promise<void> => {
      if (nodes.length === 0) return
      setBusy(true)
      setErrorBanner(null)
      try {
        let activeDeleted = false
        for (const node of nodes) {
          await window.piframe.files.delete(node.path)
          setSessionFileOverrides((prev) => deletePathKeyedRecord(prev, node.path))
          setSettings((prev) => {
            const nextExpanded = deletePathList(prev.expandedFolders, node.path)
            return nextExpanded === prev.expandedFolders
              ? prev
              : { ...prev, expandedFolders: nextExpanded }
          })
          if (
            activeFileRef.current === node.path ||
            (activeFileRef.current && activeFileRef.current.startsWith(`${node.path}/`))
          ) {
            activeDeleted = true
          }
        }
        await refreshTree()
        if (activeDeleted) {
          beginCollapseTransition(null)
          setAutoFocusFilePath(null)
          setActiveFilePath(null)
          const patch: Partial<ProjectSettings> = {
            activeFilePath: null,
            ...(chatOpenRef.current ? {} : { chatOpen: true })
          }
          setSettings((prev) => ({ ...prev, ...patch }))
          void window.piframe.project.updateSettings(patch).catch(() => undefined)
        }
      } catch (err) {
        await refreshTree()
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
        setSessionFileOverrides((prev) => remapPathKeyedRecord(prev, sourceRelPath, moved.path))
        setSettings((prev) => {
          const nextExpanded = remapPathList(prev.expandedFolders, sourceRelPath, moved.path)
          return nextExpanded === prev.expandedFolders
            ? prev
            : { ...prev, expandedFolders: nextExpanded }
        })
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

  const handleMoveMany = useCallback(
    async (sourceRelPaths: string[], targetFolderRelPath: string): Promise<void> => {
      if (sourceRelPaths.length === 0) return
      setBusy(true)
      setErrorBanner(null)
      try {
        let nextActive = activeFileRef.current
        for (const sourceRelPath of sourceRelPaths) {
          const moved = await window.piframe.files.move(sourceRelPath, targetFolderRelPath)
          setSessionFileOverrides((prev) => remapPathKeyedRecord(prev, sourceRelPath, moved.path))
          setSettings((prev) => {
            const nextExpanded = remapPathList(prev.expandedFolders, sourceRelPath, moved.path)
            return nextExpanded === prev.expandedFolders
              ? prev
              : { ...prev, expandedFolders: nextExpanded }
          })
          if (nextActive === sourceRelPath) {
            nextActive = moved.path
          } else if (nextActive && nextActive.startsWith(`${sourceRelPath}/`)) {
            nextActive = `${moved.path}${nextActive.slice(sourceRelPath.length)}`
          }
        }
        await refreshTree()
        if (nextActive && nextActive !== activeFileRef.current) {
          selectFile(nextActive)
        }
      } catch (err) {
        await refreshTree()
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
        if (isLockedLayerError(err)) {
          openFileLayerPrompt({
            mode: 'unlock',
            targetPath: targetFolderRelPath || null,
            onUnlocked: async () => {
              await handleImportDropped(targetFolderRelPath, files)
            }
          })
          return
        }
        setErrorBanner((err as Error).message)
      } finally {
        setBusy(false)
      }
    },
    [refreshTree, selectFile, openFileLayerPrompt]
  )

  const handleRunNodeContextAction = useCallback(
    async (actionId: string, node: ProjectTreeNode): Promise<void> => {
      setBusy(true)
      setErrorBanner(null)
      try {
        const result = await window.piframe.project.runNodeContextAction(actionId, node.path)
        if (result.status === 'needs_auth') {
          openFileLayerPrompt({
            mode: result.mode,
            targetPath: node.path,
            ...(result.reason ? { reason: result.reason } : {}),
            onUnlocked: async () => {
              await handleRunNodeContextAction(actionId, node)
            }
          })
          return
        }
        if (result.status === 'error') {
          setErrorBanner(result.message)
          return
        }
        await refreshTree()
        if (result.openPath) {
          selectFile(result.openPath)
          if (!result.renamePath) {
            setRevealPath(result.openPath)
          }
        }
        if (result.renamePath) {
          setPendingRename({ path: result.renamePath })
        }
      } catch (err) {
        setErrorBanner((err as Error).message)
      } finally {
        setBusy(false)
      }
    },
    [refreshTree, selectFile, openFileLayerPrompt]
  )

  const handleRunBatchNodeContextAction = useCallback(
    async (items: Array<{ actionId: string; node: ProjectTreeNode }>): Promise<void> => {
      if (items.length === 0) return
      setBusy(true)
      setErrorBanner(null)
      try {
        for (let i = 0; i < items.length; i += 1) {
          const { actionId, node } = items[i]!
          const result = await window.piframe.project.runNodeContextAction(actionId, node.path)
          if (result.status === 'needs_auth') {
            const remaining = items.slice(i)
            openFileLayerPrompt({
              mode: result.mode,
              targetPath: node.path,
              ...(result.reason ? { reason: result.reason } : {}),
              onUnlocked: async () => {
                await handleRunBatchNodeContextAction(remaining)
              }
            })
            return
          }
          if (result.status === 'error') {
            setErrorBanner(result.message)
            break
          }
        }
        await refreshTree()
      } catch (err) {
        await refreshTree()
        setErrorBanner((err as Error).message)
      } finally {
        setBusy(false)
      }
    },
    [refreshTree, openFileLayerPrompt]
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

  const displayedFilePath =
    activeFilePath ?? (isFilesNoFile ? (closingCenter?.filePath ?? null) : null)

  const displayedNode = useMemo(
    () => (displayedFilePath ? findNode(tree, displayedFilePath) : null),
    [tree, displayedFilePath]
  )

  const activeNodeLocked = Boolean(
    activeFilePath !== null
      ? displayedNode?.kind === 'file' && displayedNode.protected && fileLayerStatus?.locked
      : isFilesNoFile && closingCenter?.locked
  )

  const fileLayerPrompt = useMemo(() => {
    if (
      !fileLayerStatus?.registered ||
      !fileLayerStatus.extensionId ||
      !fileLayerStatus.promptEntryUrl
    ) {
      return null
    }
    return {
      extensionId: fileLayerStatus.extensionId,
      label: fileLayerStatus.label ?? 'File Layer',
      entryUrl: fileLayerStatus.promptEntryUrl
    }
  }, [fileLayerStatus])

  const requestFileLayerAuth = useCallback(
    async (opts?: { mode?: 'unlock' | 'setup'; reason?: string }): Promise<boolean> => {
      const status =
        (await window.piframe.project.getFileLayerStatus?.().catch(() => null)) ??
        fileLayerStatusRef.current
      if (!mountedRef.current) {
        return false
      }
      if (!status?.registered || !status.extensionId || !status.promptEntryUrl) {
        return false
      }
      const mode: 'unlock' | 'setup' = opts?.mode ?? (status.initialized ? 'unlock' : 'setup')
      if (mode === 'unlock' && status.initialized && !status.locked) {
        setFileLayerStatus(status)
        return true
      }
      setFileLayerStatus(status)
      return await new Promise<boolean>((resolve) => {
        let settled = false
        const resolveOnce = (value: boolean): void => {
          if (settled) return
          settled = true
          resolve(value)
        }
        const cancelCurrent = (): void => {
          resolveOnce(false)
        }
        openFileLayerPrompt(
          {
            mode,
            ...(opts?.reason ? { reason: opts.reason } : {}),
            onUnlocked: () => {
              if (pendingFileLayerCancelRef.current === cancelCurrent) {
                pendingFileLayerCancelRef.current = null
              }
              resolveOnce(true)
            }
          },
          cancelCurrent
        )
      })
    },
    [openFileLayerPrompt]
  )

  const fileLayerApi = useMemo<ExtensionFileLayerApi>(
    () => ({
      getStatus: async () =>
        (await window.piframe.project.getFileLayerStatus?.()) ?? {
          registered: false,
          extensionId: null,
          label: null,
          initialized: false,
          locked: false,
          promptEntryUrl: null,
          protectedFileCount: 0
        },
      onStatusChanged: (cb) => window.piframe.project.onFileLayerStatusChanged?.(cb) ?? (() => {}),
      requestAuth: requestFileLayerAuth,
      lock: async () => {
        await window.piframe.project.lockFileLayer?.()
      }
    }),
    [requestFileLayerAuth]
  )

  const handleOpenWorkspace = useCallback(
    (extensionId: string, workspaceId: string): void => {
      if (workspaceId === 'files') {
        void updateSettings({ activeWorkspaceId: 'files' })
        return
      }
      const target = extensions.workspaces.find(
        (ws) => ws.extensionId === extensionId && ws.id === workspaceId
      )
      if (!target || hiddenRibbonWorkspaceSet.has(getRibbonWorkspaceKey(target))) return
      void updateSettings({ activeWorkspaceId: target.id })
    },
    [extensions.workspaces, hiddenRibbonWorkspaceSet, updateSettings]
  )

  const modalFileLayerPromptContext = useMemo<FileLayerPromptContext | null>(() => {
    if (!pendingFileLayerPrompt || !fileLayerPrompt) return null
    const promptState = pendingFileLayerPrompt
    return {
      kind: 'fileLayerPrompt',
      extensionId: fileLayerPrompt.extensionId,
      mode: promptState.mode,
      projectPath: project.path,
      targetPath: promptState.targetPath ?? null,
      ...(promptState.reason ? { reason: promptState.reason } : {}),
      theme: themeState,
      rpc: createExtensionRpcApi(fileLayerPrompt.extensionId),
      onComplete: () => {
        if (pendingFileLayerIdRef.current !== promptState.id) return
        clearFileLayerPrompt(promptState.id)
        void window.piframe.project
          .getFileLayerStatus?.()
          .then((status) => {
            if (status) setFileLayerStatus(status)
          })
          .catch(() => undefined)
        if (promptState.onUnlocked) {
          void promptState.onUnlocked()
        }
      },
      onCancel: () => {
        dismissFileLayerPrompt(promptState.id)
      }
    }
  }, [
    pendingFileLayerPrompt,
    fileLayerPrompt,
    project.path,
    themeState,
    clearFileLayerPrompt,
    dismissFileLayerPrompt
  ])

  const activeFileHandler = useMemo(
    () =>
      extensions.findFileHandler(
        displayedFilePath,
        displayedFilePath ? (sessionFileOverrides[displayedFilePath] ?? null) : null
      ),
    [extensions, displayedFilePath, sessionFileOverrides]
  )

  const getFileHandlersForPath = useCallback(
    (relPath: string) => extensions.findFileHandlers(relPath).handlers,
    [extensions]
  )

  const openWithResolution = useMemo(
    () =>
      pendingOpenWith
        ? extensions.findFileHandlers(
            pendingOpenWith.path,
            sessionFileOverrides[pendingOpenWith.path] ?? null
          )
        : null,
    [pendingOpenWith, extensions, sessionFileOverrides]
  )

  const handleOpenWithConfirm = useCallback(
    (node: ProjectTreeNode, handlerKey: string, setAsDefault: boolean): void => {
      const resolution = extensions.findFileHandlers(node.path)
      if (setAsDefault && resolution.overrideTarget) {
        const nextOverrides = {
          ...settings.fileHandlerOverrides,
          [resolution.overrideTarget.key]: handlerKey
        }
        setSessionFileOverrides((prev) => {
          if (!(node.path in prev)) return prev
          const next = { ...prev }
          delete next[node.path]
          return next
        })
        void updateSettings({ fileHandlerOverrides: nextOverrides }, 'project')
      } else {
        setSessionFileOverrides((prev) => ({
          ...prev,
          [node.path]: handlerKey
        }))
      }
      selectFile(node.path)
    },
    [extensions, settings.fileHandlerOverrides, updateSettings, selectFile]
  )

  const workspaceThemeListeners = useRef(new Set<(theme: ThemeState) => void>())
  const workspaceTextScaleListeners = useRef(new Set<(scale: number) => void>())

  const prevWorkspaceTheme = useRef(themeState)
  useEffect(() => {
    if (
      prevWorkspaceTheme.current.theme === themeState.theme &&
      prevWorkspaceTheme.current.effectiveAppearance === themeState.effectiveAppearance &&
      prevWorkspaceTheme.current.reducedTransparency === themeState.reducedTransparency
    ) {
      return
    }
    prevWorkspaceTheme.current = themeState
    for (const listener of workspaceThemeListeners.current) {
      try {
        listener(themeState)
      } catch {
        // Isolate extension listener failures.
      }
    }
  }, [themeState])

  const prevWorkspaceTextScale = useRef(settings.textScale)
  useEffect(() => {
    if (prevWorkspaceTextScale.current === settings.textScale) return
    prevWorkspaceTextScale.current = settings.textScale
    for (const listener of workspaceTextScaleListeners.current) {
      try {
        listener(settings.textScale)
      } catch {
        // Isolate extension listener failures.
      }
    }
  }, [settings.textScale])

  const makeWorkspaceContext = useCallback(
    (ws: PiframeWorkspaceContribution): WorkspaceExtensionContext => ({
      kind: 'workspace',
      extensionId: ws.extensionId,
      workspaceId: ws.id,
      projectPath: project.path,
      theme: themeState,
      textScale: settings.textScale,
      project: {
        getTree: () => window.piframe.project.getTree(),
        watch: (handler) => window.piframe.project.watch(handler)
      },
      files: filesApi,
      rpc: createExtensionRpcApi(ws.extensionId),
      settings: createExtensionSettingsApi(ws.extensionId),
      services: servicesApi,
      fileLayer: fileLayerApi,
      navigation: {
        onNavigate: (handler) =>
          navRouterRef.current!.registerHandler(ws.extensionId, ws.id, handler)
      },
      chat: {
        askAbout: handleAskAbout,
        openChat: () => {
          if (!settings.chatOpen) void updateSettings({ chatOpen: true })
        }
      },
      onThemeChange: (handler) => {
        workspaceThemeListeners.current.add(handler)
        return () => {
          workspaceThemeListeners.current.delete(handler)
        }
      },
      onTextScaleChange: (handler) => {
        workspaceTextScaleListeners.current.add(handler)
        return () => {
          workspaceTextScaleListeners.current.delete(handler)
        }
      },
      onUpdateTextScale: (textScale) => {
        void updateSettings({ textScale })
      },
      onRevealInFinder: (relPath) => {
        void window.piframe.files.revealInFinder(relPath)
      },
      onOpenExternal: (url) => window.piframe.app.openExternal(url),
      onSelectFile: selectFile,
      onOpenWorkspace: handleOpenWorkspace,
      onOpenSettings: (tab = 'extensions') => onSetSettingsModal({ open: true, tab })
    }),
    [
      project.path,
      themeState,
      settings.textScale,
      filesApi,
      servicesApi,
      fileLayerApi,
      handleAskAbout,
      settings.chatOpen,
      updateSettings,
      selectFile,
      handleOpenWorkspace,
      onSetSettingsModal
    ]
  )

  const workspaceContextsById = useMemo(() => {
    const map = new Map<string, WorkspaceExtensionContext>()
    for (const ws of mountedExtensionWorkspaces) {
      map.set(ws.id, makeWorkspaceContext(ws))
    }
    return map
  }, [mountedExtensionWorkspaces, makeWorkspaceContext])

  const visibleTitleBarItems = useMemo(
    () => filterTitleBarItemsForWindow(extensions.titleBarItems, windowContext.isSecondaryWindow),
    [extensions.titleBarItems, windowContext.isSecondaryWindow]
  )

  const makeTitleBarItemContext = useCallback(
    (item: PiframeTitleBarItemContribution): TitleBarItemExtensionContext => ({
      kind: 'titleBarItem',
      extensionId: item.extensionId,
      itemId: item.id,
      windowId: windowContext.windowId,
      isMainWindow: !windowContext.isSecondaryWindow,
      projectPath: project.path,
      theme: themeState,
      rpc: createExtensionRpcApi(item.extensionId),
      settings: createExtensionSettingsApi(item.extensionId),
      services: servicesApi,
      onThemeChange: (handler) => {
        workspaceThemeListeners.current.add(handler)
        return () => {
          workspaceThemeListeners.current.delete(handler)
        }
      },
      onOpenWorkspace: handleOpenWorkspace,
      onOpenSettings: (tab = 'extensions') => onSetSettingsModal({ open: true, tab }),
      onOpenExternal: (url) => window.piframe.app.openExternal(url)
    }),
    [
      windowContext.windowId,
      windowContext.isSecondaryWindow,
      project.path,
      themeState,
      servicesApi,
      handleOpenWorkspace,
      onSetSettingsModal
    ]
  )

  const needsInitialTrustPrompt =
    !chat.loading &&
    chat.piEnvironment.agentDir.length > 0 &&
    chat.piEnvironment.trust.state !== 'approved' &&
    chat.piEnvironment.trust.state !== 'denied'

  const handleInitialTrustDecision = useCallback(
    async (decision: 'approved' | 'denied'): Promise<void> => {
      setTrustDecisionBusy(true)
      try {
        await chat.setProjectTrust(decision)
        await extensions.refresh()
      } finally {
        setTrustDecisionBusy(false)
      }
    },
    [chat, extensions]
  )

  const deleteRequest: ConfirmRequest | null =
    pendingDelete && pendingDelete.length > 0
      ? pendingDelete.length === 1
        ? {
            title:
              pendingDelete[0]!.kind === 'folder' ? 'Delete this folder?' : 'Delete this file?',
            detail:
              pendingDelete[0]!.kind === 'folder'
                ? `“${pendingDelete[0]!.name}” and everything inside it will be permanently deleted from disk.`
                : `“${pendingDelete[0]!.name}” will be permanently deleted from disk.`,
            confirmLabel: 'Delete',
            cancelLabel: 'Cancel',
            danger: true
          }
        : {
            title: `Delete ${pendingDelete.length} items?`,
            detail: `${pendingDelete.length} selected items will be permanently deleted from disk.`,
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
        project={project}
        activeTitle={activeTitle}
        chatOpen={effectiveChatOpen}
        chatToggleDisabled={isFilesNoFile}
        onToggleChat={() => void updateSettings({ chatOpen: !settings.chatOpen })}
        onOpenUpdateSettings={() => onSetSettingsModal({ open: true, tab: 'updates' })}
        titleBarItems={visibleTitleBarItems}
        buildTitleBarItemContext={makeTitleBarItemContext}
      />

      {errorBanner && (
        <Banner tone="err" variant="bar" onDismiss={() => setErrorBanner(null)}>
          {errorBanner}
        </Banner>
      )}

      <div className="body" data-chat-open={String(effectiveChatOpen)}>
        <LeftRibbon
          activeWorkspaceId={effectiveWorkspaceId}
          workspaces={extensions.workspaces}
          hiddenWorkspaceKeys={settings.hiddenRibbonWorkspaces}
          workspaceOrder={settings.ribbonWorkspaceOrder}
          onSelectWorkspace={handleSelectWorkspace}
          onReorderWorkspaces={handleReorderRibbonWorkspaces}
          onOpenInNewWindow={(workspaceId) =>
            void window.piframe.app.openWorkspaceWindow?.(workspaceId)
          }
          onHideWorkspace={handleHideRibbonWorkspace}
          onShowAllHidden={handleShowAllHiddenRibbonWorkspaces}
          onOpenSettings={() => onSetSettingsModal({ open: true, tab: 'providers' })}
        />

        <div
          className="piframe-files-sidebar-host"
          data-active={String(effectiveWorkspaceId === 'files')}
          inert={effectiveWorkspaceId !== 'files'}
          aria-hidden={effectiveWorkspaceId !== 'files'}
        >
          <FileTreeSidebar
            project={project}
            recentProjects={recentProjects}
            tree={tree}
            showHiddenFiles={settings.showHiddenFiles}
            expandedFolders={settings.expandedFolders}
            onExpandedFoldersChange={(expandedFolders) => void updateSettings({ expandedFolders })}
            activeFilePath={activeFilePath}
            width={settings.sidebarWidth}
            busy={busy}
            onWidthChange={(sidebarWidth) => persistWidthDebounced({ sidebarWidth })}
            onSelectFile={selectFile}
            onCreateFile={handleCreateFile}
            onCreateFolder={handleCreateFolder}
            onRename={handleRename}
            onDuplicate={handleDuplicate}
            onDuplicateMany={handleDuplicateMany}
            onCopyEntries={handleCopyEntries}
            pendingRename={pendingRename}
            onPendingRenameConsumed={() => setPendingRename(null)}
            revealPath={revealPath}
            onRevealPathConsumed={() => setRevealPath(null)}
            onDelete={(node) => setPendingDelete([node])}
            onDeleteMany={(nodes) => setPendingDelete(nodes)}
            onMove={handleMove}
            onMoveMany={handleMoveMany}
            onRevealInFinder={(relPath) => void window.piframe.files.revealInFinder(relPath)}
            onImportDropped={handleImportDropped}
            onPickProject={() => void onPickProject()}
            onSelectProject={(path) => void onSelectProject(path)}
            getFileHandlers={getFileHandlersForPath}
            onOpenWith={(node) => setPendingOpenWith(node)}
            onLoadNodeContextActions={(node) =>
              window.piframe.project.getNodeContextActions?.(node.path) ?? Promise.resolve([])
            }
            onRunNodeContextAction={(actionId, node) =>
              void handleRunNodeContextAction(actionId, node)
            }
            onRunBatchNodeContextAction={(items) =>
              void handleRunBatchNodeContextAction(items)
            }
          />
        </div>

        <div className="piframe-main-stage">
          <div className="piframe-main-row" data-files-no-file={String(isFilesNoFile)}>
            <div
              ref={centerColumnRef}
              className="piframe-center-column"
              data-collapsed={String(isFilesNoFile)}
              data-closing={String(Boolean(closingCenter && isFilesNoFile))}
              inert={isFilesNoFile}
              aria-hidden={isFilesNoFile}
              style={
                closingCenter && isFilesNoFile
                  ? ({ '--collapse-from-width': `${closingCenter.width}px` } as CSSProperties)
                  : undefined
              }
            >
              <div className="piframe-workspace-stage">
                <div
                  className="piframe-space-host"
                  data-active={String(effectiveWorkspaceId === 'files')}
                  inert={effectiveWorkspaceId !== 'files'}
                  aria-hidden={effectiveWorkspaceId !== 'files'}
                >
                  <WorkspaceView
                    projectPath={project.path}
                    activeFilePath={displayedFilePath}
                    autoFocus={activeFilePath !== null && autoFocusFilePath === activeFilePath}
                    activeNodeLocked={activeNodeLocked}
                    fileLayerPrompt={fileLayerPrompt}
                    onFileLayerUnlocked={() => {
                      void window.piframe.project
                        .getFileLayerStatus?.()
                        .then((status) => {
                          if (status) setFileLayerStatus(status)
                        })
                        .catch(() => undefined)
                    }}
                    themeState={themeState}
                    textScale={settings.textScale}
                    fileHandler={activeFileHandler}
                    extensionsLoading={extensions.loading}
                    externalChangeVersion={externalChangeVersion}
                    onAskAbout={handleAskAbout}
                    onUpdateTextScale={(textScale) => void updateSettings({ textScale })}
                    onRevealInFinder={(relPath) =>
                      void window.piframe.files.revealInFinder(relPath)
                    }
                    onDeleteFile={handleDeleteActiveFile}
                    onCloseFile={handleCloseFile}
                    onOpenSettings={(tab = 'extensions') =>
                      onSetSettingsModal({ open: true, tab })
                    }
                  />
                </div>

                {mountedExtensionWorkspaces.map((ws) => {
                  const wsCtx = workspaceContextsById.get(ws.id)
                  if (!wsCtx) return null
                  const isWsActive = effectiveWorkspaceId === ws.id
                  return (
                    <div
                      key={`space:${ws.extensionId}:${ws.id}:${project.path}`}
                      className="piframe-space-host"
                      data-active={String(isWsActive)}
                      inert={!isWsActive}
                      aria-hidden={!isWsActive}
                    >
                      <main
                        className="workspace-pane workspace-extension-pane"
                        aria-label={ws.label}
                      >
                        <ExtensionMount
                          entryUrl={ws.entryUrl}
                          label={ws.label}
                          context={wsCtx}
                          mountKey={`ws:${ws.extensionId}:${ws.id}:${project.path}`}
                          className="workspace-extension-mount"
                          onLoadError={(message) => {
                            navRouterRef.current!.notifyLoadError(
                              ws.extensionId,
                              ws.id,
                              message,
                              getNavRouterDeps()
                            )
                          }}
                        />
                      </main>
                    </div>
                  )
                })}
              </div>
            </div>

            <div
              className="piframe-chat-host"
              data-open={String(effectiveChatOpen)}
              data-expanded={String(isFilesNoFile)}
              inert={!effectiveChatOpen}
              aria-hidden={!effectiveChatOpen}
            >
              <SideChatPanel
                projectPath={project.path}
                visible={effectiveChatOpen}
                width={settings.chatWidth}
                expanded={isFilesNoFile}
                sessionsWidth={settings.sessionsWidth}
                textScale={settings.textScale}
                chat={chat}
                voiceProvider={settings.voiceProvider}
                voiceModel={settings.voiceModel}
                voiceId={settings.voiceId}
                dictationProvider={settings.dictationProvider}
                dictationModel={settings.dictationModel}
                quote={quote}
                extensions={extensions}
                themeState={themeState}
                onQuoteClear={() => setQuote(null)}
                onAskAbout={handleAskAbout}
                onWidthChange={(chatWidth) => persistWidthDebounced({ chatWidth })}
                onSessionsWidthChange={(sessionsWidth) => persistWidthDebounced({ sessionsWidth })}
                onOpenSettings={(tab = 'providers') => onSetSettingsModal({ open: true, tab })}
                onOpenProjectFile={handleOpenProjectFile}
              />
            </div>
          </div>

          <TerminalPanel
            projectPath={project.path}
            visible={settings.terminalOpen}
            height={settings.terminalHeight}
            themeState={themeState}
            textScale={settings.textScale}
            onHeightChange={(terminalHeight) => persistWidthDebounced({ terminalHeight })}
            onHide={() => void updateSettings({ terminalOpen: false })}
          />
        </div>
      </div>

      {pendingOpenWith &&
        openWithResolution &&
        openWithResolution.handlers.length > 1 &&
        openWithResolution.overrideTarget && (
          <OpenWithDialog
            fileName={pendingOpenWith.name}
            handlers={openWithResolution.handlers}
            activeHandlerKey={
              openWithResolution.active ? getFileHandlerKey(openWithResolution.active) : null
            }
            defaultHandlerKey={
              openWithResolution.defaultHandler
                ? getFileHandlerKey(openWithResolution.defaultHandler)
                : null
            }
            overrideTargetLabel={openWithResolution.overrideTarget.label}
            onConfirm={(handlerKey, setAsDefault) => {
              const target = pendingOpenWith
              setPendingOpenWith(null)
              handleOpenWithConfirm(target, handlerKey, setAsDefault)
            }}
            onCancel={() => setPendingOpenWith(null)}
          />
        )}

      {needsInitialTrustPrompt && (
        <ProjectTrustDialog
          projectName={project.name}
          projectPath={project.path}
          detectedPaths={chat.piEnvironment.trust.detectedPaths}
          busy={trustDecisionBusy}
          onTrust={() => void handleInitialTrustDecision('approved')}
          onDecline={() => void handleInitialTrustDecision('denied')}
        />
      )}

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

      {pendingFileLayerPrompt &&
        fileLayerPrompt &&
        modalFileLayerPromptContext &&
        createPortal(
          <div
            className="dialog-backdrop"
            role="presentation"
            onPointerDown={(event) => {
              if (event.target === event.currentTarget) {
                event.preventDefault()
                dismissFileLayerPrompt()
              }
            }}
          >
            <div
              className="dialog file-layer-prompt-dialog"
              role="dialog"
              aria-modal="true"
              aria-label={fileLayerPrompt.label}
            >
              <ExtensionMount
                entryUrl={fileLayerPrompt.entryUrl}
                label={fileLayerPrompt.label}
                context={modalFileLayerPromptContext}
                mountKey={`modal:${fileLayerPrompt.extensionId}:${pendingFileLayerPrompt.id}:${pendingFileLayerPrompt.mode}:${pendingFileLayerPrompt.targetPath ?? ''}`}
                className="file-layer-prompt-modal-mount"
              />
            </div>
          </div>,
          document.body
        )}

      {settingsModal.open && (
        <SettingsModal
          initialTab={settingsModal.tab}
          projectPath={project.path}
          settings={settings}
          theme={themeState.theme}
          themeState={themeState}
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
