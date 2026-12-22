/**
 * Standard Pi extension entry for `piframe-text-editor`.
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

const SUPPORTED_SUMMARY =
  'piframe-text-editor: CodeMirror 6 viewer/editor for plain-text & code files (.txt, .ts/.js, .py, .c/.cpp, .html, .css, .json, .yaml, .sh, Dockerfile, Makefile, etc.).'

export default function piframeTextEditorExtension(pi: PiExtensionApi): void {
  if (typeof pi?.registerCommand === 'function') {
    pi.registerCommand('text-editor', {
      description: 'Show supported text & code formats handled by piframe-text-editor',
      handler: (_args, ctx) => {
        ctx.ui?.notify?.(SUPPORTED_SUMMARY, 'info')
      }
    })
  }
}
