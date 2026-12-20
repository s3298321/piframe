import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { bundledPythonPath, notebookWorkerPath } from '../../src/main/python/bundled-python'
import { PythonNotebookKernel } from '../../src/main/python/kernel'
import type { NotebookOutput } from '../../src/shared/types'

function findTestPython(): string | null {
  const bundled = bundledPythonPath()
  if (existsSync(bundled)) {
    return bundled
  }
  for (const candidate of ['/opt/homebrew/bin/python3', '/usr/bin/python3', 'python3']) {
    try {
      const out = execFileSync(candidate, ['-c', 'import sys; print(sys.executable)'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim()
      if (out) return out
    } catch {
      // Try next candidate.
    }
  }
  return null
}

const TEST_PYTHON = findTestPython()

describe.skipIf(!TEST_PYTHON)('PythonNotebookKernel + worker.py', () => {
  const kernels: PythonNotebookKernel[] = []
  const tempDirs: string[] = []

  function startKernel(): PythonNotebookKernel {
    const cwd = mkdtempSync(join(tmpdir(), 'piframe-kernel-test-'))
    tempDirs.push(cwd)
    const kernel = new PythonNotebookKernel({
      pythonPath: TEST_PYTHON!,
      workerPath: notebookWorkerPath(),
      cwd
    })
    kernels.push(kernel)
    return kernel
  }

  afterEach(async () => {
    await Promise.allSettled(kernels.splice(0).map((k) => k.stop()))
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('captures stdout, stderr, and trailing expression execute_result', async () => {
    const kernel = startKernel()
    const streamed: NotebookOutput[] = []

    const res = await kernel.execute(
      [
        'import sys, os',
        'print("hello stdout")',
        'os.write(1, b"raw-fd-out\\n")',
        'print("warn stderr", file=sys.stderr)',
        '6 * 7'
      ].join('\n'),
      'test.ipynb#c1',
      (output) => streamed.push(output)
    )

    expect(res.ok).toBe(true)
    expect(res.executionCount).toBe(1)

    const stdoutText = res.outputs
      .filter((o) => o.output_type === 'stream' && o.name === 'stdout')
      .map((o) => (o.output_type === 'stream' ? o.text : ''))
      .join('')
    const stderrText = res.outputs
      .filter((o) => o.output_type === 'stream' && o.name === 'stderr')
      .map((o) => (o.output_type === 'stream' ? o.text : ''))
      .join('')
    const execResult = res.outputs.find((o) => o.output_type === 'execute_result')

    expect(stdoutText).toContain('hello stdout')
    expect(stdoutText).toContain('raw-fd-out')
    expect(stderrText).toContain('warn stderr')
    expect(execResult).toBeDefined()
    if (execResult && execResult.output_type === 'execute_result') {
      expect(execResult.execution_count).toBe(1)
      expect(execResult.data['text/plain']).toBe('42')
    }
    expect(streamed.length).toBeGreaterThan(0)
  })

  it('suppresses execute_result on trailing semicolon even with comment', async () => {
    const kernel = startKernel()
    const res = await kernel.execute('123 + 456; # suppress', 'test.ipynb#c1', () => {})
    expect(res.ok).toBe(true)
    expect(res.outputs.some((o) => o.output_type === 'execute_result')).toBe(false)
  })

  it('extracts rich MIME bundles (_repr_html_, _repr_png_, display, IPython.display)', async () => {
    const kernel = startKernel()

    const htmlRes = await kernel.execute(
      [
        'class Card:',
        '    def _repr_html_(self):',
        '        return "<div><b>Rich</b></div>"',
        '    def _repr_png_(self):',
        '        return b"\\x89PNG\\r\\n\\x1a\\nfake"',
        'Card()'
      ].join('\n'),
      'test.ipynb#c1',
      () => {}
    )

    expect(htmlRes.ok).toBe(true)
    const execResult = htmlRes.outputs.find((o) => o.output_type === 'execute_result')
    expect(execResult).toBeDefined()
    if (execResult && execResult.output_type === 'execute_result') {
      expect(execResult.data['text/html']).toBe('<div><b>Rich</b></div>')
      expect(execResult.data['image/png']).toBe(
        Buffer.from('\x89PNG\r\n\x1a\nfake', 'latin1').toString('base64')
      )
      expect(typeof execResult.data['text/plain']).toBe('string')
    }

    const displayRes = await kernel.execute(
      [
        'class MdObj:',
        '    def _repr_markdown_(self):',
        '        return "# Heading"',
        'display(MdObj())',
        'from IPython.display import HTML, display as ip_display',
        'ip_display(HTML("<p>from-shim</p>"))'
      ].join('\n'),
      'test.ipynb#c2',
      () => {}
    )

    expect(displayRes.ok).toBe(true)
    const displays = displayRes.outputs.filter((o) => o.output_type === 'display_data')
    expect(displays.length).toBe(2)
    if (displays[0]?.output_type === 'display_data') {
      expect(displays[0].data['text/markdown']).toBe('# Heading')
    }
    if (displays[1]?.output_type === 'display_data') {
      expect(displays[1].data['text/html']).toBe('<p>from-shim</p>')
    }
  })

  it('persists __main__ namespace, history _, __, _n, and survives errors', async () => {
    const kernel = startKernel()

    const r1 = await kernel.execute('x = 10\nx + 5', 'test.ipynb#c1', () => {})
    expect(r1.ok).toBe(true)
    expect(r1.executionCount).toBe(1)

    const rErr = await kernel.execute('1 / 0', 'test.ipynb#c2', () => {})
    expect(rErr.ok).toBe(false)
    const errOut = rErr.outputs.find((o) => o.output_type === 'error')
    expect(errOut).toBeDefined()
    if (errOut && errOut.output_type === 'error') {
      expect(errOut.ename).toBe('ZeroDivisionError')
      expect(errOut.traceback.join('\n')).toContain('ZeroDivisionError')
      expect(errOut.traceback.join('\n')).not.toContain('worker.py')
    }

    const r3 = await kernel.execute('(x, _, _1)', 'test.ipynb#c3', () => {})
    expect(r3.ok).toBe(true)
    expect(r3.executionCount).toBe(3)
    const execOut = r3.outputs.find((o) => o.output_type === 'execute_result')
    expect(execOut?.output_type === 'execute_result' ? execOut.data['text/plain'] : '').toBe(
      '(10, 15, 15)'
    )
  })

  it('handles soft SIGINT interrupt while preserving __main__ state', async () => {
    const kernel = startKernel()

    const setup = await kernel.execute('preserved = "still-alive"', 'test.ipynb#c1', () => {})
    expect(setup.ok).toBe(true)

    let started = false
    const sleepPromise = kernel.execute(
      'import time\nprint("sleeping", flush=True)\ntime.sleep(10)',
      'test.ipynb#c2',
      (out) => {
        if (out.output_type === 'stream' && out.text.includes('sleeping') && !started) {
          started = true
          kernel.interrupt()
        }
      }
    )

    const interrupted = await sleepPromise
    expect(interrupted.ok).toBe(false)
    expect(interrupted.interrupted).toBe(true)
    const err = interrupted.outputs.find((o) => o.output_type === 'error')
    expect(err?.output_type === 'error' ? err.ename : '').toBe('KeyboardInterrupt')
    expect(kernel.stopped).toBe(false)

    // Verify __main__ state survived the interrupt!
    const after = await kernel.execute('preserved', 'test.ipynb#c3', () => {})
    expect(after.ok).toBe(true)
    const res = after.outputs.find((o) => o.output_type === 'execute_result')
    expect(res?.output_type === 'execute_result' ? res.data['text/plain'] : '').toBe(
      "'still-alive'"
    )
  }, 15_000)

  it('supports %pip and !shell convenience line magics', async () => {
    const kernel = startKernel()

    const shellRes = await kernel.execute('!echo hello-from-shell', 'test.ipynb#c1', () => {})
    expect(shellRes.ok).toBe(true)
    const shellText = shellRes.outputs
      .filter((o) => o.output_type === 'stream' && o.name === 'stdout')
      .map((o) => (o.output_type === 'stream' ? o.text : ''))
      .join('')
    expect(shellText).toContain('hello-from-shell')

    const pipRes = await kernel.execute('%pip --version', 'test.ipynb#c2', () => {})
    expect(pipRes.ok).toBe(true)
    const pipText = pipRes.outputs
      .filter((o) => o.output_type === 'stream')
      .map((o) => (o.output_type === 'stream' ? o.text : ''))
      .join('')
    expect(pipText.toLowerCase()).toContain('pip')
  }, 15_000)

  it('stops cleanly and marks kernel stopped', async () => {
    const kernel = startKernel()
    await kernel.waitUntilReady()
    expect(kernel.isReady).toBe(true)
    await kernel.stop()
    expect(kernel.stopped).toBe(true)
    await expect(kernel.execute('1 + 1', 'test.ipynb#c1', () => {})).rejects.toThrow()
  })
})
