import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  SpacesArchivedError,
  SpacesConflictError,
  SpacesNotFoundError,
  SpacesScenarioLockedError,
  SpacesStore,
  SpacesValidationError
} from '../src/main/store'
import {
  MAX_GLB_MODEL_BYTES,
  MAX_TRACE_IMAGE_BYTES,
  SPACES_REL_ROOT
} from '../src/shared/types'

let tempVault: string
let externalDir: string
let store: SpacesStore

beforeEach(() => {
  tempVault = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-spaces-store-'))
  externalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-spaces-ext-'))
  store = new SpacesStore(tempVault)
})

afterEach(() => {
  fs.rmSync(tempVault, { recursive: true, force: true })
  fs.rmSync(externalDir, { recursive: true, force: true })
})

function scenarioFilePath(spaceId: string, scenarioId: string): string {
  return path.join(tempVault, SPACES_REL_ROOT, 'spaces', spaceId, 'scenarios', `${scenarioId}.json`)
}

function makeRoomBox(spaceId: string, scenarioId: string, floorId: string) {
  return store.upsertWalls(spaceId, scenarioId, floorId, [
    {
      id: 'w-north',
      start: { x: 0, y: 0 },
      end: { x: 5000, y: 0 },
      thicknessMm: 200,
      core: { material: 'concrete', loadBearing: true }
    },
    {
      id: 'w-east',
      start: { x: 5000, y: 0 },
      end: { x: 5000, y: 4000 },
      thicknessMm: 150,
      core: { material: 'brick', loadBearing: false }
    },
    {
      id: 'w-south',
      start: { x: 5000, y: 4000 },
      end: { x: 0, y: 4000 },
      thicknessMm: 200,
      core: { material: 'concrete', loadBearing: true }
    },
    {
      id: 'w-west',
      start: { x: 0, y: 4000 },
      end: { x: 0, y: 0 },
      thicknessMm: 150,
      core: { material: 'brick', loadBearing: false }
    }
  ])
}

describe('SpacesStore lazy initialization and lifecycle', () => {
  it('returns [] from getIndex on a fresh vault without creating .pi/', () => {
    expect(store.getIndex()).toEqual([])
    expect(fs.existsSync(path.join(tempVault, '.pi'))).toBe(false)
  })

  it('throws SpacesNotFoundError on getSpace for a missing space without creating .pi/', () => {
    expect(() => store.getSpace('missing-space')).toThrow(SpacesNotFoundError)
    expect(fs.existsSync(path.join(tempVault, '.pi'))).toBe(false)
  })

  it('creates a space with As-Built (unlocked) and default Floor 1 (2700 mm) atomically', () => {
    const { space, scenario } = store.createSpace({
      id: 'space-home',
      name: 'My Apartment',
      kind: 'apartment',
      address: '123 Main St'
    })

    expect(space.id).toBe('space-home')
    expect(space.defaultCeilingHeightMm).toBe(2700)
    expect(space.scenarios).toHaveLength(1)
    expect(space.scenarios[0].name).toBe('As-Built')
    expect(space.scenarios[0].isAsBuilt).toBe(true)
    expect(space.scenarios[0].isLocked).toBe(false)
    expect(space.asBuiltScenarioId).toBe(scenario.id)

    expect(scenario.floors).toHaveLength(1)
    expect(scenario.floors[0].name).toBe('Floor 1')
    expect(scenario.floors[0].ceilingHeightMm).toBe(2700)

    const rootDir = path.join(tempVault, SPACES_REL_ROOT)
    expect(fs.existsSync(path.join(rootDir, 'index.json'))).toBe(true)
    expect(fs.existsSync(path.join(rootDir, 'spaces', 'space-home', 'space.json'))).toBe(true)
    expect(fs.existsSync(scenarioFilePath('space-home', scenario.id))).toBe(true)

    const files = fs.readdirSync(rootDir)
    expect(files.some((f) => f.endsWith('.tmp'))).toBe(false)

    expect(store.getIndex()).toEqual([
      expect.objectContaining({
        id: 'space-home',
        name: 'My Apartment',
        kind: 'apartment'
      })
    ])
  })

  it('updates and deletes spaces and rejects duplicate IDs', () => {
    store.createSpace({ id: 'space-dup', name: 'First' })
    expect(() => store.createSpace({ id: 'space-dup', name: 'Second' })).toThrow(SpacesConflictError)

    const updated = store.updateSpace('space-dup', {
      name: 'Renamed Home',
      kind: 'house',
      northAngleDeg: 45,
      defaultCeilingHeightMm: 2900
    })
    expect(updated.name).toBe('Renamed Home')
    expect(updated.kind).toBe('house')
    expect(updated.northAngleDeg).toBe(45)
    expect(updated.defaultCeilingHeightMm).toBe(2900)
    expect(store.getIndex()[0].name).toBe('Renamed Home')

    expect(store.deleteSpace('space-dup')).toEqual({ deleted: true })
    expect(store.getIndex()).toEqual([])
    expect(fs.existsSync(path.join(tempVault, SPACES_REL_ROOT, 'spaces', 'space-dup'))).toBe(false)
  })
})

