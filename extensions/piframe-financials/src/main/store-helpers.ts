import type { NetWorthState } from '../shared/types'

export function netWorthFallbackSafe(input: Partial<NetWorthState>): NetWorthState {
  return {
    properties: Array.isArray(input.properties)
      ? input.properties.map((p) => ({
          ...p,
          mortgageLedger: Array.isArray(p.mortgageLedger) ? p.mortgageLedger : []
        }))
      : [],
    additionalAccounts: Array.isArray(input.additionalAccounts) ? input.additionalAccounts : []
  }
}
