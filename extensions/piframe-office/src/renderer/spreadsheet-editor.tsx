/**
 * Self-contained piframe fileHandler bundle for Excel spreadsheets (`.xlsx`, `.xls`).
 * Exports `default function mount(container, ctx)` and returns a cleanup function.
 */

import { createRoot, type Root } from 'react-dom/client'
import type { FileHandlerContext } from '@shared/types'
import { OfficeFileShell } from './components/OfficeFileShell'
import shellCss from './components/shell.css?inline'
import { SpreadsheetEditor } from './components/SpreadsheetEditor'
import spreadsheetEditorCss from './components/spreadsheet-editor.css?inline'
import { injectStyles } from './components/style-injector'

const STYLE_ID = 'piframe-office-spreadsheet-styles'

export function mount(container: HTMLElement, ctx: FileHandlerContext): () => void {
  const removeStyles = injectStyles(STYLE_ID, `${shellCss}\n${spreadsheetEditorCss}`)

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
        onSaveNow,
        onAskAbout,
        onConvertToModern,
        onSaveAsCopy,
        onError
      }) => {
        if (file.kind !== 'spreadsheet') {
          return <div className="po-loading">Unsupported spreadsheet format.</div>
        }
        return (
          <SpreadsheetEditor
            file={file}
            reloadVersion={reloadVersion}
            onChange={onSpreadsheetChange}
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
