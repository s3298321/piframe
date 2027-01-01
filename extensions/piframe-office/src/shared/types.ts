/**
 * Shared domain types for `piframe-office` (backend, core spreadsheet engine, and renderer UI).
 */

export type ThemeId = 'bond' | 'panda' | 'system'
export type EffectiveAppearance = 'dark' | 'light'
export type TextLayout = 'thin' | 'wide'

export interface ThemeState {
  theme: ThemeId
  effectiveAppearance: EffectiveAppearance
  reducedTransparency: boolean
}

export interface ChatQuote {
  text: string
  source: 'editor' | 'answer' | 'extension' | 'document' | 'spreadsheet' | string
  filePath?: string
  lineStart?: number
  lineEnd?: number
  meta?: Record<string, unknown>
}

export interface OfficeFormatWarning {
  code: string
  message: string
}

/** Page margins in twips (1 inch = 1440 twips, 1 pt = 20 twips). */
export interface DocumentPageMargins {
  top: number
  right: number
  bottom: number
  left: number
}

export interface DocumentWritePayload {
  html: string
  pageMargins?: DocumentPageMargins
}

export type SpreadsheetBorderStyle =
  | 'thin'
  | 'medium'
  | 'thick'
  | 'dashed'
  | 'dotted'
  | 'double'

export interface SpreadsheetBorderSide {
  style: SpreadsheetBorderStyle
  /** Explicit `#RRGGBB` color; omit for theme-automatic border ink. */
  color?: string
}

export interface SpreadsheetCellBorders {
  top?: SpreadsheetBorderSide
  right?: SpreadsheetBorderSide
  bottom?: SpreadsheetBorderSide
  left?: SpreadsheetBorderSide
}

export type SpreadsheetBorderPreset =
  | 'all'
  | 'outer'
  | 'inner'
  | 'top'
  | 'bottom'
  | 'left'
  | 'right'
  | 'topAndBottom'
  | 'topAndDoubleBottom'
  | 'none'

export type SpreadsheetVerticalAlign = 'top' | 'middle' | 'bottom'

export interface SpreadsheetCellStyle {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  fontSize?: number
  fontFamily?: string
  color?: string
  fill?: string
  align?: 'left' | 'center' | 'right'
  valign?: SpreadsheetVerticalAlign
  indent?: number
  wrap?: boolean
  numFmt?: string
  borders?: SpreadsheetCellBorders
}

export type SpreadsheetCellValue = string | number | boolean | null

export interface SpreadsheetCellData {
  value?: SpreadsheetCellValue
  /** Formula string starting with "=". */
  formula?: string
  /** Computed or formatted display text for the cell. */
  display?: string
  style?: SpreadsheetCellStyle
}

/** 0-based inclusive cell merge range. */
export interface SpreadsheetMergeRange {
  startRow: number
  startCol: number
  endRow: number
  endCol: number
}

export type SpreadsheetFilterConditionOp =
  | 'equals'
  | 'notEquals'
  | 'beginsWith'
  | 'endsWith'
  | 'contains'
  | 'notContains'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'between'
  | 'topN'
  | 'bottomN'
  | 'aboveAverage'
  | 'belowAverage'

export interface SpreadsheetFilterCriterion {
  op: SpreadsheetFilterConditionOp
  value?: string
  /** Second bound for `between`, or unit (`'items'` | `'percent'`) for `topN`/`bottomN`. */
  value2?: string
}

export type SpreadsheetColumnFilter =
  | {
      kind: 'values'
      /** Allowed formatted display values (empty string `''` represents `(Blanks)`). */
      values: string[]
    }
  | {
      kind: 'condition'
      logic: 'and' | 'or'
      first: SpreadsheetFilterCriterion
      second?: SpreadsheetFilterCriterion
    }
  | {
      kind: 'color'
      target: 'fill' | 'font'
      /** Normalized lowercase hex color string, or `''` for No Fill / Automatic font. */
      color: string
    }

export interface SpreadsheetAutoFilterSort {
  /** 0-based sheet column index. */
  col: number
  kind: 'value' | 'fill' | 'font'
  direction?: 'asc' | 'desc'
  /** For color sort: normalized color hex string (or `''` for No Fill / Automatic) placed on top. */
  color?: string
}

