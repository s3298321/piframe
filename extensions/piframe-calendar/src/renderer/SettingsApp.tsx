import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import {
  Badge,
  Banner,
  Button,
  Disclosure,
  Field,
  Input,
  LoadingState,
  Select,
  SettingsHeader,
  SettingsScopeSwitch,
  SettingsSection,
  SettingsStack,
  SettingsToggleRow
} from '@piframe/ui/react'
import {
  EVENT_CALENDAR_SYNC_STATUS,
  type CalendarConflictPolicy,
  type CalendarLinkedCalendar,
  type CalendarProbeResult,
  type CalendarRecord,
  type CalendarSnapshot,
  type CalendarSyncDirection,
  type CalendarSyncStatusSnapshot,
  type CalendarViewMode,
  type CustomMcpToolMapping,
  type ExtensionMcpServerSummary,
  type McpCalendarPresetSetting,
  type RemoteCalendarInfo,
  type SettingsTabExtensionContext,
  type SyncLogEntry
} from '../shared/types'
import { formatRelativeTimestamp, isSafeHttpUrl } from './dateUtils'

const AUTO_CREATE_LOCAL_VALUE = '__auto_create_local__'

function getUsedLocalIdsByOtherEnabled(
  list: CalendarLinkedCalendar[],
  remoteId: string
): Set<string> {
  const used = new Set<string>()
  for (const entry of list) {
    if (entry.enabled && entry.remoteCalendarId !== remoteId) {
      used.add(entry.localCalendarId)
    }
  }
  return used
}

function findAvailableLocalCalendarId(
  calendars: CalendarRecord[],
  list: CalendarLinkedCalendar[],
  remoteId: string
): string | null {
  const usedEnabled = getUsedLocalIdsByOtherEnabled(list, remoteId)
  const usedAny = new Set(
    list
      .filter((entry) => entry.remoteCalendarId !== remoteId)
      .map((entry) => entry.localCalendarId)
  )
  const freeDefault = calendars.find((c) => c.isDefault && !usedAny.has(c.id))
  if (freeDefault) return freeDefault.id
  const freeAny = calendars.find((c) => !usedAny.has(c.id))
  if (freeAny) return freeAny.id
  const unenabled = calendars.find((c) => !usedEnabled.has(c.id))
  return unenabled?.id ?? null
}

function normalizeLinkedList(value: unknown): CalendarLinkedCalendar[] {
  if (!Array.isArray(value)) return []
  const result: CalendarLinkedCalendar[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    if (typeof rec.localCalendarId !== 'string' || !rec.localCalendarId.trim()) continue
    if (typeof rec.remoteCalendarId !== 'string' || !rec.remoteCalendarId.trim()) continue
    result.push({
      localCalendarId: rec.localCalendarId.trim(),
      remoteCalendarId: rec.remoteCalendarId.trim(),
      ...(typeof rec.remoteCalendarName === 'string' && rec.remoteCalendarName.trim()
        ? { remoteCalendarName: rec.remoteCalendarName.trim() }
        : {}),
      enabled: rec.enabled === true,
      ...(typeof rec.direction === 'string'
        ? { direction: rec.direction as CalendarSyncDirection }
        : {})
    })
  }
  return result
}

function getProjectOnlyHint(projectPath: string | null, projectTrusted: boolean): string {
  if (!projectPath) {
    return 'Sync enablement and linked calendars are project-only. Open a trusted project to configure them.'
  }
  if (!projectTrusted) {
    return 'Trust this project in Settings → Extensions before enabling two-way sync or linking calendars.'
  }
  return 'Sync enablement and linked calendars are project-only. Switch to This Project to configure them.'
}

