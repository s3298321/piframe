import { useEffect, useMemo, useState, type JSX } from 'react'
import {
  Badge,
  Button,
  Dialog,
  Field,
  IconButton,
  Input,
  Select
} from '@piframe/ui/react'
import type { SpreadsheetDefinedName, SpreadsheetWorkbookData } from '@shared/types'
import {
  evaluateWorkbookExpression,
  formatCellDisplay,
  formatCellRef,
  formatDefinedNameFormulaForSelection,
  isVisibleDefinedName,
  resolveDefinedNameTarget,
  validateDefinedName,
  type CellCoord,
  type CellRange,
  type DefineNameInput,
  type UpdateDefinedNamePatch,
  type UpdateDefinedNameTarget
} from '../../core/spreadsheet'
import { parseFormula } from '../../core/spreadsheet/formula-parser'
import { isArrayValue, isRefValue } from '../../core/spreadsheet/formula-types'

export interface NameManagerDialogProps {
  open: boolean
  workbook: SpreadsheetWorkbookData
  activeSheetIndex: number
  selection: CellRange
  activeCellAnchor: CellCoord
  onDefine: (input: DefineNameInput) => void
  onUpdate: (target: UpdateDefinedNameTarget, patch: UpdateDefinedNamePatch) => void
  onDelete: (name: string, localSheetId?: number) => void
  onJumpTo: (sheetIndex: number, range: CellRange) => void
  onClose: () => void
}

type EditorMode =
  | { kind: 'list' }
  | { kind: 'new' }
  | { kind: 'edit'; originalName: string; originalLocalSheetId?: number }

const WORKBOOK_SCOPE_VALUE = '__workbook__'

function formatDefinedNameValuePreview(
  wb: SpreadsheetWorkbookData,
  dn: SpreadsheetDefinedName,
  activeSheetIndex: number,
  anchor: CellCoord
): string {
  const evalSheetIdx =
    dn.localSheetId !== undefined && dn.localSheetId >= 0 && dn.localSheetId < wb.sheets.length
      ? dn.localSheetId
      : Math.max(0, Math.min(activeSheetIndex, Math.max(0, wb.sheets.length - 1)))
  const expr = dn.formula.trim().replace(/^=/, '').trim()
  if (!expr) return '(empty)'
  const res = evaluateWorkbookExpression(wb, evalSheetIdx, anchor.row, anchor.col, expr)
  if (res.errorCode) return res.errorCode
  const ev = res.evalValue
  if (ev && isRefValue(ev)) {
    const area = ev.areas[0]
    if (!area) return '(empty)'
    const targetSheet = wb.sheets[area.sheetIdx]
    if (!targetSheet) return '#REF!'
    const bounds = res.sheetBounds[area.sheetIdx] ?? { maxRow: 0, maxCol: 0 }
    const fromRow = area.fromRow ?? 0
    const toRow = Math.min(area.toRow ?? bounds.maxRow, bounds.maxRow)
    const fromCol = area.fromCol ?? 0
    const toCol = Math.min(area.toCol ?? bounds.maxCol, bounds.maxCol)
    if (
      ev.areas.length === 1 &&
      area.fromRow !== null &&
      area.toRow !== null &&
      area.fromCol !== null &&
      area.toCol !== null &&
      area.fromRow === area.toRow &&
      area.fromCol === area.toCol
    ) {
      const cell = targetSheet.cells[formatCellRef(area.fromRow, area.fromCol)]
      const disp = cell
        ? cell.display !== undefined
          ? cell.display
          : formatCellDisplay(cell.value, cell.style?.numFmt)
        : ''
      return disp === '' ? '(blank)' : disp
    }
    const items: string[] = []
    let more = false
    for (let r = fromRow; r <= toRow; r++) {
      for (let c = fromCol; c <= toCol; c++) {
        if (items.length >= 4) {
          more = true
          break
        }
        const cell = targetSheet.cells[formatCellRef(r, c)]
        const disp = cell
          ? cell.display !== undefined
            ? cell.display
            : formatCellDisplay(cell.value, cell.style?.numFmt)
          : ''
        items.push(disp === '' ? '""' : disp)
      }
      if (more) break
    }
    return `{${items.join(', ')}${more ? ', …' : ''}}`
  }
  if (ev && isArrayValue(ev)) {
    const items: string[] = []
    let more = false
    for (const row of ev.rows) {
      for (const cell of row) {
        if (items.length >= 4) {
          more = true
          break
        }
        items.push(cell === null ? '""' : typeof cell === 'object' ? cell.code : String(cell))
      }
      if (more) break
    }
    return `{${items.join(', ')}${more ? ', …' : ''}}`
  }
  const disp = formatCellDisplay(res.scalar)
  return disp === '' ? '(blank)' : disp
}

