import { useCallback, useEffect, useMemo, useState, type JSX } from 'react'
import { Button, Icon, Spinner } from '@piframe/ui/react'
import type {
  OfficialExtensionCatalogEntry,
  OfficialExtensionCatalogResult,
  PiPackageInfo
} from '@shared/types'
import ActionButton from './ActionButton'
import PiframeLogo from './PiframeLogo'

export interface OnboardingScreenProps {
  onSkip: () => void
  onOpenVault: () => void
  bootError?: string | null
}

type InstallRowStatus = 'idle' | 'installing' | 'installed' | 'error'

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

export function OnboardingScreen({
  onSkip,
  onOpenVault,
  bootError
}: OnboardingScreenProps): JSX.Element {
  const [catalog, setCatalog] = useState<OfficialExtensionCatalogResult | null>(null)
  const [catalogLoading, setCatalogLoading] = useState(true)
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const [selectedTopics, setSelectedTopics] = useState<Set<string>>(() => new Set())
  const [installedNames, setInstalledNames] = useState<Set<string>>(() => new Set())
  const [installingNames, setInstallingNames] = useState<Set<string>>(() => new Set())
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})

  const loadCatalog = useCallback(async (): Promise<void> => {
    setCatalogLoading(true)
    setCatalogError(null)
    try {
      const [nextCatalog, installed] = await Promise.all([
        window.piframe.pi.getOfficialCatalog(),
        window.piframe.pi.listPackages().catch(() => [] as PiPackageInfo[])
      ])
      setCatalog(nextCatalog)
      setInstalledNames(extractPackageNamesFromInstalled(installed))
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setCatalogError(
        msg
          ? `Could not load official extensions from npm (${msg}). You can retry or install extensions later in Settings.`
          : 'Could not load official extensions from npm. You can retry or install extensions later in Settings.'
      )
    } finally {
      setCatalogLoading(false)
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

  const handleInstallExtension = useCallback(
    async (entry: OfficialExtensionCatalogEntry): Promise<void> => {
      if (installedNames.has(entry.name) || installingNames.has(entry.name)) return

      setInstallingNames((prev) => {
        const next = new Set(prev)
        next.add(entry.name)
        return next
      })
      setRowErrors((prev) => {
        if (!(entry.name in prev)) return prev
        const next = { ...prev }
        delete next[entry.name]
        return next
      })

      try {
        const updated = await window.piframe.pi.installPackage(entry.installSpec, 'user')
        setInstalledNames((prev) => {
          const next = new Set(prev)
          next.add(entry.name)
          for (const name of extractPackageNamesFromInstalled(updated)) {
            next.add(name)
          }
          return next
        })
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Install failed'
        setRowErrors((prev) => ({ ...prev, [entry.name]: message }))
      } finally {
        setInstallingNames((prev) => {
          const next = new Set(prev)
          next.delete(entry.name)
          return next
        })
      }
    },
    [installedNames, installingNames]
  )

  const getRowStatus = (name: string): InstallRowStatus => {
    if (installingNames.has(name)) return 'installing'
    if (installedNames.has(name)) return 'installed'
    if (rowErrors[name]) return 'error'
    return 'idle'
  }

  const installedCount = useMemo(
    () => (catalog ? catalog.entries.filter((e) => installedNames.has(e.name)).length : 0),
    [catalog, installedNames]
  )

  return (
    <div className="app welcome-window onboarding-window">
      <div className="welcome-dragbar" />
      <main className="onboarding-screen">
        <div className="onboarding-body">
          <header className="onboarding-header">
            <div className="onboarding-brand">
              <PiframeLogo size={26} decorative />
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

          {bootError && (
            <div className="sidechat-error onboarding-alert" role="alert">
              {bootError}
            </div>
          )}

          <section className="onboarding-section" aria-label="Recommended extensions">
            <p className="onboarding-prompt">
              What kind of work do you usually do? Select below to see recommended extensions.
            </p>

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
                        const rowError = rowErrors[entry.name]
                        const isBusy = status === 'installing'
                        const isInstalled = status === 'installed'
                        return (
                          <div key={entry.name} role="listitem" className="onboarding-ext-item">
                            <button
                              type="button"
                              className={`onboarding-ext-row is-${status}`}
                              data-onboarding-ext={entry.name}
                              data-state={status}
                              aria-busy={isBusy ? 'true' : 'false'}
                              disabled={isBusy || isInstalled}
                              onClick={() => void handleInstallExtension(entry)}
                            >
                              <div className="onboarding-ext-info">
                                <div className="onboarding-ext-title">
                                  <span className="onboarding-ext-name">{entry.name}</span>
                                  {entry.surfaces.length > 0 && (
                                    <span className="onboarding-ext-surfaces">
                                      {entry.surfaces.join(' · ')}
                                    </span>
                                  )}
                                </div>
                                {entry.description && (
                                  <p className="onboarding-ext-desc">{entry.description}</p>
                                )}
                                {rowError && (
                                  <p className="onboarding-ext-error" role="alert">
                                    {rowError} (click to retry)
                                  </p>
                                )}
                              </div>
                              <span className="onboarding-ext-indicator" aria-hidden="true">
                                {isBusy ? (
                                  <Spinner size={15} />
                                ) : isInstalled ? (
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
              </>
            ) : (
              <div className="onboarding-empty">
                No official extensions are currently listed on npm. You can install packages anytime
                in Settings → Extensions.
              </div>
            )}
          </section>
        </div>

        <footer className="onboarding-footer">
          <Button type="button" variant="ghost" size="md" onClick={onSkip}>
            Skip for now
          </Button>
          <div className="onboarding-footer-right">
            {installedCount > 0 && (
              <span className="onboarding-installed-count">
                {installedCount} installed
              </span>
            )}
            <ActionButton
              type="button"
              icon="folderOpen"
              className="onboarding-open-btn"
              onClick={onOpenVault}
            >
              Open Vault
            </ActionButton>
          </div>
        </footer>
      </main>
    </div>
  )
}

export default OnboardingScreen
