import type {
  FloorMaterial,
  FurnitureCategory,
  FurnitureMaterial,
  FurniturePreset,
  SurfaceMaterial,
  UtilityMounting,
  UtilityPointKind,
  UtilityRunKind,
  UtilitySystem,
  WallCoreMaterial
} from './types'

export interface FurniturePresetSpec {
  preset: FurniturePreset
  label: string
  category: FurnitureCategory
  defaultWidthMm: number
  defaultDepthMm: number
  defaultHeightMm: number
  defaultElevationMm: number
  defaultMaterial: FurnitureMaterial
  defaultColor: string
  defaultSecondaryColor?: string
}

export const FURNITURE_CATALOG: Record<FurniturePreset, FurniturePresetSpec> = {
  sofa: {
    preset: 'sofa',
    label: 'Sofa',
    category: 'seating',
    defaultWidthMm: 2100,
    defaultDepthMm: 900,
    defaultHeightMm: 820,
    defaultElevationMm: 0,
    defaultMaterial: 'fabric',
    defaultColor: '#6f7a85',
    defaultSecondaryColor: '#4a5058'
  },
  'l-sofa': {
    preset: 'l-sofa',
    label: 'L-Shaped Sofa',
    category: 'seating',
    defaultWidthMm: 2600,
    defaultDepthMm: 1650,
    defaultHeightMm: 820,
    defaultElevationMm: 0,
    defaultMaterial: 'fabric',
    defaultColor: '#6f7a85',
    defaultSecondaryColor: '#4a5058'
  },
  armchair: {
    preset: 'armchair',
    label: 'Armchair',
    category: 'seating',
    defaultWidthMm: 820,
    defaultDepthMm: 840,
    defaultHeightMm: 860,
    defaultElevationMm: 0,
    defaultMaterial: 'fabric',
    defaultColor: '#8d7462',
    defaultSecondaryColor: '#4f4238'
  },
  'dining-chair': {
    preset: 'dining-chair',
    label: 'Dining Chair',
    category: 'seating',
    defaultWidthMm: 460,
    defaultDepthMm: 500,
    defaultHeightMm: 840,
    defaultElevationMm: 0,
    defaultMaterial: 'wood',
    defaultColor: '#9c7853',
    defaultSecondaryColor: '#7a5b3b'
  },
  'office-chair': {
    preset: 'office-chair',
    label: 'Office Chair',
    category: 'seating',
    defaultWidthMm: 620,
    defaultDepthMm: 620,
    defaultHeightMm: 1120,
    defaultElevationMm: 0,
    defaultMaterial: 'fabric',
    defaultColor: '#444b54',
    defaultSecondaryColor: '#2f3338'
  },
  stool: {
    preset: 'stool',
    label: 'Stool',
    category: 'seating',
    defaultWidthMm: 380,
    defaultDepthMm: 380,
    defaultHeightMm: 650,
    defaultElevationMm: 0,
    defaultMaterial: 'wood',
    defaultColor: '#a6815b',
    defaultSecondaryColor: '#3b3f46'
  },
  'bed-single': {
    preset: 'bed-single',
    label: 'Single Bed',
    category: 'sleeping',
    defaultWidthMm: 1000,
    defaultDepthMm: 2050,
    defaultHeightMm: 900,
    defaultElevationMm: 0,
    defaultMaterial: 'fabric',
    defaultColor: '#d8d5ce',
    defaultSecondaryColor: '#7d6247'
  },
  'bed-double': {
    preset: 'bed-double',
    label: 'Double Bed',
    category: 'sleeping',
    defaultWidthMm: 1550,
    defaultDepthMm: 2080,
    defaultHeightMm: 950,
    defaultElevationMm: 0,
    defaultMaterial: 'fabric',
    defaultColor: '#d8d5ce',
    defaultSecondaryColor: '#7d6247'
  },
  'bed-king': {
    preset: 'bed-king',
    label: 'King Bed',
    category: 'sleeping',
    defaultWidthMm: 1900,
    defaultDepthMm: 2100,
    defaultHeightMm: 1000,
    defaultElevationMm: 0,
    defaultMaterial: 'fabric',
    defaultColor: '#d8d5ce',
    defaultSecondaryColor: '#7d6247'
  },
  'dining-table': {
    preset: 'dining-table',
    label: 'Dining Table',
    category: 'tables',
    defaultWidthMm: 1800,
    defaultDepthMm: 900,
    defaultHeightMm: 750,
    defaultElevationMm: 0,
    defaultMaterial: 'wood',
    defaultColor: '#a67c52',
    defaultSecondaryColor: '#59432f'
  },
  'round-table': {
    preset: 'round-table',
    label: 'Round Table',
    category: 'tables',
    defaultWidthMm: 1100,
    defaultDepthMm: 1100,
    defaultHeightMm: 750,
    defaultElevationMm: 0,
    defaultMaterial: 'wood',
    defaultColor: '#a67c52',
    defaultSecondaryColor: '#59432f'
  },
  'coffee-table': {
    preset: 'coffee-table',
    label: 'Coffee Table',
    category: 'tables',
    defaultWidthMm: 1100,
    defaultDepthMm: 600,
    defaultHeightMm: 420,
    defaultElevationMm: 0,
    defaultMaterial: 'wood',
    defaultColor: '#8e6b4a',
    defaultSecondaryColor: '#383c42'
  },
  desk: {
    preset: 'desk',
    label: 'Desk',
    category: 'tables',
    defaultWidthMm: 1400,
    defaultDepthMm: 700,
    defaultHeightMm: 740,
    defaultElevationMm: 0,
    defaultMaterial: 'wood',
    defaultColor: '#b08a60',
    defaultSecondaryColor: '#3f434a'
  },
  nightstand: {
    preset: 'nightstand',
    label: 'Nightstand',
    category: 'tables',
    defaultWidthMm: 480,
    defaultDepthMm: 420,
    defaultHeightMm: 520,
    defaultElevationMm: 0,
    defaultMaterial: 'wood',
    defaultColor: '#9a7752',
    defaultSecondaryColor: '#5d4732'
  },
  wardrobe: {
    preset: 'wardrobe',
    label: 'Wardrobe',
    category: 'storage',
    defaultWidthMm: 1600,
    defaultDepthMm: 600,
    defaultHeightMm: 2200,
    defaultElevationMm: 0,
    defaultMaterial: 'wood',
    defaultColor: '#c9b89f',
    defaultSecondaryColor: '#7c6d59'
  },
  bookshelf: {
    preset: 'bookshelf',
    label: 'Bookshelf',
    category: 'storage',
    defaultWidthMm: 900,
    defaultDepthMm: 320,
    defaultHeightMm: 1950,
    defaultElevationMm: 0,
    defaultMaterial: 'wood',
    defaultColor: '#9c7853',
    defaultSecondaryColor: '#73563a'
  },
  dresser: {
    preset: 'dresser',
    label: 'Dresser',
    category: 'storage',
    defaultWidthMm: 1100,
    defaultDepthMm: 480,
    defaultHeightMm: 860,
    defaultElevationMm: 0,
    defaultMaterial: 'wood',
    defaultColor: '#b89670',
    defaultSecondaryColor: '#6e563c'
  },
  'tv-console': {
    preset: 'tv-console',
    label: 'TV Console',
    category: 'storage',
    defaultWidthMm: 1800,
    defaultDepthMm: 420,
    defaultHeightMm: 480,
    defaultElevationMm: 0,
    defaultMaterial: 'wood',
    defaultColor: '#7a5e45',
    defaultSecondaryColor: '#3d352e'
  },
  'kitchen-base': {
    preset: 'kitchen-base',
    label: 'Kitchen Base Cabinet',
    category: 'kitchen',
    defaultWidthMm: 600,
    defaultDepthMm: 600,
    defaultHeightMm: 860,
    defaultElevationMm: 0,
    defaultMaterial: 'wood',
    defaultColor: '#d4d0c7',
    defaultSecondaryColor: '#8a867e'
  },
  'kitchen-wall': {
    preset: 'kitchen-wall',
    label: 'Kitchen Wall Cabinet',
    category: 'kitchen',
    defaultWidthMm: 600,
    defaultDepthMm: 340,
    defaultHeightMm: 720,
    defaultElevationMm: 1450,
    defaultMaterial: 'wood',
    defaultColor: '#d9d5cc',
    defaultSecondaryColor: '#78756f'
  },
  'kitchen-tall': {
    preset: 'kitchen-tall',
    label: 'Kitchen Tall Cabinet',
    category: 'kitchen',
    defaultWidthMm: 600,
    defaultDepthMm: 600,
    defaultHeightMm: 2200,
    defaultElevationMm: 0,
    defaultMaterial: 'wood',
    defaultColor: '#cec9bf',
    defaultSecondaryColor: '#76736c'
  },
  'kitchen-island': {
    preset: 'kitchen-island',
    label: 'Kitchen Island',
    category: 'kitchen',
    defaultWidthMm: 1800,
    defaultDepthMm: 900,
    defaultHeightMm: 900,
    defaultElevationMm: 0,
    defaultMaterial: 'stone',
    defaultColor: '#d8d6d0',
    defaultSecondaryColor: '#5b646e'
  },
  fridge: {
    preset: 'fridge',
    label: 'Refrigerator',
    category: 'appliances',
    defaultWidthMm: 700,
    defaultDepthMm: 720,
    defaultHeightMm: 1900,
    defaultElevationMm: 0,
    defaultMaterial: 'metal',
    defaultColor: '#c7ccd1',
    defaultSecondaryColor: '#8b939b'
  },
  stove: {
    preset: 'stove',
    label: 'Stove / Range',
    category: 'appliances',
    defaultWidthMm: 600,
    defaultDepthMm: 600,
    defaultHeightMm: 860,
    defaultElevationMm: 0,
    defaultMaterial: 'metal',
    defaultColor: '#b8bec4',
    defaultSecondaryColor: '#2f3338'
  },
  dishwasher: {
    preset: 'dishwasher',
    label: 'Dishwasher',
    category: 'appliances',
    defaultWidthMm: 600,
    defaultDepthMm: 600,
    defaultHeightMm: 850,
    defaultElevationMm: 0,
    defaultMaterial: 'metal',
    defaultColor: '#c4c9ce',
    defaultSecondaryColor: '#7d858c'
  },
  washer: {
    preset: 'washer',
    label: 'Washing Machine',
    category: 'appliances',
    defaultWidthMm: 600,
    defaultDepthMm: 600,
    defaultHeightMm: 850,
    defaultElevationMm: 0,
    defaultMaterial: 'matte',
    defaultColor: '#e2e4e6',
    defaultSecondaryColor: '#4d545c'
  },
  'kitchen-sink': {
    preset: 'kitchen-sink',
    label: 'Kitchen Sink',
    category: 'kitchen',
    defaultWidthMm: 800,
    defaultDepthMm: 600,
    defaultHeightMm: 860,
    defaultElevationMm: 0,
    defaultMaterial: 'ceramic',
    defaultColor: '#d4d1c9',
    defaultSecondaryColor: '#9aa1a8'
  },
  'bathroom-vanity': {
    preset: 'bathroom-vanity',
    label: 'Bathroom Vanity',
    category: 'bathroom',
    defaultWidthMm: 800,
    defaultDepthMm: 480,
    defaultHeightMm: 850,
    defaultElevationMm: 0,
    defaultMaterial: 'wood',
    defaultColor: '#cfd2d4',
    defaultSecondaryColor: '#f0f1f2'
  },
  toilet: {
    preset: 'toilet',
    label: 'Toilet',
    category: 'bathroom',
    defaultWidthMm: 400,
    defaultDepthMm: 680,
    defaultHeightMm: 780,
    defaultElevationMm: 0,
    defaultMaterial: 'ceramic',
    defaultColor: '#edf0f2',
    defaultSecondaryColor: '#cdd2d6'
  },
  bathtub: {
    preset: 'bathtub',
    label: 'Bathtub',
    category: 'bathroom',
    defaultWidthMm: 1700,
    defaultDepthMm: 750,
    defaultHeightMm: 580,
    defaultElevationMm: 0,
    defaultMaterial: 'ceramic',
    defaultColor: '#eef1f3',
    defaultSecondaryColor: '#b9c0c7'
  },
  shower: {
    preset: 'shower',
    label: 'Shower',
    category: 'bathroom',
    defaultWidthMm: 900,
    defaultDepthMm: 900,
    defaultHeightMm: 2100,
    defaultElevationMm: 0,
    defaultMaterial: 'glass',
    defaultColor: '#d5e4ec',
    defaultSecondaryColor: '#8e9aa3'
  },
  'floor-lamp': {
    preset: 'floor-lamp',
    label: 'Floor Lamp',
    category: 'lighting',
    defaultWidthMm: 360,
    defaultDepthMm: 360,
    defaultHeightMm: 1580,
    defaultElevationMm: 0,
    defaultMaterial: 'metal',
    defaultColor: '#3f444a',
    defaultSecondaryColor: '#f0dfc0'
  },
  rug: {
    preset: 'rug',
    label: 'Rug',
    category: 'decor',
    defaultWidthMm: 2400,
    defaultDepthMm: 1700,
    defaultHeightMm: 12,
    defaultElevationMm: 0,
    defaultMaterial: 'fabric',
    defaultColor: '#b8a998',
    defaultSecondaryColor: '#8f8070'
  },
  plant: {
    preset: 'plant',
    label: 'Plant',
    category: 'decor',
    defaultWidthMm: 420,
    defaultDepthMm: 420,
    defaultHeightMm: 950,
    defaultElevationMm: 0,
    defaultMaterial: 'matte',
    defaultColor: '#5b8559',
    defaultSecondaryColor: '#a86d4c'
  },
  tv: {
    preset: 'tv',
    label: 'Wall TV',
    category: 'decor',
    defaultWidthMm: 1450,
    defaultDepthMm: 80,
    defaultHeightMm: 840,
    defaultElevationMm: 1100,
    defaultMaterial: 'plastic',
    defaultColor: '#24272b',
    defaultSecondaryColor: '#4a5058'
  },
  'mirror-standing': {
    preset: 'mirror-standing',
    label: 'Standing Mirror',
    category: 'decor',
    defaultWidthMm: 520,
    defaultDepthMm: 60,
    defaultHeightMm: 1700,
    defaultElevationMm: 0,
    defaultMaterial: 'glass',
    defaultColor: '#c7d7e2',
    defaultSecondaryColor: '#75624f'
  },
  box: {
    preset: 'box',
    label: 'Custom Box',
    category: 'custom',
    defaultWidthMm: 600,
    defaultDepthMm: 600,
    defaultHeightMm: 600,
    defaultElevationMm: 0,
    defaultMaterial: 'matte',
    defaultColor: '#9aa0a6',
    defaultSecondaryColor: '#6e7378'
  }
}

