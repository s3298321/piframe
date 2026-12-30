import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import {
  FURNITURE_CATALOG,
  UTILITY_RUN_SPECS,
  UTILITY_SYSTEM_COLORS
} from '../src/shared/catalog'
import { wallTangentAndNormals } from '../src/shared/geometry'
import type {
  Floor,
  FurnitureItem,
  FurniturePreset,
  LayerVisibility,
  ScenarioDiff,
  Wall
} from '../src/shared/types'
import {
  buildParametricFurnitureGroup,
  loadCustomGlbNormalized
} from '../src/renderer/viewer3d/furniture-3d'
import { MaterialCache } from '../src/renderer/viewer3d/procedural-materials'
import {
  buildFloorSceneGroup,
  disposeObject3D
} from '../src/renderer/viewer3d/scene-builder'

function defaultLayers(overrides: Partial<LayerVisibility> = {}): LayerVisibility {
  return {
    grid: true,
    dimensions: true,
    wallFinishes: true,
    rooms: true,
    electrical: true,
    plumbing: true,
    hvac: true,
    lighting: true,
    network: true,
    furniture: true,
    trace: true,
    diff: false,
    annotations: true,
    ...overrides
  }
}

function makeFurniture(preset: FurniturePreset, overrides: Partial<FurnitureItem> = {}): FurnitureItem {
  const spec = FURNITURE_CATALOG[preset]
  return {
    id: `furn-${preset}`,
    name: spec.label,
    category: spec.category,
    preset,
    x: 2000,
    y: 1500,
    elevationMm: spec.defaultElevationMm,
    rotationDeg: 0,
    widthMm: spec.defaultWidthMm,
    depthMm: spec.defaultDepthMm,
    heightMm: spec.defaultHeightMm,
    material: spec.defaultMaterial,
    color: spec.defaultColor,
    secondaryColor: spec.defaultSecondaryColor,
    ...overrides
  }
}

function makeTestFloor(overrides: Partial<Floor> = {}): Floor {
  return {
    id: 'floor-1',
    name: 'Ground Floor',
    levelIndex: 0,
    elevationMm: 0,
    ceilingHeightMm: 2700,
    slabThicknessMm: 200,
    walls: [
      {
        id: 'wall-1',
        start: { x: 0, y: 0 },
        end: { x: 4000, y: 0 },
        thicknessMm: 200,
        heightMm: 2700,
        core: { material: 'brick', loadBearing: true },
        leftFinish: { material: 'ceramic-tile', color: '#22aa88' },
        rightFinish: { material: 'plaster', color: '#eecc99' }
      }
    ],
    openings: [
      {
        id: 'win-1',
        wallId: 'wall-1',
        kind: 'window',
        offsetMm: 1400,
        widthMm: 1200,
        heightMm: 1200,
        sillHeightMm: 900,
        frameColor: '#2d3138'
      }
    ],
    rooms: [
      {
        id: 'room-1',
        name: 'Living',
        category: 'living',
        polygon: [
          { x: 100, y: 100 },
          { x: 3900, y: 100 },
          { x: 3900, y: 3100 },
          { x: 100, y: 3100 }
        ],
        floorFinish: { material: 'hardwood', color: '#b58d63' },
        ceilingFinish: { material: 'paint', color: '#f2f1ed' }
      }
    ],
    utilityPoints: [
      {
        id: 'util-pt-1',
        system: 'electrical',
        kind: 'outlet',
        x: 500,
        y: 100,
        elevationMm: 300,
        wallId: 'wall-1',
        wallSide: 'right',
        wallOffsetMm: 500
      }
    ],
    utilityRuns: [
      {
        id: 'util-run-1',
        system: 'plumbing',
        kind: 'cold-pipe',
        mounting: 'in-wall',
        diameterMm: 24,
        points: [
          { x: 200, y: 0, elevationMm: 500 },
          { x: 200, y: 0, elevationMm: 1200 },
          { x: 1200, y: 0, elevationMm: 1200 }
        ]
      }
    ],
    furniture: [
      makeFurniture('sofa', { id: 'f-sofa', x: 2000, y: 1200 }),
      makeFurniture('bed-double', { id: 'f-bed', x: 2000, y: 2400 }),
      makeFurniture('kitchen-island', { id: 'f-island', x: 1000, y: 2000 })
    ],
    annotations: [],
    ...overrides
  }
}

