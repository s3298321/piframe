import { spawn } from 'node:child_process'
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { builtinModules, createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { build, createServer } from 'vite'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const outDir = resolve(rootDir, 'out')

const pkg = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8'))
const externalDeps = Object.keys(pkg.dependencies ?? {})

const nodeBuiltins = new Set([
  ...builtinModules,
  ...builtinModules.map((mod) => (mod.startsWith('node:') ? mod : `node:${mod}`))
])

function isExternalNodeImport(id) {
  if (id === 'electron' || id.startsWith('node:') || nodeBuiltins.has(id)) {
    return true
  }
  return externalDeps.some((dep) => id === dep || id.startsWith(`${dep}/`))
}

function resolveElectronBinary() {
  const require = createRequire(import.meta.url)
  const electronBinary = require('electron')
  if (typeof electronBinary !== 'string' || electronBinary.length === 0) {
    throw new Error('Could not resolve Electron executable path.')
  }
  return electronBinary
}

function createMainConfig(mode, watch = false) {
  return {
    configFile: false,
    root: rootDir,
    mode,
    resolve: {
      alias: {
        '@shared': resolve(rootDir, 'src/shared')
      }
    },
    ssr: {
      noExternal: true
    },
    build: {
      outDir: resolve(outDir, 'main'),
      emptyOutDir: !watch,
      target: 'node22',
      minify: false,
      sourcemap: mode === 'development' ? 'inline' : false,
      ssr: resolve(rootDir, 'src/main/index.ts'),
      ...(watch ? { watch: {} } : {}),
      rollupOptions: {
        external: isExternalNodeImport,
        output: {
          format: 'es',
          entryFileNames: 'index.js'
        }
      }
    }
  }
}

function createPreloadConfig(mode, watch = false) {
  return {
    configFile: false,
    root: rootDir,
    mode,
    resolve: {
      alias: {
        '@shared': resolve(rootDir, 'src/shared')
      }
    },
    ssr: {
      noExternal: true
    },
    build: {
      outDir: resolve(outDir, 'preload'),
      emptyOutDir: !watch,
      target: 'node22',
      minify: false,
      sourcemap: mode === 'development' ? 'inline' : false,
      ssr: resolve(rootDir, 'src/preload/index.ts'),
      ...(watch ? { watch: {} } : {}),
      rollupOptions: {
        external: isExternalNodeImport,
        output: {
          format: 'cjs',
          entryFileNames: 'index.cjs'
        }
      }
    }
  }
}

function createRendererConfig(mode) {
  return {
    configFile: false,
    root: resolve(rootDir, 'src/renderer'),
    base: mode === 'production' ? './' : '/',
    mode,
    plugins: [react()],
    resolve: {
      alias: {
        '@shared': resolve(rootDir, 'src/shared'),
        '@renderer': resolve(rootDir, 'src/renderer')
      }
    },
    server: {
      port: 5195
    },
    build: {
      outDir: resolve(outDir, 'renderer'),
      emptyOutDir: true,
      rollupOptions: {
        input: {
          index: resolve(rootDir, 'src/renderer/index.html')
        }
      }
    }
  }
}

function ensureNodePtySpawnHelperExecutable() {
  if (process.platform === 'win32') return
  const prebuildsDir = resolve(rootDir, 'node_modules/node-pty/prebuilds')
  if (!existsSync(prebuildsDir)) return
  for (const entry of readdirSync(prebuildsDir)) {
    const helper = resolve(prebuildsDir, entry, 'spawn-helper')
    if (!existsSync(helper)) continue
    try {
      const mode = statSync(helper).mode
      if ((mode & 0o111) === 0) {
        chmodSync(helper, mode | 0o755)
      }
    } catch {
      // Best-effort.
    }
  }
}

async function runBuild() {
  ensureNodePtySpawnHelperExecutable()
  rmSync(outDir, { recursive: true, force: true })
  await build(createMainConfig('production', false))
  await build(createPreloadConfig('production', false))
  await build(createRendererConfig('production'))
}

function waitForInitialWatchBuild(watcher, onRebuild) {
  return new Promise((resolveReady, rejectReady) => {
    let initialized = false
    watcher.on('event', (event) => {
      if (event.code === 'END') {
        if (!initialized) {
          initialized = true
          resolveReady()
        } else {
          onRebuild()
        }
      } else if (event.code === 'ERROR') {
        if (!initialized) {
          rejectReady(event.error)
        } else {
          console.error(event.error)
        }
      }
    })
  })
}

async function runDev() {
  rmSync(outDir, { recursive: true, force: true })

  const rendererServer = await createServer(createRendererConfig('development'))
  await rendererServer.listen()
  rendererServer.printUrls()

  const rendererUrl =
    rendererServer.resolvedUrls?.local[0] ??
    `http://localhost:${rendererServer.config.server.port ?? 5195}`

  const electronBinary = resolveElectronBinary()
  let electronProcess = null
  let restarting = false
  let shuttingDown = false

  function launchElectron() {
    const env = { ...process.env, ELECTRON_RENDERER_URL: rendererUrl }
    delete env.ELECTRON_RUN_AS_NODE

    const child = spawn(electronBinary, ['.'], {
      cwd: rootDir,
      stdio: 'inherit',
      env
    })

    child.on('exit', (code) => {
      if (electronProcess === child) {
        electronProcess = null
      }
      if (!restarting && !shuttingDown) {
        void shutdown(code ?? 0)
      }
    })

    electronProcess = child
  }

  function restartElectron() {
    if (shuttingDown) return
    if (!electronProcess) {
      launchElectron()
      return
    }
    restarting = true
    const previous = electronProcess
    electronProcess = null
    previous.once('exit', () => {
      restarting = false
      if (!shuttingDown) {
        launchElectron()
      }
    })
    previous.kill('SIGTERM')
  }

  const preloadWatcher = await build(createPreloadConfig('development', true))
  await waitForInitialWatchBuild(preloadWatcher, () => {
    rendererServer.ws.send({ type: 'full-reload' })
  })

  const mainWatcher = await build(createMainConfig('development', true))
  await waitForInitialWatchBuild(mainWatcher, () => {
    restartElectron()
  })

  async function shutdown(exitCode = 0) {
    if (shuttingDown) return
    shuttingDown = true
    if (electronProcess) {
      electronProcess.kill('SIGTERM')
      electronProcess = null
    }
    await Promise.allSettled([
      preloadWatcher.close(),
      mainWatcher.close(),
      rendererServer.close()
    ])
    process.exit(exitCode)
  }

  process.on('SIGINT', () => void shutdown(0))
  process.on('SIGTERM', () => void shutdown(0))

  launchElectron()
}

async function runPreview() {
  if (!process.argv.includes('--skip-build')) {
    await runBuild()
  }
  const electronBinary = resolveElectronBinary()
  const env = { ...process.env }
  delete env.ELECTRON_RENDERER_URL
  delete env.ELECTRON_RUN_AS_NODE

  const child = spawn(electronBinary, ['.'], {
    cwd: rootDir,
    stdio: 'inherit',
    env
  })
  child.on('exit', (code) => {
    process.exit(code ?? 0)
  })
}

const command = process.argv[2] ?? 'build'

if (command === 'build') {
  await runBuild()
} else if (command === 'dev') {
  await runDev()
} else if (command === 'preview') {
  await runPreview()
} else {
  console.error(`Unknown command: ${command}. Expected one of: dev, build, preview.`)
  process.exit(1)
}
