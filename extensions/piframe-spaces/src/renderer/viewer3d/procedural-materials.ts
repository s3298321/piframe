/**
 * Cached procedural PBR material & in-memory canvas texture generator.
 * Gracefully degrades to flat MeshStandardMaterials when a 2D canvas context
 * is unavailable (e.g., headless Node unit tests).
 */

import * as THREE from 'three'
import {
  FLOOR_MATERIAL_SPECS,
  SURFACE_MATERIAL_SPECS,
  WALL_CORE_SPECS
} from '../../shared/catalog'
import type {
  FloorMaterial,
  FurnitureMaterial,
  SurfaceFinish,
  SurfaceMaterial,
  WallCoreMaterial
} from '../../shared/types'

export type ProceduralPattern =
  | 'wood'
  | 'tile'
  | 'brick'
  | 'concrete'
  | 'plaster'
  | 'fabric'
  | 'metal'
  | 'glass'
  | 'flat'

export interface MaterialOptions {
  xray?: boolean
  polygonOffset?: boolean
  side?: THREE.Side
}

const XRAY_OPACITY = 0.22

function normalizeColor(hex: string | undefined, fallback: string): string {
  const raw = (hex ?? '').trim().toLowerCase()
  if (/^#[0-9a-f]{3}([0-9a-f]{3})?$/.test(raw)) return raw
  return fallback.toLowerCase()
}

function hash2d(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123
  return s - Math.floor(s)
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)))
}

