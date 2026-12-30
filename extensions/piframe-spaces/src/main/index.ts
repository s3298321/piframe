/**
 * `piframe.main` backend entry for `piframe-spaces`.
 *
 * Registers all `spaces.*` RPC handlers backed by `SpacesStore` and exposes
 * `globalThis.__PIFRAME_SPACES__` for the in-process Pi extension tools.
 */

import {
  computeFloorMeasurements,
  computeScenarioMeasurements
} from '../shared/measurements'
import {
  EVENT_SPACES_CHANGED,
  type Floor,
  type PiframeMainContext,
  type SelectionTarget,
  type SpaceSummary,
  type SpacesActiveContext,
  type SpacesChangedEventPayload,
  type SpacesGlobalBridge,
  type ViewMode
} from '../shared/types'
import {
  SpacesNotFoundError,
  SpacesStore,
  SpacesValidationError,
  type AnnotationInput,
  type CreateScenarioInput,
  type CreateSpaceInput,
  type FurnitureInput,
  type OpeningInput,
  type RoomInput,
  type UpdateScenarioInput,
  type UpdateSpaceInput,
  type UpsertFloorInput,
  type UtilityPointInput,
  type UtilityRunInput,
  type WallInput
} from './store'

const VALID_VIEW_MODES = new Set<ViewMode>(['2d', 'split', '3d'])
const VALID_SELECTION_KINDS = new Set<NonNullable<SelectionTarget>['kind']>([
  'wall',
  'opening',
  'room',
  'utility-point',
  'utility-run',
  'furniture',
  'annotation'
])

declare global {
  // eslint-disable-next-line no-var
  var __PIFRAME_SPACES__: SpacesGlobalBridge | undefined
}

function defaultActiveContext(): SpacesActiveContext {
  return {
    spaceId: null,
    scenarioId: null,
    floorId: null,
    viewMode: 'split',
    selection: null
  }
}

function cloneActiveContext(ctx: SpacesActiveContext): SpacesActiveContext {
  return {
    ...ctx,
    selection: ctx.selection ? { ...ctx.selection } : null
  }
}

function requireObject(params: unknown, methodName: string): Record<string, unknown> {
  if (params === null || typeof params !== 'object' || Array.isArray(params)) {
    throw new SpacesValidationError(`Invalid parameters for "${methodName}": expected an object`)
  }
  return params as Record<string, unknown>
}

function requireString(obj: Record<string, unknown>, field: string): string {
  const value = obj[field]
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new SpacesValidationError(`Missing or invalid "${field}" parameter`)
  }
  return value
}

function optionalString(obj: Record<string, unknown>, field: string): string | undefined {
  const value = obj[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new SpacesValidationError(`Invalid "${field}" parameter: expected string`)
  }
  return value
}

function optionalNullableId(obj: Record<string, unknown>, field: string): string | null {
  const value = obj[field]
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') {
    throw new SpacesValidationError(`Invalid "${field}" parameter: expected string or null`)
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function requireBoolean(obj: Record<string, unknown>, field: string): boolean {
  const value = obj[field]
  if (typeof value !== 'boolean') {
    throw new SpacesValidationError(`Invalid "${field}" parameter: expected boolean`)
  }
  return value
}

function optionalBoolean(obj: Record<string, unknown>, field: string): boolean | undefined {
  const value = obj[field]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') {
    throw new SpacesValidationError(`Invalid "${field}" parameter: expected boolean`)
  }
  return value
}

function requireFiniteNumber(obj: Record<string, unknown>, field: string): number {
  const value = obj[field]
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new SpacesValidationError(`Invalid "${field}" parameter: expected finite number`)
  }
  return value
}

function requireArray(obj: Record<string, unknown>, field: string): unknown[] {
  const value = obj[field]
  if (!Array.isArray(value)) {
    throw new SpacesValidationError(`Field "${field}" must be an array`)
  }
  return value
}

function optionalArray(obj: Record<string, unknown>, field: string): unknown[] | undefined {
  const value = obj[field]
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    throw new SpacesValidationError(`Field "${field}" must be an array`)
  }
  return value
}

function requireStringArray(obj: Record<string, unknown>, field: string): string[] {
  const arr = requireArray(obj, field)
  for (const item of arr) {
    if (typeof item !== 'string' || item.trim().length === 0) {
      throw new SpacesValidationError(`Field "${field}" must contain non-empty strings`)
    }
  }
  return arr as string[]
}

function optionalStringArray(obj: Record<string, unknown>, field: string): string[] | undefined {
  if (obj[field] === undefined) return undefined
  return requireStringArray(obj, field)
}