export function getFurniturePresetSpec(preset: FurniturePreset): FurniturePresetSpec {
  return FURNITURE_CATALOG[preset]
}

export interface WallCoreSpec {
  material: WallCoreMaterial
  label: string
  defaultThicknessMm: number
  defaultLoadBearing: boolean
  fillColor: string
  hatchColor: string
}

export const WALL_CORE_SPECS: Record<WallCoreMaterial, WallCoreSpec> = {
  concrete: {
    material: 'concrete',
    label: 'Concrete',
    defaultThicknessMm: 200,
    defaultLoadBearing: true,
    fillColor: '#7e848b',
    hatchColor: '#545960'
  },
  'reinforced-concrete': {
    material: 'reinforced-concrete',
    label: 'Reinforced Concrete',
    defaultThicknessMm: 220,
    defaultLoadBearing: true,
    fillColor: '#707780',
    hatchColor: '#484d54'
  },
  brick: {
    material: 'brick',
    label: 'Brick',
    defaultThicknessMm: 250,
    defaultLoadBearing: true,
    fillColor: '#a66b56',
    hatchColor: '#774534'
  },
  'aerated-concrete': {
    material: 'aerated-concrete',
    label: 'Aerated Concrete',
    defaultThicknessMm: 150,
    defaultLoadBearing: false,
    fillColor: '#a9aeb2',
    hatchColor: '#757b80'
  },
  drywall: {
    material: 'drywall',
    label: 'Drywall',
    defaultThicknessMm: 100,
    defaultLoadBearing: false,
    fillColor: '#b7bac0',
    hatchColor: '#868b92'
  },
  'wood-frame': {
    material: 'wood-frame',
    label: 'Wood Frame',
    defaultThicknessMm: 120,
    defaultLoadBearing: false,
    fillColor: '#b39574',
    hatchColor: '#7f6548'
  },
  'metal-stud': {
    material: 'metal-stud',
    label: 'Metal Stud',
    defaultThicknessMm: 100,
    defaultLoadBearing: false,
    fillColor: '#9aa4ad',
    hatchColor: '#69727a'
  },
  stone: {
    material: 'stone',
    label: 'Stone',
    defaultThicknessMm: 300,
    defaultLoadBearing: true,
    fillColor: '#8f8d84',
    hatchColor: '#636159'
  },
  'glass-block': {
    material: 'glass-block',
    label: 'Glass Block',
    defaultThicknessMm: 80,
    defaultLoadBearing: false,
    fillColor: '#a7c6d4',
    hatchColor: '#6c92a3'
  },
  other: {
    material: 'other',
    label: 'Other',
    defaultThicknessMm: 120,
    defaultLoadBearing: false,
    fillColor: '#9c9ea3',
    hatchColor: '#6e7075'
  }
}

