import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { Button, Icon, Spinner } from '@piframe/ui/react'
import type {
  OfficialExtensionCatalogEntry,
  OfficialExtensionCatalogResult,
  PiPackageInfo
} from '@shared/types'
import ActionButton from './ActionButton'
import PiframeLogo from './PiframeLogo'

export interface OnboardingScreenProps {
  onSkip: () => void | Promise<void>
  onOpenProjectPath: (projectPath: string) => Promise<void>
  bootError?: string | null
}

type ExtensionRowStatus = 'idle' | 'selected' | 'installed'
type StageStatus = 'pending' | 'active' | 'done' | 'error'

type OnboardingActionTarget =
  | { kind: 'project'; projectPath: string; projectName: string }
  | { kind: 'example' }
  | { kind: 'skip' }

interface ExtensionInstallItem {
  name: string
  installSpec: string
  status: StageStatus
  error?: string
}

interface OnboardingFlowState {
  target: OnboardingActionTarget
  installItems: ExtensionInstallItem[]
  installStage: StageStatus | null
  scaffoldStage: StageStatus | null
  scaffoldError?: string
  openStage: StageStatus
  openError?: string
  exampleProjectPath?: string
  phase: 'running' | 'install_failed' | 'stage_failed'
}

function extractPackageNamesFromInstalled(packages: readonly PiPackageInfo[]): Set<string> {
  const names = new Set<string>()
  for (const pkg of packages) {
    const raw = pkg.source?.trim()
    if (!raw) continue

    if (raw.startsWith('npm:')) {
      const rest = raw.slice('npm:'.length)
      // Handle unscoped `piframe-foo@1.2.3` or scoped `@scope/piframe-foo@1.2.3`
      const atIdx = rest.startsWith('@') ? rest.indexOf('@', 1) : rest.indexOf('@')
      const name = (atIdx > 0 ? rest.slice(0, atIdx) : rest).trim()
      if (name) names.add(name)
      continue
    }

    // Local directory or archive path ending in the package name
    const cleaned = raw.replace(/[\\/]+$/, '')
    const segments = cleaned.split(/[\\/]/)
    const tail = segments[segments.length - 1]?.trim()
    if (tail) names.add(tail)
  }
  return names
}

function projectNameFromPath(projectPath: string): string {
  const trimmed = projectPath.replace(/[\\/]+$/, '')
  const segments = trimmed.split(/[\\/]/)
  return segments[segments.length - 1] || projectPath
}

function StageIcon({ status }: { status: StageStatus }): JSX.Element {
  if (status === 'active') {
    return <Spinner size={15} />
  }
  if (status === 'done') {
    return <Icon name="check" size={15} />
  }
  if (status === 'error') {
    return <Icon name="warning" size={15} />
  }
  return <span className="onboarding-stage-dot" aria-hidden="true" />
}

