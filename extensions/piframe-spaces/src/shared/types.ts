/**
 * Authoritative shared types for `piframe-spaces` (main backend,
 * Pi extension tools, and workspace renderer).
 */

import type { ExtensionNavigationApi } from '@piframe/navigation'

export const EXTENSION_ID = 'piframe-spaces'
export const SPACES_REL_ROOT = '.pi/piframe-extension-data/piframe-spaces'
export const EVENT_SPACES_CHANGED = 'spaces.changed'
export const MAX_TRACE_IMAGE_BYTES = 20 * 1024 * 1024
export const MAX_GLB_MODEL_BYTES = 25 * 1024 * 1024
export const ALLOWED_TRACE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp'] as const
export const ALLOWED_MODEL_EXTENSIONS = ['.glb'] as const

// =============================================================================
// piframe Host Context Contracts (mirrors src/main/extensions/manager.ts,
// src/main/vault/manager.ts, src/shared/types.ts, and ExtensionHost.tsx)
// =============================================================================

export interface ThemeState {
  theme: 'bond' | 'panda' | 'system'
  effectiveAppearance: 'dark' | 'light'
  reducedTransparency: boolean
}

export interface ChatQuote {
  text: string
  source: 'editor' | 'answer' | 'extension' | string
  filePath?: string
  lineStart?: number
  lineEnd?: number
  meta?: Record<string, unknown>
}

export interface FileTreeContextAction {
  id: string
  label: string
  icon?: string
  separatorBefore?: boolean
  checked?: boolean
  disabled?: boolean
  children?: FileTreeContextAction[]
}

export type FileLayerActionResult =
  | { status: 'ok' }
  | { status: 'needs_auth'; mode: 'setup' | 'unlock'; reason?: string }
  | { status: 'error'; message: string }

export interface VaultFileLayerStatus {
  registered: boolean
  extensionId: string | null
  label: string | null
  initialized: boolean
  locked: boolean
  promptEntryUrl: string | null
  protectedFileCount: number
}

export interface VaultTreeNode {
  path: string
  name: string
  kind: 'file' | 'folder'
  extension: string
  size?: number
  mtimeMs?: number
  badge?: string
  protected?: boolean
  contextActions?: FileTreeContextAction[]
  children?: VaultTreeNode[]
}

export interface VaultWatchEvent {
  type: 'tree-changed' | 'file-changed' | 'file-removed'
  path?: string
  mtimeMs?: number
}

export type BackendRpcHandler = (params: unknown) => Promise<unknown> | unknown

export interface FileTreeContextActionProvider {
  getContextActions: (
    vaultPath: string,
    node: VaultTreeNode
  ) => FileTreeContextAction[] | Promise<FileTreeContextAction[]>
  runContextAction: (
    vaultPath: string,
    actionId: string,
    logicalRelPath: string
  ) => Promise<FileLayerActionResult> | FileLayerActionResult
}

export interface ExtensionBackendServicesApi {
  register: (name: string, handlers: Record<string, BackendRpcHandler>) => () => void
  has: (name: string) => boolean
  list: () => string[]
  call: <T = unknown>(name: string, method: string, params?: unknown) => Promise<T>
  onChanged: (cb: (services: string[]) => void) => () => void
}

export interface ExtensionBackendFileLayerApi {
  getStatus: () => VaultFileLayerStatus
  onStatusChanged: (cb: (status: VaultFileLayerStatus) => void) => () => void
  lock: () => void
}

