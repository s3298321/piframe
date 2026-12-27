/**
 * Typed access to build-time generated.json (stars, latest signed v* release, and
 * the 12 first-party extensions scanned from ../extensions).
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export interface Release {
  version: string
  tag: string
  url: string
  publishedAt: string
  notes: string
  unsigned: boolean
  downloadUrl: string | null
  asset: { size: number; downloads: number } | null
}

export interface ExtensionScreenshot {
  dark: string
  light: string
  fullDark?: string
  fullLight?: string
  alt: string
}

export interface ExtensionEntry {
  id: string
  name: string
  version: string
  description: string
  category: 'File handlers' | 'Workspaces' | 'Chat & tools' | 'Privacy'
  surfaces: string[]
  topics?: string[]
  fileExtensions: string[]
  filenames: string[]
  installSpec: string
  repoUrl: string
  screenshot?: ExtensionScreenshot | null
}

export interface Generated {
  repo: { stars: number; forks: number; description: string | null; license: string | null } | null
  release: Release | null
  extensions: ExtensionEntry[]
  builtAt: string
}

const file = join(process.cwd(), 'src', 'data', 'generated.json')
export const generated: Generated = existsSync(file)
  ? (JSON.parse(readFileSync(file, 'utf8')) as Generated)
  : { repo: null, release: null, extensions: [], builtAt: new Date().toISOString() }

export const release: Release | null =
  generated.release?.asset && generated.release.downloadUrl ? generated.release : null

export const extensions: ExtensionEntry[] = generated.extensions ?? []

export function megabytes(bytes: number): string {
  return `${Math.round(bytes / 1024 / 1024)} MB`
}

export function compactNumber(n: number): string {
  return n < 1000
    ? String(n)
    : n < 10_000
      ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`
      : `${Math.round(n / 1000)}k`
}

export const formatDate = (iso: string): string =>
  new Intl.DateTimeFormat('en', { year: 'numeric', month: 'long', day: 'numeric' }).format(new Date(iso))
