import { useEffect, useId, useMemo, useState, type JSX } from 'react'
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  Field,
  Input,
  Select,
  Tabs,
  Textarea
} from '@piframe/ui/react'
import type {
  SpreadsheetDataValidationErrorStyle,
  SpreadsheetDataValidationOperator,
  SpreadsheetDataValidationRule,
  SpreadsheetDataValidationType
} from '@shared/types'
import {
  type CellRange,
  formatRangeRef,
  formatSqref,
  formatValidationFormulaForEditor,
  parseValidationFormulaFromEditor
} from '../../core/spreadsheet'

export interface DataValidationDialogProps {
  open: boolean
  selection: CellRange
  existingRule?: SpreadsheetDataValidationRule
  hasMixedRules: boolean
  showInvalidHighlight: boolean
  onToggleInvalidHighlight: () => void
  onSave: (targetRanges: CellRange[], rule: Omit<SpreadsheetDataValidationRule, 'ranges'>) => void
  onClear: (targetRanges: CellRange[]) => void
  onClose: () => void
}

type DialogTabId = 'settings' | 'inputMessage' | 'errorAlert'

const ALLOW_OPTIONS: ReadonlyArray<{ value: SpreadsheetDataValidationType; label: string }> = [
  { value: 'any', label: 'Any value' },
  { value: 'whole', label: 'Whole number' },
  { value: 'decimal', label: 'Decimal' },
  { value: 'list', label: 'List' },
  { value: 'date', label: 'Date' },
  { value: 'time', label: 'Time' },
  { value: 'textLength', label: 'Text length' },
  { value: 'custom', label: 'Custom' }
]

const OPERATOR_OPTIONS: ReadonlyArray<{
  value: SpreadsheetDataValidationOperator
  label: string
}> = [
  { value: 'between', label: 'between' },
  { value: 'notBetween', label: 'not between' },
  { value: 'equal', label: 'equal to' },
  { value: 'notEqual', label: 'not equal to' },
  { value: 'greaterThan', label: 'greater than' },
  { value: 'lessThan', label: 'less than' },
  { value: 'greaterThanOrEqual', label: 'greater than or equal to' },
  { value: 'lessThanOrEqual', label: 'less than or equal to' }
]

const ERROR_STYLE_OPTIONS: ReadonlyArray<{
  value: SpreadsheetDataValidationErrorStyle
  label: string
}> = [
  { value: 'stop', label: 'Stop' },
  { value: 'warning', label: 'Warning' },
  { value: 'information', label: 'Information' }
]

function doesRuleExtendBeyondSelection(
  rule: SpreadsheetDataValidationRule | undefined,
  selection: CellRange
): boolean {
  if (!rule || rule.ranges.length === 0) return false
  if (rule.ranges.length > 1) return true
  const r = rule.ranges[0]!
  return (
    r.startRow < selection.startRow ||
    r.endRow > selection.endRow ||
    r.startCol < selection.startCol ||
    r.endCol > selection.endCol
  )
}

