/**
 * Pure Three.js scene graph builder for `piframe-spaces`.
 *
 * Coordinate mapping (exact):
 *   three.x = plan.x / 1000
 *   three.y = elevationMm / 1000
 *   three.z = plan.y / 1000
 *
 * Wall face alignment (exact):
 *   Wall group +X = tangent T = (tx, 0, ty)
 *   Wall group +Y = world up (0, 1, 0)
 *   Wall group +Z = rightNormal (-ty, 0, tx)   [materialIndex = 1: rightFinish]
 *   Wall group -Z = leftNormal  (ty, 0, -tx)   [materialIndex = 0: leftFinish]
 *   Sides/top/bottom/opening reveals           [materialIndex = 2: core]
 */

import * as THREE from 'three'
import { UTILITY_RUN_SPECS, UTILITY_SYSTEM_COLORS } from '../../shared/catalog'
import { computeWallMiterPolygons, wallLengthMm, wallTangentAndNormals } from '../../shared/geometry'

type WallMiterGeometry = ReturnType<typeof computeWallMiterPolygons> extends Map<string, infer V>
  ? V
  : never
import type {
  CameraMode3D,
  DiffItem,
  Floor,
  FurnitureItem,
  HoveredWallFace,
  LayerVisibility,
  Opening,
  ScenarioDiff,
  SelectionTarget,
  UtilityPoint,
  Wall
} from '../../shared/types'
import { buildParametricFurnitureGroup } from './furniture-3d'
import type { MaterialCache } from './procedural-materials'

export const CUTAWAY_HEIGHT_M = 1.2

const DIFF_ADDED_COLOR = 0x22c55e
const DIFF_MODIFIED_COLOR = 0xf59e0b
const DIFF_REMOVED_COLOR = 0xef4444
const SELECTION_COLOR = 0x3b82f6
const HOVER_FACE_COLOR = 0x3b82f6

export interface BuildFloorSceneParams {
  floors: Floor[]
  asBuiltFloors?: Floor[]
  activeFloorId: string
  showAllFloors: boolean
  layers: LayerVisibility
  cameraMode: CameraMode3D
  xray: boolean
  diff?: ScenarioDiff | null
  selection?: SelectionTarget | null
  hoveredWallFace?: HoveredWallFace | null
  materials: MaterialCache
  glbCache?: Map<string, THREE.Group>
}

interface ClampedOpeningRect {
  opening: Opening
  x0: number
  x1: number
  y0: number
  y1: number
}

function tagOwned(mat: THREE.Material): THREE.Material {
  mat.userData = { ...mat.userData, ownedByScene: true }
  return mat
}

function createOwnedWireframe(
  geometry: THREE.BufferGeometry,
  color: number,
  opacity = 0.95,
  renderOrder = 10
): THREE.LineSegments {
  const edges = new THREE.EdgesGeometry(geometry, 24)
  const mat = tagOwned(
    new THREE.LineBasicMaterial({
      color,
      transparent: opacity < 1,
      opacity,
      depthTest: true
    })
  )
  const line = new THREE.LineSegments(edges, mat)
  line.renderOrder = renderOrder
  line.raycast = () => {}
  return line
}

function addEntityOutline(target: THREE.Object3D, color: number, renderOrder = 12): void {
  const meshes: THREE.Mesh[] = []
  target.traverse((o) => {
    if (o instanceof THREE.Mesh && o.userData?.role !== 'hovered-wall-face') {
      meshes.push(o)
    }
  })
  for (const mesh of meshes) {
    const wire = createOwnedWireframe(mesh.geometry, color, 0.95, renderOrder)
    mesh.add(wire)
  }
}

function clampOpeningsForWall(
  openings: Opening[],
  wallLenM: number,
  renderHeightM: number
): ClampedOpeningRect[] {
  const rects: ClampedOpeningRect[] = []
  for (const o of openings) {
    const x0 = Math.max(0, Math.min(wallLenM, o.offsetMm / 1000))
    const x1 = Math.max(0, Math.min(wallLenM, (o.offsetMm + o.widthMm) / 1000))
    const y0 = Math.max(0, Math.min(renderHeightM, o.sillHeightMm / 1000))
    const y1 = Math.max(0, Math.min(renderHeightM, (o.sillHeightMm + o.heightMm) / 1000))
    if (x1 - x0 < 0.01 || y1 - y0 < 0.01) continue
    rects.push({ opening: o, x0, x1, y0, y1 })
  }
  return rects
}

/**
 * Merges multiple non-indexed ExtrudeGeometries into a single BufferGeometry
 * whose triangles are partitioned into 3 contiguous material groups:
 *   0 = Left finish  (local normal.z < -0.5, world leftNormal)
 *   1 = Right finish (local normal.z >  0.5, world rightNormal)
 *   2 = Core edges   (top, bottom, ends, and opening reveal faces)
 */
function mergeAndPartitionWallGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const leftPos: number[] = []
  const leftNorm: number[] = []
  const leftUv: number[] = []

  const rightPos: number[] = []
  const rightNorm: number[] = []
  const rightUv: number[] = []

  const corePos: number[] = []
  const coreNorm: number[] = []
  const coreUv: number[] = []

  for (const raw of parts) {
    const g = raw.index ? raw.toNonIndexed() : raw
    if (!g.getAttribute('normal')) g.computeVertexNormals()
    const pos = g.getAttribute('position')
    const norm = g.getAttribute('normal')
    const uv = g.getAttribute('uv')

    for (let i = 0; i + 2 < pos.count; i += 3) {
      const avgNz = (norm.getZ(i) + norm.getZ(i + 1) + norm.getZ(i + 2)) / 3
      const pDst = avgNz < -0.5 ? leftPos : avgNz > 0.5 ? rightPos : corePos
      const nDst = avgNz < -0.5 ? leftNorm : avgNz > 0.5 ? rightNorm : coreNorm
      const uDst = avgNz < -0.5 ? leftUv : avgNz > 0.5 ? rightUv : coreUv

      for (let k = 0; k < 3; k++) {
        const idx = i + k
        pDst.push(pos.getX(idx), pos.getY(idx), pos.getZ(idx))
        nDst.push(norm.getX(idx), norm.getY(idx), norm.getZ(idx))
        if (uv) {
          uDst.push(uv.getX(idx), uv.getY(idx))
        } else {
          uDst.push(0, 0)
        }
      }
    }

    if (g !== raw) g.dispose()
    raw.dispose()
  }

  const totalPos = new Float32Array(leftPos.length + rightPos.length + corePos.length)
  const totalNorm = new Float32Array(leftNorm.length + rightNorm.length + coreNorm.length)
  const totalUv = new Float32Array(leftUv.length + rightUv.length + coreUv.length)

  const leftVerts = leftPos.length / 3
  const rightVerts = rightPos.length / 3
  const coreVerts = corePos.length / 3

  totalPos.set(leftPos, 0)
  totalPos.set(rightPos, leftPos.length)
  totalPos.set(corePos, leftPos.length + rightPos.length)

  totalNorm.set(leftNorm, 0)
  totalNorm.set(rightNorm, leftNorm.length)
  totalNorm.set(coreNorm, leftNorm.length + rightNorm.length)

  totalUv.set(leftUv, 0)
  totalUv.set(rightUv, leftUv.length)
  totalUv.set(coreUv, leftUv.length + rightUv.length)

  const out = new THREE.BufferGeometry()
  out.setAttribute('position', new THREE.BufferAttribute(totalPos, 3))
  out.setAttribute('normal', new THREE.BufferAttribute(totalNorm, 3))
  out.setAttribute('uv', new THREE.BufferAttribute(totalUv, 2))
  out.clearGroups()
  out.addGroup(0, leftVerts, 0)
  out.addGroup(leftVerts, rightVerts, 1)
  out.addGroup(leftVerts + rightVerts, coreVerts, 2)
  out.computeBoundingBox()
  out.computeBoundingSphere()
  return out
}

interface WallMiterBounds {
  xLeftStart: number
  xRightStart: number
  xLeftEnd: number
  xRightEnd: number
}

function applyWallMiterToGeometry(
  raw: THREE.BufferGeometry,
  wallLenM: number,
  thicknessM: number,
  miter: WallMiterBounds
): THREE.BufferGeometry {
  const g = raw.index ? raw.toNonIndexed() : raw.clone()
  const pos = g.getAttribute('position')
  const END_EPS = 1e-4
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const z = pos.getZ(i)
    const u = Math.max(0, Math.min(1, (z + thicknessM * 0.5) / thicknessM))
    if (Math.abs(x) < END_EPS) {
      pos.setX(i, miter.xLeftStart + (miter.xRightStart - miter.xLeftStart) * u)
    } else if (Math.abs(x - wallLenM) < END_EPS) {
      pos.setX(i, miter.xLeftEnd + (miter.xRightEnd - miter.xLeftEnd) * u)
    }
  }
  pos.needsUpdate = true
  g.computeVertexNormals()
  return g
}

