import { useMemo, type JSX } from 'react'
import { Badge, IconButton } from '@piframe/ui/react'
import { renderMarkdown } from '../core/markdown'
import type { NotebookCell as NotebookCellModel, NotebookCellType, ThemeState } from '../shared/types'
import { CellCodeEditor, type CellTextSelection } from './CellCodeEditor'
import { CellOutputView } from './CellOutputView'

function formatExecutionCount(count: number | null, running: boolean, queued: boolean): string {
  if (running) return '[*]'
  if (queued) return '[•]'
  return count !== null ? `[${count}]` : '[ ]'
}

export interface NotebookCellProps {
  cell: NotebookCellModel
  index: number
  totalCells: number
  active: boolean
  running: boolean
  queued: boolean
  canRunPython: boolean
  editingMarkdown: boolean
  autoFocusEditor: boolean
  themeState: ThemeState
  textScale: number
  onSelect: () => void
  onSourceChange: (nextSource: string) => void
  onRun: () => void
  onRunAdvance: () => void
  onStop: () => void
  onSave: () => void
  onStartEditMarkdown: () => void
  onFinishEditMarkdown: (advance?: boolean) => void
  onMoveUp: () => void
  onMoveDown: () => void
  onInsertBelow: (cellType: NotebookCellType) => void
  onClearOutput: () => void
  onDelete: () => void
  onTextSelection: (selection: CellTextSelection | null) => void
}