export interface ExtensionBackendSettingsApi {
  getAll: (
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => Record<string, unknown>
  get: (
    key: string,
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => unknown
  set: (
    key: string,
    value: unknown,
    scope?: 'user' | 'project',
    target?: 'piframe' | 'pi'
  ) => void
  delete: (key: string, scope?: 'user' | 'project', target?: 'piframe' | 'pi') => void
  reset: (scope?: 'user' | 'project', target?: 'piframe' | 'pi') => void
}

export interface PiframeMainContext {
  extensionId: string
  extensionDir: string
  vaultPath: string | null
  registerRpc: (method: string, handler: BackendRpcHandler) => void
  emit: (event: string, payload?: unknown) => void
  settings: ExtensionBackendSettingsApi
  services: ExtensionBackendServicesApi
  fileLayer: ExtensionBackendFileLayerApi
  registerFileTreeContextActions: (provider: FileTreeContextActionProvider) => () => void
}

export interface ExtensionRpcApi {
  call: <T = unknown>(method: string, params?: unknown) => Promise<T>
  onEvent: (handler: (event: { extensionId: string; event: string; payload?: unknown }) => void) => () => void
}

export interface ExtensionSettingsApi {
  getAll: (
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => Promise<Record<string, unknown>>
  get: <T = unknown>(
    key: string,
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => Promise<T | undefined>
  set: (
    key: string,
    value: unknown,
    scope?: 'user' | 'project',
    target?: 'piframe' | 'pi'
  ) => Promise<void>
  delete: (key: string, scope?: 'user' | 'project', target?: 'piframe' | 'pi') => Promise<void>
  reset: (scope?: 'user' | 'project', target?: 'piframe' | 'pi') => Promise<void>
  onChange?: (handler: (event: { extensionId: string; scope: 'user' | 'project' }) => void) => () => void
}

export interface ExtensionServicesApi {
  has: (name: string) => Promise<boolean>
  list: () => Promise<string[]>
  call: <T = unknown>(name: string, method: string, params?: unknown) => Promise<T>
  onChanged: (cb: (services: string[]) => void) => () => void
}

export interface ExtensionFileLayerApi {
  getStatus: () => Promise<VaultFileLayerStatus>
  onStatusChanged: (cb: (status: VaultFileLayerStatus) => void) => () => void
  requestAuth: (opts?: { mode?: 'unlock' | 'setup'; reason?: string }) => Promise<boolean>
  lock: () => Promise<void>
}

export interface WorkspaceExtensionContext {
  readonly kind: 'workspace'
  readonly extensionId: string
  readonly workspaceId: string
  readonly vaultPath: string
  readonly theme: ThemeState
  readonly textScale: number
  readonly vault: {
    getTree: () => Promise<VaultTreeNode[]>
    watch: (handler: (event: VaultWatchEvent) => void) => () => void
  }
  readonly rpc: ExtensionRpcApi
  readonly settings: ExtensionSettingsApi
  readonly services: ExtensionServicesApi
  readonly fileLayer: ExtensionFileLayerApi
  readonly navigation?: ExtensionNavigationApi
  readonly chat: {
    askAbout: (quote: ChatQuote) => void
    openChat: () => void
  }
  readonly onThemeChange: (handler: (theme: ThemeState) => void) => () => void
  readonly onTextScaleChange: (handler: (scale: number) => void) => () => void
  readonly onUpdateTextScale: (scale: number) => void
  readonly onRevealInFinder: (relPath: string) => void
  readonly onOpenExternal: (url: string) => Promise<void>
  readonly onSelectFile: (relPath: string) => void
  readonly onOpenWorkspace: (extensionId: string, workspaceId: string) => void
  readonly onOpenSettings: (tab?: string) => void
}

// =============================================================================
// Domain Model (Spec §5)
// =============================================================================

export type SpaceKind = 'apartment' | 'house' | 'building' | 'office' | 'other'

export interface SpaceSummary {
  id: string
  name: string
  kind: SpaceKind
  updatedAt: string
}

export interface SpacesIndexFile {
  schemaVersion: 1
  spaces: SpaceSummary[]
}

export interface ScenarioSummary {
  id: string
  name: string
  description?: string
  isAsBuilt: boolean
  isLocked?: boolean
  isArchived?: boolean
  basedOnScenarioId?: string
  createdAt: string
  updatedAt: string
}

export interface SpaceRecord {
  schemaVersion: 1
  id: string
  name: string
  kind: SpaceKind
  address?: string
  notes?: string
  defaultCeilingHeightMm: number
  northAngleDeg: number
  asBuiltScenarioId: string
  scenarios: ScenarioSummary[]
  createdAt: string
  updatedAt: string
}

export interface ScenarioDocument {
  schemaVersion: 1
  id: string
  spaceId: string
  floors: Floor[]
  updatedAt: string
}

export interface Floor {
  id: string
  name: string
  levelIndex: number
  elevationMm: number
  ceilingHeightMm: number
  slabThicknessMm: number
  traceUnderlay?: TraceUnderlay
  walls: Wall[]
  openings: Opening[]
  rooms: Room[]
  utilityPoints: UtilityPoint[]
  utilityRuns: UtilityRun[]
  furniture: FurnitureItem[]
  annotations: Annotation[]
}

export interface TraceUnderlay {
  assetPath: string
  filename: string
  naturalWidthPx: number
  naturalHeightPx: number
  originXMm: number
  originYMm: number
  scaleMmPerPx: number
  rotationDeg: number
  opacity: number
  visible: boolean
  locked: boolean
}

export type WallCoreMaterial =
  | 'concrete'
  | 'reinforced-concrete'
  | 'brick'
  | 'aerated-concrete'
  | 'drywall'
  | 'wood-frame'
  | 'metal-stud'
  | 'stone'
  | 'glass-block'
  | 'other'

export type SurfaceMaterial =
  | 'plaster'
  | 'paint'
  | 'wallpaper'
  | 'ceramic-tile'
  | 'porcelain-tile'
  | 'wood-panel'
  | 'exposed-brick'
  | 'exposed-concrete'
  | 'stone'
  | 'mirror'
  | 'acoustic-panel'
  | 'raw'
  | 'other'

export interface SurfaceFinish {
  material: SurfaceMaterial
  color: string
  notes?: string
}

export interface Point2D {
  x: number
  y: number
}

export interface Point3DMm {
  x: number
  y: number
  elevationMm: number
}

export interface Wall {
  id: string
  splitFromWallId?: string
  start: Point2D
  end: Point2D
  thicknessMm: number
  heightMm?: number
  baseElevationMm?: number
  core: {
    material: WallCoreMaterial
    loadBearing: boolean
    fireRated?: boolean
    notes?: string
  }
  leftFinish: SurfaceFinish
  rightFinish: SurfaceFinish
  notes?: string
}

export type OpeningKind =
  | 'door'
  | 'double-door'
  | 'sliding-door'
  | 'pocket-door'
  | 'window'
  | 'floor-window'
  | 'archway'

export interface Opening {
  id: string
  wallId: string
  kind: OpeningKind
  offsetMm: number
  widthMm: number
  heightMm: number
  sillHeightMm: number
  swingSide?: 'left' | 'right'
  hingeEnd?: 'start' | 'end'
  frameColor?: string
  notes?: string
}

export type RoomCategory =
  | 'living'
  | 'bedroom'
  | 'kitchen'
  | 'bathroom'
  | 'hallway'
  | 'office'
  | 'dining'
  | 'balcony'
  | 'storage'
  | 'utility'
  | 'other'

export type FloorMaterial =
  | 'hardwood'
  | 'engineered-wood'
  | 'parquet'
  | 'laminate'
  | 'ceramic-tile'
  | 'porcelain-tile'
  | 'stone'
  | 'microcement'
  | 'concrete'
  | 'carpet'
  | 'vinyl'
  | 'other'

export interface Room {
  id: string
  name: string
  category: RoomCategory
  polygon: Point2D[]
  floorFinish: {
    material: FloorMaterial
    color: string
    notes?: string
  }
  ceilingFinish: SurfaceFinish
  ceilingHeightMm?: number
  notes?: string
}

export type UtilitySystem = 'electrical' | 'plumbing' | 'hvac' | 'lighting' | 'network'

export type UtilityPointKind =
  | 'outlet'
  | 'double-outlet'
  | 'gfci-outlet'
  | 'switch'
  | 'dimmer'
  | 'breaker-panel'
  | 'junction-box'
  | 'appliance-hookup'
  | 'cold-water'
  | 'hot-water'
  | 'drain'
  | 'shutoff-valve'
  | 'water-meter'
  | 'boiler'
  | 'manifold'
  | 'radiator'
  | 'ac-unit'
  | 'vent-supply'
  | 'vent-exhaust'
  | 'thermostat'
  | 'underfloor-manifold'
  | 'ceiling-light'
  | 'recessed-spot'
  | 'wall-sconce'
  | 'pendant'
  | 'led-strip'
  | 'ethernet'
  | 'router'
  | 'intercom'

export interface UtilityPoint {
  id: string
  system: UtilitySystem
  kind: UtilityPointKind
  x: number
  y: number
  elevationMm: number
  wallId?: string
  wallSide?: 'left' | 'right'
  wallOffsetMm?: number
  circuitOrZone?: string
  label?: string
  notes?: string
}

export type UtilityRunKind =
  | 'power-cable'
  | 'lighting-cable'
  | 'data-cable'
  | 'cold-pipe'
  | 'hot-pipe'
  | 'drain-pipe'
  | 'gas-pipe'
  | 'heating-supply'
  | 'heating-return'
  | 'air-duct'

export type UtilityMounting = 'in-wall' | 'under-floor' | 'in-ceiling' | 'surface'

export interface UtilityRun {
  id: string
  system: UtilitySystem
  kind: UtilityRunKind
  mounting: UtilityMounting
  diameterMm?: number
  circuitOrZone?: string
  label?: string
  points: Point3DMm[]
  notes?: string
}

export type FurnitureCategory =
  | 'seating'
  | 'sleeping'
  | 'tables'
  | 'storage'
  | 'kitchen'
  | 'bathroom'
  | 'appliances'
  | 'lighting'
  | 'decor'
  | 'custom'

export type FurniturePreset =
  | 'sofa'
  | 'l-sofa'
  | 'armchair'
  | 'dining-chair'
  | 'office-chair'
  | 'stool'
  | 'bed-single'
  | 'bed-double'
  | 'bed-king'
  | 'dining-table'
  | 'round-table'
  | 'coffee-table'
  | 'desk'
  | 'nightstand'
  | 'wardrobe'
  | 'bookshelf'
  | 'dresser'
  | 'tv-console'
  | 'kitchen-base'
  | 'kitchen-wall'
  | 'kitchen-tall'
  | 'kitchen-island'
  | 'fridge'
  | 'stove'
  | 'dishwasher'
  | 'washer'
  | 'kitchen-sink'
  | 'bathroom-vanity'
  | 'toilet'
  | 'bathtub'
  | 'shower'
  | 'floor-lamp'
  | 'rug'
  | 'plant'
  | 'tv'
  | 'mirror-standing'
  | 'box'

export type FurnitureMaterial =
  | 'wood'
  | 'fabric'
  | 'leather'
  | 'metal'
  | 'glass'
  | 'ceramic'
  | 'stone'
  | 'plastic'
  | 'matte'

export interface FurnitureItem {
  id: string
  name: string
  category: FurnitureCategory
  preset: FurniturePreset
  x: number
  y: number
  elevationMm: number
  rotationDeg: number
  widthMm: number
  depthMm: number
  heightMm: number
  material: FurnitureMaterial
  color: string
  secondaryColor?: string
  customModelAsset?: string
  brand?: string
  url?: string
  notes?: string
  locked?: boolean
}

export interface Annotation {
  id: string
  kind: 'note' | 'dimension'
  x: number
  y: number
  endX?: number
  endY?: number
  text: string
  color?: string
}

// =============================================================================
// UI, Selection, Context, Bridge & Navigation Types
// =============================================================================

export type DisplayUnit = 'cm' | 'mm' | 'm' | 'ft-in'
export type ViewMode = '2d' | 'split' | '3d'

export type DraftTool =
  | 'select'
  | 'wall'
  | 'opening'
  | 'room'
  | 'furniture'
  | 'utility-point'
  | 'utility-run'
  | 'measure'
  | 'trace'

export interface LayerVisibility {
  grid: boolean
  dimensions: boolean
  wallFinishes: boolean
  rooms: boolean
  electrical: boolean
  plumbing: boolean
  hvac: boolean
  lighting: boolean
  network: boolean
  furniture: boolean
  trace: boolean
  diff: boolean
  annotations: boolean
}

export type CameraMode3D = 'orbit' | 'cutaway' | 'walk'

export type SelectionTarget =
  | { kind: 'wall'; id: string }
  | { kind: 'opening'; id: string }
  | { kind: 'room'; id: string }
  | { kind: 'utility-point'; id: string }
  | { kind: 'utility-run'; id: string }
  | { kind: 'furniture'; id: string }
  | { kind: 'annotation'; id: string }
  | null

export interface HoveredWallFace {
  wallId: string
  side: 'left' | 'right'
}

export interface SpacesActiveContext {
  spaceId: string | null
  scenarioId: string | null
  floorId: string | null
  viewMode: ViewMode
  selection: SelectionTarget
}

export interface SpacesChangedEventPayload {
  spaceId?: string
  scenarioId?: string
  floorId?: string
}

export interface SpacesGlobalBridge {
  vaultPath: string | null
  getActiveContext: () => SpacesActiveContext
  notifyChanged: (payload?: SpacesChangedEventPayload) => void
}

export interface SpacesNavigationPayload {
  spaceId?: string | null
  scenarioId?: string | null
  floorId?: string | null
  viewMode?: ViewMode
  selection?: SelectionTarget
}

export interface SpacesNavigationCommand {
  action: 'navigate'
  payload?: SpacesNavigationPayload
}

// =============================================================================
// Diff Types (Spec §5.3)
// =============================================================================

export type DiffStatus = 'added' | 'removed' | 'modified' | 'unchanged'

export type DiffEntityKind =
  | 'wall'
  | 'opening'
  | 'room'
  | 'utility-point'
  | 'utility-run'
  | 'furniture'
  | 'annotation'

export interface WallSpan {
  startMm: number
  endMm: number
}

export interface DiffItem {
  entityKind: DiffEntityKind
  id: string
  floorId: string
  status: DiffStatus
  summary: string
  changes?: string[]
  loadBearing?: boolean
  asBuiltWallId?: string
  removedSpans?: WallSpan[]
}

export interface FloorDiff {
  floorId: string
  floorName: string
  status: DiffStatus
  items: DiffItem[]
  loadBearingAlert: boolean
}

export interface ScenarioDiff {
  spaceId: string
  asBuiltScenarioId: string
  scenarioId: string
  loadBearingAlert: boolean
  loadBearingAlerts: DiffItem[]
  floors: FloorDiff[]
  counts: {
    added: number
    removed: number
    modified: number
    unchanged: number
  }
}

// =============================================================================
// Measurements & Quantity Takeoffs (Spec §5.4)
// =============================================================================

export interface RoomMeasurement {
  roomId: string
  name: string
  category: RoomCategory
  areaSqMm: number
  perimeterMm: number
  ceilingHeightMm: number
}

export interface WallFinishArea {
  material: SurfaceMaterial
  color: string
  areaSqMm: number
}

export interface WallCoreLength {
  material: WallCoreMaterial
  loadBearing: boolean
  lengthMm: number
  count: number
}

export interface UtilityRunLength {
  system: UtilitySystem
  kind: UtilityRunKind
  lengthMm: number
  count: number
}

export interface FloorMeasurements {
  floorId: string
  floorName: string
  levelIndex: number
  totalNetFloorAreaSqMm: number
  rooms: RoomMeasurement[]
  wallCount: number
  openingCount: number
  utilityPointCount: number
  furnitureCount: number
  wallFinishAreas: WallFinishArea[]
  wallCoreLengths: WallCoreLength[]
  utilityRunLengths: UtilityRunLength[]
}

export interface ScenarioMeasurements {
  spaceId: string
  scenarioId: string
  totalNetFloorAreaSqMm: number
  floors: FloorMeasurements[]
  wallFinishAreas: WallFinishArea[]
  wallCoreLengths: WallCoreLength[]
  utilityRunLengths: UtilityRunLength[]
}