function buildWallGeometryWithOpenings(
  wallLenM: number,
  renderHeightM: number,
  thicknessM: number,
  rects: ClampedOpeningRect[],
  miter?: WallMiterBounds
): THREE.BufferGeometry {
  const EDGE_EPS = 0.002

  // Split horizontally around full-height cuts (e.g. doors clipped by cutaway height)
  const fullCuts = rects
    .filter((r) => r.y0 <= EDGE_EPS && r.y1 >= renderHeightM - EDGE_EPS)
    .sort((a, b) => a.x0 - b.x0)

  const solidSpans: Array<[number, number]> = []
  let cursor = 0
  for (const fc of fullCuts) {
    if (fc.x0 - cursor > EDGE_EPS) {
      solidSpans.push([cursor, fc.x0])
    }
    cursor = Math.max(cursor, fc.x1)
  }
  if (wallLenM - cursor > EDGE_EPS) {
    solidSpans.push([cursor, wallLenM])
  }

  const parts: THREE.BufferGeometry[] = []

  for (const [sx0, sx1] of solidSpans) {
    if (sx1 - sx0 <= EDGE_EPS) continue
    const spanRects = rects.filter((r) => r.x1 > sx0 + EDGE_EPS && r.x0 < sx1 - EDGE_EPS)

    // Clip opening X into strict interior of [sx0, sx1]
    const bottomNotches = spanRects
      .filter((r) => r.y0 <= EDGE_EPS && r.y1 < renderHeightM - EDGE_EPS)
      .map((r) => ({ x0: Math.max(sx0 + EDGE_EPS, r.x0), x1: Math.min(sx1 - EDGE_EPS, r.x1), y1: r.y1 }))
      .filter((r) => r.x1 - r.x0 > EDGE_EPS)
      .sort((a, b) => a.x0 - b.x0)

    const topNotches = spanRects
      .filter((r) => r.y1 >= renderHeightM - EDGE_EPS && r.y0 > EDGE_EPS)
      .map((r) => ({ x0: Math.max(sx0 + EDGE_EPS, r.x0), x1: Math.min(sx1 - EDGE_EPS, r.x1), y0: r.y0 }))
      .filter((r) => r.x1 - r.x0 > EDGE_EPS)
      .sort((a, b) => b.x1 - a.x1)

    const interiorHoles = spanRects
      .filter((r) => r.y0 > EDGE_EPS && r.y1 < renderHeightM - EDGE_EPS)
      .map((r) => ({
        x0: Math.max(sx0 + EDGE_EPS, r.x0),
        x1: Math.min(sx1 - EDGE_EPS, r.x1),
        y0: r.y0,
        y1: r.y1
      }))
      .filter((r) => r.x1 - r.x0 > EDGE_EPS && r.y1 - r.y0 > EDGE_EPS)

    const shape = new THREE.Shape()
    shape.moveTo(sx0, 0)
    let bx = sx0
    for (const bn of bottomNotches) {
      if (bn.x0 <= bx) continue
      shape.lineTo(bn.x0, 0)
      shape.lineTo(bn.x0, bn.y1)
      shape.lineTo(bn.x1, bn.y1)
      shape.lineTo(bn.x1, 0)
      bx = bn.x1
    }
    shape.lineTo(sx1, 0)
    shape.lineTo(sx1, renderHeightM)

    let tx = sx1
    for (const tn of topNotches) {
      if (tn.x1 >= tx) continue
      shape.lineTo(tn.x1, renderHeightM)
      shape.lineTo(tn.x1, tn.y0)
      shape.lineTo(tn.x0, tn.y0)
      shape.lineTo(tn.x0, renderHeightM)
      tx = tn.x0
    }
    shape.lineTo(sx0, renderHeightM)
    shape.closePath()

    for (const holeRect of interiorHoles) {
      const hole = new THREE.Path()
      hole.moveTo(holeRect.x0, holeRect.y0)
      hole.lineTo(holeRect.x0, holeRect.y1)
      hole.lineTo(holeRect.x1, holeRect.y1)
      hole.lineTo(holeRect.x1, holeRect.y0)
      hole.closePath()
      shape.holes.push(hole)
    }

    const extruded = new THREE.ExtrudeGeometry(shape, {
      depth: thicknessM,
      bevelEnabled: false,
      steps: 1
    })
    extruded.translate(0, 0, -thicknessM * 0.5)
    if (miter) {
      const mitered = applyWallMiterToGeometry(extruded, wallLenM, thicknessM, miter)
      extruded.dispose()
      parts.push(mitered)
    } else {
      parts.push(extruded)
    }
  }

  if (parts.length === 0) {
    return new THREE.BufferGeometry()
  }

  return mergeAndPartitionWallGeometries(parts)
}

function buildOpeningFixture(
  rect: ClampedOpeningRect,
  thicknessM: number,
  renderHeightM: number,
  materials: MaterialCache,
  xray: boolean
): THREE.Group {
  const { opening, x0, x1, y0, y1 } = rect
  const ow = x1 - x0
  const oh = y1 - y0
  const cx = (x0 + x1) * 0.5
  const cy = (y0 + y1) * 0.5
  const clippedTop = y1 >= renderHeightM - 0.002 && (opening.sillHeightMm + opening.heightMm) / 1000 > renderHeightM + 0.002

  const group = new THREE.Group()
  group.userData.entity = { kind: 'opening', id: opening.id }

  const frameMat = materials.getOpeningFrameMaterial(opening.frameColor)
  const frameThick = Math.min(0.055, ow * 0.1)
  const frameDepth = Math.min(thicknessM + 0.012, thicknessM * 1.12)
  const REVEAL_GAP = 0.001

  // Left & right jambs (inset 1 mm from wall cutout reveal to avoid coplanar Z-fighting)
  const jambH = Math.max(0.01, oh - REVEAL_GAP * 2)
  const jambGeomL = new THREE.BoxGeometry(frameThick, jambH, frameDepth)
  const jambL = new THREE.Mesh(jambGeomL, frameMat)
  jambL.position.set(x0 + REVEAL_GAP + frameThick * 0.5, cy, 0)
  group.add(jambL)

  const jambGeomR = new THREE.BoxGeometry(frameThick, jambH, frameDepth)
  const jambR = new THREE.Mesh(jambGeomR, frameMat)
  jambR.position.set(x1 - REVEAL_GAP - frameThick * 0.5, cy, 0)
  group.add(jambR)

  // Top header (spans cleanly between jambs; skip if sliced open by cutaway plane)
  const headerW = Math.max(0.01, ow - (frameThick + REVEAL_GAP) * 2)
  if (!clippedTop) {
    const header = new THREE.Mesh(new THREE.BoxGeometry(headerW, frameThick, frameDepth), frameMat)
    header.position.set(cx, y1 - REVEAL_GAP - frameThick * 0.5, 0)
    group.add(header)
  }

  const innerW = Math.max(0.02, ow - (frameThick + REVEAL_GAP) * 2)
  const innerH = Math.max(
    0.02,
    oh - REVEAL_GAP * 2 - (clippedTop ? 0 : frameThick) - (opening.kind === 'window' || opening.kind === 'floor-window' ? frameThick : 0)
  )

  if (opening.kind === 'window' || opening.kind === 'floor-window') {
    const sill = new THREE.Mesh(
      new THREE.BoxGeometry(ow + 0.02, frameThick, frameDepth + 0.03),
      frameMat
    )
    sill.position.set(cx, y0 + REVEAL_GAP + frameThick * 0.5, 0)
    group.add(sill)

    const glass = new THREE.Mesh(
      new THREE.BoxGeometry(innerW, innerH, 0.014),
      materials.getGlassMaterial()
    )
    const glassCenterY = y0 + REVEAL_GAP + frameThick + innerH * 0.5
    glass.position.set(cx, glassCenterY, 0)
    glass.renderOrder = 3
    group.add(glass)
  } else if (opening.kind === 'door' || opening.kind === 'double-door' || opening.kind === 'sliding-door' || opening.kind === 'pocket-door') {
    const leafMat = materials.getFurnitureMaterial('wood', opening.frameColor || '#b99b78', {
      transparent: xray,
      opacity: xray ? 0.25 : 1
    })
    const leafH = Math.max(0.02, oh - (clippedTop ? 0 : frameThick))
    const leafThick = 0.042

    if (opening.kind === 'double-door') {
      const halfW = innerW * 0.5 - 0.004
      for (const side of [-1, 1]) {
        const pivot = new THREE.Group()
        pivot.position.set(side < 0 ? x0 + frameThick : x1 - frameThick, y0, 0)
        const swingSign = opening.swingSide === 'left' ? -1 : 1
        pivot.rotation.y = side < 0 ? swingSign * 0.28 : -swingSign * 0.28
        const leaf = new THREE.Mesh(new THREE.BoxGeometry(halfW, leafH, leafThick), leafMat)
        leaf.position.set(side < 0 ? halfW * 0.5 : -halfW * 0.5, leafH * 0.5, 0)
        pivot.add(leaf)
        group.add(pivot)
      }
    } else if (opening.kind === 'sliding-door' || opening.kind === 'pocket-door') {
      const leaf = new THREE.Mesh(new THREE.BoxGeometry(innerW, leafH, leafThick), leafMat)
      leaf.position.set(cx + innerW * 0.12, y0 + leafH * 0.5, opening.kind === 'sliding-door' ? thicknessM * 0.5 + leafThick * 0.6 : 0)
      group.add(leaf)
    } else {
      const hingeAtEnd = opening.hingeEnd === 'end'
      const pivot = new THREE.Group()
      pivot.position.set(hingeAtEnd ? x1 - frameThick : x0 + frameThick, y0, 0)
      const swingSign = opening.swingSide === 'left' ? -1 : 1
      pivot.rotation.y = hingeAtEnd ? -swingSign * 0.32 : swingSign * 0.32
      const leaf = new THREE.Mesh(new THREE.BoxGeometry(innerW, leafH, leafThick), leafMat)
      leaf.position.set(hingeAtEnd ? -innerW * 0.5 : innerW * 0.5, leafH * 0.5, 0)
      pivot.add(leaf)
      group.add(pivot)
    }
  }

  return group
}

