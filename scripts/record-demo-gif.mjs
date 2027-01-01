#!/usr/bin/env node
/**
 * Records a live ~9.5s Bond (dark) demo GIF directly from the running Electron app,
 * showcasing four core workflows in sequence:
 *   1. Markdown (KaTeX math, GFM table, live scroll beside Pi side chat)
 *   2. Python Notebooks (live Python 3 kernel execution + inline SVG chart)
 *   3. Spreadsheets (live cell edit + =SUM / variance / share recalculation)
 *   4. Voice Mode (real dot-matrix transition wave + live audio-reactive waveform + streaming transcript)
 *
 * Uses an isolated temp workspace (never touches ~/.piframe or ~/.pi/agent) and a local
 * stdlib mock Gemini Live WebSocket server so capture requires no API keys or mic prompts
 * and modifies zero production source files.
 *
 * Usage (requires Node.js >= 22.19 and Python 3 with Pillow):
 *   node scripts/record-demo-gif.mjs [--out site/src/assets/demo.gif] [--width 1120] [--keep-tmp]
 */

import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { crc32, deflateRawSync } from 'node:zlib'
import { ProjectTrustStore, SessionManager } from '@earendil-works/pi-coding-agent'
import { discoverRepoExtensions, ensureRepoExtensionsBuilt } from './dev-env.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')

const WINDOW_WIDTH = 1280
const WINDOW_HEIGHT = 800
const DEFAULT_OUT = path.join(repoRoot, 'site', 'src', 'assets', 'demo.gif')
const DEFAULT_GIF_WIDTH = 1120
const TARGET_FPS = 15

function parseCliArgs(argv) {
  let outPath = DEFAULT_OUT
  let gifWidth = DEFAULT_GIF_WIDTH
  let keepTmp = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--out' && argv[i + 1]) {
      outPath = path.resolve(argv[++i])
    } else if (arg === '--width' && argv[i + 1]) {
      gifWidth = Math.max(480, Number.parseInt(argv[++i], 10) || DEFAULT_GIF_WIDTH)
    } else if (arg === '--keep-tmp') {
      keepTmp = true
    }
  }
  return { outPath, gifWidth, keepTmp }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function resolveElectronBinary() {
  const require = createRequire(import.meta.url)
  const electronBinary = require('electron')
  if (typeof electronBinary !== 'string' || electronBinary.length === 0) {
    throw new Error('Could not resolve Electron executable path.')
  }
  return electronBinary
}

function findPython3() {
  const candidates = ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3']
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  const which = spawnSync('which', ['python3'], { encoding: 'utf8' })
  if (which.status === 0 && which.stdout.trim()) return which.stdout.trim()
  throw new Error('Could not locate python3 interpreter.')
}

// ---------------------------------------------------------------------------
// Minimal deterministic ZIP / OOXML builders for demo project fixtures
// ---------------------------------------------------------------------------

