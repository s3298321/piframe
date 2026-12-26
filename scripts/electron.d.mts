export interface DevCliOptions {
  isolate: boolean
  reset: boolean
}

export interface DevElectronEnvDirs {
  piframeHomeDir: string
  piAgentDir: string
  userDataDir: string
}

export function parseDevCliOptions(argv: string[], env?: NodeJS.ProcessEnv): DevCliOptions
export function buildDevElectronEnv(
  baseEnv: NodeJS.ProcessEnv,
  rendererUrl: string,
  devEnv: DevElectronEnvDirs | null
): NodeJS.ProcessEnv