function computeSafeWallMiterBounds(
  wall: Wall,
  frame: ReturnType<typeof wallTangentAndNormals>,
  wallLenM: number,
  rects: ClampedOpeningRect[],
  miterGeom?: WallMiterGeometry
): WallMiterBounds | undefined {
  if (!miterGeom) return undefined
  const proj = (pt: { x: number; y: number }) =>
    ((pt.x - wall.start.x) * frame.tx + (pt.y - wall.start.y) * frame.ty) / 1000

  let xLeftStart = proj(miterGeom.leftStart)
  let xRightStart = proj(miterGeom.rightStart)
  let xLeftEnd = proj(miterGeom.leftEnd)
  let xRightEnd = proj(miterGeom.rightEnd)

  // Pull flat T-junction butt-ends back by 0.8 mm so the butt cap never Z-fights with the host wall finish face
  const T_PULLBACK = 0.0008
  if (Math.abs(xLeftStart - xRightStart) < 0.001 && xLeftStart > 0.005) {
    xLeftStart += T_PULLBACK
    xRightStart += T_PULLBACK
  }
  if (Math.abs(xLeftEnd - xRightEnd) < 0.001 && xLeftEnd < wallLenM - 0.005) {
    xLeftEnd -= T_PULLBACK
    xRightEnd -= T_PULLBACK
  }

  // Clamp against hosted openings so mitered endcaps never cut across an opening
  if (rects.length > 0) {
    const minOpenX = Math.min(...rects.map((r) => r.x0)) - 0.005
    const maxOpenX = Math.max(...rects.map((r) => r.x1)) + 0.005
    xLeftStart = Math.min(xLeftStart, minOpenX)
    xRightStart = Math.min(xRightStart, minOpenX)
    xLeftEnd = Math.max(xLeftEnd, maxOpenX)
    xRightEnd = Math.max(xRightEnd, maxOpenX)
  }

  // Ensure wall never inverts along either face
  if (xLeftStart >= xLeftEnd - 0.01 || xRightStart >= xRightEnd - 0.01) {
    return undefined
  }
  return { xLeftStart, xRightStart, xLeftEnd, xRightEnd }
}

