/**
 * Standard Pi extension entry for `piframe-private`.
 *
 * Intentionally registers ZERO Pi tools so LLM sessions (embedded or standalone TUI)
 * have no access to private vault keys or decrypted file contents.
 */

export interface PiExtensionAPI {
  registerCommand?: (
    name: string,
    options: {
      description?: string
      handler: (
        args: string,
        ctx: { ui?: { notify?: (message: string, type?: 'info' | 'warning' | 'error') => void } }
      ) => void
    }
  ) => void
}

export default function piframePrivatePiExtension(pi: PiExtensionAPI): void {
  if (typeof pi?.registerCommand === 'function') {
    pi.registerCommand('private-status', {
      description: 'Explain how piframe private encrypted files work',
      handler: (_args, ctx) => {
        ctx.ui?.notify?.(
          'piframe-private: Private (.pifenc) files can only be unlocked and viewed inside the piframe desktop app; Pi sessions cannot decrypt them.',
          'info'
        )
      }
    })
  }
}
