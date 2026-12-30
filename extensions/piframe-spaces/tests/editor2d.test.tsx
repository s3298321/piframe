// @vitest-environment jsdom

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FURNITURE_CATALOG } from '../src/shared/catalog'
import type {
  Floor,
  FurnitureItem,
  FurniturePreset,
  LayerVisibility,
  Opening,
  Room,
  ScenarioDiff,
  Wall
} from '../src/shared/types'
import { buildWallRenderData } from '../src/renderer/editor2d/wall-render'
import { renderFurniture2DSymbol } from '../src/renderer/editor2d/furniture-2d'
import { PlanCanvas2D } from '../src/renderer/editor2d/PlanCanvas2D'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeWall(
  id: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  thicknessMm = 200,
  loadBearing = true
): Wall {
  return {
    id,
    start: { x: x1, y: y1 },
    end: { x: x2, y: y2 },
    thicknessMm,
    core: {
      material: loadBearing ? 'concrete' : 'drywall',
      loadBearing
    },
    leftFinish: { material: 'paint', color: '#e8e5de' },
    rightFinish: { material: 'plaster', color: '#cfd4d6' }
  }
}

function makeRoomFloor(): Floor {
  const walls: Wall[] = [
    makeWall('w-top', 0, 0, 4000, 0, 200, true),
    makeWall('w-right', 4000, 0, 4000, 3000, 200, true),
    makeWall('w-bottom', 4000, 3000, 0, 3000, 200, false),
    makeWall('w-left', 0, 3000, 0, 0, 200, true)
  ]
  const openings: Opening[] = [
    {
      id: 'op-door',
      wallId: 'w-bottom',
      kind: 'door',
      offsetMm: 1000,
      widthMm: 900,
      heightMm: 2100,
      sillHeightMm: 0,
      swingSide: 'right',
      hingeEnd: 'start'
    },
    {
      id: 'op-win',
      wallId: 'w-top',
      kind: 'window',
      offsetMm: 1200,
      widthMm: 1400,
      heightMm: 1400,
      sillHeightMm: 900
    }
  ]
  const rooms: Room[] = [
    {
      id: 'r-main',
      name: 'Living Room',
      category: 'living',
      polygon: [
        { x: 100, y: 100 },
        { x: 3900, y: 100 },
        { x: 3900, y: 2900 },
        { x: 100, y: 2900 }
      ],
      floorFinish: { material: 'hardwood', color: '#b58d63' },
      ceilingFinish: { material: 'paint', color: '#f2f0eb' }
    }
  ]
  const furniture: FurnitureItem[] = [
    {
      id: 'f-sofa',
      name: 'Sofa',
      category: 'seating',
      preset: 'sofa',
      x: 2000,
      y: 800,
      elevationMm: 0,
      rotationDeg: 0,
      widthMm: 2100,
      depthMm: 900,
      heightMm: 820,
      material: 'fabric',
      color: '#6f7a85',
      secondaryColor: '#4a5058'
    }
  ]
  return {
    id: 'floor-1',
    name: 'Ground Floor',
    levelIndex: 0,
    elevationMm: 0,
    ceilingHeightMm: 2700,
    slabThicknessMm: 200,
    walls,
    openings,
    rooms,
    utilityPoints: [
      {
        id: 'up-1',
        system: 'electrical',
        kind: 'outlet',
        x: 500,
        y: 100,
        elevationMm: 300,
        wallId: 'w-top',
        wallSide: 'right',
        wallOffsetMm: 500
      }
    ],
    utilityRuns: [
      {
        id: 'ur-1',
        system: 'electrical',
        kind: 'power-cable',
        mounting: 'in-wall',
        diameterMm: 16,
        points: [
          { x: 100, y: 100, elevationMm: 300 },
          { x: 500, y: 100, elevationMm: 300 },
          { x: 500, y: 600, elevationMm: 300 }
        ]
      }
    ],
    furniture,
    annotations: [
      {
        id: 'an-1',
        kind: 'note',
        x: 2000,
        y: 2000,
        text: 'Centerline note'
      }
    ]
  }
}

const ALL_LAYERS: LayerVisibility = {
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
  diff: true,
  annotations: true
}

function dispatchPointer(
  target: Element | Window,
  type: string,
  init: { clientX?: number; clientY?: number; button?: number; pointerId?: number; shiftKey?: boolean; altKey?: boolean } = {}
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    button: init.button ?? 0,
    shiftKey: init.shiftKey ?? false,
    altKey: init.altKey ?? false
  })
  Object.defineProperty(event, 'pointerId', { value: init.pointerId ?? 1 })
  target.dispatchEvent(event)
}

