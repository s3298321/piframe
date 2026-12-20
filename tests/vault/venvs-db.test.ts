import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseNotebook } from '../../src/core/notebook'
import {
  isInsidePythonVenv,
  isPythonVenvDir,
  MAX_TEXT_FILE_BYTES,
  VaultDatabase,
  VaultManager
} from '../../src/main/vault'
import type { VaultWatchEvent } from '../../src/shared/types'

describe('vault/db (python_venvs & notebook_venvs)', () => {
  let vaultDir: string
  let db: VaultDatabase

  beforeEach(() => {
    vaultDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-venv-db-'))
    db = new VaultDatabase(vaultDir)
  })

  afterEach(() => {
    db.close()
    rmSync(vaultDir, { recursive: true, force: true })
  })

  it('supports python_venvs CRUD, ordering by lastUsedAt, and preserves createdAt on upsert', () => {
    expect(db.listVenvs()).toEqual([])
    expect(db.getVenv('/tmp/env-a')).toBeNull()

    const envA = db.upsertVenv({
      path: '/tmp/env-a',
      name: 'env-a',
      pythonVersion: '3.14.8',
      createdAt: 1000,
      lastUsedAt: 1000
    })
    const envB = db.upsertVenv({
      path: '/tmp/env-b',
      name: 'env-b',
      pythonVersion: '3.13.1',
      createdAt: 2000,
      lastUsedAt: 3000
    })

    expect(envA.createdAt).toBe(1000)
    expect(envB.lastUsedAt).toBe(3000)
    expect(db.listVenvs().map((v) => v.path)).toEqual(['/tmp/env-b', '/tmp/env-a'])

    // Upsert preserves original createdAt while updating name, pythonVersion, and lastUsedAt.
    const updatedA = db.upsertVenv({
      path: '/tmp/env-a',
      name: 'env-a-renamed',
      pythonVersion: '3.14.9',
      createdAt: 9999,
      lastUsedAt: 5000
    })
    expect(updatedA.createdAt).toBe(1000)
    expect(updatedA.name).toBe('env-a-renamed')
    expect(updatedA.pythonVersion).toBe('3.14.9')
    expect(updatedA.lastUsedAt).toBe(5000)
    expect(db.listVenvs().map((v) => v.path)).toEqual(['/tmp/env-a', '/tmp/env-b'])

    expect(db.touchVenv('/tmp/env-b', 6000)).toBe(true)
    expect(db.touchVenv('/tmp/missing', 6000)).toBe(false)
    expect(db.listVenvs().map((v) => v.path)).toEqual(['/tmp/env-b', '/tmp/env-a'])

    // Reopen DB to verify persistence & idempotent initialize().
    db.close()
    db = new VaultDatabase(vaultDir)
    expect(db.listVenvs()).toHaveLength(2)
    expect(db.getVenv('/tmp/env-a')?.name).toBe('env-a-renamed')
  })

  it('binds notebooks to venvs, touches lastUsedAt, enforces FK, and cascades on deleteVenv', () => {
    db.upsertVenv({
      path: '/tmp/env-1',
      name: 'env-1',
      pythonVersion: '3.14.8',
      createdAt: 1000,
      lastUsedAt: 1000
    })

    // Foreign key rejects binding to an unregistered venv.
    expect(() => db.setNotebookVenv('notes/a.ipynb', '/tmp/unregistered')).toThrow()

    expect(db.getNotebookVenv('notes/a.ipynb')).toBeNull()
    db.setNotebookVenv('notes/a.ipynb', '/tmp/env-1', 4200)
    expect(db.getNotebookVenv('notes/a.ipynb')).toBe('/tmp/env-1')
    expect(db.getVenv('/tmp/env-1')?.lastUsedAt).toBe(4200)

    // Unbinding with null removes the binding but keeps the venv.
    db.setNotebookVenv('notes/a.ipynb', null)
    expect(db.getNotebookVenv('notes/a.ipynb')).toBeNull()
    expect(db.getVenv('/tmp/env-1')).not.toBeNull()

    // Deleting a venv cascades to all bound notebooks.
    db.setNotebookVenv('notes/a.ipynb', '/tmp/env-1', 4300)
    db.setNotebookVenv('notes/b.ipynb', '/tmp/env-1', 4400)
    expect(db.deleteVenv('/tmp/env-1')).toBe(true)
    expect(db.deleteVenv('/tmp/env-1')).toBe(false)
    expect(db.getNotebookVenv('notes/a.ipynb')).toBeNull()
    expect(db.getNotebookVenv('notes/b.ipynb')).toBeNull()
  })

  it('renames and deletes notebook_venvs by exact path and folder prefix safely', () => {
    db.upsertVenv({
      path: '/tmp/env-1',
      name: 'env-1',
      pythonVersion: '3.14.8',
      createdAt: 1000,
      lastUsedAt: 1000
    })

    db.setNotebookVenv('lab_100%/a.ipynb', '/tmp/env-1')
    db.setNotebookVenv('lab_100%/nested/b.ipynb', '/tmp/env-1')
    db.setNotebookVenv('labX1000/c.ipynb', '/tmp/env-1')

    expect(db.renameNotebookVenvPrefix('lab_100%', 'experiments')).toBe(2)
    expect(db.getNotebookVenv('lab_100%/a.ipynb')).toBeNull()
    expect(db.getNotebookVenv('experiments/a.ipynb')).toBe('/tmp/env-1')
    expect(db.getNotebookVenv('experiments/nested/b.ipynb')).toBe('/tmp/env-1')
    expect(db.getNotebookVenv('labX1000/c.ipynb')).toBe('/tmp/env-1')

    expect(db.renameNotebookVenvPrefix('experiments/a.ipynb', 'experiments/main.ipynb')).toBe(1)
    expect(db.getNotebookVenv('experiments/main.ipynb')).toBe('/tmp/env-1')

    expect(db.deleteNotebookVenvPrefix('experiments')).toBe(2)
    expect(db.getNotebookVenv('experiments/main.ipynb')).toBeNull()
    expect(db.getNotebookVenv('experiments/nested/b.ipynb')).toBeNull()
    expect(db.getNotebookVenv('labX1000/c.ipynb')).toBe('/tmp/env-1')
  })
})

