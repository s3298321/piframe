/**
 * Canonical 24×24 stroke SVG icon registry for piframe and all extensions.
 * Pure shape descriptors allow both React and vanilla DOM layers to render
 * identical crisp SVGs (`stroke-width: 1.7`) with zero `innerHTML`.
 */

export interface IconShape {
  readonly tag: 'path' | 'circle' | 'rect' | 'line' | 'polyline' | 'polygon'
  readonly attrs: Readonly<Record<string, string>>
}

const p = (d: string, extra?: Record<string, string>): IconShape => ({
  tag: 'path',
  attrs: extra ? { d, ...extra } : { d }
})
const c = (cx: string, cy: string, r: string, extra?: Record<string, string>): IconShape => ({
  tag: 'circle',
  attrs: extra ? { cx, cy, r, ...extra } : { cx, cy, r }
})
const r = (
  x: string,
  y: string,
  width: string,
  height: string,
  extra?: Record<string, string>
): IconShape => ({
  tag: 'rect',
  attrs: extra ? { x, y, width, height, ...extra } : { x, y, width, height }
})

export const ICON_REGISTRY = {
  upload: [p('M12 16V3m-5 5 5-5 5 5M4 16v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4')],
  download: [p('M12 3v13m-5-5 5 5 5-5M4 16v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4')],
  plus: [p('M12 5v14M5 12h14')],
  minus: [p('M5 12h14')],
  save: [
    p('M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12l4 4v12a2 2 0 0 1-2 2Z'),
    p('M7 3v6h10V3M7 21v-8h10v8')
  ],
  edit: [p('m16 3 5 5-12 12-6 1 1-6L16 3Zm-3 3 5 5')],
  eye: [p('M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12Z'), c('12', '12', '3')],
  eyeOff: [
    p('M3 3l18 18'),
    p('M10.6 10.6a3 3 0 0 0 4.2 4.2'),
    p('M9.9 5.2A10.6 10.6 0 0 1 12 5c7 0 10 7 10 7a17.5 17.5 0 0 1-3.2 4.3'),
    p('M6.6 6.6C4 8.4 2 12 2 12s3 7 10 7c1.6 0 3-.3 4.3-.9')
  ],
  refresh: [p('M20 7v5h-5M4 17v-5h5M6 6a8 8 0 0 1 13 2l1 4M4 12l1 4a8 8 0 0 0 13 2')],
  play: [p('m7 3 14 9-14 9V3Z')],
  playFilled: [{ tag: 'polygon', attrs: { points: '7 4 20 12 7 20 7 4', fill: 'currentColor', stroke: 'none' } }],
  stop: [r('5', '5', '14', '14', { rx: '1.5' })],
  stopFilled: [r('6', '6', '12', '12', { rx: '2', fill: 'currentColor', stroke: 'none' })],
  restart: [p('M21 12a9 9 0 1 1-9-9 9.7 9.7 0 0 1 6.7 2.7L21 8'), p('M21 3v5h-5')],
  reset: [p('M3 12a9 9 0 1 0 9-9 9.7 9.7 0 0 0-6.7 2.7L3 8'), p('M3 3v5h5')],
  power: [p('M18.36 6.64a9 9 0 1 1-12.73 0'), p('M12 2v10')],
  up: [p('M12 20V4m-6 6 6-6 6 6')],
  down: [p('M12 4v16m-6-6 6 6 6-6')],
  left: [p('M20 12H4m6-6-6 6 6 6')],
  right: [p('M4 12h16m-6-6 6 6-6 6')],
  chevronUp: [p('m18 15-6-6-6 6')],
  chevronDown: [p('m6 9 6 6 6-6')],
  chevronLeft: [p('m15 18-6-6 6-6')],
  chevronRight: [p('m9 5 7 7-7 7')],
  rectangle: [r('3', '5', '18', '14', { rx: '1' })],
  circle: [c('12', '12', '8')],
  diagonalArrow: [p('M4 20 20 4m-9 0h9v9')],
  undo: [p('m8 4-5 5 5 5M3 9h10a7 7 0 0 1 7 7v3')],
  redo: [p('m16 4 5 5-5 5m5-5h-10a7 7 0 0 0-7 7v3')],
  resize: [p('m5 19 14-14m-7 14 7-7')],
  eraser: [
    p('m7 21-4.3-4.3a2.4 2.4 0 0 1 0-3.4l9.6-9.6a2.4 2.4 0 0 1 3.4 0l5.6 5.6a2.4 2.4 0 0 1 0 3.4L13 21M22 21H7M5 11l9 9')
  ],
  notebook: [r('5', '3', '15', '18', { rx: '2' }), p('M2 7h4M2 12h4M2 17h4M10 8h6M10 12h6')],
  check: [p('m5 12 4 4L19 6')],
  close: [p('m6 6 12 12M6 18 18 6')],
  trash: [p('M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7')],
  folder: [p('M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z')],
  globe: [c('12', '12', '9'), p('M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18')],
  folderOpen: [
    p('m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2')
  ],
  folderPlus: [
    p('M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z'),
    p('M12 11v6M9 14h6')
  ],
  page: [
    p('M8 3h6l6 6v10a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z'),
    p('M14 3v6h6M3 8h3M3 12h3M3 16h3M10 13h6M10 17h4')
  ],
  file: [p('M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6Z'), p('M14 3v6h6')],
  filePlus: [
    p('M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6Z'),
    p('M14 3v6h6M12 12v6M9 15h6')
  ],
  warning: [p('M12 3 2 20h20L12 3Z'), p('M12 10v4m0 3h.01')],
  fileText: [
    p('M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6Z'),
    p('M14 3v6h6M9 13h6M9 17h6')
  ],
  fileCode: [
    p('M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6Z'),
    p('M14 3v6h6'),
    p('m10 12-2 2 2 2m4-4 2 2-2 2')
  ],
  code: [p('m16 18 6-6-6-6M8 6l-6 6 6 6')],
  image: [r('3', '3', '18', '18', { rx: '2' }), c('9', '9', '2'), p('m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21')],
  audio: [p('M9 18V5l12-2v13'), c('6', '18', '3'), c('18', '16', '3')],
  video: [p('m22 8-6 4 6 4V8Z'), r('2', '6', '14', '12', { rx: '2' })],
  calendar: [
    r('3', '4', '18', '18', { rx: '2' }),
    p('M16 2v4M8 2v4M3 10h18')
  ],
  clock: [
    c('12', '12', '9'),
    p('M12 7v5l3 2')
  ],
  archive: [r('2', '3', '20', '5', { rx: '1' }), p('M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4')],
  table: [r('3', '3', '18', '18', { rx: '2' }), p('M3 9h18M3 15h18M12 3v18')],
  settings: [p('m9 3-1 3-3 1-2 5 2 5 3 1 1 3h6l1-3 3-1 2-5-2-5-3-1-1-3H9Z'), c('12', '12', '3')],
  connect: [p('m9 15 6-6M8 16l-2 2a3 3 0 0 1-4-4l4-4a3 3 0 0 1 4 0m4-2 2-2a3 3 0 0 1 4 4l-4 4a3 3 0 0 1-4 0')],
  paperclip: [
    p(
      'm21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48'
    )
  ],
  disconnect: [p('m3 3 18 18M8 16l-2 2a3 3 0 0 1-4-4l3-3M16 8l2-2a3 3 0 0 1 4 4l-3 3M9 15l2-2m2-2 2-2')],
  signIn: [p('M14 3h5a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-5M3 12h12m-4-4 4 4-4 4')],
  signOut: [p('M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h5M9 12h12m-4-4 4 4-4 4')],
  mail: [r('3', '5', '18', '14', { rx: '2' }), p('m3 6 9 7 9-7')],
  key: [c('8', '8', '5'), p('m12 12 9 9m-3-3 3-3m-6 0 3-3')],
  lock: [r('4', '10', '16', '11', { rx: '2' }), p('M8 10V7a4 4 0 0 1 8 0v3M12 14v3')],
  unlock: [r('4', '10', '16', '11', { rx: '2' }), p('M8 10V7a4 4 0 0 1 7.4-2.1M12 14v3')],
  book: [p('M4 19V5a2 2 0 0 1 2-2h14v18H6a2 2 0 0 1 0-4h14M8 7h8M8 11h6')],
  review: [r('7', '7', '14', '14', { rx: '2' }), p('M17 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h2m4-3 2 2 4-4')],
  terminal: [r('3', '4', '18', '16', { rx: '2' }), p('m7 8 4 4-4 4m6 0h4')],
  copy: [r('9', '9', '13', '13', { rx: '2' }), p('M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1')],
  clipboard: [
    r('8', '2', '8', '4', { rx: '1', ry: '1' }),
    p('M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2')
  ],
  externalLink: [p('M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14 21 3')],
  puzzle: [
    p('M19.4 14.6a2 2 0 0 1-1.4 3.4H15v-1.5a1.5 1.5 0 0 0-3 0V18H6a2 2 0 0 1-2-2v-3.5h1.5a1.5 1.5 0 0 0 0-3H4V6a2 2 0 0 1 2-2h3.5v1.5a1.5 1.5 0 0 0 3 0V4H16a2 2 0 0 1 2 2v3.5h-1.5a1.5 1.5 0 0 0 0 3H18c.5 0 1 .2 1.4.6Z')
  ],
  search: [c('11', '11', '7'), p('m20 20-3.5-3.5')],
  server: [r('3', '4', '18', '6', { rx: '1.5' }), r('3', '14', '18', '6', { rx: '1.5' }), p('M7 7h.01M7 17h.01')],
  sparkles: [
    p('M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3ZM19 16l.9 2.1L22 19l-2.1.9L19 22l-.9-2.1L16 19l2.1-.9L19 16Z')
  ],
  palette: [
    c('13.5', '6.5', '.75', { fill: 'currentColor' }),
    c('17.5', '10.5', '.75', { fill: 'currentColor' }),
    c('8.5', '7.5', '.75', { fill: 'currentColor' }),
    c('6.5', '12.5', '.75', { fill: 'currentColor' }),
    p('M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.93 0 1.65-.75 1.65-1.69 0-.44-.18-.84-.44-1.12-.29-.29-.44-.65-.44-1.13a1.64 1.64 0 0 1 1.67-1.67h2c3.05 0 5.56-2.5 5.56-5.55C22 6.01 17.46 2 12 2Z')
  ],
  info: [c('12', '12', '9'), p('M12 16v-4m0-4h.01')],
  moreVertical: [
    c('12', '5', '1.4', { fill: 'currentColor', stroke: 'none' }),
    c('12', '12', '1.4', { fill: 'currentColor', stroke: 'none' }),
    c('12', '19', '1.4', { fill: 'currentColor', stroke: 'none' })
  ],
  moreHorizontal: [
    c('5', '12', '1.4', { fill: 'currentColor', stroke: 'none' }),
    c('12', '12', '1.4', { fill: 'currentColor', stroke: 'none' }),
    c('19', '12', '1.4', { fill: 'currentColor', stroke: 'none' })
  ],
  keyboard: [r('2', '5', '20', '14', { rx: '2' }), p('M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M9 13h6')],
  filter: [p('M3 5h18l-7 8v5l-4 2v-7L3 5Z')],
  filterOff: [p('M3 5h18l-7 8v5l-4 2v-7L3 5Z'), p('M4 20 20 4')],
  sortAsc: [p('M12 19V5'), p('m7 10 5-5 5 5')],
  sortDesc: [p('M12 5v14'), p('m7 14 5 5 5-5')],
  fitWidth: [p('M3 5v14M21 5v14M7 12h10m-7-3-3 3 3 3m4-6 3 3-3 3')],
  fit: [p('M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5')],
  printer: [
    p('M6 9V2h12v7'),
    p('M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2'),
    p('M6 14h12v8H6z')
  ],
  checkerboard: [
    r('3', '3', '18', '18', { rx: '2', ry: '2' }),
    r('4', '4', '8', '8', { fill: 'currentColor', stroke: 'none', opacity: '0.55' }),
    r('12', '12', '8', '8', { fill: 'currentColor', stroke: 'none', opacity: '0.55' })
  ],
  sun: [
    c('12', '12', '4'),
    p('M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41')
  ],
  moon: [p('M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z')],
  selectAll: [r('3', '3', '18', '18', { rx: '2' }), p('m7 12 3 3 7-7')],
  unselectAll: [r('3', '3', '18', '18', { rx: '2' })],
  panelLeft: [r('3', '3', '18', '18', { rx: '2' }), p('M9 3v18')]
} as const satisfies Record<string, readonly IconShape[]>

export type IconName = keyof typeof ICON_REGISTRY

export function isIconName(name: string | undefined): name is IconName {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(ICON_REGISTRY, name)
}
