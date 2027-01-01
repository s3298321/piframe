/**
 * Plain-text / Markdown extractor for Office files (`.docx`, `.doc`, `.xlsx`, `.xls`).
 * Consumed by pi's context-isolated `read` tool so the agent can inspect in-context
 * Office documents and spreadsheets without raw binary noise.
 */

import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import type { SpreadsheetSheetData, SpreadsheetWorkbookData } from '../../../shared/types'
import {
  type HtmlElementNode,
  type HtmlNode,
  parseHtmlFragment,
  readDocxBuffer
} from './docx-reader'
import { convertDocToDocxBuffer } from './legacy-doc'
import { formatA1, parseA1, readXlsBuffer, readXlsxBuffer } from './spreadsheet-io'

export const MAX_OFFICE_FILE_BYTES = 50 * 1024 * 1024

function inlineNodesToMarkdown(nodes: HtmlNode[]): string {
  let out = ''
  for (const node of nodes) {
    if (node.kind === 'text') {
      out += node.text
      continue
    }
    const tag = node.tag.toLowerCase()
    if (tag === 'br') {
      out += '\n'
    } else if (tag === 'img') {
      const alt = node.attrs.alt?.trim()
      out += alt && alt.length > 0 ? `[image: ${alt}]` : '[image]'
    } else if (tag === 'a') {
      const label = inlineNodesToMarkdown(node.children).trim()
      const href = node.attrs.href?.trim()
      out += href && label.length > 0 ? `[${label}](${href})` : label
    } else if (tag === 'code') {
      out += `\`${inlineNodesToMarkdown(node.children)}\``
    } else if (tag === 'strong' || tag === 'b') {
      const inner = inlineNodesToMarkdown(node.children)
      out += inner.length > 0 ? `**${inner}**` : ''
    } else if (tag === 'em' || tag === 'i') {
      const inner = inlineNodesToMarkdown(node.children)
      out += inner.length > 0 ? `*${inner}*` : ''
    } else {
      out += inlineNodesToMarkdown(node.children)
    }
  }
  return out
}

function escapePipeCell(text: string): string {
  return text.replaceAll('|', '\\|').replace(/\r?\n/g, ' ').trim()
}

