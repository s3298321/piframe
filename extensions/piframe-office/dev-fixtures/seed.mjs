import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'

function buildZipBuffer(entries) {
  const localParts = []
  const centralParts = []
  let offset = 0

  // Fixed DOS date/time (2026-12-26 00:00:00) for deterministic output bytes.
  const dosTime = 0x0000
  const dosDate = ((2026 - 1980) << 9) | (12 << 5) | 26

  for (const { name, content } of entries) {
    const nameBuf = Buffer.from(name, 'utf8')
    const rawBuf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    const compressed = deflateRawSync(rawBuf)
    const crc = crc32(rawBuf) >>> 0

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4) // version needed
    localHeader.writeUInt16LE(0, 6) // flags
    localHeader.writeUInt16LE(8, 8) // DEFLATE
    localHeader.writeUInt16LE(dosTime, 10)
    localHeader.writeUInt16LE(dosDate, 12)
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(compressed.length, 18)
    localHeader.writeUInt32LE(rawBuf.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)

    localParts.push(localHeader, nameBuf, compressed)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE(20, 4) // version made by
    centralHeader.writeUInt16LE(20, 6) // version needed
    centralHeader.writeUInt16LE(0, 8) // flags
    centralHeader.writeUInt16LE(8, 10) // DEFLATE
    centralHeader.writeUInt16LE(dosTime, 12)
    centralHeader.writeUInt16LE(dosDate, 14)
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(compressed.length, 20)
    centralHeader.writeUInt32LE(rawBuf.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30) // extra len
    centralHeader.writeUInt16LE(0, 32) // comment len
    centralHeader.writeUInt16LE(0, 34) // disk number
    centralHeader.writeUInt16LE(0, 36) // internal attrs
    centralHeader.writeUInt32LE(0, 38) // external attrs
    centralHeader.writeUInt32LE(offset, 42)

    centralParts.push(centralHeader, nameBuf)
    offset += localHeader.length + nameBuf.length + compressed.length
  }

  const centralDir = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDir.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralDir, eocd])
}

