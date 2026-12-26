import type { EventEmitter } from 'node:events'

export interface TerminableChildProcess extends EventEmitter {
  exitCode: number | null
  signalCode: NodeJS.Signals | null
  kill(signal?: NodeJS.Signals): boolean
}

export interface BindChildTerminationOptions {
  exit?: (code: number) => void
  timeoutMs?: number
}

export interface SignalEmitter {
  on(event: NodeJS.Signals, listener: () => void): unknown
  removeListener(event: NodeJS.Signals, listener: () => void): unknown
}

export declare const TERMINATION_SIGNALS: readonly ['SIGINT', 'SIGTERM', 'SIGHUP']
export declare const DEFAULT_CHILD_EXIT_TIMEOUT_MS: number
export declare function terminateChildProcess(
  child: TerminableChildProcess | null | undefined,
  timeoutMs?: number
): Promise<void>
export declare function bindChildTerminationSignals(
  proc: SignalEmitter,
  child: TerminableChildProcess | null | undefined,
  options?: BindChildTerminationOptions
): () => void