export function NameManagerDialog({
  open,
  workbook,
  activeSheetIndex,
  selection,
  activeCellAnchor,
  onDefine,
  onUpdate,
  onDelete,
  onJumpTo,
  onClose
}: NameManagerDialogProps): JSX.Element | null {
  const [mode, setMode] = useState<EditorMode>({ kind: 'list' })
  const [filterText, setFilterText] = useState('')
  const [draftName, setDraftName] = useState('')
  const [draftScope, setDraftScope] = useState<string>(WORKBOOK_SCOPE_VALUE)
  const [draftFormula, setDraftFormula] = useState('')
  const [draftComment, setDraftComment] = useState('')
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    if (open) {
      setMode({ kind: 'list' })
      setFilterText('')
      setFormError(null)
    }
  }, [open])

  const visibleNames = useMemo(() => {
    const raw = (workbook.definedNames ?? []).filter(isVisibleDefinedName)
    return raw.slice().sort((a, b) => {
      const cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase())
      if (cmp !== 0) return cmp
      return (a.localSheetId ?? -1) - (b.localSheetId ?? -1)
    })
  }, [workbook.definedNames])

  const filteredNames = useMemo(() => {
    const q = filterText.trim().toLowerCase()
    if (!q) return visibleNames
    return visibleNames.filter((dn) => {
      const scopeLabel =
        dn.localSheetId !== undefined ? (workbook.sheets[dn.localSheetId]?.name ?? '') : 'workbook'
      return (
        dn.name.toLowerCase().includes(q) ||
        dn.formula.toLowerCase().includes(q) ||
        scopeLabel.toLowerCase().includes(q) ||
        (dn.comment?.toLowerCase().includes(q) ?? false)
      )
    })
  }, [visibleNames, filterText, workbook.sheets])

  const openNewForm = (): void => {
    const activeSheet = workbook.sheets[activeSheetIndex] ?? workbook.sheets[0]
    const defaultRef = activeSheet
      ? `=${formatDefinedNameFormulaForSelection(activeSheet.name, selection)}`
      : ''
    setDraftName('')
    setDraftScope(WORKBOOK_SCOPE_VALUE)
    setDraftFormula(defaultRef)
    setDraftComment('')
    setFormError(null)
    setMode({ kind: 'new' })
  }

  const openEditForm = (dn: SpreadsheetDefinedName): void => {
    setDraftName(dn.name)
    setDraftScope(dn.localSheetId !== undefined ? String(dn.localSheetId) : WORKBOOK_SCOPE_VALUE)
    setDraftFormula(`=${dn.formula}`)
    setDraftComment(dn.comment ?? '')
    setFormError(null)
    setMode({
      kind: 'edit',
      originalName: dn.name,
      originalLocalSheetId: dn.localSheetId
    })
  }

  const handleSave = (): void => {
    const trimmedName = draftName.trim()
    const nameCheck = validateDefinedName(trimmedName)
    if (!nameCheck.valid) {
      setFormError(nameCheck.error)
      return
    }
    const strippedFormula = draftFormula.trim().replace(/^=/, '').trim()
    if (!strippedFormula) {
      setFormError('Refers to formula cannot be empty.')
      return
    }
    try {
      parseFormula(strippedFormula)
    } catch {
      setFormError('Invalid formula syntax.')
      return
    }

    const nextLocalSheetId =
      draftScope === WORKBOOK_SCOPE_VALUE ? undefined : Number.parseInt(draftScope, 10)
    const lower = trimmedName.toLowerCase()

    const duplicate = (workbook.definedNames ?? []).some((dn) => {
      if (
        mode.kind === 'edit' &&
        dn.name.toLowerCase() === mode.originalName.toLowerCase() &&
        dn.localSheetId === mode.originalLocalSheetId
      ) {
        return false
      }
      return dn.name.toLowerCase() === lower && dn.localSheetId === nextLocalSheetId
    })
    if (duplicate) {
      setFormError(`Name "${trimmedName}" already exists in this scope.`)
      return
    }

    try {
      if (mode.kind === 'new') {
        onDefine({
          name: trimmedName,
          formula: strippedFormula,
          ...(nextLocalSheetId !== undefined ? { localSheetId: nextLocalSheetId } : {}),
          ...(draftComment.trim() ? { comment: draftComment.trim() } : {})
        })
      } else if (mode.kind === 'edit') {
        onUpdate(
          { name: mode.originalName, localSheetId: mode.originalLocalSheetId },
          {
            name: trimmedName,
            formula: strippedFormula,
            localSheetId: nextLocalSheetId === undefined ? null : nextLocalSheetId,
            comment: draftComment.trim() ? draftComment.trim() : null
          }
        )
      }
      setFormError(null)
      setMode({ kind: 'list' })
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : String(err))
    }
  }

  if (!open) return null

  return (
    <Dialog
      open={open}
      onClose={onClose}
      ariaLabel="Name Manager"
      className="sheet-name-manager"
    >
      <div className="sheet-dv-dialog-header">
        <h3 className="pf-dialog-title sheet-dv-dialog-title">
          {mode.kind === 'new'
            ? 'New Defined Name'
            : mode.kind === 'edit'
              ? `Edit Name — ${mode.originalName}`
              : 'Name Manager'}
        </h3>
        <Badge tone="neutral">
          {visibleNames.length} name{visibleNames.length === 1 ? '' : 's'}
        </Badge>
      </div>
      {mode.kind === 'list' ? (
        <div className="sheet-name-manager-body">
          <div className="sheet-name-manager-toolbar">
            <Input
              controlSize="sm"
              aria-label="Filter defined names"
              placeholder="Filter names…"
              value={filterText}
              onChange={(event) => setFilterText(event.target.value)}
            />
            <Button variant="primary" size="sm" icon="plus" onClick={openNewForm}>
              New…
            </Button>
          </div>

          {filteredNames.length === 0 ? (
            <div className="sheet-name-manager-empty">
              {visibleNames.length === 0
                ? 'No defined names yet. Click New… or type a name in the Name Box.'
                : 'No defined names match your filter.'}
            </div>
          ) : (
            <div className="sheet-name-manager-list" role="table" aria-label="Defined names">
              <div className="sheet-name-manager-header-row" role="row">
                <span role="columnheader">Name</span>
                <span role="columnheader">Value</span>
                <span role="columnheader">Refers To</span>
                <span role="columnheader">Scope</span>
                <span role="columnheader" aria-label="Actions" />
              </div>
              {filteredNames.map((dn) => {
                const scopeLabel =
                  dn.localSheetId !== undefined
                    ? (workbook.sheets[dn.localSheetId]?.name ?? `Sheet ${dn.localSheetId + 1}`)
                    : 'Workbook'
                const preview = formatDefinedNameValuePreview(
                  workbook,
                  dn,
                  activeSheetIndex,
                  activeCellAnchor
                )
                const navTarget = resolveDefinedNameTarget(
                  workbook,
                  dn,
                  activeSheetIndex,
                  activeCellAnchor
                )
                return (
                  <div
                    key={`${dn.localSheetId ?? 'wb'}:${dn.name.toLowerCase()}`}
                    className="sheet-name-manager-row"
                    role="row"
                  >
                    <div className="sheet-name-manager-cell-name" role="cell">
                      <span className="sheet-name-manager-name-text" title={dn.name}>
                        {dn.name}
                      </span>
                      {dn.comment && (
                        <span className="sheet-name-manager-comment" title={dn.comment}>
                          {dn.comment}
                        </span>
                      )}
                    </div>
                    <span className="sheet-name-manager-cell-val" role="cell" title={preview}>
                      {preview}
                    </span>
                    <span
                      className="sheet-name-manager-cell-formula"
                      role="cell"
                      title={`=${dn.formula}`}
                    >
                      ={dn.formula}
                    </span>
                    <span className="sheet-name-manager-cell-scope" role="cell">
                      <Badge>{scopeLabel}</Badge>
                    </span>
                    <div className="sheet-name-manager-row-actions" role="cell">
                      {navTarget && (
                        <IconButton
                          icon="right"
                          size="sm"
                          aria-label={`Go to ${dn.name}`}
                          tooltip={`Go to ${dn.name}`}
                          onClick={() => {
                            onJumpTo(navTarget.sheetIndex, navTarget.range)
                            onClose()
                          }}
                        />
                      )}
                      <IconButton
                        icon="edit"
                        size="sm"
                        aria-label={`Edit ${dn.name}`}
                        tooltip={`Edit ${dn.name}`}
                        onClick={() => openEditForm(dn)}
                      />
                      <IconButton
                        icon="trash"
                        size="sm"
                        aria-label={`Delete ${dn.name}`}
                        tooltip={`Delete ${dn.name}`}
                        onClick={() => onDelete(dn.name, dn.localSheetId)}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="sheet-name-manager-form">
          {formError && (
            <div className="sheet-name-manager-error" role="alert">
              {formError}
            </div>
          )}
          <div className="sheet-name-manager-form-row">
            <Field label="Name" htmlFor="piframe-dn-name">
              <Input
                id="piframe-dn-name"
                controlSize="sm"
                mono
                aria-label="Defined name"
                placeholder="e.g. TaxRate or SalesData"
                value={draftName}
                onChange={(event) => {
                  setDraftName(event.target.value)
                  if (formError) setFormError(null)
                }}
              />
            </Field>
            <Field label="Scope" htmlFor="piframe-dn-scope">
              <Select
                id="piframe-dn-scope"
                controlSize="sm"
                aria-label="Scope"
                value={draftScope}
                onChange={(event) => {
                  setDraftScope(event.target.value)
                  if (formError) setFormError(null)
                }}
              >
                <option value={WORKBOOK_SCOPE_VALUE}>Workbook</option>
                {workbook.sheets.map((s, idx) => (
                  <option key={s.name} value={String(idx)}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Refers to" htmlFor="piframe-dn-formula">
            <Input
              id="piframe-dn-formula"
              controlSize="sm"
              mono
              aria-label="Refers to"
              placeholder="=Sheet1!$A$1:$C$10 or =0.085"
              value={draftFormula}
              onChange={(event) => {
                setDraftFormula(event.target.value)
                if (formError) setFormError(null)
              }}
            />
          </Field>
          <Field label="Comment (optional)" htmlFor="piframe-dn-comment">
            <Input
              id="piframe-dn-comment"
              controlSize="sm"
              aria-label="Comment"
              placeholder="Optional description"
              value={draftComment}
              onChange={(event) => setDraftComment(event.target.value)}
            />
          </Field>
        </div>
      )}
      <div className="sheet-name-manager-footer">
        {mode.kind === 'list' ? (
          <>
            <span className="sheet-name-manager-count">
              {visibleNames.length} defined name{visibleNames.length === 1 ? '' : 's'}
            </span>
            <Button variant="secondary" size="sm" onClick={onClose}>
              Close
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setFormError(null)
                setMode({ kind: 'list' })
              }}
            >
              Cancel
            </Button>
            <Button variant="primary" size="sm" onClick={handleSave}>
              Save
            </Button>
          </>
        )}
      </div>
    </Dialog>
  )
}
