/**
 * Self-contained piframe fileHandler bundle for Word documents (`.docx`, `.doc`).
 * Exports `default function mount(container, ctx)` and returns a cleanup function.
 */

import { createRoot, type Root } from 'react-dom/client'
import { createStyleManager } from '@piframe/ui/core'
import { LoadingState } from '@piframe/ui/react'
import type { FileHandlerContext } from '@shared/types'
import { OfficeFileShell } from './components/OfficeFileShell'
import shellCss from './components/shell.css?inline'
import { WordEditor } from './components/WordEditor'
import wordEditorCss from './components/word-editor.css?inline'

const STYLE_ID = 'piframe-office-word-styles'
const wordStyles = createStyleManager(STYLE_ID, `${shellCss}\n${wordEditorCss}`)

export function mount(container: HTMLElement, ctx: FileHandlerContext): () => void {
  const removeStyles = wordStyles.acquire()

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
      mode="word"
      ctx={ctx}
      renderEditor={({
        file,
        reloadVersion,
        textLayout,
        onDocumentChange,
        onSaveNow,
        onOffer,
        onConvertToModern,
        onSaveAsCopy,
        onError
      }) => {
        if (file.kind !== 'document') {
          return <LoadingState label="Unsupported document format." />
        }
        return (
          <WordEditor
            file={file}
            textLayout={textLayout}
            reloadVersion={reloadVersion}
            onChange={onDocumentChange}
            onSaveNow={onSaveNow}
            onOffer={onOffer}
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
