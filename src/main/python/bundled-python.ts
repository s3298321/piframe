/**
 * Dev vs packaged path resolution for the bundled Python runtime and notebook worker script.
 */
import { accessSync, constants, existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import lock from '../../../python-runtime.lock.json'
import type { BundledPythonStatus } from '../../shared/types'

const __dirname = dirname(fileURLToPath(import.meta.url))

export const BUNDLED_PYTHON_VERSION: string = lock.version
export const BUNDLED_PYTHON_ID: string = `${lock.version}+${lock.release}:${lock.sha256}:${lock.licenses.sha256}`

function defaultResourcesDir(): string {
  // Works both from `src/main/python/` (tests/dev) and `out/main/` (built main bundle).
  const fromSrc = resolve(__dirname, '../../../resources')
  if (existsSync(fromSrc)) {
    return fromSrc
  }
  return resolve(__dirname, '../../resources')
}

let runtimeDir = join(defaultResourcesDir(), 'python')
let workerFilePath = join(defaultResourcesDir(), 'notebook', 'worker.py')

/** Returns the bundled Python root directory for packaged or development builds. */
export function pythonResourcesDir(
  packaged: boolean,
  appPath: string,
  resourcesPath: string
): string {
  return join(packaged ? resourcesPath : join(appPath, 'resources'), 'python')
}

/** Returns the notebook worker script path for packaged or development builds. */
export function workerResourcesPath(
  packaged: boolean,
  appPath: string,
  resourcesPath: string
): string {
  return join(packaged ? resourcesPath : join(appPath, 'resources'), 'notebook', 'worker.py')
}

/** Configures the bundled Python runtime directory (and optionally the worker script path). */
export function configureBundledPython(directory: string, workerPath?: string): void {
  runtimeDir = directory
  if (workerPath !== undefined) {
    workerFilePath = workerPath
  }
}

/** Configures both bundled Python and notebook worker locations from Electron app paths. */
export function configureBundledResources(
  packaged: boolean,
  appPath: string,
  resourcesPath: string
): void {
  runtimeDir = pythonResourcesDir(packaged, appPath, resourcesPath)
  workerFilePath = workerResourcesPath(packaged, appPath, resourcesPath)
}

/** Returns the currently configured bundled Python root directory. */
export function bundledPythonDir(): string {
  return runtimeDir
}

/** Returns the absolute path to the bundled `python3` executable. */
export function bundledPythonPath(directory: string = runtimeDir): string {
  return join(directory, 'bin', 'python3')
}

/** Returns the absolute path to the bundled `resources/notebook/worker.py` script. */
export function notebookWorkerPath(): string {
  return workerFilePath
}

/** Checks whether the bundled Python executable is present and runnable. */
export function getBundledPythonStatus(directory: string = runtimeDir): BundledPythonStatus {
  const pythonPath = bundledPythonPath(directory)
  if (!existsSync(pythonPath)) {
    return {
      available: false,
      version: BUNDLED_PYTHON_VERSION,
      pythonPath,
      error: `Bundled Python ${BUNDLED_PYTHON_VERSION} is not prepared at ${pythonPath}. Run "npm run prepare:python".`
    }
  }

  try {
    accessSync(pythonPath, constants.X_OK)
  } catch {
    return {
      available: false,
      version: BUNDLED_PYTHON_VERSION,
      pythonPath,
      error: `Bundled Python executable is not runnable: ${pythonPath}`
    }
  }

  const stampPath = join(directory, '.piframe-runtime')
  if (existsSync(stampPath)) {
    try {
      const stamp = readFileSync(stampPath, 'utf8').trim()
      if (stamp.length > 0 && stamp !== BUNDLED_PYTHON_ID) {
        return {
          available: false,
          version: BUNDLED_PYTHON_VERSION,
          pythonPath,
          error: `Bundled Python stamp mismatch. Re-run "npm run prepare:python" to update to Python ${BUNDLED_PYTHON_VERSION}.`
        }
      }
    } catch {
      return {
        available: false,
        version: BUNDLED_PYTHON_VERSION,
        pythonPath,
        error: `Could not read bundled Python runtime stamp at ${stampPath}.`
      }
    }
  }

  return {
    available: true,
    version: BUNDLED_PYTHON_VERSION,
    pythonPath
  }
}
