import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PiStreamEvent } from '../../src/shared/types'
import { PiProcessPool } from '../../src/main/pi/rpc-pool'
import { createMockPiRpcBinary } from './rpc-process.test'

describe('pi/rpc-pool (Hybrid PiProcessPool)', () => {
  let tempDir: string
  let mockBin: string
  let sessionsDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-pool-'))
    mockBin = createMockPiRpcBinary(path.join(tempDir, 'bin'))
    sessionsDir = path.join(tempDir, 'sessions')
    mkdirSync(sessionsDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('reuses 1 warm process for idle session switches, spawns a 2nd process for concurrent streaming, and auto-reaps idle secondary processes', async () => {
    const settledSessions: string[] = []
    const events: PiStreamEvent[] = []
    const pool = new PiProcessPool({
      getSpawnConfig: () => ({
        binaryPath: mockBin,
        cwd: tempDir,
        sessionsDir,
        trustFlags: []
      }),
      idleReapMs: 80,
      onEvent: (ev) => events.push(ev),
      onProcessSettled: (sid) => settledSessions.push(sid)
    })

    try {
      expect(pool.size).toBe(0)

      const waitSettledCount = async (sid: string, count: number): Promise<void> => {
        await new Promise<void>((resolve) => {
          const timer = setInterval(() => {
            if (settledSessions.filter((id) => id === sid).length >= count) {
              clearInterval(timer)
              resolve()
            }
          }, 15)
        })
      }

      // 1. Create Session A -> spawns 1 warm process; send a prompt so A is persisted on disk.
      const a = await pool.acquireForNewSession()
      expect(pool.size).toBe(1)
      await a.proc.prompt('seed A')
      await waitSettledCount(a.sessionId, 1)

      // 2. While A is idle, create Session B -> reuses the exact same warm process via new_session!
      const b = await pool.acquireForNewSession()
      expect(pool.size).toBe(1)
      expect(b.proc).toBe(a.proc)
      expect(b.sessionId).not.toBe(a.sessionId)
      await b.proc.prompt('seed B')
      await waitSettledCount(b.sessionId, 1)

      // 3. Switch back to A while idle -> still 1 process!
      const procA = await pool.acquireForSession(a.sessionId, a.sessionFile)
      expect(pool.size).toBe(1)
      expect(procA).toBe(a.proc)

      // 4. Start a slow streaming prompt on A, then immediately acquire B -> spawns 2nd concurrent process!
      await procA.prompt('__SLOW__ work on A')
      expect(procA.isStreaming).toBe(true)

      const procB = await pool.acquireForSession(b.sessionId, b.sessionFile)
      expect(pool.size).toBe(2)
      expect(procB).not.toBe(procA)

      await procB.prompt('fast work on B')

      // Wait for both concurrent runs to settle.
      await Promise.all([waitSettledCount(a.sessionId, 2), waitSettledCount(b.sessionId, 2)])

      // Wait past idleReapMs (80ms) -> excess secondary process is reaped, leaving 1 warm process.
      await new Promise((r) => setTimeout(r, 200))
      expect(pool.size).toBe(1)
    } finally {
      await pool.disposeAll()
    }
    expect(pool.size).toBe(0)
  })
})
