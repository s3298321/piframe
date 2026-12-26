import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { listMemories, readMemory } from '../src/store'
import { MEMORY_CATEGORIES } from '../src/types'

const FIXTURE_ROOT = path.resolve(
  import.meta.dirname,
  '../dev-fixtures/pi-agent/piframe-extension-data/piframe-memory'
)

describe('piframe-memory dev-fixtures', () => {
  it('provides at least one valid active memory entry in every category', () => {
    const entries = listMemories(FIXTURE_ROOT)
    expect(entries.length).toBeGreaterThanOrEqual(MEMORY_CATEGORIES.length)

    for (const category of MEMORY_CATEGORIES) {
      const catEntries = entries.filter((entry) => entry.metadata.category === category)
      expect(catEntries.length).toBeGreaterThanOrEqual(1)
      for (const item of catEntries) {
        expect(item.metadata.status).toBe('active')
        expect(item.metadata.title.trim().length).toBeGreaterThan(0)
        expect(item.metadata.summary.trim().length).toBeGreaterThan(0)
        expect(item.metadata.tags.length).toBeGreaterThan(0)

        const full = readMemory(FIXTURE_ROOT, item.id)
        expect(full).not.toBeNull()
        expect(full!.content.trim().length).toBeGreaterThan(0)
      }
    }
  })
})
