import { useEffect, useState, type JSX } from 'react'
import { Badge, Button, Checkbox, Dialog, Field, Input } from '@piframe/ui/react'
import type { SpreadsheetTable, SpreadsheetWorkbookData } from '@shared/types'
import {
  TABLE_STYLE_PRESETS,
  formatRangeRef,
  generateDefaultTableName,
  parseRangeRef,
  validateTableName,
  type CellRange,
  type CreateTableInput,
  type UpdateTablePatch
} from '../../core/spreadsheet'

export interface TableDialogProps {
  open: boolean
  mode: 'create' | 'edit'
  workbook: SpreadsheetWorkbookData
  activeSheetIndex: number
  initialRange: CellRange
  table: SpreadsheetTable | null
  onCreate: (input: CreateTableInput) => void
  onUpdate: (tableId: number, patch: UpdateTablePatch) => void
  onConvertToRange: (tableId: number) => void
  onDelete: (tableId: number, clearCells: boolean) => void
  onClose: () => void
}

function rangesOverlap(a: CellRange, b: CellRange): boolean {
  return (
    a.startRow <= b.endRow &&
    a.endRow >= b.startRow &&
    a.startCol <= b.endCol &&
    a.endCol >= b.startCol
  )
}

export function TableDialog({
  open,
  mode,
  workbook,
  activeSheetIndex,
  initialRange,
  table,
  onCreate,
  onUpdate,
  onConvertToRange,
  onDelete,
  onClose
}: TableDialogProps): JSX.Element | null {
  const [draftName, setDraftName] = useState('')
  const [draftRange, setDraftRange] = useState('')
  const [draftHasHeaders, setDraftHasHeaders] = useState(true)
  const [draftHeaderRow, setDraftHeaderRow] = useState(true)
  const [draftTotalsRow, setDraftTotalsRow] = useState(false)
  const [draftRowStripes, setDraftRowStripes] = useState(true)
  const [draftColStripes, setDraftColStripes] = useState(false)
  const [draftFirstCol, setDraftFirstCol] = useState(false)
  const [draftLastCol, setDraftLastCol] = useState(false)
  const [draftFilterBtn, setDraftFilterBtn] = useState(true)
  const [draftStyleName, setDraftStyleName] = useState('TableStyleMedium2')
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setFormError(null)
    if (mode === 'edit' && table) {
      setDraftName(table.displayName)
      setDraftRange(formatRangeRef(table.range))
      setDraftHasHeaders(true)
      setDraftHeaderRow(table.headerRowCount > 0)
      setDraftTotalsRow(table.totalsRowCount > 0)
      setDraftRowStripes(table.style?.showRowStripes ?? true)
      setDraftColStripes(table.style?.showColumnStripes ?? false)
      setDraftFirstCol(table.style?.showFirstColumn ?? false)
      setDraftLastCol(table.style?.showLastColumn ?? false)
      setDraftFilterBtn(table.showFilterButton !== false && table.headerRowCount > 0)
      setDraftStyleName(table.style?.name || 'TableStyleMedium2')
    } else {
      setDraftName(generateDefaultTableName(workbook))
      setDraftRange(formatRangeRef(initialRange))
      setDraftHasHeaders(true)
      setDraftHeaderRow(true)
      setDraftTotalsRow(false)
      setDraftRowStripes(true)
      setDraftColStripes(false)
      setDraftFirstCol(false)
      setDraftLastCol(false)
      setDraftFilterBtn(true)
      setDraftStyleName('TableStyleMedium2')
    }
  }, [open, mode, table, workbook, initialRange])

  if (!open) return null

  const activeSheet = workbook.sheets[activeSheetIndex]
  const isEdit = mode === 'edit' && table !== null

  const handleSubmit = (): void => {
    const trimmedName = draftName.trim()
    const nameCheck = validateTableName(workbook, trimmedName, isEdit ? table.id : undefined)
    if (!nameCheck.valid) {
      setFormError(nameCheck.error ?? 'Invalid table name.')
      return
    }
    const parsedRange = parseRangeRef(draftRange.trim())
    if (!parsedRange) {
      setFormError('Enter a valid A1 cell range (e.g. A1:D10).')
      return
    }
    for (const existing of activeSheet?.tables ?? []) {
      if (isEdit && existing.id === table.id) continue
      if (rangesOverlap(existing.range, parsedRange)) {
        setFormError(`Range overlaps with existing table "${existing.displayName}".`)
        return
      }
    }

    try {
      if (isEdit) {
        const rangeChanged =
          parsedRange.startRow !== table.range.startRow ||
          parsedRange.startCol !== table.range.startCol ||
          parsedRange.endRow !== table.range.endRow ||
          parsedRange.endCol !== table.range.endCol
        onUpdate(table.id, {
          name: trimmedName,
          ...(rangeChanged ? { range: parsedRange } : {}),
          headerRowCount: draftHeaderRow ? 1 : 0,
          totalsRowCount: draftTotalsRow ? 1 : 0,
          showFilterButton: draftHeaderRow ? draftFilterBtn : false,
          style: {
            name: draftStyleName,
            showRowStripes: draftRowStripes,
            showColumnStripes: draftColStripes,
            showFirstColumn: draftFirstCol,
            showLastColumn: draftLastCol
          }
        })
      } else {
        onCreate({
          name: trimmedName,
          range: parsedRange,
          hasHeaders: draftHasHeaders,
          headerRowCount: 1,
          totalsRow: draftTotalsRow,
          showFilterButton: true,
          style: {
            name: draftStyleName,
            showRowStripes: draftRowStripes,
            showColumnStripes: draftColStripes,
            showFirstColumn: draftFirstCol,
            showLastColumn: draftLastCol
          }
        })
      }
      setFormError(null)
      onClose()
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      ariaLabel={isEdit ? 'Table Options' : 'Create Table'}
      className="sheet-table-dialog"
    >
      <div className="sheet-dv-dialog-header">
        <h3 className="pf-dialog-title sheet-dv-dialog-title">
          {isEdit ? 'Table Options' : 'Create Table'}
        </h3>
        {isEdit && <Badge tone="neutral">{formatRangeRef(table.range)}</Badge>}
      </div>

      <div className="sheet-table-dialog-body">
        {formError && (
          <div className="sheet-name-manager-error" role="alert">
            {formError}
          </div>
        )}

        <div className="sheet-table-dialog-row">
          <Field label="Table Name" htmlFor="piframe-table-name">
            <Input
              id="piframe-table-name"
              controlSize="sm"
              mono
              aria-label="Table name"
              value={draftName}
              onChange={(event) => {
                setDraftName(event.target.value)
                if (formError) setFormError(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  handleSubmit()
                }
              }}
            />
          </Field>
          <Field label="Data Range" htmlFor="piframe-table-range">
            <Input
              id="piframe-table-range"
              controlSize="sm"
              mono
              aria-label="Table range"
              value={draftRange}
              onChange={(event) => {
                setDraftRange(event.target.value)
                if (formError) setFormError(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  handleSubmit()
                }
              }}
            />
          </Field>
        </div>

        {!isEdit ? (
          <div className="sheet-table-dialog-checks">
            <Checkbox
              checked={draftHasHeaders}
              onChange={(event) => setDraftHasHeaders(event.target.checked)}
              label="My table has headers"
            />
            <Checkbox
              checked={draftTotalsRow}
              onChange={(event) => setDraftTotalsRow(event.target.checked)}
              label="Total Row"
            />
          </div>
        ) : (
          <div className="sheet-table-dialog-checks grid">
            <Checkbox
              checked={draftHeaderRow}
              onChange={(event) => {
                const next = event.target.checked
                setDraftHeaderRow(next)
                if (!next) setDraftFilterBtn(false)
              }}
              label="Header Row"
            />
            <Checkbox
              checked={draftTotalsRow}
              onChange={(event) => setDraftTotalsRow(event.target.checked)}
              label="Total Row"
            />
            <Checkbox
              checked={draftRowStripes}
              onChange={(event) => setDraftRowStripes(event.target.checked)}
              label="Banded Rows"
            />
            <Checkbox
              checked={draftColStripes}
              onChange={(event) => setDraftColStripes(event.target.checked)}
              label="Banded Columns"
            />
            <Checkbox
              checked={draftFirstCol}
              onChange={(event) => setDraftFirstCol(event.target.checked)}
              label="First Column"
            />
            <Checkbox
              checked={draftLastCol}
              onChange={(event) => setDraftLastCol(event.target.checked)}
              label="Last Column"
            />
            <Checkbox
              checked={draftFilterBtn}
              disabled={!draftHeaderRow}
              onChange={(event) => setDraftFilterBtn(event.target.checked)}
              label="Filter Button"
            />
          </div>
        )}

        <div className="sheet-table-style-section">
          <div className="sheet-table-style-label">Table Style</div>
          <div className="sheet-table-style-grid" role="group" aria-label="Table style presets">
            {TABLE_STYLE_PRESETS.map((preset) => {
              const selected = draftStyleName === preset.name
              return (
                <button
                  key={preset.name}
                  type="button"
                  className={`sheet-table-style-swatch${selected ? ' selected' : ''}`}
                  aria-label={preset.label}
                  aria-pressed={selected}
                  title={preset.label}
                  onClick={() => setDraftStyleName(preset.name)}
                >
                  <span
                    className="sheet-table-swatch-hdr"
                    style={{
                      backgroundColor: preset.swatchHeader
                    }}
                  />
                  <span
                    className="sheet-table-swatch-stripe"
                    style={{ backgroundColor: preset.swatchStripe }}
                  />
                  <span className="sheet-table-swatch-row" />
                </button>
              )
            })}
          </div>
        </div>
      </div>

      <div className="sheet-table-dialog-footer">
        <div className="sheet-table-dialog-footer-left">
          {isEdit && (
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  onConvertToRange(table.id)
                  onClose()
                }}
              >
                Convert to Range
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={() => {
                  onDelete(table.id, false)
                  onClose()
                }}
              >
                Delete Table
              </Button>
            </>
          )}
        </div>
        <div className="sheet-table-dialog-footer-right">
          <Button variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" size="sm" onClick={handleSubmit}>
            {isEdit ? 'Save' : 'Create Table'}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
