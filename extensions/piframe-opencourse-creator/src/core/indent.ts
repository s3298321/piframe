/** Detects indentation unit from file contents, falling back to the language default. */
export function detectIndentUnit(text: string, fallback = '    '): string {
  const lines = text.split(/\r?\n/)
  let tabLines = 0
  const spaceWidths = new Map<number, number>()
  let prevSpaces = 0

  for (const line of lines) {
    if (!line.trim()) continue
    if (line.startsWith('\t')) {
      tabLines += 1
      prevSpaces = 0
      continue
    }
    const match = /^( +)/.exec(line)
    const count = match ? match[1]!.length : 0
    const diff = Math.abs(count - prevSpaces)
    if (diff >= 2 && diff <= 8 && diff % 2 === 0) {
      spaceWidths.set(diff, (spaceWidths.get(diff) ?? 0) + 1)
    } else if (count >= 2 && count <= 8 && count % 2 === 0 && prevSpaces === 0) {
      spaceWidths.set(count, (spaceWidths.get(count) ?? 0) + 1)
    }
    prevSpaces = count
  }

  if (tabLines > 0 && spaceWidths.size === 0) return '\t'
  let bestWidth = 0
  let bestCount = 0
  for (const [width, count] of spaceWidths.entries()) {
    if (count > bestCount || (count === bestCount && width < bestWidth)) {
      bestWidth = width
      bestCount = count
    }
  }
  if (bestWidth > 0) return ' '.repeat(bestWidth)
  return fallback
}
