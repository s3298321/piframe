/**
 * Self-contained piframe fileHandler bundle for Excel spreadsheets (`.xlsx`, `.xls`).
 * Exports `default function mount(container, ctx)` and returns a cleanup function.
 */

import { createRoot, type Root } from 'react-dom/client'
import { createStyleManager } from '@piframe/ui/core'
import { LoadingState } from '@piframe/ui/react'
import type { FileHandlerContext } from '@shared/types'
import { OfficeFileShell } from './components/OfficeFileShell'
import shellCss from './components/shell.css?inline'
import { SpreadsheetEditor } from './components/SpreadsheetEditor'
import spreadsheetEditorCss from './components/spreadsheet-editor.css?inline'

const STYLE_ID = 'piframe-office-spreadsheet-styles'
const spreadsheetStyles = createStyleManager(STYLE_ID, `${shellCss}\n${spreadsheetEditorCss}`)

export function mount(container: HTMLElement, ctx: FileHandlerContext): () => void {
  const removeStyles = spreadsheetStyles.acquire()

  const host = document.createElement('div')
  host.style.display = 'flex'
  host.style.flexDirection = 'column'
  host.style.flex = '1'
  host.style.width = '100%'
  host.style.height = '100%'
  host.style.minWidth = '0'
  host.style.minHeight = '0'
  container.appendChild(host)

  const root: Root = createRoot(host)
  root.render(
    <OfficeFileShell
      mode="spreadsheet"
      ctx={ctx}
      renderEditor={({
        file,
        reloadVersion,
        onSpreadsheetChange,
        onSpreadsheetBaseline,
        onSaveNow,
        onAskAbout,
        onConvertToModern,
        onSaveAsCopy,
        onError
      }) => {
        if (file.kind !== 'spreadsheet') {
          return <LoadingState label="Unsupported spreadsheet format." />
        }
        return (
          <SpreadsheetEditor
            file={file}
            projectPath={ctx.projectPath}
            rpc={ctx.rpc}
            reloadVersion={reloadVersion}
            onChange={onSpreadsheetChange}
            onBaselineReady={onSpreadsheetBaseline}
            onSaveNow={onSaveNow}
            onAskAbout={onAskAbout}
            onConvertToModern={onConvertToModern}
            onSaveAsCopy={onSaveAsCopy}
            onError={onError}
          />
        )
      }}
    />
  )

  return () => {
    root.unmount()
    host.remove()
    removeStyles()
  }
}

export default mount
