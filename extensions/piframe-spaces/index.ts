/**
 * Standard Pi extension entry for `piframe-spaces`.
 *
 * Bundles `SpacesStore`, shared measurement/diff/catalog modules, and
 * `@piframe/navigation` into a single zero-runtime-dependency ESM file
 * (`dist/piframe/pi-extension.mjs`) so it runs identically inside:
 * - `piframe` desktop app (live active context + UI refresh via `globalThis.__PIFRAME_SPACES__`)
 * - vanilla `pi` CLI / TUI (reads/writes `<cwd>/.pi/piframe-extension-data/piframe-spaces/`)
 */

import {
  createWorkspaceNavigationTool,
  type NavigationToolContext,
  type NavigationToolDefinition,
  type NavigationToolResult
} from '@piframe/navigation'
import {
  SpacesArchivedError,
  SpacesConflictError,
  SpacesNotFoundError,
  SpacesScenarioLockedError,
  SpacesStore,
  SpacesValidationError,
  type CreateScenarioInput,
  type CreateSpaceInput,
  type FurnitureInput,
  type OpeningInput,
  type RoomInput,
  type UpdateSpaceInput,
  type UpsertFloorInput,
  type UtilityPointInput,
  type UtilityRunInput,
  type WallInput
} from './src/main/store'
import {
  FLOOR_MATERIAL_SPECS,
  FURNITURE_CATALOG,
  SURFACE_MATERIAL_SPECS,
  UTILITY_POINT_SPECS,
  UTILITY_RUN_SPECS,
  WALL_CORE_SPECS
} from './src/shared/catalog'
import {
  computeFloorMeasurements,
  computeScenarioMeasurements
} from './src/shared/measurements'
import type {
  FloorMeasurements,
  ScenarioMeasurements,
  SelectionTarget,
  SpacesChangedEventPayload,
  SpacesGlobalBridge,
  SpacesNavigationPayload,
  ViewMode
} from './src/shared/types'

export type PiToolContext = NavigationToolContext
export type PiToolResult<TDetails = unknown> = NavigationToolResult<TDetails>
export type PiToolDefinition<TParams = any, TDetails = unknown> = NavigationToolDefinition<
  TParams,
  TDetails
>

export interface PiExtensionAPI {
  registerTool: (tool: PiToolDefinition) => void
}

const SPACE_KINDS = ['apartment', 'house', 'building', 'office', 'other'] as const
const WALL_CORE_MATERIALS = Object.keys(WALL_CORE_SPECS)
const SURFACE_MATERIALS = Object.keys(SURFACE_MATERIAL_SPECS)
const FLOOR_MATERIALS = Object.keys(FLOOR_MATERIAL_SPECS)
const OPENING_KINDS = [
  'door',
  'double-door',
  'sliding-door',
  'pocket-door',
  'window',
  'floor-window',
  'archway'
] as const
const ROOM_CATEGORIES = [
  'living',
  'bedroom',
  'kitchen',
  'bathroom',
  'hallway',
  'office',
  'dining',
  'balcony',
  'storage',
  'utility',
  'other'
] as const
const UTILITY_SYSTEMS = ['electrical', 'plumbing', 'hvac', 'lighting', 'network'] as const
const UTILITY_POINT_KINDS = Object.keys(UTILITY_POINT_SPECS)
const UTILITY_RUN_KINDS = Object.keys(UTILITY_RUN_SPECS)
const UTILITY_MOUNTINGS = ['in-wall', 'under-floor', 'in-ceiling', 'surface'] as const
const FURNITURE_CATEGORIES = [
  'seating',
  'sleeping',
  'tables',
  'storage',
  'kitchen',
  'bathroom',
  'appliances',
  'lighting',
  'decor',
  'custom'
] as const
const FURNITURE_PRESETS = Object.keys(FURNITURE_CATALOG)
const FURNITURE_MATERIALS = [
  'wood',
  'fabric',
  'leather',
  'metal',
  'glass',
  'ceramic',
  'stone',
  'plastic',
  'matte'
] as const
const VIEW_MODES = ['2d', 'split', '3d'] as const
const SELECTION_KINDS = [
  'wall',
  'opening',
  'room',
  'utility-point',
  'utility-run',
  'furniture',
  'annotation'
] as const

const VALID_VIEW_MODES = new Set<ViewMode>(VIEW_MODES)
const VALID_SELECTION_KINDS = new Set<NonNullable<SelectionTarget>['kind']>(SELECTION_KINDS)

const POINT_2D_SCHEMA = {
  type: 'object',
  properties: {
    x: { type: 'number', description: 'X coordinate in millimeters.' },
    y: { type: 'number', description: 'Y coordinate in millimeters.' }
  },
  required: ['x', 'y'],
  additionalProperties: false
}

const POINT_3D_SCHEMA = {
  type: 'object',
  properties: {
    x: { type: 'number', description: 'X coordinate in millimeters.' },
    y: { type: 'number', description: 'Y coordinate in millimeters.' },
    elevationMm: { type: 'number', description: 'Elevation relative to floor finish in millimeters.' }
  },
  required: ['x', 'y', 'elevationMm'],
  additionalProperties: false
}

const SURFACE_FINISH_SCHEMA = {
  type: 'object',
  properties: {
    material: { type: 'string', enum: SURFACE_MATERIALS, description: 'Surface material.' },
    color: { type: 'string', description: 'Hex color string (e.g. "#f0ede6").' },
    notes: { type: 'string', description: 'Optional finish notes.' }
  },
  additionalProperties: false
}

const FLOOR_FINISH_SCHEMA = {
  type: 'object',
  properties: {
    material: { type: 'string', enum: FLOOR_MATERIALS, description: 'Flooring material.' },
    color: { type: 'string', description: 'Hex color string (e.g. "#c4a484").' },
    notes: { type: 'string', description: 'Optional flooring notes.' }
  },
  additionalProperties: false
}

const WALL_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Optional stable wall ID; omit to create a new wall.' },
    splitFromWallId: {
      type: ['string', 'null'],
      description: 'Optional root As-Built wall ID when preserving split lineage.'
    },
    start: POINT_2D_SCHEMA,
    end: POINT_2D_SCHEMA,
    thicknessMm: { type: 'number', exclusiveMinimum: 0, description: 'Wall thickness in mm (e.g. 200-250 load-bearing, 100-120 partition).' },
    heightMm: { type: ['number', 'null'], description: 'Optional wall height override in mm; null inherits floor ceilingHeightMm.' },
    baseElevationMm: { type: ['number', 'null'], description: 'Optional base elevation offset in mm.' },
    core: {
      type: 'object',
      properties: {
        material: { type: 'string', enum: WALL_CORE_MATERIALS },
        loadBearing: { type: 'boolean' },
        fireRated: { type: 'boolean' },
        notes: { type: 'string' }
      },
      additionalProperties: false
    },
    leftFinish: SURFACE_FINISH_SCHEMA,
    rightFinish: SURFACE_FINISH_SCHEMA,
    notes: { type: ['string', 'null'] }
  },
  additionalProperties: false
}

const OPENING_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Optional stable opening ID; omit to create.' },
    wallId: { type: 'string', description: 'Host wall ID (required for new openings).' },
    kind: { type: 'string', enum: OPENING_KINDS },
    offsetMm: { type: 'number', minimum: 0, description: 'Distance from wall start to opening start in mm.' },
    widthMm: { type: 'number', exclusiveMinimum: 0, description: 'Opening width in mm (e.g. 800-900 door, 1200 window).' },
    heightMm: { type: 'number', exclusiveMinimum: 0, description: 'Opening height in mm (e.g. 2100 door, 1400 window).' },
    sillHeightMm: { type: 'number', minimum: 0, description: 'Sill height from floor in mm (0 for doors, ~900 for windows).' },
    swingSide: { type: ['string', 'null'], enum: ['left', 'right', null] },
    hingeEnd: { type: ['string', 'null'], enum: ['start', 'end', null] },
    frameColor: { type: ['string', 'null'] },
    notes: { type: ['string', 'null'] }
  },
  additionalProperties: false
}