describe('SpacesStore path containment and asset validation', () => {
  it('rejects invalid IDs with traversal or disallowed characters', () => {
    expect(() => store.createSpace({ id: 'space/../evil', name: 'Bad' })).toThrow(SpacesValidationError)
    expect(() => store.createSpace({ id: 'space.dot', name: 'Bad' })).toThrow(SpacesValidationError)
    expect(() => store.getSpace('../escape')).toThrow(SpacesValidationError)
    expect(() => store.getSpace('a/b')).toThrow(SpacesValidationError)
  })

  it('rejects ../escape and symlinked asset paths pointing outside root', () => {
    store.createSpace({ id: 'space-sec', name: 'Security' })
    const secretFile = path.join(externalDir, 'secret.png')
    fs.writeFileSync(secretFile, Buffer.from('not-your-image'))

    expect(() => store.readAsset('space-sec', '../space.json')).toThrow(SpacesValidationError)
    expect(() => store.readAsset('space-sec', 'assets/../../index.json')).toThrow(SpacesValidationError)
    expect(() => store.deleteAsset('space-sec', 'assets/../../index.json')).toThrow(SpacesValidationError)

    const assetsDir = path.join(tempVault, SPACES_REL_ROOT, 'spaces', 'space-sec', 'assets')
    fs.mkdirSync(assetsDir, { recursive: true })
    fs.symlinkSync(secretFile, path.join(assetsDir, 'trace-link.png'))

    expect(() => store.readAsset('space-sec', 'assets/trace-link.png')).toThrow(SpacesValidationError)
    expect(() => store.deleteAsset('space-sec', 'assets/trace-link.png')).toThrow(SpacesValidationError)
    expect(fs.existsSync(secretFile)).toBe(true)

    // Dangling symlink pointing outside root must also be rejected
    fs.symlinkSync(path.join(externalDir, 'nonexistent.png'), path.join(assetsDir, 'trace-dangling.png'))
    expect(() => store.readAsset('space-sec', 'assets/trace-dangling.png')).toThrow(SpacesValidationError)

    // Relative symlink inside a symlinked ancestor pointing to a shallower dir within rootDir
    // must resolve against the canonical parent directory and reject root escape.
    store.createSpace({ id: 'space-sym-ancestor', name: 'Symlink Ancestor' })
    const rootDir = path.join(tempVault, SPACES_REL_ROOT)
    const outsideRootSecret = path.join(tempVault, '.pi', 'piframe-extension-data', 'secret.png')
    fs.writeFileSync(outsideRootSecret, Buffer.from('outside-root-secret'))
    const spaceSymDir = path.join(rootDir, 'spaces', 'space-sym-ancestor')
    fs.symlinkSync('..', path.join(spaceSymDir, 'assets'))
    expect(fs.realpathSync(path.join(spaceSymDir, 'assets'))).toBe(
      path.join(fs.realpathSync(rootDir), 'spaces')
    )
    fs.symlinkSync('../../secret.png', path.join(rootDir, 'spaces', 'trace-rel-escape.png'))

    expect(() => store.readAsset('space-sym-ancestor', 'assets/trace-rel-escape.png')).toThrow(
      /trace-rel-escape\.png.*escapes allowed root directory/
    )
    expect(() => store.deleteAsset('space-sym-ancestor', 'assets/trace-rel-escape.png')).toThrow(
      /trace-rel-escape\.png.*escapes allowed root directory/
    )
    expect(fs.existsSync(outsideRootSecret)).toBe(true)
  })

  it('rejects disallowed extensions (.svg, .exe, .gltf) and mismatched kind/extension', () => {
    store.createSpace({ id: 'space-assets', name: 'Assets' })
    const data = Buffer.from('hello').toString('base64')

    expect(() =>
      store.addAsset('space-assets', { kind: 'trace', filename: 'plan.svg', base64: data })
    ).toThrow(SpacesValidationError)
    expect(() =>
      store.addAsset('space-assets', { kind: 'trace', filename: 'bad.exe', base64: data })
    ).toThrow(SpacesValidationError)
    expect(() =>
      store.addAsset('space-assets', { kind: 'model', filename: 'chair.gltf', base64: data })
    ).toThrow(SpacesValidationError)
    expect(() =>
      store.addAsset('space-assets', { kind: 'trace', filename: 'chair.glb', base64: data })
    ).toThrow(SpacesValidationError)
    expect(() =>
      store.addAsset('space-assets', { kind: 'model', filename: 'plan.png', base64: data })
    ).toThrow(SpacesValidationError)
  })

  it('rejects oversized trace images (>20 MB) and .glb models (>25 MB)', () => {
    store.createSpace({ id: 'space-big', name: 'Big' })

    const bigImgPath = path.join(externalDir, 'huge.png')
    fs.writeFileSync(bigImgPath, Buffer.alloc(MAX_TRACE_IMAGE_BYTES + 1, 1))
    expect(() =>
      store.addAsset('space-big', { kind: 'trace', filename: 'huge.png', sourcePath: bigImgPath })
    ).toThrow(SpacesValidationError)

    const bigGlbPath = path.join(externalDir, 'huge.glb')
    fs.writeFileSync(bigGlbPath, Buffer.alloc(MAX_GLB_MODEL_BYTES + 1, 2))
    expect(() =>
      store.addAsset('space-big', { kind: 'model', filename: 'huge.glb', sourcePath: bigGlbPath })
    ).toThrow(SpacesValidationError)

    // Malformed base64
    expect(() =>
      store.addAsset('space-big', { kind: 'trace', filename: 'bad.png', base64: 'not!valid@base64' })
    ).toThrow(SpacesValidationError)
    expect(() =>
      store.addAsset('space-big', { kind: 'trace', filename: 'bad.png', base64: 'abc' })
    ).toThrow(SpacesValidationError)

    // Oversized base64 (pre-decode rejection for > MAX_TRACE_IMAGE_BYTES)
    const oversizedBase64 = 'A'.repeat(Math.ceil((MAX_TRACE_IMAGE_BYTES + 4) / 3) * 4)
    expect(() =>
      store.addAsset('space-big', { kind: 'trace', filename: 'huge.png', base64: oversizedBase64 })
    ).toThrow(SpacesValidationError)
  })

  it('adds, reads, and preserves referenced assets across scenarios until orphaned', () => {
    const { space, scenario } = store.createSpace({ id: 'space-ref', name: 'Ref Test' })
    const floorId = scenario.floors[0].id
    const payload = Buffer.from('fake-png-bytes').toString('base64')

    const uploaded = store.addAsset('space-ref', {
      kind: 'trace',
      filename: 'blueprint.png',
      base64: payload
    })
    expect(uploaded.assetPath).toMatch(/^assets\/trace-[a-f0-9]+\.png$/)
    expect(uploaded.mimeType).toBe('image/png')

    const readBack = store.readAsset('space-ref', uploaded.assetPath)
    expect(readBack).toEqual({
      base64: payload,
      mimeType: 'image/png',
      bytes: Buffer.from('fake-png-bytes').length
    })

    // Attach to As-Built floor
    store.upsertFloor(space.id, scenario.id, {
      id: floorId,
      traceUnderlay: {
        assetPath: uploaded.assetPath,
        filename: 'blueprint.png',
        naturalWidthPx: 1000,
        naturalHeightPx: 800,
        originXMm: 0,
        originYMm: 0,
        scaleMmPerPx: 10,
        rotationDeg: 0,
        opacity: 0.5,
        visible: true,
        locked: false
      }
    })

    // Branch scenario inherits reference
    const branch = store.createScenario(space.id, { name: 'Option A' })

    // Remove reference from As-Built only — asset must remain because Option A references it
    store.upsertFloor(space.id, scenario.id, { id: floorId, traceUnderlay: null })
    expect(store.deleteAsset(space.id, uploaded.assetPath)).toEqual({
      deleted: false,
      keptBecauseReferenced: true
    })
    expect(store.readAsset(space.id, uploaded.assetPath).base64).toBe(payload)

    // Remove reference from Option A as well — now asset can be deleted
    store.upsertFloor(space.id, branch.scenario.id, { id: floorId, traceUnderlay: null })
    expect(store.deleteAsset(space.id, uploaded.assetPath)).toEqual({ deleted: true })
    expect(() => store.readAsset(space.id, uploaded.assetPath)).toThrow(SpacesNotFoundError)

    // Custom .glb referenced by furniture[].customModelAsset is preserved until cleared
    const glbPayload = Buffer.from('fake-glb-bytes').toString('base64')
    const glbAsset = store.addAsset('space-ref', {
      kind: 'model',
      filename: 'chair.glb',
      base64: glbPayload
    })
    store.upsertFurniture(space.id, scenario.id, floorId, [
      {
        id: 'furn-glb',
        name: 'Custom Chair',
        preset: 'armchair',
        x: 1200,
        y: 1200,
        customModelAsset: glbAsset.assetPath
      }
    ])
    expect(store.deleteAsset(space.id, glbAsset.assetPath)).toEqual({
      deleted: false,
      keptBecauseReferenced: true
    })
    store.deleteFurniture(space.id, scenario.id, floorId, ['furn-glb'])
    expect(store.deleteAsset(space.id, glbAsset.assetPath)).toEqual({ deleted: true })

    // Asset referenced only by an archived scenario must remain protected
    const archPayload = Buffer.from('archived-trace-bytes').toString('base64')
    const archAsset = store.addAsset('space-ref', {
      kind: 'trace',
      filename: 'old-plan.png',
      base64: archPayload
    })
    store.upsertFloor(space.id, scenario.id, {
      id: floorId,
      traceUnderlay: {
        assetPath: archAsset.assetPath,
        filename: 'old-plan.png',
        naturalWidthPx: 800,
        naturalHeightPx: 600,
        originXMm: 0,
        originYMm: 0,
        scaleMmPerPx: 10,
        rotationDeg: 0,
        opacity: 0.5,
        visible: true,
        locked: false
      }
    })
    // Option A has no traceUnderlay; promoting Option A archives As-Built which still references archAsset
    store.promoteScenario(space.id, branch.scenario.id)
    expect(store.deleteAsset(space.id, archAsset.assetPath)).toEqual({
      deleted: false,
      keptBecauseReferenced: true
    })
    expect(store.readAsset(space.id, archAsset.assetPath).base64).toBe(archPayload)
  })

  it('protects referenced assets case-insensitively on deleteAsset', () => {
    const { space, scenario } = store.createSpace({ id: 'space-case', name: 'Case Space' })
    const floorId = scenario.floors[0].id
    const tracePayload = Buffer.from('trace-case-bytes').toString('base64')
    const traceAsset = store.addAsset(space.id, {
      kind: 'trace',
      filename: 'floor.png',
      base64: tracePayload
    })
    store.upsertFloor(space.id, scenario.id, {
      id: floorId,
      traceUnderlay: {
        assetPath: traceAsset.assetPath,
        filename: 'floor.png',
        naturalWidthPx: 800,
        naturalHeightPx: 600,
        originXMm: 0,
        originYMm: 0,
        scaleMmPerPx: 10,
        rotationDeg: 0,
        opacity: 0.5,
        visible: true,
        locked: false
      }
    })

    const upperTracePath = traceAsset.assetPath.replace('assets/trace-', 'assets/TRACE-')
    expect(store.deleteAsset(space.id, upperTracePath)).toEqual({
      deleted: false,
      keptBecauseReferenced: true
    })
    expect(store.readAsset(space.id, traceAsset.assetPath).base64).toBe(tracePayload)

    const glbPayload = Buffer.from('model-case-bytes').toString('base64')
    const glbAsset = store.addAsset(space.id, {
      kind: 'model',
      filename: 'desk.glb',
      base64: glbPayload
    })
    store.upsertFurniture(space.id, scenario.id, floorId, [
      {
        id: 'furn-case',
        name: 'Desk',
        preset: 'desk',
        x: 500,
        y: 500,
        customModelAsset: glbAsset.assetPath
      }
    ])

    const upperGlbPath = glbAsset.assetPath.replace('assets/model-', 'assets/MODEL-')
    expect(store.deleteAsset(space.id, upperGlbPath)).toEqual({
      deleted: false,
      keptBecauseReferenced: true
    })
    expect(store.readAsset(space.id, glbAsset.assetPath).base64).toBe(glbPayload)
  })

  it('throws SpacesValidationError when upsertFurniture receives an unknown preset', () => {
    const { space, scenario } = store.createSpace({ id: 'space-bad-preset', name: 'Bad Preset' })
    const floorId = scenario.floors[0].id
    expect(() =>
      store.upsertFurniture(space.id, scenario.id, floorId, [
        {
          id: 'furn-unknown',
          preset: 'nonexistent-preset' as unknown as 'sofa',
          x: 100,
          y: 200
        }
      ])
    ).toThrow(SpacesValidationError)
  })
})

