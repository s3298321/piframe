import { useCallback, useEffect, useState, type JSX } from 'react'
import {
  Banner,
  Button,
  Field,
  FormGrid,
  Input,
  LoadingState,
  Select,
  SettingsDivider,
  SettingsHeader,
  SettingsRow,
  SettingsScopeSwitch,
  SettingsSection,
  SettingsStack,
  SettingsToggleRow,
  ShortcutRecorder
} from '@piframe/ui/react'
import { normalizeMarkdownSettings } from '../core/settings'
import {
  formatShortcutLabel,
  MAX_SKETCH_SIZE,
  MIN_SKETCH_SIZE,
  normalizeAssetsDir,
  validShortcut
} from '../core/sketch'
import {
  DEFAULT_MARKDOWN_SETTINGS,
  type ExtensionSettingsScope,
  type MarkdownExtensionSettings,
  type SettingsTabExtensionContext,
  type TextLayout
} from '../shared/types'

export function SettingsApp({ ctx }: { ctx: SettingsTabExtensionContext }): JSX.Element {
  const canUseProjectScope = Boolean(ctx.projectPath && ctx.projectTrusted)
  const [scope, setScope] = useState<ExtensionSettingsScope>(() =>
    canUseProjectScope ? 'project' : 'user'
  )
  const [loaded, setLoaded] = useState(false)
  const [assetsDir, setAssetsDir] = useState(DEFAULT_MARKDOWN_SETTINGS.assetsDir)
  const [textLayout, setTextLayout] = useState<TextLayout>(DEFAULT_MARKDOWN_SETTINGS.textLayout)
  const [showLineNumbers, setShowLineNumbers] = useState(DEFAULT_MARKDOWN_SETTINGS.showLineNumbers)
  const [sketchWidth, setSketchWidth] = useState(DEFAULT_MARKDOWN_SETTINGS.sketch.width)
  const [sketchHeight, setSketchHeight] = useState(DEFAULT_MARKDOWN_SETTINGS.sketch.height)
  const [sketchShortcut, setSketchShortcut] = useState(DEFAULT_MARKDOWN_SETTINGS.sketch.shortcut)
  const [statusMsg, setStatusMsg] = useState('')
  const [errorMsg, setErrorMsg] = useState('')
  const [saving, setSaving] = useState(false)

  const syncFromSettings = useCallback((next: MarkdownExtensionSettings) => {
    setAssetsDir(next.assetsDir)
    setTextLayout(next.textLayout)
    setShowLineNumbers(next.showLineNumbers)
    setSketchWidth(next.sketch.width)
    setSketchHeight(next.sketch.height)
    setSketchShortcut(next.sketch.shortcut)
  }, [])

  const loadSettings = useCallback(async (): Promise<void> => {
    try {
      const readScope = canUseProjectScope && scope === 'project' ? 'effective' : 'user'
      const raw = await ctx.settings.getAll(readScope)
      syncFromSettings(normalizeMarkdownSettings(raw))
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setLoaded(true)
    }
  }, [canUseProjectScope, ctx.settings, scope, syncFromSettings])

  useEffect(() => {
    void loadSettings()
    const off = ctx.settings.onChange(() => {
      void loadSettings()
    })
    return () => {
      off()
    }
  }, [ctx.settings, loadSettings])

  const captureSketchShortcut = useCallback((event: KeyboardEvent): string | null => {
    if (['Meta', 'Control', 'Shift', 'Alt', 'Tab'].includes(event.key)) return null
    const key = event.code.replace(/^(Key|Digit)/, '').toLowerCase()
    const combo = [
      event.metaKey || event.ctrlKey ? 'Mod' : '',
      event.altKey ? 'Alt' : '',
      event.shiftKey ? 'Shift' : '',
      key
    ]
      .filter(Boolean)
      .join('-')
    if (validShortcut(combo)) {
      setErrorMsg('')
      return combo
    }
    setErrorMsg('Use Cmd/Ctrl + a non-reserved letter or digit (e.g. Cmd/Ctrl+E).')
    return null
  }, [])

  const saveAll = async (): Promise<void> => {
    setSaving(true)
    setErrorMsg('')
    setStatusMsg('')
    try {
      const cleanAssets = normalizeAssetsDir(assetsDir)
      const width = Math.max(MIN_SKETCH_SIZE, Math.min(MAX_SKETCH_SIZE, Math.round(Number(sketchWidth) || 450)))
      const height = Math.max(MIN_SKETCH_SIZE, Math.min(MAX_SKETCH_SIZE, Math.round(Number(sketchHeight) || 300)))
      const shortcut = validShortcut(sketchShortcut) ? sketchShortcut : DEFAULT_MARKDOWN_SETTINGS.sketch.shortcut

      const targetScope: ExtensionSettingsScope = canUseProjectScope ? scope : 'user'
      await ctx.settings.set('assetsDir', cleanAssets, targetScope)
      await ctx.settings.set('textLayout', textLayout, targetScope)
      await ctx.settings.set('showLineNumbers', showLineNumbers, targetScope)
      await ctx.settings.set('sketch', { width, height, shortcut }, targetScope)

      syncFromSettings({
        assetsDir: cleanAssets,
        textLayout,
        showLineNumbers,
        sketch: { width, height, shortcut }
      })
      setStatusMsg(targetScope === 'project' ? 'Saved project override.' : 'Saved global defaults.')
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const resetDefaults = async (): Promise<void> => {
    setSaving(true)
    setErrorMsg('')
    setStatusMsg('')
    try {
      const targetScope: ExtensionSettingsScope = canUseProjectScope ? scope : 'user'
      await ctx.settings.reset(targetScope)
      const readScope = targetScope === 'project' ? 'effective' : 'user'
      const raw = await ctx.settings.getAll(readScope)
      syncFromSettings(normalizeMarkdownSettings(raw))
      setStatusMsg(targetScope === 'project' ? 'Cleared project overrides.' : 'Reset to defaults.')
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  if (!loaded) {
    return <LoadingState label="Loading Markdown settings…" className="pmd-settings" />
  }

  return (
    <SettingsStack className="pmd-settings">
      <SettingsHeader
        title="Markdown"
        lead="Configure live-preview editor defaults, pasted image & sketch storage, and inline vector sketch settings."
        actions={
          canUseProjectScope ? (
            <SettingsScopeSwitch value={scope} onChange={setScope} />
          ) : undefined
        }
      />

      <SettingsSection>
        <h4>Project Assets Folder</h4>
        <p className="pf-settings-row-desc pmd-help">
          Project-relative folder where pasted images and inline sketches (<code>.sketch.svg</code>) are saved.
        </p>
        <Input
          type="text"
          aria-label="Assets folder path"
          value={assetsDir}
          placeholder=".assets"
          onChange={(event) => setAssetsDir(event.target.value)}
        />
      </SettingsSection>

      <SettingsDivider />

      <SettingsSection>
        <h4>Editor &amp; Sketches</h4>

        <SettingsRow
          title="Text layout"
          description="Centered 680px reading column (Thin) or full pane width (Wide)"
          className="pmd-layout-row"
        >
          <Select
            aria-label="Text layout"
            autoWidth
            value={textLayout}
            onChange={(event) => setTextLayout(event.target.value === 'wide' ? 'wide' : 'thin')}
          >
            <option value="thin">Thin (centered)</option>
            <option value="wide">Wide (full width)</option>
          </Select>
        </SettingsRow>

        <SettingsDivider />

        <SettingsToggleRow
          title="Line numbers"
          description="Show line numbers in the Markdown editor gutter"
          ariaLabel="Show line numbers"
          checked={showLineNumbers}
          onCheckedChange={setShowLineNumbers}
        />

        <SettingsDivider />

        <FormGrid className="pmd-sketch-grid">
          <Field label="Sketch default width (px)">
            <Input
              type="number"
              min={MIN_SKETCH_SIZE}
              max={MAX_SKETCH_SIZE}
              value={sketchWidth}
              onChange={(event) => setSketchWidth(Number(event.target.value))}
            />
          </Field>
          <Field label="Sketch default height (px)">
            <Input
              type="number"
              min={MIN_SKETCH_SIZE}
              max={MAX_SKETCH_SIZE}
              value={sketchHeight}
              onChange={(event) => setSketchHeight(Number(event.target.value))}
            />
          </Field>
          <Field label="Insert sketch shortcut">
            <ShortcutRecorder
              value={sketchShortcut}
              displayValue={formatShortcutLabel(sketchShortcut)}
              ariaLabel="Insert sketch shortcut"
              onCapture={captureSketchShortcut}
              onChange={(next) => {
                setSketchShortcut(next)
                setErrorMsg('')
              }}
            />
          </Field>
        </FormGrid>

        <div className="pmd-actions">
          <Button icon="save" disabled={saving} onClick={() => void saveAll()}>
            {saving ? 'Saving…' : 'Save settings'}
          </Button>
          <Button variant="secondary" icon="reset" disabled={saving} onClick={() => void resetDefaults()}>
            Reset defaults
          </Button>
        </div>

        {statusMsg && (
          <Banner tone="ok" className="pmd-settings-banner">
            {statusMsg}
          </Banner>
        )}
        {errorMsg && (
          <Banner tone="err" className="pmd-settings-banner">
            {errorMsg}
          </Banner>
        )}
      </SettingsSection>
    </SettingsStack>
  )
}