function buildWallAndOpenings(
  wall: Wall,
  openings: Opening[],
  floor: Floor,
  floorElevM: number,
  params: BuildFloorSceneParams,
  diffMap: Map<string, DiffItem>,
  miterGeom?: WallMiterGeometry
): THREE.Group | null {
  const frame = wallTangentAndNormals(wall)
  if (frame.lengthMm < 1) return null

  const wallLenM = frame.lengthMm / 1000
  const baseElevLocalM = (wall.baseElevationMm ?? 0) / 1000
  const rawHeightM = (wall.heightMm ?? floor.ceilingHeightMm) / 1000
  const renderHeightM =
    params.cameraMode === 'cutaway'
      ? Math.max(0, Math.min(rawHeightM, CUTAWAY_HEIGHT_M - baseElevLocalM))
      : rawHeightM

  if (renderHeightM <= 0.005) return null

  const thicknessM = Math.max(0.02, wall.thicknessMm / 1000)
  const clampedRects = clampOpeningsForWall(openings, wallLenM, renderHeightM)

  const wallGroup = new THREE.Group()
  wallGroup.name = `wall:${wall.id}`
  wallGroup.position.set(wall.start.x / 1000, floorElevM + baseElevLocalM, wall.start.y / 1000)
  // Align local +X -> (tx, 0, ty), +Z -> (-ty, 0, tx) = rightNormal, -Z -> (ty, 0, -tx) = leftNormal
  wallGroup.rotation.y = -Math.atan2(frame.ty, frame.tx)

  const safeMiter = computeSafeWallMiterBounds(wall, frame, wallLenM, clampedRects, miterGeom)
  const wallGeom = buildWallGeometryWithOpenings(wallLenM, renderHeightM, thicknessM, clampedRects, safeMiter)
  const leftMat = params.layers.wallFinishes
    ? params.materials.getWallFinishMaterial(wall.leftFinish, { xray: params.xray })
    : params.materials.getWallCoreMaterial(wall.core.material, { xray: params.xray })
  const rightMat = params.layers.wallFinishes
    ? params.materials.getWallFinishMaterial(wall.rightFinish, { xray: params.xray })
    : params.materials.getWallCoreMaterial(wall.core.material, { xray: params.xray })
  const coreMat = params.materials.getWallCoreMaterial(wall.core.material, { xray: params.xray })

  const wallMesh = new THREE.Mesh(wallGeom, [leftMat, rightMat, coreMat])
  wallMesh.castShadow = !params.xray
  wallMesh.receiveShadow = true
  wallMesh.userData.entity = { kind: 'wall', id: wall.id }
  wallGroup.add(wallMesh)

  // Highlight hovered left/right wall face
  if (params.hoveredWallFace && params.hoveredWallFace.wallId === wall.id) {
    const isLeft = params.hoveredWallFace.side === 'left'
    const faceMat = tagOwned(
      new THREE.MeshBasicMaterial({
        color: HOVER_FACE_COLOR,
        transparent: true,
        opacity: 0.3,
        depthWrite: false,
        side: THREE.DoubleSide
      })
    )
    const faceMesh = new THREE.Mesh(new THREE.PlaneGeometry(wallLenM, renderHeightM), faceMat)
    faceMesh.position.set(wallLenM * 0.5, renderHeightM * 0.5, isLeft ? -(thicknessM * 0.5 + 0.004) : thicknessM * 0.5 + 0.004)
    faceMesh.userData.role = 'hovered-wall-face'
    faceMesh.raycast = () => {}
    faceMesh.renderOrder = 8
    wallGroup.add(faceMesh)
  }

  // Diff or selection outline on wall
  const wallDiff = params.layers.diff ? diffMap.get(`wall:${wall.id}`) : undefined
  if (params.selection?.kind === 'wall' && params.selection.id === wall.id) {
    wallGroup.add(createOwnedWireframe(wallGeom, SELECTION_COLOR, 1, 14))
  } else if (wallDiff?.status === 'added') {
    wallGroup.add(createOwnedWireframe(wallGeom, DIFF_ADDED_COLOR, 0.9, 12))
  } else if (wallDiff?.status === 'modified') {
    wallGroup.add(createOwnedWireframe(wallGeom, DIFF_MODIFIED_COLOR, 0.9, 12))
  }

  // Openings (frames, glazing, leaves)
  for (const rect of clampedRects) {
    const fixture = buildOpeningFixture(rect, thicknessM, renderHeightM, params.materials, params.xray)
    const openDiff = params.layers.diff ? diffMap.get(`opening:${rect.opening.id}`) : undefined
    if (params.selection?.kind === 'opening' && params.selection.id === rect.opening.id) {
      addEntityOutline(fixture, SELECTION_COLOR, 14)
    } else if (openDiff?.status === 'added') {
      addEntityOutline(fixture, DIFF_ADDED_COLOR, 12)
    } else if (openDiff?.status === 'modified') {
      addEntityOutline(fixture, DIFF_MODIFIED_COLOR, 12)
    }
    wallGroup.add(fixture)
  }

  return wallGroup
}

function buildDemolishedWallGhost(
  wall: Wall,
  floor: Floor,
  floorElevM: number,
  cameraMode: CameraMode3D,
  spanStartMm?: number,
  spanEndMm?: number
): THREE.Group | null {
  const frame = wallTangentAndNormals(wall)
  if (frame.lengthMm < 1) return null
  const s0 = spanStartMm ?? 0
  const s1 = spanEndMm ?? frame.lengthMm
  const spanLenM = (s1 - s0) / 1000
  if (spanLenM <= 0.005) return null

  const baseElevLocalM = (wall.baseElevationMm ?? 0) / 1000
  const rawHeightM = (wall.heightMm ?? floor.ceilingHeightMm) / 1000
  const renderHeightM =
    cameraMode === 'cutaway'
      ? Math.max(0, Math.min(rawHeightM, CUTAWAY_HEIGHT_M - baseElevLocalM))
      : rawHeightM
  if (renderHeightM <= 0.005) return null

  const thicknessM = Math.max(0.02, wall.thicknessMm / 1000)
  const startX = wall.start.x + frame.tx * s0
  const startY = wall.start.y + frame.ty * s0

  const group = new THREE.Group()
  group.position.set(startX / 1000, floorElevM + baseElevLocalM, startY / 1000)
  group.rotation.y = -Math.atan2(frame.ty, frame.tx)
  group.userData.entity = { kind: 'wall', id: wall.id }
  group.userData.diffStatus = 'removed'

  const geom = new THREE.BoxGeometry(spanLenM, renderHeightM, thicknessM)
  const ghostMat = tagOwned(
    new THREE.MeshBasicMaterial({
      color: DIFF_REMOVED_COLOR,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      side: THREE.DoubleSide
    })
  )
  const mesh = new THREE.Mesh(geom, ghostMat)
  mesh.position.set(spanLenM * 0.5, renderHeightM * 0.5, 0)
  mesh.userData.entity = { kind: 'wall', id: wall.id }
  mesh.userData.diffStatus = 'removed'
  mesh.renderOrder = 6
  group.add(mesh)

  const wire = createOwnedWireframe(geom, DIFF_REMOVED_COLOR, 0.9, 11)
  wire.position.copy(mesh.position)
  group.add(wire)

  return group
}