export function NotebookCell({
  cell,
  index,
  totalCells,
  active,
  running,
  queued,
  canRunPython,
  editingMarkdown,
  autoFocusEditor,
  themeState,
  textScale,
  onSelect,
  onSourceChange,
  onRun,
  onRunAdvance,
  onStop,
  onSave,
  onStartEditMarkdown,
  onFinishEditMarkdown,
  onMoveUp,
  onMoveDown,
  onInsertBelow,
  onClearOutput,
  onDelete,
  onTextSelection
}: NotebookCellProps): JSX.Element {
  const isCode = cell.cell_type === 'code'
  const isMarkdown = cell.cell_type === 'markdown'
  const isRaw = cell.cell_type === 'raw'

  const renderedMarkdown = useMemo(
    () => (isMarkdown && !editingMarkdown ? renderMarkdown(cell.source) : ''),
    [isMarkdown, editingMarkdown, cell.source]
  )

  const cellClasses = [
    'nb-cell',
    `cell-${cell.cell_type}`,
    active ? 'active' : '',
    running ? 'running' : '',
    isMarkdown && editingMarkdown ? 'editing' : ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <section
      className={cellClasses}
      data-cell-id={cell.id}
      data-cell-type={cell.cell_type}
      onClick={onSelect}
    >
      <div className="nb-cell-header">
        <div className="nb-cell-header-start">
          {isCode ? (
            <>
              {running ? (
                <IconButton
                  icon="stopFilled"
                  iconSize={12}
                  variant="danger"
                  size="sm"
                  className="nb-cell-run-btn running"
                  aria-label="Interrupt cell"
                  tooltip="Interrupt execution"
                  onClick={(event) => {
                    event.stopPropagation()
                    onStop()
                  }}
                />
              ) : (
                <IconButton
                  icon="playFilled"
                  iconSize={12}
                  variant="secondary"
                  size="sm"
                  className="nb-cell-run-btn"
                  aria-label="Run cell"
                  tooltip={
                    canRunPython ? 'Run cell (Shift+Enter)' : 'Select a Python environment first'
                  }
                  disabled={!canRunPython}
                  onClick={(event) => {
                    event.stopPropagation()
                    onRun()
                  }}
                />
              )}
              <span className="nb-cell-count" data-testid="cell-execution-count">
                {formatExecutionCount(cell.execution_count, running, queued)}
              </span>
              <Badge variant="tag" mono className="nb-cell-type-badge">
                py
              </Badge>
            </>
          ) : isMarkdown ? (
            editingMarkdown && (
              <>
                <IconButton
                  icon="playFilled"
                  iconSize={12}
                  variant="secondary"
                  size="sm"
                  className="nb-cell-run-btn"
                  aria-label="Render markdown"
                  tooltip="Render markdown (Shift+Enter)"
                  onClick={(event) => {
                    event.stopPropagation()
                    onFinishEditMarkdown(false)
                  }}
                />
                <Badge variant="tag" mono className="nb-cell-type-badge">
                  md
                </Badge>
              </>
            )
          ) : (
            <Badge variant="tag" mono className="nb-cell-type-badge">
              raw
            </Badge>
          )}
        </div>

        <div className="nb-cell-actions" onClick={(event) => event.stopPropagation()}>
          {isMarkdown && !editingMarkdown && (
            <IconButton
              icon="edit"
              size="sm"
              aria-label="Edit markdown"
              tooltip="Edit markdown"
              onClick={onStartEditMarkdown}
            />
          )}
          <IconButton
            icon="chevronUp"
            size="sm"
            aria-label="Move cell up"
            tooltip="Move cell up"
            disabled={index === 0}
            onClick={onMoveUp}
          />
          <IconButton
            icon="chevronDown"
            size="sm"
            aria-label="Move cell down"
            tooltip="Move cell down"
            disabled={index === totalCells - 1}
            onClick={onMoveDown}
          />
          <IconButton
            icon="fileCode"
            size="sm"
            aria-label="Insert code cell below"
            tooltip="Insert code cell below"
            onClick={() => onInsertBelow('code')}
          />
          <IconButton
            icon="fileText"
            size="sm"
            aria-label="Insert markdown cell below"
            tooltip="Insert markdown cell below"
            onClick={() => onInsertBelow('markdown')}
          />
          {isCode && cell.outputs.length > 0 && (
            <IconButton
              icon="eraser"
              size="sm"
              aria-label="Clear cell output"
              tooltip="Clear cell output"
              disabled={running}
              onClick={onClearOutput}
            />
          )}
          <IconButton
            icon="trash"
            variant="danger"
            size="sm"
            aria-label="Delete cell"
            tooltip="Delete cell"
            disabled={running}
            onClick={onDelete}
          />
        </div>
      </div>

      {isCode && (
        <>
          <div className="nb-cell-editor-wrap">
            <CellCodeEditor
              cellId={cell.id}
              language="python"
              value={cell.source}
              themeState={themeState}
              textScale={textScale}
              autoFocus={autoFocusEditor}
              placeholderText="# Write Python code…"
              ariaLabel={`Python code cell ${index + 1}`}
              onChange={onSourceChange}
              onRun={onRun}
              onRunAdvance={onRunAdvance}
              onSave={onSave}
              onFocus={onSelect}
              onTextSelection={onTextSelection}
            />
          </div>
          <CellOutputView outputs={cell.outputs} />
        </>
      )}

      {isMarkdown &&
        (editingMarkdown ? (
          <div className="nb-cell-editor-wrap">
            <CellCodeEditor
              cellId={cell.id}
              language="markdown"
              value={cell.source}
              themeState={themeState}
              textScale={textScale}
              autoFocus
              placeholderText="Write Markdown or LaTeX ($...$)…"
              ariaLabel={`Markdown cell ${index + 1}`}
              onChange={onSourceChange}
              onRun={() => onFinishEditMarkdown(false)}
              onRunAdvance={() => onFinishEditMarkdown(true)}
              onSave={onSave}
              onEscape={() => onFinishEditMarkdown(false)}
              onFocus={onSelect}
              onTextSelection={onTextSelection}
            />
          </div>
        ) : (
          <div
            className="nb-markdown-preview prose"
            data-testid="markdown-preview"
            onDoubleClick={(event) => {
              event.stopPropagation()
              onStartEditMarkdown()
            }}
          >
            {cell.source.trim().length > 0 ? (
              <div dangerouslySetInnerHTML={{ __html: renderedMarkdown }} />
            ) : (
              <span className="nb-markdown-empty">
                Empty Markdown cell — double-click to edit
              </span>
            )}
          </div>
        ))}

      {isRaw && (
        <div className="nb-cell-editor-wrap">
          <CellCodeEditor
            cellId={cell.id}
            language="raw"
            value={cell.source}
            themeState={themeState}
            textScale={textScale}
            autoFocus={autoFocusEditor}
            placeholderText="Raw cell text…"
            ariaLabel={`Raw cell ${index + 1}`}
            onChange={onSourceChange}
            onRun={() => undefined}
            onRunAdvance={() => undefined}
            onSave={onSave}
            onFocus={onSelect}
            onTextSelection={onTextSelection}
          />
        </div>
      )}
    </section>
  )
}
