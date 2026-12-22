import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import {
  matchesFilterSearchQuery,
  type AutoFilterColumnStats
} from '../../core/spreadsheet'
import type {
  SpreadsheetColumnFilter,
  SpreadsheetFilterConditionOp,
  SpreadsheetFilterCriterion
} from '../../shared/types'
import { WorkspaceIcon } from './icons'

export interface AutoFilterMenuProps {
  stats: AutoFilterColumnStats
  x: number
  y: number
  onSort: (direction: 'asc' | 'desc') => void
  onSortByColor: (target: 'fill' | 'font', color: string) => void
  onApplyFilter: (filter: SpreadsheetColumnFilter | null) => void
  onClose: () => void
}

const CONDITION_OP_OPTIONS: ReadonlyArray<{
  op: SpreadsheetFilterConditionOp
  label: string
  category: 'both' | 'text' | 'number'
}> = [
  { op: 'equals', label: 'Equals', category: 'both' },
  { op: 'notEquals', label: 'Does Not Equal', category: 'both' },
  { op: 'beginsWith', label: 'Begins With', category: 'text' },
  { op: 'endsWith', label: 'Ends With', category: 'text' },
  { op: 'contains', label: 'Contains', category: 'text' },
  { op: 'notContains', label: 'Does Not Contain', category: 'text' },
  { op: 'gt', label: 'Greater Than', category: 'number' },
  { op: 'gte', label: 'Greater Than Or Equal To', category: 'number' },
  { op: 'lt', label: 'Less Than', category: 'number' },
  { op: 'lte', label: 'Less Than Or Equal To', category: 'number' },
  { op: 'between', label: 'Between', category: 'number' },
  { op: 'topN', label: 'Top N', category: 'number' },
  { op: 'bottomN', label: 'Bottom N', category: 'number' },
  { op: 'aboveAverage', label: 'Above Average', category: 'number' },
  { op: 'belowAverage', label: 'Below Average', category: 'number' }
]

const TEXT_FILTER_PRESETS: ReadonlyArray<{
  op: SpreadsheetFilterConditionOp
  label: string
  immediate?: boolean
}> = [
  { op: 'equals', label: 'Equals…' },
  { op: 'notEquals', label: 'Does Not Equal…' },
  { op: 'beginsWith', label: 'Begins With…' },
  { op: 'endsWith', label: 'Ends With…' },
  { op: 'contains', label: 'Contains…' },
  { op: 'notContains', label: 'Does Not Contain…' }
]

const NUMBER_FILTER_PRESETS: ReadonlyArray<{
  op: SpreadsheetFilterConditionOp
  label: string
  immediate?: boolean
}> = [
  { op: 'equals', label: 'Equals…' },
  { op: 'notEquals', label: 'Does Not Equal…' },
  { op: 'gt', label: 'Greater Than…' },
  { op: 'gte', label: 'Greater Than Or Equal To…' },
  { op: 'lt', label: 'Less Than…' },
  { op: 'lte', label: 'Less Than Or Equal To…' },
  { op: 'between', label: 'Between…' },
  { op: 'topN', label: 'Top 10…' },
  { op: 'aboveAverage', label: 'Above Average', immediate: true },
  { op: 'belowAverage', label: 'Below Average', immediate: true }
]

function isSingleClauseSpecialOp(op: SpreadsheetFilterConditionOp): boolean {
  return (
    op === 'between' ||
    op === 'topN' ||
    op === 'bottomN' ||
    op === 'aboveAverage' ||
    op === 'belowAverage'
  )
}

function isNoValueOp(op: SpreadsheetFilterConditionOp): boolean {
  return op === 'aboveAverage' || op === 'belowAverage'
}