const ROOM_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Optional stable room ID; omit to create.' },
    name: { type: 'string', description: 'Room display name (e.g. "Living Room").' },
    category: { type: 'string', enum: ROOM_CATEGORIES },
    polygon: {
      type: 'array',
      minItems: 3,
      items: POINT_2D_SCHEMA,
      description: 'Ordered polygon vertices in mm.'
    },
    floorFinish: FLOOR_FINISH_SCHEMA,
    ceilingFinish: SURFACE_FINISH_SCHEMA,
    ceilingHeightMm: { type: ['number', 'null'], description: 'Optional ceiling height override in mm.' },
    notes: { type: ['string', 'null'] }
  },
  additionalProperties: false
}

const UTILITY_POINT_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Optional stable utility point ID.' },
    system: { type: 'string', enum: UTILITY_SYSTEMS },
    kind: { type: 'string', enum: UTILITY_POINT_KINDS },
    x: { type: 'number', description: 'X coordinate in mm (or used to project onto wallId).' },
    y: { type: 'number', description: 'Y coordinate in mm (or used to project onto wallId).' },
    elevationMm: { type: 'number', description: 'Mounting elevation in mm (e.g. 300 outlet, 1100 switch/GFCI).' },
    wallId: { type: ['string', 'null'], description: 'Optional host wall ID for wall-mounted utilities.' },
    wallSide: { type: ['string', 'null'], enum: ['left', 'right', null] },
    wallOffsetMm: { type: ['number', 'null'], description: 'Distance from host wall start in mm.' },
    circuitOrZone: { type: ['string', 'null'] },
    label: { type: ['string', 'null'] },
    notes: { type: ['string', 'null'] }
  },
  additionalProperties: false
}

const UTILITY_RUN_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Optional stable utility run ID.' },
    system: { type: 'string', enum: UTILITY_SYSTEMS },
    kind: { type: 'string', enum: UTILITY_RUN_KINDS },
    mounting: { type: 'string', enum: UTILITY_MOUNTINGS },
    diameterMm: { type: ['number', 'null'], description: 'Pipe/duct/conduit diameter in mm.' },
    circuitOrZone: { type: ['string', 'null'] },
    label: { type: ['string', 'null'] },
    points: {
      type: 'array',
      minItems: 2,
      items: POINT_3D_SCHEMA,
      description: 'Ordered 3D polyline vertices in mm.'
    },
    notes: { type: ['string', 'null'] }
  },
  additionalProperties: false
}

const FURNITURE_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Optional stable furniture ID.' },
    name: { type: 'string', description: 'Display name (defaults to preset label).' },
    category: { type: 'string', enum: FURNITURE_CATEGORIES },
    preset: { type: 'string', enum: FURNITURE_PRESETS },
    x: { type: 'number', description: 'Center X coordinate in mm.' },
    y: { type: 'number', description: 'Center Y coordinate in mm.' },
    elevationMm: { type: 'number', description: 'Bottom elevation above floor in mm (default from preset).' },
    rotationDeg: { type: 'number', description: 'Rotation angle in degrees.' },
    widthMm: { type: 'number', exclusiveMinimum: 0, description: 'Width in mm (default from preset).' },
    depthMm: { type: 'number', exclusiveMinimum: 0, description: 'Depth in mm (default from preset).' },
    heightMm: { type: 'number', exclusiveMinimum: 0, description: 'Height in mm (default from preset).' },
    material: { type: 'string', enum: FURNITURE_MATERIALS },
    color: { type: 'string', description: 'Primary hex color.' },
    secondaryColor: { type: ['string', 'null'] },
    customModelAsset: { type: ['string', 'null'], description: 'Relative .glb path inside assets/.' },
    brand: { type: ['string', 'null'] },
    url: { type: ['string', 'null'] },
    notes: { type: ['string', 'null'] },
    locked: { type: 'boolean' }
  },
  additionalProperties: false
}

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
} as const

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false
} as const

const DESTRUCTIVE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false
} as const

function getSpacesBridge(): SpacesGlobalBridge | undefined {
  return (globalThis as { __PIFRAME_SPACES__?: SpacesGlobalBridge }).__PIFRAME_SPACES__
}

function resolveVaultPath(ctx?: PiToolContext): string {
  const bridge = getSpacesBridge()
  if (typeof bridge?.vaultPath === 'string' && bridge.vaultPath.trim().length > 0) {
    return bridge.vaultPath
  }
  if (typeof ctx?.cwd === 'string' && ctx.cwd.trim().length > 0) {
    return ctx.cwd
  }
  return process.cwd()
}

function createStore(ctx?: PiToolContext): SpacesStore {
  return new SpacesStore(resolveVaultPath(ctx))
}

function notifySpacesChanged(payload?: SpacesChangedEventPayload): void {
  const bridge = getSpacesBridge()
  if (typeof bridge?.notifyChanged !== 'function') return
  try {
    if (!payload) {
      bridge.notifyChanged()
      return
    }
    const clean: SpacesChangedEventPayload = {}
    if (payload.spaceId !== undefined) clean.spaceId = payload.spaceId
    if (payload.scenarioId !== undefined) clean.scenarioId = payload.scenarioId
    if (payload.floorId !== undefined) clean.floorId = payload.floorId
    if (Object.keys(clean).length > 0) {
      bridge.notifyChanged(clean)
    } else {
      bridge.notifyChanged()
    }
  } catch {
    // Host notification error must not fail an already-persisted write.
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new SpacesValidationError('Tool parameters must be an object.')
  }
  return value as Record<string, unknown>
}

function requireStringParam(rec: Record<string, unknown>, field: string): string {
  const val = rec[field]
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new SpacesValidationError(`Field "${field}" must be a non-empty string.`)
  }
  return val
}

function optionalStringParam(rec: Record<string, unknown>, field: string): string | undefined {
  const val = rec[field]
  if (val === undefined) return undefined
  if (typeof val !== 'string') {
    throw new SpacesValidationError(`Field "${field}" must be a string.`)
  }
  return val
}

function requireBooleanParam(rec: Record<string, unknown>, field: string): boolean {
  const val = rec[field]
  if (typeof val !== 'boolean') {
    throw new SpacesValidationError(`Field "${field}" must be a boolean.`)
  }
  return val
}

function optionalBooleanParam(rec: Record<string, unknown>, field: string): boolean | undefined {
  const val = rec[field]
  if (val === undefined) return undefined
  if (typeof val !== 'boolean') {
    throw new SpacesValidationError(`Field "${field}" must be a boolean.`)
  }
  return val
}

function requireFiniteNumberParam(rec: Record<string, unknown>, field: string): number {
  const val = rec[field]
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new SpacesValidationError(`Field "${field}" must be a finite number.`)
  }
  return val
}

function requireArrayParam(rec: Record<string, unknown>, field: string): unknown[] {
  const val = rec[field]
  if (!Array.isArray(val)) {
    throw new SpacesValidationError(`Field "${field}" must be an array.`)
  }
  return val
}

function optionalArrayParam(rec: Record<string, unknown>, field: string): unknown[] | undefined {
  const val = rec[field]
  if (val === undefined) return undefined
  if (!Array.isArray(val)) {
    throw new SpacesValidationError(`Field "${field}" must be an array.`)
  }
  return val
}

function requireStringArrayParam(rec: Record<string, unknown>, field: string): string[] {
  const arr = requireArrayParam(rec, field)
  for (const item of arr) {
    if (typeof item !== 'string' || item.trim().length === 0) {
      throw new SpacesValidationError(`Field "${field}" must contain non-empty strings.`)
    }
  }
  return arr as string[]
}

function optionalStringArrayParam(rec: Record<string, unknown>, field: string): string[] | undefined {
  if (rec[field] === undefined) return undefined
  return requireStringArrayParam(rec, field)
}

function formatSqM(sqMm: number): string {
  return `${(sqMm / 1_000_000).toFixed(2)} m²`
}

function formatM(mm: number): string {
  return `${(mm / 1000).toFixed(2)} m`
}

