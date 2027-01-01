/**
 * `piframe.main` Node backend entry for `piframe-notebook`.
 *
 * Exposes RPC methods for existing Python environment discovery/validation/selection
 * and persistent per-notebook Python kernel execution, streaming output events via `ctx.emit`.
 */

import path from 'node:path'
import { NOTEBOOK_EVENT_NAME, type PiframeMainContext } from '../shared/types'
import { NotebookService } from './notebook-service'

function asRecord(params: unknown): Record<string, unknown> {
  if (typeof params === 'object' && params !== null && !Array.isArray(params)) {
    return params as Record<string, unknown>
  }
  return {}
}

function requireString(obj: Record<string, unknown>, field: string): string {
  const value = obj[field]
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Missing or invalid '${field}' parameter.`)
  }
  return value
}

function optionalString(obj: Record<string, unknown>, field: string): string | undefined {
  const value = obj[field]
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined
}

export function activate(ctx: PiframeMainContext): () => Promise<void> {
  const workerPath = path.join(ctx.extensionDir, 'resources', 'worker.py')
  const service = new NotebookService({
    projectPath: ctx.projectPath,
    workerPath,
    settings: ctx.settings,
    onEvent: (event) => {
      ctx.emit(NOTEBOOK_EVENT_NAME, event)
    }
  })

  ctx.registerRpc('env.discover', async () => {
    return service.discoverEnvironments()
  })

  ctx.registerRpc('env.validate', async (params) => {
    const p = asRecord(params)
    const pythonPath = requireString(p, 'pythonPath')
    const label = optionalString(p, 'label')
    const environment = await service.validateInterpreter(pythonPath, label)
    return { environment }
  })

  ctx.registerRpc('env.addCustom', async (params) => {
    const p = asRecord(params)
    const pythonPath = requireString(p, 'pythonPath')
    const label = optionalString(p, 'label')
    const environment = await service.addCustomEnvironment(pythonPath, label)
    return { environment }
  })

  ctx.registerRpc('env.removeCustom', async (params) => {
    const p = asRecord(params)
    const pythonPath = requireString(p, 'pythonPath')
    const removed = await service.removeCustomEnvironment(pythonPath)
    return { removed }
  })

  ctx.registerRpc('env.getSelection', async (params) => {
    const p = asRecord(params)
    const relPath = requireString(p, 'relPath')
    return service.getNotebookSelection(relPath)
  })

  ctx.registerRpc('env.select', async (params) => {
    const p = asRecord(params)
    const relPath = requireString(p, 'relPath')
    const rawPythonPath = p.pythonPath
    const pythonPath =
      rawPythonPath === null || rawPythonPath === undefined
        ? null
        : typeof rawPythonPath === 'string'
          ? rawPythonPath
          : (() => {
              throw new Error("Invalid 'pythonPath' parameter.")
            })()
    const setAsProjectDefault = p.setAsProjectDefault === true
    return service.selectNotebookEnvironment(relPath, pythonPath, setAsProjectDefault)
  })

  ctx.registerRpc('kernel.status', (params) => {
    const p = asRecord(params)
    const relPath = requireString(p, 'relPath')
    return service.getKernelStatus(relPath)
  })

  ctx.registerRpc('kernel.start', async (params) => {
    const p = asRecord(params)
    const relPath = requireString(p, 'relPath')
    return service.startKernel(relPath)
  })

  ctx.registerRpc('kernel.runCell', async (params) => {
    const p = asRecord(params)
    const relPath = requireString(p, 'relPath')
    const cellId = requireString(p, 'cellId')
    const code = typeof p.code === 'string' ? p.code : ''
    return service.runCell(relPath, cellId, code)
  })

  ctx.registerRpc('kernel.interrupt', (params) => {
    const p = asRecord(params)
    const relPath = requireString(p, 'relPath')
    return service.interruptKernel(relPath)
  })

  ctx.registerRpc('kernel.restart', async (params) => {
    const p = asRecord(params)
    const relPath = requireString(p, 'relPath')
    return service.restartKernel(relPath)
  })

  ctx.registerRpc('kernel.shutdown', async (params) => {
    const p = asRecord(params)
    const relPath = requireString(p, 'relPath')
    return service.shutdownKernel(relPath)
  })

  return async () => {
    await service.dispose()
  }
}

export default activate