function tryCreateCanvasTexture(
  pattern: ProceduralPattern,
  repeatX = 1,
  repeatY = 1
): THREE.CanvasTexture | null {
  if (pattern === 'flat') return null
  if (typeof document === 'undefined') return null

  let canvas: HTMLCanvasElement
  let ctx: CanvasRenderingContext2D | null = null
  try {
    canvas = document.createElement('canvas')
    canvas.width = 256
    canvas.height = 256
    ctx = canvas.getContext('2d')
  } catch {
    return null
  }
  if (!ctx) return null

  const size = 256
  // Neutral bright base so material.color preserves user-selected tint accurately
  ctx.fillStyle = '#f2f2f2'
  ctx.fillRect(0, 0, size, size)

  switch (pattern) {
    case 'wood': {
      const planks = 4
      const plankH = size / planks
      for (let p = 0; p < planks; p++) {
        const y0 = p * plankH
        const tone = 228 + Math.floor(hash2d(p, 3) * 20)
        ctx.fillStyle = `rgb(${tone},${tone - 2},${tone - 5})`
        ctx.fillRect(0, y0, size, plankH)

        for (let y = 0; y < plankH; y += 2) {
          const wave = Math.sin((y0 + y) * 0.35 + p * 1.7) * 0.5 + 0.5
          const grain = 212 + Math.floor(wave * 24 + hash2d(p, y) * 10)
          ctx.fillStyle = `rgba(${grain},${grain - 3},${grain - 6},0.45)`
          ctx.fillRect(0, y0 + y, size, 1.5)
        }
        // Horizontal plank seam
        ctx.fillStyle = 'rgba(90,82,72,0.45)'
        ctx.fillRect(0, y0, size, 2)
        // Staggered vertical seam
        const seamX = Math.floor(((p * 0.37 + 0.2) % 1) * size)
        ctx.fillRect(seamX, y0, 2, plankH)
      }
      break
    }

    case 'tile': {
      const cells = 4
      const cell = size / cells
      for (let row = 0; row < cells; row++) {
        for (let col = 0; col < cells; col++) {
          const tone = 236 + Math.floor(hash2d(col, row) * 16)
          ctx.fillStyle = `rgb(${tone},${tone},${tone})`
          ctx.fillRect(col * cell + 3, row * cell + 3, cell - 6, cell - 6)
        }
      }
      ctx.strokeStyle = 'rgba(130,136,142,0.65)'
      ctx.lineWidth = 4
      for (let i = 0; i <= cells; i++) {
        const p = i * cell
        ctx.beginPath()
        ctx.moveTo(p, 0)
        ctx.lineTo(p, size)
        ctx.stroke()
        ctx.beginPath()
        ctx.moveTo(0, p)
        ctx.lineTo(size, p)
        ctx.stroke()
      }
      break
    }

    case 'brick': {
      // Mortar background
      ctx.fillStyle = 'rgb(205,202,196)'
      ctx.fillRect(0, 0, size, size)
      const rows = 8
      const cols = 4
      const rowH = size / rows
      const colW = size / cols
      for (let r = 0; r < rows; r++) {
        const offset = (r % 2) * (colW * 0.5)
        for (let c = -1; c <= cols; c++) {
          const bx = c * colW + offset
          const by = r * rowH
          const v = 222 + Math.floor(hash2d(c + 10, r) * 28)
          ctx.fillStyle = `rgb(${v},${v - 2},${v - 4})`
          ctx.fillRect(bx + 2, by + 2, colW - 4, rowH - 4)
        }
      }
      break
    }

    case 'concrete': {
      const img = ctx.getImageData(0, 0, size, size)
      const data = img.data
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const i = (y * size + x) * 4
          const coarse = Math.sin(x * 0.05) * Math.cos(y * 0.05) * 9
          const fine = (hash2d(x, y) - 0.5) * 22
          const val = clampByte(234 + coarse + fine)
          data[i] = val
          data[i + 1] = val
          data[i + 2] = val
          data[i + 3] = 255
        }
      }
      ctx.putImageData(img, 0, 0)
      break
    }

    case 'plaster': {
      const img = ctx.getImageData(0, 0, size, size)
      const data = img.data
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const i = (y * size + x) * 4
          const sheen = Math.sin(x * 0.03 + y * 0.025) * 5
          const grain = (hash2d(x * 0.5, y * 0.5) - 0.5) * 10
          const val = clampByte(245 + sheen + grain)
          data[i] = val
          data[i + 1] = val
          data[i + 2] = val
          data[i + 3] = 255
        }
      }
      ctx.putImageData(img, 0, 0)
      break
    }

    case 'fabric': {
      for (let y = 0; y < size; y += 4) {
        for (let x = 0; x < size; x += 4) {
          const parity = ((x / 4 + y / 4) % 2) === 0
          const base = parity ? 244 : 226
          const n = Math.floor((hash2d(x, y) - 0.5) * 10)
          const v = clampByte(base + n)
          ctx.fillStyle = `rgb(${v},${v},${v})`
          ctx.fillRect(x, y, 4, 4)
        }
      }
      break
    }

    case 'metal': {
      for (let y = 0; y < size; y++) {
        const streak = 232 + Math.floor((hash2d(1, y) - 0.5) * 20)
        ctx.fillStyle = `rgb(${streak},${streak},${streak + 2})`
        ctx.fillRect(0, y, size, 1)
      }
      break
    }

    case 'glass': {
      ctx.fillStyle = 'rgb(248,252,255)'
      ctx.fillRect(0, 0, size, size)
      ctx.strokeStyle = 'rgba(255,255,255,0.55)'
      ctx.lineWidth = 18
      ctx.beginPath()
      ctx.moveTo(-40, size * 0.65)
      ctx.lineTo(size * 0.65, -40)
      ctx.stroke()
      ctx.lineWidth = 8
      ctx.beginPath()
      ctx.moveTo(size * 0.25, size + 20)
      ctx.lineTo(size + 20, size * 0.25)
      ctx.stroke()
      break
    }
  }

  const texture = new THREE.CanvasTexture(canvas)
  texture.wrapS = THREE.RepeatWrapping
  texture.wrapT = THREE.RepeatWrapping
  texture.repeat.set(repeatX, repeatY)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.needsUpdate = true
  return texture
}

function surfacePattern(material: SurfaceMaterial): ProceduralPattern {
  switch (material) {
    case 'ceramic-tile':
    case 'porcelain-tile':
      return 'tile'
    case 'wood-panel':
      return 'wood'
    case 'exposed-brick':
      return 'brick'
    case 'exposed-concrete':
    case 'stone':
    case 'raw':
      return 'concrete'
    case 'mirror':
      return 'glass'
    case 'acoustic-panel':
      return 'fabric'
    case 'plaster':
    case 'paint':
    case 'wallpaper':
    case 'other':
      return 'plaster'
  }
}