/**
 * Excel-style column AutoFilter dropdown menu:
 * - Sort A-Z / Z-A (or Smallest-Largest / Largest-Smallest) + Sort by Color
 * - Clear Filter From "[Column]"
 * - Filter by Color (Cell Color & Font Color)
 * - Text Filters / Number Filters (including Between, Top 10, Above/Below Average, AND/OR Custom Filter)
 * - Wildcard Search (`*` / `?`) with "Add current selection to filter"
 * - Cascading unique-value checklist with `(Select All)` indeterminate checkbox & `(Blanks)`
 */
export function AutoFilterMenu({
  stats,
  x,
  y,
  onSort,
  onSortByColor,
  onApplyFilter,
  onClose
}: AutoFilterMenuProps): JSX.Element {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const selectAllRef = useRef<HTMLInputElement | null>(null)

  const initialCondition = stats.activeFilter?.kind === 'condition' ? stats.activeFilter : null

  const [searchQuery, setSearchQuery] = useState('')
  const [addToFilter, setAddToFilter] = useState(false)
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(() => new Set(stats.selectedKeys))
  const [expandedSection, setExpandedSection] = useState<
    null | 'sortColor' | 'filterColor' | 'conditionPresets' | 'conditionEditor'
  >(() => (initialCondition ? 'conditionEditor' : null))

  // Condition editor state
  const [condOp1, setCondOp1] = useState<SpreadsheetFilterConditionOp>(
    () => initialCondition?.first.op ?? (stats.columnType === 'number' ? 'gt' : 'contains')
  )
  const [condVal1, setCondVal1] = useState<string>(() => initialCondition?.first.value ?? '')
  const [condVal1Extra, setCondVal1Extra] = useState<string>(
    () => initialCondition?.first.value2 ?? (initialCondition?.first.op === 'topN' || initialCondition?.first.op === 'bottomN' ? 'items' : '')
  )
  const [condUseSecond, setCondUseSecond] = useState<boolean>(() => Boolean(initialCondition?.second))
  const [condLogic, setCondLogic] = useState<'and' | 'or'>(() => initialCondition?.logic ?? 'and')
  const [condOp2, setCondOp2] = useState<SpreadsheetFilterConditionOp>(
    () => initialCondition?.second?.op ?? (stats.columnType === 'number' ? 'lt' : 'notContains')
  )
  const [condVal2, setCondVal2] = useState<string>(() => initialCondition?.second?.value ?? '')

  // Close on Escape or outside click.
  useEffect(() => {
    const onMouseDown = (event: MouseEvent): void => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onClose()
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose])

  // Focus search input when opening in checklist mode.
  useEffect(() => {
    if (expandedSection !== 'conditionEditor') {
      searchInputRef.current?.focus()
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const hasColors = stats.fillColors.length > 0 || stats.fontColors.length > 0
  const trimmedSearch = searchQuery.trim()
  const isSearching = trimmedSearch.length > 0

  const filteredValues = useMemo(() => {
    if (!isSearching) return stats.uniqueValues
    return stats.uniqueValues.filter((item) => matchesFilterSearchQuery(item.label, trimmedSearch))
  }, [stats.uniqueValues, isSearching, trimmedSearch])

  // When searching, track which visible search results are checked.
  const [searchCheckedKeys, setSearchCheckedKeys] = useState<Set<string>>(() => new Set())
  useEffect(() => {
    if (!isSearching) return
    setSearchCheckedKeys(new Set(filteredValues.map((item) => item.key)))
  }, [isSearching, filteredValues])

  const activeSelectionSet = isSearching ? searchCheckedKeys : checkedKeys
  const visibleCheckedCount = useMemo(() => {
    let count = 0
    for (const item of filteredValues) {
      if (activeSelectionSet.has(item.key)) count++
    }
    return count
  }, [filteredValues, activeSelectionSet])

  const allVisibleChecked = filteredValues.length > 0 && visibleCheckedCount === filteredValues.length
  const someVisibleChecked = visibleCheckedCount > 0 && visibleCheckedCount < filteredValues.length

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleChecked
    }
  }, [someVisibleChecked])

  const toggleSelectAll = (): void => {
    const next = new Set(activeSelectionSet)
    if (allVisibleChecked) {
      for (const item of filteredValues) next.delete(item.key)
    } else {
      for (const item of filteredValues) next.add(item.key)
    }
    if (isSearching) {
      setSearchCheckedKeys(next)
    } else {
      setCheckedKeys(next)
    }
  }

  const toggleValueKey = (key: string): void => {
    const next = new Set(activeSelectionSet)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    if (isSearching) {
      setSearchCheckedKeys(next)
    } else {
      setCheckedKeys(next)
    }
  }

  const openConditionPreset = (
    op: SpreadsheetFilterConditionOp,
    immediate?: boolean,
    enableSecond = false
  ): void => {
    if (immediate) {
      onApplyFilter({
        kind: 'condition',
        logic: 'and',
        first: { op }
      })
      onClose()
      return
    }
    setCondOp1(op)
    if (op === 'topN' || op === 'bottomN') {
      if (!condVal1) setCondVal1('10')
      setCondVal1Extra('items')
    } else if (op === 'between') {
      setCondVal1Extra('')
    }
    setCondUseSecond(enableSecond && !isSingleClauseSpecialOp(op))
    setExpandedSection('conditionEditor')
  }

  const handleConfirm = (): void => {
    if (expandedSection === 'conditionEditor') {
      const first: SpreadsheetFilterCriterion = {
        op: condOp1,
        ...(isNoValueOp(condOp1) ? {} : { value: condVal1 }),
        ...(condOp1 === 'between' || condOp1 === 'topN' || condOp1 === 'bottomN'
          ? { value2: condVal1Extra || (condOp1 === 'topN' || condOp1 === 'bottomN' ? 'items' : '') }
          : {})
      }
      const second: SpreadsheetFilterCriterion | undefined =
        condUseSecond && !isSingleClauseSpecialOp(condOp1)
          ? {
              op: condOp2,
              ...(isNoValueOp(condOp2) ? {} : { value: condVal2 })
            }
          : undefined
      onApplyFilter({
        kind: 'condition',
        logic: condLogic,
        first,
        ...(second ? { second } : {})
      })
      onClose()
      return
    }

    // Checklist / search submission
    let finalSelected: Set<string>
    if (isSearching) {
      finalSelected = new Set<string>(addToFilter ? stats.selectedKeys : [])
      for (const item of filteredValues) {
        if (searchCheckedKeys.has(item.key)) {
          finalSelected.add(item.key)
        }
      }
    } else {
      finalSelected = new Set(checkedKeys)
    }

    const allChecked =
      stats.uniqueValues.length > 0 &&
      stats.uniqueValues.every((item) => finalSelected.has(item.key))

    if (allChecked) {
      onApplyFilter(null)
    } else {
      onApplyFilter({
        kind: 'values',
        values: [...finalSelected]
      })
    }
    onClose()
  }

  const isAscActive = stats.activeSort?.kind === 'value' && stats.activeSort.direction === 'asc'
  const isDescActive = stats.activeSort?.kind === 'value' && stats.activeSort.direction === 'desc'
  const sortAscLabel =
    stats.columnType === 'number' ? 'Sort Smallest to Largest' : 'Sort A to Z'
  const sortDescLabel =
    stats.columnType === 'number' ? 'Sort Largest to Smallest' : 'Sort Z to A'
  const conditionMenuLabel =
    stats.columnType === 'number' ? 'Number Filters' : 'Text Filters'
  const presets = stats.columnType === 'number' ? NUMBER_FILTER_PRESETS : TEXT_FILTER_PRESETS

  return (
    <div
      ref={menuRef}
      className="sheet-autofilter-popover"
      role="dialog"
      aria-label={`Filter ${stats.headerLabel}`}
      style={{ left: x, top: y }}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="sheet-af-header">
        <span className="sheet-af-title" title={stats.headerLabel}>
          {stats.headerLabel}
        </span>
        <button
          type="button"
          className="sheet-af-close"
          aria-label="Close filter menu"
          onClick={onClose}
        >
          <WorkspaceIcon name="close" size={12} />
        </button>
      </div>

      <div className="sheet-af-actions">
        <button
          type="button"
          className={`sheet-af-action-btn${isAscActive ? ' active' : ''}`}
          onClick={() => {
            onSort('asc')
            onClose()
          }}
        >
          <WorkspaceIcon name="sortAsc" size={13} />
          <span className="sheet-af-action-label">{sortAscLabel}</span>
          {isAscActive && <WorkspaceIcon name="check" size={12} />}
        </button>
        <button
          type="button"
          className={`sheet-af-action-btn${isDescActive ? ' active' : ''}`}
          onClick={() => {
            onSort('desc')
            onClose()
          }}
        >
          <WorkspaceIcon name="sortDesc" size={13} />
          <span className="sheet-af-action-label">{sortDescLabel}</span>
          {isDescActive && <WorkspaceIcon name="check" size={12} />}
        </button>

        {hasColors && (
          <>
            <button
              type="button"
              className={`sheet-af-action-btn${expandedSection === 'sortColor' ? ' active' : ''}`}
              aria-expanded={expandedSection === 'sortColor'}
              onClick={() =>
                setExpandedSection((prev) => (prev === 'sortColor' ? null : 'sortColor'))
              }
            >
              <span className="sheet-af-color-dot-icon" aria-hidden="true" />
              <span className="sheet-af-action-label">Sort by Color</span>
              <WorkspaceIcon
                name={expandedSection === 'sortColor' ? 'chevronDown' : 'chevronRight'}
                size={12}
              />
            </button>
            {expandedSection === 'sortColor' && (
              <div className="sheet-af-subpanel">
                {stats.fillColors.length > 0 && (
                  <div className="sheet-af-color-group">
                    <div className="sheet-af-sublabel">Cell Color (Put on Top)</div>
                    <div className="sheet-af-swatch-list">
                      {stats.fillColors.map((opt) => (
                        <button
                          key={`sort-fill-${opt.color || 'none'}`}
                          type="button"
                          className="sheet-af-color-row"
                          onClick={() => {
                            onSortByColor('fill', opt.color)
                            onClose()
                          }}
                        >
                          <span
                            className={`sheet-af-swatch${opt.color ? '' : ' empty'}`}
                            style={opt.color ? { backgroundColor: opt.color } : undefined}
                          />
                          <span className="sheet-af-color-name">{opt.label}</span>
                          <span className="sheet-af-count">{opt.count}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {stats.fontColors.length > 0 && (
                  <div className="sheet-af-color-group">
                    <div className="sheet-af-sublabel">Font Color (Put on Top)</div>
                    <div className="sheet-af-swatch-list">
                      {stats.fontColors.map((opt) => (
                        <button
                          key={`sort-font-${opt.color || 'auto'}`}
                          type="button"
                          className="sheet-af-color-row"
                          onClick={() => {
                            onSortByColor('font', opt.color)
                            onClose()
                          }}
                        >
                          <span
                            className={`sheet-af-swatch font${opt.color ? '' : ' empty'}`}
                            style={opt.color ? { color: opt.color } : undefined}
                          >
                            A
                          </span>
                          <span className="sheet-af-color-name">{opt.label}</span>
                          <span className="sheet-af-count">{opt.count}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      <div className="sheet-af-sep" />

      <div className="sheet-af-actions">
        <button
          type="button"
          className="sheet-af-action-btn"
          disabled={!stats.activeFilter}
          onClick={() => {
            onApplyFilter(null)
            onClose()
          }}
        >
          <WorkspaceIcon name="filterOff" size={13} />
          <span className="sheet-af-action-label">
            Clear Filter From &ldquo;{stats.headerLabel}&rdquo;
          </span>
        </button>

        {hasColors && (
          <>
            <button
              type="button"
              className={`sheet-af-action-btn${
                expandedSection === 'filterColor' || stats.activeFilter?.kind === 'color'
                  ? ' active'
                  : ''
              }`}
              aria-expanded={expandedSection === 'filterColor'}
              onClick={() =>
                setExpandedSection((prev) => (prev === 'filterColor' ? null : 'filterColor'))
              }
            >
              <span className="sheet-af-color-dot-icon" aria-hidden="true" />
              <span className="sheet-af-action-label">Filter by Color</span>
              <WorkspaceIcon
                name={expandedSection === 'filterColor' ? 'chevronDown' : 'chevronRight'}
                size={12}
              />
            </button>
            {expandedSection === 'filterColor' && (
              <div className="sheet-af-subpanel">
                {stats.fillColors.length > 0 && (
                  <div className="sheet-af-color-group">
                    <div className="sheet-af-sublabel">Filter by Cell Color</div>
                    <div className="sheet-af-swatch-list">
                      {stats.fillColors.map((opt) => {
                        const isActive =
                          stats.activeFilter?.kind === 'color' &&
                          stats.activeFilter.target === 'fill' &&
                          stats.activeFilter.color === opt.color
                        return (
                          <button
                            key={`filter-fill-${opt.color || 'none'}`}
                            type="button"
                            className={`sheet-af-color-row${isActive ? ' active' : ''}`}
                            onClick={() => {
                              onApplyFilter({ kind: 'color', target: 'fill', color: opt.color })
                              onClose()
                            }}
                          >
                            <span
                              className={`sheet-af-swatch${opt.color ? '' : ' empty'}`}
                              style={opt.color ? { backgroundColor: opt.color } : undefined}
                            />
                            <span className="sheet-af-color-name">{opt.label}</span>
                            <span className="sheet-af-count">{opt.count}</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
                {stats.fontColors.length > 0 && (
                  <div className="sheet-af-color-group">
                    <div className="sheet-af-sublabel">Filter by Font Color</div>
                    <div className="sheet-af-swatch-list">
                      {stats.fontColors.map((opt) => {
                        const isActive =
                          stats.activeFilter?.kind === 'color' &&
                          stats.activeFilter.target === 'font' &&
                          stats.activeFilter.color === opt.color
                        return (
                          <button
                            key={`filter-font-${opt.color || 'auto'}`}
                            type="button"
                            className={`sheet-af-color-row${isActive ? ' active' : ''}`}
                            onClick={() => {
                              onApplyFilter({ kind: 'color', target: 'font', color: opt.color })
                              onClose()
                            }}
                          >
                            <span
                              className={`sheet-af-swatch font${opt.color ? '' : ' empty'}`}
                              style={opt.color ? { color: opt.color } : undefined}
                            >
                              A
                            </span>
                            <span className="sheet-af-color-name">{opt.label}</span>
                            <span className="sheet-af-count">{opt.count}</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}

        <button
          type="button"
          className={`sheet-af-action-btn${
            expandedSection === 'conditionPresets' ||
            expandedSection === 'conditionEditor' ||
            stats.activeFilter?.kind === 'condition'
              ? ' active'
              : ''
          }`}
          aria-expanded={
            expandedSection === 'conditionPresets' || expandedSection === 'conditionEditor'
          }
          onClick={() =>
            setExpandedSection((prev) =>
              prev === 'conditionPresets' || prev === 'conditionEditor'
                ? null
                : 'conditionPresets'
            )
          }
        >
          <WorkspaceIcon name="filter" size={13} />
          <span className="sheet-af-action-label">{conditionMenuLabel}</span>
          <WorkspaceIcon
            name={
              expandedSection === 'conditionPresets' || expandedSection === 'conditionEditor'
                ? 'chevronDown'
                : 'chevronRight'
            }
            size={12}
          />
        </button>

        {expandedSection === 'conditionPresets' && (
          <div className="sheet-af-subpanel sheet-af-presets">
            {presets.map((preset) => (
              <button
                key={preset.op}
                type="button"
                className="sheet-af-preset-btn"
                onClick={() => openConditionPreset(preset.op, preset.immediate)}
              >
                {preset.label}
              </button>
            ))}
            <div className="sheet-af-sep" />
            <button
              type="button"
              className="sheet-af-preset-btn"
              onClick={() =>
                openConditionPreset(
                  stats.columnType === 'number' ? 'gte' : 'contains',
                  false,
                  true
                )
              }
            >
              Custom Filter…
            </button>
          </div>
        )}

        {expandedSection === 'conditionEditor' && (
          <div className="sheet-af-subpanel sheet-af-condition-editor">
            <div className="sheet-af-cond-header">
              <span>Custom AutoFilter</span>
              <button
                type="button"
                className="sheet-af-link-btn"
                onClick={() => setExpandedSection(null)}
              >
                Back to values
              </button>
            </div>
            <div className="sheet-af-cond-row">
              <select
                className="sheet-af-select"
                aria-label="Filter condition operator"
                value={condOp1}
                onChange={(event) => {
                  const nextOp = event.target.value as SpreadsheetFilterConditionOp
                  setCondOp1(nextOp)
                  if (nextOp === 'topN' || nextOp === 'bottomN') {
                    if (!condVal1) setCondVal1('10')
                    if (condVal1Extra !== 'percent') setCondVal1Extra('items')
                  }
                  if (isSingleClauseSpecialOp(nextOp)) {
                    setCondUseSecond(false)
                  }
                }}
              >
                {CONDITION_OP_OPTIONS.map((opt) => (
                  <option key={opt.op} value={opt.op}>
                    {opt.label}
                  </option>
                ))}
              </select>

              {!isNoValueOp(condOp1) && condOp1 !== 'between' && condOp1 !== 'topN' && condOp1 !== 'bottomN' && (
                <input
                  type="text"
                  className="sheet-af-input"
                  aria-label="Filter condition value"
                  placeholder="Value (supports * and ?)"
                  value={condVal1}
                  onChange={(event) => setCondVal1(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      handleConfirm()
                    }
                  }}
                />
              )}

              {condOp1 === 'between' && (
                <div className="sheet-af-between-row">
                  <input
                    type="text"
                    className="sheet-af-input"
                    aria-label="Minimum value"
                    placeholder="Min"
                    value={condVal1}
                    onChange={(event) => setCondVal1(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        handleConfirm()
                      }
                    }}
                  />
                  <span className="sheet-af-between-and">and</span>
                  <input
                    type="text"
                    className="sheet-af-input"
                    aria-label="Maximum value"
                    placeholder="Max"
                    value={condVal1Extra}
                    onChange={(event) => setCondVal1Extra(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        handleConfirm()
                      }
                    }}
                  />
                </div>
              )}

              {(condOp1 === 'topN' || condOp1 === 'bottomN') && (
                <div className="sheet-af-between-row">
                  <input
                    type="number"
                    min={1}
                    className="sheet-af-input"
                    aria-label="Top or bottom count"
                    value={condVal1 || '10'}
                    onChange={(event) => setCondVal1(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        handleConfirm()
                      }
                    }}
                  />
                  <select
                    className="sheet-af-select"
                    aria-label="Top or bottom unit"
                    value={condVal1Extra === 'percent' ? 'percent' : 'items'}
                    onChange={(event) => setCondVal1Extra(event.target.value)}
                  >
                    <option value="items">Items</option>
                    <option value="percent">Percent</option>
                  </select>
                </div>
              )}
            </div>

            {!isSingleClauseSpecialOp(condOp1) && (
              <>
                <div className="sheet-af-logic-bar">
                  <label className="sheet-af-check-inline">
                    <input
                      type="checkbox"
                      checked={condUseSecond}
                      onChange={(event) => setCondUseSecond(event.target.checked)}
                    />
                    <span>Second condition</span>
                  </label>
                  {condUseSecond && (
                    <div className="sheet-af-logic-toggle" role="radiogroup" aria-label="Combine conditions">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={condLogic === 'and'}
                        className={`sheet-af-logic-pill${condLogic === 'and' ? ' active' : ''}`}
                        onClick={() => setCondLogic('and')}
                      >
                        And
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={condLogic === 'or'}
                        className={`sheet-af-logic-pill${condLogic === 'or' ? ' active' : ''}`}
                        onClick={() => setCondLogic('or')}
                      >
                        Or
                      </button>
                    </div>
                  )}
                </div>

                {condUseSecond && (
                  <div className="sheet-af-cond-row">
                    <select
                      className="sheet-af-select"
                      aria-label="Second filter condition operator"
                      value={condOp2}
                      onChange={(event) =>
                        setCondOp2(event.target.value as SpreadsheetFilterConditionOp)
                      }
                    >
                      {CONDITION_OP_OPTIONS.filter((opt) => !isSingleClauseSpecialOp(opt.op)).map(
                        (opt) => (
                          <option key={opt.op} value={opt.op}>
                            {opt.label}
                          </option>
                        )
                      )}
                    </select>
                    <input
                      type="text"
                      className="sheet-af-input"
                      aria-label="Second filter condition value"
                      placeholder="Value (supports * and ?)"
                      value={condVal2}
                      onChange={(event) => setCondVal2(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          handleConfirm()
                        }
                      }}
                    />
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {expandedSection !== 'conditionEditor' && (
        <>
          <div className="sheet-af-sep" />

          <div className="sheet-af-search-wrap">
            <input
              ref={searchInputRef}
              type="search"
              className="sheet-af-search"
              aria-label="Search filter values"
              placeholder="Search (supports * and ?)"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  handleConfirm()
                }
              }}
            />
          </div>

          {isSearching && stats.activeFilter && (
            <label className="sheet-af-add-current">
              <input
                type="checkbox"
                checked={addToFilter}
                onChange={(event) => setAddToFilter(event.target.checked)}
              />
              <span>Add current selection to filter</span>
            </label>
          )}

          <div className="sheet-af-checklist" role="group" aria-label="Filter values">
            <label className="sheet-af-check-row select-all">
              <input
                ref={selectAllRef}
                type="checkbox"
                checked={allVisibleChecked}
                onChange={toggleSelectAll}
              />
              <span className="sheet-af-check-label">
                {isSearching ? '(Select All Search Results)' : '(Select All)'}
              </span>
            </label>

            {filteredValues.length === 0 ? (
              <div className="sheet-af-empty">No matches</div>
            ) : (
              filteredValues.map((item) => {
                const checked = activeSelectionSet.has(item.key)
                return (
                  <label
                    key={item.isBlank ? '__BLANK__' : `v:${item.key}`}
                    className={`sheet-af-check-row${item.isBlank ? ' blank' : ''}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleValueKey(item.key)}
                    />
                    <span className="sheet-af-check-label" title={item.label}>
                      {item.label}
                    </span>
                    <span className="sheet-af-count">{item.count}</span>
                  </label>
                )
              })
            )}
          </div>
        </>
      )}

      <div className="sheet-af-footer">
        <button type="button" className="sheet-af-btn secondary" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="sheet-af-btn primary"
          onClick={handleConfirm}
          disabled={
            expandedSection !== 'conditionEditor' &&
            stats.uniqueValues.length > 0 &&
            visibleCheckedCount === 0 &&
            !addToFilter
          }
        >
          OK
        </button>
      </div>
    </div>
  )
}