function requireAssetKind(obj: Record<string, unknown>, field: string): 'trace' | 'model' {
  const value = obj[field]
  if (value !== 'trace' && value !== 'model') {
    throw new SpacesValidationError(`Invalid "${field}" parameter: expected "trace" or "model"`)
  }
  return value
}

function requireViewMode(obj: Record<string, unknown>, field: string): ViewMode {
  const value = obj[field]
  if (typeof value !== 'string' || !VALID_VIEW_MODES.has(value as ViewMode)) {
    throw new SpacesValidationError(`Invalid "${field}" parameter: expected "2d", "split", or "3d"`)
  }
  return value as ViewMode
}

function optionalSelectionTarget(obj: Record<string, unknown>, field: string): SelectionTarget {
  const value = obj[field]
  if (value === undefined || value === null) return null
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new SpacesValidationError(`Invalid "${field}" parameter: expected { kind, id } or null`)
  }
  const rec = value as Record<string, unknown>
  const kind = rec.kind
  if (
    typeof kind !== 'string' ||
    !VALID_SELECTION_KINDS.has(kind as NonNullable<SelectionTarget>['kind'])
  ) {
    throw new SpacesValidationError(`Invalid "${field}.kind" parameter`)
  }
  const id = requireString(rec, 'id')
  return { kind: kind as NonNullable<SelectionTarget>['kind'], id }
}

/**
 * Activates the `piframe-spaces` Electron main backend, registering all `spaces.*`
 * RPC handlers and attaching the `globalThis.__PIFRAME_SPACES__` bridge.
 */
