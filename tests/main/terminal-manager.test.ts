import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildTerminalEnv,
  resolveDefaultShell,
  TerminalManager,
  type PtyProcessLike,
  type PtySpawnOptions
} from '../../src/main/terminal'

interface FakePty extends PtyProcessLike {
  readonly file: string
  readonly args: string[]
  readonly options: PtySpawnOptions
  readonly writes: string[]
  readonly resizes: Array<{ cols: number; rows: number }>
  killed: boolean
  emitData: (chunk: string) => void
  emitExit: (exitCode: number, signal?: number) => void
}

function createFakePtyFactory() {
  const spawned: FakePty[] = []
  let nextPid = 4000

  const spawn = (file: string, args: string[], options: PtySpawnOptions): FakePty => {
    const dataListeners = new Set<(data: string) => void>()
    const exitListeners = new Set<(event: { exitCode: number; signal?: number }) => void>()
    const fake: FakePty = {
      pid: nextPid++,
      file,
      args,
      options,
      writes: [],
      resizes: [],
      killed: false,
      write(data: string) {
        this.writes.push(data)
      },
      resize(cols: number, rows: number) {
        this.resizes.push({ cols, rows })
      },
      kill() {
        this.killed = true
      },
      onData(listener) {
        dataListeners.add(listener)
        return { dispose: () => dataListeners.delete(listener) }
      },
      onExit(listener) {
        exitListeners.add(listener)
        return { dispose: () => exitListeners.delete(listener) }
      },
      emitData(chunk: string) {
        for (const fn of dataListeners) fn(chunk)
      },
      emitExit(exitCode: number, signal?: number) {
        for (const fn of exitListeners) fn({ exitCode, ...(signal !== undefined ? { signal } : {}) })
      }
    }
    spawned.push(fake)
    return fake
  }

  return { spawn, spawned }
}