function buildDemolishedFurnitureGhost(
  item: FurnitureItem,
  floorElevM: number
): THREE.Group {
  const w = Math.max(0.02, item.widthMm / 1000)
  const h = Math.max(0.02, item.heightMm / 1000)
  const d = Math.max(0.02, item.depthMm / 1000)

  const group = new THREE.Group()
  group.position.set(item.x / 1000, floorElevM + item.elevationMm / 1000, item.y / 1000)
  group.rotation.y = -(item.rotationDeg * Math.PI) / 180
  group.userData.entity = { kind: 'furniture', id: item.id }
  group.userData.diffStatus = 'removed'

  const geom = new THREE.BoxGeometry(w, h, d)
  const mat = tagOwned(
    new THREE.MeshBasicMaterial({
      color: DIFF_REMOVED_COLOR,
      transparent: true,
      opacity: 0.18,
      depthWrite: false
    })
  )
  const mesh = new THREE.Mesh(geom, mat)
  mesh.position.set(0, h * 0.5, 0)
  mesh.renderOrder = 6
  group.add(mesh)

  const wire = createOwnedWireframe(geom, DIFF_REMOVED_COLOR, 0.9, 11)
  wire.position.copy(mesh.position)
  group.add(wire)

  return group
}

function buildUtilityPointMesh(
  point: UtilityPoint,
  floorElevM: number,
  wallsById: Map<string, Wall>,
  materials: MaterialCache
): THREE.Group {
  const group = new THREE.Group()
  group.position.set(
    point.x / 1000,
    floorElevM + point.elevationMm / 1000,
    point.y / 1000
  )
  group.userData.entity = { kind: 'utility-point', id: point.id }

  if (point.wallId) {
    const wall = wallsById.get(point.wallId)
    if (wall) {
      const frame = wallTangentAndNormals(wall)
      const isLeft = point.wallSide === 'left'
      const nx = isLeft ? frame.leftNx : frame.rightNx
      const ny = isLeft ? frame.leftNy : frame.rightNy
      group.rotation.y = Math.atan2(nx, ny)
    }
  }

  const mat = materials.getOpaqueUtilityMaterial(UTILITY_SYSTEM_COLORS[point.system])
  let geom: THREE.BufferGeometry
  let depthAlongNormalM = 0.04
  if (point.kind === 'radiator') {
    depthAlongNormalM = 0.08
    geom = new THREE.BoxGeometry(0.65, 0.5, depthAlongNormalM)
  } else if (point.kind === 'ac-unit') {
    depthAlongNormalM = 0.18
    geom = new THREE.BoxGeometry(0.75, 0.24, depthAlongNormalM)
  } else if (point.kind === 'breaker-panel' || point.kind === 'boiler' || point.kind === 'manifold') {
    depthAlongNormalM = 0.12
    geom = new THREE.BoxGeometry(0.32, 0.42, depthAlongNormalM)
  } else if (
    point.kind === 'ceiling-light' ||
    point.kind === 'recessed-spot' ||
    point.kind === 'pendant' ||
    point.kind === 'vent-supply' ||
    point.kind === 'vent-exhaust'
  ) {
    depthAlongNormalM = 0
    geom = new THREE.CylinderGeometry(0.09, 0.09, 0.045, 16)
  } else if (point.kind === 'cold-water' || point.kind === 'hot-water' || point.kind === 'drain' || point.kind === 'shutoff-valve') {
    depthAlongNormalM = 0.06
    geom = new THREE.CylinderGeometry(0.032, 0.032, depthAlongNormalM, 12)
    geom.rotateX(Math.PI / 2)
  } else {
    depthAlongNormalM = 0.04
    geom = new THREE.BoxGeometry(0.09, 0.09, depthAlongNormalM)
  }

  const mesh = new THREE.Mesh(geom, mat)
  if (point.wallId && depthAlongNormalM > 0) {
    // Push outward along local +Z (wall normal) so the fixture sits cleanly proud of the wall finish
    mesh.position.z = depthAlongNormalM * 0.5 + 0.002
  }
  mesh.userData.entity = { kind: 'utility-point', id: point.id }
  mesh.renderOrder = 9
  group.add(mesh)
  return group
}

