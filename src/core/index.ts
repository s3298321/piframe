export { escapeHtml, unescapeHtml } from './html'
export { renderFormula } from './formula'
export {
  renderMarkdown,
  renderMarkdownInline,
  ALLOWED_TAGS,
  ALLOWED_ATTR,
  ALLOWED_URI_REGEXP,
  type RenderMarkdownOptions
} from './markdown'
export { loadCodeHighlighter, resolveCodeLanguage, highlightCodeBlocks } from './code-highlighter'
export { quoteSelectionText } from './quote-selection'
export {
  BOND_THEME,
  PANDA_THEME,
  applyThemeVariables,
  onThemeApplied,
  type ThemeDefinition
} from './theme'
export {
  READING_SCALE_MIN,
  READING_SCALE_MAX,
  READING_SCALE_STEP,
  READING_SCALES,
  DEFAULT_READING_SCALE,
  clampReadingScale,
  stepReadingScale,
  canStepReadingScale,
  formatReadingScale,
  parseReadingPercent
} from './reading-scale'
export { NEAR_BOTTOM_PX, atBottom, type ScrollMetrics } from './scroll'
export { resolveProjectFileHref, findProjectFileNode } from './project-link'