function corePattern(material: WallCoreMaterial): ProceduralPattern {
  switch (material) {
    case 'brick':
      return 'brick'
    case 'wood-frame':
      return 'wood'
    case 'metal-stud':
      return 'metal'
    case 'glass-block':
      return 'glass'
    case 'drywall':
      return 'plaster'
    default:
      return 'concrete'
  }
}

function floorPattern(material: FloorMaterial): ProceduralPattern {
  switch (material) {
    case 'hardwood':
    case 'engineered-wood':
    case 'parquet':
    case 'laminate':
      return 'wood'
    case 'ceramic-tile':
    case 'porcelain-tile':
      return 'tile'
    case 'stone':
    case 'microcement':
    case 'concrete':
      return 'concrete'
    case 'carpet':
      return 'fabric'
    case 'vinyl':
    case 'other':
      return 'plaster'
  }
}

function furniturePattern(material: FurnitureMaterial): ProceduralPattern {
  switch (material) {
    case 'wood':
      return 'wood'
    case 'fabric':
    case 'leather':
      return 'fabric'
    case 'metal':
      return 'metal'
    case 'glass':
      return 'glass'
    case 'stone':
      return 'concrete'
    case 'ceramic':
    case 'plastic':
    case 'matte':
      return 'plaster'
  }
}

export class MaterialCache {
  private readonly materials = new Map<string, THREE.MeshStandardMaterial>()
  private readonly textures = new Map<string, THREE.CanvasTexture | null>()
  private disposed = false

  private getTexture(pattern: ProceduralPattern, repeatX = 1, repeatY = 1): THREE.CanvasTexture | null {
    if (pattern === 'flat') return null
    const key = `${pattern}:${repeatX}:${repeatY}`
    if (this.textures.has(key)) return this.textures.get(key) ?? null
    const tex = tryCreateCanvasTexture(pattern, repeatX, repeatY)
    this.textures.set(key, tex)
    return tex
  }

  private getOrCreate(
    key: string,
    build: () => THREE.MeshStandardMaterial
  ): THREE.MeshStandardMaterial {
    const existing = this.materials.get(key)
    if (existing) return existing
    const mat = build()
    this.materials.set(key, mat)
    return mat
  }

  getWallFinishMaterial(
    finish: SurfaceFinish,
    opts: MaterialOptions = {}
  ): THREE.MeshStandardMaterial {
    const spec = SURFACE_MATERIAL_SPECS[finish.material] ?? SURFACE_MATERIAL_SPECS.plaster
    const color = normalizeColor(finish.color, spec.defaultColor)
    const pattern = surfacePattern(finish.material)
    const xray = opts.xray === true
    const side = opts.side ?? THREE.FrontSide
    const key = `wall-finish:${finish.material}:${color}:${xray ? 'xray' : 'solid'}:${side}`

    return this.getOrCreate(key, () => {
      const map = this.getTexture(pattern, 0.85, 0.85)
      return new THREE.MeshStandardMaterial({
        color: new THREE.Color(color),
        ...(map ? { map } : {}),
        roughness: spec.roughness,
        metalness: spec.metalness,
        transparent: xray,
        opacity: xray ? XRAY_OPACITY : 1,
        depthWrite: !xray,
        side
      })
    })
  }

  getWallCoreMaterial(
    material: WallCoreMaterial,
    opts: MaterialOptions = {}
  ): THREE.MeshStandardMaterial {
    const spec = WALL_CORE_SPECS[material] ?? WALL_CORE_SPECS.concrete
    const color = normalizeColor(spec.fillColor, '#7e848b')
    const pattern = corePattern(material)
    const xray = opts.xray === true
    const isGlassBlock = material === 'glass-block'
    const key = `wall-core:${material}:${color}:${xray ? 'xray' : 'solid'}`

    return this.getOrCreate(key, () => {
      const map = this.getTexture(pattern, 0.9, 0.9)
      const transparent = xray || isGlassBlock
      return new THREE.MeshStandardMaterial({
        color: new THREE.Color(color),
        ...(map ? { map } : {}),
        roughness: isGlassBlock ? 0.12 : 0.88,
        metalness: material === 'metal-stud' ? 0.55 : isGlassBlock ? 0.08 : 0.02,
        transparent,
        opacity: xray ? XRAY_OPACITY : isGlassBlock ? 0.5 : 1,
        depthWrite: !transparent
      })
    })
  }

