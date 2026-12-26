import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  bindChildTerminationSignals,
  terminateChildProcess,
  TERMINATION_SIGNALS
} from '../../scripts/electron.mjs'

class FakeChildProcess extends EventEmitter {
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  kill = vi.fn((signal?: NodeJS.Signals) => {
    if (signal === 'SIGKILL') {
      this.signalCode = 'SIGKILL'
      this.emit('exit', null, 'SIGKILL')
    }
    return true
  })
}

describe('scripts/electron.mjs process termination helpers', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('includes SIGINT, SIGTERM, and SIGHUP in termination signals', () => {
    expect(TERMINATION_SIGNALS).toEqual(['SIGINT', 'SIGTERM', 'SIGHUP'])
  })

  it('sends SIGTERM and resolves once the child exits without escalating to SIGKILL', async () => {
    const child = new FakeChildProcess()
    child.kill.mockImplementation((signal?: NodeJS.Signals) => {
      if (signal === 'SIGTERM') {
        queueMicrotask(() => {
          child.exitCode = 0
          child.emit('exit', 0, null)
        })
      }
      return true
    })

    await terminateChildProcess(child, 500)

    expect(child.kill).toHaveBeenCalledTimes(1)
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
  })

  it('escalates to SIGKILL if the child does not exit within timeoutMs', async () => {
    vi.useFakeTimers()
    const child = new FakeChildProcess()

    const done = terminateChildProcess(child, 500)
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
    expect(child.kill).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(500)
    await done

    expect(child.kill).toHaveBeenCalledTimes(2)
    expect(child.kill).toHaveBeenLastCalledWith('SIGKILL')
  })

  it('skips killing a child that has already exited', async () => {
    const child = new FakeChildProcess()
    child.exitCode = 0

    await terminateChildProcess(child, 500)

    expect(child.kill).not.toHaveBeenCalled()
  })

  it('forwards SIGINT, SIGTERM, and SIGHUP to the child and exits cleanly', async () => {
    for (const signal of TERMINATION_SIGNALS) {
      const fakeProcess = new EventEmitter()
      const child = new FakeChildProcess()
      child.kill.mockImplementation((sig?: NodeJS.Signals) => {
        if (sig === 'SIGTERM') {
          queueMicrotask(() => {
            child.exitCode = 0
            child.emit('exit', 0, null)
          })
        }
        return true
      })
      const exit = vi.fn()

      const unbind = bindChildTerminationSignals(fakeProcess, child, { exit, timeoutMs: 500 })
      fakeProcess.emit(signal)

      await vi.waitFor(() => {
        expect(exit).toHaveBeenCalledWith(0)
      })
      expect(child.kill).toHaveBeenCalledWith('SIGTERM')
      unbind()
    }
  })

  it('forces SIGKILL and immediate exit when a second termination signal arrives', () => {
    const fakeProcess = new EventEmitter()
    const child = new FakeChildProcess()
    const exit = vi.fn()

    const unbind = bindChildTerminationSignals(fakeProcess, child, { exit, timeoutMs: 500 })
    fakeProcess.emit('SIGTERM')
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
    expect(exit).not.toHaveBeenCalled()

    fakeProcess.emit('SIGINT')
    expect(child.kill).toHaveBeenCalledWith('SIGKILL')
    expect(exit).toHaveBeenCalledWith(0)
    unbind()
  })
})