export function DataValidationDialog({
  open,
  selection,
  existingRule,
  hasMixedRules,
  showInvalidHighlight,
  onToggleInvalidHighlight,
  onSave,
  onClear,
  onClose
}: DataValidationDialogProps): JSX.Element | null {
  const titleId = useId()
  const [tab, setTab] = useState<DialogTabId>('settings')
  const [type, setType] = useState<SpreadsheetDataValidationType>('any')
  const [operator, setOperator] = useState<SpreadsheetDataValidationOperator>('between')
  const [formula1, setFormula1] = useState('')
  const [formula2, setFormula2] = useState('')
  const [formulaDirty, setFormulaDirty] = useState(false)
  const [allowBlank, setAllowBlank] = useState(true)
  const [showDropDown, setShowDropDown] = useState(true)
  const [applyToAllSame, setApplyToAllSame] = useState(false)

  const [showInputMessage, setShowInputMessage] = useState(false)
  const [promptTitle, setPromptTitle] = useState('')
  const [prompt, setPrompt] = useState('')

  const [showErrorMessage, setShowErrorMessage] = useState(true)
  const [errorStyle, setErrorStyle] = useState<SpreadsheetDataValidationErrorStyle>('stop')
  const [errorTitle, setErrorTitle] = useState('')
  const [errorText, setErrorText] = useState('')
  const [formError, setFormError] = useState<string | null>(null)

  const ruleExtendsBeyond = useMemo(
    () => doesRuleExtendBeyondSelection(existingRule, selection),
    [existingRule, selection]
  )

  const computeShiftOffset = (useAll: boolean): { rowDelta: number; colDelta: number } => {
    if (useAll || !existingRule || !existingRule.ranges[0]) {
      return { rowDelta: 0, colDelta: 0 }
    }
    return {
      rowDelta: selection.startRow - existingRule.ranges[0].startRow,
      colDelta: selection.startCol - existingRule.ranges[0].startCol
    }
  }

  useEffect(() => {
    if (!open) return
    setTab('settings')
    setFormError(null)
    setFormulaDirty(false)
    setApplyToAllSame(false)

    if (existingRule) {
      const shiftOffset = {
        rowDelta: selection.startRow - (existingRule.ranges[0]?.startRow ?? selection.startRow),
        colDelta: selection.startCol - (existingRule.ranges[0]?.startCol ?? selection.startCol)
      }
      setType(existingRule.type)
      setOperator(existingRule.operator ?? 'between')
      setFormula1(
        formatValidationFormulaForEditor(existingRule.type, existingRule.formula1, shiftOffset)
      )
      setFormula2(
        formatValidationFormulaForEditor(existingRule.type, existingRule.formula2, shiftOffset)
      )
      setAllowBlank(existingRule.allowBlank)
      setShowDropDown(existingRule.showDropDown !== false)
      setShowInputMessage(Boolean(existingRule.showInputMessage))
      setPromptTitle(existingRule.promptTitle ?? '')
      setPrompt(existingRule.prompt ?? '')
      setShowErrorMessage(existingRule.showErrorMessage !== false)
      setErrorStyle(existingRule.errorStyle ?? 'stop')
      setErrorTitle(existingRule.errorTitle ?? '')
      setErrorText(existingRule.error ?? '')
    } else {
      setType('any')
      setOperator('between')
      setFormula1('')
      setFormula2('')
      setAllowBlank(true)
      setShowDropDown(true)
      setShowInputMessage(false)
      setPromptTitle('')
      setPrompt('')
      setShowErrorMessage(true)
      setErrorStyle('stop')
      setErrorTitle('')
      setErrorText('')
    }
  }, [open, existingRule, selection])

  if (!open) return null

  const targetRanges: CellRange[] =
    applyToAllSame && existingRule && existingRule.ranges.length > 0
      ? existingRule.ranges
      : [selection]
  const rangeBadgeText =
    targetRanges.length === 1 ? formatRangeRef(targetRanges[0]!) : formatSqref(targetRanges)

  const needsOperator =
    type === 'whole' ||
    type === 'decimal' ||
    type === 'date' ||
    type === 'time' ||
    type === 'textLength'
  const needsTwoBounds = needsOperator && (operator === 'between' || operator === 'notBetween')

  const handleToggleApplyAll = (checked: boolean): void => {
    setApplyToAllSame(checked)
    if (existingRule && !formulaDirty) {
      const offset = computeShiftOffset(checked)
      setFormula1(formatValidationFormulaForEditor(existingRule.type, existingRule.formula1, offset))
      setFormula2(formatValidationFormulaForEditor(existingRule.type, existingRule.formula2, offset))
    }
  }

  const getFirstLabel = (): string => {
    if (type === 'list') return 'Source'
    if (type === 'custom') return 'Formula'
    if (type === 'date') return needsTwoBounds ? 'Start date' : 'Date'
    if (type === 'time') return needsTwoBounds ? 'Start time' : 'Time'
    return needsTwoBounds ? 'Minimum' : 'Value'
  }

  const getSecondLabel = (): string => {
    if (type === 'date') return 'End date'
    if (type === 'time') return 'End time'
    return 'Maximum'
  }

  const handleSave = (): void => {
    setFormError(null)
    const parsedF1 = parseValidationFormulaFromEditor(type, formula1)
    const parsedF2 = needsTwoBounds ? parseValidationFormulaFromEditor(type, formula2) : undefined

    if (type === 'list' && !parsedF1) {
      setTab('settings')
      setFormError('Enter comma-separated values or a range formula (e.g. =Lists!$A$1:$A$10).')
      return
    }
    if (type === 'custom' && !parsedF1) {
      setTab('settings')
      setFormError('Enter a validation formula (e.g. =A2>0).')
      return
    }
    if (needsOperator && !parsedF1) {
      setTab('settings')
      setFormError(`Enter a ${getFirstLabel().toLowerCase()} value or formula.`)
      return
    }
    if (needsTwoBounds && !parsedF2) {
      setTab('settings')
      setFormError(`Enter a ${getSecondLabel().toLowerCase()} value or formula.`)
      return
    }

    const nextRule: Omit<SpreadsheetDataValidationRule, 'ranges'> = {
      type,
      allowBlank,
      ...(needsOperator ? { operator } : {}),
      ...(parsedF1 !== undefined ? { formula1: parsedF1 } : {}),
      ...(parsedF2 !== undefined ? { formula2: parsedF2 } : {}),
      ...(type === 'list' ? { showDropDown } : {}),
      ...(showInputMessage ? { showInputMessage: true } : {}),
      ...(promptTitle.trim() ? { promptTitle: promptTitle.trim() } : {}),
      ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
      showErrorMessage,
      errorStyle,
      ...(errorTitle.trim() ? { errorTitle: errorTitle.trim() } : {}),
      ...(errorText.trim() ? { error: errorText.trim() } : {})
    }

    onSave(targetRanges, nextRule)
  }

  return (
    <Dialog
      open={open}
      size="md"
      ariaLabelledBy={titleId}
      className="sheet-dv-dialog"
      onClose={onClose}
    >
      <div className="sheet-dv-dialog-header">
        <h2 id={titleId} className="pf-dialog-title sheet-dv-dialog-title">
          Data Validation
        </h2>
        <Badge tone="neutral">{rangeBadgeText}</Badge>
      </div>

      {hasMixedRules && (
        <div className="sheet-dv-dialog-note">
          Selection contains multiple validation rules — saving will replace them for {rangeBadgeText}.
        </div>
      )}

      <Tabs<DialogTabId>
        value={tab}
        onChange={setTab}
        ariaLabel="Data Validation sections"
        className="sheet-dv-dialog-tabs"
        items={[
          { id: 'settings', label: 'Settings' },
          { id: 'inputMessage', label: 'Input Message' },
          { id: 'errorAlert', label: 'Error Alert' }
        ]}
      />

      <div className="sheet-dv-dialog-body">
        {tab === 'settings' && (
          <div className="sheet-dv-dialog-fields">
            <Field label="Allow">
              <Select
                controlSize="sm"
                aria-label="Allow"
                value={type}
                onChange={(event) => {
                  const nextType = event.target.value as SpreadsheetDataValidationType
                  const compatibleNumeric =
                    (type === 'whole' || type === 'decimal') &&
                    (nextType === 'whole' || nextType === 'decimal')
                  if (nextType !== type && !compatibleNumeric) {
                    setFormula1('')
                    setFormula2('')
                    setFormulaDirty(false)
                  }
                  setType(nextType)
                  setFormError(null)
                }}
              >
                {ALLOW_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>
            </Field>

            {needsOperator && (
              <Field label="Data">
                <Select
                  controlSize="sm"
                  aria-label="Data operator"
                  value={operator}
                  onChange={(event) => {
                    setOperator(event.target.value as SpreadsheetDataValidationOperator)
                    setFormError(null)
                  }}
                >
                  {OPERATOR_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </Select>
              </Field>
            )}

            {type !== 'any' && (
              <Field
                label={getFirstLabel()}
                hint={
                  type === 'list'
                    ? 'Comma-separated items (e.g. Open, In Progress, Done) or a range formula like =Lists!$A$1:$A$10'
                    : type === 'custom'
                      ? 'Formula that evaluates to TRUE for valid values (e.g. =AND(A2>0, A2<=100))'
                      : type === 'date'
                        ? 'ISO date (YYYY-MM-DD) or formula (e.g. =DATE(2026,1,1))'
                        : type === 'time'
                          ? 'Time (HH:MM or h:mm AM/PM) or formula (e.g. =TIME(9,0,0))'
                          : undefined
                }
              >
                <Input
                  controlSize="sm"
                  mono={type === 'custom' || formula1.trim().startsWith('=')}
                  aria-label={getFirstLabel()}
                  value={formula1}
                  placeholder={
                    type === 'list'
                      ? 'Open, In Progress, Done or =Lists!$A$1:$A$10'
                      : type === 'custom'
                        ? '=A2>0'
                        : ''
                  }
                  onChange={(event) => {
                    setFormula1(event.target.value)
                    setFormulaDirty(true)
                    setFormError(null)
                  }}
                />
              </Field>
            )}

            {needsTwoBounds && (
              <Field label={getSecondLabel()}>
                <Input
                  controlSize="sm"
                  mono={formula2.trim().startsWith('=')}
                  aria-label={getSecondLabel()}
                  value={formula2}
                  onChange={(event) => {
                    setFormula2(event.target.value)
                    setFormulaDirty(true)
                    setFormError(null)
                  }}
                />
              </Field>
            )}

            <div className="sheet-dv-dialog-checks">
              <Checkbox
                aria-label="Ignore blank"
                label="Ignore blank"
                checked={allowBlank}
                onChange={(event) => setAllowBlank(event.target.checked)}
              />
              {type === 'list' && (
                <Checkbox
                  aria-label="In-cell dropdown"
                  label="In-cell dropdown"
                  checked={showDropDown}
                  onChange={(event) => setShowDropDown(event.target.checked)}
                />
              )}
              {ruleExtendsBeyond && (
                <Checkbox
                  aria-label="Apply these changes to all other cells with the same settings"
                  label="Apply these changes to all other cells with the same settings"
                  checked={applyToAllSame}
                  onChange={(event) => handleToggleApplyAll(event.target.checked)}
                />
              )}
              <Checkbox
                aria-label="Highlight invalid cells on this sheet"
                label="Highlight invalid cells on this sheet"
                checked={showInvalidHighlight}
                onChange={() => onToggleInvalidHighlight()}
              />
            </div>
          </div>
        )}

        {tab === 'inputMessage' && (
          <div className="sheet-dv-dialog-fields">
            <Checkbox
              aria-label="Show input message when cell is selected"
              label="Show input message when cell is selected"
              checked={showInputMessage}
              onChange={(event) => setShowInputMessage(event.target.checked)}
            />
            <Field label="Title">
              <Input
                controlSize="sm"
                aria-label="Prompt title"
                disabled={!showInputMessage}
                value={promptTitle}
                placeholder="Optional heading"
                onChange={(event) => setPromptTitle(event.target.value)}
              />
            </Field>
            <Field label="Input message">
              <Textarea
                aria-label="Prompt message"
                rows={3}
                disabled={!showInputMessage}
                value={prompt}
                placeholder="Shown when a cell in this range is selected"
                onChange={(event) => setPrompt(event.target.value)}
              />
            </Field>
          </div>
        )}

        {tab === 'errorAlert' && (
          <div className="sheet-dv-dialog-fields">
            <Checkbox
              aria-label="Show error alert after invalid data is entered"
              label="Show error alert after invalid data is entered"
              checked={showErrorMessage}
              onChange={(event) => setShowErrorMessage(event.target.checked)}
            />
            <Field label="Style">
              <Select
                controlSize="sm"
                aria-label="Error alert style"
                disabled={!showErrorMessage}
                value={errorStyle}
                onChange={(event) =>
                  setErrorStyle(event.target.value as SpreadsheetDataValidationErrorStyle)
                }
              >
                {ERROR_STYLE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Title">
              <Input
                controlSize="sm"
                aria-label="Error title"
                disabled={!showErrorMessage}
                value={errorTitle}
                placeholder="Invalid Value"
                onChange={(event) => setErrorTitle(event.target.value)}
              />
            </Field>
            <Field label="Error message">
              <Textarea
                aria-label="Error message"
                rows={3}
                disabled={!showErrorMessage}
                value={errorText}
                placeholder="Leave blank for an automatic message describing the rule"
                onChange={(event) => setErrorText(event.target.value)}
              />
            </Field>
          </div>
        )}

        {formError && (
          <div className="sheet-dv-dialog-error" role="alert">
            {formError}
          </div>
        )}
      </div>

      <div className="sheet-dv-dialog-footer">
        <Button variant="ghost" onClick={() => onClear(targetRanges)}>
          Clear All
        </Button>
        <div className="sheet-dv-dialog-footer-right">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={handleSave}>
            Save
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