function findWallMesh(root: THREE.Object3D, wallId: string): THREE.Mesh | null {
  let found: THREE.Mesh | null = null
  root.traverse((obj) => {
    if (
      !found &&
      obj instanceof THREE.Mesh &&
      obj.userData?.entity?.kind === 'wall' &&
      obj.userData?.entity?.id === wallId
    ) {
      found = obj
    }
  })
  return found
}

function findEntityObject(
  root: THREE.Object3D,
  kind: string,
  id: string
): THREE.Object3D | null {
  let found: THREE.Object3D | null = null
  root.traverse((obj) => {
    if (
      !found &&
      obj.userData?.entity?.kind === kind &&
      obj.userData?.entity?.id === id
    ) {
      found = obj
    }
  })
  return found
}

function triangleCount(geometry: THREE.BufferGeometry): number {
  if (geometry.index) return geometry.index.count / 3
  const pos = geometry.getAttribute('position')
  return pos ? pos.count / 3 : 0
}

describe('MaterialCache', () => {
  it('degrades gracefully in Node without canvas 2D and caches/disposes materials', () => {
    const cache = new MaterialCache()
    const m1 = cache.getWallFinishMaterial({ material: 'ceramic-tile', color: '#DCE3E6' })
    const m2 = cache.getWallFinishMaterial({ material: 'ceramic-tile', color: '#dce3e6' })
    const mXray = cache.getWallFinishMaterial(
      { material: 'ceramic-tile', color: '#dce3e6' },
      { xray: true }
    )
    expect(m1).toBeInstanceOf(THREE.MeshStandardMaterial)
    expect(m1).toBe(m2)
    expect(mXray).not.toBe(m1)
    expect(mXray.transparent).toBe(true)
    expect(mXray.opacity).toBeLessThanOrEqual(0.3)
    expect(mXray.depthWrite).toBe(false)

    const disposeSpy = vi.spyOn(m1, 'dispose')
    cache.dispose()
    expect(disposeSpy).toHaveBeenCalledTimes(1)
  })
})

describe('buildParametricFurnitureGroup', () => {
  const allPresets = Object.keys(FURNITURE_CATALOG) as FurniturePreset[]

  it('covers all 37 presets within ±5 mm of target (width, height, depth) centered at (0, h/2, 0)', () => {
    expect(allPresets).toHaveLength(37)
    const materials = new MaterialCache()

    for (const preset of allPresets) {
      const item = makeFurniture(preset)
      const group = buildParametricFurnitureGroup(item, materials)
      group.updateMatrixWorld(true)

      const box = new THREE.Box3().setFromObject(group)
      const size = new THREE.Vector3()
      const center = new THREE.Vector3()
      box.getSize(size)
      box.getCenter(center)

      const expectedW = item.widthMm / 1000
      const expectedH = item.heightMm / 1000
      const expectedD = item.depthMm / 1000

      expect(Math.abs(size.x - expectedW), `${preset} width`).toBeLessThanOrEqual(0.005)
      expect(Math.abs(size.y - expectedH), `${preset} height`).toBeLessThanOrEqual(0.005)
      expect(Math.abs(size.z - expectedD), `${preset} depth`).toBeLessThanOrEqual(0.005)
      expect(Math.abs(box.min.y), `${preset} min.y`).toBeLessThanOrEqual(0.005)
      expect(Math.abs(center.x), `${preset} center.x`).toBeLessThanOrEqual(0.005)
      expect(Math.abs(center.y - expectedH / 2), `${preset} center.y`).toBeLessThanOrEqual(0.005)
      expect(Math.abs(center.z), `${preset} center.z`).toBeLessThanOrEqual(0.005)

      let meshCount = 0
      group.traverse((o) => {
        if (o instanceof THREE.Mesh) meshCount++
      })
      if (preset !== 'box') {
        expect(meshCount, `${preset} should be multi-part`).toBeGreaterThanOrEqual(2)
      } else {
        expect(meshCount).toBeGreaterThanOrEqual(1)
      }

      disposeObject3D(group)
    }

    materials.dispose()
  })

  it('rejects malformed GLB buffer cleanly via loadCustomGlbNormalized', async () => {
    const item = makeFurniture('box')
    const invalid = new Uint8Array([1, 2, 3, 4]).buffer
    await expect(loadCustomGlbNormalized(invalid, item)).rejects.toThrow()
  })
})

