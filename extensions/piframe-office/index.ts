/**
 * Standard Pi extension entry for `piframe-office`.
 *
 * Works cleanly in vanilla `pi` TUI (zero runtime npm dependencies) while
 * `piframe` also loads `piframe.main` and `piframe.fileHandlers` from `package.json`.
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

const SUPPORTED_SUMMARY =
  'piframe-office: Word (.docx, .doc) TipTap rich-text editor and Excel (.xlsx, .xls) formula spreadsheet editor with native OOXML/BIFF8 I/O, SHA-256 conflict protection, PDF export, and chat quoting.'

export default function piframeOfficeExtension(pi: PiExtensionApi): void {
  if (typeof pi?.registerCommand === 'function') {
    pi.registerCommand('office', {
      description: 'Show supported Word & Excel formats handled by piframe-office',
      handler: (_args, ctx) => {
        ctx.ui?.notify?.(SUPPORTED_SUMMARY, 'info')
      }
    })
  }
}