function tableElementToMarkdown(tableEl: HtmlElementNode): string {
  const trs: HtmlElementNode[] = []
  for (const child of tableEl.children) {
    if (child.kind !== 'element') {
      continue
    }
    const tag = child.tag.toLowerCase()
    if (tag === 'tr') {
      trs.push(child)
    } else if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
      for (const grand of child.children) {
        if (grand.kind === 'element' && grand.tag.toLowerCase() === 'tr') {
          trs.push(grand)
        }
      }
    }
  }

  const rows: string[][] = []
  let maxCols = 0

  for (const tr of trs) {
    const rowCells: string[] = []
    for (const cell of tr.children) {
      if (cell.kind !== 'element') {
        continue
      }
      const cTag = cell.tag.toLowerCase()
      if (cTag !== 'td' && cTag !== 'th') {
        continue
      }
      const text = escapePipeCell(inlineNodesToMarkdown(cell.children))
      rowCells.push(text)
      const colspan = Number.parseInt(cell.attrs.colspan ?? '1', 10)
      if (Number.isInteger(colspan) && colspan > 1) {
        for (let k = 1; k < colspan; k += 1) {
          rowCells.push('')
        }
      }
    }
    if (rowCells.length > 0) {
      maxCols = Math.max(maxCols, rowCells.length)
      rows.push(rowCells)
    }
  }

  if (rows.length === 0 || maxCols === 0) {
    return ''
  }

  const padRow = (r: string[]): string[] => {
    const copy = [...r]
    while (copy.length < maxCols) {
      copy.push('')
    }
    return copy
  }

  const header = padRow(rows[0]!)
  const lines: string[] = [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`
  ]

  for (let i = 1; i < rows.length; i += 1) {
    lines.push(`| ${padRow(rows[i]!).join(' | ')} |`)
  }
  return lines.join('\n')
}

function listElementToMarkdown(listEl: HtmlElementNode, ordered: boolean, depth: number): string {
  const lines: string[] = []
  const indent = '  '.repeat(depth)
  let index = 1

  for (const child of listEl.children) {
    if (child.kind !== 'element' || child.tag.toLowerCase() !== 'li') {
      continue
    }

    const prefix = ordered ? `${index}. ` : '- '
    index += 1

    const itemTextParts: string[] = []
    const nestedBlocks: string[] = []

    for (const liChild of child.children) {
      if (liChild.kind === 'element') {
        const subTag = liChild.tag.toLowerCase()
        if (subTag === 'ul') {
          nestedBlocks.push(listElementToMarkdown(liChild, false, depth + 1))
          continue
        }
        if (subTag === 'ol') {
          nestedBlocks.push(listElementToMarkdown(liChild, true, depth + 1))
          continue
        }
        if (subTag === 'p') {
          const text = inlineNodesToMarkdown(liChild.children).trim()
          if (text.length > 0) {
            itemTextParts.push(text)
          }
          continue
        }
      }
      const text = inlineNodesToMarkdown([liChild]).trim()
      if (text.length > 0) {
        itemTextParts.push(text)
      }
    }

    lines.push(`${indent}${prefix}${itemTextParts.join(' ')}`)
    for (const nested of nestedBlocks) {
      if (nested.length > 0) {
        lines.push(nested)
      }
    }
  }

  return lines.join('\n')
}

function nodesToMarkdown(nodes: HtmlNode[]): string {
  const blocks: string[] = []

  const walk = (items: HtmlNode[]): void => {
    for (const node of items) {
      if (node.kind === 'text') {
        const text = node.text.trim()
        if (text.length > 0) {
          blocks.push(text)
        }
        continue
      }

      const tag = node.tag.toLowerCase()
      if (/^h[1-6]$/.test(tag)) {
        const level = Number.parseInt(tag[1]!, 10)
        const text = inlineNodesToMarkdown(node.children).trim()
        if (text.length > 0) {
          blocks.push(`${'#'.repeat(level)} ${text}`)
        }
      } else if (tag === 'p') {
        const text = inlineNodesToMarkdown(node.children).trim()
        if (text.length > 0) {
          blocks.push(text)
        }
      } else if (tag === 'blockquote') {
        const innerMd = nodesToMarkdown(node.children)
        if (innerMd.length > 0) {
          const quoted = innerMd
            .split('\n')
            .map((line) => (line.trim().length > 0 ? `> ${line}` : '>'))
            .join('\n')
          blocks.push(quoted)
        }
      } else if (tag === 'hr') {
        blocks.push('---')
      } else if (tag === 'ul') {
        const md = listElementToMarkdown(node, false, 0)
        if (md.length > 0) {
          blocks.push(md)
        }
      } else if (tag === 'ol') {
        const md = listElementToMarkdown(node, true, 0)
        if (md.length > 0) {
          blocks.push(md)
        }
      } else if (tag === 'table') {
        const md = tableElementToMarkdown(node)
        if (md.length > 0) {
          blocks.push(md)
        }
      } else if (tag === 'pre') {
        const codeText = inlineNodesToMarkdown(node.children)
        blocks.push(`\`\`\`\n${codeText}\n\`\`\``)
      } else {
        walk(node.children)
      }
    }
  }

  walk(nodes)
  return blocks.join('\n\n').trim()
}

function htmlToMarkdown(html: string): string {
  return nodesToMarkdown(parseHtmlFragment(html))
}