function buildZipBuffer(entries) {
  const localParts = []
  const centralParts = []
  let offset = 0
  const dosTime = 0x0000
  const dosDate = ((2026 - 1980) << 9) | (12 << 5) | 27

  for (const { name, content } of entries) {
    const nameBuf = Buffer.from(name, 'utf8')
    const rawBuf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    const compressed = deflateRawSync(rawBuf)
    const crc = crc32(rawBuf) >>> 0

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(0, 6)
    localHeader.writeUInt16LE(8, 8)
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
    centralHeader.writeUInt16LE(20, 4)
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(0, 8)
    centralHeader.writeUInt16LE(8, 10)
    centralHeader.writeUInt16LE(dosTime, 12)
    centralHeader.writeUInt16LE(dosDate, 14)
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(compressed.length, 20)
    centralHeader.writeUInt32LE(rawBuf.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    centralHeader.writeUInt16LE(0, 38)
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

function createResearchBudgetXlsx() {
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
    <sheet name="Q3 Research Budget" sheetId="1" r:id="rId1"/>
    <sheet name="Sensitivity" sheetId="2" r:id="rId2"/>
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
  <numFmts count="1">
    <numFmt numFmtId="164" formatCode="$#,##0"/>
  </numFmts>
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
  <cellXfs count="5">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/>
  </cellXfs>
</styleSheet>`

  const sheet1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cols>
    <col min="1" max="1" width="28" customWidth="1"/>
    <col min="2" max="2" width="13" customWidth="1"/>
    <col min="3" max="3" width="13" customWidth="1"/>
    <col min="4" max="4" width="13" customWidth="1"/>
    <col min="5" max="5" width="12" customWidth="1"/>
  </cols>
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr" s="1"><is><t>Workstream</t></is></c>
      <c r="B1" t="inlineStr" s="1"><is><t>Planned</t></is></c>
      <c r="C1" t="inlineStr" s="1"><is><t>Actual</t></is></c>
      <c r="D1" t="inlineStr" s="1"><is><t>Variance</t></is></c>
      <c r="E1" t="inlineStr" s="1"><is><t>Share</t></is></c>
    </row>
    <row r="2">
      <c r="A2" t="inlineStr"><is><t>Cell Cycling &amp; Lab Tests</t></is></c>
      <c r="B2" s="2"><v>48000</v></c>
      <c r="C2" s="2"><v>44200</v></c>
      <c r="D2" s="2"><f>C2-B2</f><v>-3800</v></c>
      <c r="E2" s="3"><f>C2/$C$8</f><v>0.335866</v></c>
    </row>
    <row r="3">
      <c r="A3" t="inlineStr"><is><t>Grid Telemetry Dataset</t></is></c>
      <c r="B3" s="2"><v>19500</v></c>
      <c r="C3" s="2"><v>18900</v></c>
      <c r="D3" s="2"><f>C3-B3</f><v>-600</v></c>
      <c r="E3" s="3"><f>C3/$C$8</f><v>0.143617</v></c>
    </row>
    <row r="4">
      <c r="A4" t="inlineStr"><is><t>Simulation Compute</t></is></c>
      <c r="B4" s="2"><v>26000</v></c>
      <c r="C4" s="2"><v>23400</v></c>
      <c r="D4" s="2"><f>C4-B4</f><v>-2600</v></c>
      <c r="E4" s="3"><f>C4/$C$8</f><v>0.177812</v></c>
    </row>
    <row r="5">
      <c r="A5" t="inlineStr"><is><t>Field Site Instrumentation</t></is></c>
      <c r="B5" s="2"><v>31000</v></c>
      <c r="C5" s="2"><v>32600</v></c>
      <c r="D5" s="2"><f>C5-B5</f><v>1600</v></c>
      <c r="E5" s="3"><f>C5/$C$8</f><v>0.247720</v></c>
    </row>
    <row r="6">
      <c r="A6" t="inlineStr"><is><t>Publication &amp; Peer Review</t></is></c>
      <c r="B6" s="2"><v>14000</v></c>
      <c r="C6" s="2"><v>12500</v></c>
      <c r="D6" s="2"><f>C6-B6</f><v>-1500</v></c>
      <c r="E6" s="3"><f>C6/$C$8</f><v>0.094985</v></c>
    </row>
    <row r="8">
      <c r="A8" t="inlineStr" s="1"><is><t>Total Q3 Spend</t></is></c>
      <c r="B8" s="4"><f>SUM(B2:B6)</f><v>138500</v></c>
      <c r="C8" s="4"><f>SUM(C2:C6)</f><v>131600</v></c>
      <c r="D8" s="4"><f>SUM(D2:D6)</f><v>-6900</v></c>
      <c r="E8" s="3"><f>SUM(E2:E6)</f><v>1</v></c>
    </row>
    <row r="9">
      <c r="A9" t="inlineStr" s="1"><is><t>Mean per Workstream</t></is></c>
      <c r="B9" s="2"><f>AVERAGE(B2:B6)</f><v>27700</v></c>
      <c r="C9" s="2"><f>AVERAGE(C2:C6)</f><v>26320</v></c>
      <c r="D9" s="2"><f>AVERAGE(D2:D6)</f><v>-1380</v></c>
    </row>
  </sheetData>
</worksheet>`

  const sheet2Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr" s="1"><is><t>Discount Rate</t></is></c>
      <c r="B1" t="inlineStr" s="1"><is><t>LFP ($/MWh)</t></is></c>
      <c r="C1" t="inlineStr" s="1"><is><t>Na-ion ($/MWh)</t></is></c>
    </row>
    <row r="2">
      <c r="A2" s="3"><v>0.065</v></c>
      <c r="B2" s="2"><v>112</v></c>
      <c r="C2" s="2"><v>124</v></c>
    </row>
    <row r="3">
      <c r="A3" s="3"><v>0.085</v></c>
      <c r="B3" s="2"><v>121</v></c>
      <c r="C3" s="2"><v>133</v></c>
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

function createPlaceholderDocx() {
  return buildZipBuffer([
    {
      name: '[Content_Types].xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`
    },
    {
      name: '_rels/.rels',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`
    },
    {
      name: 'word/document.xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:p><w:r><w:t>Q3 Grid Storage Committee Memo</w:t></w:r></w:p></w:body>
</w:document>`
    }
  ])
}

function createNotebookJson() {
  return JSON.stringify(
    {
      cells: [
        {
          cell_type: 'markdown',
          id: 'nb-intro',
          metadata: {},
          source: [
            '# LCOS Sensitivity & Cohort Analysis\n',
            '\n',
            '4-hour dispatch model across Q3 cycling cohorts (`n = 48` cells).'
          ]
        },
        {
          cell_type: 'code',
          execution_count: null,
          id: 'nb-table',
          metadata: {},
          outputs: [],
          source: [
            'rows = [("LFP", 112, 121), ("Sodium-ion", 124, 133),\n',
            '        ("Vanadium", 161, 178), ("Pumped hydro", 98, 111)]\n',
            'for name, r65, r85 in rows:\n',
            '    print(f"{name:<14} ${r65:>3}  ->  ${r85:>3}   {(r85-r65)/r65*100:+5.1f}%")'
          ]
        },
        {
          cell_type: 'code',
          execution_count: null,
          id: 'nb-chart',
          metadata: {},
          outputs: [],
          source: [
            'class Svg:\n',
            '    def __init__(self, s): self.s = s\n',
            '    def _repr_svg_(self): return self.s\n',
            'cols = ["#4d9abf", "#7cb2d6", "#d9847c", "#7eb88a"]\n',
            'bars = "".join(f\'<rect x="{64+i*102}" y="{142-int(r*.68)}" width="54" height="{int(r*.68)}" rx="5" fill="{c}"/><text x="{91+i*102}" y="{134-int(r*.68)}" text-anchor="middle" fill="#dedee3" font-size="11">${r}</text><text x="{91+i*102}" y="160" text-anchor="middle" fill="#9a9aa6" font-size="11">{n.split()[0]}</text>\' for i,((n,r,_),c) in enumerate(zip(rows,cols)))\n',
            'Svg(f\'<svg xmlns="http://www.w3.org/2000/svg" width="484" height="174" viewBox="0 0 484 174"><rect width="484" height="174" rx="10" fill="#18181c"/>{bars}</svg>\')'
          ]
        }
      ],
      metadata: {
        kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' },
        language_info: { name: 'python', version: '3.12' }
      },
      nbformat: 4,
      nbformat_minor: 5
    },
    null,
    2
  )
}

const LITERATURE_REVIEW_MD = `# Grid Storage Cost Review

Comparative levelized cost of storage (LCOS) across 4-hour utility systems using Q3 lab cycling data and field telemetry.

$$\\text{LCOS} = \\frac{\\sum_{t=1}^{n} \\frac{I_t + M_t + C_t}{(1+r)^t}}{\\sum_{t=1}^{n} \\frac{E_t}{(1+r)^t}}$$

## 4-hour chemistry comparison

| Chemistry | Capex (\$/kWh) | Round-trip | Cycle life | LCOS (\$/MWh) |
| --- | ---: | ---: | ---: | ---: |
| LFP (2026 baseline) | 168 | 88.4% | 6,200 | 112 |
| Sodium-ion (pilot) | 149 | 84.1% | 4,100 | 124 |
| Vanadium flow | 295 | 72.5% | 14,000 | 161 |
| Pumped hydro | 240 | 79.0% | 25,000 | 98 |

## Findings for the committee memo

- **LFP leads on 4-hour dispatch** when daily cycling stays below 1.2 cycles/day and discount rate $r = 6.5\\%$.
- **Field instrumentation overrun by 1,600 USD**, offset by lower lab cycling and compute spend in \`q3-budget-model.xlsx\`.
- Next step: confirm the 8.5% sensitivity sweep in \`cohort-telemetry.ipynb\` ahead of Friday's review.

## Regional sensitivity notes

- Sub-hourly arbitrage adds **8–11%** revenue uplift for LFP and Sodium-ion packs compared to flat daily peak shifting.
- Thermal management parasitic load stays under **2.4%** across Q3 field stations when ambient peaks remain below 34°C.
`

// ---------------------------------------------------------------------------
// Minimal RFC 6455 Mock Gemini Live WebSocket Server (pure Node stdlib)
// ---------------------------------------------------------------------------

function makeSpeechBurstPcmBase64(durationSec, seedPhase = 0, sampleRate = 24000) {
  const sampleCount = Math.floor(durationSec * sampleRate)
  const pcm = new Int16Array(sampleCount)
  for (let i = 0; i < sampleCount; i += 1) {
    const t = i / sampleRate
    const env =
      0.52 +
      0.34 * Math.sin(t * 24.0 + seedPhase) +
      0.14 * Math.sin(t * 53.0 + seedPhase * 1.9)
    const fadeIn = Math.min(1, i / 200)
    const fadeOut = Math.min(1, (sampleCount - i) / 200)
    const carrier =
      0.55 * Math.sin(2 * Math.PI * 195 * t) +
      0.28 * Math.sin(2 * Math.PI * 390 * t + 0.6) +
      0.17 * Math.sin(2 * Math.PI * 640 * t + 1.3)
    const sample = Math.max(-1, Math.min(1, carrier * env * fadeIn * fadeOut * 0.78))
    pcm[i] = sample < 0 ? Math.round(sample * 32768) : Math.round(sample * 32767)
  }
  return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64')
}

function sendWsTextFrame(socket, text) {
  if (socket.destroyed) return
  const payload = Buffer.from(text, 'utf8')
  const len = payload.length
  let header
  if (len < 126) {
    header = Buffer.from([0x81, len])
  } else if (len < 65536) {
    header = Buffer.alloc(4)
    header[0] = 0x81
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x81
    header[1] = 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  socket.write(Buffer.concat([header, payload]))
}

async function startMockVoiceServer() {
  const sockets = new Set()
  const server = http.createServer((_req, res) => {
    res.writeHead(200)
    res.end('ok')
  })

  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key']
    if (!key) {
      socket.destroy()
      return
    }
    const accept = createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64')

    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '\r\n'
      ].join('\r\n')
    )

    sockets.add(socket)
    const timers = []
    let started = false

    const schedule = (delayMs, fn) => {
      const id = setTimeout(() => {
        if (!socket.destroyed) fn()
      }, delayMs)
      timers.push(id)
    }

    const startChoreography = () => {
      if (started) return
      started = true
      console.log('[mock-voice] Client connected; streaming demo voice turn...')
      sendWsTextFrame(socket, JSON.stringify({ setupComplete: {} }))

      // Wait ~650ms so the radial dot-matrix VoiceTransitionOverlay finishes revealing the voice stage.
      const userWords = [
        'Compare ',
        'LFP ',
        'vs ',
        'sodium-ion ',
        'and ',
        'check ',
        'our ',
        'Q3 ',
        'variance.'
      ]
      userWords.forEach((word, idx) => {
        schedule(650 + idx * 60, () => {
          sendWsTextFrame(
            socket,
            JSON.stringify({ serverContent: { inputTranscription: { text: word } } })
          )
        })
      })

      const replyWords = [
        'LFP ',
        'leads ',
        '4-hour ',
        'dispatch ',
        'at ',
        '$112/MWh ',
        'vs ',
        '$124 ',
        'for ',
        'sodium-ion, ',
        'and ',
        'Q3 ',
        'spend ',
        'is ',
        'now ',
        '$9,600 ',
        'under ',
        'plan.'
      ]
      for (let b = 0; b < 9; b += 1) {
        schedule(1220 + b * 200, () => {
          sendWsTextFrame(
            socket,
            JSON.stringify({
              serverContent: {
                modelTurn: {
                  parts: [
                    {
                      inlineData: {
                        mimeType: 'audio/pcm;rate=24000',
                        data: makeSpeechBurstPcmBase64(0.24, b * 1.15)
                      }
                    }
                  ]
                }
              }
            })
          )
        })
      }
      replyWords.forEach((word, idx) => {
        schedule(1240 + idx * 65, () => {
          sendWsTextFrame(
            socket,
            JSON.stringify({ serverContent: { outputTranscription: { text: word } } })
          )
        })
      })
    }

    socket.on('data', () => {
      startChoreography()
    })

    const cleanup = () => {
      for (const id of timers) clearTimeout(id)
      sockets.delete(socket)
    }
    socket.on('close', cleanup)
    socket.on('error', cleanup)
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return {
    url: `ws://127.0.0.1:${address.port}`,
    close: async () => {
      for (const s of sockets) s.destroy()
      await new Promise((resolve) => server.close(resolve))
    }
  }
}

// ---------------------------------------------------------------------------
// Minimal CDP Client over Node 22 native WebSocket (with event listeners)
// ---------------------------------------------------------------------------

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl
    this.nextId = 1
    this.pending = new Map()
    this.listeners = new Map()
    this.ws = null
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl)
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve(), { once: true })
      this.ws.addEventListener('error', (err) => reject(err), { once: true })
    })
    this.ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(String(evt.data))
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)))
        else resolve(msg.result)
      } else if (msg.method && this.listeners.has(msg.method)) {
        for (const fn of this.listeners.get(msg.method)) {
          fn(msg.params)
        }
      }
    })
    this.ws.addEventListener('close', () => {
      for (const { reject } of this.pending.values()) {
        reject(new Error('CDP WebSocket closed'))
      }
      this.pending.clear()
    })
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set())
    this.listeners.get(method).add(fn)
    return () => this.listeners.get(method)?.delete(fn)
  }

  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async eval(expression, { awaitPromise = true } = {}) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true
    })
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          'CDP Runtime.evaluate exception'
      )
    }
    return res.result?.value
  }

  close() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.close()
    }
  }
}

