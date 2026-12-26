import { useCallback, useEffect, useState, type JSX } from 'react'
import {
  Banner,
  LoadingState,
  SettingsHeader,
  SettingsScopeSwitch,
  SettingsSection,
  SettingsStack,
  SettingsToggleRow
} from '@piframe/ui/react'
import {
  SETTING_PURPOSES_ENABLED,
  SETTING_STRATEGIC_GOALS_ENABLED,
  type SettingsTabExtensionContext
} from '../shared/types'

export function SettingsApp({ ctx }: { ctx: SettingsTabExtensionContext }): JSX.Element {
  const canUseProjectScope = Boolean(ctx.vaultPath && ctx.projectTrusted)
  const [scope, setScope] = useState<'user' | 'project'>(() =>
    canUseProjectScope ? 'project' : 'user'
  )
  const [loaded, setLoaded] = useState(false)
  const [strategicGoalsEnabled, setStrategicGoalsEnabled] = useState(false)
  const [purposesEnabled, setPurposesEnabled] = useState(false)
  const [saving, setSaving] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')

  const loadSettings = useCallback(async (): Promise<void> => {
    try {
      const readScope = canUseProjectScope && scope === 'project' ? 'effective' : 'user'
      const [rawGoals, rawPurposes] = await Promise.all([
        ctx.settings.get<unknown>(SETTING_STRATEGIC_GOALS_ENABLED, readScope),
        ctx.settings.get<unknown>(SETTING_PURPOSES_ENABLED, readScope)
      ])
      setStrategicGoalsEnabled(rawGoals === true)
      setPurposesEnabled(rawPurposes === true)
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setLoaded(true)
    }
  }, [canUseProjectScope, ctx.settings, scope])

  useEffect(() => {
    void loadSettings()
    const off = ctx.settings.onChange?.(() => {
      void loadSettings()
    })
    return () => {
      off?.()
    }
  }, [ctx.settings, loadSettings])

  const handleToggleStrategicGoals = async (next: boolean): Promise<void> => {
    const prevGoals = strategicGoalsEnabled
    const prevPurposes = purposesEnabled
    setStrategicGoalsEnabled(next)
    if (!next) {
      setPurposesEnabled(false)
    }
    setSaving(true)
    setErrorMsg('')
    try {
      const targetScope: 'user' | 'project' = canUseProjectScope ? scope : 'user'
      await ctx.settings.set(SETTING_STRATEGIC_GOALS_ENABLED, next, targetScope)
      if (!next && prevPurposes) {
        await ctx.settings.set(SETTING_PURPOSES_ENABLED, false, targetScope)
      }
    } catch (err: unknown) {
      setStrategicGoalsEnabled(prevGoals)
      setPurposesEnabled(prevPurposes)
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const handleTogglePurposes = async (next: boolean): Promise<void> => {
    if (!strategicGoalsEnabled) return
    setPurposesEnabled(next)
    setSaving(true)
    setErrorMsg('')
    try {
      const targetScope: 'user' | 'project' = canUseProjectScope ? scope : 'user'
      await ctx.settings.set(SETTING_PURPOSES_ENABLED, next, targetScope)
    } catch (err: unknown) {
      setPurposesEnabled(!next)
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const effectivePurposesEnabled = strategicGoalsEnabled && purposesEnabled

  if (!loaded) {
    return <LoadingState label="Loading Organizer settings…" />
  }

  return (
    <SettingsStack>
      <SettingsHeader
        title="Organizer"
        lead="Configure optional hierarchy layers above Tactical Goals."
        actions={
          canUseProjectScope ? (
            <SettingsScopeSwitch value={scope} onChange={setScope} />
          ) : undefined
        }
      />

      {errorMsg && (
        <Banner tone="err" onDismiss={() => setErrorMsg('')}>
          {errorMsg}
        </Banner>
      )}

      <SettingsSection>
        <h4>Hierarchy</h4>
        <SettingsToggleRow
          title="Enable Strategic Goals"
          description="Show the Strategic Goals shelf, allow creating Strategic Goals, and optionally associate Tactical Goals with a Strategic Goal."
          ariaLabel="Enable Strategic Goals"
          checked={strategicGoalsEnabled}
          disabled={saving}
          onCheckedChange={(checked) => void handleToggleStrategicGoals(checked)}
        />
        <SettingsToggleRow
          title="Enable Purposes"
          description={
            strategicGoalsEnabled
              ? 'Show a top-level Purposes shelf and optionally associate Strategic Goals with a Purpose. Existing Strategic Goals without a Purpose remain unlinked.'
              : 'Enable Strategic Goals first to unlock top-level Purposes.'
          }
          ariaLabel="Enable Purposes"
          checked={effectivePurposesEnabled}
          disabled={saving || !strategicGoalsEnabled}
          onCheckedChange={(checked) => void handleTogglePurposes(checked)}
        />
      </SettingsSection>
    </SettingsStack>
  )
}