export interface SurfaceMaterialSpec {
  material: SurfaceMaterial
  label: string
  defaultColor: string
  roughness: number
  metalness: number
}

export const SURFACE_MATERIAL_SPECS: Record<SurfaceMaterial, SurfaceMaterialSpec> = {
  plaster: {
    material: 'plaster',
    label: 'Plaster',
    defaultColor: '#e8e5de',
    roughness: 0.9,
    metalness: 0
  },
  paint: {
    material: 'paint',
    label: 'Paint',
    defaultColor: '#eceae4',
    roughness: 0.78,
    metalness: 0
  },
  wallpaper: {
    material: 'wallpaper',
    label: 'Wallpaper',
    defaultColor: '#dfd8cc',
    roughness: 0.88,
    metalness: 0
  },
  'ceramic-tile': {
    material: 'ceramic-tile',
    label: 'Ceramic Tile',
    defaultColor: '#dce3e6',
    roughness: 0.32,
    metalness: 0.04
  },
  'porcelain-tile': {
    material: 'porcelain-tile',
    label: 'Porcelain Tile',
    defaultColor: '#cfd4d6',
    roughness: 0.25,
    metalness: 0.05
  },
  'wood-panel': {
    material: 'wood-panel',
    label: 'Wood Panel',
    defaultColor: '#b38f6a',
    roughness: 0.65,
    metalness: 0
  },
  'exposed-brick': {
    material: 'exposed-brick',
    label: 'Exposed Brick',
    defaultColor: '#9c5a46',
    roughness: 0.92,
    metalness: 0
  },
  'exposed-concrete': {
    material: 'exposed-concrete',
    label: 'Exposed Concrete',
    defaultColor: '#989c9f',
    roughness: 0.86,
    metalness: 0.02
  },
  stone: {
    material: 'stone',
    label: 'Stone',
    defaultColor: '#b4afa4',
    roughness: 0.74,
    metalness: 0.02
  },
  mirror: {
    material: 'mirror',
    label: 'Mirror',
    defaultColor: '#c9d7e0',
    roughness: 0.05,
    metalness: 0.92
  },
  'acoustic-panel': {
    material: 'acoustic-panel',
    label: 'Acoustic Panel',
    defaultColor: '#7f848a',
    roughness: 0.95,
    metalness: 0
  },
  raw: {
    material: 'raw',
    label: 'Raw Core',
    defaultColor: '#a2a5a9',
    roughness: 0.94,
    metalness: 0
  },
  other: {
    material: 'other',
    label: 'Other',
    defaultColor: '#d0d0cc',
    roughness: 0.8,
    metalness: 0
  }
}

