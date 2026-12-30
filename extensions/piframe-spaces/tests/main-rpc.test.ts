import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import activate, { activate as namedActivate } from '../src/main/index'
import { SpacesNotFoundError, SpacesScenarioLockedError, SpacesValidationError } from '../src/main/store'
import {
  EVENT_SPACES_CHANGED,
  SPACES_REL_ROOT,
  type BackendRpcHandler,
  type Floor,
  type FloorMeasurements,
  type Opening,
  type PiframeMainContext,
  type Room,
  type ScenarioDiff,
  type ScenarioDocument,
  type ScenarioMeasurements,
  type ScenarioSummary,
  type SpaceRecord,
  type SpaceSummary,
  type SpacesActiveContext,
  type SpacesChangedEventPayload,
  type UtilityPoint,
  type UtilityRun,
  type Wall,
  type FurnitureItem,
  type Annotation
} from '../src/shared/types'

const EXPECTED_RPC_METHODS = [
  'spaces.getIndex',
  'spaces.getSpace',
  'spaces.createSpace',
  'spaces.updateSpace',
  'spaces.deleteSpace',
  'spaces.createScenario',
  'spaces.updateScenario',
  'spaces.setScenarioLock',
  'spaces.promoteScenario',
  'spaces.deleteScenario',
  'spaces.getScenarioDiff',
  'spaces.getMeasurements',
  'spaces.upsertFloor',
  'spaces.deleteFloor',
  'spaces.replaceFloor',
  'spaces.upsertWalls',
  'spaces.splitWall',
  'spaces.deleteWalls',
  'spaces.upsertOpenings',
  'spaces.deleteOpenings',
  'spaces.upsertRooms',
  'spaces.deleteRooms',
  'spaces.detectRooms',
  'spaces.upsertUtilities',
  'spaces.deleteUtilities',
  'spaces.upsertFurniture',
  'spaces.deleteFurniture',
  'spaces.upsertAnnotations',
  'spaces.deleteAnnotations',
  'spaces.addAsset',
  'spaces.readAsset',
  'spaces.deleteAsset',
  'spaces.setActiveContext'
] as const

interface EmittedEvent {
  event: string
  payload?: unknown
}

function createMockContext(vaultPath: string | null): {
  ctx: PiframeMainContext
  handlers: Map<string, BackendRpcHandler>
  events: EmittedEvent[]
  call: <T = unknown>(method: string, params?: unknown) => Promise<T>
  clearEvents: () => void
} {
  const handlers = new Map<string, BackendRpcHandler>()
  const events: EmittedEvent[] = []
  const noop = () => undefined

  const ctx: PiframeMainContext = {
    extensionId: 'piframe-spaces',
    extensionDir: path.resolve(import.meta.dirname, '..'),
    vaultPath,
    registerRpc: (method, handler) => {
      handlers.set(method, handler)
    },
    emit: (event, payload) => {
      events.push({ event, payload })
    },
    settings: {
      getAll: () => ({}),
      get: () => undefined,
      set: noop,
      delete: noop,
      reset: noop
    },
    services: {
      register: () => noop,
      has: () => false,
      list: () => [],
      call: async () => {
        throw new Error('Unexpected service call')
      },
      onChanged: () => noop
    },
    fileLayer: {
      getStatus: () => ({
        registered: false,
        extensionId: null,
        label: null,
        initialized: false,
        locked: false,
        promptEntryUrl: null,
        protectedFileCount: 0
      }),
      onStatusChanged: () => noop,
      lock: noop
    },
    registerFileTreeContextActions: () => noop
  }

  return {
    ctx,
    handlers,
    events,
    call: async <T = unknown>(method: string, params?: unknown): Promise<T> => {
      const handler = handlers.get(method)
      if (!handler) throw new Error(`RPC not registered: ${method}`)
      return (await handler(params)) as T
    },
    clearEvents: () => {
      events.length = 0
    }
  }
}

const tempDirs: string[] = []
const disposers: Array<() => void> = []

function makeTempVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-spaces-rpc-'))
  tempDirs.push(dir)
  return dir
}

