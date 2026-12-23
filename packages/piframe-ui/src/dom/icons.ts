import { ICON_REGISTRY, type IconName } from '../icons/registry.js'

const SVG_NS = 'http://www.w3.org/2000/svg'

export interface CreateIconOptions {
  size?: number
  className?: string
  strokeWidth?: number
}

/** Create a crisp 24×24 `<svg>` element from the canonical `@piframe/ui` icon registry. */
export function createIcon(name: IconName, options: CreateIconOptions = {}): SVGSVGElement {
  const { size = 14, className, strokeWidth = 1.7 } = options
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('class', className ? `pf-icon ${className}` : 'pf-icon')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', String(strokeWidth))
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')

  for (const shape of ICON_REGISTRY[name]) {
    const node = document.createElementNS(SVG_NS, shape.tag)
    for (const [k, v] of Object.entries(shape.attrs)) {
      node.setAttribute(k, v)
    }
    svg.appendChild(node)
  }

  return svg
}
