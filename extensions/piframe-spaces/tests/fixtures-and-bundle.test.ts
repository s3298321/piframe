import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { SpacesStore } from '../src/main/store'
import { computeScenarioDiff } from '../src/shared/diff'
import { validateOpeningOnWall } from '../src/shared/geometry'
import { computeScenarioMeasurements } from '../src/shared/measurements'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const extRoot = path.resolve(testDir, '..')
const fixtureVaultPath = path.join(extRoot, 'dev-fixtures', 'vault')
const distDir = path.join(extRoot, 'dist', 'piframe')

function extractStaticImportSpecifiers(code: string): string[] {
  const specifiers: string[] = []
  // Match static ESM import/export ... from "spec" and bare side-effect import "spec"
  const fromRe = /^\s*(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm
  let match: RegExpExecArray | null
  while ((match = fromRe.exec(code)) !== null) {
    specifiers.push(match[1])
  }
  return specifiers
}

describe('dev fixtures validity', () => {
  it('loads space-apt-demo with both scen-as-built and scen-open-kitchen via SpacesStore', () => {
    const store = new SpacesStore(fixtureVaultPath)
    const index = store.getIndex()
    expect(index).toHaveLength(1)
    expect(index[0].id).toBe('space-apt-demo')

    const { space, scenario: asBuilt } = store.getSpace('space-apt-demo', 'scen-as-built')
    const { scenario: openKitchen } = store.getSpace('space-apt-demo', 'scen-open-kitchen')

    expect(space.asBuiltScenarioId).toBe('scen-as-built')
    expect(space.scenarios.map((s) => s.id)).toEqual(['scen-as-built', 'scen-open-kitchen'])
    expect(space.scenarios.find((s) => s.id === 'scen-as-built')?.isLocked).toBe(true)
    expect(space.scenarios.find((s) => s.id === 'scen-open-kitchen')?.basedOnScenarioId).toBe(
      'scen-as-built'
    )

    expect(asBuilt.floors[0].rooms).toHaveLength(6)
    expect(openKitchen.floors[0].rooms).toHaveLength(5)
  })

  it('validates every opening on every wall across both scenarios', () => {
    const store = new SpacesStore(fixtureVaultPath)
    for (const scenarioId of ['scen-as-built', 'scen-open-kitchen']) {
      const { scenario } = store.getSpace('space-apt-demo', scenarioId)
      for (const floor of scenario.floors) {
        const wallById = new Map(floor.walls.map((w) => [w.id, w]))
        expect(floor.openings.length).toBeGreaterThan(0)
        for (const opening of floor.openings) {
          const wall = wallById.get(opening.wallId)
          expect(wall, `${scenarioId}: missing host wall ${opening.wallId} for ${opening.id}`).toBeDefined()
          const result = validateOpeningOnWall(opening, wall!, floor.ceilingHeightMm)
          expect(
            result.valid,
            `${scenarioId}: opening ${opening.id} on ${opening.wallId} invalid: ${result.reason}`
          ).toBe(true)
        }
      }
    }
  })

  it('computes positive net room areas (> 50 m²), wall finish areas, and utility run lengths', () => {
    const store = new SpacesStore(fixtureVaultPath)
    for (const scenarioId of ['scen-as-built', 'scen-open-kitchen']) {
      const { scenario } = store.getSpace('space-apt-demo', scenarioId)
      const measurements = computeScenarioMeasurements(scenario)

      expect(measurements.totalNetFloorAreaSqMm).toBeGreaterThan(50_000_000)
      expect(measurements.floors[0].rooms.every((r) => r.areaSqMm > 0)).toBe(true)
      expect(measurements.wallFinishAreas.length).toBeGreaterThan(0)
      expect(measurements.wallFinishAreas.every((f) => f.areaSqMm > 0)).toBe(true)
      expect(measurements.utilityRunLengths.length).toBeGreaterThan(0)
      expect(measurements.utilityRunLengths.every((r) => r.lengthMm > 0)).toBe(true)
    }
  })

  it('detects removed partition wall, added kitchen island, and zero load-bearing alerts in diff', () => {
    const store = new SpacesStore(fixtureVaultPath)
    const { scenario: asBuilt } = store.getSpace('space-apt-demo', 'scen-as-built')
    const { scenario: openKitchen } = store.getSpace('space-apt-demo', 'scen-open-kitchen')

    const diff = computeScenarioDiff(asBuilt, openKitchen)
    expect(diff.loadBearingAlert).toBe(false)
    expect(diff.loadBearingAlerts).toHaveLength(0)

    const items = diff.floors.flatMap((f) => f.items)
    const removedPartition = items.find(
      (i) => i.entityKind === 'wall' && i.id === 'w-int-kitchen-living' && i.status === 'removed'
    )
    expect(removedPartition).toBeDefined()
    expect(removedPartition?.loadBearing).toBe(false)

    const addedIsland = items.find(
      (i) => i.entityKind === 'furniture' && i.id === 'furn-kitchen-island' && i.status === 'added'
    )
    expect(addedIsland).toBeDefined()

    const addedStools = items.filter(
      (i) => i.entityKind === 'furniture' && i.id.startsWith('furn-stool-') && i.status === 'added'
    )
    expect(addedStools).toHaveLength(3)

    const addedIslandRuns = items.filter(
      (i) => i.entityKind === 'utility-run' && i.id.includes('island') && i.status === 'added'
    )
    expect(addedIslandRuns.length).toBeGreaterThanOrEqual(3)
  })
})

describe('built bundle hygiene', () => {
  it.each(['main.mjs', 'pi-extension.mjs'])(
    '%s has only node:* static imports and zero third-party or three leakage',
    (filename) => {
      const filePath = path.join(distDir, filename)
      expect(fs.existsSync(filePath), `Missing built bundle ${filePath}`).toBe(true)

      const code = fs.readFileSync(filePath, 'utf8')
      const specifiers = extractStaticImportSpecifiers(code)
      expect(specifiers.length).toBeGreaterThan(0)
      for (const spec of specifiers) {
        expect(
          spec.startsWith('node:'),
          `${filename} contains non-node static import "${spec}"`
        ).toBe(true)
      }
      expect(specifiers.some((s) => s.includes('three'))).toBe(false)
      expect(code).not.toMatch(/from\s+['"]three(?:\/[^'"]*)?['"]/)
      expect(code).not.toMatch(/require\(\s*['"]three(?:\/[^'"]*)?['"]\s*\)/)
    }
  )

  it('workspace.mjs exists and contains zero node:* imports', () => {
    const filePath = path.join(distDir, 'workspace.mjs')
    expect(fs.existsSync(filePath), `Missing built bundle ${filePath}`).toBe(true)

    const code = fs.readFileSync(filePath, 'utf8')
    const specifiers = extractStaticImportSpecifiers(code)
    for (const spec of specifiers) {
      expect(
        spec.startsWith('node:'),
        `workspace.mjs must not import Node builtin "${spec}"`
      ).toBe(false)
    }
    expect(code).not.toMatch(/from\s+['"]node:[^'"]+['"]/)
  })
})