export function SettingsApp({ ctx }: { ctx: SettingsTabExtensionContext }): JSX.Element {
  const canUseProjectScope = Boolean(ctx.projectPath && ctx.projectTrusted)
  const [scope, setScope] = useState<'project' | 'user'>(() =>
    canUseProjectScope ? 'project' : 'user'
  )
  const isProjectScopeActive = canUseProjectScope && scope === 'project'

  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  // Static discovery data (never auto-probes MCP servers on open!)
  const [mcpServers, setMcpServers] = useState<ExtensionMcpServerSummary[]>([])
  const [localCalendars, setLocalCalendars] = useState<CalendarRecord[]>([])
  const [syncStatus, setSyncStatus] = useState<CalendarSyncStatusSnapshot | null>(null)
  const [syncLogs, setSyncLogs] = useState<SyncLogEntry[]>([])

  // Project-only sync settings (`'project'` scope strictly)
  const [syncEnabled, setSyncEnabled] = useState(false)
  const [linkedCalendars, setLinkedCalendars] = useState<CalendarLinkedCalendar[]>([])
  const linkedCalendarsRef = useRef<CalendarLinkedCalendar[]>([])
  linkedCalendarsRef.current = linkedCalendars

  // Inheritable sync defaults
  const [serverName, setServerName] = useState('')
  const [preset, setPreset] = useState<McpCalendarPresetSetting>('auto')
  const [direction, setDirection] = useState<CalendarSyncDirection>('two-way')
  const [conflictPolicy, setConflictPolicy] = useState<CalendarConflictPolicy>('last-write-wins')
  const [pollIntervalSeconds, setPollIntervalSeconds] = useState('120')
  const [autoPushOnChange, setAutoPushOnChange] = useState(true)
  const [lookbackDays, setLookbackDays] = useState('90')
  const [lookaheadDays, setLookaheadDays] = useState('365')
  const [customTools, setCustomTools] = useState<CustomMcpToolMapping>({})

  // Inheritable UI preferences
  const [defaultView, setDefaultView] = useState<CalendarViewMode>('week')
  const [weekStartsOn, setWeekStartsOn] = useState('1')
  const [defaultTimezone, setDefaultTimezone] = useState('')
  const [workingHoursStart, setWorkingHoursStart] = useState('9')
  const [workingHoursEnd, setWorkingHoursEnd] = useState('17')
  const [showWeekNumbers, setShowWeekNumbers] = useState(false)
  const [defaultDuration, setDefaultDuration] = useState('60')
  const [timeFormat, setTimeFormat] = useState<'12h' | '24h'>('24h')

  // Track last loaded/saved inheritable values so onBlur skips redundant writes when unchanged.
  const loadedValuesRef = useRef({
    pollIntervalSeconds: 120,
    lookbackDays: 90,
    lookaheadDays: 365,
    defaultDuration: 60,
    workingHoursStart: 9,
    workingHoursEnd: 17,
    defaultTimezone: '',
    customToolsJson: '{}'
  })

  // On-demand probe state (populated ONLY when clicking Test & Discover)
  const [probing, setProbing] = useState(false)
  const [probeResult, setProbeResult] = useState<CalendarProbeResult | null>(null)
  const [syncingNow, setSyncingNow] = useState(false)

  const loadSettings = useCallback(async (): Promise<void> => {
    try {
      const readScope = isProjectScopeActive ? 'effective' : 'user'
      const [all, projectEnabled, projectLinked] = await Promise.all([
        ctx.settings.getAll(readScope),
        canUseProjectScope ? ctx.settings.get<unknown>('sync.enabled', 'project') : Promise.resolve(false),
        canUseProjectScope
          ? ctx.settings.get<unknown>('sync.linkedCalendars', 'project')
          : Promise.resolve([])
      ])

      setSyncEnabled(canUseProjectScope ? projectEnabled === true : false)
      setLinkedCalendars(canUseProjectScope ? normalizeLinkedList(projectLinked) : [])

      setServerName(typeof all['sync.mcp.serverName'] === 'string' ? all['sync.mcp.serverName'] : '')
      setPreset(
        typeof all['sync.mcp.preset'] === 'string'
          ? (all['sync.mcp.preset'] as McpCalendarPresetSetting)
          : 'auto'
      )
      setDirection(
        typeof all['sync.direction'] === 'string'
          ? (all['sync.direction'] as CalendarSyncDirection)
          : 'two-way'
      )
      setConflictPolicy(
        typeof all['sync.conflictPolicy'] === 'string'
          ? (all['sync.conflictPolicy'] as CalendarConflictPolicy)
          : 'last-write-wins'
      )
      const loadedPoll =
        typeof all['sync.pollIntervalSeconds'] === 'number' ? all['sync.pollIntervalSeconds'] : 120
      const loadedLookback =
        typeof all['sync.lookbackDays'] === 'number' ? all['sync.lookbackDays'] : 90
      const loadedLookahead =
        typeof all['sync.lookaheadDays'] === 'number' ? all['sync.lookaheadDays'] : 365
      const loadedCustomTools =
        all['sync.mcp.customTools'] && typeof all['sync.mcp.customTools'] === 'object'
          ? (all['sync.mcp.customTools'] as CustomMcpToolMapping)
          : {}
      const loadedTimezone =
        typeof all['ui.defaultTimezone'] === 'string' ? all['ui.defaultTimezone'] : ''
      const loadedWorkStart =
        typeof all['ui.workingHoursStart'] === 'number' ? all['ui.workingHoursStart'] : 9
      const loadedWorkEnd =
        typeof all['ui.workingHoursEnd'] === 'number' ? all['ui.workingHoursEnd'] : 17
      const loadedDuration =
        typeof all['ui.defaultEventDurationMinutes'] === 'number'
          ? all['ui.defaultEventDurationMinutes']
          : 60

      loadedValuesRef.current = {
        pollIntervalSeconds: loadedPoll,
        lookbackDays: loadedLookback,
        lookaheadDays: loadedLookahead,
        defaultDuration: loadedDuration,
        workingHoursStart: loadedWorkStart,
        workingHoursEnd: loadedWorkEnd,
        defaultTimezone: loadedTimezone,
        customToolsJson: JSON.stringify(loadedCustomTools)
      }

      setPollIntervalSeconds(String(loadedPoll))
      setAutoPushOnChange(
        typeof all['sync.autoPushOnChange'] === 'boolean' ? all['sync.autoPushOnChange'] : true
      )
      setLookbackDays(String(loadedLookback))
      setLookaheadDays(String(loadedLookahead))
      setCustomTools(loadedCustomTools)

      setDefaultView(
        typeof all['ui.defaultView'] === 'string'
          ? (all['ui.defaultView'] as CalendarViewMode)
          : 'week'
      )
      setWeekStartsOn(
        typeof all['ui.weekStartsOn'] === 'number' ? String(all['ui.weekStartsOn']) : '1'
      )
      setDefaultTimezone(loadedTimezone)
      setWorkingHoursStart(String(loadedWorkStart))
      setWorkingHoursEnd(String(loadedWorkEnd))
      setShowWeekNumbers(all['ui.showWeekNumbers'] === true)
      setDefaultDuration(String(loadedDuration))
      setTimeFormat(all['ui.timeFormat'] === '12h' ? '12h' : '24h')
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setLoaded(true)
    }
  }, [canUseProjectScope, ctx.settings, isProjectScopeActive])

  const loadStaticRuntimeData = useCallback(async (): Promise<void> => {
    try {
      const [servers, status, logs] = await Promise.all([
        ctx.rpc.call<ExtensionMcpServerSummary[]>('calendar.listMcpServers'),
        ctx.rpc.call<CalendarSyncStatusSnapshot | null>('calendar.getSyncStatus'),
        ctx.rpc.call<SyncLogEntry[] | null>('calendar.getSyncLogs')
      ])
      setMcpServers(Array.isArray(servers) ? servers : [])
      setSyncStatus(status ?? null)
      setSyncLogs(Array.isArray(logs) ? logs : [])

      if (ctx.projectPath) {
        const snap = await ctx.rpc.call<CalendarSnapshot | null>('calendar.getSnapshot', {})
        if (snap?.calendars) {
          setLocalCalendars(snap.calendars)
        }
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    }
  }, [ctx.rpc, ctx.projectPath])

  useEffect(() => {
    void loadSettings()
  }, [loadSettings])

  useEffect(() => {
    void loadStaticRuntimeData()
    const offSettings = ctx.settings.onChange?.(() => {
      void loadSettings()
    })
    const offRpcEvent = ctx.rpc.onEvent?.((evt) => {
      if (evt.event === EVENT_CALENDAR_SYNC_STATUS && evt.payload && typeof evt.payload === 'object') {
        setSyncStatus(evt.payload as CalendarSyncStatusSnapshot)
      }
    })
    return () => {
      offSettings?.()
      offRpcEvent?.()
    }
  }, [ctx.rpc, ctx.settings, loadSettings, loadStaticRuntimeData])

  const writeInheritable = async (key: string, value: unknown): Promise<void> => {
    const targetScope: 'project' | 'user' = isProjectScopeActive ? 'project' : 'user'
    setSaving(true)
    setErrorMsg(null)
    try {
      await ctx.settings.set(key, value, targetScope)
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const writeProjectOnly = async (key: 'sync.enabled' | 'sync.linkedCalendars', value: unknown): Promise<void> => {
    if (!isProjectScopeActive) return
    setSaving(true)
    setErrorMsg(null)
    try {
      await ctx.settings.set(key, value, 'project')
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const handleProbe = async (): Promise<void> => {
    if (!serverName.trim()) {
      setErrorMsg('Select an MCP server before testing.')
      return
    }
    setProbing(true)
    setErrorMsg(null)
    try {
      const result = await ctx.rpc.call<CalendarProbeResult>('calendar.probeSync', {
        serverName: serverName.trim(),
        preset,
        ...(preset === 'custom' ? { customTools } : {})
      })
      setProbeResult(result)
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setProbing(false)
    }
  }

  const handleSyncNow = async (): Promise<void> => {
    setSyncingNow(true)
    setErrorMsg(null)
    try {
      const status = await ctx.rpc.call<CalendarSyncStatusSnapshot>('calendar.syncNow')
      setSyncStatus(status)
      const logs = await ctx.rpc.call<SyncLogEntry[]>('calendar.getSyncLogs')
      setSyncLogs(Array.isArray(logs) ? logs : [])
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setSyncingNow(false)
    }
  }

  const handleClearLogs = async (): Promise<void> => {
    try {
      await ctx.rpc.call('calendar.clearSyncLogs')
      setSyncLogs([])
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    }
  }

  const ensureDedicatedLocalCalendar = async (
    remote: Pick<RemoteCalendarInfo, 'id' | 'name' | 'color' | 'timezone' | 'description'>,
    syncDirection?: CalendarSyncDirection
  ): Promise<string> => {
    const effectiveServer = serverName.trim() || probeResult?.serverName || 'mcp'
    const ensured = await ctx.rpc.call<CalendarRecord>('calendar.ensureRemoteCalendar', {
      serverName: effectiveServer,
      remoteCalendarId: remote.id,
      name: remote.name?.trim() || remote.id,
      ...(remote.color ? { color: remote.color } : {}),
      ...(remote.timezone ? { timezone: remote.timezone } : {}),
      ...(remote.description ? { description: remote.description } : {}),
      ...(syncDirection ? { syncDirection } : {})
    })
    setLocalCalendars((prev) => {
      const idx = prev.findIndex((c) => c.id === ensured.id)
      if (idx >= 0) return prev.map((c, i) => (i === idx ? ensured : c))
      return [...prev, ensured]
    })
    return ensured.id
  }

  const upsertLinkedCalendar = async (
    remote: Pick<RemoteCalendarInfo, 'id' | 'name' | 'color' | 'timezone' | 'description'>,
    patch: Partial<CalendarLinkedCalendar> & { autoCreateLocal?: boolean }
  ): Promise<void> => {
    if (!isProjectScopeActive) return
    const currentList = linkedCalendarsRef.current
    const existingIdx = currentList.findIndex((item) => item.remoteCalendarId === remote.id)
    const existing = existingIdx >= 0 ? currentList[existingIdx] : undefined
    const usedEnabled = getUsedLocalIdsByOtherEnabled(currentList, remote.id)
    const { autoCreateLocal, ...linkPatch } = patch

    const targetEnabled = linkPatch.enabled ?? existing?.enabled ?? true
    let resolvedLocalId: string | undefined = linkPatch.localCalendarId ?? existing?.localCalendarId

    if (autoCreateLocal) {
      setSaving(true)
      setErrorMsg(null)
      try {
        resolvedLocalId = await ensureDedicatedLocalCalendar(
          remote,
          linkPatch.direction ?? existing?.direction
        )
      } catch (err: unknown) {
        setErrorMsg(err instanceof Error ? err.message : String(err))
        setSaving(false)
        return
      }
    } else if (linkPatch.localCalendarId && usedEnabled.has(linkPatch.localCalendarId)) {
      setErrorMsg('That local calendar is already linked to another enabled remote calendar.')
      return
    } else if (!resolvedLocalId || (targetEnabled && usedEnabled.has(resolvedLocalId))) {
      const availableId = findAvailableLocalCalendarId(localCalendars, currentList, remote.id)
      if (availableId && !usedEnabled.has(availableId)) {
        resolvedLocalId = availableId
      } else {
        setSaving(true)
        setErrorMsg(null)
        try {
          resolvedLocalId = await ensureDedicatedLocalCalendar(
            remote,
            linkPatch.direction ?? existing?.direction
          )
        } catch (err: unknown) {
          setErrorMsg(err instanceof Error ? err.message : String(err))
          setSaving(false)
          return
        }
      }
    }

    const latestList = linkedCalendarsRef.current
    const latestIdx = latestList.findIndex((item) => item.remoteCalendarId === remote.id)
    const remoteName = remote.name?.trim() || undefined
    let next: CalendarLinkedCalendar[]
    if (latestIdx >= 0) {
      next = latestList.map((item, idx) =>
        idx === latestIdx
          ? {
              ...item,
              ...linkPatch,
              localCalendarId: resolvedLocalId
            }
          : item
      )
    } else {
      next = [
        ...latestList,
        {
          localCalendarId: resolvedLocalId,
          remoteCalendarId: remote.id,
          ...(remoteName ? { remoteCalendarName: remoteName } : {}),
          enabled: linkPatch.enabled ?? true,
          ...(linkPatch.direction ? { direction: linkPatch.direction } : {})
        }
      ]
    }
    linkedCalendarsRef.current = next
    setLinkedCalendars(next)
    await writeProjectOnly('sync.linkedCalendars', next)
  }

  if (!loaded) {
    return <LoadingState label="Loading Calendar settings…" />
  }

  const projectOnlyHint = getProjectOnlyHint(ctx.projectPath, ctx.projectTrusted)
  const remoteCalendarRows = probeResult?.calendars ?? []
  const hasEnabledLinks = linkedCalendars.some((item) => item.enabled)
  const noLinkedCalendarsActive =
    isProjectScopeActive && syncEnabled && !hasEnabledLinks

  return (
    <div className="cal-settings">
      <SettingsStack>
        <SettingsHeader
          title="Calendar"
          lead="Configure default calendar display preferences and optional MCP two-way sync."
          actions={
            <SettingsScopeSwitch
              value={scope}
              projectDisabled={!canUseProjectScope}
              onChange={setScope}
            />
          }
        />

        {errorMsg && (
          <Banner tone="err" onDismiss={() => setErrorMsg(null)}>
            {errorMsg}
          </Banner>
        )}

        <SettingsSection>
          <h4>Two-Way Sync</h4>
          {!isProjectScopeActive && (
            <Banner tone="info">{projectOnlyHint}</Banner>
          )}
          <SettingsToggleRow
            title="Enable two-way sync"
            description={
              isProjectScopeActive
                ? 'Sync this project’s linked calendars with the configured MCP server.'
                : projectOnlyHint
            }
            ariaLabel="Enable two-way sync"
            checked={isProjectScopeActive ? syncEnabled : false}
            disabled={saving || !isProjectScopeActive}
            onCheckedChange={(checked) => {
              setSyncEnabled(checked)
              void writeProjectOnly('sync.enabled', checked)
            }}
          />

          <div className="cal-settings-grid">
            <Field label="MCP Server">
              <Select
                value={serverName}
                onChange={(e) => {
                  const val = e.target.value
                  setServerName(val)
                  setProbeResult(null)
                  void writeInheritable('sync.mcp.serverName', val || null)
                }}
              >
                <option value="">Select server…</option>
                {mcpServers.map((srv) => (
                  <option key={`${srv.scope}:${srv.name}`} value={srv.name}>
                    {srv.name} ({srv.scope}, {srv.transport})
                  </option>
                ))}
              </Select>
            </Field>

            <Field label="Preset">
              <Select
                value={preset}
                onChange={(e) => {
                  const val = e.target.value as McpCalendarPresetSetting
                  setPreset(val)
                  void writeInheritable('sync.mcp.preset', val)
                }}
              >
                <option value="auto">Auto-detect</option>
                <option value="composio-google-calendar">Composio Google Calendar</option>
                <option value="composio-tool-router">Composio Tool Router</option>
                <option value="custom">Custom mapping</option>
              </Select>
            </Field>

            <Field label="Conflict policy">
              <Select
                value={conflictPolicy}
                onChange={(e) => {
                  const val = e.target.value as CalendarConflictPolicy
                  setConflictPolicy(val)
                  void writeInheritable('sync.conflictPolicy', val)
                }}
              >
                <option value="last-write-wins">Last write wins</option>
                <option value="prefer-remote">Prefer remote</option>
                <option value="prefer-local">Prefer local</option>
              </Select>
            </Field>

            <Field label="Poll interval (seconds, 0 = manual)">
              <Input
                type="number"
                min={0}
                value={pollIntervalSeconds}
                onChange={(e) => setPollIntervalSeconds(e.target.value)}
                onBlur={() => {
                  const raw = Number.parseInt(pollIntervalSeconds, 10)
                  const parsed = Math.max(0, Number.isNaN(raw) ? 0 : raw)
                  setPollIntervalSeconds(String(parsed))
                  if (parsed === loadedValuesRef.current.pollIntervalSeconds) return
                  loadedValuesRef.current.pollIntervalSeconds = parsed
                  void writeInheritable('sync.pollIntervalSeconds', parsed)
                }}
              />
            </Field>

            <Field label="Default direction">
              <Select
                value={direction}
                onChange={(e) => {
                  const val = e.target.value as CalendarSyncDirection
                  setDirection(val)
                  void writeInheritable('sync.direction', val)
                }}
              >
                <option value="two-way">Two-way</option>
                <option value="pull-only">Pull only</option>
                <option value="push-only">Push only</option>
              </Select>
            </Field>

            <Field label="Sync window (lookback / lookahead days)">
              <div className="cal-settings-actions">
                <Input
                  type="number"
                  min={0}
                  aria-label="Lookback days"
                  value={lookbackDays}
                  onChange={(e) => setLookbackDays(e.target.value)}
                  onBlur={() => {
                    const raw = Number.parseInt(lookbackDays, 10)
                    const parsed = Math.max(0, Number.isNaN(raw) ? 0 : raw)
                    setLookbackDays(String(parsed))
                    if (parsed === loadedValuesRef.current.lookbackDays) return
                    loadedValuesRef.current.lookbackDays = parsed
                    void writeInheritable('sync.lookbackDays', parsed)
                  }}
                />
                <Input
                  type="number"
                  min={1}
                  aria-label="Lookahead days"
                  value={lookaheadDays}
                  onChange={(e) => setLookaheadDays(e.target.value)}
                  onBlur={() => {
                    const raw = Number.parseInt(lookaheadDays, 10)
                    const parsed = Math.max(1, Number.isNaN(raw) ? 365 : raw)
                    setLookaheadDays(String(parsed))
                    if (parsed === loadedValuesRef.current.lookaheadDays) return
                    loadedValuesRef.current.lookaheadDays = parsed
                    void writeInheritable('sync.lookaheadDays', parsed)
                  }}
                />
              </div>
            </Field>
          </div>

          <SettingsToggleRow
            title="Auto-push local changes"
            description="Queue remote pushes immediately when you or Pi edit events in this project."
            ariaLabel="Auto-push local changes"
            checked={autoPushOnChange}
            disabled={saving}
            onCheckedChange={(checked) => {
              setAutoPushOnChange(checked)
              void writeInheritable('sync.autoPushOnChange', checked)
            }}
          />

          {preset === 'custom' && (
            <Disclosure title="Custom MCP tool mapping" defaultExpanded>
              <div className="cal-settings-grid">
                {(
                  [
                    ['listCalendars', 'List calendars tool'],
                    ['listEvents', 'List events tool'],
                    ['createEvent', 'Create event tool'],
                    ['updateEvent', 'Update event tool'],
                    ['deleteEvent', 'Delete event tool']
                  ] as const
                ).map(([field, label]) => (
                  <Field key={field} label={label}>
                    <Input
                      value={customTools[field] ?? ''}
                      onChange={(e) =>
                        setCustomTools((prev) => ({ ...prev, [field]: e.target.value }))
                      }
                      onBlur={() => {
                        const serialized = JSON.stringify(customTools)
                        if (serialized === loadedValuesRef.current.customToolsJson) return
                        loadedValuesRef.current.customToolsJson = serialized
                        void writeInheritable('sync.mcp.customTools', customTools)
                      }}
                    />
                  </Field>
                ))}
              </div>
            </Disclosure>
          )}

          <div className="cal-settings-actions">
            <Button
              variant="secondary"
              size="sm"
              icon="connect"
              disabled={probing || !serverName}
              onClick={() => void handleProbe()}
            >
              {probing ? 'Testing…' : 'Test & Discover'}
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon="refresh"
              disabled={syncingNow || !isProjectScopeActive || !syncEnabled || !hasEnabledLinks}
              onClick={() => void handleSyncNow()}
            >
              {syncingNow ? 'Syncing…' : 'Sync Now'}
            </Button>
            {syncStatus && (
              <Badge
                tone={
                  syncStatus.state === 'idle' &&
                  (syncStatus.linkedCalendarCount === 0 || noLinkedCalendarsActive)
                    ? 'warn'
                    : syncStatus.state === 'idle'
                      ? 'ok'
                      : syncStatus.state === 'auth_required'
                        ? 'warn'
                        : syncStatus.state === 'error'
                          ? 'err'
                          : 'neutral'
                }
              >
                {syncStatus.state === 'idle' &&
                (syncStatus.linkedCalendarCount === 0 || noLinkedCalendarsActive)
                  ? 'No calendars linked'
                  : `${syncStatus.state} · ${formatRelativeTimestamp(syncStatus.lastSyncedAt)}`}
              </Badge>
            )}
          </div>

          {noLinkedCalendarsActive && (
            <Banner tone="warn">
              No calendars linked yet. Click <strong>Test &amp; Discover</strong> and link at least
              one calendar below to start syncing.
            </Banner>
          )}

          {probeResult && (
            <Banner tone={probeResult.ok ? 'ok' : probeResult.needsAuth ? 'warn' : 'err'}>
              <div>
                {probeResult.ok
                  ? `Connected to ${probeResult.serverName} (${probeResult.detectedPreset ?? 'custom'}, ${probeResult.toolCount} tools).`
                  : probeResult.error ?? 'Probe failed.'}
                {isSafeHttpUrl(probeResult.connectUrl) && (
                  <>
                    {' '}
                    <a
                      className="cal-connect-link"
                      href={probeResult.connectUrl.trim()}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Authorize account
                    </a>
                  </>
                )}
              </div>
            </Banner>
          )}

          {probeResult && Object.keys(probeResult.matchedTools).length > 0 && (
            <div className="cal-tool-list">
              {Object.entries(probeResult.matchedTools).map(([op, toolName]) => (
                <div key={op} className="cal-tool-item">
                  <span>{op}</span>
                  <Badge tone={toolName ? 'ok' : 'neutral'}>{toolName ?? 'Missing'}</Badge>
                </div>
              ))}
            </div>
          )}
        </SettingsSection>

        <SettingsSection>
          <h4>Linked Calendars</h4>
          {!isProjectScopeActive && (
            <p className="cal-inline-hint">{projectOnlyHint}</p>
          )}

          <div className="cal-link-table">
            {remoteCalendarRows.length === 0 && linkedCalendars.length === 0 && (
              <div className="cal-empty-inline">
                Click <strong>Test &amp; Discover</strong> to list remote calendars available for linking.
              </div>
            )}

            {remoteCalendarRows.map((remoteCal) => {
              const existing = linkedCalendars.find(
                (item) => item.remoteCalendarId === remoteCal.id
              )
              const usedEnabled = getUsedLocalIdsByOtherEnabled(linkedCalendars, remoteCal.id)
              const defaultLocalId =
                findAvailableLocalCalendarId(localCalendars, linkedCalendars, remoteCal.id) ??
                AUTO_CREATE_LOCAL_VALUE
              const selectValue = existing?.localCalendarId ?? defaultLocalId
              const hasSelectedLocal =
                selectValue === AUTO_CREATE_LOCAL_VALUE ||
                localCalendars.some((cal) => cal.id === selectValue)
              return (
                <div key={remoteCal.id} className="cal-link-row">
                  <div>
                    <div className="cal-link-remote-name">{remoteCal.name}</div>
                    <div className="cal-link-remote-id">{remoteCal.id}</div>
                  </div>
                  <Select
                    aria-label={`Local calendar for ${remoteCal.name}`}
                    disabled={!isProjectScopeActive}
                    value={selectValue}
                    onChange={(e) => {
                      const val = e.target.value
                      if (val === AUTO_CREATE_LOCAL_VALUE) {
                        void upsertLinkedCalendar(remoteCal, {
                          autoCreateLocal: true,
                          enabled: existing?.enabled ?? false
                        })
                      } else {
                        void upsertLinkedCalendar(remoteCal, {
                          localCalendarId: val,
                          enabled: existing?.enabled ?? false
                        })
                      }
                    }}
                  >
                    {!hasSelectedLocal && (
                      <option value={selectValue}>{selectValue}</option>
                    )}
                    {localCalendars.map((cal) => {
                      const taken = usedEnabled.has(cal.id)
                      return (
                        <option key={cal.id} value={cal.id} disabled={taken}>
                          {taken ? `${cal.name} (linked)` : cal.name}
                        </option>
                      )
                    })}
                    <option value={AUTO_CREATE_LOCAL_VALUE}>
                      New calendar: {remoteCal.name}
                    </option>
                  </Select>
                  <Select
                    aria-label={`Sync direction for ${remoteCal.name}`}
                    disabled={!isProjectScopeActive}
                    value={existing?.direction ?? direction}
                    onChange={(e) =>
                      void upsertLinkedCalendar(remoteCal, {
                        direction: e.target.value as CalendarSyncDirection,
                        enabled: existing?.enabled ?? true
                      })
                    }
                  >
                    <option value="two-way">Two-way</option>
                    <option value="pull-only">Pull only</option>
                    <option value="push-only">Push only</option>
                  </Select>
                  <Button
                    variant={existing?.enabled ? 'primary' : 'secondary'}
                    size="sm"
                    disabled={!isProjectScopeActive || saving}
                    onClick={() =>
                      void upsertLinkedCalendar(remoteCal, {
                        enabled: !(existing?.enabled === true)
                      })
                    }
                  >
                    {existing?.enabled ? 'Linked' : 'Link'}
                  </Button>
                </div>
              )
            })}

            {linkedCalendars
              .filter((item) => !remoteCalendarRows.some((r) => r.id === item.remoteCalendarId))
              .map((item) => {
                const usedEnabled = getUsedLocalIdsByOtherEnabled(
                  linkedCalendars,
                  item.remoteCalendarId
                )
                const remoteStub = {
                  id: item.remoteCalendarId,
                  name: item.remoteCalendarName ?? item.remoteCalendarId
                }
                const hasSelectedLocal = localCalendars.some(
                  (cal) => cal.id === item.localCalendarId
                )
                return (
                  <div key={item.remoteCalendarId} className="cal-link-row">
                    <div>
                      <div className="cal-link-remote-name">
                        {item.remoteCalendarName ?? item.remoteCalendarId}
                      </div>
                      <div className="cal-link-remote-id">{item.remoteCalendarId}</div>
                    </div>
                    <Select
                      aria-label={`Local calendar for ${item.remoteCalendarId}`}
                      disabled={!isProjectScopeActive}
                      value={item.localCalendarId}
                      onChange={(e) => {
                        const val = e.target.value
                        if (val === AUTO_CREATE_LOCAL_VALUE) {
                          void upsertLinkedCalendar(remoteStub, { autoCreateLocal: true })
                        } else {
                          void upsertLinkedCalendar(remoteStub, { localCalendarId: val })
                        }
                      }}
                    >
                      {!hasSelectedLocal && (
                        <option value={item.localCalendarId}>{item.localCalendarId}</option>
                      )}
                      {localCalendars.map((cal) => {
                        const taken = usedEnabled.has(cal.id)
                        return (
                          <option key={cal.id} value={cal.id} disabled={taken}>
                            {taken ? `${cal.name} (linked)` : cal.name}
                          </option>
                        )
                      })}
                      <option value={AUTO_CREATE_LOCAL_VALUE}>
                        New calendar: {remoteStub.name}
                      </option>
                    </Select>
                    <Select
                      aria-label={`Sync direction for ${item.remoteCalendarId}`}
                      disabled={!isProjectScopeActive}
                      value={item.direction ?? direction}
                      onChange={(e) =>
                        void upsertLinkedCalendar(remoteStub, {
                          direction: e.target.value as CalendarSyncDirection
                        })
                      }
                    >
                      <option value="two-way">Two-way</option>
                      <option value="pull-only">Pull only</option>
                      <option value="push-only">Push only</option>
                    </Select>
                    <div className="cal-settings-actions">
                      {!item.enabled && (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={!isProjectScopeActive || saving}
                          onClick={() =>
                            void upsertLinkedCalendar(remoteStub, { enabled: true })
                          }
                        >
                          Link
                        </Button>
                      )}
                      <Button
                        variant={item.enabled ? 'secondary' : 'ghost'}
                        size="sm"
                        disabled={!isProjectScopeActive}
                        onClick={() => {
                          const next = linkedCalendarsRef.current.filter(
                            (entry) => entry.remoteCalendarId !== item.remoteCalendarId
                          )
                          linkedCalendarsRef.current = next
                          setLinkedCalendars(next)
                          void writeProjectOnly('sync.linkedCalendars', next)
                        }}
                      >
                        Unlink
                      </Button>
                    </div>
                  </div>
                )
              })}
          </div>
        </SettingsSection>

        <SettingsSection>
          <h4>Display Preferences</h4>
          <div className="cal-settings-grid">
            <Field label="Default view">
              <Select
                value={defaultView}
                onChange={(e) => {
                  const val = e.target.value as CalendarViewMode
                  setDefaultView(val)
                  void writeInheritable('ui.defaultView', val)
                }}
              >
                <option value="month">Month</option>
                <option value="week">Week</option>
                <option value="day">Day</option>
                <option value="agenda">Agenda</option>
              </Select>
            </Field>

            <Field label="Week starts on">
              <Select
                value={weekStartsOn}
                onChange={(e) => {
                  setWeekStartsOn(e.target.value)
                  void writeInheritable('ui.weekStartsOn', Number(e.target.value))
                }}
              >
                <option value="0">Sunday</option>
                <option value="1">Monday</option>
                <option value="6">Saturday</option>
              </Select>
            </Field>

            <Field label="Time format">
              <Select
                value={timeFormat}
                onChange={(e) => {
                  const val = e.target.value as '12h' | '24h'
                  setTimeFormat(val)
                  void writeInheritable('ui.timeFormat', val)
                }}
              >
                <option value="24h">24-hour (14:00)</option>
                <option value="12h">12-hour (2:00 PM)</option>
              </Select>
            </Field>

            <Field label="Default event duration (minutes)">
              <Input
                type="number"
                min={15}
                step={15}
                value={defaultDuration}
                onChange={(e) => setDefaultDuration(e.target.value)}
                onBlur={() => {
                  const raw = Number.parseInt(defaultDuration, 10)
                  const parsed = Math.max(15, Number.isNaN(raw) ? 60 : raw)
                  setDefaultDuration(String(parsed))
                  if (parsed === loadedValuesRef.current.defaultDuration) return
                  loadedValuesRef.current.defaultDuration = parsed
                  void writeInheritable('ui.defaultEventDurationMinutes', parsed)
                }}
              />
            </Field>

            <Field label="Working hours start (0–23)">
              <Input
                type="number"
                min={0}
                max={23}
                value={workingHoursStart}
                onChange={(e) => setWorkingHoursStart(e.target.value)}
                onBlur={() => {
                  const raw = Number.parseInt(workingHoursStart, 10)
                  const parsed = Math.min(23, Math.max(0, Number.isNaN(raw) ? 0 : raw))
                  setWorkingHoursStart(String(parsed))
                  if (parsed === loadedValuesRef.current.workingHoursStart) return
                  loadedValuesRef.current.workingHoursStart = parsed
                  void writeInheritable('ui.workingHoursStart', parsed)
                }}
              />
            </Field>

            <Field label="Working hours end (1–24)">
              <Input
                type="number"
                min={1}
                max={24}
                value={workingHoursEnd}
                onChange={(e) => setWorkingHoursEnd(e.target.value)}
                onBlur={() => {
                  const raw = Number.parseInt(workingHoursEnd, 10)
                  const parsed = Math.min(24, Math.max(1, Number.isNaN(raw) ? 17 : raw))
                  setWorkingHoursEnd(String(parsed))
                  if (parsed === loadedValuesRef.current.workingHoursEnd) return
                  loadedValuesRef.current.workingHoursEnd = parsed
                  void writeInheritable('ui.workingHoursEnd', parsed)
                }}
              />
            </Field>

            <Field label="Default timezone">
              <Input
                value={defaultTimezone}
                placeholder="System timezone"
                onChange={(e) => setDefaultTimezone(e.target.value)}
                onBlur={() => {
                  const trimmed = defaultTimezone.trim()
                  if (trimmed === loadedValuesRef.current.defaultTimezone) return
                  loadedValuesRef.current.defaultTimezone = trimmed
                  void writeInheritable('ui.defaultTimezone', trimmed)
                }}
              />
            </Field>
          </div>

          <SettingsToggleRow
            title="Show week numbers"
            description="Display ISO week numbers along the left edge of Month view."
            ariaLabel="Show week numbers"
            checked={showWeekNumbers}
            disabled={saving}
            onCheckedChange={(checked) => {
              setShowWeekNumbers(checked)
              void writeInheritable('ui.showWeekNumbers', checked)
            }}
          />
        </SettingsSection>

        <SettingsSection>
          <h4>Sync Log</h4>
          <div className="cal-settings-actions">
            <Button
              variant="secondary"
              size="sm"
              icon="refresh"
              onClick={() => void loadStaticRuntimeData()}
            >
              Refresh
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon="trash"
              disabled={syncLogs.length === 0}
              onClick={() => void handleClearLogs()}
            >
              Clear Logs
            </Button>
          </div>
          {syncLogs.length === 0 ? (
            <div className="cal-empty-inline">No sync activity recorded yet.</div>
          ) : (
            <div className="cal-log-list">
              {syncLogs.slice(-40).reverse().map((entry) => (
                <div key={entry.id} className="cal-log-row">
                  <div className="cal-log-head">
                    <Badge
                      tone={
                        entry.level === 'error'
                          ? 'err'
                          : entry.level === 'warning' || entry.level === 'conflict'
                            ? 'warn'
                            : 'neutral'
                      }
                    >
                      {entry.level}
                    </Badge>
                    <span className="cal-log-time">{formatRelativeTimestamp(entry.timestamp)}</span>
                  </div>
                  <div>{entry.message}</div>
                </div>
              ))}
            </div>
          )}
        </SettingsSection>
      </SettingsStack>
    </div>
  )
}