export function OnboardingScreen({
  onSkip,
  onOpenProjectPath,
  bootError
}: OnboardingScreenProps): JSX.Element {
  const [catalog, setCatalog] = useState<OfficialExtensionCatalogResult | null>(null)
  const [catalogLoading, setCatalogLoading] = useState(true)
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const [selectedTopics, setSelectedTopics] = useState<Set<string>>(() => new Set())
  const [installedNames, setInstalledNames] = useState<Set<string>>(() => new Set())
  const [selectedExtNames, setSelectedExtNames] = useState<Set<string>>(() => new Set())
  const [pickingFolder, setPickingFolder] = useState(false)
  const [flow, setFlow] = useState<OnboardingFlowState | null>(null)
  const mountedRef = useRef(true)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const hasAutoFittedRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (
      hasAutoFittedRef.current ||
      catalogLoading ||
      catalog === null ||
      selectedTopics.size > 0 ||
      flow !== null
    ) {
      return
    }
    const rafId = window.requestAnimationFrame(() => {
      const el = contentRef.current
      if (!mountedRef.current || !el || hasAutoFittedRef.current) return
      hasAutoFittedRef.current = true
      const rectHeight = el.getBoundingClientRect().height
      const measured = Math.ceil(rectHeight > 0 ? rectHeight : el.offsetHeight)
      if (measured > 0) {
        void window.piframe.app?.fitOnboardingWindow?.(measured).catch(() => undefined)
      }
    })
    return () => window.cancelAnimationFrame(rafId)
  }, [catalog, catalogLoading, flow, selectedTopics.size])

  const loadCatalog = useCallback(async (): Promise<void> => {
    setCatalogLoading(true)
    setCatalogError(null)
    try {
      const [nextCatalog, installed] = await Promise.all([
        window.piframe.pi.getOfficialCatalog(),
        window.piframe.pi.listPackages().catch(() => [] as PiPackageInfo[])
      ])
      if (!mountedRef.current) return
      const alreadyInstalled = extractPackageNamesFromInstalled(installed)
      setCatalog(nextCatalog)
      setInstalledNames(alreadyInstalled)
      setSelectedExtNames((prev) => {
        let changed = false
        const next = new Set(prev)
        for (const name of prev) {
          if (alreadyInstalled.has(name)) {
            next.delete(name)
            changed = true
          }
        }
        return changed ? next : prev
      })
    } catch (err) {
      if (!mountedRef.current) return
      const msg = err instanceof Error ? err.message : String(err)
      setCatalogError(
        msg
          ? `Could not load official extensions from npm (${msg}). You can retry or install extensions later in Settings.`
          : 'Could not load official extensions from npm. You can retry or install extensions later in Settings.'
      )
    } finally {
      if (mountedRef.current) {
        setCatalogLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    void loadCatalog()
  }, [loadCatalog])

  const toggleTopic = useCallback((topic: string): void => {
    setSelectedTopics((prev) => {
      const next = new Set(prev)
      if (next.has(topic)) {
        next.delete(topic)
      } else {
        next.add(topic)
      }
      return next
    })
  }, [])

  const toggleExtension = useCallback(
    (name: string): void => {
      if (installedNames.has(name)) return
      setSelectedExtNames((prev) => {
        const next = new Set(prev)
        if (next.has(name)) {
          next.delete(name)
        } else {
          next.add(name)
        }
        return next
      })
    },
    [installedNames]
  )

  const recommendedEntries = useMemo<OfficialExtensionCatalogEntry[]>(() => {
    if (!catalog) return []
    if (catalog.topics.length === 0) return catalog.entries
    if (selectedTopics.size === 0) return []
    const selectedLower = new Set([...selectedTopics].map((t) => t.toLowerCase()))

    const scored: Array<{ entry: OfficialExtensionCatalogEntry; score: number }> = []
    for (const entry of catalog.entries) {
      let score = 0
      for (const topic of entry.topics) {
        if (selectedLower.has(topic.toLowerCase())) {
          score += 1
        }
      }
      if (score > 0) {
        scored.push({ entry, score })
      }
    }

    scored.sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name))
    return scored.map((item) => item.entry)
  }, [catalog, selectedTopics])

  const pendingInstallEntries = useMemo<OfficialExtensionCatalogEntry[]>(() => {
    if (!catalog || selectedExtNames.size === 0) return []
    return catalog.entries.filter(
      (entry) => selectedExtNames.has(entry.name) && !installedNames.has(entry.name)
    )
  }, [catalog, installedNames, selectedExtNames])

  const getRowStatus = (name: string): ExtensionRowStatus => {
    if (installedNames.has(name)) return 'installed'
    if (selectedExtNames.has(name)) return 'selected'
    return 'idle'
  }

  const runFlow = useCallback(
    async (
      target: OnboardingActionTarget,
      items: ExtensionInstallItem[],
      options?: { skipInstalls?: boolean; existingExamplePath?: string }
    ): Promise<void> => {
      const hasInstalls = items.length > 0
      const workingItems: ExtensionInstallItem[] = items.map((item) => ({ ...item }))
      let installStage: StageStatus | null = hasInstalls
        ? options?.skipInstalls
          ? workingItems.every((i) => i.status === 'done')
            ? 'done'
            : 'error'
          : 'active'
        : null
      let scaffoldStage: StageStatus | null =
        target.kind === 'example'
          ? options?.existingExamplePath
            ? 'done'
            : 'pending'
          : null
      let exampleProjectPath = options?.existingExamplePath

      const syncFlow = (patch: Partial<OnboardingFlowState>): void => {
        if (!mountedRef.current) return
        setFlow({
          target,
          installItems: workingItems.map((i) => ({ ...i })),
          installStage,
          scaffoldStage,
          openStage: 'pending',
          exampleProjectPath,
          phase: 'running',
          ...patch
        })
      }

      syncFlow({})

      // Stage 1: Install selected extensions sequentially into the user's global Pi environment.
      if (hasInstalls && !options?.skipInstalls) {
        let hadInstallError = false
        for (let i = 0; i < workingItems.length; i += 1) {
          const item = workingItems[i]!
          if (item.status === 'done') continue
          item.status = 'active'
          item.error = undefined
          syncFlow({})

          try {
            const updated = await window.piframe.pi.installPackage(item.installSpec, 'user')
            item.status = 'done'
            if (mountedRef.current) {
              setInstalledNames((prev) => {
                const next = new Set(prev)
                next.add(item.name)
                for (const name of extractPackageNamesFromInstalled(updated)) {
                  next.add(name)
                }
                return next
              })
              setSelectedExtNames((prev) => {
                if (!prev.has(item.name)) return prev
                const next = new Set(prev)
                next.delete(item.name)
                return next
              })
            }
          } catch (err) {
            hadInstallError = true
            item.status = 'error'
            item.error = err instanceof Error ? err.message : 'Install failed'
          }
          syncFlow({})
        }

        if (hadInstallError) {
          installStage = 'error'
          syncFlow({ phase: 'install_failed' })
          return
        }
        installStage = 'done'
        syncFlow({})
      }

      // Stage 2: Scaffold the example Project in a writable temp directory (global Pi env).
      if (target.kind === 'example' && !exampleProjectPath) {
        scaffoldStage = 'active'
        syncFlow({})
        try {
          exampleProjectPath = await window.piframe.project.createExampleProject()
          scaffoldStage = 'done'
          syncFlow({ exampleProjectPath })
        } catch (err) {
          scaffoldStage = 'error'
          syncFlow({
            scaffoldError:
              err instanceof Error ? err.message : 'Could not create the example Project.',
            phase: 'stage_failed'
          })
          return
        }
      }

      // Stage 3: Open the chosen Project (or finish Skip).
      syncFlow({ openStage: 'active' })
      try {
        if (target.kind === 'skip') {
          await onSkip()
        } else {
          const projectPath = target.kind === 'example' ? exampleProjectPath! : target.projectPath
          await onOpenProjectPath(projectPath)
        }
        syncFlow({ openStage: 'done' })
      } catch (err) {
        syncFlow({
          openStage: 'error',
          openError: err instanceof Error ? err.message : 'Could not open Project.',
          phase: 'stage_failed'
        })
      }
    },
    [onOpenProjectPath, onSkip]
  )

  const buildInitialInstallItems = useCallback((): ExtensionInstallItem[] => {
    return pendingInstallEntries.map((entry) => ({
      name: entry.name,
      installSpec: entry.installSpec,
      status: 'pending'
    }))
  }, [pendingInstallEntries])

  const handleOpenProjectClick = useCallback(async (): Promise<void> => {
    if (pickingFolder || flow) return
    setPickingFolder(true)
    try {
      const picked = await window.piframe.project.pickFolder()
      if (!picked || !mountedRef.current) return
      void runFlow(
        { kind: 'project', projectPath: picked, projectName: projectNameFromPath(picked) },
        buildInitialInstallItems()
      )
    } finally {
      if (mountedRef.current) {
        setPickingFolder(false)
      }
    }
  }, [buildInitialInstallItems, flow, pickingFolder, runFlow])

  const handleOpenExampleProjectClick = useCallback((): void => {
    if (pickingFolder || flow) return
    void runFlow({ kind: 'example' }, buildInitialInstallItems())
  }, [buildInitialInstallItems, flow, pickingFolder, runFlow])

  const handleSkipClick = useCallback((): void => {
    if (pickingFolder || flow) return
    const items = buildInitialInstallItems()
    if (items.length === 0) {
      void onSkip()
      return
    }
    void runFlow({ kind: 'skip' }, items)
  }, [buildInitialInstallItems, flow, onSkip, pickingFolder, runFlow])

  const handleRetryFailedInstalls = useCallback((): void => {
    if (!flow) return
    const nextItems = flow.installItems.map((item) =>
      item.status === 'done'
        ? item
        : { ...item, status: 'pending' as StageStatus, error: undefined }
    )
    void runFlow(flow.target, nextItems, { existingExamplePath: flow.exampleProjectPath })
  }, [flow, runFlow])

  const handleContinueAfterInstallFailure = useCallback((): void => {
    if (!flow) return
    void runFlow(flow.target, flow.installItems, {
      skipInstalls: true,
      existingExamplePath: flow.exampleProjectPath
    })
  }, [flow, runFlow])

  const handleRetryStage = useCallback((): void => {
    if (!flow) return
    void runFlow(flow.target, flow.installItems, {
      skipInstalls: true,
      existingExamplePath: flow.exampleProjectPath
    })
  }, [flow, runFlow])

  const handleBackFromFlow = useCallback((): void => {
    setFlow(null)
  }, [])

  const flowHeading = useMemo(() => {
    if (!flow) return ''
    if (flow.phase === 'install_failed') return 'Some extensions could not be installed'
    if (flow.phase === 'stage_failed') {
      return flow.scaffoldStage === 'error'
        ? 'Could not create the example Project'
        : 'Could not open Project'
    }
    if (flow.target.kind === 'example') return 'Setting up your example Project…'
    if (flow.target.kind === 'project') return `Opening ${flow.target.projectName}…`
    return 'Installing selected extensions…'
  }, [flow])

  const installedDoneCount = flow
    ? flow.installItems.filter((item) => item.status === 'done').length
    : 0

  return (
    <div className="app welcome-window onboarding-window">
      <div className="welcome-dragbar" />
      <main className="onboarding-screen">
        <div className="onboarding-body">
          <div className="onboarding-content" ref={contentRef}>
            <header className="onboarding-header">
            <div className="onboarding-brand">
              <PiframeLogo size={32} decorative />
              <h1>Welcome to piframe</h1>
            </div>
            <p className="onboarding-intro">
              A local desktop workspace built on Pi. Your files stay on disk, and
              your setup stays compatible with the <code>pi</code> CLI.
            </p>
            <p className="onboarding-intro">
              piframe ships with no built-in file viewers or other extensions. Pick the ones that fit how you
              work.
            </p>
          </header>

          {bootError && !flow && (
            <div className="sidechat-error onboarding-alert" role="alert">
              {bootError}
            </div>
          )}

          {flow ? (
            <section
              className="onboarding-section onboarding-progress"
              aria-label="Onboarding progress"
              aria-live="polite"
            >
              <div className="onboarding-prompt-group">
                <h2 className="onboarding-prompt-title">{flowHeading}</h2>
                <p className="onboarding-prompt-subtitle">
                  {flow.phase === 'running'
                    ? 'Please wait while piframe completes each step.'
                    : 'Review the details below to retry or continue.'}
                </p>
              </div>

              <ol className="onboarding-stages">
                {flow.installStage !== null && (
                  <li className={`onboarding-stage is-${flow.installStage}`} data-stage="install">
                    <div className="onboarding-stage-row">
                      <span className="onboarding-stage-icon">
                        <StageIcon status={flow.installStage} />
                      </span>
                      <span className="onboarding-stage-label">
                        {flow.installStage === 'done'
                          ? `Installed ${flow.installItems.length} ${
                              flow.installItems.length === 1 ? 'extension' : 'extensions'
                            }`
                          : flow.installStage === 'error'
                            ? `Installed ${installedDoneCount} of ${flow.installItems.length} extensions`
                            : `Installing extensions (${Math.min(
                                installedDoneCount + 1,
                                flow.installItems.length
                              )} of ${flow.installItems.length})…`}
                      </span>
                    </div>
                    <ul className="onboarding-stage-items">
                      {flow.installItems.map((item) => (
                        <li
                          key={item.name}
                          className={`onboarding-stage-item is-${item.status}`}
                          data-install-item={item.name}
                          data-state={item.status}
                        >
                          <span className="onboarding-stage-item-icon">
                            <StageIcon status={item.status} />
                          </span>
                          <div className="onboarding-stage-item-body">
                            <span className="onboarding-stage-item-name">{item.name}</span>
                            {item.error && (
                              <span className="onboarding-stage-item-error" role="alert">
                                {item.error}
                              </span>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </li>
                )}

                {flow.scaffoldStage !== null && (
                  <li className={`onboarding-stage is-${flow.scaffoldStage}`} data-stage="scaffold">
                    <div className="onboarding-stage-row">
                      <span className="onboarding-stage-icon">
                        <StageIcon status={flow.scaffoldStage} />
                      </span>
                      <div className="onboarding-stage-text">
                        <span className="onboarding-stage-label">
                          {flow.scaffoldStage === 'done'
                            ? 'Example Project created'
                            : flow.scaffoldStage === 'active'
                              ? 'Creating pre-seeded example Project…'
                              : flow.scaffoldStage === 'error'
                                ? 'Could not create example Project'
                                : 'Create pre-seeded example Project'}
                        </span>
                        {flow.scaffoldError && (
                          <span className="onboarding-stage-item-error" role="alert">
                            {flow.scaffoldError}
                          </span>
                        )}
                      </div>
                    </div>
                  </li>
                )}

                <li className={`onboarding-stage is-${flow.openStage}`} data-stage="open">
                  <div className="onboarding-stage-row">
                    <span className="onboarding-stage-icon">
                      <StageIcon status={flow.openStage} />
                    </span>
                    <div className="onboarding-stage-text">
                      <span className="onboarding-stage-label">
                        {flow.target.kind === 'skip'
                          ? flow.openStage === 'active'
                            ? 'Finishing setup…'
                            : 'Finish setup'
                          : flow.target.kind === 'example'
                            ? flow.openStage === 'active'
                              ? 'Opening example Project…'
                              : flow.openStage === 'done'
                                ? 'Example Project opened'
                                : 'Open example Project'
                            : flow.openStage === 'active'
                              ? `Opening ${flow.target.projectName}…`
                              : flow.openStage === 'done'
                                ? `Opened ${flow.target.projectName}`
                                : `Open ${flow.target.projectName}`}
                      </span>
                      {flow.openError && (
                        <span className="onboarding-stage-item-error" role="alert">
                          {flow.openError}
                        </span>
                      )}
                    </div>
                  </div>
                </li>
              </ol>

              {flow.phase === 'install_failed' && (
                <div className="onboarding-flow-actions">
                  <Button
                    type="button"
                    variant="primary"
                    size="md"
                    icon="refresh"
                    onClick={handleRetryFailedInstalls}
                  >
                    Retry failed
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="md"
                    onClick={handleContinueAfterInstallFailure}
                  >
                    Continue anyway
                  </Button>
                  <Button type="button" variant="ghost" size="md" onClick={handleBackFromFlow}>
                    Back
                  </Button>
                </div>
              )}

              {flow.phase === 'stage_failed' && (
                <div className="onboarding-flow-actions">
                  <Button
                    type="button"
                    variant="primary"
                    size="md"
                    icon="refresh"
                    onClick={handleRetryStage}
                  >
                    Retry
                  </Button>
                  <Button type="button" variant="ghost" size="md" onClick={handleBackFromFlow}>
                    Back
                  </Button>
                </div>
              )}
            </section>
          ) : (
            <>
              <section className="onboarding-section" aria-label="Recommended extensions">
                <div className="onboarding-prompt-group">
                  <h2 className="onboarding-prompt-title">What will you use piframe for?</h2>
                  <p className="onboarding-prompt-subtitle">
                    Select below to see recommended extensions.
                  </p>
                </div>

                {catalogLoading ? (
                  <div className="onboarding-status-box">
                    <Spinner size={15} />
                    <span>Loading official extensions from npm…</span>
                  </div>
                ) : catalogError ? (
                  <div className="onboarding-error-box" role="alert">
                    <span className="onboarding-error-text">{catalogError}</span>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      icon="refresh"
                      onClick={() => void loadCatalog()}
                    >
                      Retry
                    </Button>
                  </div>
                ) : catalog && catalog.entries.length > 0 ? (
                  <>
                    {catalog.topics.length > 0 && (
                      <div className="onboarding-pill-cloud" role="group" aria-label="Work types">
                        {catalog.topics.map((topic) => {
                          const selected = selectedTopics.has(topic)
                          return (
                            <button
                              key={topic}
                              type="button"
                              className={`onboarding-pill${selected ? ' is-selected' : ''}`}
                              data-onboarding-topic={topic}
                              aria-pressed={selected}
                              onClick={() => toggleTopic(topic)}
                            >
                              {topic}
                            </button>
                          )
                        })}
                      </div>
                    )}

                    {(catalog.topics.length === 0 || selectedTopics.size > 0) && (
                      <div className="onboarding-ext-list" role="list">
                        {recommendedEntries.length === 0 ? (
                          <div className="onboarding-empty">
                            No official extensions match those topics yet.
                          </div>
                        ) : (
                          recommendedEntries.map((entry) => {
                            const status = getRowStatus(entry.name)
                            const isInstalled = status === 'installed'
                            const isSelected = status === 'selected'
                            return (
                              <div key={entry.name} role="listitem" className="onboarding-ext-item">
                                <button
                                  type="button"
                                  className={`onboarding-ext-row is-${status}`}
                                  data-onboarding-ext={entry.name}
                                  data-state={status}
                                  aria-pressed={isInstalled ? undefined : isSelected}
                                  disabled={isInstalled}
                                  onClick={() => toggleExtension(entry.name)}
                                >
                                  <div className="onboarding-ext-info">
                                    <div className="onboarding-ext-title">
                                      <span className="onboarding-ext-name">{entry.name}</span>
                                    </div>
                                    {entry.description && (
                                      <p className="onboarding-ext-desc">{entry.description}</p>
                                    )}
                                  </div>
                                  <span className="onboarding-ext-indicator" aria-hidden="true">
                                    {isInstalled || isSelected ? (
                                      <Icon name="check" size={15} />
                                    ) : (
                                      <Icon name="plus" size={15} />
                                    )}
                                  </span>
                                </button>
                              </div>
                            )
                          })
                        )}
                      </div>
                    )}

                    {pendingInstallEntries.length > 0 && (
                      <p className="onboarding-selection-note">
                        {pendingInstallEntries.length}{' '}
                        {pendingInstallEntries.length === 1 ? 'extension' : 'extensions'} selected —
                        will be installed when you continue.
                      </p>
                    )}
                  </>
                ) : (
                  <div className="onboarding-empty">
                    No official extensions are currently listed on npm. You can install packages
                    anytime in Settings → Extensions.
                  </div>
                )}
              </section>

              <footer className="onboarding-footer">
                <div className="onboarding-action-group">
                  <p className="onboarding-action-label">
                    Open existing folder (or create a new one) as a piframe Project:
                  </p>
                  <ActionButton
                    type="button"
                    icon="folderOpen"
                    className="onboarding-open-btn"
                    disabled={pickingFolder}
                    onClick={() => void handleOpenProjectClick()}
                  >
                    Open Project
                  </ActionButton>
                </div>

                <div className="onboarding-action-group">
                  <p className="onboarding-action-label">
                    If you want to test the capabilities of piframe, try this pre-created example
                    Project:
                  </p>
                  <ActionButton
                    type="button"
                    icon="sparkles"
                    className="onboarding-example-btn"
                    disabled={pickingFolder}
                    onClick={handleOpenExampleProjectClick}
                  >
                    Open Example Project
                  </ActionButton>
                </div>

                <Button
                  type="button"
                  variant="ghost"
                  size="md"
                  className="onboarding-skip-btn"
                  disabled={pickingFolder}
                  onClick={handleSkipClick}
                >
                  Skip for now
                </Button>
              </footer>
            </>
          )}
          </div>
        </div>
      </main>
    </div>
  )
}

export default OnboardingScreen
