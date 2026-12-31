import { useEffect, useMemo, useState, type JSX } from 'react'
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  Field,
  IconButton,
  Input,
  Select
} from '@piframe/ui/react'
import type {
  SpreadsheetCfColorScaleStop,
  SpreadsheetCfIconSetName,
  SpreadsheetCfOperator,
  SpreadsheetCfValueObject,
  SpreadsheetConditionalFormatRule,
  SpreadsheetConditionalFormatRuleType,
  SpreadsheetDifferentialStyle
} from '@shared/types'
import {
  CF_ICON_SET_COUNTS,
  type CellRange,
  formatRangeRef,
  formatSqref,
  parseSqref,
  summarizeConditionalFormatRule
} from '../../core/spreadsheet'

export interface CfIconSvgProps {
  set: SpreadsheetCfIconSetName
  index: number
  count: number
}

/** Renders crisp 12x12 inline SVG glyphs for all 17 standard ECMA-376 icon sets. */
export function CfIconSvg({ set, index, count }: CfIconSvgProps): JSX.Element {
  const pct = count > 1 ? index / (count - 1) : 1
  const color = set.includes('Gray')
    ? '#64748b'
    : set === '4RedToBlack'
      ? ['#1e293b', '#64748b', '#f87171', '#dc2626'][index] ?? '#dc2626'
      : pct >= 0.66
        ? '#16a34a'
        : pct >= 0.33
          ? '#eab308'
          : '#dc2626'

  if (set.includes('Arrows')) {
    const rot =
      count === 3
        ? [180, 90, 0][index] ?? 0
        : count === 4
          ? [180, 135, 45, 0][index] ?? 0
          : [180, 135, 90, 45, 0][index] ?? 0
    return (
      <svg viewBox="0 0 12 12" width={12} height={12} aria-hidden="true" focusable="false">
        <g transform={`rotate(${rot} 6 6)`}>
          <path d="M6 1.5L10.5 6H7.5V10.5H4.5V6H1.5Z" fill={color} />
        </g>
      </svg>
    )
  }

  if (set === '3Flags') {
    return (
      <svg viewBox="0 0 12 12" width={12} height={12} aria-hidden="true" focusable="false">
        <path d="M3 1.5v9M3 2h7l-1.8 2.5L10 7H3" fill={color} stroke={color} strokeWidth="1" />
      </svg>
    )
  }

  if (set.includes('Rating')) {
    const filled = index + 1
    return (
      <svg viewBox="0 0 12 12" width={12} height={12} aria-hidden="true" focusable="false">
        {Array.from({ length: count }, (_, i) => {
          const h = 3 + i * 2
          const x = 1 + i * (10 / count)
          const w = Math.max(1.4, 10 / count - 0.8)
          return (
            <rect
              key={i}
              x={x}
              y={11 - h}
              width={w}
              height={h}
              fill={i < filled ? '#2563eb' : '#94a3b8'}
              opacity={i < filled ? 1 : 0.35}
            />
          )
        })}
      </svg>
    )
  }

  if (set === '5Quarters') {
    const r = 4.5
    if (index === 0) {
      return (
        <svg viewBox="0 0 12 12" width={12} height={12} aria-hidden="true" focusable="false">
          <circle cx="6" cy="6" r={r} fill="none" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      )
    }
    if (index === 4) {
      return (
        <svg viewBox="0 0 12 12" width={12} height={12} aria-hidden="true" focusable="false">
          <circle cx="6" cy="6" r={r} fill="currentColor" />
        </svg>
      )
    }
    const angle = (index / 4) * Math.PI * 2 - Math.PI / 2
    const x = 6 + r * Math.cos(angle)
    const y = 6 + r * Math.sin(angle)
    const largeArc = index > 2 ? 1 : 0
    return (
      <svg viewBox="0 0 12 12" width={12} height={12} aria-hidden="true" focusable="false">
        <circle cx="6" cy="6" r={r} fill="none" stroke="currentColor" strokeWidth="1" />
        <path d={`M6 6L6 1.5A4.5 4.5 0 ${largeArc} 1 ${x.toFixed(2)} ${y.toFixed(2)}Z`} fill="currentColor" />
      </svg>
    )
  }

  if (set === '3Symbols' || set === '3Symbols2') {
    if (index === 2) {
      return (
        <svg viewBox="0 0 12 12" width={12} height={12} aria-hidden="true" focusable="false">
          <circle cx="6" cy="6" r="5" fill="#16a34a" />
          <path d="M3.5 6.2L5.3 8L8.8 4.2" fill="none" stroke="#ffffff" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      )
    }
    if (index === 1) {
      return (
        <svg viewBox="0 0 12 12" width={12} height={12} aria-hidden="true" focusable="false">
          <circle cx="6" cy="6" r="5" fill="#eab308" />
          <path d="M6 3.2v3.3M6 8.5v.8" stroke="#ffffff" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      )
    }
    return (
      <svg viewBox="0 0 12 12" width={12} height={12} aria-hidden="true" focusable="false">
        <circle cx="6" cy="6" r="5" fill="#dc2626" />
        <path d="M4 4l4 4M8 4l-4 4" stroke="#ffffff" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    )
  }

  return (
    <svg viewBox="0 0 12 12" width={12} height={12} aria-hidden="true" focusable="false">
      <circle cx="6" cy="6" r="4.5" fill={color} />
    </svg>
  )
}

