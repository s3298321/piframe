import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import piframeOfficeExtension from '../../index'
import type { PiToolDefinition } from '../../src/pi/tool-utils'

describe('piframe-office Pi extension registration & bundled pi-extension.mjs', () => {
  it('registers excel_read, excel_edit, word_read, word_edit, and /office command cleanly', () => {
    const tools: PiToolDefinition[] = []
    const commands = new Map<
      string,
      { description?: string; handler: (args: string, ctx: { ui?: { notify?: (m: string, t?: string) => void } }) => void }
    >()

    piframeOfficeExtension({
      registerTool: (tool) => tools.push(tool),
      registerCommand: (name, opts) => commands.set(name, opts)
    })

    expect(tools.map((t) => t.name)).toEqual([
      'excel_read',
      'excel_edit',
      'excel_open_sheet',
      'word_read',
      'word_edit'
    ])

    for (const tool of tools) {
      expect(tool.label.length).toBeGreaterThan(0)
      expect(tool.description.length).toBeGreaterThan(20)
      expect(tool.promptSnippet).toBeTruthy()
      expect(tool.promptGuidelines?.length).toBeGreaterThan(0)
      expect(tool.parameters).toMatchObject({ type: 'object', required: expect.arrayContaining(['path']) })
    }

    expect(tools[0]!.executionMode).toBe('parallel')
    expect(tools[1]!.executionMode).toBe('sequential')
    expect(tools[2]!.executionMode).toBe('sequential')
    expect(tools[3]!.executionMode).toBe('parallel')
    expect(tools[4]!.executionMode).toBe('sequential')

    expect(commands.has('office')).toBe(true)
    const notify = vi.fn()
    commands.get('office')!.handler('', { ui: { notify } })
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('excel_edit'), 'info')
  })

  it('loads the pre-bundled dist/piframe/pi-extension.mjs with zero runtime dependencies', async () => {
    const bundlePath = path.resolve(process.cwd(), 'dist/piframe/pi-extension.mjs')
    expect(existsSync(bundlePath)).toBe(true)

    const mod = (await import(pathToFileURL(bundlePath).href)) as {
      default: (pi: { registerTool?: (t: PiToolDefinition) => void; registerCommand?: (n: string, o: unknown) => void }) => void
    }
    expect(typeof mod.default).toBe('function')

    const tools: PiToolDefinition[] = []
    mod.default({
      registerTool: (tool) => tools.push(tool)
    })
    expect(tools.map((t) => t.name)).toEqual([
      'excel_read',
      'excel_edit',
      'excel_open_sheet',
      'word_read',
      'word_edit'
    ])
  })
})
