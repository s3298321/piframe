/**
 * Standard Pi extension entry for `piframe-pdf`.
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

const PDF_SUMMARY =
  'piframe-pdf: PDF.js document viewer for .pdf files with HiDPI multi-page rendering, selectable text layer, zoom & page navigation, in-PDF search, and "Ask about this" chat quoting.'

export default function piframePdfExtension(pi: PiExtensionApi): void {
  if (typeof pi?.registerCommand === 'function') {
    pi.registerCommand('pdf', {
      description: 'Show PDF viewing capabilities provided by piframe-pdf',
      handler: (_args, ctx) => {
        ctx.ui?.notify?.(PDF_SUMMARY, 'info')
      }
    })
  }
}
