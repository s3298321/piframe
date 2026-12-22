import { useMemo, type JSX } from 'react'
import { renderMarkdown } from '../core/markdown'
import type { NotebookCell as NotebookCellModel, NotebookCellType, ThemeState } from '../shared/types'
import { CellCodeEditor, type CellTextSelection } from './CellCodeEditor'
import { CellOutputView } from './CellOutputView'
import { Icon } from './icons'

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
                <button
                  type="button"
                  className="nb-cell-run-btn running"
                  aria-label="Interrupt cell"
                  title="Interrupt execution"
                  onClick={(event) => {
                    event.stopPropagation()
                    onStop()
                  }}
                >
                  <Icon name="stop" />
                </button>
              ) : (
                <button
                  type="button"
                  className="nb-cell-run-btn"
                  aria-label="Run cell"
                  title={
                    canRunPython ? 'Run cell (Shift+Enter)' : 'Select a Python environment first'
                  }
                  disabled={!canRunPython}
                  onClick={(event) => {
                    event.stopPropagation()
                    onRun()
                  }}
                >
                  <Icon name="play" />
                </button>
              )}
              <span className="nb-cell-count" data-testid="cell-execution-count">
                {formatExecutionCount(cell.execution_count, running, queued)}
              </span>
              <span className="nb-cell-type-badge">py</span>
            </>
          ) : isMarkdown ? (
            editingMarkdown && (
              <>
                <button
                  type="button"
                  className="nb-cell-run-btn"
                  aria-label="Render markdown"
                  title="Render markdown (Shift+Enter)"
                  onClick={(event) => {
                    event.stopPropagation()
                    onFinishEditMarkdown(false)
                  }}
                >
                  <Icon name="play" />
                </button>
                <span className="nb-cell-type-badge">md</span>
              </>
            )
          ) : (
            <span className="nb-cell-type-badge">raw</span>
          )}
        </div>

        <div className="nb-cell-actions" onClick={(event) => event.stopPropagation()}>
          {isMarkdown && !editingMarkdown && (
            <button
              type="button"
              className="nb-cell-icon-btn"
              aria-label="Edit markdown"
              title="Edit markdown"
              onClick={onStartEditMarkdown}
            >
              <Icon name="edit" />
            </button>
          )}
          <button
            type="button"
            className="nb-cell-icon-btn"
            aria-label="Move cell up"
            title="Move cell up"
            disabled={index === 0}
            onClick={onMoveUp}
          >
            <Icon name="up" />
          </button>
          <button
            type="button"
            className="nb-cell-icon-btn"
            aria-label="Move cell down"
            title="Move cell down"
            disabled={index === totalCells - 1}
            onClick={onMoveDown}
          >
            <Icon name="down" />
          </button>
          <button
            type="button"
            className="nb-cell-icon-btn"
            aria-label="Insert code cell below"
            title="Insert code cell below"
            onClick={() => onInsertBelow('code')}
          >
            <Icon name="fileCode" />
          </button>
          <button
            type="button"
            className="nb-cell-icon-btn"
            aria-label="Insert markdown cell below"
            title="Insert markdown cell below"
            onClick={() => onInsertBelow('markdown')}
          >
            <Icon name="fileText" />
          </button>
          {isCode && cell.outputs.length > 0 && (
            <button
              type="button"
              className="nb-cell-icon-btn"
              aria-label="Clear cell output"
              title="Clear cell output"
              disabled={running}
              onClick={onClearOutput}
            >
              <Icon name="eraser" />
            </button>
          )}
          <button
            type="button"
            className="nb-cell-icon-btn danger"
            aria-label="Delete cell"
            title="Delete cell"
            disabled={running}
            onClick={onDelete}
          >
            <Icon name="trash" />
          </button>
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
