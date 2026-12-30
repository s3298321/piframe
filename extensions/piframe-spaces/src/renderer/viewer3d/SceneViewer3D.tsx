/**
 * Interactive Three.js 3D viewer for `piframe-spaces`.
 * Supports Orbit / Cutaway / Walk cameras, X-Ray mode, multi-floor stacking,
 * raycast entity selection, ResizeObserver sizing, custom GLB loading, and
 * strict parked-view `[inert]` / hidden RAF pause + WASD suppression.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, PillBar, SegmentedControl, ToolbarSeparator } from '@piframe/ui/react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type {
  CameraMode3D,
  Floor,
  HoveredWallFace,
  LayerVisibility,
  ScenarioDiff,
  SelectionTarget
} from '../../shared/types'
import { loadCustomGlbNormalized } from './furniture-3d'
import { MaterialCache } from './procedural-materials'
import { buildFloorSceneGroup, disposeObject3D } from './scene-builder'

export interface SceneViewer3DProps {
  floors: Floor[]
  asBuiltFloors?: Floor[]
  activeFloorId: string
  layers: LayerVisibility
  selection: SelectionTarget
  hoveredWallFace: HoveredWallFace | null
  diff: ScenarioDiff | null
  themeAppearance: 'dark' | 'light'
  onSelect: (target: SelectionTarget) => void
  readAsset?: (assetPath: string) => Promise<ArrayBuffer>
}

const WALK_EYE_HEIGHT_M = 1.6
const WALK_SPEED_MPS = 3.2
const WALK_PITCH_LIMIT = (80 * Math.PI) / 180

function isContainerVisible(el: HTMLElement | null): boolean {
  if (!el || !el.isConnected) return false
  if (el.closest('[inert]')) return false
  if (el.closest('[aria-hidden="true"]')) return false
  if (el.offsetParent === null) {
    const pos = typeof getComputedStyle === 'function' ? getComputedStyle(el).position : ''
    if (pos !== 'fixed') return false
  }
  if (typeof getComputedStyle === 'function') {
    const style = getComputedStyle(el)
    if (style.visibility === 'hidden' || style.display === 'none') return false
  }
  return true
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName.toLowerCase()
  return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable
}

function computeContentBounds(root: THREE.Object3D): THREE.Box3 {
  const box = new THREE.Box3().setFromObject(root)
  if (box.isEmpty()) {
    box.set(new THREE.Vector3(-3, 0, -3), new THREE.Vector3(3, 2.7, 3))
  }
  return box
}

export function SceneViewer3D({
  floors,
  asBuiltFloors,
  activeFloorId,
  layers,
  selection,
  hoveredWallFace,
  diff,
  themeAppearance,
  onSelect,
  readAsset
}: SceneViewer3DProps): React.ReactElement {
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasHostRef = useRef<HTMLDivElement>(null)

  const [cameraMode, setCameraMode] = useState<CameraMode3D>('orbit')
  const [xray, setXray] = useState(false)
  const [showAllFloors, setShowAllFloors] = useState(false)
  const [webglError, setWebglError] = useState<string | null>(null)
  const [glbVersion, setGlbVersion] = useState(0)

  const onSelectRef = useRef(onSelect)
  onSelectRef.current = onSelect

  const cameraModeRef = useRef<CameraMode3D>(cameraMode)
  cameraModeRef.current = cameraMode

  const activeFloor = useMemo(
    () => floors.find((f) => f.id === activeFloorId) ?? floors[0] ?? null,
    [floors, activeFloorId]
  )
  const activeFloorElevM = (activeFloor?.elevationMm ?? 0) / 1000
  const activeFloorElevRef = useRef(activeFloorElevM)
  activeFloorElevRef.current = activeFloorElevM

  // Persistent Three.js runtime refs
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const sceneRef = useRef<THREE.Scene | null>(null)
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null)
  const controlsRef = useRef<OrbitControls | null>(null)
  const gridRef = useRef<THREE.GridHelper | null>(null)
  const contentGroupRef = useRef<THREE.Group | null>(null)
  const materialsRef = useRef<MaterialCache | null>(null)
  const glbCacheRef = useRef(new Map<string, THREE.Group>())
  const glbLoadingRef = useRef(new Set<string>())
  const keysPressedRef = useRef(new Set<string>())
  const walkStateRef = useRef({ yaw: 0, pitch: -0.05 })
  const needsRenderRef = useRef(true)
  const isVisibleRef = useRef(true)
  const rafIdRef = useRef<number | null>(null)
  const lastFrameTimeRef = useRef(0)
  const mountedRef = useRef(false)

  const resetCamera = useCallback((mode: CameraMode3D = cameraModeRef.current) => {
    const camera = cameraRef.current
    const controls = controlsRef.current
    const content = contentGroupRef.current
    if (!camera || !controls || !content) return

    content.updateMatrixWorld(true)
    const box = computeContentBounds(content)
    const center = new THREE.Vector3()
    const size = new THREE.Vector3()
    box.getCenter(center)
    box.getSize(size)
    const maxSpan = Math.max(4, size.x, size.z, size.y)

    if (mode === 'walk') {
      const eyeY = activeFloorElevRef.current + WALK_EYE_HEIGHT_M
      camera.position.set(center.x, eyeY, center.z + Math.max(1.2, size.z * 0.25))
      walkStateRef.current.yaw = 0
      walkStateRef.current.pitch = -0.04
      camera.rotation.order = 'YXZ'
      camera.rotation.set(walkStateRef.current.pitch, walkStateRef.current.yaw, 0)
      controls.enabled = false
    } else if (mode === 'cutaway') {
      camera.position.set(center.x + maxSpan * 0.52, center.y + maxSpan * 1.15, center.z + maxSpan * 0.72)
      controls.target.set(center.x, activeFloorElevRef.current + 0.5, center.z)
      controls.enabled = true
      controls.update()
    } else {
      camera.position.set(center.x + maxSpan * 0.78, center.y + maxSpan * 0.68, center.z + maxSpan * 0.85)
      controls.target.copy(center)
      controls.enabled = true
      controls.update()
    }
    needsRenderRef.current = true
  }, [])

  const hasInitializedCameraRef = useRef(false)

  // Initialize WebGL renderer, scene, lights, camera, OrbitControls, observers, and listeners
  useEffect(() => {
    const container = containerRef.current
    const host = canvasHostRef.current
    if (!container || !host) return
    mountedRef.current = true

    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
    } catch (err) {
      setWebglError(err instanceof Error ? err.message : 'WebGL is unavailable in this environment.')
      return
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFSoftShadowMap
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.05
    host.appendChild(renderer.domElement)
    rendererRef.current = renderer

    const scene = new THREE.Scene()
    sceneRef.current = scene

    const camera = new THREE.PerspectiveCamera(48, 1, 0.1, 160)
    camera.position.set(6, 5, 6)
    cameraRef.current = camera

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.dampingFactor = 0.08
    controls.maxPolarAngle = Math.PI * 0.495
    controls.minDistance = 0.5
    controls.maxDistance = 120
    controls.addEventListener('change', () => {
      needsRenderRef.current = true
    })
    controlsRef.current = controls

    const hemiLight = new THREE.HemisphereLight(0xf6f8fc, 0x454a52, 1.05)
    hemiLight.name = 'hemi-light'
    scene.add(hemiLight)

    const dirLight = new THREE.DirectionalLight(0xffffff, 1.15)
    dirLight.position.set(12, 18, 10)
    dirLight.castShadow = true
    dirLight.shadow.mapSize.set(2048, 2048)
    dirLight.shadow.camera.near = 1
    dirLight.shadow.camera.far = 60
    const shadowExtent = 16
    dirLight.shadow.camera.left = -shadowExtent
    dirLight.shadow.camera.right = shadowExtent
    dirLight.shadow.camera.top = shadowExtent
    dirLight.shadow.camera.bottom = -shadowExtent
    dirLight.shadow.bias = -0.0004
    dirLight.shadow.normalBias = 0.025
    scene.add(dirLight)

    const fillLight = new THREE.DirectionalLight(0xdce6f5, 0.4)
    fillLight.position.set(-10, 8, -8)
    scene.add(fillLight)

    const grid = new THREE.GridHelper(32, 32, 0x5f6672, 0x3f444d)
    grid.position.y = -0.205
    scene.add(grid)
    gridRef.current = grid

    const materials = new MaterialCache()
    materialsRef.current = materials

    const updateSize = () => {
      const rect = host.getBoundingClientRect()
      const width = Math.max(1, Math.floor(rect.width))
      const height = Math.max(1, Math.floor(rect.height))
      renderer.setSize(width, height, false)
      renderer.domElement.style.width = '100%'
      renderer.domElement.style.height = '100%'
      camera.aspect = width / height
      camera.updateProjectionMatrix()
      needsRenderRef.current = true
    }
    updateSize()

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateSize) : null
    resizeObserver?.observe(host)

    // Animation loop strictly paused when hidden or inside [inert]
    const renderFrame = (time: number) => {
      if (!isVisibleRef.current) {
        rafIdRef.current = null
        return
      }
      const dt = lastFrameTimeRef.current ? Math.min(0.1, (time - lastFrameTimeRef.current) / 1000) : 0
      lastFrameTimeRef.current = time

      if (cameraModeRef.current === 'walk') {
        const keys = keysPressedRef.current
        let forward = 0
        let strafe = 0
        if (keys.has('KeyW') || keys.has('ArrowUp')) forward += 1
        if (keys.has('KeyS') || keys.has('ArrowDown')) forward -= 1
        if (keys.has('KeyD') || keys.has('ArrowRight')) strafe += 1
        if (keys.has('KeyA') || keys.has('ArrowLeft')) strafe -= 1

        if ((forward !== 0 || strafe !== 0) && dt > 0) {
          const yaw = walkStateRef.current.yaw
          const fwdX = -Math.sin(yaw)
          const fwdZ = -Math.cos(yaw)
          const rightX = Math.cos(yaw)
          const rightZ = -Math.sin(yaw)
          const mag = Math.hypot(forward, strafe)
          const speed = WALK_SPEED_MPS * dt
          camera.position.x += ((fwdX * forward + rightX * strafe) / mag) * speed
          camera.position.z += ((fwdZ * forward + rightZ * strafe) / mag) * speed
          camera.position.y = activeFloorElevRef.current + WALK_EYE_HEIGHT_M
          needsRenderRef.current = true
        }
      } else {
        controls.update()
      }

      if (needsRenderRef.current || keysPressedRef.current.size > 0) {
        renderer.render(scene, camera)
        needsRenderRef.current = false
      }

      rafIdRef.current = requestAnimationFrame(renderFrame)
    }

    const syncVisibility = () => {
      const visible = isContainerVisible(container)
      if (visible && !isVisibleRef.current) {
        isVisibleRef.current = true
        lastFrameTimeRef.current = 0
        needsRenderRef.current = true
        if (rafIdRef.current === null) {
          rafIdRef.current = requestAnimationFrame(renderFrame)
        }
      } else if (!visible && isVisibleRef.current) {
        isVisibleRef.current = false
        keysPressedRef.current.clear()
        if (rafIdRef.current !== null) {
          cancelAnimationFrame(rafIdRef.current)
          rafIdRef.current = null
        }
      }
    }

    isVisibleRef.current = isContainerVisible(container)
    if (isVisibleRef.current) {
      rafIdRef.current = requestAnimationFrame(renderFrame)
    }

    const intersectionObserver =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(() => syncVisibility())
        : null
    intersectionObserver?.observe(container)

    const mutationObserver =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => syncVisibility())
        : null
    if (mutationObserver) {
      let node: HTMLElement | null = container
      while (node) {
        mutationObserver.observe(node, {
          attributes: true,
          attributeFilter: ['inert', 'style', 'class', 'aria-hidden']
        })
        node = node.parentElement
      }
    }

    // Raycast click selection & walk-mode drag look
    const raycaster = new THREE.Raycaster()
    const ndc = new THREE.Vector2()
    let downX = 0
    let downY = 0
    let lastX = 0
    let lastY = 0
    let isLooking = false
    let pointerDownOnCanvas = false

    const handlePointerDown = (e: PointerEvent) => {
      syncVisibility()
      if (!isVisibleRef.current) return
      downX = e.clientX
      downY = e.clientY
      lastX = e.clientX
      lastY = e.clientY
      pointerDownOnCanvas = e.button === 0
      if (cameraModeRef.current === 'walk' && e.button === 0) {
        isLooking = true
      }
    }

    const handlePointerMove = (e: PointerEvent) => {
      if (!isLooking || cameraModeRef.current !== 'walk' || !isVisibleRef.current) return
      const dx = e.clientX - lastX
      const dy = e.clientY - lastY
      lastX = e.clientX
      lastY = e.clientY
      // Grab-the-world drag-look: dragging right pans view left (+yaw), dragging up tilts view down (-pitch)
      walkStateRef.current.yaw += dx * 0.004
      walkStateRef.current.pitch = Math.max(
        -WALK_PITCH_LIMIT,
        Math.min(WALK_PITCH_LIMIT, walkStateRef.current.pitch + dy * 0.004)
      )
      camera.rotation.order = 'YXZ'
      camera.rotation.set(walkStateRef.current.pitch, walkStateRef.current.yaw, 0)
      needsRenderRef.current = true
    }

    const handleCanvasPointerUp = (e: PointerEvent) => {
      const wasDownOnCanvas = pointerDownOnCanvas
      pointerDownOnCanvas = false
      isLooking = false
      if (!isVisibleRef.current || !wasDownOnCanvas) return
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) return
      if (e.button !== 0) return

      const content = contentGroupRef.current
      if (!content) return
      const rect = renderer.domElement.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1
      ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1
      raycaster.setFromCamera(ndc, camera)
      const hits = raycaster.intersectObjects(content.children, true)
      for (const hit of hits) {
        let obj: THREE.Object3D | null = hit.object
        while (obj) {
          if (obj.userData?.entity) {
            onSelectRef.current(obj.userData.entity as SelectionTarget)
            return
          }
          obj = obj.parent
        }
      }
      onSelectRef.current(null)
    }

    const handleWindowPointerEnd = () => {
      isLooking = false
      pointerDownOnCanvas = false
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isContainerVisible(container) || cameraModeRef.current !== 'walk') return
      if (isEditableTarget(e.target)) return
      if (
        e.code === 'KeyW' ||
        e.code === 'KeyA' ||
        e.code === 'KeyS' ||
        e.code === 'KeyD' ||
        e.code === 'ArrowUp' ||
        e.code === 'ArrowDown' ||
        e.code === 'ArrowLeft' ||
        e.code === 'ArrowRight'
      ) {
        keysPressedRef.current.add(e.code)
        needsRenderRef.current = true
      }
    }

    const handleKeyUp = (e: KeyboardEvent) => {
      keysPressedRef.current.delete(e.code)
    }

    const handleWindowBlur = () => {
      keysPressedRef.current.clear()
      isLooking = false
      pointerDownOnCanvas = false
    }

    renderer.domElement.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('pointermove', handlePointerMove)
    renderer.domElement.addEventListener('pointerup', handleCanvasPointerUp)
    window.addEventListener('pointerup', handleWindowPointerEnd)
    window.addEventListener('pointercancel', handleWindowPointerEnd)
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('keyup', handleKeyUp)
    window.addEventListener('blur', handleWindowBlur)
    container.addEventListener('focus', syncVisibility, true)

    return () => {
      mountedRef.current = false
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current)
        rafIdRef.current = null
      }
      resizeObserver?.disconnect()
      intersectionObserver?.disconnect()
      mutationObserver?.disconnect()
      renderer.domElement.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('pointermove', handlePointerMove)
      renderer.domElement.removeEventListener('pointerup', handleCanvasPointerUp)
      window.removeEventListener('pointerup', handleWindowPointerEnd)
      window.removeEventListener('pointercancel', handleWindowPointerEnd)
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('keyup', handleKeyUp)
      window.removeEventListener('blur', handleWindowBlur)
      container.removeEventListener('focus', syncVisibility, true)

      controls.dispose()
      if (contentGroupRef.current) {
        scene.remove(contentGroupRef.current)
        disposeObject3D(contentGroupRef.current)
        contentGroupRef.current = null
      }
      for (const glbGroup of glbCacheRef.current.values()) {
        disposeObject3D(glbGroup, true)
      }
      glbCacheRef.current.clear()
      const currentGrid = gridRef.current
      if (currentGrid) {
        scene.remove(currentGrid)
        currentGrid.geometry.dispose()
        if (Array.isArray(currentGrid.material)) currentGrid.material.forEach((m) => m.dispose())
        else currentGrid.material.dispose()
        gridRef.current = null
      }
      materials.dispose()
      materialsRef.current = null
      renderer.dispose()
      rendererRef.current = null
      sceneRef.current = null
      cameraRef.current = null
      controlsRef.current = null
      if (renderer.domElement.parentElement === host) {
        host.removeChild(renderer.domElement)
      }
    }
  }, [])

  // Theme background & grid sync
  useEffect(() => {
    const scene = sceneRef.current
    const oldGrid = gridRef.current
    if (!scene) return
    const isDark = themeAppearance === 'dark'
    scene.background = new THREE.Color(isDark ? '#18191d' : '#eef0f4')
    if (oldGrid) {
      scene.remove(oldGrid)
      oldGrid.geometry.dispose()
      if (Array.isArray(oldGrid.material)) oldGrid.material.forEach((m) => m.dispose())
      else oldGrid.material.dispose()
    }
    const grid = new THREE.GridHelper(
      32,
      32,
      isDark ? 0x454954 : 0xb8bec8,
      isDark ? 0x2c2f37 : 0xd5dae2
    )
    const slabDepthM = Math.max(0.02, Math.min(0.25, (activeFloor?.slabThicknessMm || 200) / 1000))
    grid.position.y = activeFloorElevM - slabDepthM - 0.005
    grid.visible = layers.grid
    scene.add(grid)
    gridRef.current = grid
    needsRenderRef.current = true
  }, [themeAppearance, activeFloorElevM, activeFloor?.slabThicknessMm, layers.grid])

  // Asynchronously load any missing custom GLB assets when readAsset is provided.
  // Guarded by component-lifetime `mountedRef` so prop updates do not drop in-flight loads.
  useEffect(() => {
    if (!readAsset) return
    const visibleFloors = showAllFloors
      ? floors
      : floors.filter((f) => f.id === activeFloorId)

    for (const floor of visibleFloors) {
      for (const item of floor.furniture) {
        const assetPath = item.customModelAsset
        if (!assetPath) continue
        if (glbCacheRef.current.has(assetPath) || glbLoadingRef.current.has(assetPath)) continue
        glbLoadingRef.current.add(assetPath)
        readAsset(assetPath)
          .then((buf) => loadCustomGlbNormalized(buf, item))
          .then((group) => {
            glbLoadingRef.current.delete(assetPath)
            if (!mountedRef.current || glbCacheRef.current.has(assetPath)) {
              disposeObject3D(group, true)
              return
            }
            glbCacheRef.current.set(assetPath, group)
            setGlbVersion((v) => v + 1)
          })
          .catch(() => {
            glbLoadingRef.current.delete(assetPath)
          })
      }
    }
  }, [floors, activeFloorId, showAllFloors, readAsset])

  // Rebuild 3D floor graph on any model/view state change
  useEffect(() => {
    const scene = sceneRef.current
    const materials = materialsRef.current
    if (!scene || !materials) return

    if (contentGroupRef.current) {
      scene.remove(contentGroupRef.current)
      disposeObject3D(contentGroupRef.current)
      contentGroupRef.current = null
    }

    const nextGroup = buildFloorSceneGroup({
      floors,
      asBuiltFloors,
      activeFloorId,
      showAllFloors,
      layers,
      cameraMode,
      xray,
      diff,
      selection,
      hoveredWallFace,
      materials,
      glbCache: glbCacheRef.current
    })
    scene.add(nextGroup)
    contentGroupRef.current = nextGroup

    if (!hasInitializedCameraRef.current) {
      hasInitializedCameraRef.current = true
      resetCamera(cameraMode)
    }
    needsRenderRef.current = true
  }, [
    floors,
    asBuiltFloors,
    activeFloorId,
    showAllFloors,
    layers,
    cameraMode,
    xray,
    diff,
    selection,
    hoveredWallFace,
    glbVersion,
    resetCamera
  ])

  const handleCameraModeChange = useCallback(
    (next: CameraMode3D) => {
      setCameraMode(next)
      cameraModeRef.current = next
      keysPressedRef.current.clear()
      resetCamera(next)
    },
    [resetCamera]
  )

  return (
    <div
      ref={containerRef}
      className="spaces-3d-viewer"
      tabIndex={-1}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        outline: 'none'
      }}
    >
      <div
        ref={canvasHostRef}
        style={{
          position: 'absolute',
          inset: 0
        }}
      />

      {webglError ? (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--fg-muted)',
            fontSize: '0.85rem',
            padding: '24px',
            textAlign: 'center'
          }}
        >
          {`3D preview unavailable: ${webglError}`}
        </div>
      ) : null}

      <div
        style={{
          position: 'absolute',
          top: '12px',
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 10,
          pointerEvents: 'auto'
        }}
      >
        <PillBar ariaLabel="3D camera controls">
          <SegmentedControl<CameraMode3D>
            ariaLabel="Camera mode"
            value={cameraMode}
            onChange={handleCameraModeChange}
            options={[
              { value: 'orbit', label: 'Orbit' },
              { value: 'cutaway', label: 'Cutaway' },
              { value: 'walk', label: 'Walk' }
            ]}
          />
          <ToolbarSeparator />
          <Button
            size="sm"
            variant={xray ? 'primary' : 'ghost'}
            active={xray}
            aria-pressed={xray}
            onClick={() => setXray((prev) => !prev)}
          >
            X-Ray
          </Button>
          <Button
            size="sm"
            variant={showAllFloors ? 'primary' : 'ghost'}
            active={showAllFloors}
            aria-pressed={showAllFloors}
            onClick={() => setShowAllFloors((prev) => !prev)}
          >
            All Floors
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon="reset"
            tooltip="Reset camera"
            onClick={() => resetCamera(cameraMode)}
          >
            Reset
          </Button>
        </PillBar>
      </div>
    </div>
  )
}
