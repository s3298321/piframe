/**
 * Parametric multi-part Three.js furniture builders for all 37 FURNITURE_CATALOG
 * presets, plus custom GLB normalization via GLTFLoader.
 * Every parametric group has its Box3 centered at local (0, heightM/2, 0) with
 * bottom at y = 0 and dimensions matching (widthMm, heightMm, depthMm) in meters.
 */

import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type { FurnitureItem } from '../../shared/types'
import type { MaterialCache } from './procedural-materials'

function addBoxBottom(
  group: THREE.Group,
  w: number,
  h: number,
  d: number,
  x: number,
  yBottom: number,
  z: number,
  mat: THREE.Material
): THREE.Mesh {
  const geom = new THREE.BoxGeometry(Math.max(0.002, w), Math.max(0.002, h), Math.max(0.002, d))
  const mesh = new THREE.Mesh(geom, mat)
  mesh.position.set(x, yBottom + h * 0.5, z)
  mesh.castShadow = true
  mesh.receiveShadow = true
  group.add(mesh)
  return mesh
}

function addCylinderBottom(
  group: THREE.Group,
  rTop: number,
  rBottom: number,
  h: number,
  x: number,
  yBottom: number,
  z: number,
  mat: THREE.Material,
  radialSegments = 16,
  scaleX = 1,
  scaleZ = 1
): THREE.Mesh {
  const geom = new THREE.CylinderGeometry(
    Math.max(0.001, rTop),
    Math.max(0.001, rBottom),
    Math.max(0.002, h),
    radialSegments
  )
  const mesh = new THREE.Mesh(geom, mat)
  mesh.position.set(x, yBottom + h * 0.5, z)
  if (scaleX !== 1 || scaleZ !== 1) mesh.scale.set(scaleX, 1, scaleZ)
  mesh.castShadow = true
  mesh.receiveShadow = true
  group.add(mesh)
  return mesh
}

function addEllipsoidBox(
  group: THREE.Group,
  w: number,
  h: number,
  d: number,
  x: number,
  yBottom: number,
  z: number,
  mat: THREE.Material,
  segments = 14
): THREE.Mesh {
  const geom = new THREE.SphereGeometry(0.5, segments, Math.max(8, Math.floor(segments * 0.75)))
  const mesh = new THREE.Mesh(geom, mat)
  mesh.scale.set(Math.max(0.002, w), Math.max(0.002, h), Math.max(0.002, d))
  mesh.position.set(x, yBottom + h * 0.5, z)
  mesh.castShadow = true
  mesh.receiveShadow = true
  group.add(mesh)
  return mesh
}

function buildFourLegs(
  group: THREE.Group,
  w: number,
  d: number,
  legH: number,
  legThick: number,
  mat: THREE.Material,
  inset = 0
): void {
  const lw = Math.min(legThick, w * 0.22)
  const ld = Math.min(legThick, d * 0.22)
  const ox = Math.max(0, w * 0.5 - inset - lw * 0.5)
  const oz = Math.max(0, d * 0.5 - inset - ld * 0.5)
  addBoxBottom(group, lw, legH, ld, -ox, 0, -oz, mat)
  addBoxBottom(group, lw, legH, ld, ox, 0, -oz, mat)
  addBoxBottom(group, lw, legH, ld, -ox, 0, oz, mat)
  addBoxBottom(group, lw, legH, ld, ox, 0, oz, mat)
}

function buildBed(
  group: THREE.Group,
  w: number,
  h: number,
  d: number,
  primaryMat: THREE.Material,
  secondaryMat: THREE.Material,
  pillowMat: THREE.Material,
  duvetMat: THREE.Material,
  pillowCount: number
): void {
  const legH = h * 0.14
  const frameH = h * 0.18
  const headD = Math.min(d * 0.06, 0.09)
  const mattressY = legH + frameH
  const mattressH = h * 0.24
  const footGap = d * 0.02

  buildFourLegs(group, w, d, legH, 0.06, secondaryMat, 0.01)
  // Headboard at back (-Z) reaching exact top h (no overlap with frame)
  addBoxBottom(group, w, h - legH, headD, 0, legH, -d * 0.5 + headD * 0.5, secondaryMat)
  // Frame strictly in front of headboard (no coplanar side/back overlap)
  const frameD = Math.max(0.05, d - headD)
  addBoxBottom(group, w, frameH, frameD, 0, legH, -d * 0.5 + headD + frameD * 0.5, secondaryMat)
  // Mattress spanning remaining depth
  const matD = Math.max(0.05, d - headD - footGap)
  const matZ = -d * 0.5 + headD + matD * 0.5
  addBoxBottom(group, w * 0.94, mattressH, matD, 0, mattressY, matZ, primaryMat)
  // Folded duvet covering front 68%
  const duvetD = matD * 0.68
  const duvetZ = -d * 0.5 + headD + (matD - duvetD) + duvetD * 0.5
  addBoxBottom(group, w * 0.97, h * 0.07, duvetD, 0, mattressY + mattressH, duvetZ, duvetMat)
  // Pillows tucked near headboard (strictly behind duvet, no overlap)
  const pillowAreaW = w * 0.86
  const gap = pillowCount > 1 ? w * 0.04 : 0
  const pillowW = (pillowAreaW - gap * (pillowCount - 1)) / pillowCount
  const pillowD = Math.min(matD * 0.22, 0.42)
  const pillowZ = -d * 0.5 + headD + pillowD * 0.5 + 0.03
  for (let i = 0; i < pillowCount; i++) {
    const px = -pillowAreaW * 0.5 + pillowW * 0.5 + i * (pillowW + gap)
    addBoxBottom(group, pillowW, h * 0.11, pillowD, px, mattressY + mattressH, pillowZ, pillowMat)
  }
}