function trackDispose(dispose: () => void): () => void {
  disposers.push(dispose)
  return dispose
}

afterEach(() => {
  while (disposers.length > 0) {
    disposers.pop()!()
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

// Minimal 1x1 transparent PNG
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

describe('piframe-spaces main backend RPCs & global bridge', () => {
  it('exports activate as both named and default export and registers all 33 RPCs', () => {
    expect(activate).toBe(namedActivate)
    const vaultPath = makeTempVault()
    const mock = createMockContext(vaultPath)
    trackDispose(activate(mock.ctx))

    for (const method of EXPECTED_RPC_METHODS) {
      expect(mock.handlers.has(method), `Expected RPC ${method}`).toBe(true)
    }
    expect(mock.handlers.size).toBe(EXPECTED_RPC_METHODS.length)
    expect(globalThis.__PIFRAME_SPACES__?.vaultPath).toBe(vaultPath)
  })

  it('returns [] lazily on empty vault without creating data files', async () => {
    const vaultPath = makeTempVault()
    const mock = createMockContext(vaultPath)
    trackDispose(activate(mock.ctx))

    const index = await mock.call<SpaceSummary[]>('spaces.getIndex')
    expect(index).toEqual([])
    expect(fs.existsSync(path.join(vaultPath, SPACES_REL_ROOT))).toBe(false)
    expect(mock.events).toEqual([])
  })

  it('handles null vaultPath gracefully for getIndex and rejects mutations', async () => {
    const mock = createMockContext(null)
    trackDispose(activate(mock.ctx))

    expect(globalThis.__PIFRAME_SPACES__?.vaultPath).toBeNull()
    expect(await mock.call<SpaceSummary[]>('spaces.getIndex')).toEqual([])
    await expect(mock.call('spaces.createSpace', { name: 'Orphan' })).rejects.toThrow(
      'No vault is currently open.'
    )
  })

  it('runs full end-to-end flow: space, walls, openings, rooms, splitWall, lock, diff, measurements, utilities, furniture, annotations, assets', async () => {
    const vaultPath = makeTempVault()
    const mock = createMockContext(vaultPath)
    trackDispose(activate(mock.ctx))

    // Create space
    const created = await mock.call<{ space: SpaceRecord; scenario: ScenarioDocument }>(
      'spaces.createSpace',
      { name: 'Main Apartment', kind: 'apartment', defaultCeilingHeightMm: 2800 }
    )
    const spaceId = created.space.id
    const asBuiltId = created.scenario.id
    const floorId = created.scenario.floors[0].id

    expect(mock.events).toHaveLength(1)
    expect(mock.events[0].event).toBe(EVENT_SPACES_CHANGED)
    expect(mock.events[0].payload).toMatchObject({ spaceId, scenarioId: asBuiltId })
    expect((mock.events[0].payload as SpacesChangedEventPayload).floorId).toBe(floorId)
    mock.clearEvents()

    // Update space
    const updatedSpace = await mock.call<SpaceRecord>('spaces.updateSpace', {
      spaceId,
      name: 'Main Apt Renovated',
      address: '123 Main St',
      northAngleDeg: 15
    })
    expect(updatedSpace.name).toBe('Main Apt Renovated')
    expect(updatedSpace.address).toBe('123 Main St')
    expect(mock.events).toEqual([{ event: EVENT_SPACES_CHANGED, payload: { spaceId } }])
    mock.clearEvents()

    // getIndex & getSpace
    expect(await mock.call<SpaceSummary[]>('spaces.getIndex')).toHaveLength(1)
    const fetched = await mock.call<{ space: SpaceRecord; scenario: ScenarioDocument }>(
      'spaces.getSpace',
      { spaceId }
    )
    expect(fetched.space.name).toBe('Main Apt Renovated')

    // Upsert perimeter walls (4000 x 3000 mm rectangle) with autoDetectRooms
    const wallRes = await mock.call<{
      walls: Wall[]
      openings: Opening[]
      utilityPoints: UtilityPoint[]
      rooms: Room[]
    }>('spaces.upsertWalls', {
      spaceId,
      scenarioId: asBuiltId,
      floorId,
      autoDetectRooms: true,
      walls: [
        {
          id: 'wall-north',
          start: { x: 0, y: 0 },
          end: { x: 4000, y: 0 },
          thicknessMm: 200,
          core: { material: 'reinforced-concrete', loadBearing: true }
        },
        {
          id: 'wall-east',
          start: { x: 4000, y: 0 },
          end: { x: 4000, y: 3000 },
          thicknessMm: 200,
          core: { material: 'brick', loadBearing: false }
        },
        {
          id: 'wall-south',
          start: { x: 4000, y: 3000 },
          end: { x: 0, y: 3000 },
          thicknessMm: 200,
          core: { material: 'brick', loadBearing: false }
        },
        {
          id: 'wall-west',
          start: { x: 0, y: 3000 },
          end: { x: 0, y: 0 },
          thicknessMm: 200,
          core: { material: 'brick', loadBearing: false }
        }
      ]
    })
    expect(wallRes.walls).toHaveLength(4)
    expect(wallRes.rooms).toHaveLength(1)
    expect(mock.events).toEqual([
      { event: EVENT_SPACES_CHANGED, payload: { spaceId, scenarioId: asBuiltId, floorId } }
    ])
    mock.clearEvents()

    // Upsert opening (window on wall-north)
    const openings = await mock.call<Opening[]>('spaces.upsertOpenings', {
      spaceId,
      scenarioId: asBuiltId,
      floorId,
      openings: [
        {
          id: 'op-win',
          wallId: 'wall-north',
          kind: 'window',
          offsetMm: 400,
          widthMm: 1000,
          heightMm: 1200,
          sillHeightMm: 900
        }
      ]
    })
    expect(openings).toHaveLength(1)
    expect(mock.events[0]).toEqual({
      event: EVENT_SPACES_CHANGED,
      payload: { spaceId, scenarioId: asBuiltId, floorId }
    })
    mock.clearEvents()

    // Upsert utilities (wall-mounted outlet on wall-north + a 3D cable run)
    const utilRes = await mock.call<{ utilityPoints: UtilityPoint[]; utilityRuns: UtilityRun[] }>(
      'spaces.upsertUtilities',
      {
        spaceId,
        scenarioId: asBuiltId,
        floorId,
        points: [
          {
            id: 'up-out',
            system: 'electrical',
            kind: 'outlet',
            wallId: 'wall-north',
            wallSide: 'right',
            wallOffsetMm: 3000,
            elevationMm: 300,
            label: 'North Outlet'
          }
        ],
        runs: [
          {
            id: 'ur-main',
            system: 'electrical',
            kind: 'power-cable',
            mounting: 'in-wall',
            points: [
              { x: 0, y: 0, elevationMm: 300 },
              { x: 3000, y: 0, elevationMm: 300 }
            ]
          }
        ]
      }
    )
    expect(utilRes.utilityPoints).toHaveLength(1)
    expect(utilRes.utilityRuns).toHaveLength(1)
    mock.clearEvents()

    // Upsert rooms (rename detected room)
    const existingRoom = wallRes.rooms[0]
    const updatedRooms = await mock.call<Room[]>('spaces.upsertRooms', {
      spaceId,
      scenarioId: asBuiltId,
      floorId,
      rooms: [{ id: existingRoom.id, name: 'Living Room', category: 'living' }]
    })
    expect(updatedRooms[0].name).toBe('Living Room')
    mock.clearEvents()

    // Detect rooms helper
    const redetected = await mock.call<Room[]>('spaces.detectRooms', {
      spaceId,
      scenarioId: asBuiltId,
      floorId
    })
    expect(redetected[0].name).toBe('Living Room')
    expect(mock.events[0]).toEqual({
      event: EVENT_SPACES_CHANGED,
      payload: { spaceId, scenarioId: asBuiltId, floorId }
    })
    mock.clearEvents()

    // Upsert furniture & annotations
    const furniture = await mock.call<FurnitureItem[]>('spaces.upsertFurniture', {
      spaceId,
      scenarioId: asBuiltId,
      floorId,
      items: [{ id: 'furn-sofa', preset: 'sofa', x: 2000, y: 1500 }]
    })
    expect(furniture).toHaveLength(1)

    const annotations = await mock.call<Annotation[]>('spaces.upsertAnnotations', {
      spaceId,
      scenarioId: asBuiltId,
      floorId,
      annotations: [{ id: 'ann-1', kind: 'note', x: 500, y: 500, text: 'Measure sill again' }]
    })
    expect(annotations).toHaveLength(1)
    mock.clearEvents()

    // Measurements (full scenario + single floor)
    const scenMeas = await mock.call<ScenarioMeasurements>('spaces.getMeasurements', {
      spaceId,
      scenarioId: asBuiltId
    })
    expect(scenMeas.spaceId).toBe(spaceId)
    expect(scenMeas.scenarioId).toBe(asBuiltId)
    expect(scenMeas.totalNetFloorAreaSqMm).toBeGreaterThan(0)
    expect(scenMeas.utilityRunLengths[0].lengthMm).toBe(3000)

    const floorMeas = await mock.call<FloorMeasurements>('spaces.getMeasurements', {
      spaceId,
      scenarioId: asBuiltId,
      floorId
    })
    expect(floorMeas.floorId).toBe(floorId)
    expect(floorMeas.wallCount).toBe(4)
    expect(floorMeas.openingCount).toBe(1)
    expect(floorMeas.utilityPointCount).toBe(1)
    expect(floorMeas.furnitureCount).toBe(1)

    await expect(
      mock.call('spaces.getMeasurements', { spaceId, scenarioId: asBuiltId, floorId: 'floor-missing' })
    ).rejects.toThrow(SpacesNotFoundError)

    // Add & read asset
    const addedAsset = await mock.call<{ assetPath: string; bytes: number; mimeType: string }>(
      'spaces.addAsset',
      {
        spaceId,
        kind: 'trace',
        filename: 'plan.png',
        base64: SAMPLE_PNG_BASE64
      }
    )
    expect(addedAsset.assetPath).toMatch(/^assets\/trace-[a-f0-9]+\.png$/)
    expect(addedAsset.mimeType).toBe('image/png')
    expect(mock.events).toEqual([{ event: EVENT_SPACES_CHANGED, payload: { spaceId } }])
    mock.clearEvents()

    const readAsset = await mock.call<{ base64: string; mimeType: string; bytes: number }>(
      'spaces.readAsset',
      { spaceId, assetPath: addedAsset.assetPath }
    )
    expect(readAsset.base64).toBe(SAMPLE_PNG_BASE64)
    expect(readAsset.bytes).toBe(addedAsset.bytes)

    // Attach trace asset to floor via upsertFloor and confirm deleteAsset keeps referenced asset
    await mock.call<Floor>('spaces.upsertFloor', {
      spaceId,
      scenarioId: asBuiltId,
      id: floorId,
      traceUnderlay: {
        assetPath: addedAsset.assetPath,
        filename: 'plan.png',
        naturalWidthPx: 1,
        naturalHeightPx: 1,
        originXMm: 0,
        originYMm: 0,
        scaleMmPerPx: 10,
        rotationDeg: 0,
        opacity: 0.5,
        visible: true,
        locked: false
      }
    })
    mock.clearEvents()

    const kept = await mock.call<{ deleted: boolean; keptBecauseReferenced?: boolean }>(
      'spaces.deleteAsset',
      { spaceId, assetPath: addedAsset.assetPath }
    )
    expect(kept).toEqual({ deleted: false, keptBecauseReferenced: true })
    expect(mock.events).toEqual([])

    // Branch scenario from As-Built, then lock As-Built
    const branched = await mock.call<{ space: SpaceRecord; scenario: ScenarioDocument }>(
      'spaces.createScenario',
      { spaceId, name: 'Open North Wall' }
    )
    const renoId = branched.scenario.id
    expect(mock.events).toEqual([
      { event: EVENT_SPACES_CHANGED, payload: { spaceId, scenarioId: renoId } }
    ])
    mock.clearEvents()

    const lockedSummary = await mock.call<ScenarioSummary>('spaces.setScenarioLock', {
      spaceId,
      scenarioId: asBuiltId,
      locked: true
    })
    expect(lockedSummary.isLocked).toBe(true)
    expect(mock.events).toEqual([
      { event: EVENT_SPACES_CHANGED, payload: { spaceId, scenarioId: asBuiltId } }
    ])
    mock.clearEvents()

    // Editing locked As-Built must reject with SpacesScenarioLockedError
    await expect(
      mock.call('spaces.upsertAnnotations', {
        spaceId,
        scenarioId: asBuiltId,
        floorId,
        annotations: [{ kind: 'note', x: 1, y: 1, text: 'Blocked' }]
      })
    ).rejects.toThrow(SpacesScenarioLockedError)

    // Split load-bearing wall-north in reno scenario and verify re-hosting + lineage
    const splitRes = await mock.call<{
      walls: Wall[]
      openings: Opening[]
      utilityPoints: UtilityPoint[]
    }>('spaces.splitWall', {
      spaceId,
      scenarioId: renoId,
      floorId,
      wallId: 'wall-north',
      offsetMm: 2000
    })
    expect(splitRes.walls).toHaveLength(2)
    expect(splitRes.walls[0].splitFromWallId).toBe('wall-north')
    expect(splitRes.walls[1].splitFromWallId).toBe('wall-north')
    expect(splitRes.openings[0].wallId).toBe(splitRes.walls[0].id)
    expect(splitRes.utilityPoints[0].wallId).toBe(splitRes.walls[1].id)
    expect(mock.events).toEqual([
      { event: EVENT_SPACES_CHANGED, payload: { spaceId, scenarioId: renoId, floorId } }
    ])
    mock.clearEvents()

    // Diff immediately after finish-preserving split should NOT flag demolition
    const splitDiff = await mock.call<ScenarioDiff>('spaces.getScenarioDiff', {
      spaceId,
      scenarioId: renoId
    })
    expect(splitDiff.loadBearingAlert).toBe(false)

    // Delete second child wall (partial demolition of load-bearing wall!)
    await mock.call('spaces.setActiveContext', {
      spaceId,
      scenarioId: renoId,
      floorId,
      viewMode: '3d',
      selection: { kind: 'wall', id: splitRes.walls[1].id }
    })
    const delWallRes = await mock.call<{
      deletedWallIds: string[]
      deletedOpeningIds: string[]
      detachedUtilityPointIds: string[]
    }>('spaces.deleteWalls', {
      spaceId,
      scenarioId: renoId,
      floorId,
      wallIds: [splitRes.walls[1].id]
    })
    expect(delWallRes.deletedWallIds).toEqual([splitRes.walls[1].id])
    expect(delWallRes.detachedUtilityPointIds).toEqual(['up-out'])
    expect(globalThis.__PIFRAME_SPACES__?.getActiveContext().selection).toBeNull()

    const demoDiff = await mock.call<ScenarioDiff>('spaces.getScenarioDiff', {
      spaceId,
      scenarioId: renoId
    })
    expect(demoDiff.loadBearingAlert).toBe(true)

    // Delete remaining entity types
    await mock.call('spaces.deleteOpenings', {
      spaceId,
      scenarioId: renoId,
      floorId,
      openingIds: ['op-win']
    })
    await mock.call('spaces.deleteUtilities', {
      spaceId,
      scenarioId: renoId,
      floorId,
      pointIds: ['up-out'],
      runIds: ['ur-main']
    })
    await mock.call('spaces.deleteFurniture', {
      spaceId,
      scenarioId: renoId,
      floorId,
      itemIds: ['furn-sofa']
    })
    await mock.call('spaces.deleteAnnotations', {
      spaceId,
      scenarioId: renoId,
      floorId,
      annotationIds: ['ann-1']
    })
    await mock.call('spaces.deleteRooms', {
      spaceId,
      scenarioId: renoId,
      floorId,
      roomIds: [existingRoom.id]
    })

    // Add second floor, replace it, then delete it
    const floor2 = await mock.call<Floor>('spaces.upsertFloor', {
      spaceId,
      scenarioId: renoId,
      name: 'Second Floor',
      levelIndex: 1
    })
    const replacedFloor2 = await mock.call<Floor>('spaces.replaceFloor', {
      spaceId,
      scenarioId: renoId,
      floor: { ...floor2, name: 'Mezzanine' }
    })
    expect(replacedFloor2.name).toBe('Mezzanine')
    await mock.call('spaces.deleteFloor', {
      spaceId,
      scenarioId: renoId,
      floorId: floor2.id
    })

    // Update scenario metadata
    const renamedScen = await mock.call<ScenarioSummary>('spaces.updateScenario', {
      spaceId,
      scenarioId: renoId,
      name: 'Open Plan Final'
    })
    expect(renamedScen.name).toBe('Open Plan Final')

    // Promote scenario (archives old As-Built)
    const promoted = await mock.call<SpaceRecord>('spaces.promoteScenario', {
      spaceId,
      scenarioId: renoId
    })
    expect(promoted.asBuiltScenarioId).toBe(renoId)
    expect(promoted.scenarios.find((s) => s.id === asBuiltId)?.isArchived).toBe(true)

    // Create another temp scenario and delete it while selected
    const tempScen = await mock.call<{ space: SpaceRecord; scenario: ScenarioDocument }>(
      'spaces.createScenario',
      { spaceId, name: 'Scratch' }
    )
    await mock.call('spaces.setActiveContext', {
      spaceId,
      scenarioId: tempScen.scenario.id,
      floorId,
      viewMode: '2d',
      selection: null
    })
    mock.clearEvents()
    await mock.call('spaces.deleteScenario', { spaceId, scenarioId: tempScen.scenario.id })
    expect(globalThis.__PIFRAME_SPACES__?.getActiveContext().scenarioId).toBeNull()
    expect(mock.events).toEqual([
      { event: EVENT_SPACES_CHANGED, payload: { spaceId, scenarioId: tempScen.scenario.id } }
    ])

    // Unreference asset & delete space
    await mock.call('spaces.deleteSpace', { spaceId })
    expect(globalThis.__PIFRAME_SPACES__?.getActiveContext().spaceId).toBeNull()
    expect(await mock.call<SpaceSummary[]>('spaces.getIndex')).toEqual([])
  })

  it('deletes an unreferenced asset and emits EVENT_SPACES_CHANGED', async () => {
    const vaultPath = makeTempVault()
    const mock = createMockContext(vaultPath)
    trackDispose(activate(mock.ctx))

    const { space } = await mock.call<{ space: SpaceRecord; scenario: ScenarioDocument }>(
      'spaces.createSpace',
      { name: 'Asset Test' }
    )
    const added = await mock.call<{ assetPath: string }>('spaces.addAsset', {
      spaceId: space.id,
      kind: 'trace',
      filename: 'scratch.png',
      base64: SAMPLE_PNG_BASE64
    })
    mock.clearEvents()

    const del = await mock.call<{ deleted: boolean }>('spaces.deleteAsset', {
      spaceId: space.id,
      assetPath: added.assetPath
    })
    expect(del).toEqual({ deleted: true })
    expect(mock.events).toEqual([{ event: EVENT_SPACES_CHANGED, payload: { spaceId: space.id } }])
  })

  it('updates activeContext without emitting and defensively clones returned state', async () => {
    const vaultPath = makeTempVault()
    const mock = createMockContext(vaultPath)
    trackDispose(activate(mock.ctx))

    const ctxResult = await mock.call<SpacesActiveContext>('spaces.setActiveContext', {
      spaceId: 'space-1',
      scenarioId: 'scen-1',
      floorId: 'floor-1',
      viewMode: 'split',
      selection: { kind: 'furniture', id: 'furn-1' }
    })

    expect(ctxResult).toEqual({
      spaceId: 'space-1',
      scenarioId: 'scen-1',
      floorId: 'floor-1',
      viewMode: 'split',
      selection: { kind: 'furniture', id: 'furn-1' }
    })
    expect(mock.events).toEqual([])

    const bridgeCtx = globalThis.__PIFRAME_SPACES__!.getActiveContext()
    expect(bridgeCtx).toEqual(ctxResult)

    // Mutating returned snapshot must not mutate stored context
    bridgeCtx.spaceId = 'tampered'
    if (bridgeCtx.selection) bridgeCtx.selection.id = 'tampered'
    expect(globalThis.__PIFRAME_SPACES__!.getActiveContext()).toEqual({
      spaceId: 'space-1',
      scenarioId: 'scen-1',
      floorId: 'floor-1',
      viewMode: 'split',
      selection: { kind: 'furniture', id: 'furn-1' }
    })

    // notifyChanged passes through payload
    globalThis.__PIFRAME_SPACES__!.notifyChanged({ spaceId: 'space-1', floorId: 'floor-1' })
    expect(mock.events).toEqual([
      { event: EVENT_SPACES_CHANGED, payload: { spaceId: 'space-1', floorId: 'floor-1' } }
    ])
  })

  it('validates invalid RPC parameters with SpacesValidationError', async () => {
    const vaultPath = makeTempVault()
    const mock = createMockContext(vaultPath)
    trackDispose(activate(mock.ctx))

    await expect(mock.call('spaces.createSpace', null)).rejects.toThrow(SpacesValidationError)
    await expect(mock.call('spaces.getSpace', {})).rejects.toThrow(SpacesValidationError)
    await expect(
      mock.call('spaces.setScenarioLock', { spaceId: 's', scenarioId: 'sc', locked: 'yes' })
    ).rejects.toThrow(SpacesValidationError)
    await expect(
      mock.call('spaces.upsertWalls', { spaceId: 's', scenarioId: 'sc', floorId: 'f', walls: 'bad' })
    ).rejects.toThrow(SpacesValidationError)
    await expect(
      mock.call('spaces.splitWall', {
        spaceId: 's',
        scenarioId: 'sc',
        floorId: 'f',
        wallId: 'w',
        offsetMm: Number.NaN
      })
    ).rejects.toThrow(SpacesValidationError)
    await expect(
      mock.call('spaces.deleteWalls', {
        spaceId: 's',
        scenarioId: 'sc',
        floorId: 'f',
        wallIds: [123]
      })
    ).rejects.toThrow(SpacesValidationError)
    await expect(
      mock.call('spaces.addAsset', { spaceId: 's', kind: 'video', filename: 'clip.mp4' })
    ).rejects.toThrow(SpacesValidationError)
    await expect(
      mock.call('spaces.setActiveContext', { viewMode: 'iso' })
    ).rejects.toThrow(SpacesValidationError)
    await expect(
      mock.call('spaces.setActiveContext', {
        viewMode: '2d',
        selection: { kind: 'bogus', id: 'x' }
      })
    ).rejects.toThrow(SpacesValidationError)
  })

  it('cleans up globalThis.__PIFRAME_SPACES__ and suppresses emissions after dispose', async () => {
    const vaultPath = makeTempVault()
    const mock = createMockContext(vaultPath)
    const dispose = activate(mock.ctx)
    const bridge = globalThis.__PIFRAME_SPACES__!

    expect(bridge).toBeDefined()
    dispose()

    expect(globalThis.__PIFRAME_SPACES__).toBeUndefined()
    bridge.notifyChanged({ spaceId: 'after-dispose' })
    await mock.call('spaces.createSpace', { name: 'After Dispose' })
    expect(mock.events).toEqual([])
  })

  it('does not delete a newer activation bridge when an old disposer runs', () => {
    const vaultA = makeTempVault()
    const vaultB = makeTempVault()
    const mockA = createMockContext(vaultA)
    const mockB = createMockContext(vaultB)

    const disposeA = activate(mockA.ctx)
    const disposeB = trackDispose(activate(mockB.ctx))
    const bridgeB = globalThis.__PIFRAME_SPACES__

    disposeA()
    expect(globalThis.__PIFRAME_SPACES__).toBe(bridgeB)
    expect(globalThis.__PIFRAME_SPACES__?.vaultPath).toBe(vaultB)

    disposeB()
    expect(globalThis.__PIFRAME_SPACES__).toBeUndefined()
  })
})
