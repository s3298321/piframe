import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyCustomUserDataDir, PIFRAME_USER_DATA_DIR_ENV } from '../../src/main/user-data'

describe('applyCustomUserDataDir', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('does nothing when PIFRAME_USER_DATA_DIR is unset or blank', () => {
    const setPath = vi.fn()
    expect(applyCustomUserDataDir({ setPath }, {})).toBeNull()
    expect(applyCustomUserDataDir({ setPath }, { [PIFRAME_USER_DATA_DIR_ENV]: '   ' })).toBeNull()
    expect(setPath).not.toHaveBeenCalled()
  })

  it('creates the target directory and sets Electron userData path', () => {
    const base = mkdtempSync(path.join(tmpdir(), 'piframe-ud-'))
    dirs.push(base)
    const target = path.join(base, 'nested', 'user-data')
    const setPath = vi.fn()

    const applied = applyCustomUserDataDir(
      { setPath },
      { [PIFRAME_USER_DATA_DIR_ENV]: `  ${target}  ` }
    )
    expect(applied).toBe(path.resolve(target))
    expect(existsSync(target)).toBe(true)
    expect(setPath).toHaveBeenCalledWith('userData', path.resolve(target))
  })
})
