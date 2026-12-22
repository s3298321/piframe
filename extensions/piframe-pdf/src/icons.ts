/** Compact inline SVG icons for the PDF viewer toolbar and cards. */

export type PdfIconName =
  | 'chevronUp'
  | 'chevronDown'
  | 'minus'
  | 'plus'
  | 'fitWidth'
  | 'search'
  | 'close'
  | 'warning'
  | 'folderOpen'
  | 'moreHorizontal'
  | 'printer'

export function createIcon(name: PdfIconName, size = 15): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const addPath = (d: string): void => {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', d)
    svg.appendChild(path)
  }

  const addCircle = (cx: string, cy: string, r: string): void => {
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
    circle.setAttribute('cx', cx)
    circle.setAttribute('cy', cy)
    circle.setAttribute('r', r)
    svg.appendChild(circle)
  }

  switch (name) {
    case 'chevronUp':
      addPath('M18 15l-6-6-6 6')
      break
    case 'chevronDown':
      addPath('M6 9l6 6 6-6')
      break
    case 'minus':
      addPath('M5 12h14')
      break
    case 'plus':
      addPath('M12 5v14')
      addPath('M5 12h14')
      break
    case 'fitWidth':
      addPath('M3 5v14')
      addPath('M21 5v14')
      addPath('M7 12h10')
      addPath('M10 9l-3 3 3 3')
      addPath('M14 9l3 3-3 3')
      break
    case 'search':
      addCircle('11', '11', '7')
      addPath('M21 21l-4.35-4.35')
      break
    case 'close':
      addPath('M18 6L6 18')
      addPath('M6 6l12 12')
      break
    case 'warning':
      addPath('M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z')
      addPath('M12 9v4')
      addPath('M12 17h.01')
      break
    case 'folderOpen':
      addPath('M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1')
      addPath('M3 10h18l-1.5 9a2 2 0 0 1-2 1.7H6.5a2 2 0 0 1-2-1.7L3 10z')
      break
    case 'moreHorizontal':
      addCircle('12', '12', '1')
      addCircle('19', '12', '1')
      addCircle('5', '12', '1')
      break
    case 'printer':
      addPath('M6 9V2h12v7')
      addPath('M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2')
      addPath('M6 14h12v8H6z')
      break
  }

  return svg
}
