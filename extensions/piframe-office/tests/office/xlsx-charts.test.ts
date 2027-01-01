import { describe, expect, it } from 'vitest'
import type { SpreadsheetWorkbookData } from '@shared/types'
import {
  addChart,
  createTable,
  deleteChart,
  deleteSheet,
  duplicateSheet,
  moveResizeChart,
  recalculateWorkbook
} from '../../src/core/spreadsheet'
import { ZipArchive, parseXml, serializeXml } from '../../src/main/project/office/ooxml'
import { findChildLocal, findChildrenLocal, getAttrLocal } from '../../src/main/project/office/xlsx/types'
import { readXlsxWorkbook } from '../../src/main/project/office/xlsx/reader'
import { writeXlsxWorkbook } from '../../src/main/project/office/xlsx/writer'

function makeDataWorkbook(): SpreadsheetWorkbookData {
  return recalculateWorkbook({
    activeSheetIndex: 0,
    sheets: [
      {
        name: 'Dashboard',
        rowCount: 30,
        colCount: 15,
        cells: {
          A1: { value: 'Month' },
          B1: { value: 'Sales' },
          C1: { value: 'Target' },
          A2: { value: 'Jan' },
          B2: { value: 120 },
          C2: { value: 100 },
          A3: { value: 'Feb' },
          B3: { value: 150 },
          C3: { value: 130 },
          A4: { value: 'Mar' },
          B4: { value: 180 },
          C4: { value: 160 }
        },
        merges: [],
        colWidths: {},
        rowHeights: {}
      }
    ]
  })
}

