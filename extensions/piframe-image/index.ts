/**
 * Standard Pi extension entry for `piframe-image`.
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

const IMAGE_SUMMARY =
  'piframe-image: Read-only raster image viewer for .png, .jpg, .jpeg, .webp, .gif, .avif, .bmp, .ico, .apng, and .jfif files with zoom, fit/100%, transparency backdrops, drag-to-pan, and live reload.'

export default function piframeImageExtension(pi: PiExtensionApi): void {
  if (typeof pi?.registerCommand === 'function') {
    pi.registerCommand('image', {
      description: 'Show raster image viewing capabilities provided by piframe-image',
      handler: (_args, ctx) => {
        ctx.ui?.notify?.(IMAGE_SUMMARY, 'info')
      }
    })
  }
}
