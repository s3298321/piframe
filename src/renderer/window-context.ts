import type { WindowContextInfo } from '@shared/types'

/**
 * Coordinates initial `getWindowContext()` hydration with live `onWindowContextChanged`
 * events so an in-flight initial fetch cannot overwrite a newer primary-window promotion.
 */
export function createWindowContextHydrator(onApply: (ctx: WindowContextInfo) => void): {
  applyInitial: (ctx: WindowContextInfo) => void
  applyLive: (ctx: WindowContextInfo) => void
} {
  let receivedLive = false
  return {
    applyInitial(ctx: WindowContextInfo): void {
      if (receivedLive) return
      onApply(ctx)
    },
    applyLive(ctx: WindowContextInfo): void {
      receivedLive = true
      onApply(ctx)
    }
  }
}