export function buildParametricFurnitureGroup(
  item: FurnitureItem,
  materials: MaterialCache
): THREE.Group {
  const w = Math.max(0.005, item.widthMm / 1000)
  const h = Math.max(0.005, item.heightMm / 1000)
  const d = Math.max(0.005, item.depthMm / 1000)

  const primaryMat = materials.getFurnitureMaterial(item.material, item.color || '#9aa0a6')
  const secColor = item.secondaryColor || '#555b63'
  const secondaryMat = materials.getFurnitureMaterial(
    item.material === 'glass' ? 'metal' : item.material === 'ceramic' ? 'metal' : 'wood',
    secColor
  )
  const metalMat = materials.getFurnitureMaterial('metal', '#b8bec4')
  const darkMat = materials.getFurnitureMaterial('plastic', '#23262b')
  const whiteCeramicMat = materials.getFurnitureMaterial('ceramic', '#f0f2f4')
  const glassMat = materials.getGlassMaterial()

  const group = new THREE.Group()
  group.name = `furniture:${item.preset}:${item.id}`

  switch (item.preset) {
    case 'sofa': {
      const legH = h * 0.14
      const armW = Math.min(w * 0.12, 0.18)
      const backD = Math.min(d * 0.24, 0.22)
      const baseH = h * 0.24
      const seatH = h * 0.16
      const armH = h * 0.62
      const innerW = Math.max(0.05, w - armW * 2)
      const innerD = Math.max(0.05, d - backD)
      buildFourLegs(group, w, d, legH, 0.055, secondaryMat, 0.03)
      // Arms span full depth; backrest and base fit cleanly between arms (zero coplanar overlap)
      addBoxBottom(group, armW, armH, d, -w * 0.5 + armW * 0.5, legH, 0, primaryMat)
      addBoxBottom(group, armW, armH, d, w * 0.5 - armW * 0.5, legH, 0, primaryMat)
      addBoxBottom(group, innerW, h - legH, backD, 0, legH, -d * 0.5 + backD * 0.5, primaryMat)
      addBoxBottom(group, innerW, baseH, innerD, 0, legH, -d * 0.5 + backD + innerD * 0.5, secondaryMat)
      const seatCount = w >= 1.6 ? 3 : 2
      const cushionW = innerW / seatCount
      const cushionZ = -d * 0.5 + backD + innerD * 0.5
      const backCushionD = Math.min(innerD * 0.26, backD * 0.62)
      const backCushionH = Math.max(0.04, h - (legH + baseH + seatH) - 0.015)
      for (let i = 0; i < seatCount; i++) {
        const cx = -innerW * 0.5 + cushionW * (i + 0.5)
        addBoxBottom(group, cushionW - 0.014, seatH, innerD - 0.012, cx, legH + baseH, cushionZ, primaryMat)
        addBoxBottom(
          group,
          cushionW - 0.018,
          backCushionH,
          backCushionD,
          cx,
          legH + baseH + seatH,
          -d * 0.5 + backD + backCushionD * 0.5 + 0.004,
          primaryMat
        )
      }
      break
    }

    case 'l-sofa': {
      const legH = h * 0.14
      const armW = Math.min(w * 0.08, 0.17)
      const backD = Math.min(d * 0.18, 0.22)
      const chaiseW = Math.min(w * 0.38, Math.max(w * 0.25, 0.95))
      const mainD = Math.min(d * 0.56, d * 0.72)
      const baseH = h * 0.24
      const seatH = h * 0.16
      const armH = h * 0.62
      const innerW = Math.max(0.05, w - armW * 2)
      const mainSeatW = Math.max(0.05, w - armW - chaiseW)
      const chaiseSeatW = Math.max(0.05, chaiseW - armW)
      const mainSeatD = Math.max(0.05, mainD - backD)
      const chaiseSeatD = Math.max(0.05, d - backD)
      buildFourLegs(group, w, mainD, legH, 0.055, secondaryMat, 0.03)
      // Chaise front legs
      addBoxBottom(group, 0.055, legH, 0.055, w * 0.5 - 0.06, 0, d * 0.5 - 0.06, secondaryMat)
      addBoxBottom(group, 0.055, legH, 0.055, w * 0.5 - chaiseW + 0.06, 0, d * 0.5 - 0.06, secondaryMat)
      // Non-overlapping left arm, right arm, and backrest between arms
      addBoxBottom(group, armW, armH, mainD, -w * 0.5 + armW * 0.5, legH, -d * 0.5 + mainD * 0.5, primaryMat)
      addBoxBottom(group, armW, armH, d, w * 0.5 - armW * 0.5, legH, 0, primaryMat)
      addBoxBottom(group, innerW, h - legH, backD, 0, legH, -d * 0.5 + backD * 0.5, primaryMat)
      // Main base (strictly between left arm and chaise) & chaise base (strictly between main and right arm)
      addBoxBottom(group, mainSeatW, baseH, mainSeatD, -w * 0.5 + armW + mainSeatW * 0.5, legH, -d * 0.5 + backD + mainSeatD * 0.5, secondaryMat)
      addBoxBottom(group, chaiseSeatW, baseH, chaiseSeatD, w * 0.5 - armW - chaiseSeatW * 0.5, legH, -d * 0.5 + backD + chaiseSeatD * 0.5, secondaryMat)
      // Seat cushions inset cleanly from edges
      const mainSeatZ = -d * 0.5 + backD + mainSeatD * 0.5
      addBoxBottom(group, mainSeatW * 0.5 - 0.012, seatH, mainSeatD - 0.012, -w * 0.5 + armW + mainSeatW * 0.25, legH + baseH, mainSeatZ, primaryMat)
      addBoxBottom(group, mainSeatW * 0.5 - 0.012, seatH, mainSeatD - 0.012, -w * 0.5 + armW + mainSeatW * 0.75, legH + baseH, mainSeatZ, primaryMat)
      addBoxBottom(group, chaiseSeatW - 0.012, seatH, chaiseSeatD - 0.012, w * 0.5 - armW - chaiseSeatW * 0.5, legH + baseH, -d * 0.5 + backD + chaiseSeatD * 0.5, primaryMat)
      break
    }

    case 'armchair': {
      const legH = h * 0.16
      const armW = w * 0.18
      const backD = d * 0.24
      const baseH = h * 0.22
      const seatH = h * 0.16
      const innerW = Math.max(0.05, w - armW * 2)
      const innerD = Math.max(0.05, d - backD)
      buildFourLegs(group, w, d, legH, 0.05, secondaryMat, 0.03)
      addBoxBottom(group, armW, h * 0.56, d, -w * 0.5 + armW * 0.5, legH, 0, primaryMat)
      addBoxBottom(group, armW, h * 0.56, d, w * 0.5 - armW * 0.5, legH, 0, primaryMat)
      addBoxBottom(group, innerW, h - legH, backD, 0, legH, -d * 0.5 + backD * 0.5, primaryMat)
      addBoxBottom(group, innerW, baseH, innerD, 0, legH, -d * 0.5 + backD + innerD * 0.5, secondaryMat)
      addBoxBottom(group, innerW - 0.012, seatH, innerD - 0.012, 0, legH + baseH, -d * 0.5 + backD + innerD * 0.5, primaryMat)
      break
    }

    case 'dining-chair': {
      const legThick = Math.min(w, d) * 0.1
      const seatY = h * 0.52
      const seatH = h * 0.065
      const backThick = d * 0.1
      const uprightY = seatY + seatH
      buildFourLegs(group, w, d, seatY, legThick, secondaryMat, 0)
      addBoxBottom(group, w, seatH, d, 0, seatY, 0, primaryMat)
      // Backrest uprights sitting cleanly on top of seat and reaching top h
      addBoxBottom(group, legThick, h - uprightY, backThick, -w * 0.5 + legThick * 0.5, uprightY, -d * 0.5 + backThick * 0.5, secondaryMat)
      addBoxBottom(group, legThick, h - uprightY, backThick, w * 0.5 - legThick * 0.5, uprightY, -d * 0.5 + backThick * 0.5, secondaryMat)
      // Backrest panel strictly between uprights (zero coplanar overlap)
      addBoxBottom(group, Math.max(0.02, w - legThick * 2), h * 0.24, backThick * 0.85, 0, h - h * 0.24 - 0.004, -d * 0.5 + backThick * 0.5, primaryMat)
      break
    }

    case 'office-chair': {
      const baseH = h * 0.06
      const stemH = h * 0.34
      const seatH = h * 0.075
      const armW = w * 0.11
      const backD = d * 0.12
      // 5-star caster base scaled to exact footprint
      for (let i = 0; i < 5; i++) {
        const a = (i * Math.PI * 2) / 5
        const rx = w * 0.44
        const rz = d * 0.44
        const leg = addBoxBottom(group, w * 0.42, baseH * 0.55, d * 0.09, Math.cos(a) * rx * 0.5, baseH * 0.45, Math.sin(a) * rz * 0.5, secondaryMat)
        leg.rotation.y = -a
        addCylinderBottom(group, 0.025, 0.025, baseH * 0.45, Math.cos(a) * rx, 0, Math.sin(a) * rz, darkMat, 10)
      }
      // Hidden-radius-safe corner caster feet touching exact ±w/2, ±d/2
      addCylinderBottom(group, 0.022, 0.022, baseH * 0.45, -w * 0.5 + 0.022, 0, -d * 0.5 + 0.022, secondaryMat, 8)
      addCylinderBottom(group, 0.022, 0.022, baseH * 0.45, w * 0.5 - 0.022, 0, d * 0.5 - 0.022, secondaryMat, 8)
      // Pneumatic lift column
      addCylinderBottom(group, 0.028, 0.032, stemH, 0, baseH, 0, metalMat, 12)
      // Seat
      addBoxBottom(group, w * 0.84, seatH, d * 0.82, 0, baseH + stemH, d * 0.05, primaryMat)
      // Armrests reaching full width
      const armY = baseH + stemH + seatH
      addBoxBottom(group, armW * 0.55, h * 0.16, d * 0.08, -w * 0.5 + armW * 0.5, armY, 0, secondaryMat)
      addBoxBottom(group, armW, h * 0.035, d * 0.52, -w * 0.5 + armW * 0.5, armY + h * 0.16, 0, darkMat)
      addBoxBottom(group, armW * 0.55, h * 0.16, d * 0.08, w * 0.5 - armW * 0.5, armY, 0, secondaryMat)
      addBoxBottom(group, armW, h * 0.035, d * 0.52, w * 0.5 - armW * 0.5, armY + h * 0.16, 0, darkMat)
      // Backrest reaching exact top h
      addBoxBottom(group, w * 0.78, h - (baseH + stemH), backD, 0, baseH + stemH, -d * 0.5 + backD * 0.5, primaryMat)
      break
    }

    case 'stool': {
      const seatH = Math.max(0.035, h * 0.11)
      const legThick = Math.min(w, d) * 0.1
      buildFourLegs(group, w * 0.9, d * 0.9, h - seatH, legThick, secondaryMat, 0)
      const railSpanX = Math.max(0.02, w * 0.9 - legThick * 2)
      const railSpanZ = Math.max(0.02, d * 0.9 - legThick * 2)
      const railOffZ = Math.max(0, d * 0.45 - legThick * 0.5)
      const railOffX = Math.max(0, w * 0.45 - legThick * 0.5)
      addBoxBottom(group, railSpanX, 0.022, 0.022, 0, h * 0.3, -railOffZ, secondaryMat)
      addBoxBottom(group, railSpanX, 0.022, 0.022, 0, h * 0.3, railOffZ, secondaryMat)
      addBoxBottom(group, 0.022, 0.022, railSpanZ, -railOffX, h * 0.3 + 0.026, 0, secondaryMat)
      addBoxBottom(group, 0.022, 0.022, railSpanZ, railOffX, h * 0.3 + 0.026, 0, secondaryMat)
      addCylinderBottom(group, 0.5, 0.5, seatH, 0, h - seatH, 0, primaryMat, 20, w, d)
      break
    }

    case 'bed-single': {
      const duvetMat = materials.getFurnitureMaterial('fabric', '#98a6b5')
      const pillowMat = materials.getFurnitureMaterial('fabric', '#f4f2ec')
      buildBed(group, w, h, d, primaryMat, secondaryMat, pillowMat, duvetMat, 1)
      break
    }

    case 'bed-double': {
      const duvetMat = materials.getFurnitureMaterial('fabric', '#9aa6b2')
      const pillowMat = materials.getFurnitureMaterial('fabric', '#f4f2ec')
      buildBed(group, w, h, d, primaryMat, secondaryMat, pillowMat, duvetMat, 2)
      break
    }

    case 'bed-king': {
      const duvetMat = materials.getFurnitureMaterial('fabric', '#8d99a6')
      const pillowMat = materials.getFurnitureMaterial('fabric', '#f4f2ec')
      buildBed(group, w, h, d, primaryMat, secondaryMat, pillowMat, duvetMat, 2)
      break
    }

    case 'dining-table': {
      const topH = Math.min(0.055, h * 0.1)
      const apronH = Math.min(0.07, h * 0.12)
      const legThick = 0.07
      const legInset = 0.04
      buildFourLegs(group, w, d, h - topH, legThick, secondaryMat, legInset)
      const apronW = Math.max(0.05, w - (legInset + legThick) * 2 - 0.004)
      const apronD = Math.max(0.05, d - (legInset + legThick) * 2 - 0.004)
      addBoxBottom(group, apronW, apronH, apronD, 0, h - topH - apronH, 0, secondaryMat)
      addBoxBottom(group, w, topH, d, 0, h - topH, 0, primaryMat)
      break
    }

    case 'round-table': {
      const topH = Math.min(0.05, h * 0.09)
      const baseH = h * 0.05
      addCylinderBottom(group, 0.34, 0.36, baseH, 0, 0, 0, secondaryMat, 20, w, d)
      addCylinderBottom(group, 0.07, 0.09, h - topH - baseH, 0, baseH, 0, secondaryMat, 16, Math.min(w, d), Math.min(w, d))
      addCylinderBottom(group, 0.5, 0.5, topH, 0, h - topH, 0, primaryMat, 28, w, d)
      break
    }

    case 'coffee-table': {
      const topH = Math.min(0.045, h * 0.12)
      const shelfH = Math.min(0.025, h * 0.08)
      buildFourLegs(group, w, d, h - topH, 0.045, secondaryMat, 0.02)
      addBoxBottom(group, w * 0.88, shelfH, d * 0.84, 0, h * 0.3, 0, secondaryMat)
      addBoxBottom(group, w, topH, d, 0, h - topH, 0, primaryMat)
      break
    }

    case 'desk': {
      const topH = Math.min(0.04, h * 0.065)
      const panelW = Math.min(0.045, w * 0.04)
      const pedW = Math.min(w * 0.28, 0.42)
      // Left panel leg
      addBoxBottom(group, panelW, h - topH, d * 0.9, -w * 0.5 + panelW * 0.5 + 0.02, 0, 0, secondaryMat)
      // Right drawer pedestal
      addBoxBottom(group, pedW, h - topH, d * 0.9, w * 0.5 - pedW * 0.5 - 0.02, 0, 0, secondaryMat)
      // Modesty panel
      addBoxBottom(group, w - pedW - panelW - 0.06, (h - topH) * 0.48, 0.025, -pedW * 0.5 + panelW * 0.5, (h - topH) * 0.44, -d * 0.4, secondaryMat)
      // Full desktop slab
      addBoxBottom(group, w, topH, d, 0, h - topH, 0, primaryMat)
      break
    }

    case 'nightstand': {
      const legH = h * 0.16
      const topH = Math.min(0.032, h * 0.08)
      const handleD = Math.min(0.018, d * 0.06)
      const bodyD = d - handleD
      buildFourLegs(group, w * 0.94, bodyD, legH, 0.035, secondaryMat, 0.01)
      addBoxBottom(group, w * 0.96, h - legH - topH, bodyD, 0, legH, -handleD * 0.5, primaryMat)
      const drawH = (h - legH - topH) * 0.42
      addBoxBottom(group, w * 0.84, drawH, 0.015, 0, legH + 0.02, bodyD * 0.5 - handleD * 0.5, secondaryMat)
      addBoxBottom(group, w * 0.84, drawH, 0.015, 0, legH + drawH + 0.04, bodyD * 0.5 - handleD * 0.5, secondaryMat)
      addBoxBottom(group, w * 0.24, 0.018, handleD, 0, legH + drawH * 0.5, d * 0.5 - handleD * 0.5, metalMat)
      addBoxBottom(group, w * 0.24, 0.018, handleD, 0, legH + drawH * 1.5 + 0.02, d * 0.5 - handleD * 0.5, metalMat)
      addBoxBottom(group, w, topH, d, 0, h - topH, 0, primaryMat)
      break
    }

    case 'wardrobe': {
      const plinthH = Math.min(0.09, h * 0.05)
      const handleD = Math.min(0.022, d * 0.05)
      const bodyD = d - handleD
      const doorCount = w >= 1.4 ? 3 : 2
      addBoxBottom(group, w, plinthH, bodyD * 0.92, 0, 0, -handleD * 0.5, secondaryMat)
      addBoxBottom(group, w, h - plinthH, bodyD, 0, plinthH, -handleD * 0.5, primaryMat)
      const doorW = (w - 0.03 * (doorCount + 1)) / doorCount
      for (let i = 0; i < doorCount; i++) {
        const dx = -w * 0.5 + 0.03 + doorW * 0.5 + i * (doorW + 0.03)
        addBoxBottom(group, doorW, h - plinthH - 0.06, 0.012, dx, plinthH + 0.03, bodyD * 0.5 - handleD * 0.5, primaryMat)
        const hx = dx + (i % 2 === 0 ? doorW * 0.34 : -doorW * 0.34)
        addBoxBottom(group, 0.016, Math.min(0.28, h * 0.14), handleD, hx, h * 0.45, d * 0.5 - handleD * 0.5, metalMat)
      }
      break
    }

    case 'bookshelf': {
      const boardT = Math.min(0.028, w * 0.05)
      const backT = Math.min(0.018, d * 0.08)
      const innerW = Math.max(0.02, w - boardT * 2)
      const innerD = Math.max(0.02, d - backT)
      const innerZ = -d * 0.5 + backT + innerD * 0.5
      // Back panel spans full width & height at -d/2
      addBoxBottom(group, w, h, backT, 0, 0, -d * 0.5 + backT * 0.5, secondaryMat)
      // Side panels sit cleanly in front of back panel and below top cap
      addBoxBottom(group, boardT, h - boardT, innerD, -w * 0.5 + boardT * 0.5, 0, innerZ, secondaryMat)
      addBoxBottom(group, boardT, h - boardT, innerD, w * 0.5 - boardT * 0.5, 0, innerZ, secondaryMat)
      // Top cap sits cleanly on top of side panels (in front of back panel)
      addBoxBottom(group, w, boardT, innerD, 0, h - boardT, innerZ, primaryMat)
      const shelves = 5
      for (let i = 0; i < shelves; i++) {
        const sy = (i * (h - boardT)) / shelves
        addBoxBottom(group, innerW, boardT, innerD, 0, sy, innerZ, primaryMat)
      }
      // Subtle book blocks on interior shelves
      const bookMat = materials.getFurnitureMaterial('matte', '#5d738a')
      addBoxBottom(group, innerW * 0.35, ((h - boardT) / shelves) * 0.65, innerD * 0.62, -w * 0.22, (h - boardT) / shelves + boardT, innerZ, bookMat)
      addBoxBottom(group, innerW * 0.28, ((h - boardT) / shelves) * 0.58, innerD * 0.58, w * 0.2, ((h - boardT) * 2) / shelves + boardT, innerZ, secondaryMat)
      break
    }

    case 'dresser': {
      const legH = h * 0.14
      const topH = Math.min(0.036, h * 0.06)
      const handleD = Math.min(0.02, d * 0.05)
      const bodyD = d - handleD
      buildFourLegs(group, w * 0.96, bodyD, legH, 0.045, secondaryMat, 0.01)
      addBoxBottom(group, w * 0.98, h - legH - topH, bodyD, 0, legH, -handleD * 0.5, primaryMat)
      const rows = 3
      const availH = h - legH - topH
      const rowH = (availH - 0.02 * (rows + 1)) / rows
      for (let r = 0; r < rows; r++) {
        const ry = legH + 0.02 + r * (rowH + 0.02)
        addBoxBottom(group, w * 0.44, rowH, 0.012, -w * 0.24, ry, bodyD * 0.5 - handleD * 0.5, secondaryMat)
        addBoxBottom(group, w * 0.44, rowH, 0.012, w * 0.24, ry, bodyD * 0.5 - handleD * 0.5, secondaryMat)
        addBoxBottom(group, w * 0.12, 0.018, handleD, -w * 0.24, ry + rowH * 0.48, d * 0.5 - handleD * 0.5, metalMat)
        addBoxBottom(group, w * 0.12, 0.018, handleD, w * 0.24, ry + rowH * 0.48, d * 0.5 - handleD * 0.5, metalMat)
      }
      addBoxBottom(group, w, topH, d, 0, h - topH, 0, primaryMat)
      break
    }

    case 'tv-console': {
      const legH = h * 0.24
      const topH = Math.min(0.036, h * 0.09)
      const bodyH = h - legH - topH
      const backT = 0.02
      const shelfD = Math.max(0.02, d - backT - 0.01)
      const shelfZ = -d * 0.5 + backT + shelfD * 0.5
      buildFourLegs(group, w, d, legH, 0.042, secondaryMat, 0.03)
      // Side cabinet doors & recessed open center bay (non-overlapping)
      addBoxBottom(group, w * 0.34, bodyH, d, -w * 0.33, legH, 0, primaryMat)
      addBoxBottom(group, w * 0.34, bodyH, d, w * 0.33, legH, 0, primaryMat)
      addBoxBottom(group, w * 0.32, bodyH, backT, 0, legH, -d * 0.5 + backT * 0.5, secondaryMat)
      addBoxBottom(group, w * 0.32, bodyH * 0.16, shelfD, 0, legH, shelfZ, secondaryMat)
      addBoxBottom(group, w * 0.32, bodyH * 0.12, shelfD, 0, legH + bodyH * 0.46, shelfZ, secondaryMat)
      addBoxBottom(group, w, topH, d, 0, h - topH, 0, primaryMat)
      break
    }

    case 'kitchen-base': {
      const toeH = Math.min(0.1, h * 0.12)
      const topH = Math.min(0.04, h * 0.06)
      const doorT = 0.02
      const bodyD = d - doorT
      addBoxBottom(group, w, toeH, bodyD * 0.85, 0, 0, -doorT, secondaryMat)
      addBoxBottom(group, w, h - toeH - topH, bodyD, 0, toeH, -doorT * 0.5, primaryMat)
      addBoxBottom(group, w * 0.96, (h - toeH - topH) * 0.72, doorT, 0, toeH + 0.01, d * 0.5 - doorT * 0.5, primaryMat)
      addBoxBottom(group, w * 0.96, (h - toeH - topH) * 0.22, doorT, 0, h - topH - (h - toeH - topH) * 0.24, d * 0.5 - doorT * 0.5, primaryMat)
      addBoxBottom(group, w, topH, d, 0, h - topH, 0, secondaryMat)
      break
    }

    case 'kitchen-wall': {
      const handleD = Math.min(0.016, d * 0.06)
      const doorT = Math.min(0.02, d * 0.08)
      const bodyD = Math.max(0.02, d - doorT - handleD)
      addBoxBottom(group, w, h, bodyD, 0, 0, -d * 0.5 + bodyD * 0.5, primaryMat)
      addBoxBottom(group, w * 0.96, h * 0.96, doorT, 0, h * 0.02, -d * 0.5 + bodyD + doorT * 0.5, primaryMat)
      addBoxBottom(group, w * 0.22, 0.016, handleD, 0, h * 0.08, d * 0.5 - handleD * 0.5, secondaryMat)
      break
    }

    case 'kitchen-tall': {
      const toeH = Math.min(0.1, h * 0.05)
      const handleD = Math.min(0.02, d * 0.05)
      const bodyD = d - handleD
      addBoxBottom(group, w, toeH, bodyD * 0.88, 0, 0, -handleD, secondaryMat)
      addBoxBottom(group, w, h - toeH, bodyD, 0, toeH, -handleD * 0.5, primaryMat)
      addBoxBottom(group, w * 0.94, (h - toeH) * 0.48, 0.012, 0, toeH + 0.02, bodyD * 0.5 - handleD * 0.5, secondaryMat)
      addBoxBottom(group, w * 0.94, (h - toeH) * 0.46, 0.012, 0, toeH + (h - toeH) * 0.52, bodyD * 0.5 - handleD * 0.5, secondaryMat)
      addBoxBottom(group, 0.016, 0.22, handleD, -w * 0.36, h * 0.48, d * 0.5 - handleD * 0.5, metalMat)
      break
    }

    case 'kitchen-island': {
      const toeH = Math.min(0.1, h * 0.12)
      const topH = Math.min(0.05, h * 0.07)
      const endW = 0.035
      const cabW = Math.max(0.05, w - endW * 2)
      addBoxBottom(group, cabW * 0.96, toeH, d * 0.72, 0, 0, -d * 0.06, secondaryMat)
      addBoxBottom(group, cabW, h - toeH - topH, d * 0.78, 0, toeH, -d * 0.06, secondaryMat)
      // Overhanging stone countertop spanning full w × d cleanly on top
      addBoxBottom(group, w, topH, d, 0, h - topH, 0, primaryMat)
      // Waterfall end trims stopping cleanly under countertop (zero coplanar overlap)
      addBoxBottom(group, endW, h - topH, d, -w * 0.5 + endW * 0.5, 0, 0, primaryMat)
      addBoxBottom(group, endW, h - topH, d, w * 0.5 - endW * 0.5, 0, 0, primaryMat)
      break
    }

    case 'fridge': {
      const plinthH = Math.min(0.05, h * 0.04)
      const handleD = Math.min(0.038, d * 0.08)
      const bodyD = d - handleD
      addBoxBottom(group, w, plinthH, bodyD * 0.94, 0, 0, -handleD * 0.5, darkMat)
      addBoxBottom(group, w, h - plinthH, bodyD, 0, plinthH, -handleD * 0.5, primaryMat)
      // Horizontal seam between lower freezer & upper fridge
      addBoxBottom(group, w * 0.98, 0.015, 0.015, 0, h * 0.36, bodyD * 0.5 - handleD * 0.5, darkMat)
      // Vertical handles flush to exact front +d/2
      addBoxBottom(group, 0.024, h * 0.24, handleD, -w * 0.36, h * 0.44, d * 0.5 - handleD * 0.5, secondaryMat)
      addBoxBottom(group, 0.024, h * 0.16, handleD, -w * 0.36, h * 0.14, d * 0.5 - handleD * 0.5, secondaryMat)
      break
    }

    case 'stove': {
      const toeH = Math.min(0.08, h * 0.1)
      const burnerH = 0.01
      const topH = 0.028
      const glassD = 0.012
      const bodyD = Math.max(0.05, d - glassD)
      addBoxBottom(group, w, toeH, bodyD * 0.92, 0, 0, -glassD * 0.5, darkMat)
      addBoxBottom(group, w, h - toeH - topH - burnerH, bodyD, 0, toeH, -glassD * 0.5, primaryMat)
      addBoxBottom(group, w, topH, bodyD, 0, h - topH - burnerH, -glassD * 0.5, secondaryMat)
      // Oven door glass window proud of body front (reaches exact +d/2)
      addBoxBottom(group, w * 0.72, h * 0.36, glassD, 0, toeH + h * 0.18, d * 0.5 - glassD * 0.5, darkMat)
      // 4 burners sitting cleanly on top of stovetop (reaching exact y = h)
      const bx = w * 0.24
      const bz = bodyD * 0.24
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          addCylinderBottom(group, Math.min(w, d) * 0.14, Math.min(w, d) * 0.14, burnerH, sx * bx, h - burnerH, -glassD * 0.5 + sz * bz, darkMat, 16)
        }
      }
      break
    }

    case 'dishwasher': {
      const toeH = Math.min(0.08, h * 0.1)
      const handleD = 0.02
      const bodyD = Math.max(0.05, d - handleD)
      addBoxBottom(group, w, toeH, bodyD * 0.9, 0, 0, -handleD * 0.5 - bodyD * 0.04, darkMat)
      addBoxBottom(group, w, h - toeH, bodyD, 0, toeH, -handleD * 0.5, primaryMat)
      // Control panel strip & handle bar cleanly proud of body front
      addBoxBottom(group, w * 0.96, h * 0.12, handleD * 0.6, 0, h - h * 0.14, -d * 0.5 + bodyD + handleD * 0.3, secondaryMat)
      addBoxBottom(group, w * 0.65, 0.022, handleD, 0, h - h * 0.24, d * 0.5 - handleD * 0.5, metalMat)
      break
    }

    case 'washer': {
      const footH = Math.min(0.03, h * 0.05)
      const doorOutD = Math.min(0.026, d * 0.05)
      const bodyD = Math.max(0.05, d - doorOutD)
      const bodyFrontZ = -d * 0.5 + bodyD
      addBoxBottom(group, w, footH, bodyD * 0.92, 0, 0, -doorOutD * 0.5, darkMat)
      addBoxBottom(group, w, h - footH, bodyD, 0, footH, -doorOutD * 0.5, primaryMat)
      // Control strip cleanly proud of body
      addBoxBottom(group, w * 0.98, h * 0.16, doorOutD * 0.5, 0, h - h * 0.18, bodyFrontZ + doorOutD * 0.25, secondaryMat)
      // Front drum ring & slightly proud glass window (zero coplanar overlap)
      const drumR = Math.min(w, h) * 0.3
      const ringD = doorOutD * 0.65
      const winD = doorOutD - ringD
      const ring = new THREE.Mesh(new THREE.CylinderGeometry(drumR, drumR, ringD, 24), secondaryMat)
      ring.rotation.x = Math.PI / 2
      ring.position.set(0, h * 0.44, bodyFrontZ + ringD * 0.5)
      ring.castShadow = true
      ring.receiveShadow = true
      group.add(ring)
      const windowMesh = new THREE.Mesh(new THREE.CylinderGeometry(drumR * 0.76, drumR * 0.76, winD, 20), glassMat)
      windowMesh.rotation.x = Math.PI / 2
      windowMesh.position.set(0, h * 0.44, bodyFrontZ + ringD + winD * 0.5)
      windowMesh.castShadow = true
      windowMesh.receiveShadow = true
      group.add(windowMesh)
      break
    }

    case 'kitchen-sink': {
      const counterH = h * 0.82
      const toeH = Math.min(0.09, counterH * 0.12)
      const basinDepth = counterH * 0.24
      addBoxBottom(group, w, toeH, d * 0.88, 0, 0, -d * 0.04, darkMat)
      addBoxBottom(group, w, counterH - toeH - basinDepth, d, 0, toeH, 0, primaryMat)
      // Deck surround around sink basin
      const sideW = w * 0.16
      addBoxBottom(group, sideW, basinDepth, d, -w * 0.5 + sideW * 0.5, counterH - basinDepth, 0, primaryMat)
      addBoxBottom(group, sideW, basinDepth, d, w * 0.5 - sideW * 0.5, counterH - basinDepth, 0, primaryMat)
      addBoxBottom(group, w - sideW * 2, basinDepth, d * 0.2, 0, counterH - basinDepth, -d * 0.4, primaryMat)
      addBoxBottom(group, w - sideW * 2, basinDepth, d * 0.18, 0, counterH - basinDepth, d * 0.41, primaryMat)
      // Faucet stem stopping under spout (reaches exact h cleanly)
      const spoutH = 0.022
      addCylinderBottom(group, 0.018, 0.022, Math.max(0.02, h - counterH - spoutH), 0, counterH, -d * 0.38, secondaryMat, 12)
      addBoxBottom(group, 0.022, spoutH, d * 0.28, 0, h - spoutH, -d * 0.24, secondaryMat)
      break
    }

    case 'bathroom-vanity': {
      const counterH = h * 0.84
      const legH = counterH * 0.18
      buildFourLegs(group, w, d, legH, 0.04, metalMat, 0.02)
      addBoxBottom(group, w, counterH - legH - 0.04, d * 0.96, 0, legH, -d * 0.02, primaryMat)
      addBoxBottom(group, w, 0.04, d, 0, counterH - 0.04, 0, whiteCeramicMat)
      // Integrated raised ceramic sink rim
      addBoxBottom(group, w * 0.62, (h - counterH) * 0.55, d * 0.56, 0, counterH, d * 0.04, whiteCeramicMat)
      // Faucet behind sink rim, stem stopping under spout
      const spoutH = 0.018
      addCylinderBottom(group, 0.016, 0.02, Math.max(0.02, h - counterH - spoutH), 0, counterH, -d * 0.36, metalMat, 12)
      addBoxBottom(group, 0.02, spoutH, d * 0.2, 0, h - spoutH, -d * 0.26, metalMat)
      break
    }

    case 'toilet': {
      const tankD = d * 0.3
      const bowlH = h * 0.54
      const btnH = 0.012
      // Rear cistern tank touching -d/2 and stopping cleanly under flush button
      addBoxBottom(group, w * 0.94, h - bowlH * 0.45 - btnH, tankD, 0, bowlH * 0.45, -d * 0.5 + tankD * 0.5, whiteCeramicMat)
      // Flush button sitting cleanly on top of tank (reaches exact h)
      addCylinderBottom(group, 0.03, 0.03, btnH, 0, h - btnH, -d * 0.5 + tankD * 0.5, metalMat, 12)
      // Pedestal
      addCylinderBottom(group, 0.34, 0.38, bowlH * 0.72, 0, 0, d * 0.08, whiteCeramicMat, 18, w, d * 0.68)
      // Bowl & seat spanning to exact +d/2 and ±w/2
      const bowlD = d - tankD
      addCylinderBottom(group, 0.5, 0.36, bowlH * 0.36, 0, bowlH * 0.64, -d * 0.5 + tankD + bowlD * 0.5, whiteCeramicMat, 20, w, bowlD)
      addCylinderBottom(group, 0.48, 0.48, 0.028, 0, bowlH, -d * 0.5 + tankD + bowlD * 0.5, secondaryMat, 20, w, bowlD)
      break
    }

    case 'bathtub': {
      const rimT = Math.min(0.08, Math.min(w, d) * 0.14)
      const baseH = h * 0.18
      const wallH = h - baseH
      // Floor base
      addBoxBottom(group, w, baseH, d, 0, 0, 0, whiteCeramicMat)
      // 4 surround walls sitting cleanly on top of base and non-overlapping at corners
      addBoxBottom(group, rimT, wallH, d, -w * 0.5 + rimT * 0.5, baseH, 0, whiteCeramicMat)
      addBoxBottom(group, rimT, wallH, d, w * 0.5 - rimT * 0.5, baseH, 0, whiteCeramicMat)
      addBoxBottom(group, Math.max(0.02, w - rimT * 2), wallH, rimT, 0, baseH, -d * 0.5 + rimT * 0.5, whiteCeramicMat)
      addBoxBottom(group, Math.max(0.02, w - rimT * 2), wallH, rimT, 0, baseH, d * 0.5 - rimT * 0.5, whiteCeramicMat)
      // Drain + metallic faucet trim inside
      addCylinderBottom(group, 0.032, 0.032, 0.01, -w * 0.32, baseH, 0, metalMat, 14)
      addBoxBottom(group, 0.03, 0.05, 0.09, -w * 0.5 + rimT + 0.02, h - 0.06, 0, metalMat)
      break
    }

    case 'shower': {
      const trayH = Math.min(0.08, h * 0.05)
      const frameT = 0.028
      const postH = Math.max(0.05, h - trayH - frameT)
      addBoxBottom(group, w, trayH, d, 0, 0, 0, whiteCeramicMat)
      // Front & right glass enclosures strictly between corner posts and below top rails
      addBoxBottom(group, Math.max(0.02, w - frameT * 2), postH, 0.012, 0, trayH, d * 0.5 - frameT * 0.5, glassMat)
      addBoxBottom(group, 0.012, postH, Math.max(0.02, d - frameT * 2), w * 0.5 - frameT * 0.5, trayH, 0, glassMat)
      // Top frame rails non-overlapping at corner, reaching exact h
      addBoxBottom(group, w, frameT, frameT, 0, h - frameT, d * 0.5 - frameT * 0.5, secondaryMat)
      addBoxBottom(group, frameT, frameT, Math.max(0.02, d - frameT), w * 0.5 - frameT * 0.5, h - frameT, -frameT * 0.5, secondaryMat)
      // Vertical corner posts stopping cleanly under top rails
      addBoxBottom(group, frameT, postH, frameT, -w * 0.5 + frameT * 0.5, trayH, -d * 0.5 + frameT * 0.5, secondaryMat)
      addBoxBottom(group, frameT, postH, frameT, w * 0.5 - frameT * 0.5, trayH, d * 0.5 - frameT * 0.5, secondaryMat)
      // Riser & showerhead
      addCylinderBottom(group, 0.016, 0.016, h * 0.85, -w * 0.32, trayH, -d * 0.42, metalMat, 10)
      addCylinderBottom(group, 0.09, 0.1, 0.02, -w * 0.32, h * 0.86, -d * 0.24, metalMat, 16)
      break
    }

    case 'floor-lamp': {
      const baseH = Math.min(0.035, h * 0.04)
      const shadeH = h * 0.22
      const shadeMat = materials.getFurnitureMaterial('fabric', secColor, {
        emissive: '#f5dfb3',
        emissiveIntensity: 0.45
      })
      addCylinderBottom(group, 0.44, 0.46, baseH, 0, 0, 0, primaryMat, 20, w, d)
      addCylinderBottom(group, 0.016, 0.02, h - baseH - shadeH * 0.7, 0, baseH, 0, primaryMat, 12)
      addCylinderBottom(group, 0.38, 0.5, shadeH, 0, h - shadeH, 0, shadeMat, 24, w, d)
      break
    }

    case 'rug': {
      const border = Math.min(0.08, Math.min(w, d) * 0.1)
      const backingH = h * 0.55
      const pileH = h - backingH
      // Stacked backing + slightly raised inner woven pile (zero coplanar Z-fighting)
      addBoxBottom(group, w, backingH, d, 0, 0, 0, secondaryMat)
      addBoxBottom(group, Math.max(0.01, w - border * 2), pileH, Math.max(0.01, d - border * 2), 0, backingH, 0, primaryMat)
      break
    }

    case 'plant': {
      const potH = h * 0.34
      const potMat = materials.getFurnitureMaterial('matte', secColor)
      const soilMat = materials.getFurnitureMaterial('matte', '#45382e')
      addCylinderBottom(group, 0.36, 0.26, potH, 0, 0, 0, potMat, 18, w, d)
      addCylinderBottom(group, 0.33, 0.33, 0.016, 0, potH, 0, soilMat, 16, w, d)
      addCylinderBottom(group, 0.025, 0.032, h * 0.32, 0, potH + 0.016, 0, soilMat, 10)
      // Foliage crown fitted strictly inside [-w/2..+w/2, 0..h, -d/2..+d/2]
      // Use segment counts divisible by 4 so vertices hit exact ±0.5 on X and Z axes
      addEllipsoidBox(group, w, h * 0.46, d, 0, h * 0.42, 0, primaryMat, 16)
      addEllipsoidBox(group, w * 0.68, h * 0.34, d * 0.68, 0, h * 0.66, 0, primaryMat, 12)
      break
    }

    case 'tv': {
      const bracketD = d * 0.4
      const screenD = Math.min(0.006, d * 0.15)
      const panelD = Math.max(0.005, d - bracketD - screenD)
      addBoxBottom(group, w * 0.42, h * 0.34, bracketD, 0, h * 0.33, -d * 0.5 + bracketD * 0.5, secondaryMat)
      addBoxBottom(group, w, h, panelD, 0, 0, -d * 0.5 + bracketD + panelD * 0.5, primaryMat)
      // Glossy screen cleanly proud in front of panel (reaching exact +d/2)
      const screenMat = materials.getFurnitureMaterial('glass', '#181c22', {
        transparent: false,
        opacity: 1,
        roughness: 0.14,
        metalness: 0.25
      })
      addBoxBottom(group, w * 0.95, h * 0.92, screenD, 0, h * 0.04, d * 0.5 - screenD * 0.5, screenMat)
      break
    }

    case 'mirror-standing': {
      const frameT = Math.min(0.045, w * 0.1)
      const standD = d * 0.55
      const glassD = Math.min(0.006, d * 0.12)
      const frameD = Math.max(0.006, d - standD - glassD)
      // Frame spanning full width & height behind glass pane
      addBoxBottom(group, w, h, frameD, 0, 0, -d * 0.5 + standD + frameD * 0.5, secondaryMat)
      // Reflective glass pane cleanly proud in front of frame (reaching exact +d/2)
      const mirrorMat = materials.getFurnitureMaterial('metal', item.color || '#c7d7e2', {
        roughness: 0.05,
        metalness: 0.92
      })
      addBoxBottom(group, Math.max(0.01, w - frameT * 2), Math.max(0.01, h - frameT * 2), glassD, 0, frameT, d * 0.5 - glassD * 0.5, mirrorMat)
      // Rear kickstand foot reaching -d/2
      addBoxBottom(group, w * 0.72, 0.025, standD, 0, 0, -d * 0.5 + standD * 0.5, secondaryMat)
      break
    }

    case 'box': {
      addBoxBottom(group, w, h, d, 0, 0, 0, primaryMat)
      break
    }
  }

  return group
}