describe('vault notebook & venv filesystem integration', () => {
  let rootDir: string
  let vaultDir: string
  let userDataDir: string
  let manager: VaultManager

  beforeEach(() => {
    rootDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-nb-vault-'))
    vaultDir = path.join(rootDir, 'vault')
    userDataDir = path.join(rootDir, 'user-data')
    mkdirSync(vaultDir, { recursive: true })
    mkdirSync(userDataDir, { recursive: true })
    manager = new VaultManager({ userDataDir, watchDebounceMs: 40 })
    manager.open(vaultDir)
  })

  afterEach(() => {
    manager.close()
    rmSync(rootDir, { recursive: true, force: true })
  })

  it('seeds empty .ipynb files on creation and classifies them as kind: notebook on read', async () => {
    const node = await manager.createFile('', 'analysis.ipynb')
    expect(node.path).toBe('analysis.ipynb')
    expect(node.extension).toBe('ipynb')

    const read = await manager.readFile('analysis.ipynb')
    expect(read.kind).toBe('notebook')
    if (read.kind !== 'notebook') {
      throw new Error('Expected notebook result')
    }
    expect(read.name).toBe('analysis.ipynb')
    expect(read.hash).toMatch(/^[0-9a-f]{64}$/)

    const parsed = parseNotebook(read.content)
    expect(parsed.nbformat).toBe(4)
    expect(parsed.nbformat_minor).toBe(5)
    expect(parsed.cells).toHaveLength(1)
    expect(parsed.cells[0]!.cell_type).toBe('code')

    // Explicit initial content is preserved rather than overwritten.
    const customRaw = '{"cells":[],"metadata":{},"nbformat":4,"nbformat_minor":5}\n'
    await manager.createFile('', 'custom.ipynb', customRaw)
    expect(readFileSync(path.join(vaultDir, 'custom.ipynb'), 'utf8')).toBe(customRaw)
  })

  it('reads .ipynb files larger than 5 MiB (up to 25 MiB) without binary too-large warning', async () => {
    const bigPayload = 'A'.repeat(MAX_TEXT_FILE_BYTES + 256 * 1024)
    const bigNotebook = JSON.stringify({
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {},
      cells: [
        {
          id: 'c1',
          cell_type: 'code',
          source: ['plot()'],
          execution_count: 1,
          metadata: {},
          outputs: [
            {
              output_type: 'display_data',
              data: { 'image/png': bigPayload },
              metadata: {}
            }
          ]
        }
      ]
    })
    writeFileSync(path.join(vaultDir, 'large-plot.ipynb'), bigNotebook, 'utf8')

    const read = await manager.readFile('large-plot.ipynb')
    expect(read.kind).toBe('notebook')
    if (read.kind === 'notebook') {
      expect(read.size).toBeGreaterThan(MAX_TEXT_FILE_BYTES)
    }
  })

  it('excludes Python venv directories (containing pyvenv.cfg) from vault tree and watcher', async () => {
    const venvRoot = path.join(vaultDir, '.venv')
    mkdirSync(path.join(venvRoot, 'lib', 'python3.14', 'site-packages'), { recursive: true })
    writeFileSync(path.join(venvRoot, 'pyvenv.cfg'), 'home = /opt/python/bin\n', 'utf8')
    writeFileSync(
      path.join(venvRoot, 'lib', 'python3.14', 'site-packages', 'pkg.py'),
      'x = 1\n',
      'utf8'
    )

    const nestedVenv = path.join(vaultDir, 'sub', 'myenv')
    mkdirSync(nestedVenv, { recursive: true })
    writeFileSync(path.join(nestedVenv, 'pyvenv.cfg'), 'home = /opt/python/bin\n', 'utf8')
    writeFileSync(path.join(vaultDir, 'sub', 'note.md'), '# Hello\n', 'utf8')
    writeFileSync(path.join(vaultDir, 'readme.md'), '# Root\n', 'utf8')

    expect(isPythonVenvDir(venvRoot)).toBe(true)
    expect(isPythonVenvDir(path.join(vaultDir, 'sub'))).toBe(false)
    expect(isInsidePythonVenv(manager.getVaultPath()!, '.venv/lib/python3.14/site-packages/pkg.py')).toBe(
      true
    )
    expect(isInsidePythonVenv(manager.getVaultPath()!, 'sub/myenv/pyvenv.cfg')).toBe(true)
    expect(isInsidePythonVenv(manager.getVaultPath()!, 'sub/note.md')).toBe(false)

    const tree = manager.getTree()
    expect(tree.map((n) => n.name)).toEqual(['sub', 'readme.md'])
    const subNode = tree.find((n) => n.name === 'sub')
    expect(subNode?.children?.map((n) => n.name)).toEqual(['note.md'])

    // Wait for any initial setup FSEvents to flush before subscribing to watch events.
    await new Promise((resolve) => setTimeout(resolve, 120))

    // Watcher ignores writes inside .venv while still emitting events for regular files.
    const events: VaultWatchEvent[] = []
    const unsub = manager.onWatchEvent((event) => {
      events.push(event)
    })

    writeFileSync(
      path.join(venvRoot, 'lib', 'python3.14', 'site-packages', 'extra.py'),
      'y = 2\n',
      'utf8'
    )
    await new Promise((resolve) => setTimeout(resolve, 140))
    expect(events).toEqual([])

    writeFileSync(path.join(vaultDir, 'visible.md'), 'hello\n', 'utf8')
    await new Promise((resolve) => setTimeout(resolve, 180))
    unsub()

    expect(events.some((e) => e.type === 'file-changed' && e.path === 'visible.md')).toBe(true)
    expect(events.some((e) => e.path?.startsWith('.venv'))).toBe(false)
  })

  it('keeps notebook_venvs synchronized on rename, move, and delete via VaultManager', async () => {
    const venvPath = path.join(vaultDir, '.venv')
    manager.upsertVenv({
      path: venvPath,
      name: '.venv',
      pythonVersion: '3.14.8'
    })
    manager.createFolder('', 'labs')
    manager.createFolder('', 'archive')
    await manager.createFile('labs', 'exp1.ipynb')
    manager.setNotebookVenv('labs/exp1.ipynb', venvPath)

    expect(manager.getNotebookVenv('labs/exp1.ipynb')).toBe(venvPath)
    expect(manager.listVenvs()).toHaveLength(1)

    // Rename single notebook.
    manager.rename('labs/exp1.ipynb', 'exp2.ipynb')
    expect(manager.getNotebookVenv('labs/exp1.ipynb')).toBeNull()
    expect(manager.getNotebookVenv('labs/exp2.ipynb')).toBe(venvPath)

    // Move notebook into archive folder.
    manager.move('labs/exp2.ipynb', 'archive')
    expect(manager.getNotebookVenv('labs/exp2.ipynb')).toBeNull()
    expect(manager.getNotebookVenv('archive/exp2.ipynb')).toBe(venvPath)

    // Rename ancestor folder.
    manager.rename('archive', 'done')
    expect(manager.getNotebookVenv('archive/exp2.ipynb')).toBeNull()
    expect(manager.getNotebookVenv('done/exp2.ipynb')).toBe(venvPath)

    // Delete ancestor folder cleans up notebook_venvs binding.
    manager.delete('done')
    expect(manager.getNotebookVenv('done/exp2.ipynb')).toBeNull()
    expect(manager.getVenv(venvPath)).not.toBeNull()
  })
})