export interface SpreadsheetAutoFilter {
  /** 0-based inclusive AutoFilter zone; `startRow` is the header row, `startRow + 1 .. endRow` are data rows. */
  range: SpreadsheetMergeRange
  /** Active column filters keyed by 0-based sheet column index. */
  columns: Record<number, SpreadsheetColumnFilter>
  /** Last applied sort state within the AutoFilter range (drives header sort arrow indicator). */
  sort?: SpreadsheetAutoFilterSort
}

export type SpreadsheetDataValidationType =
  | 'any'
  | 'whole'
  | 'decimal'
  | 'list'
  | 'date'
  | 'time'
  | 'textLength'
  | 'custom'

export type SpreadsheetDataValidationOperator =
  | 'between'
  | 'notBetween'
  | 'equal'
  | 'notEqual'
  | 'greaterThan'
  | 'lessThan'
  | 'greaterThanOrEqual'
  | 'lessThanOrEqual'

export type SpreadsheetDataValidationErrorStyle = 'stop' | 'warning' | 'information'

export interface SpreadsheetDataValidationRule {
  /** One or more normalized 0-based inclusive cell ranges (mirrors OOXML sqref). */
  ranges: SpreadsheetMergeRange[]
  type: SpreadsheetDataValidationType
  /** Comparison operator (used for whole, decimal, date, time, textLength; defaults to 'between'). */
  operator?: SpreadsheetDataValidationOperator
  /** OOXML-canonical first formula or value (no leading "="). */
  formula1?: string
  /** Second bound for `between` / `notBetween` operators (no leading "="). */
  formula2?: string
  /** Whether blank/empty cells pass validation. */
  allowBlank: boolean
  /** Non-inverted UI boolean for `list` rules: `true` shows the in-cell dropdown arrow. */
  showDropDown?: boolean
  showInputMessage?: boolean
  promptTitle?: string
  prompt?: string
  showErrorMessage?: boolean
  errorStyle?: SpreadsheetDataValidationErrorStyle
  errorTitle?: string
  error?: string
}

/**
 * Subset of cell styling applicable by an OOXML differential format (`<dxf>`).
 * Boolean font flags are tri-state: `true` turns on, `false` explicitly turns off base cell style, `undefined` inherits.
 */
export interface SpreadsheetDifferentialStyle {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  color?: string
  fill?: string
  borders?: SpreadsheetCellBorders
  numFmt?: string
}

export type SpreadsheetCfOperator =
  | 'lessThan'
  | 'lessThanOrEqual'
  | 'equal'
  | 'notEqual'
  | 'greaterThanOrEqual'
  | 'greaterThan'
  | 'between'
  | 'notBetween'

export type SpreadsheetCfValueObjectType =
  | 'min'
  | 'max'
  | 'num'
  | 'percent'
  | 'percentile'
  | 'formula'

export interface SpreadsheetCfValueObject {
  type: SpreadsheetCfValueObjectType
  /** Numeric string or formula string (omitted for `'min'` / `'max'`). */
  value?: string
  /** For `iconSet` thresholds: `true` => `>=` threshold (Excel default), `false` => `>` threshold. */
  gte?: boolean
}

export interface SpreadsheetCfColorScaleStop {
  type: SpreadsheetCfValueObjectType
  value?: string
  /** Normalized uppercase `#RRGGBB` color. */
  color: string
}

export type SpreadsheetCfIconSetName =
  | '3Arrows'
  | '3ArrowsGray'
  | '3Flags'
  | '3TrafficLights1'
  | '3TrafficLights2'
  | '3Signs'
  | '3Symbols'
  | '3Symbols2'
  | '4Arrows'
  | '4ArrowsGray'
  | '4RedToBlack'
  | '4Rating'
  | '4TrafficLights'
  | '5Arrows'
  | '5ArrowsGray'
  | '5Rating'
  | '5Quarters'

export type SpreadsheetConditionalFormatRuleType =
  | 'cellIs'
  | 'containsText'
  | 'notContainsText'
  | 'beginsWith'
  | 'endsWith'
  | 'containsBlanks'
  | 'notContainsBlanks'
  | 'containsErrors'
  | 'notContainsErrors'
  | 'duplicateValues'
  | 'uniqueValues'
  | 'top10'
  | 'aboveAverage'
  | 'expression'
  | 'colorScale'
  | 'dataBar'
  | 'iconSet'

