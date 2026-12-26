import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PythonNotebookKernel } from '../src/main/kernel'
import type { NotebookOutput } from '../src/shared/types'

function findTestPython(): string | null {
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
const WORKER_PATH = path.resolve(__dirname, '../resources/worker.py')

describe.skipIf(!TEST_PYTHON)('PythonNotebookKernel + resources/worker.py', () => {
  const kernels: PythonNotebookKernel[] = []
  const tempDirs: string[] = []

  function startKernel(): PythonNotebookKernel {
    const cwd = mkdtempSync(path.join(tmpdir(), 'piframe-nb-kernel-'))
    tempDirs.push(cwd)
    const kernel = new PythonNotebookKernel({
      pythonPath: TEST_PYTHON!,
      workerPath: WORKER_PATH,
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

  it('captures stdout, stderr, raw fd 1, and trailing expression execute_result', async () => {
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
    expect(execResult?.output_type === 'execute_result' ? execResult.data['text/plain'] : '').toBe(
      '42'
    )
    expect(streamed.length).toBeGreaterThan(0)
  })

  it('suppresses execute_result on trailing semicolon', async () => {
    const kernel = startKernel()
    const res = await kernel.execute('100 + 23; # silent', 'test.ipynb#c1', () => {})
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
    expect(execResult?.output_type).toBe('execute_result')
    if (execResult?.output_type === 'execute_result') {
      expect(execResult.data['text/html']).toBe('<div><b>Rich</b></div>')
      expect(execResult.data['image/png']).toBe(
        Buffer.from('\x89PNG\r\n\x1a\nfake', 'latin1').toString('base64')
      )
    }

    const displayRes = await kernel.execute(
      [
        'from IPython.display import HTML, display as ip_display',
        'ip_display(HTML("<p>from-display</p>"))'
      ].join('\n'),
      'test.ipynb#c2',
      () => {}
    )
    expect(displayRes.ok).toBe(true)
    const disp = displayRes.outputs.find((o) => o.output_type === 'display_data')
    expect(disp?.output_type === 'display_data' ? disp.data['text/html'] : '').toBe(
      '<p>from-display</p>'
    )
  })

  it('persists __main__ namespace across cells and strips worker.py from tracebacks', async () => {
    const kernel = startKernel()
    const r1 = await kernel.execute('x = 10\nx + 5', 'test.ipynb#c1', () => {})
    expect(r1.ok).toBe(true)

    const rErr = await kernel.execute('1 / 0', 'test.ipynb#c2', () => {})
    expect(rErr.ok).toBe(false)
    const errOut = rErr.outputs.find((o) => o.output_type === 'error')
    expect(errOut?.output_type).toBe('error')
    if (errOut?.output_type === 'error') {
      expect(errOut.ename).toBe('ZeroDivisionError')
      expect(errOut.traceback.join('\n')).not.toContain('worker.py')
    }

    const r3 = await kernel.execute('(x, _, _1)', 'test.ipynb#c3', () => {})
    expect(r3.ok).toBe(true)
    const execOut = r3.outputs.find((o) => o.output_type === 'execute_result')
    expect(execOut?.output_type === 'execute_result' ? execOut.data['text/plain'] : '').toBe(
      '(10, 15, 15)'
    )
  })

  it('handles soft SIGINT interrupt while preserving state and stops cleanly', async () => {
    const kernel = startKernel()
    await kernel.execute('preserved = "alive"', 'test.ipynb#c1', () => {})

    let interruptedSent = false
    const sleepPromise = kernel.execute(
      'import time\nprint("sleeping", flush=True)\ntime.sleep(10)',
      'test.ipynb#c2',
      (out) => {
        if (out.output_type === 'stream' && out.text.includes('sleeping') && !interruptedSent) {
          interruptedSent = true
          kernel.interrupt()
        }
      }
    )

    const interrupted = await sleepPromise
    expect(interrupted.ok).toBe(false)
    expect(interrupted.interrupted).toBe(true)
    expect(kernel.stopped).toBe(false)

    const after = await kernel.execute('preserved', 'test.ipynb#c3', () => {})
    const res = after.outputs.find((o) => o.output_type === 'execute_result')
    expect(res?.output_type === 'execute_result' ? res.data['text/plain'] : '').toBe("'alive'")

    await kernel.stop()
    expect(kernel.stopped).toBe(true)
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

  it('starts cleanly under stdlib-only Python (-S) when IPython is not installed', async () => {
    const { spawn } = await import('node:child_process')
    const { status, eventsOut, stderr } = await new Promise<{
      status: number | null
      eventsOut: string
      stderr: string
    }>((resolve, reject) => {
      const child = spawn(TEST_PYTHON!, ['-S', '-u', WORKER_PATH], {
        stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe']
      })
      let events = ''
      let err = ''
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        reject(new Error(`worker.py timed out. stderr=${err}`))
      }, 10_000)
      child.stderr?.on('data', (chunk) => {
        err += String(chunk)
      })
      child.stdio[4]?.on('data', (chunk) => {
        events += String(chunk)
      })
      child.on('error', (e) => {
        clearTimeout(timer)
        reject(e)
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        resolve({ status: code, eventsOut: events, stderr: err })
      })
      // Close fd 3 immediately so worker.py emits {"type":"ready"} and exits cleanly on EOF.
      ;(child.stdio[3] as import('node:stream').Writable).end()
    })
    expect(status, `worker.py stderr:\n${stderr}`).toBe(0)
    expect(eventsOut).toContain('"type": "ready"')
  })
})
