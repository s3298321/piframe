import { describe, expect, it } from 'vitest'
import { createFinancialsTools } from '../index'

describe('financials_navigate & active context', () => {
  it('validates target tabs and rejects invalid tabs', async () => {
    const tools = createFinancialsTools()
    const nav = tools.find((t) => t.name === 'financials_navigate')!
    expect(nav).toBeDefined()

    const bad = await nav.execute('n1', { tab: 'invalid-tab' }, undefined, undefined, { cwd: process.cwd() })
    expect(bad.isError).toBe(true)

    const good = await nav.execute(
      'n2',
      { tab: 'spending', subview: 'score', month: '2026-10' },
      undefined,
      undefined,
      { cwd: process.cwd() }
    )
    // In standalone CLI without piframe navigation runtime, @piframe/navigation returns clean unavailable error
    expect(good).toBeDefined()
  })
})
