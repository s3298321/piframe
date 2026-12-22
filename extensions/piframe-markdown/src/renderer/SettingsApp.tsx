import { useCallback, useEffect, useState, type JSX } from 'react'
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
import { MarkdownIcon } from './icons'

export function SettingsApp({ ctx }: { ctx: SettingsTabExtensionContext }): JSX.Element {
  const canUseProjectScope = Boolean(ctx.vaultPath && ctx.projectTrusted)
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
  const [recordingShortcut, setRecordingShortcut] = useState(false)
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
      setStatusMsg(targetScope === 'project' ? 'Saved vault override.' : 'Saved global defaults.')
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
      setStatusMsg(targetScope === 'project' ? 'Cleared vault overrides.' : 'Reset to defaults.')
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  if (!loaded) {
    return <div className="pmd-settings meta">Loading Markdown settings…</div>
  }

  return (
    <div className="pmd-settings settings-section-stack">
      <div className="pmd-settings-header">
        <div>
          <h3>Markdown</h3>
          <p className="settings-modal-lead">
            Configure live-preview editor defaults, pasted image &amp; sketch storage, and inline vector sketch settings.
          </p>
        </div>
        {canUseProjectScope && (
          <div className="pmd-scope-switch" role="group" aria-label="Settings scope">
            <button
              type="button"
              className={`action-button${scope === 'project' ? '' : ' secondary'}`}
              aria-pressed={scope === 'project'}
              onClick={() => setScope('project')}
            >
              <MarkdownIcon name="folder" className="action-button-icon" size={14} />
              <span className="action-button-label">This Vault</span>
            </button>
            <button
              type="button"
              className={`action-button${scope === 'user' ? '' : ' secondary'}`}
              aria-pressed={scope === 'user'}
              onClick={() => setScope('user')}
            >
              <MarkdownIcon name="globe" className="action-button-icon" size={14} />
              <span className="action-button-label">Global</span>
            </button>
          </div>
        )}
      </div>

      <div className="settings-card">
        <h4>Vault Assets Folder</h4>
        <p className="meta pmd-help">
          Vault-relative folder where pasted images and inline sketches (<code>.sketch.svg</code>) are saved.
        </p>
        <div className="pmd-field-row">
          <input
            type="text"
            aria-label="Assets folder path"
            value={assetsDir}
            placeholder=".assets"
            onChange={(event) => setAssetsDir(event.target.value)}
          />
        </div>
      </div>

      <div className="settings-card">
        <h4>Editor &amp; Sketches</h4>

        <div className="settings-toggle-row">
          <div>
            <div className="pmd-row-title">Text layout</div>
            <div className="meta">Centered 680px reading column (Thin) or full pane width (Wide)</div>
          </div>
          <select
            aria-label="Text layout"
            value={textLayout}
            onChange={(event) => setTextLayout(event.target.value === 'wide' ? 'wide' : 'thin')}
          >
            <option value="thin">Thin (centered)</option>
            <option value="wide">Wide (full width)</option>
          </select>
        </div>

        <div className="settings-toggle-row">
          <div>
            <div className="pmd-row-title">Line numbers</div>
            <div className="meta">Show line numbers in the Markdown editor gutter</div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={showLineNumbers}
            aria-label="Show line numbers"
            className={`settings-switch${showLineNumbers ? ' checked' : ''}`}
            onClick={() => setShowLineNumbers((v) => !v)}
          >
            <span className="settings-switch-thumb" />
          </button>
        </div>

        <div className="pmd-grid-2">
          <label className="pmd-field">
            <span>Sketch default width (px)</span>
            <input
              type="number"
              min={MIN_SKETCH_SIZE}
              max={MAX_SKETCH_SIZE}
              value={sketchWidth}
              onChange={(event) => setSketchWidth(Number(event.target.value))}
            />
          </label>
          <label className="pmd-field">
            <span>Sketch default height (px)</span>
            <input
              type="number"
              min={MIN_SKETCH_SIZE}
              max={MAX_SKETCH_SIZE}
              value={sketchHeight}
              onChange={(event) => setSketchHeight(Number(event.target.value))}
            />
          </label>
          <div className="pmd-field">
            <span>Insert sketch shortcut</span>
            <button
              type="button"
              className="action-button secondary pmd-shortcut-btn"
              aria-pressed={recordingShortcut}
              onClick={() => {
                setErrorMsg('')
                setRecordingShortcut((r) => !r)
              }}
              onBlur={() => setRecordingShortcut(false)}
              onKeyDown={(event) => {
                if (!recordingShortcut || event.key === 'Tab') return
                event.preventDefault()
                event.stopPropagation()
                if (event.key === 'Escape') {
                  setRecordingShortcut(false)
                  return
                }
                if (['Meta', 'Control', 'Shift', 'Alt'].includes(event.key)) return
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
                  setSketchShortcut(combo)
                  setErrorMsg('')
                  setRecordingShortcut(false)
                } else {
                  setErrorMsg('Use Cmd/Ctrl + a non-reserved letter or digit (e.g. Cmd/Ctrl+E).')
                }
              }}
            >
              <MarkdownIcon name="keyboard" className="action-button-icon" size={14} />
              <span className="action-button-label">
                {recordingShortcut ? 'Press shortcut…' : formatShortcutLabel(sketchShortcut)}
              </span>
            </button>
          </div>
        </div>

        <div className="pmd-actions">
          <button
            type="button"
            className="action-button"
            disabled={saving}
            onClick={() => void saveAll()}
          >
            <MarkdownIcon name="save" className="action-button-icon" size={14} />
            <span className="action-button-label">{saving ? 'Saving…' : 'Save settings'}</span>
          </button>
          <button
            type="button"
            className="action-button secondary"
            disabled={saving}
            onClick={() => void resetDefaults()}
          >
            <MarkdownIcon name="reset" className="action-button-icon" size={14} />
            <span className="action-button-label">Reset defaults</span>
          </button>
          {statusMsg && (
            <span className="meta" role="status">
              {statusMsg}
            </span>
          )}
          {errorMsg && (
            <span className="pmd-error" role="alert">
              {errorMsg}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