describe('wall-render', () => {
  it('computes mitered wall polygons, hatch kinds, door swing arcs, window sills, and net interior face dimensions', () => {
    const floor = makeRoomFloor()
    const rendered = buildWallRenderData(floor.walls, floor.openings, floor.rooms)

    expect(rendered).toHaveLength(4)

    const top = rendered.find((w) => w.wallId === 'w-top')!
    const bottom = rendered.find((w) => w.wallId === 'w-bottom')!

    expect(top.polygon).toHaveLength(4)
    expect(top.hatchKind).toBe('load-bearing')
    expect(bottom.hatchKind).toBe('partition')

    // Exterior length is 4200, centerline is 4000, true net interior face is 3800
    expect(top.leftEdge.lengthMm).toBeCloseTo(4200, 1)
    expect(top.rightEdge.lengthMm).toBeCloseTo(3800, 1)
    expect(top.dimensions.length).toBeGreaterThan(0)
    expect(top.dimensions[0].side).toBe('right')
    expect(top.dimensions[0].lengthMm).toBeCloseTo(3800, 1)
    expect(top.dimensions[0].lengthMm).not.toBeCloseTo(4000, 1)

    // Window sills & glass panes
    expect(top.openings).toHaveLength(1)
    expect(top.openings[0].kind).toBe('window')
    expect(top.openings[0].sillLines.length).toBeGreaterThanOrEqual(2)
    expect(top.openings[0].glassLines.length).toBeGreaterThanOrEqual(1)

    // Solid core segments split around opening cutout
    expect(top.coreSegments.length).toBe(2)

    // Door leaf + 90-degree swing arc + theme-aware default frameColor
    expect(bottom.openings).toHaveLength(1)
    expect(bottom.openings[0].kind).toBe('door')
    expect(bottom.openings[0].frameColor).toBe('var(--fg)')
    expect(bottom.openings[0].doorLeaves).toHaveLength(1)
    expect(bottom.openings[0].swingArcs).toHaveLength(1)
    expect(bottom.openings[0].swingArcs[0]).toContain('A 900 900')
  })

  it('preserves explicit opening frameColor overrides while defaulting omitted colors to var(--fg)', () => {
    const wall = makeWall('w1', 0, 0, 4000, 0, 150, false)
    const [data] = buildWallRenderData([wall], [
      { id: 'op-default', wallId: 'w1', kind: 'window', offsetMm: 300, widthMm: 800, heightMm: 1000, sillHeightMm: 900 },
      { id: 'op-custom', wallId: 'w1', kind: 'door', offsetMm: 2000, widthMm: 900, heightMm: 2100, sillHeightMm: 0, frameColor: '#123456' }
    ])
    expect(data.openings.find((o) => o.openingId === 'op-default')?.frameColor).toBe('var(--fg)')
    expect(data.openings.find((o) => o.openingId === 'op-custom')?.frameColor).toBe('#123456')
  })

  it('supports double-door, sliding-door, and pocket-door descriptors', () => {
    const wall = makeWall('w1', 0, 0, 6000, 0, 150, false)
    const openings: Opening[] = [
      { id: 'dd', wallId: 'w1', kind: 'double-door', offsetMm: 200, widthMm: 1400, heightMm: 2100, sillHeightMm: 0, swingSide: 'left' },
      { id: 'sd', wallId: 'w1', kind: 'sliding-door', offsetMm: 2000, widthMm: 1600, heightMm: 2100, sillHeightMm: 0 },
      { id: 'pd', wallId: 'w1', kind: 'pocket-door', offsetMm: 4200, widthMm: 900, heightMm: 2100, sillHeightMm: 0, hingeEnd: 'start' }
    ]
    const [data] = buildWallRenderData([wall], openings)
    const dd = data.openings.find((o) => o.openingId === 'dd')!
    const sd = data.openings.find((o) => o.openingId === 'sd')!
    const pd = data.openings.find((o) => o.openingId === 'pd')!

    expect(dd.doorLeaves).toHaveLength(2)
    expect(dd.swingArcs).toHaveLength(2)
    expect(sd.tracks.length).toBeGreaterThanOrEqual(2)
    expect(pd.tracks.length).toBeGreaterThanOrEqual(2)
  })
})