export interface SpreadsheetConditionalFormatRule {
  /** Stable identifier within the sheet (used for UI/Pi edit, reorder, delete; not serialized to OOXML). */
  id: string
  /** One or more normalized 0-based inclusive cell ranges (mirrors OOXML `sqref`). */
  ranges: SpreadsheetMergeRange[]
  /** 1-based Excel evaluation priority (`1` = highest priority). */
  priority: number
  /** When `true` and this rule matches a cell, skip lower-priority rules for that cell. */
  stopIfTrue?: boolean
  type: SpreadsheetConditionalFormatRuleType

  /** Differential style applied by non-visual rules. */
  style?: SpreadsheetDifferentialStyle

  /** `cellIs` comparison operator. */
  operator?: SpreadsheetCfOperator
  /** Primary formula or literal operand (`cellIs`, `expression`). */
  formula1?: string
  /** Secondary formula or literal operand (`cellIs` `between` / `notBetween`). */
  formula2?: string
  /** Substring/prefix/suffix operand (`containsText`, `notContainsText`, `beginsWith`, `endsWith`). */
  text?: string

  /** `top10` options. */
  rank?: number
  percent?: boolean
  bottom?: boolean

  /** `aboveAverage` options. */
  above?: boolean
  equalAverage?: boolean
  stdDev?: number

  /** `colorScale` stops (2 or 3 stops ordered min -> [mid] -> max). */
  colorScale?: SpreadsheetCfColorScaleStop[]

  /** `dataBar` configuration. */
  dataBar?: {
    min?: SpreadsheetCfValueObject
    max?: SpreadsheetCfValueObject
    color: string
    showValue?: boolean
  }

  /** `iconSet` configuration. */
  iconSet?: {
    name: SpreadsheetCfIconSetName
    /** Boundary thresholds between icons (`count = iconCount - 1`, ascending). */
    thresholds: SpreadsheetCfValueObject[]
    reverse?: boolean
    showValue?: boolean
  }
}

export interface SpreadsheetFreezePane {
  /** Number of frozen top rows (0 = no frozen rows). */
  rows: number
  /** Number of frozen left columns (0 = no frozen columns). */
  cols: number
}

export type SpreadsheetTableTotalsFunction =
  | 'none'
  | 'average'
  | 'count'
  | 'countNums'
  | 'max'
  | 'min'
  | 'stdDev'
  | 'sum'
  | 'var'
  | 'custom'

export interface SpreadsheetTableColumn {
  /** Positive integer column ID unique within the table (OOXML `tableColumn/@id`). */
  id: number
  /** Column header name (unique case-insensitively within the table). */
  name: string
  /** Built-in Totals Row aggregation function (maps to SUBTOTAL 101..111). */
  totalsRowFunction?: SpreadsheetTableTotalsFunction
  /** Static label shown in Totals Row when `totalsRowFunction` is `'none'` or omitted. */
  totalsRowLabel?: string
  /** Custom Totals Row formula (without leading `=`) when `totalsRowFunction === 'custom'`. */
  totalsRowFormula?: string
  /** Calculated column formula (without leading `=`) auto-filled across data rows. */
  calculatedColumnFormula?: string
  /** Preserved unmodeled OOXML attributes on `<tableColumn>`. */
  ooxmlAttrs?: Record<string, string>
}

export interface SpreadsheetTableStyleInfo {
  /** Excel built-in style name (e.g. `"TableStyleMedium2"`, `"TableStyleLight9"`, `"None"`). */
  name: string
  showFirstColumn: boolean
  showLastColumn: boolean
  showRowStripes: boolean
  showColumnStripes: boolean
}

export interface SpreadsheetTable {
  /** Positive integer table ID unique across the workbook (OOXML `table/@id`). */
  id: number
  /** Internal table name (OOXML `table/@name`, matches `displayName`). */
  name: string
  /** Display name referenced in structured formulas (OOXML `table/@displayName`). */
  displayName: string
  /** Full 0-based inclusive table range including header row (if present) and totals row (if shown). */
  range: SpreadsheetMergeRange
  /** Number of header rows (0 or 1; default 1). */
  headerRowCount: number
  /** Number of totals rows currently shown (0 or 1; default 0). */
  totalsRowCount: number
  /** Whether the totals row has ever been shown (OOXML `totalsRowShown`). */
  totalsRowShown?: boolean
  /** Ordered column descriptors matching `range.startCol..range.endCol`. */
  columns: SpreadsheetTableColumn[]
  /** Table visual style preset and stripe/emphasis flags. */
  style: SpreadsheetTableStyleInfo
  /** Whether AutoFilter dropdown buttons appear on the header row. */
  showFilterButton: boolean
  /** Optional table-scoped AutoFilter column filters & sort state. */
  autoFilter?: SpreadsheetAutoFilter
  /** Preserved unmodeled OOXML attributes on `<table>`. */
  ooxmlAttrs?: Record<string, string>
}

