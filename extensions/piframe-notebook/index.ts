/**
 * Standard Pi extension entry for `piframe-notebook`.
 *
 * Works cleanly in vanilla `pi` TUI (zero runtime npm dependencies) while
 * `piframe` also picks up the `"piframe"` manifest (`main` backend + `.ipynb` file handler)
 * from `package.json`.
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

const NOTEBOOK_SUMMARY =
  'piframe-notebook: Jupyter notebook (.ipynb) viewer, editor, and persistent Python kernel runner using existing local Python 3 environments (venv, conda, pyenv, Homebrew, system, or custom path).'

export default function piframeNotebookExtension(pi: PiExtensionApi): void {
  if (typeof pi?.registerCommand === 'function') {
    pi.registerCommand('notebook', {
      description: 'Show Python Jupyter notebook (.ipynb) capabilities provided by piframe-notebook',
      handler: (_args, ctx) => {
        ctx.ui?.notify?.(NOTEBOOK_SUMMARY, 'info')
      }
    })
  }
}