function buildFloorGroup(
  floor: Floor,
  asBuiltFloor: Floor | undefined,
  params: BuildFloorSceneParams
): THREE.Group {
  const floorGroup = new THREE.Group()
  floorGroup.name = `floor:${floor.id}`
  const floorElevM = floor.elevationMm / 1000

  const floorDiff = params.diff?.floors.find((f) => f.floorId === floor.id)
  const diffMap = new Map<string, DiffItem>()
  if (floorDiff && params.layers.diff) {
    for (const item of floorDiff.items) {
      if (item.status !== 'unchanged') {
        diffMap.set(`${item.entityKind}:${item.id}`, item)
      }
    }
  }

  // Group openings by host wallId
  const openingsByWall = new Map<string, Opening[]>()
  for (const o of floor.openings) {
    let list = openingsByWall.get(o.wallId)
    if (!list) {
      list = []
      openingsByWall.set(o.wallId, list)
    }
    list.push(o)
  }

  const wallsById = new Map<string, Wall>()
  for (const w of floor.walls) wallsById.set(w.id, w)

  // 1. Rooms (net interior floor slabs)
  if (params.layers.rooms) {
    const slabDepthM = Math.max(0.02, Math.min(0.25, (floor.slabThicknessMm || 200) / 1000))
    for (const room of floor.rooms) {
      if (room.polygon.length < 3) continue
      const shape = new THREE.Shape()
      shape.moveTo(room.polygon[0].x / 1000, -room.polygon[0].y / 1000)
      for (let i = 1; i < room.polygon.length; i++) {
        shape.lineTo(room.polygon[i].x / 1000, -room.polygon[i].y / 1000)
      }
      shape.closePath()

      const slabGeom = new THREE.ExtrudeGeometry(shape, {
        depth: slabDepthM,
        bevelEnabled: false,
        steps: 1
      })
      // Translate down along local Z then rotateX(-PI/2) so (sx, sy, sz) => (x/1000, floorElevM + sz, y/1000)
      slabGeom.translate(0, 0, -slabDepthM)
      slabGeom.rotateX(-Math.PI / 2)

      const mat = params.materials.getFloorMaterial(room.floorFinish.material, room.floorFinish.color)
      const mesh = new THREE.Mesh(slabGeom, mat)
      mesh.position.set(0, floorElevM, 0)
      mesh.receiveShadow = true
      mesh.userData.entity = { kind: 'room', id: room.id }

      const roomDiff = diffMap.get(`room:${room.id}`)
      if (params.selection?.kind === 'room' && params.selection.id === room.id) {
        mesh.add(createOwnedWireframe(slabGeom, SELECTION_COLOR, 1, 14))
      } else if (roomDiff?.status === 'added') {
        mesh.add(createOwnedWireframe(slabGeom, DIFF_ADDED_COLOR, 0.9, 12))
      } else if (roomDiff?.status === 'modified') {
        mesh.add(createOwnedWireframe(slabGeom, DIFF_MODIFIED_COLOR, 0.9, 12))
      }

      floorGroup.add(mesh)
    }
  }

  // 2. Walls & hosted openings (mitered at L-corners and trimmed at T-junctions to avoid 3D Z-fighting)
  const wallMiters = computeWallMiterPolygons(floor.walls)
  for (const wall of floor.walls) {
    const wg = buildWallAndOpenings(
      wall,
      openingsByWall.get(wall.id) ?? [],
      floor,
      floorElevM,
      params,
      diffMap,
      wallMiters.get(wall.id)
    )
    if (wg) floorGroup.add(wg)
  }

  // 3. Utility points (always opaque so X-Ray reveals them crisply)
  for (const pt of floor.utilityPoints) {
    if (!params.layers[pt.system]) continue
    const ptGroup = buildUtilityPointMesh(pt, floorElevM, wallsById, params.materials)
    const ptDiff = diffMap.get(`utility-point:${pt.id}`)
    if (params.selection?.kind === 'utility-point' && params.selection.id === pt.id) {
      addEntityOutline(ptGroup, SELECTION_COLOR, 14)
    } else if (ptDiff?.status === 'added') {
      addEntityOutline(ptGroup, DIFF_ADDED_COLOR, 12)
    } else if (ptDiff?.status === 'modified') {
      addEntityOutline(ptGroup, DIFF_MODIFIED_COLOR, 12)
    }
    floorGroup.add(ptGroup)
  }

  // 4. Utility runs as 3D TubeGeometry (always opaque in X-Ray mode)
  for (const run of floor.utilityRuns) {
    if (!params.layers[run.system]) continue
    if (run.points.length < 2) continue

    const runColor = UTILITY_RUN_SPECS[run.kind]?.color ?? UTILITY_SYSTEM_COLORS[run.system]
    const mat = params.materials.getOpaqueUtilityMaterial(runColor)
    const radiusM = Math.max(0.008, ((run.diameterMm ?? 20) / 1000) * 0.5)

    const runGroup = new THREE.Group()
    runGroup.userData.entity = { kind: 'utility-run', id: run.id }

    const vecPts = run.points.map(
      (p) => new THREE.Vector3(p.x / 1000, floorElevM + p.elevationMm / 1000, p.y / 1000)
    )
    let segmentsAdded = 0
    for (let i = 0; i < vecPts.length - 1; i++) {
      const a = vecPts[i]
      const b = vecPts[i + 1]
      if (a.distanceTo(b) < 0.002) continue
      const curve = new THREE.LineCurve3(a, b)
      const tubeGeom = new THREE.TubeGeometry(curve, 1, radiusM, 8, false)
      const mesh = new THREE.Mesh(tubeGeom, mat)
      mesh.userData.entity = { kind: 'utility-run', id: run.id }
      mesh.renderOrder = 9
      runGroup.add(mesh)
      segmentsAdded++

      if (i > 0) {
        const elbow = new THREE.Mesh(new THREE.SphereGeometry(radiusM * 1.05, 8, 8), mat)
        elbow.position.copy(a)
        elbow.userData.entity = { kind: 'utility-run', id: run.id }
        elbow.renderOrder = 9
        runGroup.add(elbow)
      }
    }
    if (segmentsAdded > 0) {
      const runDiff = diffMap.get(`utility-run:${run.id}`)
      if (params.selection?.kind === 'utility-run' && params.selection.id === run.id) {
        addEntityOutline(runGroup, SELECTION_COLOR, 14)
      } else if (runDiff?.status === 'added') {
        addEntityOutline(runGroup, DIFF_ADDED_COLOR, 12)
      } else if (runDiff?.status === 'modified') {
        addEntityOutline(runGroup, DIFF_MODIFIED_COLOR, 12)
      }
      floorGroup.add(runGroup)
    }
  }

  // 5. Furniture (parametric or normalized custom GLB cache)
  if (params.layers.furniture) {
    for (const item of floor.furniture) {
      const cached = item.customModelAsset ? params.glbCache?.get(item.customModelAsset) : undefined
      const furnGroup = cached
        ? cached.clone(true)
        : buildParametricFurnitureGroup(item, params.materials)

      furnGroup.position.set(
        item.x / 1000,
        floorElevM + item.elevationMm / 1000,
        item.y / 1000
      )
      // Clockwise 2D rotation in +X right / +Y down maps to -rotationDeg around 3D +Y up
      furnGroup.rotation.y = -(item.rotationDeg * Math.PI) / 180
      furnGroup.userData.entity = { kind: 'furniture', id: item.id }

      const furnDiff = diffMap.get(`furniture:${item.id}`)
      if (params.selection?.kind === 'furniture' && params.selection.id === item.id) {
        addEntityOutline(furnGroup, SELECTION_COLOR, 14)
      } else if (furnDiff?.status === 'added') {
        addEntityOutline(furnGroup, DIFF_ADDED_COLOR, 12)
      } else if (furnDiff?.status === 'modified') {
        addEntityOutline(furnGroup, DIFF_MODIFIED_COLOR, 12)
      }

      floorGroup.add(furnGroup)
    }
  }

  // 6. Diff overlay: demolished walls & furniture from As-Built baseline
  if (params.layers.diff && floorDiff && asBuiltFloor) {
    const abWalls = new Map(asBuiltFloor.walls.map((w) => [w.id, w]))
    const abFurn = new Map(asBuiltFloor.furniture.map((f) => [f.id, f]))

    for (const item of floorDiff.items) {
      if (item.status !== 'removed') continue
      if (item.entityKind === 'wall') {
        const abWall = abWalls.get(item.id)
        if (!abWall) continue
        if (item.removedSpans && item.removedSpans.length > 0) {
          for (const span of item.removedSpans) {
            const ghost = buildDemolishedWallGhost(
              abWall,
              asBuiltFloor,
              floorElevM,
              params.cameraMode,
              span.startMm,
              span.endMm
            )
            if (ghost) floorGroup.add(ghost)
          }
        } else {
          const ghost = buildDemolishedWallGhost(
            abWall,
            asBuiltFloor,
            floorElevM,
            params.cameraMode
          )
          if (ghost) floorGroup.add(ghost)
        }
      } else if (item.entityKind === 'furniture' && params.layers.furniture) {
        const abItem = abFurn.get(item.id)
        if (abItem) {
          floorGroup.add(buildDemolishedFurnitureGhost(abItem, floorElevM))
        }
      }
    }
  }

  return floorGroup
}

