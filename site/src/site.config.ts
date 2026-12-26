/**
 * Single source of truth for piframe.dev addresses, release constants, and legal identity.
 */
export const SITE = {
  name: 'piframe',
  slogan: 'There are many agent harnesses. This is one of them.',
  url: import.meta.env.PUBLIC_SITE_URL ?? 'https://piframe.dev',
  repo: 's3298321/piframe',
  repoUrl: 'https://github.com/s3298321/piframe',
  /** Fixed DMG asset name on published `vMAJOR.MINOR.PATCH` releases. */
  appAsset: 'piframe-mac-arm64.dmg',
  releasesUrl: 'https://github.com/s3298321/piframe/releases',
  issuesUrl: 'https://github.com/s3298321/piframe/issues',
  /** Who runs piframe.dev, for the privacy page and French LCEN legal notice. */
  operator: 'Sergei K.',
  /** Forwarded by Amazon SES to the operator's mailbox (opencourse-infra, modules/contact-mail). */
  contactEmail: 'contact@piframe.dev',
  minimumMacOS: 'macOS 13 Ventura',
  docsBranch: 'main',
  description:
    'There are many agent harnesses. This is one of them. A local Mac workspace for knowledge work built on the Pi coding agent SDK. Notes, PDFs, spreadsheets, notebooks, and planning in plain folders.'
} as const
