/**
 * Standard Pi extension entry for `piframe-html`.
 *
 * Works cleanly in vanilla `pi` TUI (zero runtime npm dependencies) while
 * `piframe` also picks up the `"piframe"` fileHandlers manifest from `package.json`.
 */

interface PiCommandContext {
  ui?: {
    notify?: (message: string, type?: 'info' | 'warning' | 'error') => void
  }
}

interface PiExtensionApi {
  registerCommand?: (
    name: string,
    options: {
      description?: string
      handler: (args: string, ctx: PiCommandContext) => Promise<void> | void
    }
  ) => void
}

const HTML_SUMMARY =
  'piframe-html: Sandboxed HTML viewer and CodeMirror 6 HTML/CSS/JS code editor for .html and .htm files — opens in rendered view by default with instant switching to code view and automatic sibling-asset reload.'

export default function piframeHtmlExtension(pi: PiExtensionApi): void {
  if (typeof pi?.registerCommand === 'function') {
    pi.registerCommand('html', {
      description: 'Show HTML viewing and editing capabilities provided by piframe-html',
      handler: (_args, ctx) => {
        ctx.ui?.notify?.(HTML_SUMMARY, 'info')
      }
    })
  }
}
