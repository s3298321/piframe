/** Compact inline SVG icons for the SVG viewer header, toolbar, and state cards. */

export type SvgIconName =
  | 'image'
  | 'code'
  | 'minus'
  | 'plus'
  | 'fit'
  | 'checkerboard'
  | 'sun'
  | 'moon'
  | 'copy'
  | 'check'
  | 'warning'
  | 'moreHorizontal'

export function createIcon(name: SvgIconName, size = 15): SVGSVGElement {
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

  const addRect = (
    x: string,
    y: string,
    width: string,
    height: string,
    extra?: Record<string, string>
  ): void => {
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
    rect.setAttribute('x', x)
    rect.setAttribute('y', y)
    rect.setAttribute('width', width)
    rect.setAttribute('height', height)
    if (extra) {
      for (const [key, value] of Object.entries(extra)) {
        rect.setAttribute(key, value)
      }
    }
    svg.appendChild(rect)
  }

  const addCircle = (cx: string, cy: string, r: string): void => {
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
    circle.setAttribute('cx', cx)
    circle.setAttribute('cy', cy)
    circle.setAttribute('r', r)
    svg.appendChild(circle)
  }

  switch (name) {
    case 'image':
      addRect('3', '3', '18', '18', { rx: '2', ry: '2' })
      addCircle('8.5', '8.5', '1.5')
      addPath('M21 15l-5-5L5 21')
      break
    case 'code':
      addPath('M16 18l6-6-6-6')
      addPath('M8 6l-6 6 6 6')
      break
    case 'minus':
      addPath('M5 12h14')
      break
    case 'plus':
      addPath('M12 5v14')
      addPath('M5 12h14')
      break
    case 'fit':
      addPath('M4 9V4h5')
      addPath('M20 9V4h-5')
      addPath('M4 15v5h5')
      addPath('M20 15v5h-5')
      break
    case 'checkerboard':
      addRect('3', '3', '18', '18', { rx: '2', ry: '2' })
      addRect('4', '4', '8', '8', { fill: 'currentColor', stroke: 'none', opacity: '0.55' })
      addRect('12', '12', '8', '8', { fill: 'currentColor', stroke: 'none', opacity: '0.55' })
      break
    case 'sun':
      addCircle('12', '12', '4')
      addPath('M12 2v2')
      addPath('M12 20v2')
      addPath('M4.93 4.93l1.41 1.41')
      addPath('M17.66 17.66l1.41 1.41')
      addPath('M2 12h2')
      addPath('M20 12h2')
      addPath('M6.34 17.66l-1.41 1.41')
      addPath('M19.07 4.93l-1.41 1.41')
      break
    case 'moon':
      addPath('M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z')
      break
    case 'copy':
      addRect('9', '9', '13', '13', { rx: '2', ry: '2' })
      addPath('M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1')
      break
    case 'check':
      addPath('M20 6L9 17l-5-5')
      break
    case 'warning':
      addPath(
        'M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z'
      )
      addPath('M12 9v4')
      addPath('M12 17h.01')
      break
    case 'moreHorizontal':
      addCircle('12', '12', '1')
      addCircle('19', '12', '1')
      addCircle('5', '12', '1')
      break
  }

  return svg
}
