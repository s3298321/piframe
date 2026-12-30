import { createRoot } from 'react-dom/client'
import { createStyleManager } from '@piframe/ui/core'
import type { WorkspaceExtensionContext } from '../shared/types'
import { FinancialsApp } from './FinancialsApp'
import workspaceCss from './styles.css?inline'

const STYLE_ID = 'piframe-financials-styles'
const financialsStyles = createStyleManager(STYLE_ID, workspaceCss)

export default function mount(
  container: HTMLElement,
  ctx: WorkspaceExtensionContext
): () => void {
  const removeStyles = financialsStyles.acquire()
  const root = createRoot(container)
  root.render(<FinancialsApp ctx={ctx} />)
  return () => {
    root.unmount()
    removeStyles()
  }
}
