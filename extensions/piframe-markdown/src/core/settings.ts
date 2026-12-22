import {
  DEFAULT_MARKDOWN_SETTINGS,
  type MarkdownExtensionSettings,
  type SketchSettings,
  type TextLayout
} from '../shared/types'
import { normalizeAssetsDir, normalizeSketchSettings } from './sketch'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function normalizeTextLayout(value: unknown): TextLayout {
  return value === 'wide' ? 'wide' : 'thin'
}

/** Normalize raw key/value settings from `ctx.settings.getAll('effective')`. */
export function normalizeMarkdownSettings(raw?: Record<string, unknown> | null): MarkdownExtensionSettings {
  if (!raw || !isRecord(raw)) {
    return {
      ...DEFAULT_MARKDOWN_SETTINGS,
      sketch: { ...DEFAULT_MARKDOWN_SETTINGS.sketch }
    }
  }

  const rawSketch = isRecord(raw.sketch) ? (raw.sketch as Partial<SketchSettings>) : undefined
  return {
    assetsDir: normalizeAssetsDir(raw.assetsDir),
    textLayout: normalizeTextLayout(raw.textLayout),
    showLineNumbers: typeof raw.showLineNumbers === 'boolean' ? raw.showLineNumbers : false,
    sketch: normalizeSketchSettings(rawSketch)
  }
}
