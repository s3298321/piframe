export const DEV_ENV_READY_FILE: '.piframe-dev-ready.json'
export const DEV_ENV_IN_PROGRESS_FILE: '.piframe-dev-in-progress'
export const DEV_PROJECT_NAME: 'piframe-dev-project'
export const DEV_PROJECT_TIMESTAMP: number

export interface RepoExtensionInfo {
  id: string
  dir: string
  pkg: Record<string, unknown>
}

export interface EnsureRepoExtensionsBuiltOptions {
  runCommand?: (cmd: string, args: string[], cwd: string) => void
}

export interface EnsureRepoExtensionsBuiltResult {
  uiBuilt: boolean
  builtExtensions: string[]
  installedExtensions: string[]
}

export interface EnsureDevEnvironmentOptions {
  repoRoot: string
  env?: NodeJS.ProcessEnv
  reset?: boolean
}

export interface EnsureDevEnvironmentResult {
  devRoot: string
  projectDir: string
  piframeHomeDir: string
  piAgentDir: string
  userDataDir: string
  created: boolean
  extensions: string[]
  seededSessions: string[]
}

export function resolveDevRoot(repoRoot: string, env?: NodeJS.ProcessEnv): string
export function discoverRepoExtensions(repoRoot: string): RepoExtensionInfo[]
export function collectDeclaredPiframeEntries(pkg: Record<string, unknown>): string[]
export function getMissingPiframeEntries(extDir: string, pkg: Record<string, unknown>): string[]
export function ensureRepoExtensionsBuilt(
  repoRoot: string,
  options?: EnsureRepoExtensionsBuiltOptions
): EnsureRepoExtensionsBuiltResult
export function ensureDevEnvironment(
  options: EnsureDevEnvironmentOptions
): Promise<EnsureDevEnvironmentResult>