export interface FloorMaterialSpec {
  material: FloorMaterial
  label: string
  defaultColor: string
  roughness: number
  metalness: number
}

export const FLOOR_MATERIAL_SPECS: Record<FloorMaterial, FloorMaterialSpec> = {
  hardwood: {
    material: 'hardwood',
    label: 'Hardwood',
    defaultColor: '#b58d63',
    roughness: 0.58,
    metalness: 0
  },
  'engineered-wood': {
    material: 'engineered-wood',
    label: 'Engineered Wood',
    defaultColor: '#c29f77',
    roughness: 0.55,
    metalness: 0
  },
  parquet: {
    material: 'parquet',
    label: 'Parquet',
    defaultColor: '#ad8457',
    roughness: 0.52,
    metalness: 0
  },
  laminate: {
    material: 'laminate',
    label: 'Laminate',
    defaultColor: '#bfa17e',
    roughness: 0.48,
    metalness: 0
  },
  'ceramic-tile': {
    material: 'ceramic-tile',
    label: 'Ceramic Tile',
    defaultColor: '#cfd5d8',
    roughness: 0.34,
    metalness: 0.04
  },
  'porcelain-tile': {
    material: 'porcelain-tile',
    label: 'Porcelain Tile',
    defaultColor: '#bfc5c9',
    roughness: 0.28,
    metalness: 0.05
  },
  stone: {
    material: 'stone',
    label: 'Stone',
    defaultColor: '#a8a399',
    roughness: 0.68,
    metalness: 0.02
  },
  microcement: {
    material: 'microcement',
    label: 'Microcement',
    defaultColor: '#aca9a2',
    roughness: 0.62,
    metalness: 0.02
  },
  concrete: {
    material: 'concrete',
    label: 'Concrete',
    defaultColor: '#919599',
    roughness: 0.85,
    metalness: 0.02
  },
  carpet: {
    material: 'carpet',
    label: 'Carpet',
    defaultColor: '#9c958c',
    roughness: 0.96,
    metalness: 0
  },
  vinyl: {
    material: 'vinyl',
    label: 'Vinyl',
    defaultColor: '#b7aa98',
    roughness: 0.45,
    metalness: 0
  },
  other: {
    material: 'other',
    label: 'Other',
    defaultColor: '#bdbbb6',
    roughness: 0.72,
    metalness: 0
  }
}