describe('OOXML DrawingML + ChartML lossless round-trip', () => {
  it('writes and reads back Column, Bar, Line, Area, Pie, Doughnut, Scatter, and Combo charts with caches, relative targets, canonical <drawing> order, and zero warnings', () => {
    let wb = makeDataWorkbook()
    // Also add an Excel Table on the same sheet to verify <drawing> appears before <tableParts>!
    wb = createTable(wb, 0, {
      range: { startRow: 0, startCol: 0, endRow: 3, endCol: 2 },
      name: 'MonthlySales'
    })

    const anchorBase = {
      fromCol: 4,
      fromRow: 0,
      fromColOffPx: 8,
      fromRowOffPx: 4,
      toCol: 9,
      toRow: 12,
      toColOffPx: 12,
      toRowOffPx: 6
    }

    // Column stacked
    wb = addChart(wb, 0, {
      type: 'column',
      grouping: 'stacked',
      title: 'Stacked Sales',
      dataRange: { startRow: 0, startCol: 0, endRow: 3, endCol: 2 },
      anchor: anchorBase,
      legendPosition: 'top',
      xAxisTitle: 'Months',
      yAxisTitle: 'USD',
      showGridlines: true,
      showDataLabels: true
    })
    // Bar 100% stacked
    wb = addChart(wb, 0, {
      type: 'bar',
      grouping: 'percentStacked',
      title: 'Share',
      dataRange: { startRow: 0, startCol: 0, endRow: 3, endCol: 2 },
      anchor: { ...anchorBase, fromRow: 14, toRow: 26 }
    })
    // Line smooth + markers
    wb = addChart(wb, 0, {
      type: 'line',
      title: 'Trend',
      series: [
        {
          nameFormula: 'Dashboard!$B$1',
          categoriesFormula: 'Dashboard!$A$2:$A$4',
          valuesFormula: 'Dashboard!$B$2:$B$4',
          color: '#EA580C',
          smooth: true,
          showMarkers: true
        }
      ],
      anchor: { ...anchorBase, fromCol: 10, toCol: 15 }
    })
    // Area
    wb = addChart(wb, 0, {
      type: 'area',
      grouping: 'stacked',
      dataRange: { startRow: 0, startCol: 0, endRow: 3, endCol: 2 },
      anchor: { ...anchorBase, fromCol: 10, fromRow: 14, toCol: 15, toRow: 26 }
    })
    // Pie & Doughnut
    wb = addChart(wb, 0, {
      type: 'pie',
      title: 'Mix',
      dataRange: { startRow: 0, startCol: 0, endRow: 3, endCol: 1 }
    })
    wb = addChart(wb, 0, {
      type: 'doughnut',
      title: 'Ring',
      dataRange: { startRow: 0, startCol: 0, endRow: 3, endCol: 1 }
    })
    // Scatter
    wb = addChart(wb, 0, {
      type: 'scatter',
      title: 'Scatter XY',
      series: [
        {
          name: 'XY',
          xValuesFormula: 'Dashboard!$B$2:$B$4',
          valuesFormula: 'Dashboard!$C$2:$C$4',
          showMarkers: true
        }
      ]
    })
    // Combo (Column + Line)
    wb = addChart(wb, 0, {
      type: 'combo',
      title: 'Sales vs Target',
      dataRange: { startRow: 0, startCol: 0, endRow: 3, endCol: 2 }
    })

    const buf = writeXlsxWorkbook(wb)
    const zip = ZipArchive.fromBuffer(buf)

    // Verify canonical child order: <drawing> before <tableParts>
    const wsRoot = parseXml(zip.readText('xl/worksheets/sheet1.xml')!)
    const wsChildNames = wsRoot.children
      .filter((c) => c.type === 'element')
      .map((c) => c.name)
    expect(wsChildNames.indexOf('drawing')).toBeGreaterThan(-1)
    expect(wsChildNames.indexOf('tableParts')).toBeGreaterThan(wsChildNames.indexOf('drawing'))

    // Verify relative targets in worksheet & drawing rels
    const wsRels = parseXml(zip.readText('xl/worksheets/_rels/sheet1.xml.rels')!)
    const drawingRel = findChildrenLocal(wsRels, 'Relationship').find((r) =>
      (getAttrLocal(r, 'Type') ?? '').endsWith('/drawing')
    )
    expect(getAttrLocal(drawingRel, 'Target')).toBe('../drawings/drawing1.xml')

    const drRels = parseXml(zip.readText('xl/drawings/_rels/drawing1.xml.rels')!)
    const chartRels = findChildrenLocal(drRels, 'Relationship').filter((r) =>
      (getAttrLocal(r, 'Type') ?? '').endsWith('/chart')
    )
    expect(chartRels).toHaveLength(8)
    expect(getAttrLocal(chartRels[0], 'Target')).toBe('../charts/chart1.xml')

    // Verify freshly populated <c:strCache> and <c:numCache> in chart1.xml
    const chart1Xml = zip.readText('xl/charts/chart1.xml')!
    expect(chart1Xml).toContain('<c:strCache')
    expect(chart1Xml).toContain('<c:numCache')
    expect(chart1Xml).toContain('Jan')
    expect(chart1Xml).toContain('120')

    // Verify [Content_Types].xml overrides
    const ct = parseXml(zip.readText('[Content_Types].xml')!)
    const overrideParts = findChildrenLocal(ct, 'Override').map((o) => getAttrLocal(o, 'PartName'))
    expect(overrideParts).toContain('/xl/drawings/drawing1.xml')
    expect(overrideParts).toContain('/xl/charts/chart1.xml')
    expect(overrideParts).toContain('/xl/charts/chart8.xml')

    // Read back -> ZERO charts or drawings warnings, all 8 chart types preserved!
    const parsed = readXlsxWorkbook(buf)
    expect(parsed.warnings.filter((w) => w.code === 'charts' || w.code === 'drawings')).toEqual([])
    const charts = parsed.workbook.sheets[0]!.charts ?? []
    expect(charts).toHaveLength(8)
    expect(charts.map((c) => c.type)).toEqual([
      'column',
      'bar',
      'line',
      'area',
      'pie',
      'doughnut',
      'scatter',
      'combo'
    ])
    expect(charts[0]!.title).toBe('Stacked Sales')
    expect(charts[0]!.grouping).toBe('stacked')
    expect(charts[0]!.legendPosition).toBe('top')
    expect(charts[0]!.xAxisTitle).toBe('Months')
    expect(charts[0]!.yAxisTitle).toBe('USD')
    expect(charts[0]!.showDataLabels).toBe(true)
    expect(charts[0]!.anchor).toEqual(anchorBase)
    expect(charts[1]!.grouping).toBe('percentStacked')
    expect(charts[2]!.series[0]!.color).toBe('#EA580C')
    expect(charts[2]!.series[0]!.smooth).toBe(true)
    expect(charts[2]!.series[0]!.showMarkers).toBe(true)
    expect(charts[6]!.series[0]!.xValuesFormula).toBe('Dashboard!$B$2:$B$4')
    expect(charts[7]!.series[0]!.chartType).toBe('column')
    expect(charts[7]!.series[1]!.chartType).toBe('line')
  })

  it('preserves non-chart <xdr:pic>, unmodified charts + companion style/colors parts, unsupported bar3DChart, handles duplicateSheet, and prunes orphans cleanly (Review Focus #3)', () => {
    let baseWb = makeDataWorkbook()
    baseWb.sheets.push({
      name: 'Extra',
      rowCount: 20,
      colCount: 10,
      cells: { A1: { value: 'K' }, B1: { value: 'V' }, A2: { value: 'X' }, B2: { value: 5 } },
      merges: [],
      colWidths: {},
      rowHeights: {}
    })
    baseWb = addChart(baseWb, 0, {
      type: 'column',
      title: 'ModeledChart',
      dataRange: { startRow: 0, startCol: 0, endRow: 3, endCol: 1 }
    })
    baseWb = addChart(baseWb, 1, {
      type: 'line',
      title: 'ExtraSheetChart',
      dataRange: { startRow: 0, startCol: 0, endRow: 1, endCol: 1 }
    })

    const rawBuf = writeXlsxWorkbook(baseWb)
    const zip = ZipArchive.fromBuffer(rawBuf)

    // 1. Inject custom <c:trendline/> into chart1.xml + companion xl/charts/_rels/chart1.xml.rels -> style1.xml & colors1.xml
    const c1Xml = zip.readText('xl/charts/chart1.xml')!.replace('</c:ser>', '<c:trendline><c:trendlineType val="linear"/></c:trendline></c:ser>')
    zip.set('xl/charts/chart1.xml', c1Xml)
    zip.set('xl/charts/style1.xml', '<?xml version="1.0" encoding="UTF-8"?><cs:chartStyle xmlns:cs="http://schemas.microsoft.com/office/drawing/2012/chartStyle" id="1"/>')
    zip.set('xl/charts/colors1.xml', '<?xml version="1.0" encoding="UTF-8"?><cs:colorStyle xmlns:cs="http://schemas.microsoft.com/office/drawing/2012/chartStyle" id="1"/>')
    zip.set(
      'xl/charts/_rels/chart1.xml.rels',
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyle" Type="http://schemas.microsoft.com/office/2011/relationships/chartStyle" Target="style1.xml"/><Relationship Id="rIdColors" Type="http://schemas.microsoft.com/office/2011/relationships/chartColorStyle" Target="colors1.xml"/></Relationships>'
    )

    // 2. Inject an unsupported <c:bar3DChart> (chart99.xml) AND a non-chart image <xdr:pic> into drawing1.xml!
    const bar3dXml =
      '<?xml version="1.0" encoding="UTF-8"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>3D Revenue</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:bar3DChart><c:barDir val="col"/></c:bar3DChart></c:plotArea></c:chart></c:chartSpace>'
    zip.set('xl/charts/chart99.xml', bar3dXml)
    zip.set('xl/media/image1.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    const dr1Root = parseXml(zip.readText('xl/drawings/drawing1.xml')!)
    const extraAnchors = parseXml(
      '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">' +
        '<xdr:twoCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>6</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>2</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>10</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="50" name="Logo"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rIdImg"/></xdr:blipFill><xdr:spPr/></xdr:pic><xdr:clientData/></xdr:twoCellAnchor>' +
        '<xdr:twoCellAnchor><xdr:from><xdr:col>6</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>15</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>11</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>25</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="51" name="Chart3D"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rIdChart3D"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>' +
      '</xdr:wsDr>'
    )
    dr1Root.children.push(...extraAnchors.children)
    zip.set('xl/drawings/drawing1.xml', serializeXml(dr1Root, { declaration: true }))

    const dr1Rels = parseXml(zip.readText('xl/drawings/_rels/drawing1.xml.rels')!)
    dr1Rels.children.push(
      {
        type: 'element',
        name: 'Relationship',
        attrs: {
          Id: 'rIdImg',
          Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
          Target: '../media/image1.png'
        },
        children: []
      },
      {
        type: 'element',
        name: 'Relationship',
        attrs: {
          Id: 'rIdChart3D',
          Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart',
          Target: '../charts/chart99.xml'
        },
        children: []
      }
    )
    zip.set('xl/drawings/_rels/drawing1.xml.rels', serializeXml(dr1Rels, { declaration: true }))

    const ctRoot = parseXml(zip.readText('[Content_Types].xml')!)
    ctRoot.children.push(
      { type: 'element', name: 'Override', attrs: { PartName: '/xl/charts/chart99.xml', ContentType: 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml' }, children: [] },
      { type: 'element', name: 'Override', attrs: { PartName: '/xl/charts/style1.xml', ContentType: 'application/vnd.ms-office.chartstyle+xml' }, children: [] },
      { type: 'element', name: 'Override', attrs: { PartName: '/xl/charts/colors1.xml', ContentType: 'application/vnd.ms-office.chartcolorstyle+xml' }, children: [] }
    )
    zip.set('[Content_Types].xml', serializeXml(ctRoot, { declaration: true }))
    const richBuf = zip.toBuffer()

    // Read rich workbook: should see 2 charts on sheet 0 (ModeledChart + unsupported bar3DChart), plus warnings for bar3DChart & image
    const parsedRich = readXlsxWorkbook(richBuf)
    expect(parsedRich.warnings.some((w) => w.code === 'charts')).toBe(true)
    expect(parsedRich.warnings.some((w) => w.code === 'drawings')).toBe(true)
    const s0Charts = parsedRich.workbook.sheets[0]!.charts!
    expect(s0Charts).toHaveLength(2)
    const chart3d = s0Charts.find((c) => c.unsupportedType === 'bar3DChart')!
    expect(chart3d.title).toBe('3D Revenue')

    // Move bar3DChart anchor ONLY + patch save: MUST preserve <xdr:pic>, unmodified ModeledChart (<c:trendline> + style1/colors1), and bar3DChart XML!
    let movedWb = moveResizeChart(parsedRich.workbook, 0, chart3d.id, {
      ...chart3d.anchor,
      fromCol: 7,
      toCol: 12
    })
    const patchedBuf1 = writeXlsxWorkbook(movedWb, richBuf)
    const pZip1 = ZipArchive.fromBuffer(patchedBuf1)
    expect(pZip1.readText('xl/drawings/drawing1.xml')).toContain('xdr:pic')
    expect(pZip1.readText('xl/drawings/_rels/drawing1.xml.rels')).toContain('../media/image1.png')
    // Unmodified chart1 XML retains custom <c:trendline> and companion style/colors parts
    const preservedChartFiles = pZip1.list().filter((p) => /^xl\/charts\/chart\d+\.xml$/i.test(p))
    const allChartContents = preservedChartFiles.map((p) => pZip1.readText(p) ?? '').join('\n')
    expect(allChartContents).toContain('<c:trendline>')
    expect(allChartContents).toContain('<c:bar3DChart>')
    expect(pZip1.list().some((p) => p.includes('style'))).toBe(true)
    expect(pZip1.list().some((p) => p.includes('colors'))).toBe(true)

    // Duplicate sheet 0 (contains unmodified + unsupported charts) & patch save -> copies raw XML to fresh chart parts!
    const dupWb = duplicateSheet(movedWb, 0)
    const dupBuf = writeXlsxWorkbook(dupWb, richBuf)
    const dupParsed = readXlsxWorkbook(dupBuf)
    expect(dupParsed.workbook.sheets[1]!.charts).toHaveLength(2)
    expect(dupParsed.workbook.sheets[1]!.charts!.some((c) => c.unsupportedType === 'bar3DChart')).toBe(true)

    // Delete Extra sheet AND delete ModeledChart on sheet 0 -> prunes orphaned chart + style1/colors1 while keeping <xdr:pic> and bar3DChart!
    const modeledChart = s0Charts.find((c) => !c.unsupportedType)!
    let prunedWb = deleteSheet(movedWb, 1)
    prunedWb = deleteChart(prunedWb, 0, modeledChart.id)
    const prunedBuf = writeXlsxWorkbook(prunedWb, richBuf)
    const prunedZip = ZipArchive.fromBuffer(prunedBuf)
    expect(prunedZip.readText('xl/drawings/drawing1.xml')).toContain('xdr:pic')
    expect(prunedZip.list().filter((p) => /^xl\/charts\/chart\d+\.xml$/i.test(p))).toHaveLength(1)
    expect(prunedZip.list().some((p) => p.includes('style1.xml'))).toBe(false)
    expect(prunedZip.list().some((p) => p.includes('colors1.xml'))).toBe(false)
    expect(prunedZip.list().filter((p) => /^xl\/drawings\/drawing\d+\.xml$/i.test(p))).toHaveLength(1)

    // Deleting the last chart on a sheet with NO images removes <drawing> completely
    const cleanSheetWb = deleteChart(baseWb, 1, baseWb.sheets[1]!.charts![0]!.id)
    const cleanBuf = writeXlsxWorkbook(cleanSheetWb, rawBuf)
    const cleanZip = ZipArchive.fromBuffer(cleanBuf)
    const ws2Root = parseXml(cleanZip.readText('xl/worksheets/sheet2.xml')!)
    expect(findChildLocal(ws2Root, 'drawing')).toBeUndefined()
  })

  it('validates ECMA-376 <c:overlap> order, formula-less scatter <c:numLit>, chartsheet path reservation, and protects non-chart theme/media targets during orphan pruning (Review Fixes #1, #2, #3, #4)', () => {
    // #3 & #4: Stacked column <c:overlap> must come AFTER <c:ser>/<c:dLbls> and BEFORE <c:axId>;
    // formula-less scatter series must emit <c:numLit>, NOT bare <c:numCache>!
    let wb = makeDataWorkbook()
    wb = addChart(wb, 0, {
      type: 'column',
      grouping: 'stacked',
      dataRange: { startRow: 0, startCol: 0, endRow: 3, endCol: 2 },
      showDataLabels: true
    })
    wb = addChart(wb, 0, {
      type: 'scatter',
      series: [{ name: 'LitXY', cachedXValues: [1, 2, 3], cachedValues: [10, 20, 30] }]
    })
    const buf = writeXlsxWorkbook(wb)
    const zip = ZipArchive.fromBuffer(buf)

    const barChartRoot = parseXml(zip.readText('xl/charts/chart1.xml')!)
    const plotArea = findChildLocal(findChildLocal(barChartRoot, 'chart'), 'plotArea')!
    const barChartEl = findChildLocal(plotArea, 'barChart')!
    const barChildNames = barChartEl.children
      .filter((c) => c.type === 'element')
      .map((c) => c.name.replace(/^c:/, ''))
    const lastSerIdx = barChildNames.lastIndexOf('ser')
    const overlapIdx = barChildNames.indexOf('overlap')
    const firstAxIdx = barChildNames.indexOf('axId')
    expect(overlapIdx).toBeGreaterThan(lastSerIdx)
    expect(overlapIdx).toBeLessThan(firstAxIdx)

    const scatterXml = zip.readText('xl/charts/chart2.xml')!
    expect(scatterXml).toContain('<c:numLit>')
    expect(scatterXml).not.toContain('<c:xVal><c:numCache')
    expect(scatterXml).not.toContain('<c:yVal><c:numCache')
    const roundTripped = readXlsxWorkbook(buf)
    expect(roundTripped.workbook.sheets[0]!.charts![1]!.series[0]!.cachedXValues).toEqual([1, 2, 3])
    expect(roundTripped.workbook.sheets[0]!.charts![1]!.series[0]!.cachedValues).toEqual([10, 20, 30])

    // #1 & #2: Inject a chartsheet owning drawing1.xml/chart1.xml AND a theme1.xml + shared image1.png referenced by sheet1's chart rels!
    const baseWb = makeDataWorkbook()
    const baseWithChart = addChart(baseWb, 0, {
      type: 'column',
      title: 'SheetChart',
      dataRange: { startRow: 0, startCol: 0, endRow: 3, endCol: 1 }
    })
    const baseBuf = writeXlsxWorkbook(baseWithChart)
    const z2 = ZipArchive.fromBuffer(baseBuf)

    // Move worksheet's chart to chart2/drawing2 and add a standalone chartsheet referencing drawing1/chart1!
    const s1ChartXml = z2.readText('xl/charts/chart1.xml')!
    const s1DrXml = z2.readText('xl/drawings/drawing1.xml')!
    z2.set('xl/charts/chart2.xml', s1ChartXml)
    z2.set('xl/drawings/drawing2.xml', s1DrXml)
    z2.set(
      'xl/drawings/_rels/drawing2.xml.rels',
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart2.xml"/></Relationships>'
    )
    z2.set(
      'xl/worksheets/_rels/sheet1.xml.rels',
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing2.xml"/></Relationships>'
    )
    // Add theme1.xml & shared image1.png referenced from chart2.xml.rels (MUST NOT be pruned when chart2 is deleted!)
    z2.set('xl/theme/theme1.xml', '<?xml version="1.0" encoding="UTF-8"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office"/>')
    z2.set('xl/media/image1.png', Buffer.from([1, 2, 3, 4]))
    z2.set(
      'xl/charts/_rels/chart2.xml.rels',
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdTh" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/><Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/></Relationships>'
    )

    // Add chartsheet1 referencing drawing1/chart1
    z2.set('xl/charts/chart1.xml', '<?xml version="1.0" encoding="UTF-8"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:title><c:tx><c:rich><a:bodyPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"/><a:lstStyle xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"/><a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:r><a:t>PRESERVED_CHARTSHEET</a:t></a:r></a:p></c:rich></c:tx></c:title></c:chart></c:chartSpace>')
    z2.set('xl/chartsheets/sheet1.xml', '<?xml version="1.0" encoding="UTF-8"?><chartsheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><drawing r:id="rId1"/></chartsheet>')
    z2.set(
      'xl/chartsheets/_rels/sheet1.xml.rels',
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>'
    )
    const wbXmlRoot = parseXml(z2.readText('xl/workbook.xml')!)
    const sheetsNode = findChildLocal(wbXmlRoot, 'sheets')!
    sheetsNode.children.push({
      type: 'element',
      name: 'sheet',
      attrs: { name: 'Chart1', sheetId: '2', 'r:id': 'rIdCs1' },
      children: []
    })
    z2.set('xl/workbook.xml', serializeXml(wbXmlRoot, { declaration: true }))
    const wbRelsRoot = parseXml(z2.readText('xl/_rels/workbook.xml.rels')!)
    wbRelsRoot.children.push({
      type: 'element',
      name: 'Relationship',
      attrs: {
        Id: 'rIdCs1',
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chartsheet',
        Target: 'chartsheets/sheet1.xml'
      },
      children: []
    })
    z2.set('xl/_rels/workbook.xml.rels', serializeXml(wbRelsRoot, { declaration: true }))
    const richBuf = z2.toBuffer()

    // Patch: delete old SheetChart and add a brand-new Line chart on Dashboard!
    const parsed = readXlsxWorkbook(richBuf)
    let nextWb = deleteChart(parsed.workbook, 0, parsed.workbook.sheets[0]!.charts![0]!.id)
    nextWb = addChart(nextWb, 0, {
      type: 'line',
      title: 'NewWorksheetChart',
      dataRange: { startRow: 0, startCol: 0, endRow: 3, endCol: 1 }
    })
    const patchedBuf = writeXlsxWorkbook(nextWb, richBuf)
    const pZip = ZipArchive.fromBuffer(patchedBuf)

    // #1: xl/theme/theme1.xml and xl/media/image1.png MUST STILL EXIST!
    expect(pZip.has('xl/theme/theme1.xml')).toBe(true)
    expect(pZip.has('xl/media/image1.png')).toBe(true)

    // #2: Chartsheet's chart1.xml MUST NOT be overwritten by NewWorksheetChart!
    expect(pZip.readText('xl/charts/chart1.xml')).toContain('PRESERVED_CHARTSHEET')
    // And NewWorksheetChart must round-trip intact!
    const finalRead = readXlsxWorkbook(patchedBuf)
    expect(finalRead.workbook.sheets[0]!.charts![0]!.title).toBe('NewWorksheetChart')
  })
})
