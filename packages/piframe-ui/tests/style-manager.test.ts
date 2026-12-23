import { describe, expect, it } from 'vitest'
import { createStyleManager } from '../src/core/style-manager'

describe('createStyleManager', () => {
  it('injects once across multiple acquires and removes when last consumer releases', () => {
    const mgr = createStyleManager('test-ui-style-mgr', '.foo { color: red; }')

    const releaseA = mgr.acquire()
    expect(mgr.refCount()).toBe(1)
    expect(document.getElementById('test-ui-style-mgr')?.textContent).toBe('.foo { color: red; }')

    const releaseB = mgr.acquire()
    expect(mgr.refCount()).toBe(2)
    expect(document.querySelectorAll('#test-ui-style-mgr').length).toBe(1)

    // Releasing A twice is idempotent
    releaseA()
    releaseA()
    expect(mgr.refCount()).toBe(1)
    expect(document.getElementById('test-ui-style-mgr')).not.toBeNull()

    releaseB()
    expect(mgr.refCount()).toBe(0)
    expect(document.getElementById('test-ui-style-mgr')).toBeNull()
  })
})
