/** Detect whether a source buffer uses tabs or N spaces for indentation. */
export function detectIndentUnit(doc: string): string | null {
  let tabs = 0
  let spaces = 0
  let minSpaces = Infinity

  for (const line of doc.split('\n')) {
    if (!line.trim()) continue
    if (line.startsWith('\t')) {
      tabs++
      continue
    }
    const match = /^( +)\S/.exec(line)
    if (match) {
      spaces++
      const count = match[1]!.length
      if (count >= 2 && count <= 8 && count < minSpaces) {
        minSpaces = count
      }
    }
  }

  if (tabs === 0 && spaces === 0) return null
  if (tabs > spaces) return '\t'
  return Number.isFinite(minSpaces) ? ' '.repeat(minSpaces) : null
}