describe('SpacesStore wall split, opening bounds, and cascade invariants', () => {
  it('splits a wall preserving root splitFromWallId lineage across re-splits and re-hosts openings & utilities', () => {
    const { space, scenario } = store.createSpace({ id: 'space-split', name: 'Split' })
    const floorId = scenario.floors[0].id

    store.upsertWalls(space.id, scenario.id, floorId, [
      {
        id: 'w-main',
        start: { x: 0, y: 0 },
        end: { x: 6000, y: 0 },
        thicknessMm: 200,
        core: { material: 'concrete', loadBearing: true },
        leftFinish: { material: 'paint', color: '#ffffff' },
        rightFinish: { material: 'plaster', color: '#eeeeee' }
      }
    ])

    store.upsertOpenings(space.id, scenario.id, floorId, [
      {
        id: 'door-left',
        wallId: 'w-main',
        kind: 'door',
        offsetMm: 500,
        widthMm: 900,
        heightMm: 2100,
        sillHeightMm: 0
      },
      {
        id: 'win-right',
        wallId: 'w-main',
        kind: 'window',
        offsetMm: 4200,
        widthMm: 1200,
        heightMm: 1400,
        sillHeightMm: 850
      }
    ])

    store.upsertUtilities(space.id, scenario.id, floorId, {
      points: [
        {
          id: 'out-left',
          system: 'electrical',
          kind: 'outlet',
          elevationMm: 300,
          wallId: 'w-main',
          wallSide: 'left',
          wallOffsetMm: 1800
        },
        {
          id: 'out-right',
          system: 'electrical',
          kind: 'outlet',
          elevationMm: 300,
          wallId: 'w-main',
          wallSide: 'right',
          wallOffsetMm: 3800
        }
      ]
    })

    const split1 = store.splitWall(space.id, scenario.id, floorId, 'w-main', 3000)
    expect(split1.walls).toHaveLength(2)
    const [leftChild, rightChild] = split1.walls
    expect(leftChild.splitFromWallId).toBe('w-main')
    expect(rightChild.splitFromWallId).toBe('w-main')
    expect(leftChild.start).toEqual({ x: 0, y: 0 })
    expect(leftChild.end).toEqual({ x: 3000, y: 0 })
    expect(rightChild.start).toEqual({ x: 3000, y: 0 })
    expect(rightChild.end).toEqual({ x: 6000, y: 0 })

    const doorLeft = split1.openings.find((o) => o.id === 'door-left')!
    const winRight = split1.openings.find((o) => o.id === 'win-right')!
    expect(doorLeft.wallId).toBe(leftChild.id)
    expect(doorLeft.offsetMm).toBe(500)
    expect(winRight.wallId).toBe(rightChild.id)
    expect(winRight.offsetMm).toBe(1200)

    const outLeft = split1.utilityPoints.find((u) => u.id === 'out-left')!
    const outRight = split1.utilityPoints.find((u) => u.id === 'out-right')!
    expect(outLeft.wallId).toBe(leftChild.id)
    expect(outLeft.wallOffsetMm).toBe(1800)
    expect(outRight.wallId).toBe(rightChild.id)
    expect(outRight.wallOffsetMm).toBe(800)

    // Re-splitting rightChild must keep root lineage ID 'w-main' on both grandchildren
    const split2 = store.splitWall(space.id, scenario.id, floorId, rightChild.id, 1000)
    expect(split2.walls[0].splitFromWallId).toBe('w-main')
    expect(split2.walls[1].splitFromWallId).toBe('w-main')

    const rehostedWin = split2.openings.find((o) => o.id === 'win-right')!
    expect(rehostedWin.wallId).toBe(split2.walls[1].id)
    expect(rehostedWin.offsetMm).toBe(200)

    const rehostedRightOut = split2.utilityPoints.find((u) => u.id === 'out-right')!
    expect(rehostedRightOut.wallId).toBe(split2.walls[0].id)
    expect(rehostedRightOut.wallOffsetMm).toBe(800)

    // Re-splitting a load-bearing wall on a branched scenario keeps root lineage mapping back to As-Built
    const space2 = store.createSpace({ id: 'space-resplit-diff', name: 'Resplit Diff' })
    const f2 = space2.scenario.floors[0].id
    store.upsertWalls(space2.space.id, space2.scenario.id, f2, [
      { id: 'w-lb', start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, thicknessMm: 200, core: { material: 'concrete', loadBearing: true } }
    ])
    const b2 = store.createScenario(space2.space.id, { name: 'Split Branch' })
    const s1 = store.splitWall(space2.space.id, b2.scenario.id, f2, 'w-lb', 3000)
    const s2 = store.splitWall(space2.space.id, b2.scenario.id, f2, s1.walls[1].id, 1000)
    expect(store.getScenarioDiff(space2.space.id, b2.scenario.id).loadBearingAlert).toBe(false)
    store.deleteWalls(space2.space.id, b2.scenario.id, f2, [s2.walls[0].id])
    const partialDiff = store.getScenarioDiff(space2.space.id, b2.scenario.id)
    expect(partialDiff.loadBearingAlert).toBe(true)
    expect(partialDiff.loadBearingAlerts[0].removedSpans).toEqual([{ startMm: 3000, endMm: 4000 }])
  })

  it('rejects splitWall inside a hosted opening span and leaves on-disk JSON untouched', () => {
    const { space, scenario } = store.createSpace({ id: 'space-guard', name: 'Guard' })
    const floorId = scenario.floors[0].id

    store.upsertWalls(space.id, scenario.id, floorId, [
      {
        id: 'w-1',
        start: { x: 0, y: 0 },
        end: { x: 4000, y: 0 },
        thicknessMm: 150
      }
    ])
    store.upsertOpenings(space.id, scenario.id, floorId, [
      {
        id: 'door-block',
        wallId: 'w-1',
        kind: 'door',
        offsetMm: 1000,
        widthMm: 900,
        heightMm: 2100,
        sillHeightMm: 0
      }
    ])

    const diskBefore = fs.readFileSync(scenarioFilePath(space.id, scenario.id), 'utf8')
    expect(() => store.splitWall(space.id, scenario.id, floorId, 'w-1', 1450)).toThrow(
      SpacesValidationError
    )
    const diskAfter = fs.readFileSync(scenarioFilePath(space.id, scenario.id), 'utf8')
    expect(diskAfter).toBe(diskBefore)
  })

  it('validates opening bounds when shortening a wall and clamps inward with clampOpenings: true', () => {
    const { space, scenario } = store.createSpace({ id: 'space-clamp', name: 'Clamp' })
    const floorId = scenario.floors[0].id

    store.upsertWalls(space.id, scenario.id, floorId, [
      {
        id: 'w-c',
        start: { x: 0, y: 0 },
        end: { x: 4000, y: 0 },
        thicknessMm: 150
      }
    ])
    store.upsertOpenings(space.id, scenario.id, floorId, [
      {
        id: 'door-slide',
        wallId: 'w-c',
        kind: 'door',
        offsetMm: 2500,
        widthMm: 900,
        heightMm: 2100,
        sillHeightMm: 0
      }
    ])

    expect(() =>
      store.upsertWalls(space.id, scenario.id, floorId, [
        {
          id: 'w-c',
          start: { x: 0, y: 0 },
          end: { x: 3000, y: 0 }
        }
      ])
    ).toThrow(/door-slide/)

    // With clampOpenings: true, slides inward so 2100 + 900 === 3000
    const clamped = store.upsertWalls(
      space.id,
      scenario.id,
      floorId,
      [
        {
          id: 'w-c',
          start: { x: 0, y: 0 },
          end: { x: 3000, y: 0 }
        }
      ],
      { clampOpenings: true }
    )
    expect(clamped.openings.find((o) => o.id === 'door-slide')?.offsetMm).toBe(2100)

    // Shortening narrower than the door width fails even with clampOpenings: true
    expect(() =>
      store.upsertWalls(
        space.id,
        scenario.id,
        floorId,
        [
          {
            id: 'w-c',
            start: { x: 0, y: 0 },
            end: { x: 700, y: 0 }
          }
        ],
        { clampOpenings: true }
      )
    ).toThrow(/door-slide/)

    // Lowering wall.heightMm past a hosted opening fails both without and with clampOpenings: true
    // and leaves on-disk scenario JSON untouched.
    const diskBeforeHeight = fs.readFileSync(scenarioFilePath(space.id, scenario.id), 'utf8')
    expect(() =>
      store.upsertWalls(space.id, scenario.id, floorId, [{ id: 'w-c', heightMm: 1800 }])
    ).toThrow(/door-slide/)
    expect(fs.readFileSync(scenarioFilePath(space.id, scenario.id), 'utf8')).toBe(diskBeforeHeight)

    expect(() =>
      store.upsertWalls(
        space.id,
        scenario.id,
        floorId,
        [{ id: 'w-c', heightMm: 1800 }],
        { clampOpenings: true }
      )
    ).toThrow(/door-slide/)
    expect(fs.readFileSync(scenarioFilePath(space.id, scenario.id), 'utf8')).toBe(diskBeforeHeight)
  })

  it('recomputes attached UtilityPoint coordinates when moving a wall', () => {
    const { space, scenario } = store.createSpace({ id: 'space-move', name: 'Move' })
    const floorId = scenario.floors[0].id

    store.upsertWalls(space.id, scenario.id, floorId, [
      {
        id: 'w-m',
        start: { x: 0, y: 0 },
        end: { x: 4000, y: 0 },
        thicknessMm: 200
      }
    ])
    const { utilityPoints } = store.upsertUtilities(space.id, scenario.id, floorId, {
      points: [
        {
          id: 'up-1',
          system: 'electrical',
          kind: 'outlet',
          elevationMm: 300,
          wallId: 'w-m',
          wallSide: 'right',
          wallOffsetMm: 1000
        }
      ]
    })
    // For wall +X with +Y down, right normal is (0, +1), half thickness = 100
    expect(utilityPoints[0].x).toBe(1000)
    expect(utilityPoints[0].y).toBe(100)

    const moved = store.upsertWalls(space.id, scenario.id, floorId, [
      {
        id: 'w-m',
        start: { x: 0, y: 500 },
        end: { x: 4000, y: 500 }
      }
    ])
    const upAfter = moved.utilityPoints.find((u) => u.id === 'up-1')!
    expect(upAfter.x).toBe(1000)
    expect(upAfter.y).toBe(600)

    // Updating a wall-mounted UtilityPoint by (x, y) without wallOffsetMm re-projects onto the wall
    const dragged = store.upsertUtilities(space.id, scenario.id, floorId, {
      points: [{ id: 'up-1', x: 2400, y: 650 }]
    })
    expect(dragged.utilityPoints[0].wallId).toBe('w-m')
    expect(dragged.utilityPoints[0].wallOffsetMm).toBe(2400)
    expect(dragged.utilityPoints[0].x).toBe(2400)
    expect(dragged.utilityPoints[0].y).toBe(600)
  })

  it('cascade-deletes hosted openings and detaches wall-mounted utility points on deleteWalls', () => {
    const { space, scenario } = store.createSpace({ id: 'space-del', name: 'Delete' })
    const floorId = scenario.floors[0].id

    store.upsertWalls(space.id, scenario.id, floorId, [
      {
        id: 'w-d',
        start: { x: 0, y: 0 },
        end: { x: 4000, y: 0 },
        thicknessMm: 200
      }
    ])
    store.upsertOpenings(space.id, scenario.id, floorId, [
      {
        id: 'op-d',
        wallId: 'w-d',
        kind: 'door',
        offsetMm: 500,
        widthMm: 900,
        heightMm: 2100,
        sillHeightMm: 0
      }
    ])
    store.upsertUtilities(space.id, scenario.id, floorId, {
      points: [
        {
          id: 'up-d',
          system: 'electrical',
          kind: 'switch',
          elevationMm: 1100,
          wallId: 'w-d',
          wallSide: 'left',
          wallOffsetMm: 350
        }
      ]
    })

    const res = store.deleteWalls(space.id, scenario.id, floorId, ['w-d'])
    expect(res).toEqual({
      deletedWallIds: ['w-d'],
      deletedOpeningIds: ['op-d'],
      detachedUtilityPointIds: ['up-d']
    })

    const after = store.getSpace(space.id, scenario.id).scenario.floors[0]
    expect(after.walls).toEqual([])
    expect(after.openings).toEqual([])
    expect(after.utilityPoints).toHaveLength(1)
    expect(after.utilityPoints[0].wallId).toBeUndefined()
    expect(after.utilityPoints[0].wallSide).toBeUndefined()
    expect(after.utilityPoints[0].wallOffsetMm).toBeUndefined()
    expect(after.utilityPoints[0].x).toBe(350)
    expect(after.utilityPoints[0].y).toBe(-100)
    expect(after.utilityPoints[0].elevationMm).toBe(1100)
  })
})