export const UTILITY_SYSTEM_COLORS: Record<UtilitySystem, string> = {
  electrical: '#e09f2d',
  plumbing: '#3b82f6',
  hvac: '#14b8a6',
  lighting: '#eab308',
  network: '#8b5cf6'
}

export interface UtilityPointSpec {
  kind: UtilityPointKind
  system: UtilitySystem
  label: string
  defaultElevationMm: number
  wallMounted: boolean
}

export const UTILITY_POINT_SPECS: Record<UtilityPointKind, UtilityPointSpec> = {
  outlet: {
    kind: 'outlet',
    system: 'electrical',
    label: 'Outlet',
    defaultElevationMm: 300,
    wallMounted: true
  },
  'double-outlet': {
    kind: 'double-outlet',
    system: 'electrical',
    label: 'Double Outlet',
    defaultElevationMm: 300,
    wallMounted: true
  },
  'gfci-outlet': {
    kind: 'gfci-outlet',
    system: 'electrical',
    label: 'GFCI Outlet',
    defaultElevationMm: 1100,
    wallMounted: true
  },
  switch: {
    kind: 'switch',
    system: 'electrical',
    label: 'Switch',
    defaultElevationMm: 1100,
    wallMounted: true
  },
  dimmer: {
    kind: 'dimmer',
    system: 'electrical',
    label: 'Dimmer',
    defaultElevationMm: 1100,
    wallMounted: true
  },
  'breaker-panel': {
    kind: 'breaker-panel',
    system: 'electrical',
    label: 'Breaker Panel',
    defaultElevationMm: 1500,
    wallMounted: true
  },
  'junction-box': {
    kind: 'junction-box',
    system: 'electrical',
    label: 'Junction Box',
    defaultElevationMm: 2300,
    wallMounted: true
  },
  'appliance-hookup': {
    kind: 'appliance-hookup',
    system: 'electrical',
    label: 'Appliance Hookup',
    defaultElevationMm: 500,
    wallMounted: true
  },
  'cold-water': {
    kind: 'cold-water',
    system: 'plumbing',
    label: 'Cold Water',
    defaultElevationMm: 550,
    wallMounted: true
  },
  'hot-water': {
    kind: 'hot-water',
    system: 'plumbing',
    label: 'Hot Water',
    defaultElevationMm: 550,
    wallMounted: true
  },
  drain: {
    kind: 'drain',
    system: 'plumbing',
    label: 'Drain',
    defaultElevationMm: 450,
    wallMounted: true
  },
  'shutoff-valve': {
    kind: 'shutoff-valve',
    system: 'plumbing',
    label: 'Shutoff Valve',
    defaultElevationMm: 600,
    wallMounted: true
  },
  'water-meter': {
    kind: 'water-meter',
    system: 'plumbing',
    label: 'Water Meter',
    defaultElevationMm: 900,
    wallMounted: true
  },
  boiler: {
    kind: 'boiler',
    system: 'plumbing',
    label: 'Boiler',
    defaultElevationMm: 1400,
    wallMounted: true
  },
  manifold: {
    kind: 'manifold',
    system: 'plumbing',
    label: 'Plumbing Manifold',
    defaultElevationMm: 700,
    wallMounted: true
  },
  radiator: {
    kind: 'radiator',
    system: 'hvac',
    label: 'Radiator',
    defaultElevationMm: 150,
    wallMounted: true
  },
  'ac-unit': {
    kind: 'ac-unit',
    system: 'hvac',
    label: 'AC Unit',
    defaultElevationMm: 2200,
    wallMounted: true
  },
  'vent-supply': {
    kind: 'vent-supply',
    system: 'hvac',
    label: 'Supply Vent',
    defaultElevationMm: 2500,
    wallMounted: false
  },
  'vent-exhaust': {
    kind: 'vent-exhaust',
    system: 'hvac',
    label: 'Exhaust Vent',
    defaultElevationMm: 2500,
    wallMounted: false
  },
  thermostat: {
    kind: 'thermostat',
    system: 'hvac',
    label: 'Thermostat',
    defaultElevationMm: 1450,
    wallMounted: true
  },
  'underfloor-manifold': {
    kind: 'underfloor-manifold',
    system: 'hvac',
    label: 'Underfloor Manifold',
    defaultElevationMm: 500,
    wallMounted: true
  },
  'ceiling-light': {
    kind: 'ceiling-light',
    system: 'lighting',
    label: 'Ceiling Light',
    defaultElevationMm: 2700,
    wallMounted: false
  },
  'recessed-spot': {
    kind: 'recessed-spot',
    system: 'lighting',
    label: 'Recessed Spot',
    defaultElevationMm: 2700,
    wallMounted: false
  },
  'wall-sconce': {
    kind: 'wall-sconce',
    system: 'lighting',
    label: 'Wall Sconce',
    defaultElevationMm: 1700,
    wallMounted: true
  },
  pendant: {
    kind: 'pendant',
    system: 'lighting',
    label: 'Pendant Light',
    defaultElevationMm: 2700,
    wallMounted: false
  },
  'led-strip': {
    kind: 'led-strip',
    system: 'lighting',
    label: 'LED Strip',
    defaultElevationMm: 2650,
    wallMounted: false
  },
  ethernet: {
    kind: 'ethernet',
    system: 'network',
    label: 'Ethernet Port',
    defaultElevationMm: 300,
    wallMounted: true
  },
  router: {
    kind: 'router',
    system: 'network',
    label: 'Router',
    defaultElevationMm: 1200,
    wallMounted: true
  },
  intercom: {
    kind: 'intercom',
    system: 'network',
    label: 'Intercom',
    defaultElevationMm: 1450,
    wallMounted: true
  }
}

