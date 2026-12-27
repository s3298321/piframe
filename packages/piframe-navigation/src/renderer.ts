import type {
  ExtensionNavigationApi,
  HostNavigationResult,
  WorkspaceNavigationCommand
} from './types.js'

export function subscribeWorkspaceNavigation<
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  THandlers extends Record<string, (payload: any) => HostNavigationResult | void | Promise<HostNavigationResult | void>>
>(
  navApi: ExtensionNavigationApi | undefined,
  handlersOrGetter: THandlers | (() => THandlers)
): () => void {
  if (!navApi || typeof navApi.onNavigate !== 'function') {
    return () => {}
  }

  return navApi.onNavigate(async (command: WorkspaceNavigationCommand) => {
    try {
      const action = command?.action
      const handlers =
        typeof handlersOrGetter === 'function' ? handlersOrGetter() : handlersOrGetter
      const handler =
        handlers &&
        typeof action === 'string' &&
        Object.prototype.hasOwnProperty.call(handlers, action)
          ? handlers[action]
          : undefined

      if (typeof handler !== 'function') {
        return {
          ok: false,
          error: `Unsupported navigation action '${String(action)}'.`
        }
      }

      const result = await handler(command.payload)
      return result === undefined ? { ok: true } : result
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  })
}
