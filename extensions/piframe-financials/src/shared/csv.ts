/**
 * Zero-dependency RFC-4180 & semicolon CSV codec + UTF-8/CP1252 byte decoder.
 */

export function decodeTextBytes(
  bytes: Uint8Array,
  encoding: 'utf-8' | 'windows-1252' = 'utf-8'
): string {
  const decoder = new TextDecoder(encoding === 'windows-1252' ? 'windows-1252' : 'utf-8')
  let text = decoder.decode(bytes)
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1)
  }
  return text
}

export function parseCsv(input: string, delimiter = ','): string[][] {
  let text = input
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1)
  }
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let i = 0
  const len = text.length

  while (i < len) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < len && text[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        inQuotes = false
        i += 1
        continue
      }
      field += ch
      i += 1
      continue
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true
      i += 1
      continue
    }
    if (ch === delimiter) {
      row.push(field)
      field = ''
      i += 1
      continue
    }
    if (ch === '\r') {
      row.push(field)
      field = ''
      rows.push(row)
      row = []
      if (i + 1 < len && text[i + 1] === '\n') {
        i += 2
      } else {
        i += 1
      }
      continue
    }
    if (ch === '\n') {
      row.push(field)
      field = ''
      rows.push(row)
      row = []
      i += 1
      continue
    }

    field += ch
    i += 1
  }

  if (inQuotes || field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }

  // Drop trailing single empty line caused by final newline
  while (
    rows.length > 0 &&
    rows[rows.length - 1].length === 1 &&
    rows[rows.length - 1][0] === ''
  ) {
    rows.pop()
  }

  return rows
}

export function parseCsvObjects(
  input: string,
  delimiter = ','
): Array<Record<string, string>> {
  const rows = parseCsv(input, delimiter)
  if (rows.length === 0) return []
  const headers = rows[0].map((h) => h.trim())
  const out: Array<Record<string, string>> = []
  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r]
    if (cells.length === 1 && cells[0].trim() === '') continue
    const obj: Record<string, string> = {}
    for (let c = 0; c < headers.length; c++) {
      const key = headers[c]
      if (!key) continue
      obj[key] = cells[c] ?? ''
    }
    out.push(obj)
  }
  return out
}

function escapeCsvCell(value: unknown, delimiter: string): string {
  if (value === null || value === undefined) return ''
  const str = String(value)
  if (
    str.includes(delimiter) ||
    str.includes('"') ||
    str.includes('\n') ||
    str.includes('\r')
  ) {
    return `"${str.replaceAll('"', '""')}"`
  }
  return str
}

export function serializeCsv(
  headers: string[],
  rows: Array<Record<string, unknown>>,
  delimiter = ','
): string {
  const lines: string[] = [headers.map((h) => escapeCsvCell(h, delimiter)).join(delimiter)]
  for (const row of rows) {
    lines.push(headers.map((h) => escapeCsvCell(row[h], delimiter)).join(delimiter))
  }
  return `${lines.join('\n')}\n`
}