function summarizeFloorMeasurements(m: FloorMeasurements): string {
  const lines: string[] = [
    `Floor "${m.floorName}" (${m.floorId}): ${formatSqM(m.totalNetFloorAreaSqMm)} net floor area (${m.totalNetFloorAreaSqMm} mm²), ${m.rooms.length} room(s), ${m.wallCount} wall(s), ${m.openingCount} opening(s), ${m.utilityPointCount} utility point(s), ${m.furnitureCount} furniture item(s).`
  ]
  if (m.rooms.length > 0) {
    lines.push(
      `Rooms: ${m.rooms.map((r) => `${r.name} (${r.category}) = ${formatSqM(r.areaSqMm)}`).join('; ')}`
    )
  }
  if (m.wallFinishAreas.length > 0) {
    lines.push(
      `Wall finishes (net of openings): ${m.wallFinishAreas.map((f) => `${f.material} ${f.color} = ${formatSqM(f.areaSqMm)}`).join('; ')}`
    )
  }
  if (m.wallCoreLengths.length > 0) {
    lines.push(
      `Wall cores: ${m.wallCoreLengths.map((c) => `${c.material}${c.loadBearing ? ' (load-bearing)' : ''} = ${formatM(c.lengthMm)} (${c.count})`).join('; ')}`
    )
  }
  if (m.utilityRunLengths.length > 0) {
    lines.push(
      `Utility runs: ${m.utilityRunLengths.map((r) => `${r.system}/${r.kind} = ${formatM(r.lengthMm)} (${r.count})`).join('; ')}`
    )
  }
  return lines.join('\n')
}

function summarizeScenarioMeasurements(m: ScenarioMeasurements): string {
  const lines: string[] = [
    `Space "${m.spaceId}" / Scenario "${m.scenarioId}": ${formatSqM(m.totalNetFloorAreaSqMm)} total net floor area (${m.totalNetFloorAreaSqMm} mm²) across ${m.floors.length} floor(s).`
  ]
  for (const floor of m.floors) {
    lines.push(summarizeFloorMeasurements(floor))
  }
  return lines.join('\n\n')
}

function errorResult(err: unknown): PiToolResult<Record<string, unknown>> {
  if (err instanceof SpacesScenarioLockedError) {
    const message = `${err.message} To keep As-Built intact, branch a new editable scenario with spaces_create_scenario({ spaceId: "${err.spaceId}", name: "...", sourceScenarioId: "${err.scenarioId}" }), or unlock this scenario with spaces_set_scenario_lock({ spaceId: "${err.spaceId}", scenarioId: "${err.scenarioId}", locked: false }).`
    return {
      content: [{ type: 'text', text: message }],
      details: {
        error: message,
        code: err.code,
        spaceId: err.spaceId,
        scenarioId: err.scenarioId
      },
      isError: true
    }
  }
  if (err instanceof SpacesArchivedError) {
    const message = `${err.message} Archived scenarios are permanently read-only and cannot be unlocked. Branch a new editable scenario from this snapshot with spaces_create_scenario({ spaceId: "${err.spaceId}", name: "...", sourceScenarioId: "${err.scenarioId}" }).`
    return {
      content: [{ type: 'text', text: message }],
      details: {
        error: message,
        code: err.code,
        spaceId: err.spaceId,
        scenarioId: err.scenarioId
      },
      isError: true
    }
  }
  if (
    err instanceof SpacesNotFoundError ||
    err instanceof SpacesValidationError ||
    err instanceof SpacesConflictError
  ) {
    return {
      content: [{ type: 'text', text: err.message }],
      details: { error: err.message, code: err.code },
      isError: true
    }
  }
  const message = err instanceof Error ? err.message : String(err)
  return {
    content: [{ type: 'text', text: message }],
    details: { error: message },
    isError: true
  }
}

function wrapTool<TParams = Record<string, unknown>, TDetails = unknown>(config: {
  name: string
  label: string
  description: string
  promptSnippet: string
  parameters: Record<string, unknown>
  annotations: NonNullable<PiToolDefinition['annotations']>
  handler: (params: TParams, ctx: PiToolContext) => { summary: string; details: TDetails }
}): PiToolDefinition<TParams, TDetails> {
  return {
    name: config.name,
    label: config.label,
    description: config.description,
    promptSnippet: config.promptSnippet,
    parameters: config.parameters,
    annotations: { ...config.annotations },
    executionMode: 'sequential',
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        const { summary, details } = config.handler(params, ctx)
        return {
          content: [{ type: 'text', text: summary }],
          details
        }
      } catch (err) {
        return errorResult(err) as unknown as PiToolResult<TDetails>
      }
    }
  }
}

function createNavigateTool(): PiToolDefinition {
  return createWorkspaceNavigationTool<
    Record<string, unknown>,
    'navigate',
    SpacesNavigationPayload,
    SpacesNavigationPayload
  >({
    name: 'spaces_navigate',
    label: 'Navigate Spaces Workspace',
    description:
      'Open the Spaces workspace in piframe and switch to a space, scenario, floor, viewMode (2d, split, 3d), or selection target.',
    promptSnippet: 'Open the Spaces workspace to a specific space, scenario, floor, view mode, or entity',
    parameters: {
      type: 'object',
      properties: {
        spaceId: {
          type: ['string', 'null'],
          description: 'Optional space ID to open, or null to clear.'
        },
        scenarioId: {
          type: ['string', 'null'],
          description: 'Optional scenario ID to open, or null to clear.'
        },
        floorId: {
          type: ['string', 'null'],
          description: 'Optional floor ID to open, or null to clear.'
        },
        viewMode: {
          type: 'string',
          enum: VIEW_MODES,
          description: 'Target viewport mode: "2d", "split", or "3d".'
        },
        selection: {
          type: ['object', 'null'],
          properties: {
            kind: { type: 'string', enum: SELECTION_KINDS },
            id: { type: 'string' }
          },
          required: ['kind', 'id'],
          additionalProperties: false,
          description: 'Optional entity to select, or null to clear selection.'
        }
      },
      additionalProperties: false
    },
    extensionId: 'piframe-spaces',
    workspaceId: 'spaces',
    extensionLabel: 'Spaces',
    prepare(params, ctx) {
      try {
        const rec = asRecord(params ?? {})
        const payload: SpacesNavigationPayload = {}

        if (rec.viewMode !== undefined) {
          if (typeof rec.viewMode !== 'string' || !VALID_VIEW_MODES.has(rec.viewMode as ViewMode)) {
            const error = 'Invalid "viewMode" parameter: expected "2d", "split", or "3d".'
            return { error, details: { error, code: 'EVALIDATION' } }
          }
          payload.viewMode = rec.viewMode as ViewMode
        }

        if (rec.selection === null) {
          payload.selection = null
        } else if (rec.selection !== undefined) {
          if (typeof rec.selection !== 'object' || Array.isArray(rec.selection)) {
            const error = 'Invalid "selection" parameter: expected { kind, id } or null.'
            return { error, details: { error, code: 'EVALIDATION' } }
          }
          const sel = rec.selection as Record<string, unknown>
          if (
            typeof sel.kind !== 'string' ||
            !VALID_SELECTION_KINDS.has(sel.kind as NonNullable<SelectionTarget>['kind']) ||
            typeof sel.id !== 'string' ||
            sel.id.trim().length === 0
          ) {
            const error = 'Invalid "selection" parameter: expected valid kind and non-empty id.'
            return { error, details: { error, code: 'EVALIDATION' } }
          }
          payload.selection = {
            kind: sel.kind as NonNullable<SelectionTarget>['kind'],
            id: sel.id.trim()
          }
        }

        const bridge = getSpacesBridge()
        const activeSpaceId = bridge?.getActiveContext?.().spaceId ?? undefined
        const activeScenarioId = bridge?.getActiveContext?.().scenarioId ?? undefined
        const store = createStore(ctx)

        let validationSpaceId: string | undefined = activeSpaceId
        if (rec.spaceId === null) {
          payload.spaceId = null
          validationSpaceId = undefined
        } else if (rec.spaceId !== undefined) {
          if (typeof rec.spaceId !== 'string' || rec.spaceId.trim().length === 0) {
            const error = 'Invalid "spaceId" parameter: expected non-empty string or null.'
            return { error, details: { error, code: 'EVALIDATION' } }
          }
          const trimmed = rec.spaceId.trim()
          store.getSpace(trimmed)
          payload.spaceId = trimmed
          validationSpaceId = trimmed
        }

        let validationScenarioId: string | undefined =
          typeof rec.spaceId === 'string' && rec.scenarioId === undefined
            ? undefined
            : activeScenarioId
        if (rec.scenarioId === null) {
          payload.scenarioId = null
          validationScenarioId = undefined
        } else if (rec.scenarioId !== undefined) {
          if (typeof rec.scenarioId !== 'string' || rec.scenarioId.trim().length === 0) {
            const error = 'Invalid "scenarioId" parameter: expected non-empty string or null.'
            return { error, details: { error, code: 'EVALIDATION' } }
          }
          if (!validationSpaceId) {
            const error = 'Navigating to a specific "scenarioId" requires "spaceId" (or an active space).'
            return { error, details: { error, code: 'EVALIDATION' } }
          }
          const trimmed = rec.scenarioId.trim()
          store.getSpace(validationSpaceId, trimmed)
          payload.scenarioId = trimmed
          validationScenarioId = trimmed
        }

        if (rec.floorId === null) {
          payload.floorId = null
        } else if (rec.floorId !== undefined) {
          if (typeof rec.floorId !== 'string' || rec.floorId.trim().length === 0) {
            const error = 'Invalid "floorId" parameter: expected non-empty string or null.'
            return { error, details: { error, code: 'EVALIDATION' } }
          }
          if (!validationSpaceId) {
            const error = 'Navigating to a specific "floorId" requires "spaceId" (or an active space).'
            return { error, details: { error, code: 'EVALIDATION' } }
          }
          const trimmed = rec.floorId.trim()
          const { scenario } = store.getSpace(validationSpaceId, validationScenarioId)
          if (!scenario.floors.some((f) => f.id === trimmed)) {
            const error = `Floor "${trimmed}" not found in scenario "${scenario.id}".`
            return { error, details: { error, code: 'ENOTFOUND' } }
          }
          payload.floorId = trimmed
        }

        const parts: string[] = []
        if (typeof payload.spaceId === 'string') parts.push(`space ${payload.spaceId}`)
        if (typeof payload.scenarioId === 'string') parts.push(`scenario ${payload.scenarioId}`)
        if (typeof payload.floorId === 'string') parts.push(`floor ${payload.floorId}`)
        if (payload.viewMode) parts.push(`mode ${payload.viewMode}`)
        if (payload.selection) parts.push(`selected ${payload.selection.kind}:${payload.selection.id}`)

        return {
          action: 'navigate',
          payload,
          summary: `Navigated Spaces workspace${parts.length > 0 ? ` (${parts.join(', ')})` : ''}.`,
          details: payload
        }
      } catch (err) {
        const res = errorResult(err)
        return { error: res.content[0].text, details: res.details }
      }
    }
  })
}