async function fetchCdpTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`)
  if (!res.ok) throw new Error(`CDP target list failed: ${res.status}`)
  return res.json()
}

async function waitForPageTarget(port, predicate, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const targets = await fetchCdpTargets(port)
      const match = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl && predicate(t))
      if (match) return match
    } catch {
      // Electron CDP endpoint still starting up.
    }
    await sleep(100)
  }
  throw new Error('Timed out waiting for Electron CDP page target.')
}

// ---------------------------------------------------------------------------
// Demo Workspace Scaffolding + Zero-Diff Main Bootstrapper
// ---------------------------------------------------------------------------

function scaffoldDemoWorkspace(pythonPath) {
  const baseTmp = realpathSync(tmpdir())
  const demoRoot = path.join(baseTmp, `piframe-demo-gif-${process.pid}`)
  const piframeHomeDir = path.join(demoRoot, 'piframe-home')
  const piAgentDir = path.join(demoRoot, 'pi-agent')
  const userDataDir = path.join(demoRoot, 'user-data')
  const projectDir = path.join(demoRoot, 'research-workspace')
  const framesDir = path.join(demoRoot, 'frames')

  mkdirSync(piframeHomeDir, { recursive: true })
  mkdirSync(piAgentDir, { recursive: true })
  mkdirSync(userDataDir, { recursive: true })
  mkdirSync(framesDir, { recursive: true })
  mkdirSync(path.join(projectDir, 'analysis'), { recursive: true })
  mkdirSync(path.join(projectDir, 'notes'), { recursive: true })
  mkdirSync(path.join(projectDir, 'papers'), { recursive: true })
  mkdirSync(path.join(projectDir, 'reports'), { recursive: true })
  mkdirSync(path.join(projectDir, '.piframe', 'extension-settings'), { recursive: true })

  const wantedIds = new Set([
    'piframe-markdown',
    'piframe-notebook',
    'piframe-office',
    'piframe-pdf',
    'piframe-text-editor'
  ])
  const allExts = discoverRepoExtensions(repoRoot)
  const selectedExts = allExts.filter((e) => wantedIds.has(e.id))
  writeFileSync(
    path.join(piAgentDir, 'settings.json'),
    JSON.stringify({ packages: selectedExts.map((e) => e.dir) }, null, 2) + '\n',
    'utf8'
  )

  const authPath = path.join(piAgentDir, 'auth.json')
  writeFileSync(
    authPath,
    JSON.stringify({ google: { type: 'api_key', key: 'demo-local-voice-key' } }, null, 2) + '\n',
    'utf8'
  )
  chmodSync(authPath, 0o600)

  const trustStore = new ProjectTrustStore(piAgentDir)
  trustStore.set(projectDir, true)

  writeFileSync(
    path.join(piframeHomeDir, 'settings.json'),
    JSON.stringify(
      {
        theme: 'bond',
        onboardingCompleted: true,
        voiceProvider: 'google',
        voiceModel: 'gemini-live-duplex-1',
        voiceId: 'Aoede'
      },
      null,
      2
    ) + '\n',
    'utf8'
  )
  writeFileSync(
    path.join(piframeHomeDir, 'recent-projects.json'),
    JSON.stringify(
      [{ path: projectDir, name: 'research-workspace', lastOpenedAt: 1766707200000 }],
      null,
      2
    ) + '\n',
    'utf8'
  )

  writeFileSync(path.join(projectDir, 'notes', 'literature-review.md'), LITERATURE_REVIEW_MD, 'utf8')
  writeFileSync(
    path.join(projectDir, 'notes', 'weekly-sync.md'),
    '# Weekly Sync\n\n- Review LCOS sensitivity before Friday committee packet.\n',
    'utf8'
  )
  writeFileSync(
    path.join(projectDir, 'analysis', 'cohort-telemetry.ipynb'),
    createNotebookJson(),
    'utf8'
  )
  writeFileSync(
    path.join(projectDir, 'reports', 'q3-budget-model.xlsx'),
    createResearchBudgetXlsx()
  )
  writeFileSync(
    path.join(projectDir, 'reports', 'committee-memo.docx'),
    createPlaceholderDocx()
  )
  writeFileSync(
    path.join(projectDir, 'papers', 'storage-benchmark-2026.pdf'),
    '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n',
    'utf8'
  )

  writeFileSync(
    path.join(projectDir, '.piframe', 'extension-settings', 'piframe-notebook.json'),
    JSON.stringify(
      {
        version: 1,
        defaultPythonPath: pythonPath,
        notebooks: {},
        customEnvs: [{ pythonPath, label: 'Python 3' }]
      },
      null,
      2
    ) + '\n',
    'utf8'
  )

  writeFileSync(
    path.join(projectDir, '.piframe', 'state.json'),
    JSON.stringify(
      {
        activeFilePath: 'notes/literature-review.md',
        activeWorkspaceId: 'files',
        expandedFolders: ['analysis', 'notes', 'papers', 'reports'],
        chatOpen: true,
        chatWidth: 330,
        sidebarWidth: 215,
        terminalOpen: false,
        terminalHeight: 240,
        navigationHistory: [],
        unreadSessionIds: []
      },
      null,
      2
    ) + '\n',
    'utf8'
  )

  const prevAgentDir = process.env.PI_CODING_AGENT_DIR
  const prevSessionDir = process.env.PI_CODING_AGENT_SESSION_DIR
  process.env.PI_CODING_AGENT_DIR = piAgentDir
  delete process.env.PI_CODING_AGENT_SESSION_DIR
  try {
    const sm = SessionManager.create(projectDir)
    const ts = 1766707200000
    sm.appendMessage({
      role: 'user',
      content:
        'Check the table in `notes/literature-review.md` against `papers/storage-benchmark-2026.pdf` and `reports/q3-budget-model.xlsx`.',
      timestamp: ts
    })
    sm.appendMessage({
      role: 'assistant',
      content: [
        {
          type: 'text',
          text:
            'Cross-checking `storage-benchmark-2026.pdf`:\n\n' +
            '1. **LFP** (6,200 cycles, 88.4% RTE) and **Pumped hydro** (79.0%) match Table 2.\n' +
            '2. **Sodium-ion** (84.1% RTE) sits 0.6 pts above the published median—worth noting in a footnote.\n\n' +
            'In `q3-budget-model.xlsx`, net Q3 spend is **$6,900 under plan** ($131,600 actual vs. $138,500 planned).'
        }
      ],
      api: 'anthropic-messages',
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      usage: {
        input: 180,
        output: 110,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 290,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
      },
      stopReason: 'stop',
      timestamp: ts + 1500
    })
    sm.appendSessionInfo('Literature review & Q3 check')
  } finally {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir
    if (prevSessionDir === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR
    else process.env.PI_CODING_AGENT_SESSION_DIR = prevSessionDir
  }

  const outMainHref = pathToFileURL(path.join(repoRoot, 'out', 'main', 'index.js')).href
  const demoMainPath = path.join(demoRoot, 'demo-main.mjs')
  const demoMainCode = `