describe('furniture-2d', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('renders non-empty recognizable SVG geometry for every preset in FURNITURE_CATALOG', () => {
    const presets = Object.keys(FURNITURE_CATALOG) as FurniturePreset[]
    expect(presets).toHaveLength(37)

    for (const preset of presets) {
      const spec = FURNITURE_CATALOG[preset]
      const item: FurnitureItem = {
        id: `test-${preset}`,
        name: spec.label,
        category: spec.category,
        preset,
        x: 0,
        y: 0,
        elevationMm: spec.defaultElevationMm,
        rotationDeg: 0,
        widthMm: spec.defaultWidthMm,
        depthMm: spec.defaultDepthMm,
        heightMm: spec.defaultHeightMm,
        material: spec.defaultMaterial,
        color: spec.defaultColor,
        secondaryColor: spec.defaultSecondaryColor
      }

      act(() => {
        root.render(<svg>{renderFurniture2DSymbol(item)}</svg>)
      })

      const primitives = container.querySelectorAll('rect, path, circle, ellipse, line, polygon, polyline')
      expect(primitives.length, `preset "${preset}" should render SVG primitives`).toBeGreaterThanOrEqual(2)
    }
  })
})

describe('PlanCanvas2D', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('renders walls, door swing arc, utility run polyline, furniture symbol, and red-dashed demolished diff overlay', () => {
    const floor = makeRoomFloor()
    const demolishedWall = makeWall('w-demo', 2000, 0, 2000, 3000, 120, false)
    const asBuiltFloor: Floor = {
      ...floor,
      walls: [...floor.walls, demolishedWall]
    }
    const diff: ScenarioDiff = {
      spaceId: 's1',
      asBuiltScenarioId: 'ab',
      scenarioId: 'sc2',
      loadBearingAlert: false,
      loadBearingAlerts: [],
      floors: [
        {
          floorId: floor.id,
          floorName: floor.name,
          status: 'modified',
          loadBearingAlert: false,
          items: [
            {
              entityKind: 'wall',
              id: 'w-demo',
              floorId: floor.id,
              status: 'removed',
              summary: 'Removed partition wall',
              loadBearing: false,
              asBuiltWallId: 'w-demo',
              removedSpans: [{ startMm: 0, endMm: 3000 }]
            },
            {
              entityKind: 'furniture',
              id: 'f-sofa',
              floorId: floor.id,
              status: 'added',
              summary: 'Added Sofa'
            }
          ]
        }
      ],
      counts: { added: 1, removed: 1, modified: 0, unchanged: 0 }
    }

    const onSelect = vi.fn()
    const onCommitFloor = vi.fn()

    act(() => {
      root.render(
        <PlanCanvas2D
          floor={floor}
          displayUnit="cm"
          activeTool="select"
          layers={ALL_LAYERS}
          selection={null}
          hoveredWallFace={null}
          diff={diff}
          asBuiltFloor={asBuiltFloor}
          isReadOnly={false}
          traceAssetUrl={null}
          calibrationMode={false}
          onSelect={onSelect}
          onCommitFloor={onCommitFloor}
          onRequestSplitWall={vi.fn()}
          onCompleteCalibration={vi.fn()}
          onClearTool={vi.fn()}
        />
      )
    })

    const wallGroups = container.querySelectorAll('[data-wall-id]')
    expect(wallGroups.length).toBe(4)

    const doorArc = container.querySelector('[data-opening-arc="op-door"]')
    expect(doorArc).not.toBeNull()

    const utilityRunPolyline = container.querySelector('[data-utility-run-id="ur-1"] polyline')
    expect(utilityRunPolyline).not.toBeNull()

    const sofaNode = container.querySelector('[data-furniture-id="f-sofa"]')
    expect(sofaNode).not.toBeNull()

    const demolishedOverlay = container.querySelector('[data-diff-status="removed"][data-diff-id="w-demo"]')
    expect(demolishedOverlay).not.toBeNull()
    const dashedPoly = demolishedOverlay!.querySelector('polygon, line, path')
    expect(dashedPoly?.getAttribute('stroke-dasharray')).toBeTruthy()

    const addedOverlay = container.querySelector('[data-diff-status="added"][data-diff-id="f-sofa"]')
    expect(addedOverlay).not.toBeNull()

    // Clicking a wall calls onSelect({ kind: 'wall', id })
    const topWall = container.querySelector('[data-wall-id="w-top"]')!
    act(() => {
      dispatchPointer(topWall, 'pointerdown', { clientX: 200, clientY: 50, button: 0 })
      dispatchPointer(window, 'pointerup', { clientX: 200, clientY: 50, button: 0 })
    })
    expect(onSelect).toHaveBeenCalledWith({ kind: 'wall', id: 'w-top' })
  })

  it('strictly disables draw/drag/edit mutations when isReadOnly is true', () => {
    const floor = makeRoomFloor()
    const onCommitFloor = vi.fn()
    const onSelect = vi.fn()

    act(() => {
      root.render(
        <PlanCanvas2D
          floor={floor}
          displayUnit="mm"
          activeTool="wall"
          layers={ALL_LAYERS}
          selection={{ kind: 'furniture', id: 'f-sofa' }}
          hoveredWallFace={null}
          diff={null}
          isReadOnly={true}
          traceAssetUrl={null}
          calibrationMode={false}
          onSelect={onSelect}
          onCommitFloor={onCommitFloor}
          onRequestSplitWall={vi.fn()}
          onCompleteCalibration={vi.fn()}
          onClearTool={vi.fn()}
        />
      )
    })

    const svg = container.querySelector('svg[data-plan-canvas]')!
    // Try drawing a wall
    act(() => {
      dispatchPointer(svg, 'pointerdown', { clientX: 120, clientY: 120 })
      dispatchPointer(window, 'pointermove', { clientX: 300, clientY: 120 })
      dispatchPointer(window, 'pointerup', { clientX: 300, clientY: 120 })
      dispatchPointer(svg, 'pointerdown', { clientX: 300, clientY: 120 })
      dispatchPointer(window, 'pointerup', { clientX: 300, clientY: 120 })
    })
    expect(onCommitFloor).not.toHaveBeenCalled()

    // Try dragging furniture in select mode while read-only
    act(() => {
      root.render(
        <PlanCanvas2D
          floor={floor}
          displayUnit="mm"
          activeTool="select"
          layers={ALL_LAYERS}
          selection={{ kind: 'furniture', id: 'f-sofa' }}
          hoveredWallFace={null}
          diff={null}
          isReadOnly={true}
          traceAssetUrl={null}
          calibrationMode={false}
          onSelect={onSelect}
          onCommitFloor={onCommitFloor}
          onRequestSplitWall={vi.fn()}
          onCompleteCalibration={vi.fn()}
          onClearTool={vi.fn()}
        />
      )
    })

    const sofa = container.querySelector('[data-furniture-id="f-sofa"]')!
    act(() => {
      dispatchPointer(sofa, 'pointerdown', { clientX: 200, clientY: 200 })
      dispatchPointer(window, 'pointermove', { clientX: 260, clientY: 240 })
      dispatchPointer(window, 'pointerup', { clientX: 260, clientY: 240 })
    })
    expect(onCommitFloor).not.toHaveBeenCalled()

    // Measure tool still works without mutating floor
    act(() => {
      root.render(
        <PlanCanvas2D
          floor={floor}
          displayUnit="mm"
          activeTool="measure"
          layers={ALL_LAYERS}
          selection={null}
          hoveredWallFace={null}
          diff={null}
          isReadOnly={true}
          traceAssetUrl={null}
          calibrationMode={false}
          onSelect={onSelect}
          onCommitFloor={onCommitFloor}
          onRequestSplitWall={vi.fn()}
          onCompleteCalibration={vi.fn()}
          onClearTool={vi.fn()}
        />
      )
    })
    const svgMeasure = container.querySelector('svg[data-plan-canvas]')!
    act(() => {
      dispatchPointer(svgMeasure, 'pointerdown', { clientX: 100, clientY: 100 })
      dispatchPointer(window, 'pointermove', { clientX: 250, clientY: 100 })
      dispatchPointer(svgMeasure, 'pointerdown', { clientX: 250, clientY: 100 })
    })
    expect(container.querySelector('[data-measure-overlay]')).not.toBeNull()
    expect(onCommitFloor).not.toHaveBeenCalled()
  })

  it('captures two-point trace calibration distance and invokes onCompleteCalibration', () => {
    const floor = makeRoomFloor()
    const onCompleteCalibration = vi.fn()

    act(() => {
      root.render(
        <PlanCanvas2D
          floor={floor}
          displayUnit="cm"
          activeTool="trace"
          layers={ALL_LAYERS}
          selection={null}
          hoveredWallFace={null}
          diff={null}
          isReadOnly={false}
          traceAssetUrl="data:image/png;base64,iVBORw0KGgo="
          calibrationMode={true}
          onSelect={vi.fn()}
          onCommitFloor={vi.fn()}
          onRequestSplitWall={vi.fn()}
          onCompleteCalibration={onCompleteCalibration}
          onClearTool={vi.fn()}
        />
      )
    })

    const svg = container.querySelector('svg[data-plan-canvas]')!
    act(() => {
      dispatchPointer(svg, 'pointerdown', { clientX: 100, clientY: 150 })
      dispatchPointer(svg, 'pointerdown', { clientX: 200, clientY: 150 })
    })

    expect(onCompleteCalibration).toHaveBeenCalledTimes(1)
    const [pixelDistance, p1, p2] = onCompleteCalibration.mock.calls[0]
    expect(pixelDistance).toBeCloseTo(100, 1)
    expect(p1).toEqual({ x: 100, y: 150 })
    expect(p2).toEqual({ x: 200, y: 150 })
  })

  it('bails out of global keydown listeners when mounted inside an [inert] container', () => {
    const floor = makeRoomFloor()
    const onCommitFloor = vi.fn()
    const onClearTool = vi.fn()

    const parkedWrapper = document.createElement('div')
    parkedWrapper.setAttribute('inert', '')
    document.body.appendChild(parkedWrapper)
    const parkedRoot = createRoot(parkedWrapper)

    try {
      act(() => {
        parkedRoot.render(
          <PlanCanvas2D
            floor={floor}
            displayUnit="cm"
            activeTool="select"
            layers={ALL_LAYERS}
            selection={{ kind: 'furniture', id: 'f-sofa' }}
            hoveredWallFace={null}
            diff={null}
            isReadOnly={false}
            traceAssetUrl={null}
            calibrationMode={false}
            onSelect={vi.fn()}
            onCommitFloor={onCommitFloor}
            onRequestSplitWall={vi.fn()}
            onCompleteCalibration={vi.fn()}
            onClearTool={onClearTool}
          />
        )
      })

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })

      expect(onCommitFloor).not.toHaveBeenCalled()
      expect(onClearTool).not.toHaveBeenCalled()
    } finally {
      act(() => parkedRoot.unmount())
      parkedWrapper.remove()
    }
  })

  it('computes natural image pixel distance during calibration when traceUnderlay is present', () => {
    const floor: Floor = {
      ...makeRoomFloor(),
      traceUnderlay: {
        assetPath: 'assets/plan.png',
        filename: 'plan.png',
        naturalWidthPx: 1000,
        naturalHeightPx: 800,
        originXMm: 0,
        originYMm: 0,
        scaleMmPerPx: 5,
        rotationDeg: 0,
        opacity: 0.6,
        visible: true,
        locked: false
      }
    }
    const onCompleteCalibration = vi.fn()

    act(() => {
      root.render(
        <PlanCanvas2D
          floor={floor}
          displayUnit="cm"
          activeTool="trace"
          layers={ALL_LAYERS}
          selection={null}
          hoveredWallFace={null}
          diff={null}
          isReadOnly={false}
          traceAssetUrl="data:image/png;base64,iVBORw0KGgo="
          calibrationMode={true}
          onSelect={vi.fn()}
          onCommitFloor={vi.fn()}
          onRequestSplitWall={vi.fn()}
          onCompleteCalibration={onCompleteCalibration}
          onClearTool={vi.fn()}
        />
      )
    })

    const svg = container.querySelector('svg[data-plan-canvas]')!
    // Click 100 screen px apart; distance should equal worldDist / scaleMmPerPx
    act(() => {
      dispatchPointer(svg, 'pointerdown', { clientX: 100, clientY: 150 })
    })
    expect(container.querySelector('[data-calibration-overlay]')).not.toBeNull()
    act(() => {
      dispatchPointer(svg, 'pointerdown', { clientX: 200, clientY: 150 })
    })

    expect(onCompleteCalibration).toHaveBeenCalledTimes(1)
    const [pixelDistance, p1, p2] = onCompleteCalibration.mock.calls[0]
    expect(pixelDistance).toBeGreaterThan(0)
    expect(Math.hypot(p2.x - p1.x, p2.y - p1.y)).toBeCloseTo(pixelDistance, 1)
  })

  it('commits furniture drag once on pointerup and shows live clearance callouts when selected', () => {
    const floor = makeRoomFloor()
    const onCommitFloor = vi.fn()

    act(() => {
      root.render(
        <PlanCanvas2D
          floor={floor}
          displayUnit="cm"
          activeTool="select"
          layers={ALL_LAYERS}
          selection={{ kind: 'furniture', id: 'f-sofa' }}
          hoveredWallFace={null}
          diff={null}
          isReadOnly={false}
          traceAssetUrl={null}
          calibrationMode={false}
          onSelect={vi.fn()}
          onCommitFloor={onCommitFloor}
          onRequestSplitWall={vi.fn()}
          onCompleteCalibration={vi.fn()}
          onClearTool={vi.fn()}
        />
      )
    })

    expect(container.querySelector('[data-clearance-callouts]')).not.toBeNull()

    const sofa = container.querySelector('[data-furniture-id="f-sofa"]')!
    act(() => {
      dispatchPointer(sofa, 'pointerdown', { clientX: 200, clientY: 200 })
      dispatchPointer(window, 'pointermove', { clientX: 260, clientY: 230 })
      dispatchPointer(window, 'pointermove', { clientX: 300, clientY: 260 })
    })
    // Still dragging — must NOT commit during pointermove
    expect(onCommitFloor).not.toHaveBeenCalled()

    act(() => {
      dispatchPointer(window, 'pointerup', { clientX: 300, clientY: 260 })
    })
    expect(onCommitFloor).toHaveBeenCalledTimes(1)
    const nextFloor = onCommitFloor.mock.calls[0][0] as Floor
    const movedSofa = nextFloor.furniture.find((f) => f.id === 'f-sofa')!
    expect(movedSofa.x).not.toBe(floor.furniture[0].x)
    expect(movedSofa.y).not.toBe(floor.furniture[0].y)
  })

  it('syncs coincident wall endpoints and room vertices within 2 mm when dragging a wall handle', () => {
    const floor = makeRoomFloor()
    // Place a room vertex coincident with w-top start (0, 0) to verify sync within 2 mm
    const syncedFloor: Floor = {
      ...floor,
      rooms: [
        {
          ...floor.rooms[0],
          polygon: [
            { x: 1, y: 0 },
            { x: 3900, y: 100 },
            { x: 3900, y: 2900 },
            { x: 100, y: 2900 }
          ]
        }
      ]
    }
    const onCommitFloor = vi.fn()

    act(() => {
      root.render(
        <PlanCanvas2D
          floor={syncedFloor}
          displayUnit="mm"
          activeTool="select"
          layers={ALL_LAYERS}
          selection={{ kind: 'wall', id: 'w-top' }}
          hoveredWallFace={null}
          diff={null}
          isReadOnly={false}
          traceAssetUrl={null}
          calibrationMode={false}
          onSelect={vi.fn()}
          onCommitFloor={onCommitFloor}
          onRequestSplitWall={vi.fn()}
          onCompleteCalibration={vi.fn()}
          onClearTool={vi.fn()}
        />
      )
    })

    const handle = container.querySelector('[data-wall-handle="w-top-start"]')!
    act(() => {
      dispatchPointer(handle, 'pointerdown', { clientX: 100, clientY: 100 })
      dispatchPointer(window, 'pointermove', { clientX: 180, clientY: 140 })
      dispatchPointer(window, 'pointerup', { clientX: 180, clientY: 140 })
    })

    expect(onCommitFloor).toHaveBeenCalledTimes(1)
    const nextFloor = onCommitFloor.mock.calls[0][0] as Floor
    const topWall = nextFloor.walls.find((w) => w.id === 'w-top')!
    const leftWall = nextFloor.walls.find((w) => w.id === 'w-left')!
    expect(topWall.start).not.toEqual({ x: 0, y: 0 })
    expect(leftWall.end).toEqual(topWall.start)
    expect(nextFloor.rooms[0].polygon[0]).toEqual(topWall.start)
  })

  it('drags a wall endpoint incrementally across multiple frames without snapping back to neighbors or previous frame', () => {
    const floor = makeRoomFloor()
    const onCommitFloor = vi.fn()

    act(() => {
      root.render(
        <PlanCanvas2D
          floor={floor}
          displayUnit="mm"
          activeTool="select"
          layers={{ ...ALL_LAYERS, grid: false }}
          selection={{ kind: 'wall', id: 'w-top' }}
          hoveredWallFace={null}
          diff={null}
          isReadOnly={false}
          traceAssetUrl={null}
          calibrationMode={false}
          onSelect={vi.fn()}
          onCommitFloor={onCommitFloor}
          onRequestSplitWall={vi.fn()}
          onCompleteCalibration={vi.fn()}
          onClearTool={vi.fn()}
        />
      )
    })

    const svg = container.querySelector('svg[data-plan-canvas]')!
    const rootGroup = svg.querySelector('g[transform]')!
    const match = /translate\(([-\d.]+)\s+([-\d.]+)\)\s*scale\(([-\d.]+)\)/.exec(
      rootGroup.getAttribute('transform') ?? ''
    )!
    const tx = Number(match[1])
    const ty = Number(match[2])
    const scale = Number(match[3])
    const toScreen = (x: number, y: number) => ({ x: x * scale + tx, y: y * scale + ty })

    const startScreen = toScreen(0, 0)
    const handle = container.querySelector('[data-wall-handle="w-top-start"]')!

    // +8 px (~58 mm) steps stay inside endpointRadius (~86 mm) and wallRadius (~72 mm)
    // with snapping actively engaged (altKey: false, grid disabled)
    act(() => {
      dispatchPointer(handle, 'pointerdown', { clientX: startScreen.x, clientY: startScreen.y })
      dispatchPointer(window, 'pointermove', {
        clientX: startScreen.x + 8,
        clientY: startScreen.y,
        altKey: false
      })
    })
    const frame1X = Number(container.querySelector('[data-wall-handle="w-top-start"]')!.getAttribute('cx'))
    expect(frame1X).toBeGreaterThan(40)

    act(() => {
      dispatchPointer(window, 'pointermove', {
        clientX: startScreen.x + 16,
        clientY: startScreen.y,
        altKey: false
      })
    })
    const frame2X = Number(container.querySelector('[data-wall-handle="w-top-start"]')!.getAttribute('cx'))
    expect(frame2X).toBeGreaterThan(frame1X + 40)

    act(() => {
      dispatchPointer(window, 'pointerup', {
        clientX: startScreen.x + 16,
        clientY: startScreen.y,
        altKey: false
      })
    })

    expect(onCommitFloor).toHaveBeenCalledTimes(1)
    const nextFloor = onCommitFloor.mock.calls[0][0] as Floor
    expect(nextFloor.walls.find((w) => w.id === 'w-top')!.start.x).toBeCloseTo(frame2X, 0)
    expect(nextFloor.walls.find((w) => w.id === 'w-left')!.end.x).toBeCloseTo(frame2X, 0)
  })

  it('defers start-point T-junction splits until commit and calls onCommitFloor before onRequestSplitWall', () => {
    const floor: Floor = {
      ...makeRoomFloor(),
      walls: [makeWall('w-main', 0, 0, 4000, 0, 200, true)],
      openings: [],
      rooms: [],
      utilityPoints: [],
      utilityRuns: [],
      furniture: [],
      annotations: []
    }
    const callOrder: string[] = []
    const onCommitFloor = vi.fn(() => callOrder.push('commit'))
    const onRequestSplitWall = vi.fn(() => callOrder.push('split'))

    act(() => {
      root.render(
        <PlanCanvas2D
          floor={floor}
          displayUnit="mm"
          activeTool="wall"
          layers={ALL_LAYERS}
          selection={null}
          hoveredWallFace={null}
          diff={null}
          isReadOnly={false}
          traceAssetUrl={null}
          calibrationMode={false}
          onSelect={vi.fn()}
          onCommitFloor={onCommitFloor}
          onRequestSplitWall={onRequestSplitWall}
          onCompleteCalibration={vi.fn()}
          onClearTool={vi.fn()}
        />
      )
    })

    const svg = container.querySelector('svg[data-plan-canvas]')!
    const rootGroup = svg.querySelector('g[transform]')!
    const match = /translate\(([-\d.]+)\s+([-\d.]+)\)\s*scale\(([-\d.]+)\)/.exec(
      rootGroup.getAttribute('transform') ?? ''
    )!
    const tx = Number(match[1])
    const ty = Number(match[2])
    const scale = Number(match[3])
    const toScreen = (x: number, y: number) => ({ x: x * scale + tx, y: y * scale + ty })

    const midWall = toScreen(2000, 0)
    const outside = toScreen(2000, 1500)

    // Starting on an existing wall and hitting Escape must NOT trigger a split
    act(() => {
      dispatchPointer(svg, 'pointerdown', { clientX: midWall.x, clientY: midWall.y })
    })
    expect(onRequestSplitWall).not.toHaveBeenCalled()
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onRequestSplitWall).not.toHaveBeenCalled()
    expect(onCommitFloor).not.toHaveBeenCalled()

    // Committing a T-junction wall calls onCommitFloor FIRST, then onRequestSplitWall
    act(() => {
      dispatchPointer(svg, 'pointerdown', { clientX: midWall.x, clientY: midWall.y })
    })
    act(() => {
      dispatchPointer(svg, 'pointerdown', { clientX: outside.x, clientY: outside.y })
    })
    expect(callOrder).toEqual(['commit', 'split'])
    expect(onRequestSplitWall).toHaveBeenCalledWith('w-main', { x: 2000, y: 0 })
  })

  it('deduplicates trailing vertices when double-clicking to finish utility-run and manual room chains', () => {
    const emptyFloor: Floor = {
      ...makeRoomFloor(),
      walls: [],
      openings: [],
      rooms: [],
      utilityPoints: [],
      utilityRuns: [],
      furniture: [],
      annotations: []
    }
    const onCommitFloor = vi.fn()

    act(() => {
      root.render(
        <PlanCanvas2D
          floor={emptyFloor}
          displayUnit="mm"
          activeTool="utility-run"
          layers={ALL_LAYERS}
          selection={null}
          hoveredWallFace={null}
          diff={null}
          isReadOnly={false}
          traceAssetUrl={null}
          calibrationMode={false}
          onSelect={vi.fn()}
          onCommitFloor={onCommitFloor}
          onRequestSplitWall={vi.fn()}
          onCompleteCalibration={vi.fn()}
          onClearTool={vi.fn()}
        />
      )
    })

    const svgRun = container.querySelector('svg[data-plan-canvas]')!
    act(() => {
      dispatchPointer(svgRun, 'pointerdown', { clientX: 100, clientY: 100 })
    })
    act(() => {
      dispatchPointer(svgRun, 'pointerdown', { clientX: 250, clientY: 100 })
    })
    act(() => {
      // Simulate double-click's duplicate pointerdown at the last vertex
      dispatchPointer(svgRun, 'pointerdown', { clientX: 250, clientY: 100 })
    })
    act(() => {
      svgRun.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: 250, clientY: 100 }))
    })

    expect(onCommitFloor).toHaveBeenCalledTimes(1)
    const runFloor = onCommitFloor.mock.calls[0][0] as Floor
    expect(runFloor.utilityRuns[0].points).toHaveLength(2)

    // Manual room polygon double-click
    onCommitFloor.mockClear()
    act(() => {
      root.render(
        <PlanCanvas2D
          floor={emptyFloor}
          displayUnit="mm"
          activeTool="room"
          layers={ALL_LAYERS}
          selection={null}
          hoveredWallFace={null}
          diff={null}
          isReadOnly={false}
          traceAssetUrl={null}
          calibrationMode={false}
          onSelect={vi.fn()}
          onCommitFloor={onCommitFloor}
          onRequestSplitWall={vi.fn()}
          onCompleteCalibration={vi.fn()}
          onClearTool={vi.fn()}
        />
      )
    })

    const svgRoom = container.querySelector('svg[data-plan-canvas]')!
    act(() => {
      dispatchPointer(svgRoom, 'pointerdown', { clientX: 100, clientY: 100 })
    })
    act(() => {
      dispatchPointer(svgRoom, 'pointerdown', { clientX: 300, clientY: 100 })
    })
    act(() => {
      dispatchPointer(svgRoom, 'pointerdown', { clientX: 300, clientY: 300 })
    })
    act(() => {
      dispatchPointer(svgRoom, 'pointerdown', { clientX: 300, clientY: 300 })
    })
    act(() => {
      svgRoom.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }))
    })

    expect(onCommitFloor).toHaveBeenCalledTimes(1)
    const roomFloor = onCommitFloor.mock.calls[0][0] as Floor
    expect(roomFloor.rooms[0].polygon).toHaveLength(3)
  })

  it('shows grab hand cursor while holding Space and grabbing hand while panning', () => {
    const floor = makeRoomFloor()
    act(() => {
      root.render(
        <PlanCanvas2D
          floor={floor}
          displayUnit="cm"
          activeTool="select"
          layers={ALL_LAYERS}
          selection={null}
          hoveredWallFace={null}
          diff={null}
          isReadOnly={false}
          traceAssetUrl={null}
          calibrationMode={false}
          onSelect={vi.fn()}
          onCommitFloor={vi.fn()}
          onRequestSplitWall={vi.fn()}
          onCompleteCalibration={vi.fn()}
          onClearTool={vi.fn()}
        />
      )
    })

    const svg = container.querySelector('svg[data-plan-canvas]') as SVGSVGElement
    const worldGroup = svg.querySelector('g[transform]') as SVGGElement
    expect(svg.style.cursor).toBe('default')
    expect(worldGroup.getAttribute('pointer-events')).toBeNull()

    // Holding Space switches cursor to open grab hand and disables child pointer interception
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true, cancelable: true }))
    })
    expect(svg.style.cursor).toBe('grab')
    expect(worldGroup.getAttribute('pointer-events')).toBe('none')

    // Dragging while Space is held switches to closed grabbing hand
    act(() => {
      dispatchPointer(svg, 'pointerdown', { clientX: 200, clientY: 200, button: 0 })
    })
    expect(svg.style.cursor).toBe('grabbing')

    // Releasing pointer returns to grab while Space is still held
    act(() => {
      dispatchPointer(window, 'pointerup', { clientX: 260, clientY: 240, button: 0 })
    })
    expect(svg.style.cursor).toBe('grab')

    // Releasing Space restores default tool cursor
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', key: ' ', bubbles: true }))
    })
    expect(svg.style.cursor).toBe('default')
    expect(worldGroup.getAttribute('pointer-events')).toBeNull()

    // Window blur clears stuck Space/pan state
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true, cancelable: true }))
    })
    expect(svg.style.cursor).toBe('grab')
    act(() => {
      window.dispatchEvent(new Event('blur'))
    })
    expect(svg.style.cursor).toBe('default')
  })
})