export interface UtilityRunSpec {
  kind: UtilityRunKind
  system: UtilitySystem
  label: string
  defaultMounting: UtilityMounting
  defaultDiameterMm: number
  defaultElevationMm: number
  color: string
}

export const UTILITY_RUN_SPECS: Record<UtilityRunKind, UtilityRunSpec> = {
  'power-cable': {
    kind: 'power-cable',
    system: 'electrical',
    label: 'Power Cable',
    defaultMounting: 'in-wall',
    defaultDiameterMm: 16,
    defaultElevationMm: 300,
    color: UTILITY_SYSTEM_COLORS.electrical
  },
  'lighting-cable': {
    kind: 'lighting-cable',
    system: 'lighting',
    label: 'Lighting Cable',
    defaultMounting: 'in-ceiling',
    defaultDiameterMm: 16,
    defaultElevationMm: 2650,
    color: UTILITY_SYSTEM_COLORS.lighting
  },
  'data-cable': {
    kind: 'data-cable',
    system: 'network',
    label: 'Data Cable',
    defaultMounting: 'in-wall',
    defaultDiameterMm: 16,
    defaultElevationMm: 300,
    color: UTILITY_SYSTEM_COLORS.network
  },
  'cold-pipe': {
    kind: 'cold-pipe',
    system: 'plumbing',
    label: 'Cold Water Pipe',
    defaultMounting: 'in-wall',
    defaultDiameterMm: 20,
    defaultElevationMm: 500,
    color: '#3b82f6'
  },
  'hot-pipe': {
    kind: 'hot-pipe',
    system: 'plumbing',
    label: 'Hot Water Pipe',
    defaultMounting: 'in-wall',
    defaultDiameterMm: 20,
    defaultElevationMm: 580,
    color: '#ef4444'
  },
  'drain-pipe': {
    kind: 'drain-pipe',
    system: 'plumbing',
    label: 'Drain Pipe',
    defaultMounting: 'under-floor',
    defaultDiameterMm: 50,
    defaultElevationMm: -60,
    color: '#64748b'
  },
  'gas-pipe': {
    kind: 'gas-pipe',
    system: 'plumbing',
    label: 'Gas Pipe',
    defaultMounting: 'surface',
    defaultDiameterMm: 22,
    defaultElevationMm: 2100,
    color: '#d97706'
  },
  'heating-supply': {
    kind: 'heating-supply',
    system: 'hvac',
    label: 'Heating Supply',
    defaultMounting: 'under-floor',
    defaultDiameterMm: 20,
    defaultElevationMm: -40,
    color: '#ea580c'
  },
  'heating-return': {
    kind: 'heating-return',
    system: 'hvac',
    label: 'Heating Return',
    defaultMounting: 'under-floor',
    defaultDiameterMm: 20,
    defaultElevationMm: -40,
    color: '#0ea5e9'
  },
  'air-duct': {
    kind: 'air-duct',
    system: 'hvac',
    label: 'Air Duct',
    defaultMounting: 'in-ceiling',
    defaultDiameterMm: 125,
    defaultElevationMm: 2550,
    color: UTILITY_SYSTEM_COLORS.hvac
  }
}