export function createSpacesTools(): PiToolDefinition[] {
  return [
    // -------------------------------------------------------------------------
    // Context & Read Tools (4)
    // -------------------------------------------------------------------------
    wrapTool<
      Record<string, unknown>,
      | { mode: 'cli'; vaultPath: string }
      | {
          mode: 'piframe'
          vaultPath: string
          spaceId: string | null
          scenarioId: string | null
          floorId: string | null
          viewMode: ViewMode
          selection: SelectionTarget
        }
    >({
      name: 'spaces_get_context',
      label: 'Get Active Spaces Context',
      description:
        'Return the active spaceId, scenarioId, floorId, viewMode, and selection when running inside piframe, or { mode: "cli", vaultPath } in standalone Pi CLI.',
      promptSnippet: 'Inspect which space, scenario, floor, view mode, or entity is currently open',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(_params, ctx) {
        const bridge = getSpacesBridge()
        if (!bridge || !bridge.vaultPath || typeof bridge.getActiveContext !== 'function') {
          const vaultPath = resolveVaultPath(ctx)
          return {
            summary: `Running in standalone CLI mode (vault: ${vaultPath}).`,
            details: { mode: 'cli' as const, vaultPath }
          }
        }
        const active = bridge.getActiveContext()
        const selText = active.selection ? `${active.selection.kind}:${active.selection.id}` : 'none'
        return {
          summary: `Active Spaces context: space=${active.spaceId ?? 'none'}, scenario=${active.scenarioId ?? 'none'}, floor=${active.floorId ?? 'none'}, viewMode=${active.viewMode}, selection=${selText}.`,
          details: {
            mode: 'piframe' as const,
            vaultPath: bridge.vaultPath,
            spaceId: active.spaceId,
            scenarioId: active.scenarioId,
            floorId: active.floorId,
            viewMode: active.viewMode,
            selection: active.selection
          }
        }
      }
    }),

    wrapTool({
      name: 'spaces_list',
      label: 'List Spaces',
      description:
        'List all architectural spaces in the vault with their scenarios (including lock/archive flags) and floor summaries. Pass spaceId to inspect a single space.',
      promptSnippet: 'List spaces, scenarios, lock status, and floor summaries',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Optional space ID to inspect only that space.' }
        },
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = optionalStringParam(rec, 'spaceId')
        const store = createStore(ctx)
        const index = spaceId
          ? store.getIndex().filter((s) => s.id === spaceId)
          : store.getIndex()
        if (spaceId && index.length === 0) {
          // Delegate to getSpace so NotFound/Validation errors stay uniform
          store.getSpace(spaceId)
        }
        const spaces = index.map((entry) => {
          const { space, scenario } = store.getSpace(entry.id)
          return {
            id: space.id,
            name: space.name,
            kind: space.kind,
            defaultCeilingHeightMm: space.defaultCeilingHeightMm,
            northAngleDeg: space.northAngleDeg,
            asBuiltScenarioId: space.asBuiltScenarioId,
            updatedAt: space.updatedAt,
            scenarios: space.scenarios,
            floors: scenario.floors.map((f) => ({
              id: f.id,
              name: f.name,
              levelIndex: f.levelIndex,
              elevationMm: f.elevationMm,
              ceilingHeightMm: f.ceilingHeightMm,
              wallCount: f.walls.length,
              openingCount: f.openings.length,
              roomCount: f.rooms.length,
              utilityPointCount: f.utilityPoints.length,
              utilityRunCount: f.utilityRuns.length,
              furnitureCount: f.furniture.length
            }))
          }
        })
        return {
          summary: JSON.stringify({ count: spaces.length, spaces }, null, 2),
          details: { count: spaces.length, spaces }
        }
      }
    }),

    wrapTool({
      name: 'spaces_get_floor',
      label: 'Get Floor Geometry',
      description:
        'Return full floor data (walls, openings, rooms, computed roomMeasurements, utilityPoints, utilityRuns, furniture, annotations, and optional floor diff vs As-Built) serialized as JSON for a space/scenario/floor. Defaults scenarioId to As-Built and floorId to the lowest level.',
      promptSnippet: 'Read full walls, openings, rooms, utilities, and furniture for a floor',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID.' },
          scenarioId: { type: 'string', description: 'Optional scenario ID (defaults to As-Built).' },
          floorId: { type: 'string', description: 'Optional floor ID (defaults to lowest floor).' },
          includeDiff: {
            type: 'boolean',
            description: 'When true, include this floor diff against As-Built.'
          }
        },
        required: ['spaceId'],
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const scenarioId = optionalStringParam(rec, 'scenarioId')
        const floorId = optionalStringParam(rec, 'floorId')
        const includeDiff = optionalBooleanParam(rec, 'includeDiff') === true
        const store = createStore(ctx)
        const { space, scenario } = store.getSpace(spaceId, scenarioId)
        const scenarioMeta = space.scenarios.find((s) => s.id === scenario.id)
        const floor = floorId
          ? scenario.floors.find((f) => f.id === floorId)
          : [...scenario.floors].sort((a, b) => a.levelIndex - b.levelIndex)[0]
        if (!floor) {
          throw new SpacesNotFoundError(
            `Floor "${floorId ?? '(default)'}" not found in scenario "${scenario.id}".`
          )
        }
        const measurements = computeFloorMeasurements(floor)
        const floorDiff = includeDiff
          ? store.getScenarioDiff(space.id, scenario.id).floors.find((f) => f.floorId === floor.id)
          : undefined
        const details = {
          spaceId: space.id,
          scenarioId: scenario.id,
          isAsBuilt: scenarioMeta?.isAsBuilt ?? false,
          isLocked: Boolean(scenarioMeta?.isLocked),
          isArchived: Boolean(scenarioMeta?.isArchived),
          totalNetFloorAreaSqMm: measurements.totalNetFloorAreaSqMm,
          roomMeasurements: measurements.rooms,
          floor,
          ...(floorDiff !== undefined ? { diff: floorDiff } : {})
        }
        return {
          summary: JSON.stringify(details, null, 2),
          details
        }
      }
    }),

    wrapTool<Record<string, unknown>, FloorMeasurements | ScenarioMeasurements>({
      name: 'spaces_measure_summary',
      label: 'Measure Space Summary',
      description:
        'Compute exact net room areas, perimeters, wall finish areas net of openings (both faces), wall core lengths (split by load-bearing), and 3D utility run lengths for a scenario or single floor.',
      promptSnippet: 'Compute net room areas, wall finish takeoffs, and utility run lengths',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID.' },
          scenarioId: { type: 'string', description: 'Optional scenario ID (defaults to As-Built).' },
          floorId: { type: 'string', description: 'Optional floor ID to measure a single floor.' }
        },
        required: ['spaceId'],
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const scenarioId = optionalStringParam(rec, 'scenarioId')
        const floorId = optionalStringParam(rec, 'floorId')
        const store = createStore(ctx)
        const { scenario } = store.getSpace(spaceId, scenarioId)
        if (floorId !== undefined) {
          const floor = scenario.floors.find((f) => f.id === floorId)
          if (!floor) {
            throw new SpacesNotFoundError(
              `Floor "${floorId}" not found in scenario "${scenario.id}".`
            )
          }
          const measurements = computeFloorMeasurements(floor)
          return {
            summary: summarizeFloorMeasurements(measurements),
            details: measurements
          }
        }
        const measurements = computeScenarioMeasurements(scenario)
        return {
          summary: summarizeScenarioMeasurements(measurements),
          details: measurements
        }
      }
    }),

    // -------------------------------------------------------------------------
    // Space Lifecycle Tools (3)
    // -------------------------------------------------------------------------
    wrapTool({
      name: 'spaces_create_space',
      label: 'Create Space',
      description:
        'Create a new architectural space with an initial unlocked As-Built scenario and Floor 1.',
      promptSnippet: 'Create a new apartment, house, building, or office space',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Optional stable space ID.' },
          name: { type: 'string', description: 'Space display name.' },
          kind: { type: 'string', enum: SPACE_KINDS, description: 'Space kind (default: "apartment").' },
          address: { type: 'string' },
          notes: { type: 'string' },
          defaultCeilingHeightMm: { type: 'number', exclusiveMinimum: 0, description: 'Default ceiling height in mm (default: 2700).' },
          northAngleDeg: { type: 'number', description: 'Compass north angle in degrees (default: 0).' },
          initialFloorName: { type: 'string', description: 'Name for the initial floor (default: "Floor 1").' }
        },
        required: ['name'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const store = createStore(ctx)
        const created = store.createSpace(rec as unknown as CreateSpaceInput)
        const initialFloorId = created.scenario.floors[0]?.id
        notifySpacesChanged({
          spaceId: created.space.id,
          scenarioId: created.scenario.id,
          floorId: initialFloorId
        })
        return {
          summary: `Created space "${created.space.name}" (${created.space.id}) with As-Built scenario "${created.scenario.id}" and floor "${initialFloorId ?? ''}".`,
          details: {
            space: created.space,
            scenario: created.scenario,
            asBuiltScenarioId: created.scenario.id,
            initialFloorId
          }
        }
      }
    }),

    wrapTool({
      name: 'spaces_update_space',
      label: 'Update Space Metadata',
      description: 'Update space name, kind, address, notes, defaultCeilingHeightMm, or northAngleDeg.',
      promptSnippet: 'Update metadata of an existing space',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID.' },
          name: { type: 'string' },
          kind: { type: 'string', enum: SPACE_KINDS },
          address: { type: ['string', 'null'] },
          notes: { type: ['string', 'null'] },
          defaultCeilingHeightMm: { type: 'number', exclusiveMinimum: 0 },
          northAngleDeg: { type: 'number' }
        },
        required: ['spaceId'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const { spaceId: _spaceId, ...patch } = rec
        const store = createStore(ctx)
        const updated = store.updateSpace(spaceId, patch as UpdateSpaceInput)
        notifySpacesChanged({ spaceId: updated.id })
        return {
          summary: `Updated space "${updated.name}" (${updated.id}).`,
          details: updated
        }
      }
    }),

    wrapTool({
      name: 'spaces_delete_space',
      label: 'Delete Space',
      description: 'Permanently delete a space along with all its scenarios and assets.',
      promptSnippet: 'Delete a space and all its scenarios',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID to delete.' }
        },
        required: ['spaceId'],
        additionalProperties: false
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const store = createStore(ctx)
        const result = store.deleteSpace(spaceId)
        notifySpacesChanged({ spaceId })
        return {
          summary: `Deleted space "${spaceId}".`,
          details: result
        }
      }
    }),

    // -------------------------------------------------------------------------
    // Scenario Lifecycle & Diff Tools (5)
    // -------------------------------------------------------------------------
    wrapTool({
      name: 'spaces_create_scenario',
      label: 'Branch Renovation Scenario',
      description:
        'Clone an existing scenario (defaults to As-Built) into a new editable renovation branch.',
      promptSnippet: 'Branch a new renovation scenario from As-Built or another scenario',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID.' },
          id: { type: 'string', description: 'Optional stable scenario ID.' },
          name: { type: 'string', description: 'Scenario name (e.g. "Open Kitchen Option").' },
          description: { type: 'string' },
          sourceScenarioId: { type: 'string', description: 'Optional scenario ID to clone (defaults to As-Built).' }
        },
        required: ['spaceId', 'name'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const { spaceId: _spaceId, ...input } = rec
        const store = createStore(ctx)
        const created = store.createScenario(spaceId, input as unknown as CreateScenarioInput)
        notifySpacesChanged({ spaceId, scenarioId: created.scenario.id })
        const summaryMeta = created.space.scenarios.find((s) => s.id === created.scenario.id)
        return {
          summary: `Branched scenario "${summaryMeta?.name ?? created.scenario.id}" (${created.scenario.id}) from "${summaryMeta?.basedOnScenarioId ?? created.space.asBuiltScenarioId}" in space "${spaceId}".`,
          details: {
            space: created.space,
            scenario: created.scenario,
            scenarioId: created.scenario.id
          }
        }
      }
    }),

    wrapTool({
      name: 'spaces_set_scenario_lock',
      label: 'Lock or Unlock Scenario',
      description:
        'Lock or unlock a non-archived scenario. Lock As-Built after surveying to prevent accidental edits; unlock only when correcting baseline measurements.',
      promptSnippet: 'Lock or unlock a scenario (e.g. protect As-Built baseline)',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID.' },
          scenarioId: { type: 'string', description: 'Scenario ID.' },
          locked: { type: 'boolean', description: 'true to lock read-only, false to unlock.' }
        },
        required: ['spaceId', 'scenarioId', 'locked'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const scenarioId = requireStringParam(rec, 'scenarioId')
        const locked = requireBooleanParam(rec, 'locked')
        const store = createStore(ctx)
        const updated = store.setScenarioLock(spaceId, scenarioId, locked)
        notifySpacesChanged({ spaceId, scenarioId })
        return {
          summary: `${updated.isLocked ? 'Locked' : 'Unlocked'} scenario "${updated.name}" (${updated.id}).`,
          details: updated
        }
      }
    }),

    wrapTool({
      name: 'spaces_promote_scenario',
      label: 'Promote Scenario to As-Built',
      description:
        'Promote a renovation scenario to become the new As-Built baseline. The previous As-Built scenario is permanently archived read-only with a date stamp.',
      promptSnippet: 'Promote a finalized renovation scenario to become the new As-Built',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID.' },
          scenarioId: { type: 'string', description: 'Scenario ID to promote.' }
        },
        required: ['spaceId', 'scenarioId'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const scenarioId = requireStringParam(rec, 'scenarioId')
        const store = createStore(ctx)
        const updated = store.promoteScenario(spaceId, scenarioId)
        notifySpacesChanged({ spaceId, scenarioId })
        const promoted = updated.scenarios.find((s) => s.id === scenarioId)
        return {
          summary: `Promoted scenario "${promoted?.name ?? scenarioId}" (${scenarioId}) to As-Built baseline. Previous As-Built is now archived read-only.`,
          details: updated
        }
      }
    }),

    wrapTool({
      name: 'spaces_delete_scenario',
      label: 'Delete Scenario',
      description:
        'Delete a non-archived, unlocked, non-As-Built scenario.',
      promptSnippet: 'Delete a non-As-Built renovation scenario',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID.' },
          scenarioId: { type: 'string', description: 'Scenario ID to delete.' }
        },
        required: ['spaceId', 'scenarioId'],
        additionalProperties: false
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const scenarioId = requireStringParam(rec, 'scenarioId')
        const store = createStore(ctx)
        const result = store.deleteScenario(spaceId, scenarioId)
        notifySpacesChanged({ spaceId, scenarioId })
        return {
          summary: `Deleted scenario "${scenarioId}" from space "${spaceId}".`,
          details: result
        }
      }
    }),

    wrapTool({
      name: 'spaces_diff_scenario',
      label: 'Diff Scenario vs As-Built',
      description:
        'Compute a lineage-aware diff comparing a scenario against As-Built. Tracks splitFromWallId so finish-only splits do not trigger false load-bearing alerts; flags loadBearingAlert: true whenever a load-bearing wall is removed or partially demolished.',
      promptSnippet: 'Compare a scenario against As-Built and detect load-bearing alerts',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID.' },
          scenarioId: { type: 'string', description: 'Scenario ID to compare against As-Built.' }
        },
        required: ['spaceId', 'scenarioId'],
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const scenarioId = requireStringParam(rec, 'scenarioId')
        const store = createStore(ctx)
        const diff = store.getScenarioDiff(spaceId, scenarioId)
        const lines: string[] = [
          `Diff "${diff.scenarioId}" vs As-Built "${diff.asBuiltScenarioId}": +${diff.counts.added} added, -${diff.counts.removed} removed, ~${diff.counts.modified} modified, ${diff.counts.unchanged} unchanged.`
        ]
        if (diff.loadBearingAlert) {
          lines.push(
            `WARNING — LOAD-BEARING ALERT (${diff.loadBearingAlerts.length}): consult a licensed structural engineer before demolition or opening changes.`
          )
          for (const alert of diff.loadBearingAlerts) {
            const spans = alert.removedSpans?.length
              ? ` [uncovered: ${alert.removedSpans.map((s) => `${s.startMm}-${s.endMm} mm`).join(', ')}]`
              : ''
            lines.push(`- [${alert.floorId}] ${alert.summary}${spans}`)
          }
        } else {
          lines.push('No load-bearing wall demolition alerts.')
        }
        for (const floorDiff of diff.floors) {
          const changed = floorDiff.items.filter((item) => item.status !== 'unchanged')
          if (floorDiff.status === 'unchanged' && changed.length === 0) continue
          lines.push(`Floor "${floorDiff.floorName}" (${floorDiff.floorId}) [${floorDiff.status}]:`)
          for (const item of changed) {
            const spans = item.removedSpans?.length
              ? ` [uncovered: ${item.removedSpans.map((s) => `${s.startMm}-${s.endMm} mm`).join(', ')}]`
              : ''
            lines.push(`- [${item.status}] ${item.entityKind} ${item.id}: ${item.summary}${spans}`)
          }
        }
        return { summary: lines.join('\n'), details: diff }
      }
    }),

    // -------------------------------------------------------------------------
    // Floor Tools (2)
    // -------------------------------------------------------------------------
    wrapTool({
      name: 'spaces_upsert_floor',
      label: 'Upsert Floor',
      description: 'Create or update a floor level on a writable scenario.',
      promptSnippet: 'Add or update a floor level (elevation, ceiling height, slab thickness)',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID.' },
          scenarioId: { type: 'string', description: 'Scenario ID.' },
          id: { type: 'string', description: 'Optional floor ID; omit to create a new floor.' },
          name: { type: 'string' },
          levelIndex: { type: 'number', description: 'Integer floor level (0 = ground, 1 = upper, -1 = basement).' },
          elevationMm: { type: 'number' },
          ceilingHeightMm: { type: 'number', exclusiveMinimum: 0 },
          slabThicknessMm: { type: 'number', minimum: 0 },
          traceUnderlay: {
            type: ['object', 'null'],
            description: 'Optional trace underlay metadata or null to remove.'
          }
        },
        required: ['spaceId', 'scenarioId'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const scenarioId = requireStringParam(rec, 'scenarioId')
        const { spaceId: _spaceId, scenarioId: _scenarioId, ...input } = rec
        const store = createStore(ctx)
        const floor = store.upsertFloor(spaceId, scenarioId, input as UpsertFloorInput)
        notifySpacesChanged({ spaceId, scenarioId, floorId: floor.id })
        return {
          summary: `Saved floor "${floor.name}" (${floor.id}, level ${floor.levelIndex}, ceiling ${floor.ceilingHeightMm} mm).`,
          details: floor
        }
      }
    }),

    wrapTool({
      name: 'spaces_delete_floor',
      label: 'Delete Floor',
      description: 'Delete a floor from a writable scenario (cannot delete the last remaining floor).',
      promptSnippet: 'Remove a floor level from a scenario',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID.' },
          scenarioId: { type: 'string', description: 'Scenario ID.' },
          floorId: { type: 'string', description: 'Floor ID to delete.' }
        },
        required: ['spaceId', 'scenarioId', 'floorId'],
        additionalProperties: false
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const scenarioId = requireStringParam(rec, 'scenarioId')
        const floorId = requireStringParam(rec, 'floorId')
        const store = createStore(ctx)
        const result = store.deleteFloor(spaceId, scenarioId, floorId)
        notifySpacesChanged({ spaceId, scenarioId, floorId })
        return {
          summary: `Deleted floor "${floorId}" from scenario "${scenarioId}".`,
          details: result
        }
      }
    }),

    // -------------------------------------------------------------------------
    // Wall Tools (3)
    // -------------------------------------------------------------------------
    wrapTool({
      name: 'spaces_upsert_walls',
      label: 'Upsert Walls',
      description:
        'Batch create or update walls on a floor (in mm). Pass autoDetectRooms: true to automatically detect closed room polygons and preserve existing room metadata. Validates hosted openings and re-projects wall-mounted utilities.',
      promptSnippet: 'Create or update walls on a floor, optionally auto-detecting closed rooms',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID.' },
          scenarioId: { type: 'string', description: 'Scenario ID.' },
          floorId: { type: 'string', description: 'Floor ID.' },
          walls: {
            type: 'array',
            items: WALL_INPUT_SCHEMA,
            description: 'Walls to create or update.'
          },
          clampOpenings: {
            type: 'boolean',
            description: 'When true, clamp hosted opening offsets if a wall is shortened.'
          },
          autoDetectRooms: {
            type: 'boolean',
            description: 'When true, detect closed wall loops into room polygons after upserting.'
          }
        },
        required: ['spaceId', 'scenarioId', 'floorId', 'walls'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const scenarioId = requireStringParam(rec, 'scenarioId')
        const floorId = requireStringParam(rec, 'floorId')
        const walls = requireArrayParam(rec, 'walls') as WallInput[]
        const clampOpenings = optionalBooleanParam(rec, 'clampOpenings')
        const autoDetectRooms = optionalBooleanParam(rec, 'autoDetectRooms')
        const store = createStore(ctx)
        if (walls.length === 0 && !autoDetectRooms) {
          const { scenario } = store.getSpace(spaceId, scenarioId)
          const floor = scenario.floors.find((f) => f.id === floorId)
          if (!floor) {
            throw new SpacesNotFoundError(
              `Floor "${floorId}" not found in scenario "${scenario.id}".`
            )
          }
          return {
            summary: `No walls provided for floor "${floorId}" — nothing changed.`,
            details: {
              walls: floor.walls,
              openings: floor.openings,
              utilityPoints: floor.utilityPoints,
              rooms: floor.rooms
            }
          }
        }
        const beforeFloor = store.getSpace(spaceId, scenarioId).scenario.floors.find((f) => f.id === floorId)
        const beforeWallIds = new Set((beforeFloor?.walls ?? []).map((w) => w.id))
        const opts =
          clampOpenings !== undefined || autoDetectRooms !== undefined
            ? { clampOpenings, autoDetectRooms }
            : undefined
        const result = store.upsertWalls(spaceId, scenarioId, floorId, walls, opts)
        const touchedWallIds = new Set<string>()
        for (const w of walls) {
          if (typeof w.id === 'string' && w.id.length > 0) touchedWallIds.add(w.id)
        }
        for (const w of result.walls) {
          if (!beforeWallIds.has(w.id)) touchedWallIds.add(w.id)
        }
        notifySpacesChanged({ spaceId, scenarioId, floorId })
        const lines = [
          `Upserted ${walls.length} wall(s) on floor "${floorId}". Floor now has ${result.walls.length} wall(s), ${result.openings.length} opening(s), ${result.utilityPoints.length} utility point(s), and ${result.rooms.length} room(s).`
        ]
        if (touchedWallIds.size > 0) {
          lines.push(`Walls: ${Array.from(touchedWallIds).join(', ')}`)
        }
        if (autoDetectRooms && result.rooms.length > 0) {
          lines.push(`Rooms: ${result.rooms.map((r) => `${r.name} (${r.id})`).join(', ')}`)
        }
        return {
          summary: lines.join('\n'),
          details: result
        }
      }
    }),

    wrapTool({
      name: 'spaces_split_wall',
      label: 'Split Wall',
      description:
        'Split a wall at offsetMm from its start into two child segments preserving splitFromWallId lineage, and re-hosting openings and wall-mounted utilities. Fails if offsetMm cuts through an opening.',
      promptSnippet: 'Split a wall into two segments while preserving diff lineage and hosted items',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID.' },
          scenarioId: { type: 'string', description: 'Scenario ID.' },
          floorId: { type: 'string', description: 'Floor ID.' },
          wallId: { type: 'string', description: 'Wall ID to split.' },
          offsetMm: { type: 'number', exclusiveMinimum: 0, description: 'Distance from wall start in mm where the split occurs.' }
        },
        required: ['spaceId', 'scenarioId', 'floorId', 'wallId', 'offsetMm'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const scenarioId = requireStringParam(rec, 'scenarioId')
        const floorId = requireStringParam(rec, 'floorId')
        const wallId = requireStringParam(rec, 'wallId')
        const offsetMm = requireFiniteNumberParam(rec, 'offsetMm')
        const store = createStore(ctx)
        const result = store.splitWall(spaceId, scenarioId, floorId, wallId, offsetMm)
        notifySpacesChanged({ spaceId, scenarioId, floorId })
        const [c1, c2] = result.walls
        const lines = [
          `Split wall "${wallId}" at ${offsetMm} mm into "${c1.id}" and "${c2.id}" (lineage: "${c1.splitFromWallId ?? wallId}"). Re-hosted ${result.openings.length} opening(s) and ${result.utilityPoints.length} utility point(s).`
        ]
        if (result.openings.length > 0) {
          lines.push(
            `Re-hosted openings: ${result.openings.map((o) => `${o.id} -> ${o.wallId} (offset ${o.offsetMm} mm)`).join(', ')}`
          )
        }
        if (result.utilityPoints.length > 0) {
          lines.push(
            `Re-hosted utilities: ${result.utilityPoints.map((u) => `${u.id} -> ${u.wallId ?? 'detached'} (offset ${u.wallOffsetMm ?? 0} mm)`).join(', ')}`
          )
        }
        return {
          summary: lines.join('\n'),
          details: result
        }
      }
    }),

    wrapTool({
      name: 'spaces_delete_walls',
      label: 'Delete Walls',
      description:
        'Delete one or more walls by ID, cascade-deleting hosted openings and detaching wall-mounted utility points.',
      promptSnippet: 'Delete walls and cascade-clean hosted openings and wall-mounted utilities',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID.' },
          scenarioId: { type: 'string', description: 'Scenario ID.' },
          floorId: { type: 'string', description: 'Floor ID.' },
          wallIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Wall IDs to delete.'
          }
        },
        required: ['spaceId', 'scenarioId', 'floorId', 'wallIds'],
        additionalProperties: false
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const scenarioId = requireStringParam(rec, 'scenarioId')
        const floorId = requireStringParam(rec, 'floorId')
        const wallIds = requireStringArrayParam(rec, 'wallIds')
        const store = createStore(ctx)
        const result = store.deleteWalls(spaceId, scenarioId, floorId, wallIds)
        if (result.deletedWallIds.length > 0) {
          notifySpacesChanged({ spaceId, scenarioId, floorId })
        }
        return {
          summary: `Deleted ${result.deletedWallIds.length} wall(s), cascade-deleted ${result.deletedOpeningIds.length} opening(s), and detached ${result.detachedUtilityPointIds.length} utility point(s).`,
          details: result
        }
      }
    }),

    // -------------------------------------------------------------------------
    // Opening Tools (2)
    // -------------------------------------------------------------------------
    wrapTool({
      name: 'spaces_upsert_openings',
      label: 'Upsert Openings',
      description:
        'Batch create or update doors, windows, archways, and sliding/pocket doors hosted on walls. Validates horizontal and vertical bounds against host walls.',
      promptSnippet: 'Add or update doors, windows, and archways on walls',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID.' },
          scenarioId: { type: 'string', description: 'Scenario ID.' },
          floorId: { type: 'string', description: 'Floor ID.' },
          openings: {
            type: 'array',
            items: OPENING_INPUT_SCHEMA
          }
        },
        required: ['spaceId', 'scenarioId', 'floorId', 'openings'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const scenarioId = requireStringParam(rec, 'scenarioId')
        const floorId = requireStringParam(rec, 'floorId')
        const openings = requireArrayParam(rec, 'openings') as OpeningInput[]
        if (openings.length === 0) {
          return {
            summary: `No openings provided for floor "${floorId}" — nothing changed.`,
            details: { openings: [] }
          }
        }
        const store = createStore(ctx)
        const saved = store.upsertOpenings(spaceId, scenarioId, floorId, openings)
        notifySpacesChanged({ spaceId, scenarioId, floorId })
        return {
          summary: `Upserted ${saved.length} opening(s) on floor "${floorId}": ${saved.map((o) => `${o.id} (${o.kind} on ${o.wallId})`).join(', ')}.`,
          details: { openings: saved }
        }
      }
    }),

    wrapTool({
      name: 'spaces_delete_openings',
      label: 'Delete Openings',
      description: 'Delete one or more doors, windows, or archways by ID.',
      promptSnippet: 'Remove openings from a floor',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID.' },
          scenarioId: { type: 'string', description: 'Scenario ID.' },
          floorId: { type: 'string', description: 'Floor ID.' },
          openingIds: {
            type: 'array',
            items: { type: 'string' }
          }
        },
        required: ['spaceId', 'scenarioId', 'floorId', 'openingIds'],
        additionalProperties: false
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const scenarioId = requireStringParam(rec, 'scenarioId')
        const floorId = requireStringParam(rec, 'floorId')
        const openingIds = requireStringArrayParam(rec, 'openingIds')
        const store = createStore(ctx)
        const result = store.deleteOpenings(spaceId, scenarioId, floorId, openingIds)
        if (result.deletedOpeningIds.length > 0) {
          notifySpacesChanged({ spaceId, scenarioId, floorId })
        }
        return {
          summary: `Deleted ${result.deletedOpeningIds.length} opening(s) from floor "${floorId}".`,
          details: result
        }
      }
    }),

    // -------------------------------------------------------------------------
    // Room Tools (2)
    // -------------------------------------------------------------------------
    wrapTool({
      name: 'spaces_upsert_rooms',
      label: 'Upsert Rooms',
      description:
        'Batch create or update rooms (name, category, polygon, floorFinish, ceilingFinish, ceilingHeightMm).',
      promptSnippet: 'Create or rename rooms and assign floor/ceiling finishes',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID.' },
          scenarioId: { type: 'string', description: 'Scenario ID.' },
          floorId: { type: 'string', description: 'Floor ID.' },
          rooms: {
            type: 'array',
            items: ROOM_INPUT_SCHEMA
          }
        },
        required: ['spaceId', 'scenarioId', 'floorId', 'rooms'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const scenarioId = requireStringParam(rec, 'scenarioId')
        const floorId = requireStringParam(rec, 'floorId')
        const rooms = requireArrayParam(rec, 'rooms') as RoomInput[]
        if (rooms.length === 0) {
          return {
            summary: `No rooms provided for floor "${floorId}" — nothing changed.`,
            details: { rooms: [] }
          }
        }
        const store = createStore(ctx)
        const saved = store.upsertRooms(spaceId, scenarioId, floorId, rooms)
        notifySpacesChanged({ spaceId, scenarioId, floorId })
        return {
          summary: `Upserted ${saved.length} room(s) on floor "${floorId}": ${saved.map((r) => `${r.name} (${r.id})`).join(', ')}.`,
          details: { rooms: saved }
        }
      }
    }),

    wrapTool({
      name: 'spaces_delete_rooms',
      label: 'Delete Rooms',
      description: 'Delete one or more rooms by ID.',
      promptSnippet: 'Remove rooms from a floor',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID.' },
          scenarioId: { type: 'string', description: 'Scenario ID.' },
          floorId: { type: 'string', description: 'Floor ID.' },
          roomIds: {
            type: 'array',
            items: { type: 'string' }
          }
        },
        required: ['spaceId', 'scenarioId', 'floorId', 'roomIds'],
        additionalProperties: false
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const scenarioId = requireStringParam(rec, 'scenarioId')
        const floorId = requireStringParam(rec, 'floorId')
        const roomIds = requireStringArrayParam(rec, 'roomIds')
        const store = createStore(ctx)
        const result = store.deleteRooms(spaceId, scenarioId, floorId, roomIds)
        if (result.deletedRoomIds.length > 0) {
          notifySpacesChanged({ spaceId, scenarioId, floorId })
        }
        return {
          summary: `Deleted ${result.deletedRoomIds.length} room(s) from floor "${floorId}".`,
          details: result
        }
      }
    }),

    // -------------------------------------------------------------------------
    // Utility Tools (2)
    // -------------------------------------------------------------------------
    wrapTool({
      name: 'spaces_upsert_utilities',
      label: 'Upsert Utilities',
      description:
        'Batch create or update utility points (outlets, switches, water/drain hookups, vents, lights, ethernet) and 3D utility runs (pipes, cables, ducts). Wall-mounted points project cleanly onto host walls.',
      promptSnippet: 'Place or update electrical, plumbing, HVAC, lighting, or network points and 3D runs',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID.' },
          scenarioId: { type: 'string', description: 'Scenario ID.' },
          floorId: { type: 'string', description: 'Floor ID.' },
          points: {
            type: 'array',
            items: UTILITY_POINT_INPUT_SCHEMA
          },
          runs: {
            type: 'array',
            items: UTILITY_RUN_INPUT_SCHEMA
          }
        },
        required: ['spaceId', 'scenarioId', 'floorId'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const scenarioId = requireStringParam(rec, 'scenarioId')
        const floorId = requireStringParam(rec, 'floorId')
        const points = optionalArrayParam(rec, 'points') as UtilityPointInput[] | undefined
        const runs = optionalArrayParam(rec, 'runs') as UtilityRunInput[] | undefined
        if ((points?.length ?? 0) === 0 && (runs?.length ?? 0) === 0) {
          return {
            summary: `No utility points or runs provided for floor "${floorId}" — nothing changed.`,
            details: { utilityPoints: [], utilityRuns: [] }
          }
        }
        const store = createStore(ctx)
        const result = store.upsertUtilities(spaceId, scenarioId, floorId, { points, runs })
        notifySpacesChanged({ spaceId, scenarioId, floorId })
        const lines = [
          `Upserted ${result.utilityPoints.length} utility point(s) and ${result.utilityRuns.length} utility run(s) on floor "${floorId}".`
        ]
        if (result.utilityPoints.length > 0) {
          lines.push(
            `Points: ${result.utilityPoints.map((p) => `${p.id} (${p.system}/${p.kind})`).join(', ')}`
          )
        }
        if (result.utilityRuns.length > 0) {
          lines.push(
            `Runs: ${result.utilityRuns.map((r) => `${r.id} (${r.system}/${r.kind})`).join(', ')}`
          )
        }
        return {
          summary: lines.join('\n'),
          details: result
        }
      }
    }),

    wrapTool({
      name: 'spaces_delete_utilities',
      label: 'Delete Utilities',
      description: 'Delete utility points and/or 3D utility runs by ID.',
      promptSnippet: 'Remove utility points or 3D utility runs from a floor',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID.' },
          scenarioId: { type: 'string', description: 'Scenario ID.' },
          floorId: { type: 'string', description: 'Floor ID.' },
          pointIds: {
            type: 'array',
            items: { type: 'string' }
          },
          runIds: {
            type: 'array',
            items: { type: 'string' }
          }
        },
        required: ['spaceId', 'scenarioId', 'floorId'],
        additionalProperties: false
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const scenarioId = requireStringParam(rec, 'scenarioId')
        const floorId = requireStringParam(rec, 'floorId')
        const pointIds = optionalStringArrayParam(rec, 'pointIds')
        const runIds = optionalStringArrayParam(rec, 'runIds')
        const store = createStore(ctx)
        const result = store.deleteUtilities(spaceId, scenarioId, floorId, { pointIds, runIds })
        if (result.deletedPointIds.length > 0 || result.deletedRunIds.length > 0) {
          notifySpacesChanged({ spaceId, scenarioId, floorId })
        }
        return {
          summary: `Deleted ${result.deletedPointIds.length} utility point(s) and ${result.deletedRunIds.length} utility run(s) from floor "${floorId}".`,
          details: result
        }
      }
    }),

    // -------------------------------------------------------------------------
    // Furniture Tools (2)
    // -------------------------------------------------------------------------
    wrapTool({
      name: 'spaces_upsert_furniture',
      label: 'Upsert Furniture',
      description:
        'Batch create or update furniture, fixtures, and appliances using built-in presets (defaults provide realistic dimensions, elevation, and materials) or custom dimensions.',
      promptSnippet: 'Place or update furniture, kitchen cabinets, fixtures, and appliances',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID.' },
          scenarioId: { type: 'string', description: 'Scenario ID.' },
          floorId: { type: 'string', description: 'Floor ID.' },
          items: {
            type: 'array',
            items: FURNITURE_INPUT_SCHEMA
          }
        },
        required: ['spaceId', 'scenarioId', 'floorId', 'items'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const scenarioId = requireStringParam(rec, 'scenarioId')
        const floorId = requireStringParam(rec, 'floorId')
        const items = requireArrayParam(rec, 'items') as FurnitureInput[]
        if (items.length === 0) {
          return {
            summary: `No furniture items provided for floor "${floorId}" — nothing changed.`,
            details: { items: [] }
          }
        }
        const store = createStore(ctx)
        const saved = store.upsertFurniture(spaceId, scenarioId, floorId, items)
        notifySpacesChanged({ spaceId, scenarioId, floorId })
        return {
          summary: `Upserted ${saved.length} furniture item(s) on floor "${floorId}": ${saved.map((f) => `${f.id} ("${f.name}", ${f.preset})`).join(', ')}.`,
          details: { items: saved }
        }
      }
    }),

    wrapTool({
      name: 'spaces_delete_furniture',
      label: 'Delete Furniture',
      description: 'Delete one or more furniture items by ID.',
      promptSnippet: 'Remove furniture or fixtures from a floor',
      parameters: {
        type: 'object',
        properties: {
          spaceId: { type: 'string', description: 'Space ID.' },
          scenarioId: { type: 'string', description: 'Scenario ID.' },
          floorId: { type: 'string', description: 'Floor ID.' },
          itemIds: {
            type: 'array',
            items: { type: 'string' }
          }
        },
        required: ['spaceId', 'scenarioId', 'floorId', 'itemIds'],
        additionalProperties: false
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const spaceId = requireStringParam(rec, 'spaceId')
        const scenarioId = requireStringParam(rec, 'scenarioId')
        const floorId = requireStringParam(rec, 'floorId')
        const itemIds = requireStringArrayParam(rec, 'itemIds')
        const store = createStore(ctx)
        const result = store.deleteFurniture(spaceId, scenarioId, floorId, itemIds)
        if (result.deletedFurnitureIds.length > 0) {
          notifySpacesChanged({ spaceId, scenarioId, floorId })
        }
        return {
          summary: `Deleted ${result.deletedFurnitureIds.length} furniture item(s) from floor "${floorId}".`,
          details: result
        }
      }
    }),

    // -------------------------------------------------------------------------
    // Navigation Tool (1)
    // -------------------------------------------------------------------------
    createNavigateTool()
  ]
}

export default function piframeSpacesExtension(pi: PiExtensionAPI): void {
  if (typeof pi?.registerTool === 'function') {
    for (const tool of createSpacesTools()) {
      pi.registerTool(tool)
    }
  }
}