import { BrowserWindow, app, ipcMain, systemPreferences } from 'electron'

const DEMO_W = ${WINDOW_WIDTH}
const DEMO_H = ${WINDOW_HEIGHT}

systemPreferences.askForMediaAccess = async () => true
systemPreferences.getMediaAccessStatus = () => 'granted'

app.on('browser-window-created', (_event, win) => {
  win.once('ready-to-show', () => {
    const [w] = win.getSize()
    if (w >= 900) {
      win.setContentSize(DEMO_W, DEMO_H, false)
      win.center()
    }
  })
})

const origHandle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, listener) => {
  if (channel === 'voice:connect') {
    return origHandle(channel, async () => ({
      transport: 'websocket',
      url: process.env.PIFRAME_DEMO_VOICE_WS_URL,
      ephemeralToken: 'demo-token',
      setupPayload: { setup: { model: 'models/gemini-live-duplex-1' } },
      providerId: 'google',
      model: 'gemini-live-duplex-1',
      voice: 'Aoede'
    }))
  }
  return origHandle(channel, listener)
}

await import(${JSON.stringify(outMainHref)})
`
  writeFileSync(demoMainPath, demoMainCode, 'utf8')

  return { demoRoot, piframeHomeDir, piAgentDir, userDataDir, projectDir, framesDir, demoMainPath }
}

// ---------------------------------------------------------------------------
// Synthetic Subtle Pointer Overlay + Smooth Motion Helpers (injected via CDP)
// ---------------------------------------------------------------------------

const INSTALL_POINTER_SCRIPT = `(() => {
  if (window.__piframeDemoPtr) return
  const el = document.createElement('div')
  el.id = '__piframe_demo_ptr'
  el.style.cssText = [
    'position:fixed',
    'left:0',
    'top:0',
    'width:22px',
    'height:22px',
    'pointer-events:none',
    'z-index:2147483647',
    'transform:translate3d(-100px,-100px,0)',
    'transition:opacity 180ms ease',
    'filter:drop-shadow(0 2px 4px rgba(0,0,0,0.45))',
    'opacity:0'
  ].join(';')
  el.innerHTML = '<svg width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">' +
    '<path d="M3.2 2.2L15.4 10.6L9.7 11.4L7.1 16.6L3.2 2.2Z" fill="#f4f4f6" stroke="#111114" stroke-width="1.35" stroke-linejoin="round"/>' +
    '</svg>'
  document.body.appendChild(el)

  const ring = document.createElement('div')
  ring.id = '__piframe_demo_ring'
  ring.style.cssText = [
    'position:fixed',
    'left:0',
    'top:0',
    'width:26px',
    'height:26px',
    'margin-left:-13px',
    'margin-top:-13px',
    'border-radius:50%',
    'border:2px solid rgba(124,178,214,0.85)',
    'pointer-events:none',
    'z-index:2147483646',
    'transform:translate3d(-100px,-100px,0) scale(0.4)',
    'opacity:0'
  ].join(';')
  document.body.appendChild(ring)

  window.__piframeDemoPtr = {
    x: -100,
    y: -100,
    move(x, y) {
      this.x = x; this.y = y
      el.style.opacity = '1'
      el.style.transform = 'translate3d(' + (x - 3) + 'px,' + (y - 2) + 'px,0)'
    },
    hide() {
      el.style.opacity = '0'
    },
    pulse(x, y) {
      ring.style.transition = 'none'
      ring.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0) scale(0.45)'
      ring.style.opacity = '0.9'
      void ring.offsetWidth
      ring.style.transition = 'transform 260ms cubic-bezier(0.22,1,0.36,1), opacity 260ms ease'
      ring.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0) scale(1.35)'
      ring.style.opacity = '0'
    }
  }
})()`

async function getElementCenter(cdp, selector) {
  return cdp.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    if (!el) return null
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) return null
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })()`)
}

