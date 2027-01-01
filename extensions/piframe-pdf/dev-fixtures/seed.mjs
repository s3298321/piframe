import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

function escapePdfString(text) {
  return String(text).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
}

function buildTextStream(lines) {
  const ops = ['BT']
  for (const { font, size, x, y, text } of lines) {
    ops.push(`/${font} ${size} Tf`)
    ops.push(`1 0 0 1 ${x} ${y} Tm`)
    ops.push(`(${escapePdfString(text)}) Tj`)
  }
  ops.push('ET')
  return ops.join('\n')
}

function buildSamplePdfBuffer() {
  const page1Stream = buildTextStream([
    { font: 'F2', size: 22, x: 56, y: 720, text: 'piframe Local Dev Environment Specification' },
    {
      font: 'F1',
      size: 11,
      x: 56,
      y: 692,
      text: 'Deterministic, isolated local test fixture for PDF.js rendering, text selection, and outlines.'
    },
    { font: 'F2', size: 14, x: 56, y: 650, text: '1. Overview & Architecture' },
    {
      font: 'F1',
      size: 11,
      x: 56,
      y: 626,
      text: 'When running npm run dev, piframe scaffolds a self-contained temp directory holding:'
    },
    {
      font: 'F1',
      size: 11,
      x: 72,
      y: 604,
      text: '- piframe-home/ (PIFRAME_HOME) with one recent project entry'
    },
    {
      font: 'F1',
      size: 11,
      x: 72,
      y: 586,
      text: '- pi-agent/ (PI_CODING_AGENT_DIR) with all 13 repo extensions and isolated JSONL sessions'
    },
    {
      font: 'F1',
      size: 11,
      x: 72,
      y: 568,
      text: '- user-data/ (PIFRAME_USER_DATA_DIR) isolating Electron localStorage and caches'
    },
    {
      font: 'F1',
      size: 11,
      x: 72,
      y: 550,
      text: '- project/ (piframe-dev-project) seeded from optional extensions/<ext>/dev-fixtures/'
    },
    {
      font: 'F1',
      size: 10,
      x: 56,
      y: 48,
      text: 'Page 1 of 2 - piframe-pdf dev fixture'
    }
  ])

  const page2Stream = buildTextStream([
    { font: 'F2', size: 16, x: 56, y: 720, text: '2. Verification Checklist' },
    {
      font: 'F1',
      size: 11,
      x: 56,
      y: 690,
      text: 'Use this second page to verify smooth scrolling, zoom controls, and outline navigation.'
    },
    {
      font: 'F1',
      size: 11,
      x: 72,
      y: 660,
      text: '1. Zoom in and out (50% to 300%) and verify sharp canvas rendering.'
    },
    {
      font: 'F1',
      size: 11,
      x: 72,
      y: 640,
      text: '2. Select text on this page and test Ask about this quoting into Pi sidechat.'
    },
    {
      font: 'F1',
      size: 11,
      x: 72,
      y: 620,
      text: '3. Switch themes between Bond (dark) and Panda (light) to check chrome contrast.'
    },
    {
      font: 'F1',
      size: 11,
      x: 72,
      y: 600,
      text: '4. Run npm run dev:reset whenever you need a clean baseline project.'
    },
    {
      font: 'F1',
      size: 10,
      x: 56,
      y: 48,
      text: 'Page 2 of 2 - piframe-pdf dev fixture'
    }
  ])

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /Outlines 8 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 7 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 11 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
    `<< /Length ${Buffer.byteLength(page1Stream, 'latin1')} >>\nstream\n${page1Stream}\nendstream`,
    '<< /Type /Outlines /First 9 0 R /Last 10 0 R /Count 2 >>',
    '<< /Title (1. Overview & Architecture) /Parent 8 0 R /Next 10 0 R /Dest [3 0 R /XYZ 0 792 0] >>',
    '<< /Title (2. Verification Checklist) /Parent 8 0 R /Prev 9 0 R /Dest [4 0 R /XYZ 0 792 0] >>',
    `<< /Length ${Buffer.byteLength(page2Stream, 'latin1')} >>\nstream\n${page2Stream}\nendstream`
  ]

  const chunks = ['%PDF-1.4\n%\xE2\xE3\xCF\xD3\n']
  const offsets = [0]
  let byteLen = Buffer.byteLength(chunks[0], 'latin1')

  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(byteLen)
    const objStr = `${i + 1} 0 obj\n${objects[i]}\nendobj\n`
    chunks.push(objStr)
    byteLen += Buffer.byteLength(objStr, 'latin1')
  }

  const xrefOffset = byteLen
  const xrefLines = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`]
  for (let i = 1; i <= objects.length; i += 1) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`)
  }

  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  chunks.push(xrefLines.join(''), trailer)

  return Buffer.from(chunks.join(''), 'latin1')
}

export async function seed({ projectDir }) {
  const docsDir = path.join(projectDir, 'documents')
  mkdirSync(docsDir, { recursive: true })
  writeFileSync(path.join(docsDir, 'sample-spec.pdf'), buildSamplePdfBuffer())
}