export type SpreadsheetChartType =
  | 'column'
  | 'bar'
  | 'line'
  | 'area'
  | 'pie'
  | 'doughnut'
  | 'scatter'
  | 'combo'

export type SpreadsheetChartGrouping = 'clustered' | 'stacked' | 'percentStacked' | 'standard'

export type SpreadsheetChartLegendPosition = 'top' | 'bottom' | 'left' | 'right' | 'none'

/** Cell-based anchor matching OOXML `<xdr:twoCellAnchor>` (offsets in pixels; 1 px = 9525 EMU). */
export interface SpreadsheetChartAnchor {
  fromCol: number
  fromRow: number
  fromColOffPx: number
  fromRowOffPx: number
  toCol: number
  toRow: number
  toColOffPx: number
  toRowOffPx: number
}

export interface SpreadsheetChartSeries {
  id: string
  /** Static series name (used if `nameFormula` is omitted or fails to resolve). */
  name?: string
  /** Formula referencing series title cell, e.g. `'Sheet1'!$B$1` (without leading `=`). */
  nameFormula?: string
  /** Formula referencing category labels, e.g. `'Sheet1'!$A$2:$A$10`. */
  categoriesFormula?: string
  /** Formula referencing numeric Y values, e.g. `'Sheet1'!$B$2:$B$10`. */
  valuesFormula?: string
  /** Formula referencing numeric X values (Scatter charts only). */
  xValuesFormula?: string
  /** Per-series override used in `'combo'` charts (`'column' | 'line' | 'area'`). */
  chartType?: 'column' | 'line' | 'area'
  /** Optional explicit hex series fill/stroke color (e.g. `#2563EB`). */
  color?: string
  /** Smooth Bezier curves (Line / Scatter). */
  smooth?: boolean
  /** Render point markers (Line / Scatter). */
  showMarkers?: boolean
  /** Cached OOXML values used as fallback when formula is omitted or references an external workbook. */
  cachedCategories?: string[]
  cachedValues?: Array<number | null>
  cachedXValues?: Array<number | null>
}

export interface SpreadsheetChart {
  id: string
  type: SpreadsheetChartType
  grouping?: SpreadsheetChartGrouping
  title?: string
  anchor: SpreadsheetChartAnchor
  series: SpreadsheetChartSeries[]
  legendPosition?: SpreadsheetChartLegendPosition
  xAxisTitle?: string
  yAxisTitle?: string
  showGridlines?: boolean
  showDataLabels?: boolean
  /** Skip hidden/filtered rows & columns when resolving series data (default: true). */
  plotVisibleOnly?: boolean
  /** Set when imported from an unsupported OOXML chart type (e.g. `bar3DChart`, `radarChart`, `chartEx`). */
  unsupportedType?: string
  /**
   * Internal OOXML round-trip provenance for preserving unsupported and unmodified chart parts verbatim:
   * - `ooxmlSourcePath`: original archive path (e.g. `xl/charts/chart1.xml`) in the source `.xlsx` ZIP
   * - `ooxmlModified`: `false`/omitted while untouched; flipped to `true` on `updateChart` or formula mutation
   */
  ooxmlSourcePath?: string
  ooxmlModified?: boolean
}

export interface SpreadsheetSheetData {
  name: string
  /** Cells keyed by A1 address (e.g. "A1"). */
  cells: Record<string, SpreadsheetCellData>
  merges: SpreadsheetMergeRange[]
  colWidths: Record<number, number>
  rowHeights: Record<number, number>
  rowCount: number
  colCount: number
  /** Active Excel-style AutoFilter definition for this sheet. */
  autoFilter?: SpreadsheetAutoFilter
  /** Frozen top rows / left columns on this sheet. */
  freezePane?: SpreadsheetFreezePane
  /** Sorted 0-based row indices currently hidden (e.g. by AutoFilter or manual Hide). */
  hiddenRows?: number[]
  /** Sorted 0-based column indices currently hidden. */
  hiddenCols?: number[]
  /** Active Excel Data Validation rules on this sheet. */
  dataValidations?: SpreadsheetDataValidationRule[]
  /** Active Excel Conditional Formatting rules on this sheet (sorted by priority). */
  conditionalFormats?: SpreadsheetConditionalFormatRule[]
  /** Native Excel Tables (`<tableParts>`) on this sheet. */
  tables?: SpreadsheetTable[]
  /** Embedded Excel charts (`xl/drawings/` + `xl/charts/`) on this sheet. */
  charts?: SpreadsheetChart[]
}