export function activate(ctx: PiframeMainContext): () => void {
  const store = ctx.vaultPath ? new SpacesStore(ctx.vaultPath) : null
  let disposed = false
  let activeContext: SpacesActiveContext = defaultActiveContext()

  const emitChanged = (payload?: SpacesChangedEventPayload): void => {
    if (disposed) return
    if (!payload) {
      ctx.emit(EVENT_SPACES_CHANGED)
      return
    }
    const clean: SpacesChangedEventPayload = {}
    if (payload.spaceId !== undefined) clean.spaceId = payload.spaceId
    if (payload.scenarioId !== undefined) clean.scenarioId = payload.scenarioId
    if (payload.floorId !== undefined) clean.floorId = payload.floorId
    if (Object.keys(clean).length > 0) {
      ctx.emit(EVENT_SPACES_CHANGED, clean)
    } else {
      ctx.emit(EVENT_SPACES_CHANGED)
    }
  }

  const requireStore = (): SpacesStore => {
    if (!store) {
      throw new Error('No vault is currently open.')
    }
    return store
  }

  const clearSelectionIfDeleted = (
    spaceId: string,
    scenarioId: string,
    floorId: string,
    kind: NonNullable<SelectionTarget>['kind'],
    deletedIds: string[]
  ): void => {
    if (
      deletedIds.length > 0 &&
      activeContext.spaceId === spaceId &&
      activeContext.scenarioId === scenarioId &&
      activeContext.floorId === floorId &&
      activeContext.selection?.kind === kind &&
      deletedIds.includes(activeContext.selection.id)
    ) {
      activeContext = { ...activeContext, selection: null }
    }
  }

  const bridge: SpacesGlobalBridge = {
    vaultPath: ctx.vaultPath,
    getActiveContext: () => cloneActiveContext(activeContext),
    notifyChanged: emitChanged
  }
  globalThis.__PIFRAME_SPACES__ = bridge

  // ---------------------------------------------------------------------------
  // Index & Space Lifecycle RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('spaces.getIndex', (): SpaceSummary[] => {
    if (!store) return []
    return store.getIndex()
  })

  ctx.registerRpc('spaces.getSpace', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.getSpace')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = optionalString(rec, 'scenarioId')
    return activeStore.getSpace(spaceId, scenarioId)
  })

  ctx.registerRpc('spaces.createSpace', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.createSpace')
    const created = activeStore.createSpace(rec as unknown as CreateSpaceInput)
    emitChanged({
      spaceId: created.space.id,
      scenarioId: created.scenario.id,
      floorId: created.scenario.floors[0]?.id
    })
    return created
  })

  ctx.registerRpc('spaces.updateSpace', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.updateSpace')
    const spaceId = requireString(rec, 'spaceId')
    const { spaceId: _spaceId, ...patch } = rec
    const updated = activeStore.updateSpace(spaceId, patch as UpdateSpaceInput)
    emitChanged({ spaceId: updated.id })
    return updated
  })

  ctx.registerRpc('spaces.deleteSpace', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.deleteSpace')
    const spaceId = requireString(rec, 'spaceId')
    const result = activeStore.deleteSpace(spaceId)
    if (activeContext.spaceId === spaceId) {
      activeContext = {
        ...activeContext,
        spaceId: null,
        scenarioId: null,
        floorId: null,
        selection: null
      }
    }
    emitChanged({ spaceId })
    return result
  })

  // ---------------------------------------------------------------------------
  // Scenarios, Diff & Measurements RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('spaces.createScenario', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.createScenario')
    const spaceId = requireString(rec, 'spaceId')
    const { spaceId: _spaceId, ...input } = rec
    const created = activeStore.createScenario(spaceId, input as unknown as CreateScenarioInput)
    emitChanged({ spaceId, scenarioId: created.scenario.id })
    return created
  })

  ctx.registerRpc('spaces.updateScenario', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.updateScenario')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    const { spaceId: _spaceId, scenarioId: _scenarioId, ...patch } = rec
    const updated = activeStore.updateScenario(spaceId, scenarioId, patch as UpdateScenarioInput)
    emitChanged({ spaceId, scenarioId })
    return updated
  })

  ctx.registerRpc('spaces.setScenarioLock', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.setScenarioLock')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    const locked = requireBoolean(rec, 'locked')
    const updated = activeStore.setScenarioLock(spaceId, scenarioId, locked)
    emitChanged({ spaceId, scenarioId })
    return updated
  })

  ctx.registerRpc('spaces.promoteScenario', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.promoteScenario')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    const updated = activeStore.promoteScenario(spaceId, scenarioId)
    emitChanged({ spaceId, scenarioId })
    return updated
  })

  ctx.registerRpc('spaces.deleteScenario', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.deleteScenario')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    const result = activeStore.deleteScenario(spaceId, scenarioId)
    if (activeContext.spaceId === spaceId && activeContext.scenarioId === scenarioId) {
      activeContext = {
        ...activeContext,
        scenarioId: null,
        floorId: null,
        selection: null
      }
    }
    emitChanged({ spaceId, scenarioId })
    return result
  })

  ctx.registerRpc('spaces.getScenarioDiff', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.getScenarioDiff')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    return activeStore.getScenarioDiff(spaceId, scenarioId)
  })

  ctx.registerRpc('spaces.getMeasurements', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.getMeasurements')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = optionalString(rec, 'scenarioId')
    const floorId = optionalString(rec, 'floorId')
    const { scenario } = activeStore.getSpace(spaceId, scenarioId)
    if (floorId !== undefined) {
      const floor = scenario.floors.find((f) => f.id === floorId)
      if (!floor) {
        throw new SpacesNotFoundError(`Floor "${floorId}" not found in scenario "${scenario.id}".`)
      }
      return computeFloorMeasurements(floor)
    }
    return computeScenarioMeasurements(scenario)
  })

  // ---------------------------------------------------------------------------
  // Floor RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('spaces.upsertFloor', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.upsertFloor')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    const { spaceId: _spaceId, scenarioId: _scenarioId, ...input } = rec
    const floor = activeStore.upsertFloor(spaceId, scenarioId, input as UpsertFloorInput)
    emitChanged({ spaceId, scenarioId, floorId: floor.id })
    return floor
  })

  ctx.registerRpc('spaces.deleteFloor', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.deleteFloor')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    const floorId = requireString(rec, 'floorId')
    const result = activeStore.deleteFloor(spaceId, scenarioId, floorId)
    if (
      activeContext.spaceId === spaceId &&
      activeContext.scenarioId === scenarioId &&
      activeContext.floorId === floorId
    ) {
      activeContext = { ...activeContext, floorId: null, selection: null }
    }
    emitChanged({ spaceId, scenarioId, floorId })
    return result
  })

  ctx.registerRpc('spaces.replaceFloor', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.replaceFloor')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    const floor = requireObject(rec.floor, 'spaces.replaceFloor.floor') as unknown as Floor
    const replaced = activeStore.replaceFloor(spaceId, scenarioId, floor)
    emitChanged({ spaceId, scenarioId, floorId: replaced.id })
    return replaced
  })

  // ---------------------------------------------------------------------------
  // Wall RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('spaces.upsertWalls', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.upsertWalls')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    const floorId = requireString(rec, 'floorId')
    const walls = requireArray(rec, 'walls') as WallInput[]
    const clampOpenings = optionalBoolean(rec, 'clampOpenings')
    const autoDetectRooms = optionalBoolean(rec, 'autoDetectRooms')
    const opts =
      clampOpenings !== undefined || autoDetectRooms !== undefined
        ? { clampOpenings, autoDetectRooms }
        : undefined
    const result = activeStore.upsertWalls(spaceId, scenarioId, floorId, walls, opts)
    emitChanged({ spaceId, scenarioId, floorId })
    return result
  })

  ctx.registerRpc('spaces.splitWall', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.splitWall')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    const floorId = requireString(rec, 'floorId')
    const wallId = requireString(rec, 'wallId')
    const offsetMm = requireFiniteNumber(rec, 'offsetMm')
    const result = activeStore.splitWall(spaceId, scenarioId, floorId, wallId, offsetMm)
    emitChanged({ spaceId, scenarioId, floorId })
    return result
  })

  ctx.registerRpc('spaces.deleteWalls', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.deleteWalls')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    const floorId = requireString(rec, 'floorId')
    const wallIds = requireStringArray(rec, 'wallIds')
    const result = activeStore.deleteWalls(spaceId, scenarioId, floorId, wallIds)
    clearSelectionIfDeleted(spaceId, scenarioId, floorId, 'wall', result.deletedWallIds)
    clearSelectionIfDeleted(spaceId, scenarioId, floorId, 'opening', result.deletedOpeningIds)
    if (result.deletedWallIds.length > 0) {
      emitChanged({ spaceId, scenarioId, floorId })
    }
    return result
  })

  // ---------------------------------------------------------------------------
  // Opening RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('spaces.upsertOpenings', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.upsertOpenings')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    const floorId = requireString(rec, 'floorId')
    const openings = requireArray(rec, 'openings') as OpeningInput[]
    const result = activeStore.upsertOpenings(spaceId, scenarioId, floorId, openings)
    emitChanged({ spaceId, scenarioId, floorId })
    return result
  })

  ctx.registerRpc('spaces.deleteOpenings', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.deleteOpenings')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    const floorId = requireString(rec, 'floorId')
    const openingIds = requireStringArray(rec, 'openingIds')
    const result = activeStore.deleteOpenings(spaceId, scenarioId, floorId, openingIds)
    clearSelectionIfDeleted(spaceId, scenarioId, floorId, 'opening', result.deletedOpeningIds)
    if (result.deletedOpeningIds.length > 0) {
      emitChanged({ spaceId, scenarioId, floorId })
    }
    return result
  })

  // ---------------------------------------------------------------------------
  // Room RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('spaces.upsertRooms', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.upsertRooms')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    const floorId = requireString(rec, 'floorId')
    const rooms = requireArray(rec, 'rooms') as RoomInput[]
    const result = activeStore.upsertRooms(spaceId, scenarioId, floorId, rooms)
    emitChanged({ spaceId, scenarioId, floorId })
    return result
  })

  ctx.registerRpc('spaces.deleteRooms', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.deleteRooms')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    const floorId = requireString(rec, 'floorId')
    const roomIds = requireStringArray(rec, 'roomIds')
    const result = activeStore.deleteRooms(spaceId, scenarioId, floorId, roomIds)
    clearSelectionIfDeleted(spaceId, scenarioId, floorId, 'room', result.deletedRoomIds)
    if (result.deletedRoomIds.length > 0) {
      emitChanged({ spaceId, scenarioId, floorId })
    }
    return result
  })

  ctx.registerRpc('spaces.detectRooms', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.detectRooms')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    const floorId = requireString(rec, 'floorId')
    const rooms = activeStore.detectAndSyncRooms(spaceId, scenarioId, floorId)
    emitChanged({ spaceId, scenarioId, floorId })
    return rooms
  })

  // ---------------------------------------------------------------------------
  // Utility RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('spaces.upsertUtilities', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.upsertUtilities')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    const floorId = requireString(rec, 'floorId')
    const points = optionalArray(rec, 'points') as UtilityPointInput[] | undefined
    const runs = optionalArray(rec, 'runs') as UtilityRunInput[] | undefined
    const result = activeStore.upsertUtilities(spaceId, scenarioId, floorId, { points, runs })
    emitChanged({ spaceId, scenarioId, floorId })
    return result
  })

  ctx.registerRpc('spaces.deleteUtilities', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.deleteUtilities')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    const floorId = requireString(rec, 'floorId')
    const pointIds = optionalStringArray(rec, 'pointIds')
    const runIds = optionalStringArray(rec, 'runIds')
    const result = activeStore.deleteUtilities(spaceId, scenarioId, floorId, { pointIds, runIds })
    clearSelectionIfDeleted(spaceId, scenarioId, floorId, 'utility-point', result.deletedPointIds)
    clearSelectionIfDeleted(spaceId, scenarioId, floorId, 'utility-run', result.deletedRunIds)
    if (result.deletedPointIds.length > 0 || result.deletedRunIds.length > 0) {
      emitChanged({ spaceId, scenarioId, floorId })
    }
    return result
  })

  // ---------------------------------------------------------------------------
  // Furniture RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('spaces.upsertFurniture', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.upsertFurniture')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    const floorId = requireString(rec, 'floorId')
    const items = requireArray(rec, 'items') as FurnitureInput[]
    const result = activeStore.upsertFurniture(spaceId, scenarioId, floorId, items)
    emitChanged({ spaceId, scenarioId, floorId })
    return result
  })

  ctx.registerRpc('spaces.deleteFurniture', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.deleteFurniture')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    const floorId = requireString(rec, 'floorId')
    const itemIds = requireStringArray(rec, 'itemIds')
    const result = activeStore.deleteFurniture(spaceId, scenarioId, floorId, itemIds)
    clearSelectionIfDeleted(spaceId, scenarioId, floorId, 'furniture', result.deletedFurnitureIds)
    if (result.deletedFurnitureIds.length > 0) {
      emitChanged({ spaceId, scenarioId, floorId })
    }
    return result
  })

  // ---------------------------------------------------------------------------
  // Annotation RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('spaces.upsertAnnotations', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.upsertAnnotations')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    const floorId = requireString(rec, 'floorId')
    const annotations = requireArray(rec, 'annotations') as AnnotationInput[]
    const result = activeStore.upsertAnnotations(spaceId, scenarioId, floorId, annotations)
    emitChanged({ spaceId, scenarioId, floorId })
    return result
  })

  ctx.registerRpc('spaces.deleteAnnotations', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.deleteAnnotations')
    const spaceId = requireString(rec, 'spaceId')
    const scenarioId = requireString(rec, 'scenarioId')
    const floorId = requireString(rec, 'floorId')
    const annotationIds = requireStringArray(rec, 'annotationIds')
    const result = activeStore.deleteAnnotations(spaceId, scenarioId, floorId, annotationIds)
    clearSelectionIfDeleted(spaceId, scenarioId, floorId, 'annotation', result.deletedAnnotationIds)
    if (result.deletedAnnotationIds.length > 0) {
      emitChanged({ spaceId, scenarioId, floorId })
    }
    return result
  })

  // ---------------------------------------------------------------------------
  // Asset RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('spaces.addAsset', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.addAsset')
    const spaceId = requireString(rec, 'spaceId')
    const kind = requireAssetKind(rec, 'kind')
    const filename = requireString(rec, 'filename')
    const base64 = optionalString(rec, 'base64')
    const sourcePath = optionalString(rec, 'sourcePath')
    const result = activeStore.addAsset(spaceId, { kind, filename, base64, sourcePath })
    emitChanged({ spaceId })
    return result
  })

  ctx.registerRpc('spaces.readAsset', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.readAsset')
    const spaceId = requireString(rec, 'spaceId')
    const assetPath = requireString(rec, 'assetPath')
    return activeStore.readAsset(spaceId, assetPath)
  })

  ctx.registerRpc('spaces.deleteAsset', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'spaces.deleteAsset')
    const spaceId = requireString(rec, 'spaceId')
    const assetPath = requireString(rec, 'assetPath')
    const result = activeStore.deleteAsset(spaceId, assetPath)
    if (result.deleted) {
      emitChanged({ spaceId })
    }
    return result
  })

  // ---------------------------------------------------------------------------
  // Active Context RPC
  // ---------------------------------------------------------------------------

  ctx.registerRpc('spaces.setActiveContext', (params): SpacesActiveContext => {
    const rec = requireObject(params, 'spaces.setActiveContext')
    const spaceId = optionalNullableId(rec, 'spaceId')
    const scenarioId = optionalNullableId(rec, 'scenarioId')
    const floorId = optionalNullableId(rec, 'floorId')
    const viewMode = requireViewMode(rec, 'viewMode')
    const selection = optionalSelectionTarget(rec, 'selection')
    activeContext = { spaceId, scenarioId, floorId, viewMode, selection }
    return cloneActiveContext(activeContext)
  })

  return () => {
    disposed = true
    activeContext = defaultActiveContext()
    if (globalThis.__PIFRAME_SPACES__ === bridge) {
      delete globalThis.__PIFRAME_SPACES__
    }
  }
}

export default activate
