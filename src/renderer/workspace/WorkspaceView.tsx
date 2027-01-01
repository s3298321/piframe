/**
 * Minimal WorkspaceView — delegates opening files strictly to installed Pi+piframe
 * extension `fileHandlers` while owning the standardized top FilePaneHeader
 * (filename, extension badge, status, custom extension actions slot, three-dot
 * menu with Reveal in Finder + Delete, and Close button).
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX } from 'react'
import type {
  ChatQuote,
  PiframeFileHandlerContribution,
  SettingsTabId,
  ThemeState,
  ProjectWatchEvent
} from '@shared/types'
import { Button, FilePaneHeader, Icon, StateCard, type MenuItem } from '@piframe/ui/react'
import {
  createExtensionFilesApi,
  createExtensionRpcApi,
  createExtensionSettingsApi,
  ExtensionMount,
  type ExtensionModuleLoader,
  type FileHandlerContext,
  type FileHandlerHeaderApi,
  type FileHandlerHeaderMenuItem,
  type FileLayerPromptContext
} from '../extensions/ExtensionHost'
import './workspace.css'

export interface WorkspaceViewProps {
  projectPath: string
  activeFilePath: string | null
  autoFocus?: boolean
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
  onDeleteFile?: (relPath: string) => void
  onCloseFile?: () => void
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

type StatusState = { text: string; tone: 'muted' | 'dirty' | 'err' }
type ExtensionMenuSource = FileHandlerHeaderMenuItem[] | (() => FileHandlerHeaderMenuItem[])

const NOOP_UPDATE_SCALE = (): void => {}

export function WorkspaceView({
  projectPath,
  activeFilePath,
  autoFocus = false,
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
  onDeleteFile,
  onCloseFile,
  onOpenSettings,
  moduleLoader
}: WorkspaceViewProps): JSX.Element {
  const filesApi = useMemo(
    () =>
      createExtensionFilesApi(activeFilePath ? { sourceFilePath: activeFilePath } : undefined),
    [activeFilePath]
  )

  const mountIdentity = activeFilePath
    ? `${!activeNodeLocked && fileHandler ? `${fileHandler.extensionId}:${fileHandler.id}` : 'core'}:${activeFilePath}`
    : ''
  const currentIdentityRef = useRef(mountIdentity)
  currentIdentityRef.current = mountIdentity

  const [badgeState, setBadgeState] = useState<{ identity: string; value: string | null }>({
    identity: '',
    value: null
  })
  const [statusState, setStatusState] = useState<{ identity: string; value: StatusState | null }>({
    identity: '',
    value: null
  })
  const [menuRevision, setMenuRevision] = useState(0)

  const menuSourceRef = useRef<{ identity: string; source: ExtensionMenuSource }>({
    identity: '',
    source: []
  })
  const customActionsHostRef = useRef<HTMLDivElement | null>(null)

  const extActionsEl = useMemo(() => {
    const el = document.createElement('div')
    el.className = 'pf-pane-ext-actions-inner'
    return el
  }, [mountIdentity])

  useLayoutEffect(() => {
    const host = customActionsHostRef.current
    if (!host) return
    host.replaceChildren(extActionsEl)
    return () => {
      if (extActionsEl.parentNode === host) {
        host.removeChild(extActionsEl)
      }
    }
  }, [extActionsEl, activeFilePath, activeNodeLocked, fileHandler, extensionsLoading])

  const headerApi = useMemo<FileHandlerHeaderApi>(() => {
    const identity = mountIdentity
    return {
      actionsEl: extActionsEl,
      setBadge: (label) => {
        if (identity !== currentIdentityRef.current) return
        const next = label && label.trim().length > 0 ? label.trim() : null
        setBadgeState((prev) =>
          prev.identity === identity && prev.value === next ? prev : { identity, value: next }
        )
      },
      setStatus: (text, tone = 'muted') => {
        if (identity !== currentIdentityRef.current) return
        const next = text && text.trim().length > 0 ? { text, tone } : null
        setStatusState((prev) => {
          if (prev.identity === identity) {
            if (prev.value === null && next === null) return prev
            if (prev.value && next && prev.value.text === next.text && prev.value.tone === next.tone) {
              return prev
            }
          }
          return { identity, value: next }
        })
      },
      setMenuItems: (items) => {
        if (identity !== currentIdentityRef.current) return
        menuSourceRef.current = { identity, source: items }
        setMenuRevision((r) => r + 1)
      }
    }
  }, [extActionsEl, mountIdentity])

  const activeBadge = badgeState.identity === mountIdentity ? badgeState.value : null
  const activeStatus = statusState.identity === mountIdentity ? statusState.value : null

  const bumpMenuRevision = useCallback((): void => {
    setMenuRevision((r) => r + 1)
  }, [])

  const resolvedMenuItems = useMemo<MenuItem[]>(() => {
    if (!activeFilePath) return []
    const items: MenuItem[] = []
    const hasMatchingExtMenu =
      !activeNodeLocked &&
      Boolean(fileHandler) &&
      menuSourceRef.current.identity === mountIdentity

    if (hasMatchingExtMenu) {
      const source = menuSourceRef.current.source
      const isGetter = typeof source === 'function'
      let rawExtItems: FileHandlerHeaderMenuItem[] = []
      try {
        rawExtItems = isGetter ? source() : source
      } catch {
        rawExtItems = []
      }
      for (const item of rawExtItems) {
        const originalOnSelect = item.onSelect
        items.push({
          id: item.id,
          label: item.label,
          icon: item.icon ? <Icon name={item.icon} size={14} /> : undefined,
          hint: item.hint,
          checked: item.checked,
          checkType: item.checkType,
          hideCheck: item.hideCheck,
          closeOnSelect: item.closeOnSelect,
          disabled: item.disabled,
          danger: item.danger,
          separatorBefore: item.separatorBefore,
          className: item.className,
          onSelect: () => {
            originalOnSelect()
            if (isGetter || item.closeOnSelect === false) {
              bumpMenuRevision()
            }
          }
        })
      }
    }

    const hasExtItems = items.length > 0
    items.push({
      id: 'piframe:reveal-in-finder',
      label: 'Reveal in Finder',
      icon: <Icon name="folderOpen" size={14} />,
      separatorBefore: hasExtItems,
      onSelect: () => onRevealInFinder(activeFilePath)
    })

    if (onDeleteFile) {
      items.push({
        id: 'piframe:delete-file',
        label: 'Delete',
        icon: <Icon name="trash" size={14} />,
        danger: true,
        separatorBefore: true,
        onSelect: () => onDeleteFile(activeFilePath)
      })
    }

    return items
  }, [
    activeFilePath,
    activeNodeLocked,
    bumpMenuRevision,
    fileHandler,
    menuRevision,
    mountIdentity,
    onDeleteFile,
    onRevealInFinder
  ])

  const externalChangeListeners = useRef(new Set<() => void>())
  const themeListeners = useRef(new Set<(theme: ThemeState) => void>())
  const textScaleListeners = useRef(new Set<(scale: number) => void>())
  const projectChangeUnsubsRef = useRef(new Set<() => void>())
  const isUnmountedRef = useRef(false)

  useEffect(() => {
    isUnmountedRef.current = false
    return () => {
      isUnmountedRef.current = true
    }
  }, [])

  useEffect(() => {
    const unsubs = projectChangeUnsubsRef.current
    return () => {
      for (const unsub of [...unsubs]) {
        try {
          unsub()
        } catch {
          // Isolate extension listener cleanup failures.
        }
      }
      unsubs.clear()
    }
  }, [mountIdentity])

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
    const identity = mountIdentity
    return {
      kind: 'fileHandler',
      extensionId: fileHandler.extensionId,
      projectPath,
      filePath: activeFilePath,
      autoFocus,
      externalChangeVersion,
      theme: themeState,
      textScale,
      files: filesApi,
      rpc: createExtensionRpcApi(fileHandler.extensionId),
      settings: createExtensionSettingsApi(fileHandler.extensionId),
      header: headerApi,
      chat: {
        askAbout: onAskAbout
      },
      onExternalChange: (handler) => {
        externalChangeListeners.current.add(handler)
        return () => {
          externalChangeListeners.current.delete(handler)
        }
      },
      onProjectChange: (handler) => {
        if (
          isUnmountedRef.current ||
          identity !== currentIdentityRef.current ||
          typeof window.piframe?.project?.watch !== 'function'
        ) {
          return () => {}
        }
        let active = true
        const guardedHandler = (event: ProjectWatchEvent): void => {
          if (!active) return
          try {
            handler(event)
          } catch {
            // Isolate extension listener failures.
          }
        }
        const rawUnsub = window.piframe.project.watch(guardedHandler)
        const cleanup = (): void => {
          if (!active) return
          active = false
          projectChangeUnsubsRef.current.delete(cleanup)
          try {
            rawUnsub()
          } catch {
            // Isolate extension listener cleanup failures.
          }
        }
        projectChangeUnsubsRef.current.add(cleanup)
        return cleanup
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
    autoFocus,
    fileHandler,
    mountIdentity,
    projectPath,
    externalChangeVersion,
    themeState,
    textScale,
    filesApi,
    headerApi,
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
      projectPath,
      targetPath: activeFilePath,
      theme: themeState,
      rpc: createExtensionRpcApi(fileLayerPrompt.extensionId),
      onComplete: () => {
        onFileLayerUnlocked?.()
      }
    }
  }, [activeFilePath, activeNodeLocked, fileLayerPrompt, projectPath, themeState, onFileLayerUnlocked])

  if (!activeFilePath) {
    return <main className="workspace-pane workspace-empty-state" aria-label="Workspace" />
  }

  const headerNode = (
    <FilePaneHeader
      title={fileDisplayName(activeFilePath)}
      titleTooltip={activeFilePath}
      badge={activeBadge ?? undefined}
      status={activeStatus?.text}
      statusTone={activeStatus?.tone ?? 'muted'}
      customActionsRef={customActionsHostRef}
      menuItems={resolvedMenuItems}
      menuHeading="File options"
      menuLabel="File options"
      menuTooltip="File options"
      onMenuOpenChange={(open) => {
        if (open) bumpMenuRevision()
      }}
      onClose={onCloseFile}
      closeLabel="Close file"
      closeTooltip="Close file"
    />
  )

  if (activeNodeLocked) {
    return (
      <main className="workspace-pane workspace-locked-state" aria-label="Workspace">
        {headerNode}
        <div className="workspace-pane-body workspace-pane-body--centered">
          {fileLayerPrompt && lockPromptContext ? (
            <ExtensionMount
              entryUrl={fileLayerPrompt.entryUrl}
              label={fileLayerPrompt.label}
              context={lockPromptContext}
              mountKey={`lock:${fileLayerPrompt.extensionId}:${projectPath}:${activeFilePath}`}
              className="file-layer-prompt-workspace"
              moduleLoader={moduleLoader}
            />
          ) : (
            <StateCard
              icon="lock"
              title="File locked"
              description={
                <>
                  Unlock to view <code>{fileDisplayName(activeFilePath)}</code>.
                </>
              }
            />
          )}
        </div>
      </main>
    )
  }

  if (!fileHandler || !handlerContext) {
    if (extensionsLoading) {
      return (
        <main className="workspace-pane" aria-label="Workspace">
          {headerNode}
          <div className="workspace-pane-body" />
        </main>
      )
    }
    const extLabel = fileExtensionLabel(activeFilePath)
    return (
      <main className="workspace-pane workspace-unsupported-state" aria-label="Workspace">
        {headerNode}
        <div className="workspace-pane-body workspace-pane-body--centered">
          <StateCard
            icon="file"
            title="This file format can't be opened"
            description={
              <>
                <code>{fileDisplayName(activeFilePath)}</code>
                {extLabel ? (
                  <>
                    {' '}
                    (<code>{extLabel}</code>)
                  </>
                ) : null}{' '}
                has no installed extension registered to open it.
              </>
            }
            actions={
              <>
                <Button icon="puzzle" onClick={() => onOpenSettings('extensions')}>
                  Manage Extensions
                </Button>
                <Button
                  icon="folderOpen"
                  variant="secondary"
                  onClick={() => onRevealInFinder(activeFilePath)}
                >
                  Reveal in Finder
                </Button>
              </>
            }
          />
        </div>
      </main>
    )
  }

  return (
    <main className="workspace-pane workspace-extension-pane" aria-label="Workspace">
      {headerNode}
      <div className="workspace-pane-body">
        <ExtensionMount
          entryUrl={fileHandler.entryUrl}
          label={fileHandler.label}
          context={handlerContext}
          mountKey={`${fileHandler.extensionId}:${fileHandler.id}:${activeFilePath}`}
          className="workspace-extension-mount"
          moduleLoader={moduleLoader}
        />
      </div>
    </main>
  )
}
