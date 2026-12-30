import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  SpacesActiveContext,
  SpacesChangedEventPayload,
  SpacesGlobalBridge,
  ScenarioDiff,
  ScenarioMeasurements,
  Wall,
  Room,
  Opening,
  UtilityPoint,
  UtilityRun,
  FurnitureItem,
  Floor,
  SpaceRecord,
  ScenarioDocument
} from '../src/shared/types'
import { computeScenarioMeasurements } from '../src/shared/measurements'
import piframeSpacesExtension, { type PiExtensionAPI, type PiToolDefinition } from '../index'

const EXPECTED_TOOLS = [
  'spaces_get_context',
  'spaces_list',
  'spaces_get_floor',
  'spaces_measure_summary',
  'spaces_create_space',
  'spaces_update_space',
  'spaces_delete_space',
  'spaces_create_scenario',
  'spaces_set_scenario_lock',
  'spaces_promote_scenario',
  'spaces_delete_scenario',
  'spaces_diff_scenario',
  'spaces_upsert_floor',
  'spaces_delete_floor',
  'spaces_upsert_walls',
  'spaces_split_wall',
  'spaces_delete_walls',
  'spaces_upsert_openings',
  'spaces_delete_openings',
  'spaces_upsert_rooms',
  'spaces_delete_rooms',
  'spaces_upsert_utilities',
  'spaces_delete_utilities',
  'spaces_upsert_furniture',
  'spaces_delete_furniture',
  'spaces_navigate'
] as const

function registerTools(): Map<string, PiToolDefinition> {
  const tools = new Map<string, PiToolDefinition>()
  const api: PiExtensionAPI = {
    registerTool(tool) {
      tools.set(tool.name, tool)
    }
  }
  piframeSpacesExtension(api)
  return tools
}

function makeTempVault(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-spaces-pi-test-'))
}

async function callTool<TDetails = Record<string, unknown>>(
  tools: Map<string, PiToolDefinition>,
  name: string,
  params: Record<string, unknown>,
  cwd: string
) {
  const tool = tools.get(name)
  if (!tool) throw new Error(`Tool "${name}" is not registered`)
  return (await tool.execute(
    `call-${name}`,
    params,
    undefined,
    undefined,
    { cwd }
  )) as {
    content: Array<{ type: 'text'; text: string }>
    details: TDetails
    isError?: boolean
  }
}