async function waitForSelector(cdp, selector, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const center = await getElementCenter(cdp, selector)
    if (center) return center
    await sleep(60)
  }
  throw new Error(`Timed out waiting for selector: ${selector}`)
}

async function movePointerSmooth(cdp, toX, toY, durationMs = 220) {
  const start = await cdp.eval(
    `(() => ({ x: window.__piframeDemoPtr?.x ?? ${toX}, y: window.__piframeDemoPtr?.y ?? ${toY} }))()`
  )
  const sx = start.x < 0 ? toX - 50 : start.x
  const sy = start.y < 0 ? toY + 35 : start.y
  const steps = Math.max(4, Math.round(durationMs / 20))
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps
    const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2
    const x = sx + (toX - sx) * ease
    const y = sy + (toY - sy) * ease
    await cdp.eval(`window.__piframeDemoPtr?.move(${x.toFixed(1)}, ${y.toFixed(1)})`)
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await sleep(durationMs / steps)
  }
}

async function clickAt(cdp, x, y, clickCount = 1) {
  await cdp.eval(`window.__piframeDemoPtr?.pulse(${x.toFixed(1)}, ${y.toFixed(1)})`)
  for (let c = 1; c <= clickCount; c += 1) {
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      clickCount: c
    })
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      clickCount: c
    })
    if (c < clickCount) await sleep(45)
  }
}

