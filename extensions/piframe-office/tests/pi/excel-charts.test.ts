import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ZipArchive } from '../../src/main/project/office/ooxml'
import { createExcelEditTool, createExcelReadTool } from '../../src/pi/excel-tools'
import { clearLiveSpreadsheetViewForTests } from '../../src/shared/spreadsheet-view-state'

describe('Pi Excel tools — Embedded Charts (excel_read & excel_edit)', () => {
  let tempDir: string
  const readTool = createExcelReadTool()
  const editTool = createExcelEditTool()

  beforeEach(() => {
    tempDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'piframe-excel-charts-')))
    clearLiveSpreadsheetViewForTests()
  })

  afterEach(() => {
    clearLiveSpreadsheetViewForTests()
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('adds, inspects (mode=charts/overview/table), updates, and deletes charts via Pi tools with full .xlsx persistence (Review Focus #4)', async () => {
    const ctx = { cwd: tempDir }

    // 1. Create workbook + auto-inferred column chart + explicit combo chart
    const createRes = await editTool.execute(
      'tc-ch-1',
      {
        path: 'charts.xlsx',
        createIfMissing: true,
        operations: [
          {
            op: 'setRange',
            startCell: 'A1',
            values: [
              ['Quarter', 'Revenue', 'Profit'],
              ['Q1', 120, 30],
              ['Q2', 150, 45],
              ['Q3', 190, 60]
            ]
          },
          {
            op: 'addChart',
            type: 'column',
            title: 'Quarterly Sales',
            dataRange: 'A1:C4',
            anchorRange: 'E2:K15',
            legendPosition: 'bottom',
            yAxisTitle: 'USD ($K)'
          },
          {
            op: 'addChart',
            chartType: 'combo',
            title: 'Rev vs Profit',
            series: [
              {
                name: 'Revenue',
                categoriesFormula: 'Sheet1!$A$2:$A$4',
                valuesFormula: 'Sheet1!$B$2:$B$4',
                chartType: 'column'
              },
              {
                name: 'Profit',
                categoriesFormula: 'Sheet1!$A$2:$A$4',
                valuesFormula: 'Sheet1!$C$2:$C$4',
                chartType: 'line'
              }
            ],
            anchorRange: 'E17:K30'
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(createRes.isError).toBeUndefined()
    expect(createRes.content[0]!.text).toContain('addChart')

    // Verify .xlsx on disk has ChartML + <c:numCache>
    const diskZip = ZipArchive.fromBuffer(readFileSync(path.join(tempDir, 'charts.xlsx')))
    const chart1Xml = diskZip.readText('xl/charts/chart1.xml') ?? ''
    expect(chart1Xml).toContain('<c:numCache')
    expect(chart1Xml).toContain('120')

    // 2. Read mode="charts"
    const readCharts = await readTool.execute(
      'tc-ch-2',
      { path: 'charts.xlsx', mode: 'charts' },
      undefined,
      undefined,
      ctx
    )
    expect(readCharts.isError).toBeUndefined()
    const chartsText = readCharts.content[0]!.text
    expect(chartsText).toContain('chart-1')
    expect(chartsText).toContain('Quarterly Sales')
    expect(chartsText).toContain('column')
    expect(chartsText).toContain('E2:K15')
    expect(chartsText).toContain('Sheet1!$B$2:$B$4')
    expect(chartsText).toContain('Rev vs Profit')
    expect(chartsText).toContain('combo')

    // 3. Read mode="overview" & mode="table" include concise chart summaries
    const readOverview = await readTool.execute(
      'tc-ch-3',
      { path: 'charts.xlsx', mode: 'overview' },
      undefined,
      undefined,
      ctx
    )
    expect(readOverview.content[0]!.text).toContain('Quarterly Sales')
    expect(readOverview.content[0]!.text).toContain('E2:K15')

    const readTable = await readTool.execute(
      'tc-ch-4',
      { path: 'charts.xlsx', mode: 'table', range: 'A1:C4' },
      undefined,
      undefined,
      ctx
    )
    expect(readTable.content[0]!.text).toContain('Quarterly Sales')

    // 4. updateChart by chartId -> updates type, title, grouping, legendPosition, showDataLabels, anchorRange
    const updRes = await editTool.execute(
      'tc-ch-5',
      {
        path: 'charts.xlsx',
        operations: [
          {
            op: 'updateChart',
            chartId: 'chart-1',
            chartType: 'bar',
            title: 'Updated Bar',
            grouping: 'stacked',
            legendPosition: 'top',
            showDataLabels: true,
            anchorRange: 'F3:L16'
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(updRes.isError).toBeUndefined()

    const afterUpd = await readTool.execute(
      'tc-ch-6',
      { path: 'charts.xlsx', mode: 'charts' },
      undefined,
      undefined,
      ctx
    )
    expect(afterUpd.content[0]!.text).toContain('Updated Bar')
    expect(afterUpd.content[0]!.text).toContain('bar')
    expect(afterUpd.content[0]!.text).toContain('stacked')
    expect(afterUpd.content[0]!.text).toContain('F3:L16')

    // 5. deleteChart both charts -> cleans up xl/charts/ & xl/drawings/ on disk
    const delRes = await editTool.execute(
      'tc-ch-7',
      {
        path: 'charts.xlsx',
        operations: [
          { op: 'deleteChart', chartId: 'chart-1' },
          { op: 'deleteChart', title: 'Rev vs Profit' }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(delRes.isError).toBeUndefined()

    const afterDel = await readTool.execute(
      'tc-ch-8',
      { path: 'charts.xlsx', mode: 'charts' },
      undefined,
      undefined,
      ctx
    )
    expect(afterDel.content[0]!.text).toContain('No charts')

    const cleanZip = ZipArchive.fromBuffer(readFileSync(path.join(tempDir, 'charts.xlsx')))
    expect(cleanZip.list().filter((p) => p.startsWith('xl/charts/'))).toEqual([])
    expect(cleanZip.list().filter((p) => p.startsWith('xl/drawings/'))).toEqual([])
  })
})