export interface ConditionalFormatDialogProps {
  open: boolean
  selection: CellRange
  rules: readonly SpreadsheetConditionalFormatRule[]
  onAddRule: (
    rule: Omit<SpreadsheetConditionalFormatRule, 'id' | 'priority'> & { priority?: number }
  ) => void
  onUpdateRule: (
    ruleId: string,
    patch: Partial<Omit<SpreadsheetConditionalFormatRule, 'id'>>
  ) => void
  onDeleteRule: (ruleId: string) => void
  onReorderRule: (ruleId: string, targetPriority: number) => void
  onClearSelection: () => void
  onClearAll: () => void
  onClose: () => void
}

const RULE_TYPE_OPTIONS: ReadonlyArray<{
  value: SpreadsheetConditionalFormatRuleType
  label: string
}> = [
  { value: 'cellIs', label: 'Cell Value' },
  { value: 'containsText', label: 'Text Contains' },
  { value: 'notContainsText', label: 'Text Does Not Contain' },
  { value: 'beginsWith', label: 'Text Begins With' },
  { value: 'endsWith', label: 'Text Ends With' },
  { value: 'containsBlanks', label: 'Blanks' },
  { value: 'notContainsBlanks', label: 'Not Blank' },
  { value: 'containsErrors', label: 'Errors' },
  { value: 'notContainsErrors', label: 'No Errors' },
  { value: 'duplicateValues', label: 'Duplicate Values' },
  { value: 'uniqueValues', label: 'Unique Values' },
  { value: 'top10', label: 'Top / Bottom Values' },
  { value: 'aboveAverage', label: 'Above / Below Average' },
  { value: 'expression', label: 'Custom Formula' },
  { value: 'colorScale', label: 'Color Scale' },
  { value: 'dataBar', label: 'Data Bar' },
  { value: 'iconSet', label: 'Icon Set' }
]

const CF_OPERATOR_OPTIONS: ReadonlyArray<{ value: SpreadsheetCfOperator; label: string }> = [
  { value: 'greaterThan', label: 'greater than' },
  { value: 'greaterThanOrEqual', label: 'greater than or equal to' },
  { value: 'lessThan', label: 'less than' },
  { value: 'lessThanOrEqual', label: 'less than or equal to' },
  { value: 'equal', label: 'equal to' },
  { value: 'notEqual', label: 'not equal to' },
  { value: 'between', label: 'between' },
  { value: 'notBetween', label: 'not between' }
]

interface StylePreset {
  id: string
  label: string
  style: SpreadsheetDifferentialStyle
}

const STYLE_PRESETS: readonly StylePreset[] = [
  { id: 'lightRed', label: 'Light Red Fill with Dark Red Text', style: { fill: '#FFC7CE', color: '#9C0006' } },
  { id: 'yellow', label: 'Yellow Fill with Dark Yellow Text', style: { fill: '#FFEB9C', color: '#9C6500' } },
  { id: 'green', label: 'Green Fill with Dark Green Text', style: { fill: '#C6EFCE', color: '#006100' } },
  { id: 'lightBlue', label: 'Light Blue Fill with Dark Blue Text', style: { fill: '#DBEAFE', color: '#1E40AF' } },
  { id: 'redText', label: 'Red Bold Text', style: { color: '#DC2626', bold: true } },
  { id: 'custom', label: 'Custom Style', style: {} }
]

const COLOR_SCALE_PRESETS: ReadonlyArray<{
  id: string
  label: string
  stops: SpreadsheetCfColorScaleStop[]
}> = [
  {
    id: 'ryg',
    label: 'Red – Yellow – Green',
    stops: [
      { type: 'min', color: '#F8696B' },
      { type: 'percentile', value: '50', color: '#FFEB84' },
      { type: 'max', color: '#63BE7B' }
    ]
  },
  {
    id: 'gyr',
    label: 'Green – Yellow – Red',
    stops: [
      { type: 'min', color: '#63BE7B' },
      { type: 'percentile', value: '50', color: '#FFEB84' },
      { type: 'max', color: '#F8696B' }
    ]
  },
  {
    id: 'bwr',
    label: 'Blue – White – Red',
    stops: [
      { type: 'min', color: '#5A8AC6' },
      { type: 'percentile', value: '50', color: '#FCFCFF' },
      { type: 'max', color: '#F8696B' }
    ]
  },
  {
    id: 'wg',
    label: 'White – Green (2-Color)',
    stops: [
      { type: 'min', color: '#FFFFFF' },
      { type: 'max', color: '#63BE7B' }
    ]
  }
]