async function clickSelector(cdp, selector, { moveMs = 220, clickCount = 1 } = {}) {
  const pos = await waitForSelector(cdp, selector)
  await movePointerSmooth(cdp, pos.x, pos.y, moveMs)
  await sleep(45)
  await clickAt(cdp, pos.x, pos.y, clickCount)
  return pos
}

async function typeText(cdp, text, charDelayMs = 40) {
  for (const ch of text) {
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      text: ch,
      unmodifiedText: ch,
      key: ch
    })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    await sleep(charDelayMs)
  }
}

async function pressEnter(cdp) {
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13
  })
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'char',
    text: '\r',
    unmodifiedText: '\r',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13
  })
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13
  })
}

// ---------------------------------------------------------------------------
// Async CDP Screencast Recorder (non-blocking 15-25fps compositor frames)
// ---------------------------------------------------------------------------

function createScreencastRecorder(cdp, framesDir, maxWidth, maxHeight) {
  const frames = []
  let active = false
  let unsub = null

  return {
    async start() {
      if (active) return
      active = true
      unsub = cdp.on('Page.screencastFrame', (params) => {
        const now = Date.now()
        void cdp.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {})
        if (!active) return
        const idx = frames.length
        const filePath = path.join(framesDir, `frame-${String(idx).padStart(4, '0')}.png`)
        writeFileSync(filePath, Buffer.from(params.data, 'base64'))
        frames.push({ filePath, tsMs: now })
      })
      await cdp.send('Page.startScreencast', {
        format: 'png',
        maxWidth,
        maxHeight,
        everyNthFrame: 1
      })
    },
    async stop() {
      active = false
      try {
        await cdp.send('Page.stopScreencast')
      } catch {
        // Ignore if already closed.
      }
      unsub?.()
      unsub = null
      return frames
    }
  }
}

function encodeGifWithPillow(pythonPath, frames, outPath, targetWidth, targetFps) {
  if (frames.length < 2) {
    throw new Error(`Expected at least 2 captured frames, got ${frames.length}`)
  }

  const manifestPath = path.join(path.dirname(frames[0].filePath), 'manifest.json')
  writeFileSync(manifestPath, JSON.stringify(frames), 'utf8')
  mkdirSync(path.dirname(outPath), { recursive: true })

  const pyCode = `
import json, sys
from PIL import Image, ImageChops

manifest_path, out_path, target_w, target_fps = sys.argv[1], sys.argv[2], int(sys.argv[3]), float(sys.argv[4])
with open(manifest_path, 'r', encoding='utf-8') as f:
    entries = json.load(f)

t0 = entries[0]['tsMs']
t_end = entries[-1]['tsMs']
total_span = max(100, t_end - t0)
step_ms = 1000.0 / target_fps

# Resample event-driven screencast frames onto a steady target_fps timeline.
timeline = []
cur_idx = 0
t = 0.0
while t <= total_span:
    target_ts = t0 + t
    while cur_idx + 1 < len(entries) and entries[cur_idx + 1]['tsMs'] <= target_ts:
        cur_idx += 1
    timeline.append((entries[cur_idx]['filePath'], int(round(step_ms))))
    t += step_ms

# Deduplicate identical consecutive frames by folding durations (tiny file size, zero wasted frames).
collapsed = []
for fp, dur in timeline:
    if collapsed and collapsed[-1][0] == fp:
        collapsed[-1] = (fp, collapsed[-1][1] + dur)
    else:
        collapsed.append((fp, dur))

# Load & resize unique frames cleanly.
cache = {}
raw_frames = []
raw_durations = []
for fp, dur in collapsed:
    if fp not in cache:
        im = Image.open(fp).convert('RGB')
        w, h = im.size
        if w != target_w:
            target_h = int(round(h * target_w / w))
            im = im.resize((target_w, target_h), Image.Resampling.LANCZOS)
        cache[fp] = im
    im = cache[fp]
    if raw_frames and ImageChops.difference(raw_frames[-1], im).getbbox() is None:
        raw_durations[-1] += dur
    else:
        raw_frames.append(im)
        raw_durations.append(dur)

# Hold final frame briefly so loop feels intentional.
raw_durations[-1] = max(raw_durations[-1], 360)

# Build one shared 256-color palette sampled across all 4 scenes; no dithering keeps Bond dark flat panels razor-sharp and delta-compressible.
sample_count = min(20, len(raw_frames))
sample_indices = [int(round(i * (len(raw_frames) - 1) / max(1, sample_count - 1))) for i in range(sample_count)]
sw, sh = raw_frames[0].size
strip = Image.new('RGB', (sw, sh * sample_count))
for idx, fi in enumerate(sample_indices):
    strip.paste(raw_frames[fi], (0, idx * sh))
palette_img = strip.quantize(colors=256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)

quantized = [
    fr.quantize(palette=palette_img, dither=Image.Dither.NONE)
    for fr in raw_frames
]

quantized[0].save(
    out_path,
    save_all=True,
    append_images=quantized[1:],
    duration=raw_durations,
    loop=0,
    optimize=True,
    disposal=1,
)

print(json.dumps({
    "rawCaptured": len(entries),
    "gifFrames": len(quantized),
    "width": sw,
    "height": sh,
    "durationMs": sum(raw_durations)
}))
`
  const res = spawnSync(
    pythonPath,
    ['-c', pyCode, manifestPath, outPath, String(targetWidth), String(targetFps)],
    { encoding: 'utf8' }
  )
  if (res.status !== 0) {
    throw new Error(`Pillow GIF encoding failed:\n${res.stderr || res.stdout}`)
  }
  return JSON.parse(res.stdout.trim())
}