describe('main/terminal/TerminalManager', () => {
  let projectDir: string

  beforeEach(() => {
    projectDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-term-'))
    mkdirSync(path.join(projectDir, 'sub'), { recursive: true })
  })

  afterEach(() => {
    vi.useRealTimers()
    rmSync(projectDir, { recursive: true, force: true })
  })

  it('resolves login shells on macOS/Linux and COMSPEC on Windows', () => {
    expect(resolveDefaultShell('darwin', { SHELL: '/bin/zsh' })).toEqual({
      shell: '/bin/zsh',
      args: ['-l'],
      title: 'zsh'
    })
    expect(resolveDefaultShell('darwin', {})).toEqual({
      shell: '/bin/zsh',
      args: ['-l'],
      title: 'zsh'
    })
    expect(resolveDefaultShell('linux', { SHELL: '/bin/sh' })).toEqual({
      shell: '/bin/sh',
      args: [],
      title: 'sh'
    })
    expect(resolveDefaultShell('win32', { COMSPEC: 'C:\\Windows\\System32\\cmd.exe' })).toEqual({
      shell: 'C:\\Windows\\System32\\cmd.exe',
      args: [],
      title: 'cmd'
    })
  })

  it('sanitizes terminal env: removes ELECTRON_RUN_AS_NODE and sets TERM/LANG defaults', () => {
    const env = buildTerminalEnv(
      { PATH: '/usr/bin', ELECTRON_RUN_AS_NODE: '1' },
      'darwin'
    )
    expect(env['ELECTRON_RUN_AS_NODE']).toBeUndefined()
    expect(env['TERM']).toBe('xterm-256color')
    expect(env['COLORTERM']).toBe('truecolor')
    expect(env['TERM_PROGRAM']).toBe('piframe')
    expect(env['LANG']).toBe('en_US.UTF-8')
  })

  it('rejects terminal creation when no project is open or when cwdRelPath escapes project', () => {
    const { spawn } = createFakePtyFactory()
    let currentProject: string | null = null
    const manager = new TerminalManager({
      getProjectPath: () => currentProject,
      onData: vi.fn(),
      onExit: vi.fn(),
      ptySpawn: spawn
    })

    expect(() => manager.create(1)).toThrow(/no project/i)

    currentProject = projectDir
    expect(() => manager.create(1, { cwdRelPath: '../outside' })).toThrow()
    const subSession = manager.create(1, { cwdRelPath: 'sub' })
    expect(subSession.cwd).toBe(realpathSync(path.join(projectDir, 'sub')))
  })

  it('enforces per-window ownership for write, resize, kill, and disposeWindow', () => {
    const { spawn, spawned } = createFakePtyFactory()
    const onData = vi.fn()
    const onExit = vi.fn()
    const manager = new TerminalManager({
      getProjectPath: () => projectDir,
      onData,
      onExit,
      ptySpawn: spawn,
      platform: 'darwin',
      env: { SHELL: '/bin/zsh' },
      flushDelayMs: 0
    })

    const s1 = manager.create(101, { cols: 100, rows: 30 })
    const s2 = manager.create(202, { cols: 1, rows: 999 })
    expect(s2.id).not.toBe(s1.id)

    expect(spawned[0]!.options.cwd).toBe(projectDir)
    expect(spawned[0]!.options.cols).toBe(100)
    expect(spawned[0]!.options.rows).toBe(30)
    // Clamped dimensions on creation
    expect(spawned[1]!.options.cols).toBe(2)
    expect(spawned[1]!.options.rows).toBe(200)

    // Cross-window access is rejected
    expect(manager.write(202, s1.id, 'ls\n')).toBe(false)
    expect(manager.resize(202, s1.id, 120, 40)).toBe(false)
    expect(manager.kill(202, s1.id)).toBe(false)
    expect(spawned[0]!.writes).toEqual([])
    expect(spawned[0]!.killed).toBe(false)

    // Owner window succeeds
    expect(manager.write(101, s1.id, 'ls\n')).toBe(true)
    expect(manager.resize(101, s1.id, 120, 40)).toBe(true)
    expect(spawned[0]!.writes).toEqual(['ls\n'])
    expect(spawned[0]!.resizes).toEqual([{ cols: 120, rows: 40 }])

    // Output goes strictly to owning window
    spawned[0]!.emitData('hello ')
    expect(onData).toHaveBeenCalledWith(101, { id: s1.id, data: 'hello ' })

    // Disposing window 101 kills only window 101's sessions
    expect(manager.disposeWindow(101)).toBe(1)
    expect(spawned[0]!.killed).toBe(true)
    expect(spawned[1]!.killed).toBe(false)
    expect(manager.getSessionCount()).toBe(1)

    // disposeAll cleans remaining sessions
    expect(manager.disposeAll()).toBe(1)
    expect(spawned[1]!.killed).toBe(true)
    expect(manager.getSessionCount()).toBe(0)
  })

  it('batches rapid output chunks and flushes remaining buffer before emitting exit', () => {
    vi.useFakeTimers()
    const { spawn, spawned } = createFakePtyFactory()
    const events: Array<string> = []
    const manager = new TerminalManager({
      getProjectPath: () => projectDir,
      onData: (_winId, e) => events.push(`data:${e.data}`),
      onExit: (_winId, e) => events.push(`exit:${e.exitCode}`),
      ptySpawn: spawn,
      flushDelayMs: 10
    })

    manager.create(7)
    spawned[0]!.emitData('a')
    spawned[0]!.emitData('b')
    spawned[0]!.emitData('c')
    expect(events).toEqual([])

    vi.advanceTimersByTime(10)
    expect(events).toEqual(['data:abc'])

    // Trailing data emitted right before exit is flushed before exit event
    spawned[0]!.emitData('bye')
    spawned[0]!.emitExit(0)
    expect(events).toEqual(['data:abc', 'data:bye', 'exit:0'])
    expect(manager.getSessionCount()).toBe(0)
  })
})
