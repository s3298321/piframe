/**
 * Standard Pi extension entry for `piframe-svg`.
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

const SVG_SUMMARY =
  'piframe-svg: SVG image viewer and CodeMirror 6 XML code editor for .svg files — opens in rendered image view by default with zoom, pan, backdrop presets, and instant switching to code view.'

export default function piframeSvgExtension(pi: PiExtensionApi): void {
  if (typeof pi?.registerCommand === 'function') {
    pi.registerCommand('svg', {
      description: 'Show SVG viewing and editing capabilities provided by piframe-svg',
      handler: (_args, ctx) => {
        ctx.ui?.notify?.(SVG_SUMMARY, 'info')
      }
    })
  }
}