const BAR_COLORS = ['#2563EB', '#16A34A', '#DC2626', '#D97706', '#7C3AED', '#0D9488']
const SWATCH_FILLS = ['#FFC7CE', '#FFEB9C', '#C6EFCE', '#DBEAFE', '#EDE9FE', '#E2E8F0']
const SWATCH_TEXTS = ['#9C0006', '#9C6500', '#006100', '#1E40AF', '#DC2626', '#111827']

function defaultThresholdsForIconSet(name: SpreadsheetCfIconSetName): SpreadsheetCfValueObject[] {
  const count = CF_ICON_SET_COUNTS[name]
  if (count === 3) {
    return [
      { type: 'percent', value: '33' },
      { type: 'percent', value: '67' }
    ]
  }
  if (count === 4) {
    return [
      { type: 'percent', value: '25' },
      { type: 'percent', value: '50' },
      { type: 'percent', value: '75' }
    ]
  }
  return [
    { type: 'percent', value: '20' },
    { type: 'percent', value: '40' },
    { type: 'percent', value: '60' },
    { type: 'percent', value: '80' }
  ]
}

function ruleIntersectsSelection(rule: SpreadsheetConditionalFormatRule, selection: CellRange): boolean {
  return rule.ranges.some(
    (r) =>
      r.startRow <= selection.endRow &&
      r.endRow >= selection.startRow &&
      r.startCol <= selection.endCol &&
      r.endCol >= selection.startCol
  )
}

function isVisualRuleType(t: SpreadsheetConditionalFormatRuleType): boolean {
  return t === 'colorScale' || t === 'dataBar' || t === 'iconSet'
}