function sheetToMarkdown(sheet: SpreadsheetSheetData): string {
  const lines: string[] = [`## Sheet: ${sheet.name}`]
  const coords: Array<{ row: number; col: number; addr: string }> = []
  const formulaNotes: string[] = []

  for (const [addr, cell] of Object.entries(sheet.cells)) {
    const pos = parseA1(addr)
    if (pos === null) {
      continue
    }
    const text =
      cell.display !== undefined && cell.display.length > 0
        ? cell.display
        : cell.value !== undefined && cell.value !== null
          ? String(cell.value)
          : cell.formula ?? ''

    if (text.length > 0 || cell.formula !== undefined) {
      coords.push({ row: pos.row, col: pos.col, addr: formatA1(pos.row, pos.col) })
    }
    if (cell.formula !== undefined && cell.formula.length > 0) {
      formulaNotes.push(`- ${formatA1(pos.row, pos.col)}: \`${cell.formula}\``)
    }
  }

  if (coords.length === 0) {
    lines.push('(empty sheet)')
    return lines.join('\n\n')
  }

  let minRow = Number.POSITIVE_INFINITY
  let maxRow = 0
  let minCol = Number.POSITIVE_INFINITY
  let maxCol = 0

  for (const c of coords) {
    minRow = Math.min(minRow, c.row)
    maxRow = Math.max(maxRow, c.row)
    minCol = Math.min(minCol, c.col)
    maxCol = Math.max(maxCol, c.col)
  }

  const tableLines: string[] = []
  for (let r = minRow; r <= maxRow; r += 1) {
    const rowCells: string[] = []
    for (let c = minCol; c <= maxCol; c += 1) {
      const cell = sheet.cells[formatA1(r, c)]
      const text =
        cell === undefined
          ? ''
          : cell.display !== undefined && cell.display.length > 0
            ? cell.display
            : cell.value !== undefined && cell.value !== null
              ? String(cell.value)
              : cell.formula ?? ''
      rowCells.push(escapePipeCell(text))
    }
    tableLines.push(`| ${rowCells.join(' | ')} |`)
    if (r === minRow) {
      tableLines.push(`| ${rowCells.map(() => '---').join(' | ')} |`)
    }
  }

  lines.push(tableLines.join('\n'))

  if (formulaNotes.length > 0) {
    lines.push(`### Formulas\n${formulaNotes.join('\n')}`)
  }

  return lines.join('\n\n')
}

function workbookToMarkdown(workbook: SpreadsheetWorkbookData): string {
  return workbook.sheets.map(sheetToMarkdown).join('\n\n').trim()
}

/**
 * Extracts clean Markdown/plain text from a `.docx`, `.doc`, `.xlsx`, or `.xls` file
 * for AI context reading.
 */
export async function extractOfficePlainText(absPath: string): Promise<string> {
  const stat = statSync(absPath)
  if (stat.size > MAX_OFFICE_FILE_BYTES) {
    throw new Error(
      `Office file exceeds the ${Math.round(MAX_OFFICE_FILE_BYTES / (1024 * 1024))} MiB text extraction limit.`
    )
  }

  const ext = path.extname(absPath).replace(/^\./, '').toLowerCase()

  if (ext === 'docx') {
    const buf = readFileSync(absPath)
    const parsed = await readDocxBuffer(buf)
    return htmlToMarkdown(parsed.html)
  }

  if (ext === 'doc') {
    const converted = await convertDocToDocxBuffer(absPath)
    if (converted.kind === 'docx') {
      const parsed = await readDocxBuffer(converted.buffer)
      return htmlToMarkdown(parsed.html)
    }
    return htmlToMarkdown(converted.html)
  }

  if (ext === 'xlsx') {
    const buf = readFileSync(absPath)
    const parsed = await readXlsxBuffer(buf)
    return workbookToMarkdown(parsed.workbook)
  }

  if (ext === 'xls') {
    const buf = readFileSync(absPath)
    const parsed = readXlsBuffer(buf)
    return workbookToMarkdown(parsed.workbook)
  }

  throw new Error(`Unsupported Office file extension for text extraction: .${ext || '(none)'}`)
}