/**
 * Parses a binary `.glb` buffer using GLTFLoader and normalizes its bounding
 * box uniformly to fit inside (widthMm/1000, heightMm/1000, depthMm/1000)
 * centered at local x = 0, z = 0 with bottom at y = 0.
 */
export function loadCustomGlbNormalized(
  buffer: ArrayBuffer,
  item: FurnitureItem
): Promise<THREE.Group> {
  const loader = new GLTFLoader()
  return new Promise((resolve, reject) => {
    try {
      loader.parse(
        buffer,
        '',
        (gltf) => {
          const wrapper = new THREE.Group()
          wrapper.name = `furniture-glb:${item.id}`
          const model = gltf.scene
          model.traverse((obj) => {
            if (obj instanceof THREE.Mesh) {
              obj.castShadow = true
              obj.receiveShadow = true
              obj.geometry.userData = { ...obj.geometry.userData, ownedByCache: true }
              const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
              for (const m of mats) {
                if (m) m.userData = { ...m.userData, ownedByCache: true }
              }
            }
          })
          model.updateMatrixWorld(true)

          const rawBox = new THREE.Box3().setFromObject(model)
          const rawSize = new THREE.Vector3()
          const rawCenter = new THREE.Vector3()
          rawBox.getSize(rawSize)
          rawBox.getCenter(rawCenter)

          const targetW = Math.max(0.005, item.widthMm / 1000)
          const targetH = Math.max(0.005, item.heightMm / 1000)
          const targetD = Math.max(0.005, item.depthMm / 1000)

          const sx = rawSize.x > 1e-5 ? targetW / rawSize.x : 1
          const sy = rawSize.y > 1e-5 ? targetH / rawSize.y : 1
          const sz = rawSize.z > 1e-5 ? targetD / rawSize.z : 1
          const scale = Math.min(sx, sy, sz)

          model.scale.setScalar(scale)
          model.position.set(
            -rawCenter.x * scale,
            -rawBox.min.y * scale,
            -rawCenter.z * scale
          )
          wrapper.add(model)
          resolve(wrapper)
        },
        (err) => {
          reject(err instanceof Error ? err : new Error(String(err)))
        }
      )
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)))
    }
  })
}
