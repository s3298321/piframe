import { createRoot } from 'react-dom/client'
import { createStyleManager } from '@piframe/ui/core'
import type { TitleBarItemExtensionContext } from '../shared/types'
import Pomodoro from './Pomodoro'
import pomodoroCss from './pomodoro.css?inline'

const POMODORO_STYLE_ID = 'piframe-opencourse-pomodoro-styles'
const pomodoroStyles = createStyleManager(POMODORO_STYLE_ID, pomodoroCss)

export default function mount(
  container: HTMLElement,
  ctx: TitleBarItemExtensionContext
): () => void {
  const removeStyles = pomodoroStyles.acquire()
  const root = createRoot(container)
  root.render(<Pomodoro rpc={ctx.rpc} />)
  return () => {
    root.unmount()
    removeStyles()
  }
}