export function buildFloorSceneGroup(params: BuildFloorSceneParams): THREE.Group {
  const root = new THREE.Group()
  root.name = 'spaces-scene-root'

  const floorsToBuild = params.showAllFloors
    ? [...params.floors].sort((a, b) => a.elevationMm - b.elevationMm || a.levelIndex - b.levelIndex)
    : params.floors.filter((f) => f.id === params.activeFloorId)

  const asBuiltById = new Map<string, Floor>()
  if (params.asBuiltFloors) {
    for (const f of params.asBuiltFloors) asBuiltById.set(f.id, f)
  }

  for (const floor of floorsToBuild) {
    root.add(buildFloorGroup(floor, asBuiltById.get(floor.id), params))
  }

  return root
}

const DISPOSABLE_TEXTURE_SLOTS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'emissiveMap',
  'aoMap',
  'alphaMap',
  'bumpMap',
  'envMap',
  'lightMap'
] as const

/**
 * Disposes geometries and scene-owned ephemeral materials (wireframes, diff ghosts,
 * hover planes) without disturbing shared MaterialCache entries or cached GLB assets
 * unless `includeCached` is true (used on viewer unmount). When `includeCached` is
 * true, unique textures attached to disposed materials are also disposed.
 */
export function disposeObject3D(obj: THREE.Object3D, includeCached = false): void {
  const geometries = new Set<THREE.BufferGeometry>()
  const ownedMaterials = new Set<THREE.Material>()
  const ownedTextures = new Set<THREE.Texture>()

  obj.traverse((child) => {
    const asAny = child as {
      geometry?: THREE.BufferGeometry
      material?: THREE.Material | THREE.Material[]
    }
    if (asAny.geometry && typeof asAny.geometry.dispose === 'function') {
      if (includeCached || asAny.geometry.userData?.ownedByCache !== true) {
        geometries.add(asAny.geometry)
      }
    }
    if (asAny.material) {
      const mats = Array.isArray(asAny.material) ? asAny.material : [asAny.material]
      for (const m of mats) {
        if (!m) continue
        if (m.userData?.ownedByScene === true || (includeCached && m.userData?.ownedByCache === true)) {
          ownedMaterials.add(m)
        }
      }
    }
  })

  if (includeCached) {
    for (const m of ownedMaterials) {
      const rec = m as unknown as Record<string, unknown>
      for (const slot of DISPOSABLE_TEXTURE_SLOTS) {
        const tex = rec[slot]
        if (tex && typeof (tex as THREE.Texture).dispose === 'function') {
          ownedTextures.add(tex as THREE.Texture)
        }
      }
    }
  }

  for (const g of geometries) g.dispose()
  for (const m of ownedMaterials) m.dispose()
  for (const t of ownedTextures) t.dispose()
}