export interface SpreadsheetDefinedName {
  /** Defined name identifier (preserves original casing; lookup is case-insensitive). */
  name: string
  /** Formula expression WITHOUT a leading '=' (e.g. "Sheet1!$A$1:$A$10", "0.085"). */
  formula: string
  /** 0-based sheet index for sheet-scoped names; undefined means workbook-scoped. */
  localSheetId?: number
  /** Optional user comment stored in OOXML `comment` attribute. */
  comment?: string
  /** Hidden from UI (used by Excel for `_xlnm.*` built-ins and user-hidden names). */
  hidden?: boolean
  /** Preserved unmodeled OOXML attributes (e.g. `publishToServer`, `description`, `functionGroupId`). */
  ooxmlAttrs?: Record<string, string>
}

export interface SpreadsheetWorkbookData {
  sheets: SpreadsheetSheetData[]
  activeSheetIndex?: number
  definedNames?: SpreadsheetDefinedName[]
}

export interface BinaryWarningResult {
  kind: 'binary'
  path: string
  name: string
  size: number
  mtimeMs: number
  reason: 'binary' | 'too-large' | 'invalid-utf8'
}

export interface DocumentFileContentResult {
  kind: 'document'
  format: 'docx' | 'doc'
  path: string
  name: string
  html: string
  hash: string
  size: number
  mtimeMs: number
  pageMargins?: DocumentPageMargins
  warnings: OfficeFormatWarning[]
  readOnly: boolean
  readOnlyReason?: string
}

export interface SpreadsheetFileContentResult {
  kind: 'spreadsheet'
  format: 'xlsx' | 'xls'
  path: string
  name: string
  workbook: SpreadsheetWorkbookData
  hash: string
  size: number
  mtimeMs: number
  warnings: OfficeFormatWarning[]
}

export type OfficeWriteResult =
  | {
      status: 'ok'
      mtimeMs: number
      hash: string
    }
  | {
      status: 'conflict'
      diskMtimeMs: number
      diskHash: string
    }

export type OfficeSaveCopyPayload =
  | {
      kind: 'document'
      payload: DocumentWritePayload
    }
  | {
      kind: 'spreadsheet'
      workbook: SpreadsheetWorkbookData
    }

export type OfficeExportPdfResult =
  | {
      status: 'ok'
      filePath: string
    }
  | {
      status: 'canceled'
    }

export interface OfficeSiblingFileResult {
  relPath: string
  name: string
}

// =============================================================================
// Host extension contracts (mirrors piframe PiframeMainContext & FileHandlerContext)
// =============================================================================

export type BackendRpcHandler = (params: unknown) => Promise<unknown> | unknown

export interface ExtensionBackendFilesApi {
  stat: (relPath: string) => FileStatResult
  readBytes: (relPath: string) => FileBytesResult
  writeBytes: (
    relPath: string,
    bytes: Uint8Array,
    expectedHash?: string | null
  ) => OfficeWriteResult
}

export interface ProjectTreeNode {
  path: string
  name: string
  kind: 'file' | 'folder'
  extension: string
  size?: number
  mtimeMs?: number
  badge?: string
  protected?: boolean
  contextActions?: FileTreeContextAction[]
  children?: ProjectTreeNode[]
}

export interface FileTreeContextAction {
  id: string
  label: string
  icon?: string
  separatorBefore?: boolean
  checked?: boolean
  disabled?: boolean
  children?: FileTreeContextAction[]
}

export type FileLayerActionResult =
  | { status: 'ok'; openPath?: string; renamePath?: string }
  | { status: 'needs_auth'; mode: 'setup' | 'unlock'; reason?: string }
  | { status: 'error'; message: string }

export interface FileTreeContextActionProvider {
  getContextActions: (
    projectPath: string,
    node: ProjectTreeNode
  ) => FileTreeContextAction[] | Promise<FileTreeContextAction[]>
  getRootContextActions?: (
    projectPath: string
  ) => FileTreeContextAction[] | Promise<FileTreeContextAction[]>
  runContextAction: (
    projectPath: string,
    actionId: string,
    logicalRelPath: string
  ) => Promise<FileLayerActionResult> | FileLayerActionResult
}