export function ConditionalFormatDialog({
  open,
  selection,
  rules,
  onAddRule,
  onUpdateRule,
  onDeleteRule,
  onReorderRule,
  onClearSelection,
  onClearAll,
  onClose
}: ConditionalFormatDialogProps): JSX.Element | null {
  const [scope, setScope] = useState<'selection' | 'sheet'>('selection')
  const [mode, setMode] = useState<'list' | 'edit'>('list')
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null)

  // Editor form state
  const [sqrefText, setSqrefText] = useState('')
  const [ruleType, setRuleType] = useState<SpreadsheetConditionalFormatRuleType>('cellIs')
  const [operator, setOperator] = useState<SpreadsheetCfOperator>('greaterThan')
  const [formula1, setFormula1] = useState('')
  const [formula2, setFormula2] = useState('')
  const [textVal, setTextVal] = useState('')
  const [rank, setRank] = useState('10')
  const [percent, setPercent] = useState(false)
  const [bottom, setBottom] = useState(false)
  const [above, setAbove] = useState(true)
  const [equalAverage, setEqualAverage] = useState(false)
  const [stopIfTrue, setStopIfTrue] = useState(false)

  // Differential style state
  const [stylePresetId, setStylePresetId] = useState('lightRed')
  const [fillColor, setFillColor] = useState<string | undefined>('#FFC7CE')
  const [textColor, setTextColor] = useState<string | undefined>('#9C0006')
  const [bold, setBold] = useState<boolean | undefined>(undefined)
  const [italic, setItalic] = useState<boolean | undefined>(undefined)
  const [underline, setUnderline] = useState<boolean | undefined>(undefined)
  const [strike, setStrike] = useState<boolean | undefined>(undefined)

  // Visual rule state
  const [scalePresetId, setScalePresetId] = useState('ryg')
  const [scalePresetTouched, setScalePresetTouched] = useState(false)
  const [preservedColorScale, setPreservedColorScale] = useState<
    SpreadsheetCfColorScaleStop[] | undefined
  >(undefined)
  const [barColor, setBarColor] = useState('#2563EB')
  const [barHideValue, setBarHideValue] = useState(false)
  const [preservedBarMin, setPreservedBarMin] = useState<SpreadsheetCfValueObject | undefined>(
    undefined
  )
  const [preservedBarMax, setPreservedBarMax] = useState<SpreadsheetCfValueObject | undefined>(
    undefined
  )
  const [iconSetName, setIconSetName] = useState<SpreadsheetCfIconSetName>('3TrafficLights1')
  const [initialIconSetName, setInitialIconSetName] =
    useState<SpreadsheetCfIconSetName>('3TrafficLights1')
  const [preservedIconThresholds, setPreservedIconThresholds] = useState<
    SpreadsheetCfValueObject[] | undefined
  >(undefined)
  const [iconReverse, setIconReverse] = useState(false)
  const [iconHideValue, setIconHideValue] = useState(false)
  const [preservedBorders, setPreservedBorders] =
    useState<SpreadsheetDifferentialStyle['borders']>(undefined)
  const [preservedNumFmt, setPreservedNumFmt] = useState<string | undefined>(undefined)
  const [preservedStdDev, setPreservedStdDev] = useState<number | undefined>(undefined)

  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    if (open) {
      setMode('list')
      setEditingRuleId(null)
      setFormError(null)
    }
  }, [open])

  const sortedRules = useMemo(
    () => rules.slice().sort((a, b) => a.priority - b.priority),
    [rules]
  )

  const displayedRules = useMemo(() => {
    if (scope === 'sheet') return sortedRules
    return sortedRules.filter((r) => ruleIntersectsSelection(r, selection))
  }, [sortedRules, scope, selection])

  const openNewRuleEditor = (): void => {
    setEditingRuleId(null)
    setSqrefText(formatRangeRef(selection))
    setRuleType('cellIs')
    setOperator('greaterThan')
    setFormula1('')
    setFormula2('')
    setTextVal('')
    setRank('10')
    setPercent(false)
    setBottom(false)
    setAbove(true)
    setEqualAverage(false)
    setStopIfTrue(false)
    setStylePresetId('lightRed')
    setFillColor('#FFC7CE')
    setTextColor('#9C0006')
    setBold(undefined)
    setItalic(undefined)
    setUnderline(undefined)
    setStrike(undefined)
    setScalePresetId('ryg')
    setScalePresetTouched(false)
    setPreservedColorScale(undefined)
    setBarColor('#2563EB')
    setBarHideValue(false)
    setPreservedBarMin(undefined)
    setPreservedBarMax(undefined)
    setIconSetName('3TrafficLights1')
    setInitialIconSetName('3TrafficLights1')
    setPreservedIconThresholds(undefined)
    setIconReverse(false)
    setIconHideValue(false)
    setPreservedBorders(undefined)
    setPreservedNumFmt(undefined)
    setPreservedStdDev(undefined)
    setFormError(null)
    setMode('edit')
  }

  const openEditRuleEditor = (rule: SpreadsheetConditionalFormatRule): void => {
    setEditingRuleId(rule.id)
    setSqrefText(formatSqref(rule.ranges))
    setRuleType(rule.type)
    setOperator(rule.operator ?? 'greaterThan')
    setFormula1(rule.formula1 ?? '')
    setFormula2(rule.formula2 ?? '')
    setTextVal(rule.text ?? '')
    setRank(String(rule.rank ?? 10))
    setPercent(Boolean(rule.percent))
    setBottom(Boolean(rule.bottom))
    setAbove(rule.above !== false)
    setEqualAverage(Boolean(rule.equalAverage))
    setStopIfTrue(Boolean(rule.stopIfTrue))
    setStylePresetId('custom')
    setFillColor(rule.style?.fill)
    setTextColor(rule.style?.color)
    setBold(rule.style?.bold)
    setItalic(rule.style?.italic)
    setUnderline(rule.style?.underline)
    setStrike(rule.style?.strike)
    setPreservedBorders(rule.style?.borders)
    setPreservedNumFmt(rule.style?.numFmt)
    setPreservedStdDev(rule.stdDev)
    setScalePresetId('ryg')
    setScalePresetTouched(false)
    setPreservedColorScale(rule.colorScale?.map((s) => ({ ...s })))
    setBarColor(rule.dataBar?.color ?? '#2563EB')
    setBarHideValue(rule.dataBar?.showValue === false)
    setPreservedBarMin(rule.dataBar?.min ? { ...rule.dataBar.min } : undefined)
    setPreservedBarMax(rule.dataBar?.max ? { ...rule.dataBar.max } : undefined)
    const nextIconName = rule.iconSet?.name ?? '3TrafficLights1'
    setIconSetName(nextIconName)
    setInitialIconSetName(nextIconName)
    setPreservedIconThresholds(rule.iconSet?.thresholds.map((t) => ({ ...t })))
    setIconReverse(Boolean(rule.iconSet?.reverse))
    setIconHideValue(rule.iconSet?.showValue === false)
    setFormError(null)
    setMode('edit')
  }

  const handleApplyStylePreset = (presetId: string): void => {
    setStylePresetId(presetId)
    const found = STYLE_PRESETS.find((p) => p.id === presetId)
    if (found && presetId !== 'custom') {
      setFillColor(found.style.fill)
      setTextColor(found.style.color)
      setBold(found.style.bold)
      setItalic(found.style.italic)
      setUnderline(found.style.underline)
      setStrike(found.style.strike)
    }
  }

  const handleSaveRule = (): void => {
    const parsedRanges = parseSqref(sqrefText)
    if (parsedRanges.length === 0) {
      setFormError('Enter a valid A1 cell range (e.g. A1:B10).')
      return
    }

    const base: Omit<SpreadsheetConditionalFormatRule, 'id' | 'priority'> = {
      ranges: parsedRanges,
      type: ruleType,
      stopIfTrue: !isVisualRuleType(ruleType) ? stopIfTrue : false
    }

    if (ruleType === 'cellIs') {
      if (!formula1.trim()) {
        setFormError('Enter a comparison value or formula.')
        return
      }
      base.operator = operator
      base.formula1 = formula1.trim()
      if (operator === 'between' || operator === 'notBetween') {
        if (!formula2.trim()) {
          setFormError('Enter a second value for between / not between.')
          return
        }
        base.formula2 = formula2.trim()
      } else {
        base.formula2 = undefined
      }
    } else if (
      ruleType === 'containsText' ||
      ruleType === 'notContainsText' ||
      ruleType === 'beginsWith' ||
      ruleType === 'endsWith'
    ) {
      if (!textVal) {
        setFormError('Enter text to match.')
        return
      }
      base.text = textVal
    } else if (ruleType === 'expression') {
      if (!formula1.trim()) {
        setFormError('Enter a formula (e.g. =$C2="Late").')
        return
      }
      base.formula1 = formula1.trim()
    } else if (ruleType === 'top10') {
      const rNum = Number.parseInt(rank, 10)
      if (!Number.isInteger(rNum) || rNum < 1 || rNum > 1000) {
        setFormError('Rank must be a whole number between 1 and 1000.')
        return
      }
      base.rank = rNum
      base.percent = percent
      base.bottom = bottom
    } else if (ruleType === 'aboveAverage') {
      base.above = above
      base.equalAverage = equalAverage
      if (preservedStdDev !== undefined) base.stdDev = preservedStdDev
    } else if (ruleType === 'colorScale') {
      if (!scalePresetTouched && preservedColorScale && preservedColorScale.length >= 2) {
        base.colorScale = preservedColorScale.map((s) => ({ ...s }))
      } else {
        const preset = COLOR_SCALE_PRESETS.find((p) => p.id === scalePresetId) ?? COLOR_SCALE_PRESETS[0]!
        base.colorScale = preset.stops.map((s) => ({ ...s }))
      }
    } else if (ruleType === 'dataBar') {
      base.dataBar = {
        ...(preservedBarMin ? { min: { ...preservedBarMin } } : {}),
        ...(preservedBarMax ? { max: { ...preservedBarMax } } : {}),
        color: barColor,
        ...(barHideValue ? { showValue: false } : {})
      }
    } else if (ruleType === 'iconSet') {
      const needed = CF_ICON_SET_COUNTS[iconSetName] - 1
      const keepThresholds =
        iconSetName === initialIconSetName &&
        preservedIconThresholds &&
        preservedIconThresholds.length === needed
      base.iconSet = {
        name: iconSetName,
        thresholds: keepThresholds
          ? preservedIconThresholds.map((t) => ({ ...t }))
          : defaultThresholdsForIconSet(iconSetName),
        ...(iconReverse ? { reverse: true } : {}),
        ...(iconHideValue ? { showValue: false } : {})
      }
    }

    if (!isVisualRuleType(ruleType)) {
      const style: SpreadsheetDifferentialStyle = {}
      if (fillColor) style.fill = fillColor
      if (textColor) style.color = textColor
      if (bold !== undefined) style.bold = bold
      if (italic !== undefined) style.italic = italic
      if (underline !== undefined) style.underline = underline
      if (strike !== undefined) style.strike = strike
      if (preservedBorders) style.borders = preservedBorders
      if (preservedNumFmt) style.numFmt = preservedNumFmt
      base.style = Object.keys(style).length > 0 ? style : undefined
    } else {
      base.style = undefined
    }

    if (editingRuleId) {
      onUpdateRule(editingRuleId, base)
    } else {
      onAddRule(base)
    }
    setFormError(null)
    setMode('list')
    setEditingRuleId(null)
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      ariaLabel="Conditional formatting"
      className="sheet-cf-dialog"
    >
      <div className="sheet-dv-dialog-header">
        <h3 className="pf-dialog-title sheet-dv-dialog-title">Conditional Formatting</h3>
        <Badge tone="neutral">{formatRangeRef(selection)}</Badge>
      </div>

      {mode === 'list' ? (
        <>
          <div className="sheet-cf-toolbar-row">
            <Select
              controlSize="sm"
              aria-label="Show rules for"
              value={scope}
              onChange={(e) => setScope(e.target.value as 'selection' | 'sheet')}
            >
              <option value="selection">Current Selection</option>
              <option value="sheet">This Sheet ({sortedRules.length})</option>
            </Select>
            <Button variant="primary" size="sm" onClick={openNewRuleEditor}>
              + New Rule
            </Button>
          </div>

          <div className="sheet-cf-rule-list">
            {displayedRules.length === 0 ? (
              <div className="sheet-cf-empty">
                No conditional formatting rules for {scope === 'selection' ? 'this selection' : 'this sheet'}.
              </div>
            ) : (
              displayedRules.map((rule) => {
                const idx = sortedRules.findIndex((r) => r.id === rule.id)
                const isVisual = isVisualRuleType(rule.type)
                return (
                  <div key={rule.id} className="sheet-cf-rule-row">
                    <div className="sheet-cf-rule-swatch" aria-hidden="true">
                      {rule.type === 'colorScale' && rule.colorScale ? (
                        <span
                          className="sheet-cf-swatch-gradient"
                          style={{
                            background: `linear-gradient(to right, ${rule.colorScale.map((s) => s.color).join(', ')})`
                          }}
                        />
                      ) : rule.type === 'dataBar' && rule.dataBar ? (
                        <span className="sheet-cf-swatch-bar">
                          <span style={{ width: '70%', background: rule.dataBar.color }} />
                        </span>
                      ) : rule.type === 'iconSet' && rule.iconSet ? (
                        <CfIconSvg
                          set={rule.iconSet.name}
                          index={CF_ICON_SET_COUNTS[rule.iconSet.name] - 1}
                          count={CF_ICON_SET_COUNTS[rule.iconSet.name]}
                        />
                      ) : (
                        <span
                          className="sheet-cf-swatch-aa"
                          style={{
                            background: rule.style?.fill || 'var(--bg)',
                            color: rule.style?.color || 'var(--fg)',
                            fontWeight: rule.style?.bold ? 700 : 500,
                            fontStyle: rule.style?.italic ? 'italic' : undefined,
                            textDecoration: [
                              rule.style?.underline ? 'underline' : '',
                              rule.style?.strike ? 'line-through' : ''
                            ]
                              .filter(Boolean)
                              .join(' ') || undefined
                          }}
                        >
                          Aa
                        </span>
                      )}
                    </div>

                    <div className="sheet-cf-rule-info">
                      <div className="sheet-cf-rule-summary">
                        {summarizeConditionalFormatRule(rule)}
                      </div>
                      <div className="sheet-cf-rule-meta">
                        <span>{formatSqref(rule.ranges)}</span>
                        {!isVisual && (
                          <label className="sheet-cf-stop-toggle">
                            <input
                              type="checkbox"
                              aria-label="Stop if true"
                              checked={Boolean(rule.stopIfTrue)}
                              onChange={(e) =>
                                onUpdateRule(rule.id, { stopIfTrue: e.target.checked })
                              }
                            />
                            <span>Stop if true</span>
                          </label>
                        )}
                      </div>
                    </div>

                    <div className="sheet-cf-rule-actions">
                      <IconButton
                        size="sm"
                        aria-label="Move rule up"
                        tooltip="Move priority up"
                        disabled={idx <= 0}
                        onClick={() => onReorderRule(rule.id, rule.priority - 1)}
                      >
                        ↑
                      </IconButton>
                      <IconButton
                        size="sm"
                        aria-label="Move rule down"
                        tooltip="Move priority down"
                        disabled={idx < 0 || idx >= sortedRules.length - 1}
                        onClick={() => onReorderRule(rule.id, rule.priority + 1)}
                      >
                        ↓
                      </IconButton>
                      <Button variant="ghost" size="sm" onClick={() => openEditRuleEditor(rule)}>
                        Edit
                      </Button>
                      <IconButton
                        size="sm"
                        aria-label="Delete rule"
                        tooltip="Delete rule"
                        onClick={() => onDeleteRule(rule.id)}
                      >
                        ×
                      </IconButton>
                    </div>
                  </div>
                )
              })
            )}
          </div>

          <div className="sheet-dv-dialog-footer">
            <div className="sheet-cf-clear-actions">
              <Button
                variant="secondary"
                size="sm"
                disabled={sortedRules.length === 0}
                onClick={onClearSelection}
              >
                Clear Selection
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={sortedRules.length === 0}
                onClick={onClearAll}
              >
                Clear All
              </Button>
            </div>
            <Button variant="primary" size="sm" onClick={onClose}>
              Close
            </Button>
          </div>
        </>
      ) : (
        <div className="sheet-cf-editor-body">
          <Field label="Applies to">
            <Input
              controlSize="sm"
              mono
              aria-label="Applies to range"
              value={sqrefText}
              onChange={(e) => setSqrefText(e.target.value)}
            />
          </Field>

          <Field label="Rule type">
            <Select
              controlSize="sm"
              aria-label="Rule type"
              value={ruleType}
              onChange={(e) => setRuleType(e.target.value as SpreadsheetConditionalFormatRuleType)}
            >
              {RULE_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>
          </Field>

          {ruleType === 'cellIs' && (
            <>
              <Field label="Condition">
                <Select
                  controlSize="sm"
                  aria-label="Condition operator"
                  value={operator}
                  onChange={(e) => setOperator(e.target.value as SpreadsheetCfOperator)}
                >
                  {CF_OPERATOR_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={operator === 'between' || operator === 'notBetween' ? 'Minimum' : 'Value or formula'}>
                <Input
                  controlSize="sm"
                  aria-label="Condition value"
                  placeholder="e.g. 100 or =B1"
                  value={formula1}
                  onChange={(e) => setFormula1(e.target.value)}
                />
              </Field>
              {(operator === 'between' || operator === 'notBetween') && (
                <Field label="Maximum">
                  <Input
                    controlSize="sm"
                    aria-label="Second condition value"
                    placeholder="e.g. 500"
                    value={formula2}
                    onChange={(e) => setFormula2(e.target.value)}
                  />
                </Field>
              )}
            </>
          )}

          {(ruleType === 'containsText' ||
            ruleType === 'notContainsText' ||
            ruleType === 'beginsWith' ||
            ruleType === 'endsWith') && (
            <Field label="Text">
              <Input
                controlSize="sm"
                aria-label="Text value"
                placeholder="e.g. Overdue"
                value={textVal}
                onChange={(e) => setTextVal(e.target.value)}
              />
            </Field>
          )}

          {ruleType === 'expression' && (
            <Field label="Formula (relative to top-left cell)">
              <Input
                controlSize="sm"
                mono
                aria-label="Formula"
                placeholder='e.g. =$C2="Late"'
                value={formula1}
                onChange={(e) => setFormula1(e.target.value)}
              />
            </Field>
          )}

          {ruleType === 'top10' && (
            <div className="sheet-cf-inline-fields">
              <Field label="Direction">
                <Select
                  controlSize="sm"
                  aria-label="Top or bottom"
                  value={bottom ? 'bottom' : 'top'}
                  onChange={(e) => setBottom(e.target.value === 'bottom')}
                >
                  <option value="top">Top</option>
                  <option value="bottom">Bottom</option>
                </Select>
              </Field>
              <Field label="Count / %">
                <Input
                  controlSize="sm"
                  type="number"
                  min={1}
                  max={1000}
                  aria-label="Rank"
                  value={rank}
                  onChange={(e) => setRank(e.target.value)}
                />
              </Field>
              <Checkbox
                label="Percent (%)"
                checked={percent}
                onChange={(e) => setPercent(e.target.checked)}
              />
            </div>
          )}

          {ruleType === 'aboveAverage' && (
            <div className="sheet-cf-inline-fields">
              <Field label="Compare">
                <Select
                  controlSize="sm"
                  aria-label="Above or below average"
                  value={above ? 'above' : 'below'}
                  onChange={(e) => setAbove(e.target.value === 'above')}
                >
                  <option value="above">Above average</option>
                  <option value="below">Below average</option>
                </Select>
              </Field>
              <Checkbox
                label="Include equal to average"
                checked={equalAverage}
                onChange={(e) => setEqualAverage(e.target.checked)}
              />
            </div>
          )}

          {ruleType === 'colorScale' && (
            <Field label="Color scale preset">
              <Select
                controlSize="sm"
                aria-label="Color scale preset"
                value={scalePresetId}
                onChange={(e) => {
                  setScalePresetTouched(true)
                  setScalePresetId(e.target.value)
                }}
              >
                {COLOR_SCALE_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </Field>
          )}

          {ruleType === 'dataBar' && (
            <>
              <Field label="Bar color">
                <div className="sheet-cf-swatch-row">
                  {BAR_COLORS.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      className={`sheet-border-color-swatch${barColor === hex ? ' active' : ''}`}
                      style={{ background: hex }}
                      aria-label={`Bar color ${hex}`}
                      onClick={() => setBarColor(hex)}
                    />
                  ))}
                </div>
              </Field>
              <Checkbox
                label="Show bar only (hide cell value)"
                checked={barHideValue}
                onChange={(e) => setBarHideValue(e.target.checked)}
              />
            </>
          )}

          {ruleType === 'iconSet' && (
            <>
              <Field label="Icon style">
                <Select
                  controlSize="sm"
                  aria-label="Icon set"
                  value={iconSetName}
                  onChange={(e) => setIconSetName(e.target.value as SpreadsheetCfIconSetName)}
                >
                  {(Object.keys(CF_ICON_SET_COUNTS) as SpreadsheetCfIconSetName[]).map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className="sheet-dv-dialog-checks">
                <Checkbox
                  label="Reverse icon order"
                  checked={iconReverse}
                  onChange={(e) => setIconReverse(e.target.checked)}
                />
                <Checkbox
                  label="Show icon only (hide cell value)"
                  checked={iconHideValue}
                  onChange={(e) => setIconHideValue(e.target.checked)}
                />
              </div>
            </>
          )}

          {!isVisualRuleType(ruleType) && (
            <>
              <Field label="Format style">
                <Select
                  controlSize="sm"
                  aria-label="Format style preset"
                  value={stylePresetId}
                  onChange={(e) => handleApplyStylePreset(e.target.value)}
                >
                  {STYLE_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </Select>
              </Field>

              <div className="sheet-cf-style-controls">
                <div className="sheet-cf-swatch-group">
                  <span className="sheet-format-label">Fill</span>
                  <div className="sheet-cf-swatch-row">
                    <button
                      type="button"
                      className={`sheet-border-color-auto${!fillColor ? ' active' : ''}`}
                      onClick={() => {
                        setStylePresetId('custom')
                        setFillColor(undefined)
                      }}
                    >
                      None
                    </button>
                    {SWATCH_FILLS.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        className={`sheet-border-color-swatch${fillColor === hex ? ' active' : ''}`}
                        style={{ background: hex }}
                        aria-label={`Rule fill ${hex}`}
                        onClick={() => {
                          setStylePresetId('custom')
                          setFillColor(hex)
                        }}
                      />
                    ))}
                  </div>
                </div>
                <div className="sheet-cf-swatch-group">
                  <span className="sheet-format-label">Text</span>
                  <div className="sheet-cf-swatch-row">
                    <button
                      type="button"
                      className={`sheet-border-color-auto${!textColor ? ' active' : ''}`}
                      onClick={() => {
                        setStylePresetId('custom')
                        setTextColor(undefined)
                      }}
                    >
                      Auto
                    </button>
                    {SWATCH_TEXTS.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        className={`sheet-border-color-swatch${textColor === hex ? ' active' : ''}`}
                        style={{ background: hex }}
                        aria-label={`Rule text ${hex}`}
                        onClick={() => {
                          setStylePresetId('custom')
                          setTextColor(hex)
                        }}
                      />
                    ))}
                  </div>
                </div>
                <div className="sheet-format-btn-group">
                  <button
                    type="button"
                    className={`sheet-format-icon-btn${bold ? ' active' : ''}`}
                    aria-label="Rule bold"
                    onClick={() => {
                      setStylePresetId('custom')
                      setBold((prev) => (prev ? undefined : true))
                    }}
                  >
                    <strong>B</strong>
                  </button>
                  <button
                    type="button"
                    className={`sheet-format-icon-btn${italic ? ' active' : ''}`}
                    aria-label="Rule italic"
                    onClick={() => {
                      setStylePresetId('custom')
                      setItalic((prev) => (prev ? undefined : true))
                    }}
                  >
                    <em>I</em>
                  </button>
                  <button
                    type="button"
                    className={`sheet-format-icon-btn${underline ? ' active' : ''}`}
                    aria-label="Rule underline"
                    onClick={() => {
                      setStylePresetId('custom')
                      setUnderline((prev) => (prev ? undefined : true))
                    }}
                  >
                    <span style={{ textDecoration: 'underline' }}>U</span>
                  </button>
                  <button
                    type="button"
                    className={`sheet-format-icon-btn${strike ? ' active' : ''}`}
                    aria-label="Rule strikethrough"
                    onClick={() => {
                      setStylePresetId('custom')
                      setStrike((prev) => (prev ? undefined : true))
                    }}
                  >
                    <span style={{ textDecoration: 'line-through' }}>S</span>
                  </button>
                </div>
              </div>

              <Checkbox
                label="Stop if true"
                checked={stopIfTrue}
                onChange={(e) => setStopIfTrue(e.target.checked)}
              />
            </>
          )}

          {formError && <div className="sheet-dv-dialog-error">{formError}</div>}

          <div className="sheet-dv-dialog-footer">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setMode('list')
                setEditingRuleId(null)
                setFormError(null)
              }}
            >
              Back
            </Button>
            <Button variant="primary" size="sm" onClick={handleSaveRule}>
              Save Rule
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  )
}