describe('piframe-spaces Pi CLI extension', () => {
  let vaultDir: string
  let tools: Map<string, PiToolDefinition>

  beforeEach(() => {
    vaultDir = makeTempVault()
    delete (globalThis as { __PIFRAME_SPACES__?: SpacesGlobalBridge }).__PIFRAME_SPACES__
    delete (globalThis as { __PIFRAME__?: unknown }).__PIFRAME__
    tools = registerTools()
  })

  afterEach(() => {
    delete (globalThis as { __PIFRAME_SPACES__?: SpacesGlobalBridge }).__PIFRAME_SPACES__
    delete (globalThis as { __PIFRAME__?: unknown }).__PIFRAME__
    fs.rmSync(vaultDir, { recursive: true, force: true })
  })

  it('registers all 26 required spaces tools', () => {
    expect(Array.from(tools.keys()).sort()).toEqual([...EXPECTED_TOOLS].sort())
    expect(tools.size).toBe(26)
  })

  it('builds a 2-room apartment in standalone CLI mode and computes exact measurements', async () => {
    const ctxRes = await callTool<{ mode: string }>(tools, 'spaces_get_context', {}, vaultDir)
    expect(ctxRes.isError).toBeFalsy()
    expect(ctxRes.details.mode).toBe('cli')

    const createRes = await callTool<{
      space: SpaceRecord
      scenario: ScenarioDocument
      asBuiltScenarioId: string
      initialFloorId: string
    }>(
      tools,
      'spaces_create_space',
      {
        name: 'Test Apartment',
        kind: 'apartment',
        defaultCeilingHeightMm: 2700,
        initialFloorName: 'Ground Floor'
      },
      vaultDir
    )
    expect(createRes.isError).toBeFalsy()
    const spaceId = createRes.details.space.id
    const asBuiltId = createRes.details.asBuiltScenarioId
    const floorId = createRes.details.initialFloorId
    expect(floorId).toBe('floor-1')

    // Outer rectangle 8000 x 4000 mm with a vertical load-bearing divider at x = 4000 mm.
    // All perimeter walls use 200mm thickness (load-bearing), divider uses 200mm load-bearing.
    const wallsRes = await callTool<{ walls: Wall[]; rooms: Room[] }>(
      tools,
      'spaces_upsert_walls',
      {
        spaceId,
        scenarioId: asBuiltId,
        floorId,
        autoDetectRooms: true,
        walls: [
          {
            id: 'w-south',
            start: { x: 0, y: 0 },
            end: { x: 8000, y: 0 },
            thicknessMm: 200,
            core: { material: 'concrete', loadBearing: true },
            leftFinish: { material: 'paint', color: '#f0ede6' },
            rightFinish: { material: 'plaster', color: '#d8d5ce' }
          },
          {
            id: 'w-east',
            start: { x: 8000, y: 0 },
            end: { x: 8000, y: 4000 },
            thicknessMm: 200,
            core: { material: 'concrete', loadBearing: true },
            leftFinish: { material: 'paint', color: '#f0ede6' },
            rightFinish: { material: 'plaster', color: '#d8d5ce' }
          },
          {
            id: 'w-north',
            start: { x: 8000, y: 4000 },
            end: { x: 0, y: 4000 },
            thicknessMm: 200,
            core: { material: 'concrete', loadBearing: true },
            leftFinish: { material: 'paint', color: '#f0ede6' },
            rightFinish: { material: 'plaster', color: '#d8d5ce' }
          },
          {
            id: 'w-west',
            start: { x: 0, y: 4000 },
            end: { x: 0, y: 0 },
            thicknessMm: 200,
            core: { material: 'concrete', loadBearing: true },
            leftFinish: { material: 'paint', color: '#f0ede6' },
            rightFinish: { material: 'plaster', color: '#d8d5ce' }
          },
          {
            id: 'w-div-s',
            start: { x: 4000, y: 0 },
            end: { x: 4000, y: 4000 },
            thicknessMm: 200,
            core: { material: 'brick', loadBearing: true },
            leftFinish: { material: 'paint', color: '#f0ede6' },
            rightFinish: { material: 'paint', color: '#f0ede6' }
          }
        ]
      },
      vaultDir
    )
    expect(wallsRes.isError).toBeFalsy()
    expect(wallsRes.details.walls).toHaveLength(5)
    expect(wallsRes.details.rooms).toHaveLength(2)
    expect(wallsRes.content[0].text).toContain('w-south')
    expect(wallsRes.content[0].text).toContain('w-div-s')
    for (const room of wallsRes.details.rooms) {
      expect(wallsRes.content[0].text).toContain(room.id)
      expect(wallsRes.content[0].text).toContain(room.name)
    }

    // Add a door on the divider wall (900 x 2100 mm) and a window on the south wall (1200 x 1400 mm)
    const openingsRes = await callTool<{ openings: Opening[] }>(
      tools,
      'spaces_upsert_openings',
      {
        spaceId,
        scenarioId: asBuiltId,
        floorId,
        openings: [
          {
            id: 'op-door',
            wallId: 'w-div-s',
            kind: 'door',
            offsetMm: 1000,
            widthMm: 900,
            heightMm: 2100,
            sillHeightMm: 0
          },
          {
            id: 'op-win',
            wallId: 'w-south',
            kind: 'window',
            offsetMm: 1400,
            widthMm: 1200,
            heightMm: 1400,
            sillHeightMm: 900
          }
        ]
      },
      vaultDir
    )
    expect(openingsRes.isError).toBeFalsy()
    expect(openingsRes.details.openings).toHaveLength(2)
    expect(openingsRes.content[0].text).toContain('op-door')
    expect(openingsRes.content[0].text).toContain('op-win')
    expect(openingsRes.content[0].text).toContain('w-div-s')

    // Add utilities: one wall-mounted outlet, one ceiling light, one power-cable run
    const utilRes = await callTool<{ utilityPoints: UtilityPoint[]; utilityRuns: UtilityRun[] }>(
      tools,
      'spaces_upsert_utilities',
      {
        spaceId,
        scenarioId: asBuiltId,
        floorId,
        points: [
          {
            id: 'u-out-1',
            system: 'electrical',
            kind: 'outlet',
            wallId: 'w-west',
            wallSide: 'left',
            wallOffsetMm: 1500,
            elevationMm: 300,
            label: 'Sofa outlet'
          },
          {
            id: 'u-light-1',
            system: 'lighting',
            kind: 'ceiling-light',
            x: 2000,
            y: 2000,
            elevationMm: 2700,
            label: 'Living ceiling'
          }
        ],
        runs: [
          {
            id: 'r-pwr-1',
            system: 'electrical',
            kind: 'power-cable',
            mounting: 'in-wall',
            points: [
              { x: 0, y: 1500, elevationMm: 300 },
              { x: 0, y: 3500, elevationMm: 300 }
            ]
          }
        ]
      },
      vaultDir
    )
    expect(utilRes.isError).toBeFalsy()
    expect(utilRes.details.utilityPoints).toHaveLength(2)
    expect(utilRes.details.utilityRuns).toHaveLength(1)
    expect(utilRes.content[0].text).toContain('u-out-1')
    expect(utilRes.content[0].text).toContain('u-light-1')
    expect(utilRes.content[0].text).toContain('r-pwr-1')

    // Add furniture
    const furnRes = await callTool<{ items: FurnitureItem[] }>(
      tools,
      'spaces_upsert_furniture',
      {
        spaceId,
        scenarioId: asBuiltId,
        floorId,
        items: [
          { id: 'f-sofa', name: 'Main Sofa', preset: 'sofa', x: 1800, y: 1200, rotationDeg: 0 },
          { id: 'f-table', name: 'Dining Table', preset: 'dining-table', x: 6000, y: 2000, rotationDeg: 0 }
        ]
      },
      vaultDir
    )
    expect(furnRes.isError).toBeFalsy()
    expect(furnRes.details.items).toHaveLength(2)
    expect(furnRes.content[0].text).toContain('f-sofa')
    expect(furnRes.content[0].text).toContain('f-table')
    expect(furnRes.content[0].text).toContain('Main Sofa')

    // Check spaces_get_floor JSON payload in content[0].text (what the LLM actually reads)
    const floorRes = await callTool<{ floor: Floor }>(
      tools,
      'spaces_get_floor',
      { spaceId, scenarioId: asBuiltId, floorId, includeDiff: true },
      vaultDir
    )
    expect(floorRes.isError).toBeFalsy()
    const floor = floorRes.details.floor
    expect(floor.rooms).toHaveLength(2)
    const floorTextJson = JSON.parse(floorRes.content[0].text) as {
      totalNetFloorAreaSqMm: number
      roomMeasurements: Array<{ roomId: string; areaSqMm: number }>
      floor: Floor
      diff?: { floorId: string; status: string }
    }
    expect(floorTextJson.totalNetFloorAreaSqMm).toBe(28_880_000)
    expect(floorTextJson.roomMeasurements.map((r) => r.areaSqMm)).toEqual([
      14_440_000,
      14_440_000
    ])
    expect(floorTextJson.floor.walls).toHaveLength(5)
    expect(floorTextJson.floor.openings).toHaveLength(2)
    expect(floorTextJson.floor.rooms).toHaveLength(2)
    expect(floorTextJson.floor.utilityPoints).toHaveLength(2)
    expect(floorTextJson.floor.utilityRuns).toHaveLength(1)
    expect(floorTextJson.floor.furniture).toHaveLength(2)
    expect(floorTextJson.floor.annotations).toEqual([])
    expect(floorTextJson.diff).toMatchObject({ floorId, status: 'unchanged' })

    const measureRes = await callTool<ScenarioMeasurements>(
      tools,
      'spaces_measure_summary',
      { spaceId, scenarioId: asBuiltId },
      vaultDir
    )
    expect(measureRes.isError).toBeFalsy()

    const expected = computeScenarioMeasurements({
      schemaVersion: 1,
      id: asBuiltId,
      spaceId,
      floors: [floor],
      updatedAt: ''
    })
    expect(measureRes.details.totalNetFloorAreaSqMm).toBe(expected.totalNetFloorAreaSqMm)
    expect(measureRes.details.wallFinishAreas).toEqual(expected.wallFinishAreas)
    expect(measureRes.details.wallCoreLengths).toEqual(expected.wallCoreLengths)
    expect(measureRes.details.utilityRunLengths).toEqual(expected.utilityRunLengths)
    expect(measureRes.details.floors[0].rooms).toHaveLength(2)
    // Interior net area subtracts half-thickness (100 mm) on each side of every 200 mm wall:
    // each 4000x4000 centerline room becomes 3800x3800 = 14,440,000 mm² (28,880,000 mm² total).
    expect(measureRes.details.floors[0].rooms.map((r) => r.areaSqMm)).toEqual([
      14_440_000,
      14_440_000
    ])
    expect(measureRes.details.totalNetFloorAreaSqMm).toBe(28_880_000)

    // Verify wall finish areas actually deducted the door (900*2100 = 1,890,000 mm²) on BOTH faces
    // and the window (1200*1400 = 1,680,000 mm²) on BOTH faces vs gross wall areas.
    const grossPaintNoOpenings =
      (8000 + 4000 + 8000 + 4000 + 4000 + 4000) * 2700 // if no miters; compare exact with engine
    const totalActualFinish = measureRes.details.wallFinishAreas.reduce((s, f) => s + f.areaSqMm, 0)
    const openingDeductionBothFaces = 2 * (900 * 2100 + 1200 * 1400)
    expect(totalActualFinish).toBeLessThan(grossPaintNoOpenings + (8000 + 4000 + 8000 + 4000) * 2700)
    // Verify removing openings increases total finish area by exactly openingDeductionBothFaces
    const withoutOpenings = computeScenarioMeasurements({
      schemaVersion: 1,
      id: asBuiltId,
      spaceId,
      floors: [{ ...floor, openings: [] }],
      updatedAt: ''
    })
    const totalWithoutOpenings = withoutOpenings.wallFinishAreas.reduce((s, f) => s + f.areaSqMm, 0)
    expect(totalWithoutOpenings - totalActualFinish).toBe(openingDeductionBothFaces)
    expect(measureRes.content[0].text).toContain('28.88 m²')

    // Verify floor-scoped spaces_measure_summary works
    const floorMeasureRes = await callTool<{ totalNetFloorAreaSqMm: number }>(
      tools,
      'spaces_measure_summary',
      { spaceId, scenarioId: asBuiltId, floorId },
      vaultDir
    )
    expect(floorMeasureRes.isError).toBeFalsy()
    expect(floorMeasureRes.details.totalNetFloorAreaSqMm).toBe(28_880_000)
  })

  it('returns actionable error when mutating locked As-Built scenario and detects load-bearing demolition in branched scenario', async () => {
    const createRes = await callTool<{
      space: SpaceRecord
      asBuiltScenarioId: string
      initialFloorId: string
    }>(tools, 'spaces_create_space', { name: 'Reno Loft' }, vaultDir)
    const spaceId = createRes.details.space.id
    const asBuiltId = createRes.details.asBuiltScenarioId
    const floorId = createRes.details.initialFloorId

    await callTool(
      tools,
      'spaces_upsert_walls',
      {
        spaceId,
        scenarioId: asBuiltId,
        floorId,
        walls: [
          {
            id: 'w-bearing',
            start: { x: 0, y: 0 },
            end: { x: 6000, y: 0 },
            thicknessMm: 220,
            core: { material: 'reinforced-concrete', loadBearing: true }
          }
        ]
      },
      vaultDir
    )

    // Add an opening and utility on w-bearing so we can verify re-hosted IDs appear in split output
    await callTool(
      tools,
      'spaces_upsert_openings',
      {
        spaceId,
        scenarioId: asBuiltId,
        floorId,
        openings: [
          {
            id: 'op-rehost',
            wallId: 'w-bearing',
            kind: 'door',
            offsetMm: 500,
            widthMm: 900,
            heightMm: 2100,
            sillHeightMm: 0
          }
        ]
      },
      vaultDir
    )
    await callTool(
      tools,
      'spaces_upsert_utilities',
      {
        spaceId,
        scenarioId: asBuiltId,
        floorId,
        points: [
          {
            id: 'u-rehost',
            system: 'electrical',
            kind: 'outlet',
            wallId: 'w-bearing',
            wallSide: 'left',
            wallOffsetMm: 4500,
            elevationMm: 300
          }
        ]
      },
      vaultDir
    )

    // Lock As-Built
    const lockRes = await callTool<{ isLocked?: boolean }>(
      tools,
      'spaces_set_scenario_lock',
      { spaceId, scenarioId: asBuiltId, locked: true },
      vaultDir
    )
    expect(lockRes.isError).toBeFalsy()
    expect(lockRes.details.isLocked).toBe(true)

    // Attempt mutation on locked As-Built (Review Focus #4)
    const blockedRes = await callTool<{ code?: string }>(
      tools,
      'spaces_upsert_walls',
      {
        spaceId,
        scenarioId: asBuiltId,
        floorId,
        walls: [{ id: 'w-new', start: { x: 0, y: 0 }, end: { x: 0, y: 3000 }, thicknessMm: 100 }]
      },
      vaultDir
    )
    expect(blockedRes.isError).toBe(true)
    expect(blockedRes.details.code).toBe('ESCENARIO_LOCKED')
    expect(blockedRes.content[0].text).toMatch(/locked/i)
    expect(blockedRes.content[0].text).toContain('spaces_create_scenario')
    expect(blockedRes.content[0].text).toContain('spaces_set_scenario_lock')

    // Branch a renovation scenario
    const branchRes = await callTool<{ scenarioId: string }>(
      tools,
      'spaces_create_scenario',
      { spaceId, name: 'Open Kitchen Option', sourceScenarioId: asBuiltId },
      vaultDir
    )
    expect(branchRes.isError).toBeFalsy()
    const branchId = branchRes.details.scenarioId

    // Split the load-bearing wall at midpoint
    const splitRes = await callTool<{ walls: Wall[] }>(
      tools,
      'spaces_split_wall',
      { spaceId, scenarioId: branchId, floorId, wallId: 'w-bearing', offsetMm: 3000 },
      vaultDir
    )
    expect(splitRes.isError).toBeFalsy()
    expect(splitRes.details.walls).toHaveLength(2)
    expect(splitRes.details.walls[0].splitFromWallId).toBe('w-bearing')
    expect(splitRes.details.walls[1].splitFromWallId).toBe('w-bearing')
    expect(splitRes.content[0].text).toContain(splitRes.details.walls[0].id)
    expect(splitRes.content[0].text).toContain(splitRes.details.walls[1].id)
    expect(splitRes.content[0].text).toContain('op-rehost')
    expect(splitRes.content[0].text).toContain('u-rehost')

    // Before deleting either segment, diff must NOT raise a load-bearing alert
    const intactDiffRes = await callTool<ScenarioDiff>(
      tools,
      'spaces_diff_scenario',
      { spaceId, scenarioId: branchId },
      vaultDir
    )
    expect(intactDiffRes.isError).toBeFalsy()
    expect(intactDiffRes.details.loadBearingAlert).toBe(false)
    expect(intactDiffRes.content[0].text).toContain('floor-1')
    expect(intactDiffRes.content[0].text).toContain('[modified] wall w-bearing')

    // Remove half of the load-bearing wall
    const delRes = await callTool<{ deletedWallIds: string[] }>(
      tools,
      'spaces_delete_walls',
      { spaceId, scenarioId: branchId, floorId, wallIds: [splitRes.details.walls[1].id] },
      vaultDir
    )
    expect(delRes.isError).toBeFalsy()
    expect(delRes.details.deletedWallIds).toEqual([splitRes.details.walls[1].id])

    // Diff must now raise loadBearingAlert: true and list per-floor changes in content[0].text
    const diffRes = await callTool<ScenarioDiff>(
      tools,
      'spaces_diff_scenario',
      { spaceId, scenarioId: branchId },
      vaultDir
    )
    expect(diffRes.isError).toBeFalsy()
    expect(diffRes.details.loadBearingAlert).toBe(true)
    expect(diffRes.details.loadBearingAlerts.length).toBeGreaterThan(0)
    expect(diffRes.content[0].text).toMatch(/load-bearing/i)
    expect(diffRes.content[0].text).toContain('Floor "Floor 1" (floor-1) [modified]:')
    expect(diffRes.content[0].text).toContain('[modified] wall w-bearing')
    expect(diffRes.content[0].text).toContain('[modified] opening op-rehost')
    expect(diffRes.content[0].text).toContain('[modified] utility-point u-rehost')

    // Promote branch -> old As-Built becomes archived and read-only
    const promoteRes = await callTool<SpaceRecord>(
      tools,
      'spaces_promote_scenario',
      { spaceId, scenarioId: branchId },
      vaultDir
    )
    expect(promoteRes.isError).toBeFalsy()
    expect(promoteRes.details.asBuiltScenarioId).toBe(branchId)

    const archivedErr = await callTool<{ code?: string }>(
      tools,
      'spaces_upsert_walls',
      {
        spaceId,
        scenarioId: asBuiltId,
        floorId,
        walls: [{ id: 'w-x', start: { x: 0, y: 0 }, end: { x: 0, y: 2000 }, thicknessMm: 100 }]
      },
      vaultDir
    )
    expect(archivedErr.isError).toBe(true)
    expect(archivedErr.details.code).toBe('EARCHIVED')
    expect(archivedErr.content[0].text).toMatch(/archived/i)
    expect(archivedErr.content[0].text).toContain('spaces_create_scenario')
  })

  it('calls notifyChanged after every mutation and reads active context from globalThis.__PIFRAME_SPACES__', async () => {
    const activeContext: SpacesActiveContext = {
      spaceId: 'sp-active',
      scenarioId: 'sc-active',
      floorId: 'floor-1',
      viewMode: '3d',
      selection: { kind: 'wall', id: 'w-1' }
    }
    const notifyChanged = vi.fn<(payload?: SpacesChangedEventPayload) => void>()
    const bridge: SpacesGlobalBridge = {
      vaultPath: vaultDir,
      getActiveContext: () => activeContext,
      notifyChanged
    }
    ;(globalThis as { __PIFRAME_SPACES__?: SpacesGlobalBridge }).__PIFRAME_SPACES__ = bridge

    const ctxRes = await callTool<{
      mode: string
      spaceId: string | null
      scenarioId: string | null
      floorId: string | null
      viewMode: string
      selection: { kind: string; id: string } | null
    }>(tools, 'spaces_get_context', {}, '/ignored-cwd')
    expect(ctxRes.isError).toBeFalsy()
    expect(ctxRes.details).toMatchObject({
      mode: 'piframe',
      spaceId: 'sp-active',
      scenarioId: 'sc-active',
      floorId: 'floor-1',
      viewMode: '3d',
      selection: { kind: 'wall', id: 'w-1' }
    })

    // Run every mutating tool and assert notifyChanged fires each time
    const createRes = await callTool<{
      space: SpaceRecord
      asBuiltScenarioId: string
      initialFloorId: string
    }>(tools, 'spaces_create_space', { name: 'Live Space' }, '/ignored-cwd')
    const spaceId = createRes.details.space.id
    const asBuiltId = createRes.details.asBuiltScenarioId
    const floorId = createRes.details.initialFloorId
    expect(notifyChanged).toHaveBeenLastCalledWith({ spaceId, scenarioId: asBuiltId, floorId })

    await callTool(tools, 'spaces_update_space', { spaceId, name: 'Live Space Updated' }, '/ignored-cwd')
    expect(notifyChanged).toHaveBeenLastCalledWith({ spaceId })

    const floor2Res = await callTool<Floor>(
      tools,
      'spaces_upsert_floor',
      { spaceId, scenarioId: asBuiltId, id: 'floor-2', name: 'Upper Floor' },
      '/ignored-cwd'
    )
    expect(floor2Res.details.id).toBe('floor-2')
    expect(notifyChanged).toHaveBeenLastCalledWith({ spaceId, scenarioId: asBuiltId, floorId: 'floor-2' })

    await callTool(
      tools,
      'spaces_delete_floor',
      { spaceId, scenarioId: asBuiltId, floorId: 'floor-2' },
      '/ignored-cwd'
    )
    expect(notifyChanged).toHaveBeenLastCalledWith({ spaceId, scenarioId: asBuiltId, floorId: 'floor-2' })

    await callTool(
      tools,
      'spaces_upsert_walls',
      {
        spaceId,
        scenarioId: asBuiltId,
        floorId,
        walls: [{ id: 'w-1', start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thicknessMm: 150 }]
      },
      '/ignored-cwd'
    )
    expect(notifyChanged).toHaveBeenLastCalledWith({ spaceId, scenarioId: asBuiltId, floorId })

    const splitRes = await callTool<{ walls: Wall[] }>(
      tools,
      'spaces_split_wall',
      { spaceId, scenarioId: asBuiltId, floorId, wallId: 'w-1', offsetMm: 2000 },
      '/ignored-cwd'
    )
    expect(notifyChanged).toHaveBeenLastCalledWith({ spaceId, scenarioId: asBuiltId, floorId })

    const wallA = splitRes.details.walls[0].id
    await callTool(
      tools,
      'spaces_upsert_openings',
      {
        spaceId,
        scenarioId: asBuiltId,
        floorId,
        openings: [{ id: 'op-1', wallId: wallA, kind: 'door', offsetMm: 200, widthMm: 800, heightMm: 2100 }]
      },
      '/ignored-cwd'
    )
    expect(notifyChanged).toHaveBeenLastCalledWith({ spaceId, scenarioId: asBuiltId, floorId })

    await callTool(
      tools,
      'spaces_delete_openings',
      { spaceId, scenarioId: asBuiltId, floorId, openingIds: ['op-1'] },
      '/ignored-cwd'
    )
    expect(notifyChanged).toHaveBeenLastCalledWith({ spaceId, scenarioId: asBuiltId, floorId })

    await callTool(
      tools,
      'spaces_upsert_rooms',
      {
        spaceId,
        scenarioId: asBuiltId,
        floorId,
        rooms: [
          {
            id: 'rm-1',
            name: 'Living',
            category: 'living',
            polygon: [
              { x: 0, y: 0 },
              { x: 4000, y: 0 },
              { x: 4000, y: 3000 },
              { x: 0, y: 3000 }
            ]
          }
        ]
      },
      '/ignored-cwd'
    )
    expect(notifyChanged).toHaveBeenLastCalledWith({ spaceId, scenarioId: asBuiltId, floorId })

    await callTool(
      tools,
      'spaces_delete_rooms',
      { spaceId, scenarioId: asBuiltId, floorId, roomIds: ['rm-1'] },
      '/ignored-cwd'
    )
    expect(notifyChanged).toHaveBeenLastCalledWith({ spaceId, scenarioId: asBuiltId, floorId })

    await callTool(
      tools,
      'spaces_upsert_utilities',
      {
        spaceId,
        scenarioId: asBuiltId,
        floorId,
        points: [{ id: 'up-1', system: 'electrical', kind: 'switch', x: 500, y: 500, elevationMm: 1100 }]
      },
      '/ignored-cwd'
    )
    expect(notifyChanged).toHaveBeenLastCalledWith({ spaceId, scenarioId: asBuiltId, floorId })

    await callTool(
      tools,
      'spaces_delete_utilities',
      { spaceId, scenarioId: asBuiltId, floorId, pointIds: ['up-1'] },
      '/ignored-cwd'
    )
    expect(notifyChanged).toHaveBeenLastCalledWith({ spaceId, scenarioId: asBuiltId, floorId })

    await callTool(
      tools,
      'spaces_upsert_furniture',
      {
        spaceId,
        scenarioId: asBuiltId,
        floorId,
        items: [{ id: 'fn-1', preset: 'armchair', x: 1000, y: 1000 }]
      },
      '/ignored-cwd'
    )
    expect(notifyChanged).toHaveBeenLastCalledWith({ spaceId, scenarioId: asBuiltId, floorId })

    await callTool(
      tools,
      'spaces_delete_furniture',
      { spaceId, scenarioId: asBuiltId, floorId, itemIds: ['fn-1'] },
      '/ignored-cwd'
    )
    expect(notifyChanged).toHaveBeenLastCalledWith({ spaceId, scenarioId: asBuiltId, floorId })

    await callTool(
      tools,
      'spaces_delete_walls',
      { spaceId, scenarioId: asBuiltId, floorId, wallIds: [wallA] },
      '/ignored-cwd'
    )
    expect(notifyChanged).toHaveBeenLastCalledWith({ spaceId, scenarioId: asBuiltId, floorId })

    const scenRes = await callTool<{ scenarioId: string }>(
      tools,
      'spaces_create_scenario',
      { spaceId, name: 'Alt Plan' },
      '/ignored-cwd'
    )
    const altId = scenRes.details.scenarioId
    expect(notifyChanged).toHaveBeenLastCalledWith({ spaceId, scenarioId: altId })

    await callTool(
      tools,
      'spaces_set_scenario_lock',
      { spaceId, scenarioId: altId, locked: true },
      '/ignored-cwd'
    )
    expect(notifyChanged).toHaveBeenLastCalledWith({ spaceId, scenarioId: altId })

    await callTool(
      tools,
      'spaces_set_scenario_lock',
      { spaceId, scenarioId: altId, locked: false },
      '/ignored-cwd'
    )
    expect(notifyChanged).toHaveBeenLastCalledWith({ spaceId, scenarioId: altId })

    await callTool(
      tools,
      'spaces_delete_scenario',
      { spaceId, scenarioId: altId },
      '/ignored-cwd'
    )
    expect(notifyChanged).toHaveBeenLastCalledWith({ spaceId, scenarioId: altId })

    const scen2Res = await callTool<{ scenarioId: string }>(
      tools,
      'spaces_create_scenario',
      { spaceId, name: 'Promoted Plan' },
      '/ignored-cwd'
    )
    const promotedId = scen2Res.details.scenarioId
    await callTool(
      tools,
      'spaces_promote_scenario',
      { spaceId, scenarioId: promotedId },
      '/ignored-cwd'
    )
    expect(notifyChanged).toHaveBeenLastCalledWith({ spaceId, scenarioId: promotedId })

    const listRes = await callTool<{ count: number; spaces: Array<{ id: string }> }>(
      tools,
      'spaces_list',
      {},
      '/ignored-cwd'
    )
    expect(listRes.isError).toBeFalsy()
    expect(listRes.details.count).toBe(1)
    expect(listRes.details.spaces[0].id).toBe(spaceId)
    // Verify spaces_list content[0].text exposes all scenarios (with flags) and floor summaries to the LLM
    const listTextJson = JSON.parse(listRes.content[0].text) as {
      count: number
      spaces: Array<{
        id: string
        scenarios: Array<{
          id: string
          name: string
          isAsBuilt: boolean
          isLocked?: boolean
          isArchived?: boolean
        }>
        floors: Array<{ id: string; name: string; levelIndex: number }>
      }>
    }
    expect(listTextJson.count).toBe(1)
    expect(listTextJson.spaces[0].id).toBe(spaceId)
    expect(listTextJson.spaces[0].scenarios).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: asBuiltId,
          isAsBuilt: false,
          isLocked: true,
          isArchived: true
        }),
        expect.objectContaining({
          id: promotedId,
          name: 'Promoted Plan',
          isAsBuilt: true
        })
      ])
    )
    expect(listTextJson.spaces[0].floors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: floorId, name: 'Floor 1', levelIndex: 0 })
      ])
    )

    // No-op empty upserts must NOT emit spurious notifyChanged notifications
    const callsBeforeNoOps = notifyChanged.mock.calls.length
    await callTool(
      tools,
      'spaces_upsert_walls',
      { spaceId, scenarioId: promotedId, floorId, walls: [] },
      '/ignored-cwd'
    )
    await callTool(
      tools,
      'spaces_upsert_openings',
      { spaceId, scenarioId: promotedId, floorId, openings: [] },
      '/ignored-cwd'
    )
    await callTool(
      tools,
      'spaces_upsert_rooms',
      { spaceId, scenarioId: promotedId, floorId, rooms: [] },
      '/ignored-cwd'
    )
    await callTool(
      tools,
      'spaces_upsert_utilities',
      { spaceId, scenarioId: promotedId, floorId },
      '/ignored-cwd'
    )
    await callTool(
      tools,
      'spaces_upsert_utilities',
      { spaceId, scenarioId: promotedId, floorId, points: [], runs: [] },
      '/ignored-cwd'
    )
    await callTool(
      tools,
      'spaces_upsert_furniture',
      { spaceId, scenarioId: promotedId, floorId, items: [] },
      '/ignored-cwd'
    )
    expect(notifyChanged).toHaveBeenCalledTimes(callsBeforeNoOps)

    // Test spaces_navigate with mock host navigation bridge (real globalThis.__PIFRAME__ contract)
    const navigateWorkspace = vi.fn().mockResolvedValue({ ok: true, state: { ok: true } })
    ;(globalThis as { __PIFRAME__?: unknown }).__PIFRAME__ = {
      getVaultPath: () => vaultDir,
      navigation: { navigateWorkspace }
    }
    const navRes = await callTool<{
      spaceId?: string | null
      scenarioId?: string | null
      floorId?: string | null
      viewMode?: string
      selection?: { kind: string; id: string } | null
    }>(
      tools,
      'spaces_navigate',
      { spaceId, scenarioId: promotedId, floorId, viewMode: '3d' },
      vaultDir
    )
    expect(navRes.isError).toBeFalsy()
    expect(navRes.details).toMatchObject({
      spaceId,
      scenarioId: promotedId,
      floorId,
      viewMode: '3d'
    })
    expect(navigateWorkspace).toHaveBeenCalledTimes(1)

    // Without host bridge, spaces_navigate fails gracefully
    delete (globalThis as { __PIFRAME__?: unknown }).__PIFRAME__
    const navUnavailable = await callTool<{ reason?: string }>(
      tools,
      'spaces_navigate',
      { spaceId, viewMode: '2d' },
      vaultDir
    )
    expect(navUnavailable.isError).toBe(true)
    expect(navUnavailable.details.reason).toBe('host_unavailable')

    await callTool(tools, 'spaces_delete_space', { spaceId }, '/ignored-cwd')
    expect(notifyChanged).toHaveBeenLastCalledWith({ spaceId })
    expect(notifyChanged).toHaveBeenCalledTimes(22)
  })
})