export interface PiframeMainContext {
  extensionId: string
  extensionDir: string
  projectPath: string | null
  registerRpc: (method: string, handler: BackendRpcHandler) => void
  emit: (event: string, payload?: unknown) => void
  files?: ExtensionBackendFilesApi
  registerFileTreeContextActions?: (provider: FileTreeContextActionProvider) => () => void
}

export interface PiframeExtensionEvent {
  extensionId: string
  event: string
  payload?: unknown
}

export const SPREADSHEET_SELECT_SHEET_EVENT = 'spreadsheet:selectSheet'
export const SPREADSHEET_REQUEST_SAVE_EVENT = 'spreadsheet:requestSave'

export interface SpreadsheetSelectSheetPayload {
  relPath: string
  sheetIndex: number
  sheetName: string
}

export interface SpreadsheetSaveRequestPayload {
  projectPath: string
  relPath: string
  requestId: string
}

export interface SpreadsheetSaveResultPayload {
  relPath: string
  requestId: string
  ok: boolean
  error?: string
}

export interface LiveSpreadsheetViewInfo {
  relPath: string
  sheetIndex: number
  sheetName: string
  source: 'user' | 'agent'
  updatedAt: number
}

export interface ExtensionRpcApi {
  call: <T = unknown>(method: string, params?: unknown) => Promise<T>
  onEvent?: (handler: (event: PiframeExtensionEvent) => void) => () => void
}

export interface FileStatResult {
  path: string
  name: string
  extension: string
  size: number
  mtimeMs: number
  hash: string
}

export interface FileBytesResult extends FileStatResult {
  bytes: Uint8Array
}

export interface ExtensionFilesApi {
  stat?: (relPath: string) => Promise<FileStatResult>
  readBytes?: (relPath: string) => Promise<FileBytesResult>
}

export type ExtensionSettingsScope = 'user' | 'project'
export type ExtensionSettingsReadScope = ExtensionSettingsScope | 'effective'

export interface ExtensionSettingsApi {
  getAll: (scope?: ExtensionSettingsReadScope) => Promise<Record<string, unknown>>
  get?: <T = unknown>(key: string, scope?: ExtensionSettingsReadScope) => Promise<T | undefined>
  set: (key: string, value: unknown, scope?: ExtensionSettingsScope) => Promise<void>
  delete?: (key: string, scope?: ExtensionSettingsScope) => Promise<void>
  reset?: (scope?: ExtensionSettingsScope) => Promise<void>
  onChange?: (handler: (event: { extensionId: string; scope: string; key?: string }) => void) => () => void
}

export interface FileHandlerHeaderMenuItem {
  id: string
  label: string
  icon?: string
  hint?: string
  checked?: boolean
  checkType?: 'checkbox' | 'radio'
  hideCheck?: boolean
  closeOnSelect?: boolean
  disabled?: boolean
  danger?: boolean
  separatorBefore?: boolean
  className?: string
  onSelect: () => void
}

export interface FileHandlerHeaderApi {
  readonly actionsEl: HTMLDivElement
  setBadge: (label: string | null) => void
  setStatus: (text: string | null, tone?: 'muted' | 'dirty' | 'err') => void
  setMenuItems: (
    items: FileHandlerHeaderMenuItem[] | (() => FileHandlerHeaderMenuItem[])
  ) => void
}

export interface FileHandlerContext {
  readonly kind: 'fileHandler'
  readonly extensionId: string
  readonly projectPath: string
  readonly filePath: string
  readonly externalChangeVersion: number
  readonly theme: ThemeState
  readonly textScale?: number
  readonly files?: ExtensionFilesApi
  readonly rpc: ExtensionRpcApi
  readonly settings?: ExtensionSettingsApi
  readonly header?: FileHandlerHeaderApi
  readonly chat: {
    askAbout: (quote: ChatQuote) => void
  }
  readonly onExternalChange?: (handler: () => void) => () => void
  readonly onThemeChange?: (handler: (theme: ThemeState) => void) => () => void
  readonly onTextScaleChange?: (handler: (scale: number) => void) => () => void
  readonly onUpdateTextScale?: (scale: number) => void
  readonly onRevealInFinder?: () => void
  readonly onOpenSettings?: (tab?: 'providers' | 'extensions' | 'appearance' | 'about') => void
}