// ---------------------------------------------------------------------------
// Main Capture Flow
// ---------------------------------------------------------------------------

async function main() {
  const { outPath, gifWidth, keepTmp } = parseCliArgs(process.argv.slice(2))
  const pythonPath = findPython3()

  if (
    !existsSync(path.join(repoRoot, 'out', 'main', 'index.js')) ||
    !existsSync(path.join(repoRoot, 'out', 'renderer', 'index.html'))
  ) {
    throw new Error('Production build missing in out/. Run `npm run build` first.')
  }
  ensureRepoExtensionsBuilt(repoRoot)

  const voiceServer = await startMockVoiceServer()
  const demo = scaffoldDemoWorkspace(pythonPath)
  const cdpPort = 9220 + Math.floor(Math.random() * 500)
  const electronBinary = resolveElectronBinary()

  const electronEnv = {
    ...process.env,
    PIFRAME_HOME: demo.piframeHomeDir,
    PI_CODING_AGENT_DIR: demo.piAgentDir,
    PIFRAME_USER_DATA_DIR: demo.userDataDir,
    PIFRAME_DEMO_VOICE_WS_URL: voiceServer.url,
    GEMINI_API_KEY: 'demo-local-voice-key'
  }
  delete electronEnv.ELECTRON_RUN_AS_NODE
  delete electronEnv.ELECTRON_RENDERER_URL
  delete electronEnv.PI_CODING_AGENT_SESSION_DIR

  let electronChild = null
  let welcomeCdp = null
  let workspaceCdp = null

  const cleanup = async () => {
    try { welcomeCdp?.close() } catch {}
    try { workspaceCdp?.close() } catch {}
    if (electronChild && electronChild.exitCode === null) {
      electronChild.kill('SIGTERM')
      await sleep(350)
      if (electronChild.exitCode === null) electronChild.kill('SIGKILL')
    }
    await voiceServer.close()
    if (!keepTmp) {
      rmSync(demo.demoRoot, { recursive: true, force: true })
    }
  }

  process.once('SIGINT', () => void cleanup().finally(() => process.exit(130)))
  process.once('SIGTERM', () => void cleanup().finally(() => process.exit(143)))

  try {
    console.log(`[demo-gif] Launching Electron (CDP :${cdpPort}, mock voice ${voiceServer.url})...`)
    electronChild = spawn(
      electronBinary,
      [
        demo.demoMainPath,
        `--remote-debugging-port=${cdpPort}`,
        '--mute-audio',
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--autoplay-policy=no-user-gesture-required'
      ],
      { cwd: repoRoot, env: electronEnv, stdio: ['ignore', 'pipe', 'pipe'] }
    )
    electronChild.stderr.on('data', (chunk) => {
      const line = String(chunk).trim()
      if (line && !line.includes('Passthrough is not supported')) {
        console.error('[electron]', line)
      }
    })

    // 1. Open our isolated demo project from the Welcome window.
    const welcomeTarget = await waitForPageTarget(cdpPort, () => true)
    welcomeCdp = new CdpClient(welcomeTarget.webSocketDebuggerUrl)
    await welcomeCdp.connect()
    await welcomeCdp.send('Runtime.enable')
    await waitForSelector(welcomeCdp, 'button')
    await welcomeCdp.eval(`void window.piframe.project.open(${JSON.stringify(demo.projectDir)})`, {
      awaitPromise: false
    })

    // 2. Attach to the dedicated workspace window target.
    const wsTarget = await waitForPageTarget(cdpPort, (t) => t.id !== welcomeTarget.id)
    welcomeCdp.close()
    welcomeCdp = null

    workspaceCdp = new CdpClient(wsTarget.webSocketDebuggerUrl)
    await workspaceCdp.connect()
    await workspaceCdp.send('Page.enable')
    await workspaceCdp.send('Runtime.enable')
    // Allow local mock Gemini Live ws://127.0.0.1 WebSocket during capture (zero edits to index.html).
    // Reload once after setBypassCSP so Chromium re-parses index.html with CSP bypassed.
    await workspaceCdp.send('Page.setBypassCSP', { enabled: true })
    await workspaceCdp.send('Page.reload')
    await sleep(300)
    await workspaceCdp.send('Emulation.setDeviceMetricsOverride', {
      width: WINDOW_WIDTH,
      height: WINDOW_HEIGHT,
      deviceScaleFactor: 2,
      mobile: false
    })

    await waitForSelector(workspaceCdp, '.writing-tree-label-text[title="notes/literature-review.md"]', 20000)
    await waitForSelector(workspaceCdp, '.sidechat-voice-btn', 20000)
    await sleep(450)

    // Move cursor off heading line 1 & blur so "# Grid Storage Cost Review" renders cleanly without raw "#".
    const paraPos = await workspaceCdp.eval(`(() => {
      const lines = Array.from(document.querySelectorAll('.cm-line'))
      const p = lines.find((el) => (el.textContent || '').includes('Comparative levelized'))
      if (!p) return null
      const r = p.getBoundingClientRect()
      return { x: r.left + 20, y: r.top + r.height / 2 }
    })()`)
    if (paraPos) {
      await workspaceCdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: paraPos.x, y: paraPos.y, button: 'left', clickCount: 1 })
      await workspaceCdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: paraPos.x, y: paraPos.y, button: 'left', clickCount: 1 })
    }
    await workspaceCdp.eval(`(() => {
      if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur()
      }
    })()`)
    await sleep(150)
    await workspaceCdp.eval(INSTALL_POINTER_SCRIPT)

    const targetHeight = Math.round((WINDOW_HEIGHT * gifWidth) / WINDOW_WIDTH)
    const recorder = createScreencastRecorder(workspaceCdp, demo.framesDir, gifWidth, targetHeight)

    console.log('[demo-gif] Recording Beat 1: Markdown...')
    await recorder.start()

    // --- Beat 1 (0.0 - 1.6s): Markdown (KaTeX + Table + Smooth Scroll) ---
    await sleep(550)
    await workspaceCdp.eval(`(() => {
      const scroller = document.querySelector('.cm-scroller, .md-scroll, .writing-content')
      if (!scroller) return
      const start = scroller.scrollTop
      const target = start + 135
      const t0 = performance.now()
      const step = (now) => {
        const p = Math.min(1, (now - t0) / 480)
        const ease = p < 0.5 ? 2*p*p : 1 - Math.pow(-2*p+2, 2)/2
        scroller.scrollTop = start + (target - start) * ease
        if (p < 1) requestAnimationFrame(step)
      }
      requestAnimationFrame(step)
    })()`)
    await sleep(600)

    // --- Beat 2 (1.6 - 4.0s): Notebook (Open + Live Python 3 Run All + Inline SVG Chart) ---
    console.log('[demo-gif] Recording Beat 2: Notebook...')
    await clickSelector(workspaceCdp, '.writing-tree-label-text[title="analysis/cohort-telemetry.ipynb"]', {
      moveMs: 180
    })
    await waitForSelector(workspaceCdp, '.nb-cell-run-btn', 10000)
    await sleep(100)

    const runAllPos = await workspaceCdp.eval(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) => /Run All/i.test(b.textContent || ''))
      if (!btn) return null
      const r = btn.getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    })()`)
    if (runAllPos) {
      await movePointerSmooth(workspaceCdp, runAllPos.x, runAllPos.y, 160)
      await sleep(30)
      await clickAt(workspaceCdp, runAllPos.x, runAllPos.y)
    } else {
      await clickSelector(workspaceCdp, '.nb-cell-run-btn', { moveMs: 160 })
    }

    await waitForSelector(workspaceCdp, '.nb-out-svg svg', 10000)
    await workspaceCdp.eval(`(() => {
      const el = document.querySelector('.nb-scroll')
      if (!el) return
      const start = el.scrollTop
      const target = Math.min(el.scrollHeight - el.clientHeight, 260)
      const t0 = performance.now()
      const step = (now) => {
        const p = Math.min(1, (now - t0) / 360)
        const ease = p < 0.5 ? 2*p*p : 1 - Math.pow(-2*p+2, 2)/2
        el.scrollTop = start + (target - start) * ease
        if (p < 1) requestAnimationFrame(step)
      }
      requestAnimationFrame(step)
    })()`)
    await sleep(760)

    // --- Beat 3 (4.0 - 6.1s): Spreadsheet (Open + Live Cell Edit + =SUM Recalculation) ---
    console.log('[demo-gif] Recording Beat 3: Spreadsheet...')
    await clickSelector(workspaceCdp, '.writing-tree-label-text[title="reports/q3-budget-model.xlsx"]', {
      moveMs: 180
    })
    await waitForSelector(workspaceCdp, '[data-cell="C2"]', 10000)
    await sleep(140)

    await clickSelector(workspaceCdp, '[data-cell="C2"]', { moveMs: 150, clickCount: 2 })
    await sleep(60)
    await workspaceCdp.eval(`(() => {
      const active = document.activeElement
      if (active && typeof active.select === 'function') active.select()
    })()`)
    await typeText(workspaceCdp, '41500', 30)
    await pressEnter(workspaceCdp)
    await sleep(100)

    await clickSelector(workspaceCdp, '[data-cell="D8"]', { moveMs: 150 })
    await sleep(420)

    // --- Beat 4 (6.1 - 9.6s): Voice Mode (Dot-Matrix Transition Wave + Live Waveform + Transcript) ---
    console.log('[demo-gif] Recording Beat 4: Voice Mode...')
    await clickSelector(workspaceCdp, '.sidechat-voice-btn', { moveMs: 180 })
    await workspaceCdp.eval('window.__piframeDemoPtr?.hide()')

    // Capture full radial dot-matrix wave transition (~1.1s) + live pulsing waveform & streaming transcript (~2.2s).
    await sleep(3100)

    const frames = await recorder.stop()
    console.log(`[demo-gif] Captured ${frames.length} screencast frames. Encoding GIF with Pillow...`)

    const stats = encodeGifWithPillow(pythonPath, frames, outPath, gifWidth, TARGET_FPS)
    const sizeBytes = statSync(outPath).size
    const sizeMb = (sizeBytes / (1024 * 1024)).toFixed(2)
    console.log(
      `[demo-gif] Wrote ${outPath} (${stats.width}x${stats.height}, ${stats.gifFrames} frames from ${stats.rawCaptured} captures, ${(stats.durationMs / 1000).toFixed(2)}s, ${sizeMb} MB)`
    )
  } finally {
    await cleanup()
  }
}

main().catch((err) => {
  console.error('[demo-gif] Failed:', err)
  process.exit(1)
})
