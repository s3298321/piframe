export interface PublishablePackage {
  id: string
  name: string
  version: string
  relDir: string
  dir: string
  kind: 'core-ui' | 'core-lib' | 'extension'
  needsInstall: boolean
  usesUi: boolean
  usesActivityLog?: boolean
  usesNavigation?: boolean
  pkg: Record<string, unknown>
}

export interface ValidationResult {
  ok: boolean
  errors: string[]
}

export interface ExecResult {
  status: number
  stdout: string
  stderr: string
  error?: Error
}

export interface PackageRunResult {
  name: string
  version: string
  status: 'published' | 'verified' | 'skipped' | 'failed'
  reason: string
}

export interface PublishPlanReport {
  ok: boolean
  results: PackageRunResult[]
}

export function discoverPackages(repoRoot: string): PublishablePackage[]
export function validatePackageForPublish(pkgInfo: PublishablePackage): ValidationResult
export function selectChangedPackages(
  packages: PublishablePackage[],
  changedFiles: string[]
): PublishablePackage[]
export function filterPackages(
  packages: PublishablePackage[],
  options?: { only?: string[]; changedFiles?: string[] }
): PublishablePackage[]
export function chooseInstallArgs(pkgDir: string, pkgJson: Record<string, unknown>): string[]
export function parseNpmViewPublished(result: ExecResult): boolean
export function collectRequiredPackEntries(pkg: Record<string, unknown>): string[]
export function validatePackedFiles(pkg: Record<string, unknown>, packedPaths: string[]): string[]
export function buildPublishArgs(options?: { dryRun?: boolean; provenance?: boolean }): string[]
export function runPublishPlan(
  packages: PublishablePackage[],
  options?: {
    dryRun?: boolean
    provenance?: boolean
    skipInstall?: boolean
    exec?: (cmd: string, args: string[], cwd: string) => ExecResult
    log?: (line: string) => void
    sleep?: (ms: number) => Promise<void>
    publishDelayMs?: number
    retryDelaysMs?: number[]
  }
): Promise<PublishPlanReport>
export function formatSummaryMarkdown(
  results: PackageRunResult[],
  options?: { dryRun?: boolean }
): string
