/**
 * Top-down architectural 2D SVG symbols for all 37 furniture presets in FURNITURE_CATALOG.
 * Coordinates are centered at (0, 0) with width along X (-w/2..+w/2) and depth along Y
 * (-d/2 back .. +d/2 front), matching geometry.ts clearance orientation.
 */

import React from 'react'
import type { FurnitureItem } from '../../shared/types'

const el = React.createElement
const STROKE = 'var(--fg)'
const STROKE_PROPS = {
  stroke: STROKE,
  strokeOpacity: 0.72,
  strokeWidth: 1.1,
  vectorEffect: 'non-scaling-stroke' as const
}
const DETAIL_PROPS = {
  stroke: STROKE,
  strokeOpacity: 0.48,
  strokeWidth: 0.85,
  vectorEffect: 'non-scaling-stroke' as const
}

export function renderFurniture2DSymbol(item: FurnitureItem): React.ReactElement {
  const w = Math.max(40, item.widthMm)
  const d = Math.max(40, item.depthMm)
  const hw = w * 0.5
  const hd = d * 0.5
  const fill = item.color || '#9aa0a6'
  const sec = item.secondaryColor || '#5c6169'
  const children: React.ReactNode[] = []

  switch (item.preset) {
    case 'sofa': {
      const arm = Math.min(w * 0.1, 180)
      const back = Math.min(d * 0.24, 210)
      const seatCount = w >= 1600 ? 3 : 2
      const seatW = (w - arm * 2) / seatCount
      children.push(
        el('rect', { key: 'body', x: -hw, y: -hd, width: w, height: d, rx: 45, fill, ...STROKE_PROPS }),
        el('rect', { key: 'back', x: -hw, y: -hd, width: w, height: back, rx: 35, fill: sec, fillOpacity: 0.45, ...DETAIL_PROPS }),
        el('rect', { key: 'armL', x: -hw, y: -hd, width: arm, height: d, rx: 35, fill: sec, fillOpacity: 0.35, ...DETAIL_PROPS }),
        el('rect', { key: 'armR', x: hw - arm, y: -hd, width: arm, height: d, rx: 35, fill: sec, fillOpacity: 0.35, ...DETAIL_PROPS })
      )
      for (let i = 1; i < seatCount; i++) {
        const sx = -hw + arm + seatW * i
        children.push(el('line', { key: `c${i}`, x1: sx, y1: -hd + back, x2: sx, y2: hd, ...DETAIL_PROPS }))
      }
      break
    }

    case 'l-sofa': {
      const back = Math.min(d * 0.18, 220)
      const arm = Math.min(w * 0.08, 170)
      const chaiseW = Math.min(w * 0.38, 950)
      const mainD = Math.min(d * 0.56, 920)
      const path = `M ${-hw} ${-hd} H ${hw} V ${hd} H ${hw - chaiseW} V ${-hd + mainD} H ${-hw} Z`
      children.push(
        el('path', { key: 'body', d: path, fill, strokeLinejoin: 'round', ...STROKE_PROPS }),
        el('rect', { key: 'back', x: -hw, y: -hd, width: w, height: back, fill: sec, fillOpacity: 0.45, ...DETAIL_PROPS }),
        el('rect', { key: 'armL', x: -hw, y: -hd, width: arm, height: mainD, fill: sec, fillOpacity: 0.35, ...DETAIL_PROPS }),
        el('rect', { key: 'armR', x: hw - arm, y: -hd, width: arm, height: d, fill: sec, fillOpacity: 0.35, ...DETAIL_PROPS }),
        el('line', { key: 's1', x1: -hw + arm + (w - chaiseW - arm) * 0.5, y1: -hd + back, x2: -hw + arm + (w - chaiseW - arm) * 0.5, y2: -hd + mainD, ...DETAIL_PROPS }),
        el('line', { key: 's2', x1: hw - chaiseW, y1: -hd + mainD, x2: hw - arm, y2: -hd + mainD, ...DETAIL_PROPS })
      )
      break
    }

    case 'armchair': {
      const arm = w * 0.18
      const back = d * 0.25
      children.push(
        el('rect', { key: 'body', x: -hw, y: -hd, width: w, height: d, rx: 75, fill, ...STROKE_PROPS }),
        el('rect', { key: 'back', x: -hw + arm * 0.35, y: -hd + 10, width: w - arm * 0.7, height: back, rx: 45, fill: sec, fillOpacity: 0.45, ...DETAIL_PROPS }),
        el('rect', { key: 'armL', x: -hw, y: -hd + back * 0.4, width: arm, height: d - back * 0.4, rx: 35, fill: sec, fillOpacity: 0.32, ...DETAIL_PROPS }),
        el('rect', { key: 'armR', x: hw - arm, y: -hd + back * 0.4, width: arm, height: d - back * 0.4, rx: 35, fill: sec, fillOpacity: 0.32, ...DETAIL_PROPS })
      )
      break
    }

    case 'dining-chair': {
      const back = Math.max(55, d * 0.18)
      children.push(
        el('rect', { key: 'seat', x: -hw + 20, y: -hd + back * 0.4, width: w - 40, height: d - back * 0.4, rx: 45, fill, ...STROKE_PROPS }),
        el('rect', { key: 'back', x: -hw + 12, y: -hd, width: w - 24, height: back, rx: 28, fill: sec, fillOpacity: 0.6, ...STROKE_PROPS })
      )
      break
    }

    case 'office-chair': {
      const r = Math.min(hw, hd) * 0.92
      for (let i = 0; i < 5; i++) {
        const a = (i * Math.PI * 2) / 5 - Math.PI / 2
        children.push(
          el('line', { key: `leg${i}`, x1: 0, y1: 0, x2: Math.cos(a) * r, y2: Math.sin(a) * r, ...DETAIL_PROPS })
        )
      }
      children.push(
        el('rect', { key: 'seat', x: -hw * 0.72, y: -hd * 0.56, width: w * 0.72, height: d * 0.74, rx: 65, fill, ...STROKE_PROPS }),
        el('path', {
          key: 'back',
          d: `M ${-hw * 0.68} ${-hd * 0.42} Q 0 ${-hd * 0.85} ${hw * 0.68} ${-hd * 0.42}`,
          fill: 'none',
          stroke: sec,
          strokeWidth: 4,
          strokeLinecap: 'round',
          vectorEffect: 'non-scaling-stroke'
        }),
        el('rect', { key: 'armL', x: -hw * 0.86, y: -hd * 0.3, width: w * 0.14, height: d * 0.48, rx: 20, fill: sec, fillOpacity: 0.75, ...DETAIL_PROPS }),
        el('rect', { key: 'armR', x: hw * 0.72, y: -hd * 0.3, width: w * 0.14, height: d * 0.48, rx: 20, fill: sec, fillOpacity: 0.75, ...DETAIL_PROPS })
      )
      break
    }

    case 'stool': {
      const r = Math.min(hw, hd)
      children.push(
        el('circle', { key: 'outer', cx: 0, cy: 0, r, fill, ...STROKE_PROPS }),
        el('circle', { key: 'inner', cx: 0, cy: 0, r: r * 0.74, fill: 'none', ...DETAIL_PROPS })
      )
      break
    }

    case 'bed-single':
    case 'bed-double':
    case 'bed-king': {
      const hb = Math.min(d * 0.06, 120)
      const pillowCount = item.preset === 'bed-single' ? 1 : 2
      const pad = Math.min(w * 0.06, 95)
      const pw = (w - pad * (pillowCount + 1)) / pillowCount
      const ph = Math.min(d * 0.19, 360)
      const py = -hd + hb + pad * 0.75
      const duvetY = py + ph + pad * 0.55
      const foldY = duvetY + Math.min(d * 0.12, 240)
      children.push(
        el('rect', { key: 'frame', x: -hw, y: -hd, width: w, height: d, rx: 32, fill, ...STROKE_PROPS }),
        el('rect', { key: 'head', x: -hw, y: -hd, width: w, height: hb, rx: 14, fill: sec, fillOpacity: 0.85, ...STROKE_PROPS })
      )
      for (let i = 0; i < pillowCount; i++) {
        children.push(
          el('rect', {
            key: `pil${i}`,
            x: -hw + pad + i * (pw + pad),
            y: py,
            width: pw,
            height: ph,
            rx: 48,
            fill: '#f7f5f0',
            fillOpacity: 0.9,
            ...DETAIL_PROPS
          })
        )
      }
      children.push(
        el('rect', { key: 'duvet', x: -hw + 20, y: duvetY, width: w - 40, height: hd - duvetY - 20, rx: 22, fill: sec, fillOpacity: 0.22, ...DETAIL_PROPS }),
        el('line', { key: 'fold', x1: -hw + 20, y1: foldY, x2: hw - 20, y2: foldY, ...DETAIL_PROPS }),
        el('line', { key: 'crease', x1: -hw + 20, y1: foldY, x2: hw - 20, y2: duvetY + 20, strokeDasharray: '4 3', ...DETAIL_PROPS })
      )
      break
    }

    case 'dining-table': {
      const inset = Math.min(w, d) * 0.08
      children.push(
        el('rect', { key: 'top', x: -hw, y: -hd, width: w, height: d, rx: 30, fill, ...STROKE_PROPS }),
        el('rect', { key: 'inner', x: -hw + inset, y: -hd + inset, width: w - inset * 2, height: d - inset * 2, rx: 14, fill: 'none', strokeDasharray: '5 4', ...DETAIL_PROPS })
      )
      break
    }

    case 'round-table': {
      const rx = hw
      const ry = hd
      children.push(
        el('ellipse', { key: 'top', cx: 0, cy: 0, rx, ry, fill, ...STROKE_PROPS }),
        el('ellipse', { key: 'rim', cx: 0, cy: 0, rx: rx * 0.85, ry: ry * 0.85, fill: 'none', ...DETAIL_PROPS }),
        el('line', { key: 'x1', x1: -rx * 0.3, y1: 0, x2: rx * 0.3, y2: 0, strokeDasharray: '3 3', ...DETAIL_PROPS }),
        el('line', { key: 'y1', x1: 0, y1: -ry * 0.3, x2: 0, y2: ry * 0.3, strokeDasharray: '3 3', ...DETAIL_PROPS })
      )
      break
    }

    case 'coffee-table': {
      const inset = Math.min(w, d) * 0.14
      children.push(
        el('rect', { key: 'top', x: -hw, y: -hd, width: w, height: d, rx: 40, fill, ...STROKE_PROPS }),
        el('rect', { key: 'panel', x: -hw + inset, y: -hd + inset, width: w - inset * 2, height: d - inset * 2, rx: 18, fill: sec, fillOpacity: 0.2, ...DETAIL_PROPS })
      )
      break
    }

    case 'desk': {
      const drwW = Math.min(w * 0.26, 360)
      children.push(
        el('rect', { key: 'top', x: -hw, y: -hd, width: w, height: d, rx: 18, fill, ...STROKE_PROPS }),
        el('line', { key: 'drw', x1: hw - drwW, y1: -hd + 30, x2: hw - drwW, y2: hd - 30, strokeDasharray: '4 3', ...DETAIL_PROPS }),
        el('circle', { key: 'grommet', cx: -hw + 140, cy: -hd + 110, r: 28, fill: sec, fillOpacity: 0.65, ...DETAIL_PROPS })
      )
      break
    }

    case 'nightstand': {
      children.push(
        el('rect', { key: 'body', x: -hw, y: -hd, width: w, height: d, rx: 18, fill, ...STROKE_PROPS }),
        el('line', { key: 'front', x1: -hw + 28, y1: hd - 42, x2: hw - 28, y2: hd - 42, ...DETAIL_PROPS }),
        el('circle', { key: 'knob', cx: 0, cy: hd - 20, r: 16, fill: sec, ...DETAIL_PROPS })
      )
      break
    }

    case 'wardrobe': {
      children.push(
        el('rect', { key: 'body', x: -hw, y: -hd, width: w, height: d, rx: 10, fill, ...STROKE_PROPS }),
        el('line', { key: 'rod', x1: -hw + 35, y1: 0, x2: hw - 35, y2: 0, ...DETAIL_PROPS }),
        el('line', { key: 'doorMid', x1: 0, y1: -hd, x2: 0, y2: hd, ...DETAIL_PROPS })
      )
      const ticks = Math.max(3, Math.floor(w / 180))
      for (let i = 1; i < ticks; i++) {
        const tx = -hw + (w * i) / ticks
        children.push(el('line', { key: `h${i}`, x1: tx, y1: -hd * 0.45, x2: tx, y2: hd * 0.45, ...DETAIL_PROPS }))
      }
      break
    }

    case 'bookshelf': {
      children.push(
        el('rect', { key: 'body', x: -hw, y: -hd, width: w, height: d, rx: 8, fill, ...STROKE_PROPS })
      )
      const cols = Math.max(3, Math.floor(w / 220))
      for (let i = 1; i < cols; i++) {
        const bx = -hw + (w * i) / cols
        children.push(el('line', { key: `div${i}`, x1: bx, y1: -hd, x2: bx, y2: hd, ...DETAIL_PROPS }))
      }
      children.push(
        el('line', { key: 'shelf', x1: -hw + 18, y1: hd * 0.25, x2: hw - 18, y2: hd * 0.25, ...DETAIL_PROPS })
      )
      break
    }

    case 'dresser': {
      const midY = hd - 38
      children.push(
        el('rect', { key: 'body', x: -hw, y: -hd, width: w, height: d, rx: 12, fill, ...STROKE_PROPS }),
        el('line', { key: 'mid', x1: 0, y1: -hd, x2: 0, y2: hd, ...DETAIL_PROPS }),
        el('line', { key: 'pullL', x1: -hw * 0.65, y1: midY, x2: -hw * 0.35, y2: midY, ...STROKE_PROPS }),
        el('line', { key: 'pullR', x1: hw * 0.35, y1: midY, x2: hw * 0.65, y2: midY, ...STROKE_PROPS })
      )
      break
    }

    case 'tv-console': {
      children.push(
        el('rect', { key: 'body', x: -hw, y: -hd, width: w, height: d, rx: 14, fill, ...STROKE_PROPS }),
        el('line', { key: 'l1', x1: -w / 6, y1: -hd, x2: -w / 6, y2: hd, ...DETAIL_PROPS }),
        el('line', { key: 'l2', x1: w / 6, y1: -hd, x2: w / 6, y2: hd, ...DETAIL_PROPS }),
        el('rect', { key: 'stand', x: -w * 0.14, y: -hd * 0.35, width: w * 0.28, height: d * 0.45, rx: 12, fill: sec, fillOpacity: 0.55, ...DETAIL_PROPS })
      )
      break
    }

    case 'kitchen-base': {
      children.push(
        el('rect', { key: 'body', x: -hw, y: -hd, width: w, height: d, fill, ...STROKE_PROPS }),
        el('line', { key: 'edge', x1: -hw, y1: hd - 40, x2: hw, y2: hd - 40, ...DETAIL_PROPS }),
        el('line', { key: 'door', x1: 0, y1: hd - 40, x2: 0, y2: hd, ...DETAIL_PROPS })
      )
      break
    }

    case 'kitchen-wall': {
      children.push(
        el('rect', { key: 'body', x: -hw, y: -hd, width: w, height: d, fill, fillOpacity: 0.45, strokeDasharray: '6 4', ...STROKE_PROPS }),
        el('line', { key: 'x1', x1: -hw, y1: -hd, x2: hw, y2: hd, strokeDasharray: '5 4', ...DETAIL_PROPS }),
        el('line', { key: 'x2', x1: hw, y1: -hd, x2: -hw, y2: hd, strokeDasharray: '5 4', ...DETAIL_PROPS })
      )
      break
    }

    case 'kitchen-tall': {
      children.push(
        el('rect', { key: 'body', x: -hw, y: -hd, width: w, height: d, fill, ...STROKE_PROPS }),
        el('line', { key: 'x1', x1: -hw, y1: -hd, x2: hw, y2: hd, ...DETAIL_PROPS }),
        el('line', { key: 'x2', x1: hw, y1: -hd, x2: -hw, y2: hd, ...DETAIL_PROPS })
      )
      break
    }

    case 'kitchen-island': {
      children.push(
        el('rect', { key: 'slab', x: -hw, y: -hd, width: w, height: d, rx: 14, fill, ...STROKE_PROPS }),
        el('line', { key: 'overhang', x1: -hw, y1: hd - Math.min(d * 0.28, 250), x2: hw, y2: hd - Math.min(d * 0.28, 250), strokeDasharray: '6 4', ...DETAIL_PROPS }),
        el('rect', { key: 'base', x: -hw + 50, y: -hd + 50, width: w - 100, height: d - Math.min(d * 0.28, 250) - 50, fill: sec, fillOpacity: 0.14, ...DETAIL_PROPS })
      )
      break
    }

    case 'fridge': {
      children.push(
        el('rect', { key: 'body', x: -hw, y: -hd, width: w, height: d, rx: 18, fill, ...STROKE_PROPS }),
        el('line', { key: 'door', x1: -hw, y1: hd - 70, x2: hw, y2: hd - 70, ...STROKE_PROPS }),
        el('line', { key: 'handle', x1: -hw + 80, y1: hd - 26, x2: -hw + 220, y2: hd - 26, strokeWidth: 2, stroke: sec, vectorEffect: 'non-scaling-stroke' }),
        el('line', { key: 'diag1', x1: -hw + 40, y1: -hd + 40, x2: hw - 40, y2: hd - 110, ...DETAIL_PROPS }),
        el('line', { key: 'diag2', x1: hw - 40, y1: -hd + 40, x2: -hw + 40, y2: hd - 110, ...DETAIL_PROPS })
      )
      break
    }

    case 'stove': {
      const bx = hw * 0.45
      const by = hd * 0.42
      const brLarge = Math.min(w, d) * 0.17
      const brSmall = brLarge * 0.72
      children.push(
        el('rect', { key: 'body', x: -hw, y: -hd, width: w, height: d, rx: 12, fill, ...STROKE_PROPS }),
        el('circle', { key: 'b1', cx: -bx, cy: -by, r: brLarge, fill: sec, fillOpacity: 0.65, ...STROKE_PROPS }),
        el('circle', { key: 'b2', cx: bx, cy: -by, r: brSmall, fill: sec, fillOpacity: 0.65, ...STROKE_PROPS }),
        el('circle', { key: 'b3', cx: -bx, cy: by * 0.65, r: brSmall, fill: sec, fillOpacity: 0.65, ...STROKE_PROPS }),
        el('circle', { key: 'b4', cx: bx, cy: by * 0.65, r: brLarge * 0.9, fill: sec, fillOpacity: 0.65, ...STROKE_PROPS }),
        el('line', { key: 'panel', x1: -hw, y1: hd - 70, x2: hw, y2: hd - 70, ...DETAIL_PROPS })
      )
      break
    }

    case 'dishwasher': {
      children.push(
        el('rect', { key: 'body', x: -hw, y: -hd, width: w, height: d, fill, ...STROKE_PROPS }),
        el('line', { key: 'door', x1: -hw, y1: hd - 55, x2: hw, y2: hd - 55, ...DETAIL_PROPS }),
        el('rect', { key: 'handle', x: -hw * 0.35, y: hd - 32, width: w * 0.35, height: 14, rx: 5, fill: sec, ...DETAIL_PROPS }),
        el('text', { key: 'lbl', x: 0, y: 18, textAnchor: 'middle', fontSize: Math.min(w, d) * 0.28, fill: STROKE, opacity: 0.55, fontFamily: 'var(--font-ui, sans-serif)' }, 'DW')
      )
      break
    }

    case 'washer': {
      const r = Math.min(w, d) * 0.32
      children.push(
        el('rect', { key: 'body', x: -hw, y: -hd, width: w, height: d, rx: 14, fill, ...STROKE_PROPS }),
        el('circle', { key: 'drum', cx: 0, cy: 20, r, fill: sec, fillOpacity: 0.28, ...STROKE_PROPS }),
        el('circle', { key: 'inner', cx: 0, cy: 20, r: r * 0.65, fill: 'none', strokeDasharray: '4 3', ...DETAIL_PROPS }),
        el('line', { key: 'top', x1: -hw, y1: -hd + 85, x2: hw, y2: -hd + 85, ...DETAIL_PROPS }),
        el('circle', { key: 'dial', cx: 0, cy: -hd + 42, r: 24, fill: sec, fillOpacity: 0.6, ...DETAIL_PROPS })
      )
      break
    }

    case 'kitchen-sink': {
      const basinW = w * 0.62
      const basinD = d * 0.62
      children.push(
        el('rect', { key: 'counter', x: -hw, y: -hd, width: w, height: d, rx: 10, fill, ...STROKE_PROPS }),
        el('rect', { key: 'basin', x: -hw + 55, y: -hd + 115, width: basinW, height: basinD, rx: 45, fill: sec, fillOpacity: 0.35, ...STROKE_PROPS }),
        el('circle', { key: 'drain', cx: -hw + 55 + basinW * 0.5, cy: -hd + 115 + basinD * 0.5, r: 26, fill: sec, ...DETAIL_PROPS }),
        el('line', { key: 'faucet', x1: -hw + 55 + basinW * 0.5, y1: -hd + 55, x2: -hw + 55 + basinW * 0.5, y2: -hd + 150, strokeWidth: 2, stroke: STROKE, vectorEffect: 'non-scaling-stroke' })
      )
      break
    }

    case 'bathroom-vanity': {
      const rx = Math.min(w * 0.34, 260)
      const ry = Math.min(d * 0.34, 175)
      children.push(
        el('rect', { key: 'counter', x: -hw, y: -hd, width: w, height: d, rx: 14, fill, ...STROKE_PROPS }),
        el('ellipse', { key: 'basin', cx: 0, cy: 20, rx, ry, fill: sec, fillOpacity: 0.85, ...STROKE_PROPS }),
        el('circle', { key: 'drain', cx: 0, cy: 20, r: 22, fill: STROKE, fillOpacity: 0.45 }),
        el('line', { key: 'faucet', x1: 0, y1: -hd + 45, x2: 0, y2: -hd + 135, strokeWidth: 2, stroke: STROKE, vectorEffect: 'non-scaling-stroke' })
      )
      break
    }

    case 'toilet': {
      const tankH = d * 0.28
      const bowlCy = -hd + tankH + (d - tankH) * 0.52
      children.push(
        el('rect', { key: 'tank', x: -hw * 0.92, y: -hd, width: w * 0.92, height: tankH, rx: 32, fill, ...STROKE_PROPS }),
        el('circle', { key: 'flush', cx: 0, cy: -hd + tankH * 0.5, r: 22, fill: sec, ...DETAIL_PROPS }),
        el('ellipse', { key: 'bowl', cx: 0, cy: bowlCy, rx: hw * 0.82, ry: (d - tankH) * 0.48, fill, ...STROKE_PROPS }),
        el('ellipse', { key: 'inner', cx: 0, cy: bowlCy + 12, rx: hw * 0.56, ry: (d - tankH) * 0.3, fill: sec, fillOpacity: 0.4, ...DETAIL_PROPS })
      )
      break
    }

    case 'bathtub': {
      const rim = Math.min(w, d) * 0.1
      children.push(
        el('rect', { key: 'outer', x: -hw, y: -hd, width: w, height: d, rx: 38, fill, ...STROKE_PROPS }),
        el('rect', { key: 'inner', x: -hw + rim, y: -hd + rim, width: w - rim * 2, height: d - rim * 2, rx: Math.min(w, d) * 0.32, fill: sec, fillOpacity: 0.22, ...STROKE_PROPS }),
        el('circle', { key: 'drain', cx: -hw + rim * 2.2, cy: 0, r: 28, fill: STROKE, fillOpacity: 0.45 }),
        el('line', { key: 'faucet', x1: -hw + 20, y1: 0, x2: -hw + rim + 60, y2: 0, strokeWidth: 2, stroke: STROKE, vectorEffect: 'non-scaling-stroke' })
      )
      break
    }

    case 'shower': {
      children.push(
        el('rect', { key: 'tray', x: -hw, y: -hd, width: w, height: d, rx: 14, fill, fillOpacity: 0.55, ...STROKE_PROPS }),
        el('line', { key: 'd1', x1: -hw, y1: -hd, x2: 0, y2: 0, ...DETAIL_PROPS }),
        el('line', { key: 'd2', x1: hw, y1: -hd, x2: 0, y2: 0, ...DETAIL_PROPS }),
        el('line', { key: 'd3', x1: -hw, y1: hd, x2: 0, y2: 0, ...DETAIL_PROPS }),
        el('line', { key: 'd4', x1: hw, y1: hd, x2: 0, y2: 0, ...DETAIL_PROPS }),
        el('circle', { key: 'drain', cx: 0, cy: 0, r: 34, fill: sec, fillOpacity: 0.75, ...STROKE_PROPS })
      )
      break
    }

    case 'floor-lamp': {
      const r = Math.min(hw, hd)
      children.push(
        el('circle', { key: 'shade', cx: 0, cy: 0, r, fill: sec, fillOpacity: 0.55, ...STROKE_PROPS }),
        el('line', { key: 's1', x1: -r, y1: 0, x2: r, y2: 0, ...DETAIL_PROPS }),
        el('line', { key: 's2', x1: 0, y1: -r, x2: 0, y2: r, ...DETAIL_PROPS }),
        el('circle', { key: 'bulb', cx: 0, cy: 0, r: r * 0.24, fill, ...STROKE_PROPS })
      )
      break
    }

    case 'rug': {
      const inset = Math.min(w, d) * 0.08
      children.push(
        el('rect', { key: 'outer', x: -hw, y: -hd, width: w, height: d, rx: 12, fill, fillOpacity: 0.42, strokeDasharray: '7 5', ...STROKE_PROPS }),
        el('rect', { key: 'border', x: -hw + inset, y: -hd + inset, width: w - inset * 2, height: d - inset * 2, rx: 6, fill: 'none', stroke: sec, strokeOpacity: 0.6, strokeWidth: 1, vectorEffect: 'non-scaling-stroke' })
      )
      break
    }

    case 'plant': {
      const potR = Math.min(hw, hd) * 0.46
      const leafR = Math.min(hw, hd) * 0.88
      children.push(
        el('circle', { key: 'pot', cx: 0, cy: 0, r: potR, fill: sec, fillOpacity: 0.85, ...STROKE_PROPS })
      )
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI * 2) / 6
        const lx = Math.cos(a) * leafR * 0.52
        const ly = Math.sin(a) * leafR * 0.52
        children.push(
          el('ellipse', {
            key: `lf${i}`,
            cx: lx,
            cy: ly,
            rx: leafR * 0.42,
            ry: leafR * 0.2,
            transform: `rotate(${(a * 180) / Math.PI} ${lx} ${ly})`,
            fill,
            fillOpacity: 0.82,
            ...DETAIL_PROPS
          })
        )
      }
      children.push(el('circle', { key: 'center', cx: 0, cy: 0, r: potR * 0.35, fill: '#3f5f3d', ...DETAIL_PROPS }))
      break
    }

    case 'tv': {
      children.push(
        el('rect', { key: 'screen', x: -hw, y: -hd, width: w, height: d, rx: 8, fill, ...STROKE_PROPS }),
        el('line', { key: 'bevel', x1: -hw + 25, y1: hd * 0.35, x2: hw - 25, y2: hd * 0.35, stroke: sec, strokeWidth: 1.5, vectorEffect: 'non-scaling-stroke' })
      )
      break
    }

    case 'mirror-standing': {
      children.push(
        el('rect', { key: 'frame', x: -hw, y: -hd, width: w, height: d, rx: 6, fill: sec, ...STROKE_PROPS }),
        el('rect', { key: 'glass', x: -hw + 18, y: -hd + 10, width: Math.max(10, w - 36), height: Math.max(8, d - 20), fill, ...DETAIL_PROPS }),
        el('line', { key: 'sheen', x1: -hw * 0.35, y1: hd, x2: hw * 0.35, y2: -hd, ...DETAIL_PROPS })
      )
      break
    }

    case 'box': {
      children.push(
        el('rect', { key: 'body', x: -hw, y: -hd, width: w, height: d, rx: 8, fill, fillOpacity: 0.72, ...STROKE_PROPS }),
        el('line', { key: 'x1', x1: -hw, y1: -hd, x2: hw, y2: hd, ...DETAIL_PROPS }),
        el('line', { key: 'x2', x1: hw, y1: -hd, x2: -hw, y2: hd, ...DETAIL_PROPS })
      )
      break
    }
  }

  return el('g', { 'data-furniture-preset': item.preset }, ...children)
}
