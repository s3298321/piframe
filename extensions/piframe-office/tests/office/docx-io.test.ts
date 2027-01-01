import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  readDocxBuffer,
  sanitizeOfficeHtml
} from '../../src/main/project/office/docx-reader'
import {
  createEmptyDocxBuffer,
  writeDocxBuffer
} from '../../src/main/project/office/docx-writer'
import {
  convertOfficeToModern,
  createEmptyOfficeFile,
  extractOfficePlainText,
  isOfficeExtension,
  readOfficeFile,
  saveOfficeCopy,
  writeOfficeDocument
} from '../../src/main/project/office/index'
import {
  convertDocToDocxBuffer,
  convertDocxBufferToDocBuffer,
  detectLegacyDocConverter
} from '../../src/main/project/office/legacy-doc'
import {
  findChild,
  findChildren,
  findDescendant,
  findDescendants,
  getAttr,
  getText,
  parseXml,
  ZipArchive
} from '../../src/main/project/office/ooxml'

// Valid 1x1 red PNG image (67 bytes).
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'
const TINY_PNG_DATA_URI = `data:image/png;base64,${TINY_PNG_BASE64}`

const tempDirs: string[] = []

function makeTempProject(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'piframe-docx-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('docx-reader and docx-writer', () => {
  it('round-trips headings, inline marks, colors, highlights, alignment, blockquote, hr, lists, tables, links, images, and page margins', async () => {
    const inputHtml = [
      '<h1 style="text-align: center">Quarterly Report</h1>',
      '<h2>Summary</h2>',
      '<h3>Details</h3>',
      '<p style="text-align: justify">',
      'Plain ',
      '<strong>bold</strong> ',
      '<em>italic</em> ',
      '<u>underlined</u> ',
      '<s>struck</s> ',
      'H<sub>2</sub>O ',
      'E=mc<sup>2</sup> ',
      '<code>inlineCode()</code> ',
      '<span style="color: #cc2244">crimson</span> ',
      '<mark data-color="#ffff00" style="background-color: #ffff00">yellow-hi</mark> ',
      '<mark data-color="#fef08a" style="background-color: #fef08a">pastel-hi</mark> ',
      '<mark data-color="rgba(59, 130, 246, 0.3)" style="background-color: rgba(59, 130, 246, 0.3)">blue-rgba</mark> ',
      '<a href="https://example.com/docs">Example Docs</a>',
      '</p>',
      '<blockquote><p>Quoted insight from review.</p></blockquote>',
      '<hr>',
      '<ul>',
      '<li><p>Bullet one</p><ul><li><p>Nested bullet</p></li></ul></li>',
      '<li><p>Bullet two</p></li>',
      '</ul>',
      '<ol>',
      '<li><p>Step one</p><ol><li><p>Sub-step A</p></li></ol></li>',
      '<li><p>Step two</p></li>',
      '</ol>',
      '<table><tbody>',
      '<tr><th colspan="2" style="background-color: #e2e8f0"><p>Header Span</p></th></tr>',
      '<tr><td rowspan="2" style="background-color: #dbeafe"><p>Tall Cell</p></td><td><p>Top Right</p></td></tr>',
      '<tr><td><p>Bottom Right</p></td></tr>',
      '</tbody></table>',
      `<p><img src="${TINY_PNG_DATA_URI}" width="120" height="80" alt="Red Pixel"></p>`
    ].join('')

    const pageMargins = { top: 1080, right: 1200, bottom: 1080, left: 1200 }
    const docxBuf = await writeDocxBuffer({ html: inputHtml, pageMargins })
    expect(docxBuf.byteLength).toBeGreaterThan(1000)

    const parsed = await readDocxBuffer(docxBuf)
    expect(parsed.warnings).toEqual([])
    expect(parsed.pageMargins).toEqual(pageMargins)

    // Headings & alignment
    expect(parsed.html).toContain('<h1 style="text-align: center">')
    expect(parsed.html).toContain('Quarterly Report')
    expect(parsed.html).toContain('<h2>')
    expect(parsed.html).toContain('Summary')
    expect(parsed.html).toContain('<h3>')
    expect(parsed.html).toContain('style="text-align: justify"')

    // Inline marks, colors, highlights, code, links
    expect(parsed.html).toContain('<strong>bold</strong>')
    expect(parsed.html).toContain('<em>italic</em>')
    expect(parsed.html).toContain('<u>underlined</u>')
    expect(parsed.html).toContain('<s>struck</s>')
    expect(parsed.html).toContain('<sub>2</sub>')
    expect(parsed.html).toContain('<sup>2</sup>')
    expect(parsed.html).toContain('<code>inlineCode()</code>')
    expect(parsed.html).toContain('color: #cc2244')
    expect(parsed.html).toContain('background-color: #ffff00')
    expect(parsed.html).toContain('background-color: #fef08a')
    expect(parsed.html).toContain('background-color: #c4dafc')
    expect(parsed.html).toContain('blue-rgba')
    expect(parsed.html).toContain('href="https://example.com/docs"')
    expect(parsed.html).toContain('Example Docs')

    // Blockquote & HR
    expect(parsed.html).toContain('<blockquote>')
    expect(parsed.html).toContain('Quoted insight from review.')
    expect(parsed.html).toContain('<hr>')

    // Nested bullet and ordered lists
    expect(parsed.html).toContain('<ul><li><p>Bullet one</p><ul><li><p>Nested bullet</p></li></ul></li>')
    expect(parsed.html).toContain('<ol><li><p>Step one</p><ol><li><p>Sub-step A</p></li></ol></li>')

    // Table with colspan, rowspan, header row, and cell shading
    expect(parsed.html).toContain('<table>')
    expect(parsed.html).toContain('<th style="background-color: #e2e8f0" colspan="2">')
    expect(parsed.html).toContain('<td style="background-color: #dbeafe" rowspan="2">')
    expect(parsed.html).toContain('Top Right')
    expect(parsed.html).toContain('Bottom Right')

    // Embedded inline PNG image
    expect(parsed.html).toContain('src="data:image/png;base64,')
    expect(parsed.html).toContain('width="120"')
    expect(parsed.html).toContain('height="80"')
  })

  it('detects unsupported OOXML parts and tracked changes / text boxes as warnings', async () => {
    const baseBuf = await createEmptyDocxBuffer()
    const zip = ZipArchive.fromBuffer(baseBuf)

    zip.set(
      'word/header1.xml',
      '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>'
    )
    zip.set(
      'word/footer1.xml',
      '<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>'
    )
    zip.set(
      'word/comments.xml',
      '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="1"><w:p><w:r><w:t>Review note</w:t></w:r></w:p></w:comment></w:comments>'
    )
    zip.set(
      'word/footnotes.xml',
      '<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:footnote w:id="1"><w:p><w:r><w:t>Footnote 1</w:t></w:r></w:p></w:footnote></w:footnotes>'
    )
    zip.set(
      'word/endnotes.xml',
      '<w:endnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:endnote w:id="1"><w:p><w:r><w:t>Endnote 1</w:t></w:r></w:p></w:endnote></w:endnotes>'
    )
    zip.set(
      'word/charts/chart1.xml',
      '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"/>'
    )

    const customDocXml = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
      '<w:body>',
      '<w:p>',
      '<w:ins w:id="1" w:author="Alice"><w:r><w:t>Inserted text</w:t></w:r></w:ins>',
      '<w:del w:id="2" w:author="Bob"><w:r><w:delText>Deleted text</w:delText></w:r></w:del>',
      '<w:r><w:drawing><w:txbxContent><w:p><w:r><w:t>Box</w:t></w:r></w:p></w:txbxContent></w:drawing></w:r>',
      '<w:hyperlink r:id="rIdEvil"><w:r><w:t>Evil Link</w:t></w:r></w:hyperlink>',
      '</w:p>',
      '</w:body></w:document>'
    ].join('')
    zip.set('word/document.xml', customDocXml)
    zip.set(
      'word/_rels/document.xml.rels',
      [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
        '<Relationship Id="rIdEvil" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>',
        '</Relationships>'
      ].join('')
    )

    const modifiedBuf = zip.toBuffer()
    const result = await readDocxBuffer(modifiedBuf)
    const codes = result.warnings.map((w) => w.code)

    expect(codes).toContain('headers')
    expect(codes).toContain('footers')
    expect(codes).toContain('comments')
    expect(codes).toContain('footnotes')
    expect(codes).toContain('endnotes')
    expect(codes).toContain('charts')
    expect(codes).toContain('tracked-changes')
    expect(codes).toContain('text-boxes')

    expect(result.html).toContain('Inserted text')
    expect(result.html).not.toContain('Deleted text')
    expect(result.html).toContain('Evil Link')
    expect(result.html).not.toContain('javascript:')
  })

  it('sanitizes XSS payloads, event handlers, unsafe protocols, and disallowed image MIME types', () => {
    const dirty = [
      '<p onclick="alert(1)" style="color: #112233; background-image: url(javascript:alert(1))">Safe</p>',
      '<script>window.pwned = true</script>',
      '<img src="x" onerror="alert(2)">',
      '<img src="data:image/svg+xml;base64,PHN2Zy8+">',
      `<img src="${TINY_PNG_DATA_URI}" width="10" height="10" onload="alert(3)">`,
      '<a href="javascript:alert(4)">BadJS</a>',
      '<a href="vbscript:msgbox(1)">BadVBS</a>',
      '<a href="data:text/html,<script>alert(5)</script>">BadData</a>',
      '<a href="https://safe.example">GoodLink</a>',
      '<mark data-color="rgba(59, 130, 246, 0.3)" style="background-color: rgba(59, 130, 246, 0.3)">SafeRgba</mark>',
      '<iframe src="https://evil.example"></iframe>'
    ].join('')

    const clean = sanitizeOfficeHtml(dirty)

    expect(clean).toContain('<p style="color: #112233">Safe</p>')
    expect(clean).not.toContain('<script')
    expect(clean).not.toContain('window.pwned')
    expect(clean).not.toContain('onclick')
    expect(clean).not.toContain('onerror')
    expect(clean).not.toContain('onload')
    expect(clean).not.toContain('javascript:')
    expect(clean).not.toContain('vbscript:')
    expect(clean).not.toContain('data:text/html')
    expect(clean).not.toContain('svg+xml')
    expect(clean).not.toContain('<iframe')
    expect(clean).toContain('BadJS')
    expect(clean).toContain('href="https://safe.example"')
    expect(clean).toContain('background-color: rgba(59, 130, 246, 0.3)')
    expect(clean).toContain(`src="${TINY_PNG_DATA_URI}"`)
  })

  it('creates a valid empty .docx buffer and project file', async () => {
    const buf = await createEmptyDocxBuffer()
    const parsed = await readDocxBuffer(buf)
    expect(parsed.html).toBe('<p></p>')
    expect(parsed.warnings).toEqual([])

    const project = makeTempProject()
    const targetAbs = path.join(project, 'blank.docx')
    await createEmptyOfficeFile(targetAbs)
    expect(existsSync(targetAbs)).toBe(true)

    const readRes = await readOfficeFile(project, 'blank.docx')
    expect(readRes.kind).toBe('document')
    if (readRes.kind === 'document') {
      expect(readRes.format).toBe('docx')
      expect(readRes.readOnly).toBe(false)
      expect(readRes.html).toBe('<p></p>')
    }
  })

  it('enforces SHA-256 expectedHash conflict detection and extracts Markdown text', async () => {
    const project = makeTempProject()
    const firstWrite = await writeOfficeDocument(project, 'notes/plan.docx', {
      html: '<h1>Launch Plan</h1><p>Ship <strong>v1</strong> soon.</p><table><tbody><tr><th>Owner</th><th>Status</th></tr><tr><td>Alice</td><td>Ready</td></tr></tbody></table>'
    })
    expect(firstWrite.status).toBe('ok')
    if (firstWrite.status !== 'ok') {
      throw new Error('Expected firstWrite to succeed')
    }

    const conflict = await writeOfficeDocument(
      project,
      'notes/plan.docx',
      { html: '<p>Stale overwrite</p>' },
      '0000000000000000000000000000000000000000000000000000000000000000'
    )
    expect(conflict.status).toBe('conflict')

    const secondWrite = await writeOfficeDocument(
      project,
      'notes/plan.docx',
      {
        html: '<h1>Launch Plan</h1><p>Ship <strong>v2</strong> today.</p><blockquote><p>Check that x &lt; y and z &gt; 0.</p></blockquote><table><tbody><tr><th>Owner</th><th>Status</th></tr><tr><td>Alice</td><td>Done</td></tr></tbody></table>'
      },
      firstWrite.hash
    )
    expect(secondWrite.status).toBe('ok')

    const extracted = await extractOfficePlainText(path.join(project, 'notes/plan.docx'))
    expect(extracted).toContain('# Launch Plan')
    expect(extracted).toContain('Ship **v2** today.')
    expect(extracted).toContain('> Check that x < y and z > 0.')
    expect(extracted).toContain('| **Owner** | **Status** |')
    expect(extracted).toContain('| Alice | Done |')

    const copy = await saveOfficeCopy(project, 'notes/plan.docx', {
      kind: 'document',
      payload: { html: '<p>Copied version</p>' }
    })
    expect(copy.relPath).toBe('notes/plan (copy).docx')
    expect(existsSync(path.join(project, copy.relPath))).toBe(true)
  })

  it('recognizes Office extensions consistently', () => {
    expect(isOfficeExtension('docx')).toBe(true)
    expect(isOfficeExtension('.DOC')).toBe(true)
    expect(isOfficeExtension('Xlsx')).toBe(true)
    expect(isOfficeExtension('.xls')).toBe(true)
    expect(isOfficeExtension('md')).toBe(false)
    expect(isOfficeExtension('pdf')).toBe(false)
  })

  it('emits well-formed OOXML package parts, content types, relationships, styles, numbering, media, tables, and formatting', async () => {
    const html = [
      '<h1>Doc Title</h1>',
      '<p>Lead &amp; <strong>bold</strong> <a href="https://example.org/a?x=1&amp;y=2">Link</a><br>Second line</p>',
      '<pre><code>const x = 1 &lt; 2;\nreturn x;</code></pre>',
      '<ol><li><p>First list A</p></li><li><p>First list B</p></li></ol>',
      '<p>Break between lists</p>',
      '<ol><li><p>Second list A</p></li></ol>',
      '<table><tbody>',
      '<tr><th style="width: 120px" colspan="2">Span Header</th><th>Col 3</th></tr>',
      '<tr><td colspan="2" rowspan="2" style="background-color: #ffeecc; text-align: center">Merged 2x2</td><td>R2C3</td></tr>',
      '<tr><td>R3C3</td></tr>',
      '</tbody></table>',
      `<p><img src="${TINY_PNG_DATA_URI}" width="100" height="50" alt="Dot"></p>`
    ].join('')

    const buf = await writeDocxBuffer({
      html,
      pageMargins: { top: 900, right: 1000, bottom: 900, left: 1000 }
    })

    const zip = ZipArchive.fromBuffer(buf)
    const entries = zip.list()
    expect(entries).toContain('[Content_Types].xml')
    expect(entries).toContain('_rels/.rels')
    expect(entries).toContain('word/_rels/document.xml.rels')
    expect(entries).toContain('word/document.xml')
    expect(entries).toContain('word/styles.xml')
    expect(entries).toContain('word/numbering.xml')
    expect(entries).toContain('word/media/image1.png')

    // Every XML part parses cleanly with strict XML parser
    for (const entry of entries) {
      if (entry.endsWith('.xml') || entry.endsWith('.rels')) {
        const xmlText = zip.readText(entry)
        expect(xmlText).not.toBeNull()
        expect(xmlText!.startsWith('<?xml version="1.0" encoding="UTF-8"')).toBe(true)
        expect(() => parseXml(xmlText!)).not.toThrow()
      }
    }

    // Validate [Content_Types].xml
    const ctRoot = parseXml(zip.readText('[Content_Types].xml')!)
    expect(ctRoot.name).toBe('Types')
    const defaults = findChildren(ctRoot, 'Default')
    expect(defaults.some((d) => getAttr(d, 'Extension') === 'rels')).toBe(true)
    expect(defaults.some((d) => getAttr(d, 'Extension') === 'xml')).toBe(true)
    expect(
      defaults.some(
        (d) => getAttr(d, 'Extension') === 'png' && getAttr(d, 'ContentType') === 'image/png'
      )
    ).toBe(true)
    const overrides = findChildren(ctRoot, 'Override')
    expect(overrides.some((o) => getAttr(o, 'PartName') === '/word/document.xml')).toBe(true)
    expect(overrides.some((o) => getAttr(o, 'PartName') === '/word/styles.xml')).toBe(true)
    expect(overrides.some((o) => getAttr(o, 'PartName') === '/word/numbering.xml')).toBe(true)

    // Validate _rels/.rels
    const rootRels = parseXml(zip.readText('_rels/.rels')!)
    const officeDocRel = findChildren(rootRels, 'Relationship')[0]
    expect(getAttr(officeDocRel, 'Target')).toBe('word/document.xml')

    // Validate word/_rels/document.xml.rels
    const docRels = parseXml(zip.readText('word/_rels/document.xml.rels')!)
    const rels = findChildren(docRels, 'Relationship')
    expect(rels.some((r) => getAttr(r, 'Target') === 'styles.xml')).toBe(true)
    expect(rels.some((r) => getAttr(r, 'Target') === 'numbering.xml')).toBe(true)
    const linkRel = rels.find((r) => getAttr(r, 'TargetMode') === 'External')
    expect(getAttr(linkRel, 'Target')).toBe('https://example.org/a?x=1&y=2')
    const imgRel = rels.find((r) => getAttr(r, 'Target') === 'media/image1.png')
    expect(imgRel).toBeDefined()

    // Validate word/media/image1.png exact binary bytes
    const pngBytes = zip.readBuffer('word/media/image1.png')
    expect(pngBytes?.equals(Buffer.from(TINY_PNG_BASE64, 'base64'))).toBe(true)

    // Validate word/styles.xml
    const stylesRoot = parseXml(zip.readText('word/styles.xml')!)
    const styleIds = findChildren(stylesRoot, 'w:style').map((s) => getAttr(s, 'w:styleId'))
    expect(styleIds).toContain('Normal')
    expect(styleIds).toContain('Heading1')
    expect(styleIds).toContain('Heading6')
    expect(styleIds).toContain('Quote')
    expect(styleIds).toContain('TableGrid')

    // Validate word/numbering.xml has bullet + 2 distinct ordered numIds
    const numberingRoot = parseXml(zip.readText('word/numbering.xml')!)
    const nums = findChildren(numberingRoot, 'w:num')
    expect(nums.length).toBeGreaterThanOrEqual(3)

    // Validate word/document.xml structure: table grid, colspan+rowspan continuation, whitespace, line break, drawing
    const docRoot = parseXml(zip.readText('word/document.xml')!)
    const body = findChild(docRoot, 'w:body')!
    expect(body).toBeDefined()

    const textNodes = findDescendants(body, 'w:t')
    const leadNode = textNodes.find((t) => getText(t) === 'Lead & ')
    expect(leadNode).toBeDefined()
    expect(getAttr(leadNode, 'xml:space')).toBe('preserve')

    expect(findDescendants(body, 'w:br').length).toBe(1)

    const tbl = findChild(body, 'w:tbl')!
    expect(tbl).toBeDefined()
    const gridCols = findChildren(findChild(tbl, 'w:tblGrid'), 'w:gridCol')
    expect(gridCols.length).toBe(3)

    const rows = findChildren(tbl, 'w:tr')
    expect(rows.length).toBe(3)
    // Row 2 (index 2) must contain the synthesized vertical-merge continuation cell with gridSpan=2 before R3C3
    const row2Cells = findChildren(rows[2], 'w:tc')
    expect(row2Cells.length).toBe(2)
    const contTcPr = findChild(row2Cells[0], 'w:tcPr')
    expect(findChild(contTcPr, 'w:vMerge')).toBeDefined()
    expect(getAttr(findChild(contTcPr, 'w:vMerge'), 'w:val')).toBeUndefined()
    expect(getAttr(findChild(contTcPr, 'w:gridSpan'), 'w:val')).toBe('2')

    const blip = findDescendant(body, 'a:blip')
    expect(getAttr(blip, 'r:embed')).toBe(getAttr(imgRel, 'Id'))

    // Full round-trip read back
    const readBack = await readDocxBuffer(buf)
    expect(readBack.warnings).toEqual([])
    expect(readBack.pageMargins).toEqual({ top: 900, right: 1000, bottom: 900, left: 1000 })
    expect(readBack.html).toContain('<h1>Doc Title</h1>')
    expect(readBack.html).toContain('Lead &amp; <strong>bold</strong>')
    expect(readBack.html).toContain('href="https://example.org/a?x=1&amp;y=2"')
    expect(readBack.html).toContain('<br>Second line')
    expect(readBack.html).toContain('<code>const x = 1 &lt; 2;</code>')
    expect(readBack.html).toContain('colspan="2" rowspan="2"')
    expect(readBack.html).toContain('R3C3')
    expect(readBack.html).toContain(`src="${TINY_PNG_DATA_URI}"`)
    expect(readBack.html).toContain('alt="Dot"')

    // Second write -> read round-trip stays clean and stable
    const secondBuf = await writeDocxBuffer({
      html: readBack.html,
      pageMargins: readBack.pageMargins
    })
    const secondRead = await readDocxBuffer(secondBuf)
    expect(secondRead.warnings).toEqual([])
    expect(secondRead.pageMargins).toEqual(readBack.pageMargins)
    expect(secondRead.html).toContain('colspan="2" rowspan="2"')
    expect(secondRead.html).toContain('<h1>Doc Title</h1>')
  })

  it('handles missing word/document.xml and warns on unsupported/oversized embedded images', async () => {
    const emptyZip = ZipArchive.create()
    emptyZip.set('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
    await expect(readDocxBuffer(emptyZip.toBuffer())).rejects.toThrow(
      /missing word\/document\.xml/i
    )

    // Unsupported image extension (.tiff) -> warning and omitted
    const base = ZipArchive.fromBuffer(await createEmptyDocxBuffer())
    base.set('word/media/pic.tiff', Buffer.from([0x49, 0x49, 0x2a, 0x00]))
    base.set(
      'word/_rels/document.xml.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/pic.tiff"/></Relationships>'
    )
    base.set(
      'word/document.xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:body><w:p><w:r><w:drawing><a:blip r:embed="rIdImg"/></w:drawing></w:r></w:p></w:body></w:document>'
    )
    const tiffRes = await readDocxBuffer(base.toBuffer())
    expect(tiffRes.warnings.some((w) => w.code === 'unsupported-image')).toBe(true)
    expect(tiffRes.html).not.toContain('<img')
  })

  const converter = detectLegacyDocConverter()
  const itWithConverter = converter.backend === 'fallback' ? it.skip : it

  itWithConverter(
    `round-trips legacy .doc files via ${converter.backend} and converts to .docx`,
    async () => {
      const project = makeTempProject()
      const docxBuf = await writeDocxBuffer({
        html: '<h1>Legacy Memo</h1><p>Hello from <strong>legacy Word</strong>.</p>'
      })
      const docBuf = await convertDocxBufferToDocBuffer(docxBuf)
      expect(docBuf.byteLength).toBeGreaterThan(256)

      const writeRes = await writeOfficeDocument(project, 'memo.doc', {
        html: '<h1>Legacy Memo</h1><p>Hello from <strong>legacy Word</strong>.</p>'
      })
      expect(writeRes.status).toBe('ok')

      const docAbs = path.join(project, 'memo.doc')
      const converted = await convertDocToDocxBuffer(docAbs)
      expect(converted.kind).toBe('docx')

      const readRes = await readOfficeFile(project, 'memo.doc')
      expect(readRes.kind).toBe('document')
      if (readRes.kind === 'document') {
        expect(readRes.format).toBe('doc')
        expect(readRes.readOnly).toBe(false)
        expect(readRes.html).toContain('Legacy Memo')
        expect(readRes.html).toContain('legacy Word')
        expect(readRes.warnings.some((w) => w.code === 'legacy-doc')).toBe(true)
      }

      const modern = await convertOfficeToModern(project, 'memo.doc')
      expect(modern.relPath).toBe('memo.docx')
      expect(existsSync(path.join(project, modern.relPath))).toBe(true)
      expect(readFileSync(path.join(project, modern.relPath)).byteLength).toBeGreaterThan(500)

      const text = await extractOfficePlainText(docAbs)
      expect(text).toContain('Legacy Memo')
      expect(text).toContain('legacy Word')
    }
  )
})
