/**
 * Normalizes a DOM Selection into clean text for "Ask about this" quoting,
 * preserving KaTeX MathML TeX annotations when formulas are selected.
 */
export const MAX_QUOTE_CHARS = 4_000

export function quoteSelectionText(selection: Selection | null): string {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return ''
  const range = selection.getRangeAt(0)
  const fragment = range.cloneContents()

  // Replace <math> elements with their original TeX annotation when available.
  const mathEls = Array.from(fragment.querySelectorAll('math'))
  for (const math of mathEls) {
    const annotation = math.querySelector('annotation[encoding="application/x-tex"]')
    const tex = annotation?.textContent?.trim()
    if (tex) {
      const display = math.getAttribute('display') === 'block'
      const textNode = fragment.ownerDocument.createTextNode(display ? `$$${tex}$$` : `$${tex}$`)
      math.replaceWith(textNode)
    }
  }

  const raw = (fragment.textContent ?? selection.toString()).replace(/\r\n/g, '\n').trim()
  return raw.slice(0, MAX_QUOTE_CHARS)
}