describe('SpacesStore lock, archive, promotion, and diff guards', () => {
  it('blocks all mutations on a locked scenario while allowing reads, diff, and branching', () => {
    const { space, scenario } = store.createSpace({ id: 'space-lock', name: 'Lock Test' })
    const floorId = scenario.floors[0].id
    makeRoomBox(space.id, scenario.id, floorId)

    const lockedSummary = store.setScenarioLock(space.id, scenario.id, true)
    expect(lockedSummary.isLocked).toBe(true)

    expect(() =>
      store.upsertWalls(space.id, scenario.id, floorId, [
        { id: 'w-extra', start: { x: 0, y: 2000 }, end: { x: 5000, y: 2000 } }
      ])
    ).toThrow(SpacesScenarioLockedError)

    expect(() => store.splitWall(space.id, scenario.id, floorId, 'w-north', 2500)).toThrow(
      SpacesScenarioLockedError
    )
    expect(() => store.deleteWalls(space.id, scenario.id, floorId, ['w-east'])).toThrow(
      SpacesScenarioLockedError
    )
    expect(() =>
      store.replaceFloor(space.id, scenario.id, store.getSpace(space.id, scenario.id).scenario.floors[0])
    ).toThrow(SpacesScenarioLockedError)
    expect(() =>
      store.upsertFurniture(space.id, scenario.id, floorId, [
        { id: 'f-1', name: 'Sofa', preset: 'sofa', x: 1500, y: 1500 }
      ])
    ).toThrow(SpacesScenarioLockedError)
    expect(() =>
      store.upsertUtilities(space.id, scenario.id, floorId, {
        points: [{ id: 'u-1', system: 'electrical', kind: 'outlet', x: 500, y: 500, elevationMm: 300 }]
      })
    ).toThrow(SpacesScenarioLockedError)

    // Reads, diff, and branching still succeed
    expect(store.getSpace(space.id, scenario.id).scenario.floors[0].walls).toHaveLength(4)
    expect(store.getScenarioDiff(space.id, scenario.id).counts.unchanged).toBe(4)

    const branch = store.createScenario(space.id, { name: 'Renovation 1' })
    const branchSummary = branch.space.scenarios.find((s) => s.id === branch.scenario.id)!
    expect(branchSummary.isLocked).toBe(false)
    expect(branchSummary.isAsBuilt).toBe(false)
    expect(branch.scenario.floors[0].walls).toHaveLength(4)
  })

  it('archives old As-Built on promoteScenario and blocks unlock, mutation, and delete on archived scenarios', () => {
    const { space, scenario: asBuilt } = store.createSpace({ id: 'space-promo', name: 'Promo' })
    const floorId = asBuilt.floors[0].id
    makeRoomBox(space.id, asBuilt.id, floorId)

    const branch = store.createScenario(space.id, { name: 'Open Layout' })
    store.deleteWalls(space.id, branch.scenario.id, floorId, ['w-east'])

    const diffBefore = store.getScenarioDiff(space.id, branch.scenario.id)
    expect(diffBefore.counts.removed).toBe(1)

    const promotedSpace = store.promoteScenario(space.id, branch.scenario.id)
    expect(promotedSpace.asBuiltScenarioId).toBe(branch.scenario.id)

    const oldSummary = promotedSpace.scenarios.find((s) => s.id === asBuilt.id)!
    expect(oldSummary.isAsBuilt).toBe(false)
    expect(oldSummary.isArchived).toBe(true)
    expect(oldSummary.isLocked).toBe(true)
    expect(oldSummary.name).toMatch(/^As-Built \(archived \d{4}-\d{2}-\d{2}\)$/)

    const newSummary = promotedSpace.scenarios.find((s) => s.id === branch.scenario.id)!
    expect(newSummary.isAsBuilt).toBe(true)

    expect(() => store.setScenarioLock(space.id, asBuilt.id, false)).toThrow(SpacesArchivedError)
    expect(() =>
      store.upsertWalls(space.id, asBuilt.id, floorId, [
        { id: 'w-bad', start: { x: 0, y: 1000 }, end: { x: 1000, y: 1000 } }
      ])
    ).toThrow(SpacesArchivedError)
    expect(() => store.deleteScenario(space.id, asBuilt.id)).toThrow(SpacesArchivedError)
    expect(() => store.deleteScenario(space.id, branch.scenario.id)).toThrow(SpacesConflictError)

    // Archived snapshot remains readable and branchable
    expect(store.getSpace(space.id, asBuilt.id).scenario.floors[0].walls).toHaveLength(4)
    expect(store.createScenario(space.id, { name: 'From Archive', sourceScenarioId: asBuilt.id })).toBeDefined()
  })
})

