import { MAX_PAGE_TEXT, type DocumentSection } from '../../shared/types'

export interface PdfTextItem {
  str: string
  transform: number[]
  hasEOL?: boolean
  width: number
  height: number
}

export function pageText(items: readonly PdfTextItem[]): string {
  let text = ''
  let last: PdfTextItem | undefined
  for (const item of items) {
    if (last && !text.endsWith('\n')) {
      const lineChanged =
        Math.abs(item.transform[5]! - last.transform[5]!) > Math.max(2, last.height * 0.35)
      text += lineChanged ? '\n' : ' '
    }
    text += item.str
    if (item.hasEOL) text += '\n'
    last = item
    if (text.length >= MAX_PAGE_TEXT) break
  }
  return text.trim().slice(0, MAX_PAGE_TEXT)
}

export function pageHeadings(
  items: readonly PdfTextItem[],
  page: number,
  height: number
): DocumentSection[] {
  const sizes = items
    .filter((item) => item.str.trim().length > 3)
    .map((item) => ({
      size: Math.hypot(item.transform[2]!, item.transform[3]!),
      weight: item.str.length
    }))
    .sort((a, b) => a.size - b.size)
  let remaining = sizes.reduce((sum, entry) => sum + entry.weight, 0) / 2
  const body = sizes.find((entry) => {
    remaining -= entry.weight
    return remaining <= 0
  })?.size ?? 0
  if (!body) return []

  const lines: { text: string; size: number; y: number }[] = []
  for (const item of items) {
    const text = item.str.trim()
    const size = Math.hypot(item.transform[2]!, item.transform[3]!)
    if (!text || size < body * 1.25) continue
    const previous = lines.at(-1)
    if (
      previous &&
      Math.abs(previous.y - item.transform[5]!) < 2 &&
      Math.abs(previous.size - size) < 1
    ) {
      previous.text += ` ${text}`
    } else {
      lines.push({ text, size, y: item.transform[5]! })
    }
  }

  return lines
    .filter((line) => line.text.length >= 3 && line.text.length <= 160 && !/^\d+$/.test(line.text))
    .slice(0, 30)
    .map((line, index) => ({
      id: `heading-${page}-${index}`,
      title: line.text,
      page,
      depth: line.size >= body * 1.7 ? 0 : 1,
      top: Math.max(0, height - line.y - line.size)
    }))
}

export function extractQueryWords(query: string): string[] {
  const words = query
    .slice(0, 300)
    .toLocaleLowerCase()
    .match(/[\p{L}\p{N}_]+/gu)
  if (!words) return []
  return [...new Set(words)].slice(0, 12)
}