  getFloorMaterial(material: FloorMaterial, colorHex: string): THREE.MeshStandardMaterial {
    const spec = FLOOR_MATERIAL_SPECS[material] ?? FLOOR_MATERIAL_SPECS.hardwood
    const color = normalizeColor(colorHex, spec.defaultColor)
    const pattern = floorPattern(material)
    const key = `floor:${material}:${color}`

    return this.getOrCreate(key, () => {
      const map = this.getTexture(pattern, 0.65, 0.65)
      return new THREE.MeshStandardMaterial({
        color: new THREE.Color(color),
        ...(map ? { map } : {}),
        roughness: spec.roughness,
        metalness: spec.metalness,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1
      })
    })
  }

  getFurnitureMaterial(
    material: FurnitureMaterial,
    colorHex: string,
    overrides: {
      roughness?: number
      metalness?: number
      emissive?: string
      emissiveIntensity?: number
      transparent?: boolean
      opacity?: number
    } = {}
  ): THREE.MeshStandardMaterial {
    const color = normalizeColor(colorHex, '#9aa0a6')
    const pattern = furniturePattern(material)
    const isGlass = material === 'glass'
    const roughness =
      overrides.roughness ??
      (material === 'metal'
        ? 0.34
        : material === 'glass'
          ? 0.08
          : material === 'ceramic'
            ? 0.22
            : material === 'leather'
              ? 0.45
              : material === 'wood'
                ? 0.62
                : material === 'stone'
                  ? 0.68
                  : material === 'plastic'
                    ? 0.42
                    : 0.86)
    const metalness =
      overrides.metalness ??
      (material === 'metal' ? 0.72 : material === 'glass' ? 0.1 : material === 'ceramic' ? 0.05 : 0.02)
    const transparent = overrides.transparent ?? isGlass
    const opacity = overrides.opacity ?? (isGlass ? 0.36 : 1)
    const emissive = overrides.emissive ? normalizeColor(overrides.emissive, '#000000') : ''
    const emissiveIntensity = overrides.emissiveIntensity ?? 0

    const key = `furn:${material}:${color}:${roughness}:${metalness}:${transparent}:${opacity}:${emissive}:${emissiveIntensity}`

    return this.getOrCreate(key, () => {
      const map = this.getTexture(pattern, 1, 1)
      return new THREE.MeshStandardMaterial({
        color: new THREE.Color(color),
        ...(map ? { map } : {}),
        roughness,
        metalness,
        transparent,
        opacity,
        depthWrite: !transparent,
        emissive: emissive ? new THREE.Color(emissive) : new THREE.Color('#000000'),
        emissiveIntensity
      })
    })
  }

  getOpeningFrameMaterial(colorHex?: string): THREE.MeshStandardMaterial {
    const color = normalizeColor(colorHex, '#383d45')
    const key = `opening-frame:${color}`
    return this.getOrCreate(key, () => {
      return new THREE.MeshStandardMaterial({
        color: new THREE.Color(color),
        roughness: 0.45,
        metalness: 0.25
      })
    })
  }

  getGlassMaterial(): THREE.MeshStandardMaterial {
    return this.getOrCreate('opening-glass', () => {
      const map = this.getTexture('glass', 1, 1)
      return new THREE.MeshStandardMaterial({
        color: new THREE.Color('#cde3f0'),
        ...(map ? { map } : {}),
        roughness: 0.06,
        metalness: 0.1,
        transparent: true,
        opacity: 0.32,
        depthWrite: false,
        side: THREE.DoubleSide
      })
    })
  }

  getOpaqueUtilityMaterial(colorHex: string): THREE.MeshStandardMaterial {
    const color = normalizeColor(colorHex, '#3b82f6')
    const key = `utility:${color}`
    return this.getOrCreate(key, () => {
      return new THREE.MeshStandardMaterial({
        color: new THREE.Color(color),
        roughness: 0.38,
        metalness: 0.22,
        transparent: false,
        opacity: 1,
        depthWrite: true
      })
    })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const mat of this.materials.values()) {
      mat.dispose()
    }
    this.materials.clear()
    for (const tex of this.textures.values()) {
      tex?.dispose()
    }
    this.textures.clear()
  }
}