describe('SpacesStore room auto-detect, annotations, and floor operations', () => {
  it('auto-detects enclosed rooms and preserves metadata on re-sync', () => {
    const { space, scenario } = store.createSpace({ id: 'space-rooms', name: 'Rooms' })
    const floorId = scenario.floors[0].id
    const res = store.upsertWalls(
      space.id,
      scenario.id,
      floorId,
      [
        { id: 'w-1', start: { x: 0, y: 0 }, end: { x: 5000, y: 0 }, thicknessMm: 200 },
        { id: 'w-2', start: { x: 5000, y: 0 }, end: { x: 5000, y: 4000 }, thicknessMm: 200 },
        { id: 'w-3', start: { x: 5000, y: 4000 }, end: { x: 0, y: 4000 }, thicknessMm: 200 },
        { id: 'w-4', start: { x: 0, y: 4000 }, end: { x: 0, y: 0 }, thicknessMm: 200 }
      ],
      { autoDetectRooms: true }
    )

    expect(res.rooms).toHaveLength(1)
    const roomId = res.rooms[0].id
    store.upsertRooms(space.id, scenario.id, floorId, [
      { id: roomId, name: 'Living Room', category: 'living' }
    ])

    const resynced = store.detectAndSyncRooms(space.id, scenario.id, floorId)
    expect(resynced).toHaveLength(1)
    expect(resynced[0].id).toBe(roomId)
    expect(resynced[0].name).toBe('Living Room')
    expect(resynced[0].category).toBe('living')
  })

  it('supports floor creation, prevents deleting last floor, and CRUDs annotations', () => {
    const { space, scenario } = store.createSpace({ id: 'space-fl', name: 'Floors' })
    const f1 = scenario.floors[0].id
    expect(() => store.deleteFloor(space.id, scenario.id, f1)).toThrow(SpacesConflictError)

    const f2 = store.upsertFloor(space.id, scenario.id, {
      id: 'floor-2',
      name: 'Floor 2',
      levelIndex: 1,
      ceilingHeightMm: 2600
    })
    expect(f2.elevationMm).toBe(2950)

    const anns = store.upsertAnnotations(space.id, scenario.id, f2.id, [
      { id: 'ann-1', kind: 'note', x: 100, y: 200, text: 'Check beam' }
    ])
    expect(anns).toHaveLength(1)
    expect(store.deleteAnnotations(space.id, scenario.id, f2.id, ['ann-1'])).toEqual({
      deletedAnnotationIds: ['ann-1']
    })

    expect(store.deleteFloor(space.id, scenario.id, f2.id)).toEqual({ deleted: true })
  })
})
