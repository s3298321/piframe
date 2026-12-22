/**
 * Standard Pi extension entry for `piframe-markdown`.
 *
 * Works cleanly in vanilla `pi` TUI (zero runtime npm dependencies) while
 * `piframe` also picks up the `"piframe"` manifest (`fileHandlers` + `settingsTabs`)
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

const MARKDOWN_SUMMARY =
  'piframe-markdown: Live-preview Markdown editor (.md, .markdown, .mdx, .mkd, .mdown) with inline KaTeX math, GFM tables, YAML frontmatter, interactive task checkboxes, image paste/drop, and inline SVG vector sketches.'

export default function piframeMarkdownExtension(pi: PiExtensionApi): void {
  if (typeof pi?.registerCommand === 'function') {
    pi.registerCommand('markdown', {
      description: 'Show live enhanced Markdown editing capabilities provided by piframe-markdown',
      handler: (_args, ctx) => {
        ctx.ui?.notify?.(MARKDOWN_SUMMARY, 'info')
      }
    })
  }
}