describe('buildFloorSceneGroup', () => {
  it('builds wall cutouts, distinct left/right/core materials matching 2D normals, room slab, utilities, and furniture', () => {
    const materials = new MaterialCache()
    const floorWithWindow = makeTestFloor()
    const floorNoWindow = makeTestFloor({ openings: [] })

    const groupWithWindow = buildFloorSceneGroup({
      floors: [floorWithWindow],
      activeFloorId: floorWithWindow.id,
      showAllFloors: false,
      layers: defaultLayers(),
      cameraMode: 'orbit',
      xray: false,
      materials
    })
    const groupNoWindow = buildFloorSceneGroup({
      floors: [floorNoWindow],
      activeFloorId: floorNoWindow.id,
      showAllFloors: false,
      layers: defaultLayers(),
      cameraMode: 'orbit',
      xray: false,
      materials
    })

    groupWithWindow.updateMatrixWorld(true)
    groupNoWindow.updateMatrixWorld(true)

    const wallMesh = findWallMesh(groupWithWindow, 'wall-1')
    const solidWallMesh = findWallMesh(groupNoWindow, 'wall-1')
    expect(wallMesh).not.toBeNull()
    expect(solidWallMesh).not.toBeNull()
    expect(wallMesh!.userData.entity).toEqual({ kind: 'wall', id: 'wall-1' })

    // Separate material groups for left finish (0), right finish (1), core (2)
    expect(Array.isArray(wallMesh!.material)).toBe(true)
    const mats = wallMesh!.material as THREE.MeshStandardMaterial[]
    expect(mats).toHaveLength(3)
    expect(mats[0].color.getHexString()).toBe('22aa88')
    expect(mats[1].color.getHexString()).toBe('eecc99')
    expect(wallMesh!.geometry.groups).toHaveLength(3)
    expect(wallMesh!.geometry.groups.map((g) => g.materialIndex)).toEqual([0, 1, 2])

    // Verify world normals of group 0 match left normal and group 1 match right normal
    const wall = floorWithWindow.walls[0]
    const frame = wallTangentAndNormals(wall)
    const expectedLeft = new THREE.Vector3(frame.leftNx, 0, frame.leftNy)
    const expectedRight = new THREE.Vector3(frame.rightNx, 0, frame.rightNy)
    const normalAttr = wallMesh!.geometry.getAttribute('normal')
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(wallMesh!.matrixWorld)
    const sampleLeft = new THREE.Vector3()
      .fromBufferAttribute(normalAttr, wallMesh!.geometry.groups[0].start)
      .applyMatrix3(normalMatrix)
      .normalize()
    const sampleRight = new THREE.Vector3()
      .fromBufferAttribute(normalAttr, wallMesh!.geometry.groups[1].start)
      .applyMatrix3(normalMatrix)
      .normalize()
    expect(sampleLeft.dot(expectedLeft)).toBeGreaterThan(0.999)
    expect(sampleRight.dot(expectedRight)).toBeGreaterThan(0.999)

    // Cutout changes vertex/triangle count cleanly
    expect(triangleCount(wallMesh!.geometry)).toBeGreaterThan(triangleCount(solidWallMesh!.geometry))

    // Opening frame & glazing group exists
    const openingObj = findEntityObject(groupWithWindow, 'opening', 'win-1')
    expect(openingObj).not.toBeNull()

    // Room floor slab matches net interior bounds in meters
    const roomObj = findEntityObject(groupWithWindow, 'room', 'room-1')
    expect(roomObj).not.toBeNull()
    const roomBox = new THREE.Box3().setFromObject(roomObj!)
    expect(roomBox.min.x).toBeCloseTo(0.1, 3)
    expect(roomBox.max.x).toBeCloseTo(3.9, 3)
    expect(roomBox.min.z).toBeCloseTo(0.1, 3)
    expect(roomBox.max.z).toBeCloseTo(3.1, 3)
    expect(roomBox.max.y).toBeCloseTo(0, 3)

    // Utility point positioned at exact elevationMm
    const utilPtObj = findEntityObject(groupWithWindow, 'utility-point', 'util-pt-1')
    expect(utilPtObj).not.toBeNull()
    const ptWorldPos = new THREE.Vector3()
    utilPtObj!.getWorldPosition(ptWorldPos)
    expect(ptWorldPos.x).toBeCloseTo(0.5, 3)
    expect(ptWorldPos.y).toBeCloseTo(0.3, 3)
    expect(ptWorldPos.z).toBeCloseTo(0.1, 3)

    // Utility run uses TubeGeometry in expected color
    const utilRunObj = findEntityObject(groupWithWindow, 'utility-run', 'util-run-1')
    expect(utilRunObj).not.toBeNull()
    const tubes: THREE.Mesh[] = []
    utilRunObj!.traverse((o) => {
      if (o instanceof THREE.Mesh && o.geometry instanceof THREE.TubeGeometry) tubes.push(o)
    })
    expect(tubes.length).toBeGreaterThanOrEqual(2)
    const runMat = tubes[0].material as THREE.MeshStandardMaterial
    expect(`#${runMat.color.getHexString()}`).toBe(UTILITY_RUN_SPECS['cold-pipe'].color.toLowerCase())
    expect(UTILITY_SYSTEM_COLORS.plumbing.toLowerCase()).toBe(UTILITY_RUN_SPECS['cold-pipe'].color.toLowerCase())

    // Furniture rotation alignment: clockwise 90 deg in 2D => rotation.y = -PI/2
    const rotatedFloor = makeTestFloor({
      furniture: [makeFurniture('sofa', { id: 'f-rot', rotationDeg: 90 })]
    })
    const rotatedGroup = buildFloorSceneGroup({
      floors: [rotatedFloor],
      activeFloorId: rotatedFloor.id,
      showAllFloors: false,
      layers: defaultLayers(),
      cameraMode: 'orbit',
      xray: false,
      materials
    })
    const sofaObj = findEntityObject(rotatedGroup, 'furniture', 'f-rot')
    expect(sofaObj).not.toBeNull()
    expect(sofaObj!.rotation.y).toBeCloseTo(-Math.PI / 2, 4)

    disposeObject3D(groupWithWindow)
    disposeObject3D(groupNoWindow)
    disposeObject3D(rotatedGroup)
    materials.dispose()
  })

  it('aligns left and right face normals accurately on diagonal walls', () => {
    const materials = new MaterialCache()
    const diagWall: Wall = {
      id: 'wall-diag',
      start: { x: 0, y: 0 },
      end: { x: 3000, y: 4000 },
      thicknessMm: 200,
      heightMm: 2700,
      core: { material: 'concrete', loadBearing: true },
      leftFinish: { material: 'paint', color: '#ff0000' },
      rightFinish: { material: 'paint', color: '#0000ff' }
    }
    const floor = makeTestFloor({ walls: [diagWall], openings: [], rooms: [] })
    const group = buildFloorSceneGroup({
      floors: [floor],
      activeFloorId: floor.id,
      showAllFloors: false,
      layers: defaultLayers(),
      cameraMode: 'orbit',
      xray: false,
      materials
    })
    group.updateMatrixWorld(true)

    const mesh = findWallMesh(group, 'wall-diag')!
    const frame = wallTangentAndNormals(diagWall)
    const normalAttr = mesh.geometry.getAttribute('normal')
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld)

    const leftWorld = new THREE.Vector3()
      .fromBufferAttribute(normalAttr, mesh.geometry.groups[0].start)
      .applyMatrix3(normalMatrix)
      .normalize()
    const rightWorld = new THREE.Vector3()
      .fromBufferAttribute(normalAttr, mesh.geometry.groups[1].start)
      .applyMatrix3(normalMatrix)
      .normalize()

    expect(leftWorld.dot(new THREE.Vector3(frame.leftNx, 0, frame.leftNy))).toBeGreaterThan(0.999)
    expect(rightWorld.dot(new THREE.Vector3(frame.rightNx, 0, frame.rightNy))).toBeGreaterThan(0.999)

    disposeObject3D(group)
    materials.dispose()
  })

  it('supports floor-touching door cutouts cleanly', () => {
    const materials = new MaterialCache()
    const floor = makeTestFloor({
      openings: [
        {
          id: 'door-1',
          wallId: 'wall-1',
          kind: 'door',
          offsetMm: 1000,
          widthMm: 900,
          heightMm: 2100,
          sillHeightMm: 0,
          swingSide: 'right',
          hingeEnd: 'start'
        }
      ]
    })
    const group = buildFloorSceneGroup({
      floors: [floor],
      activeFloorId: floor.id,
      showAllFloors: false,
      layers: defaultLayers(),
      cameraMode: 'orbit',
      xray: false,
      materials
    })
    const wallMesh = findWallMesh(group, 'wall-1')!
    expect(triangleCount(wallMesh.geometry)).toBeGreaterThan(12)
    expect(findEntityObject(group, 'opening', 'door-1')).not.toBeNull()

    disposeObject3D(group)
    materials.dispose()
  })

  it('makes walls translucent in xray mode while keeping utility runs and points opaque', () => {
    const materials = new MaterialCache()
    const floor = makeTestFloor()
    const group = buildFloorSceneGroup({
      floors: [floor],
      activeFloorId: floor.id,
      showAllFloors: false,
      layers: defaultLayers(),
      cameraMode: 'orbit',
      xray: true,
      materials
    })

    const wallMesh = findWallMesh(group, 'wall-1')!
    const wallMats = wallMesh.material as THREE.MeshStandardMaterial[]
    for (const mat of wallMats) {
      expect(mat.transparent).toBe(true)
      expect(mat.opacity).toBeLessThanOrEqual(0.3)
      expect(mat.depthWrite).toBe(false)
    }

    const utilRunObj = findEntityObject(group, 'utility-run', 'util-run-1')!
    let checkedTube = false
    utilRunObj.traverse((o) => {
      if (o instanceof THREE.Mesh && o.geometry instanceof THREE.TubeGeometry) {
        const mat = o.material as THREE.MeshStandardMaterial
        expect(mat.transparent).toBe(false)
        expect(mat.opacity).toBe(1)
        expect(mat.depthWrite).toBe(true)
        checkedTube = true
      }
    })
    expect(checkedTube).toBe(true)

    const utilPtObj = findEntityObject(group, 'utility-point', 'util-pt-1')!
    let checkedPt = false
    utilPtObj.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        const mat = o.material as THREE.MeshStandardMaterial
        expect(mat.transparent).toBe(false)
        expect(mat.opacity).toBe(1)
        checkedPt = true
      }
    })
    expect(checkedPt).toBe(true)

    disposeObject3D(group)
    materials.dispose()
  })

  it('caps wall and opening height at 1.2 m in cutaway mode', () => {
    const materials = new MaterialCache()
    const floor = makeTestFloor()
    const group = buildFloorSceneGroup({
      floors: [floor],
      activeFloorId: floor.id,
      showAllFloors: false,
      layers: defaultLayers(),
      cameraMode: 'cutaway',
      xray: false,
      materials
    })
    group.updateMatrixWorld(true)

    const wallMesh = findWallMesh(group, 'wall-1')!
    const wallBox = new THREE.Box3().setFromObject(wallMesh)
    expect(wallBox.max.y).toBeCloseTo(1.2, 3)

    const winObj = findEntityObject(group, 'opening', 'win-1')!
    const winBox = new THREE.Box3().setFromObject(winObj)
    expect(winBox.max.y).toBeLessThanOrEqual(1.201)

    disposeObject3D(group)
    materials.dispose()
  })

  it('stacks multiple floors vertically by elevationMm / 1000 when showAllFloors is true', () => {
    const materials = new MaterialCache()
    const floor1 = makeTestFloor({ id: 'floor-1', levelIndex: 0, elevationMm: 0 })
    const floor2 = makeTestFloor({
      id: 'floor-2',
      name: 'Second Floor',
      levelIndex: 1,
      elevationMm: 3000,
      walls: [
        {
          id: 'wall-2',
          start: { x: 0, y: 0 },
          end: { x: 4000, y: 0 },
          thicknessMm: 200,
          heightMm: 2700,
          core: { material: 'drywall', loadBearing: false },
          leftFinish: { material: 'paint', color: '#ffffff' },
          rightFinish: { material: 'paint', color: '#ffffff' }
        }
      ],
      openings: [],
      rooms: [],
      utilityPoints: [],
      utilityRuns: [],
      furniture: []
    })

    const singleGroup = buildFloorSceneGroup({
      floors: [floor1, floor2],
      activeFloorId: 'floor-1',
      showAllFloors: false,
      layers: defaultLayers(),
      cameraMode: 'orbit',
      xray: false,
      materials
    })
    expect(findWallMesh(singleGroup, 'wall-1')).not.toBeNull()
    expect(findWallMesh(singleGroup, 'wall-2')).toBeNull()

    const allGroup = buildFloorSceneGroup({
      floors: [floor1, floor2],
      activeFloorId: 'floor-1',
      showAllFloors: true,
      layers: defaultLayers(),
      cameraMode: 'orbit',
      xray: false,
      materials
    })
    allGroup.updateMatrixWorld(true)

    const w2 = findWallMesh(allGroup, 'wall-2')!
    const w2Box = new THREE.Box3().setFromObject(w2)
    expect(w2Box.min.y).toBeCloseTo(3.0, 3)
    expect(w2Box.max.y).toBeCloseTo(5.7, 3)

    disposeObject3D(singleGroup)
    disposeObject3D(allGroup)
    materials.dispose()
  })

  it('renders diff overlays (removed ghost wireframe, added green, modified amber) and hovered face', () => {
    const materials = new MaterialCache()
    const asBuiltFloor = makeTestFloor({
      walls: [
        ...makeTestFloor().walls,
        {
          id: 'wall-demo',
          start: { x: 0, y: 2000 },
          end: { x: 2000, y: 2000 },
          thicknessMm: 120,
          heightMm: 2700,
          core: { material: 'drywall', loadBearing: false },
          leftFinish: { material: 'paint', color: '#dddddd' },
          rightFinish: { material: 'paint', color: '#dddddd' }
        }
      ]
    })
    const currentFloor = makeTestFloor()
    const diff: ScenarioDiff = {
      spaceId: 's1',
      asBuiltScenarioId: 'as-built',
      scenarioId: 'renovation',
      loadBearingAlert: false,
      loadBearingAlerts: [],
      counts: { added: 1, removed: 1, modified: 1, unchanged: 0 },
      floors: [
        {
          floorId: currentFloor.id,
          floorName: currentFloor.name,
          status: 'modified',
          loadBearingAlert: false,
          items: [
            {
              entityKind: 'wall',
              id: 'wall-demo',
              floorId: currentFloor.id,
              status: 'removed',
              summary: 'Removed partition wall'
            },
            {
              entityKind: 'furniture',
              id: 'f-sofa',
              floorId: currentFloor.id,
              status: 'added',
              summary: 'Added sofa'
            },
            {
              entityKind: 'wall',
              id: 'wall-1',
              floorId: currentFloor.id,
              status: 'modified',
              summary: 'Modified finish'
            }
          ]
        }
      ]
    }

    const group = buildFloorSceneGroup({
      floors: [currentFloor],
      asBuiltFloors: [asBuiltFloor],
      activeFloorId: currentFloor.id,
      showAllFloors: false,
      layers: defaultLayers({ diff: true }),
      cameraMode: 'orbit',
      xray: false,
      diff,
      hoveredWallFace: { wallId: 'wall-1', side: 'left' },
      materials
    })

    const demoGhost = findEntityObject(group, 'wall', 'wall-demo')
    expect(demoGhost).not.toBeNull()
    expect(demoGhost!.userData.diffStatus).toBe('removed')

    let hasHoverHighlight = false
    let hasGreenOutline = false
    let hasAmberOutline = false
    group.traverse((o) => {
      if (o.userData?.role === 'hovered-wall-face') hasHoverHighlight = true
      if (o instanceof THREE.LineSegments) {
        const lm = o.material as THREE.LineBasicMaterial
        const hex = lm.color.getHexString()
        if (hex === '22c55e') hasGreenOutline = true
        if (hex === 'f59e0b') hasAmberOutline = true
      }
    })
    expect(hasHoverHighlight).toBe(true)
    expect(hasGreenOutline).toBe(true)
    expect(hasAmberOutline).toBe(true)

    disposeObject3D(group)
    materials.dispose()
  })

  it('disposeObject3D disposes geometries without throwing and preserves ownedByCache materials and textures unless includeCached is true', () => {
    const group = new THREE.Group()
    const geom = new THREE.BoxGeometry(1, 1, 1)
    const mat = new THREE.MeshStandardMaterial({ color: '#8899aa' })
    const mesh = new THREE.Mesh(geom, mat)

    const mapTex = new THREE.Texture()
    const normalTex = new THREE.Texture()
    const cachedGeom = new THREE.BoxGeometry(1, 1, 1)
    cachedGeom.userData = { ownedByCache: true }
    const cachedMat = new THREE.MeshStandardMaterial({
      color: '#112233',
      map: mapTex,
      normalMap: normalTex,
      roughnessMap: mapTex
    })
    cachedMat.userData = { ownedByCache: true }
    const cachedMesh = new THREE.Mesh(cachedGeom, cachedMat)
    group.add(mesh, cachedMesh)

    const geomSpy = vi.spyOn(geom, 'dispose')
    const cachedGeomSpy = vi.spyOn(cachedGeom, 'dispose')
    const cachedMatSpy = vi.spyOn(cachedMat, 'dispose')
    const mapTexSpy = vi.spyOn(mapTex, 'dispose')
    const normalTexSpy = vi.spyOn(normalTex, 'dispose')

    expect(() => disposeObject3D(group)).not.toThrow()
    expect(geomSpy).toHaveBeenCalledTimes(1)
    expect(cachedGeomSpy).not.toHaveBeenCalled()
    expect(cachedMatSpy).not.toHaveBeenCalled()
    expect(mapTexSpy).not.toHaveBeenCalled()
    expect(normalTexSpy).not.toHaveBeenCalled()

    disposeObject3D(group, true)
    expect(cachedGeomSpy).toHaveBeenCalledTimes(1)
    expect(cachedMatSpy).toHaveBeenCalledTimes(1)
    expect(mapTexSpy).toHaveBeenCalledTimes(1)
    expect(normalTexSpy).toHaveBeenCalledTimes(1)
  })

  it('miters L-corners and trims T-junction walls in 3D to prevent overlapping coplanar wall faces', () => {
    const materials = new MaterialCache()
    const makeWallLocal = (
      id: string,
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      thicknessMm: number
    ): Wall => ({
      id,
      start: { x: x1, y: y1 },
      end: { x: x2, y: y2 },
      thicknessMm,
      core: { material: 'concrete', loadBearing: thicknessMm >= 200 },
      leftFinish: { material: 'plaster', color: '#f2f0eb' },
      rightFinish: { material: 'plaster', color: '#f2f0eb' }
    })
    const wTop = makeWallLocal('w-top', 0, 0, 4000, 0, 200)
    const wLeft = makeWallLocal('w-left', 0, 0, 0, 3000, 200)
    const wPart = makeWallLocal('w-part', 2000, 0, 2000, 3000, 100)
    const floor: Floor = {
      id: 'floor-miter',
      name: 'Miter Test',
      levelIndex: 0,
      elevationMm: 0,
      ceilingHeightMm: 2700,
      slabThicknessMm: 200,
      walls: [wTop, wLeft, wPart],
      openings: [],
      rooms: [],
      utilityPoints: [],
      utilityRuns: [],
      furniture: [],
      annotations: []
    }

    const group = buildFloorSceneGroup({
      floors: [floor],
      activeFloorId: floor.id,
      showAllFloors: false,
      layers: defaultLayers(),
      cameraMode: 'orbit',
      xray: false,
      materials
    })
    group.updateMatrixWorld(true)

    // Inspect w-top local geometry at start corner (0,0): outer left face (z=-0.1) extends to x=-0.1, inner right face (z=+0.1) starts at x=+0.1
    const topWallGroup = group.getObjectByName('wall:w-top')!
    const topMesh = topWallGroup.children.find((c) => c instanceof THREE.Mesh) as THREE.Mesh
    const topPos = topMesh.geometry.getAttribute('position')
    let minXOnLeftFace = Infinity
    let minXOnRightFace = Infinity
    for (let i = 0; i < topPos.count; i++) {
      const x = topPos.getX(i)
      const z = topPos.getZ(i)
      if (Math.abs(z - -0.1) < 1e-3) minXOnLeftFace = Math.min(minXOnLeftFace, x)
      if (Math.abs(z - 0.1) < 1e-3) minXOnRightFace = Math.min(minXOnRightFace, x)
    }
    expect(minXOnLeftFace).toBeCloseTo(-0.1, 3)
    expect(minXOnRightFace).toBeCloseTo(0.1, 3)

    // Inspect T-junction partition w-part: world min Z must start cleanly at or past w-top's inner face (0.1 m), not 0.0 m
    const partWallGroup = group.getObjectByName('wall:w-part')!
    const partBox = new THREE.Box3().setFromObject(partWallGroup)
    expect(partBox.min.z).toBeGreaterThanOrEqual(0.1)

    disposeObject3D(group)
    materials.dispose()
  })

  it('produces zero coplanar overlapping faces across sibling meshes in all 37 parametric furniture presets', () => {
    const materials = new MaterialCache()
    const presets = Object.keys(FURNITURE_CATALOG) as FurniturePreset[]
    const COPLANAR_EPS = 0.0005
    const OVERLAP_EPS = 0.002
    const violations: string[] = []

    for (const preset of presets) {
      const spec = FURNITURE_CATALOG[preset]
      const item: FurnitureItem = {
        id: `zfight-${preset}`,
        name: spec.label,
        category: spec.category,
        preset,
        x: 0,
        y: 0,
        elevationMm: 0,
        rotationDeg: 0,
        widthMm: spec.defaultWidthMm,
        depthMm: spec.defaultDepthMm,
        heightMm: spec.defaultHeightMm,
        material: spec.defaultMaterial,
        color: spec.defaultColor,
        secondaryColor: spec.defaultSecondaryColor
      }

      const group = buildParametricFurnitureGroup(item, materials)
      group.updateMatrixWorld(true)

      const boxes: Array<{ idx: number; box: THREE.Box3 }> = []
      let idx = 0
      group.traverse((child) => {
        if (!(child instanceof THREE.Mesh)) return
        // Only check axis-aligned meshes (non-rotated) where Box3 equals exact face planes
        const isAxisAligned =
          Math.abs(child.rotation.x % (Math.PI / 2)) < 1e-4 &&
          Math.abs(child.rotation.y % (Math.PI / 2)) < 1e-4 &&
          Math.abs(child.rotation.z % (Math.PI / 2)) < 1e-4
        if (!isAxisAligned) return
        if (child.geometry instanceof THREE.SphereGeometry) return
        boxes.push({ idx: idx++, box: new THREE.Box3().setFromObject(child) })
      })

      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i].box
          const b = boxes[j].box
          const ox = Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x)
          const oy = Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y)
          const oz = Math.min(a.max.z, b.max.z) - Math.max(a.min.z, b.min.z)

          if (ox > OVERLAP_EPS && oz > OVERLAP_EPS) {
            if (Math.abs(a.max.y - b.max.y) < COPLANAR_EPS) {
              violations.push(`${preset}[${i},${j}] coplanar max.y=${a.max.y.toFixed(4)}`)
            }
            if (a.min.y > 0.002 && Math.abs(a.min.y - b.min.y) < COPLANAR_EPS) {
              violations.push(`${preset}[${i},${j}] coplanar min.y=${a.min.y.toFixed(4)}`)
            }
          }
          if (oy > OVERLAP_EPS && oz > OVERLAP_EPS) {
            if (Math.abs(a.max.x - b.max.x) < COPLANAR_EPS) {
              violations.push(`${preset}[${i},${j}] coplanar max.x=${a.max.x.toFixed(4)}`)
            }
            if (Math.abs(a.min.x - b.min.x) < COPLANAR_EPS) {
              violations.push(`${preset}[${i},${j}] coplanar min.x=${a.min.x.toFixed(4)}`)
            }
          }
          if (ox > OVERLAP_EPS && oy > OVERLAP_EPS) {
            if (Math.abs(a.max.z - b.max.z) < COPLANAR_EPS) {
              violations.push(`${preset}[${i},${j}] coplanar max.z=${a.max.z.toFixed(4)}`)
            }
            if (Math.abs(a.min.z - b.min.z) < COPLANAR_EPS) {
              violations.push(`${preset}[${i},${j}] coplanar min.z=${a.min.z.toFixed(4)}`)
            }
          }
        }
      }

      disposeObject3D(group)
    }

    expect(violations).toEqual([])
    materials.dispose()
  })
})