function createSampleDocxBuffer() {
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`

  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:b/><w:sz w:val="36"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:b/><w:sz w:val="28"/></w:rPr>
  </w:style>
</w:styles>`

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>Local-First Workspace Brief</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>This sample Word document is deterministically generated for testing </w:t></w:r>
      <w:r><w:rPr><w:b/></w:rPr><w:t>piframe-office</w:t></w:r>
      <w:r><w:t> inside the isolated local dev environment. Edits you save here persist across npm run dev restarts.</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading2"/></w:pPr>
      <w:r><w:t>Key Goals</w:t></w:r>
    </w:p>
    <w:p><w:r><w:t>• Zero external binary dependencies for .docx and .xlsx editing</w:t></w:r></w:p>
    <w:p><w:r><w:t>• Instant round-trip fidelity for paragraphs, headings, and tables</w:t></w:r></w:p>
    <w:p><w:r><w:t>• Clean Bond (dark) and Panda (light) theme integration</w:t></w:r></w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading2"/></w:pPr>
      <w:r><w:t>Seeded Format Matrix</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Extension</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Format</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Status</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>piframe-markdown</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Markdown (.md)</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Ready</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>piframe-office</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Word &amp; Excel (.docx, .xlsx)</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Ready</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr/>
  </w:body>
</w:document>`

  return buildZipBuffer([
    { name: '[Content_Types].xml', content: contentTypes },
    { name: '_rels/.rels', content: rootRels },
    { name: 'word/_rels/document.xml.rels', content: docRels },
    { name: 'word/styles.xml', content: stylesXml },
    { name: 'word/document.xml', content: documentXml }
  ])
}

function createSampleXlsxBuffer() {
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Q1 Budget" sheetId="1" r:id="rId1"/>
    <sheet name="Assumptions" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="2">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
  </fills>
  <borders count="1">
    <border><left/><right/><top/><bottom/><diagonal/></border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="4">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
  </cellXfs>
  <numFmts count="1">
    <numFmt numFmtId="164" formatCode="$#,##0.00"/>
  </numFmts>
</styleSheet>`

  const sheet1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr" s="1"><is><t>Category</t></is></c>
      <c r="B1" t="inlineStr" s="1"><is><t>Planned</t></is></c>
      <c r="C1" t="inlineStr" s="1"><is><t>Actual</t></is></c>
      <c r="D1" t="inlineStr" s="1"><is><t>Delta</t></is></c>
      <c r="E1" t="inlineStr" s="1"><is><t>Share</t></is></c>
    </row>
    <row r="2">
      <c r="A2" t="inlineStr"><is><t>Compute &amp; CI</t></is></c>
      <c r="B2" s="2"><v>450</v></c>
      <c r="C2" s="2"><v>410</v></c>
      <c r="D2" s="2"><f>C2-B2</f><v>-40</v></c>
      <c r="E2" s="3"><f>C2/$C$6</f><v>0.2789</v></c>
    </row>
    <row r="3">
      <c r="A3" t="inlineStr"><is><t>Signing &amp; Releases</t></is></c>
      <c r="B3" s="2"><v>300</v></c>
      <c r="C3" s="2"><v>299</v></c>
      <c r="D3" s="2"><f>C3-B3</f><v>-1</v></c>
      <c r="E3" s="3"><f>C3/$C$6</f><v>0.2034</v></c>
    </row>
    <row r="4">
      <c r="A4" t="inlineStr"><is><t>LLM Evaluation</t></is></c>
      <c r="B4" s="2"><v>600</v></c>
      <c r="C4" s="2"><v>540</v></c>
      <c r="D4" s="2"><f>C4-B4</f><v>-60</v></c>
      <c r="E4" s="3"><f>C4/$C$6</f><v>0.3673</v></c>
    </row>
    <row r="5">
      <c r="A5" t="inlineStr"><is><t>Test Devices</t></is></c>
      <c r="B5" s="2"><v>250</v></c>
      <c r="C5" s="2"><v>221</v></c>
      <c r="D5" s="2"><f>C5-B5</f><v>-29</v></c>
      <c r="E5" s="3"><f>C5/$C$6</f><v>0.1503</v></c>
    </row>
    <row r="6">
      <c r="A6" t="inlineStr" s="1"><is><t>Total</t></is></c>
      <c r="B6" s="2"><f>SUM(B2:B5)</f><v>1600</v></c>
      <c r="C6" s="2"><f>SUM(C2:C5)</f><v>1470</v></c>
      <c r="D6" s="2"><f>SUM(D2:D5)</f><v>-130</v></c>
      <c r="E6" s="3"><f>SUM(E2:E5)</f><v>1</v></c>
    </row>
    <row r="7">
      <c r="A7" t="inlineStr" s="1"><is><t>Average</t></is></c>
      <c r="B7" s="2"><f>AVERAGE(B2:B5)</f><v>400</v></c>
      <c r="C7" s="2"><f>AVERAGE(C2:C5)</f><v>367.5</v></c>
      <c r="D7" s="2"><f>AVERAGE(D2:D5)</f><v>-32.5</v></c>
    </row>
  </sheetData>
</worksheet>`

  const sheet2Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr" s="1"><is><t>Parameter</t></is></c>
      <c r="B1" t="inlineStr" s="1"><is><t>Value</t></is></c>
    </row>
    <row r="2">
      <c r="A2" t="inlineStr"><is><t>Currency</t></is></c>
      <c r="B2" t="inlineStr"><is><t>USD</t></is></c>
    </row>
    <row r="3">
      <c r="A3" t="inlineStr"><is><t>Quarter</t></is></c>
      <c r="B3" t="inlineStr"><is><t>2027 Q1</t></is></c>
    </row>
  </sheetData>
</worksheet>`

  return buildZipBuffer([
    { name: '[Content_Types].xml', content: contentTypes },
    { name: '_rels/.rels', content: rootRels },
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRels },
    { name: 'xl/styles.xml', content: stylesXml },
    { name: 'xl/worksheets/sheet1.xml', content: sheet1Xml },
    { name: 'xl/worksheets/sheet2.xml', content: sheet2Xml }
  ])
}

export async function seed({ vaultDir }) {
  const docsDir = path.join(vaultDir, 'documents')
  const sheetsDir = path.join(vaultDir, 'spreadsheets')
  mkdirSync(docsDir, { recursive: true })
  mkdirSync(sheetsDir, { recursive: true })

  writeFileSync(path.join(docsDir, 'project-brief.docx'), createSampleDocxBuffer())
  writeFileSync(path.join(sheetsDir, 'budget-tracker.xlsx'), createSampleXlsxBuffer())
}
