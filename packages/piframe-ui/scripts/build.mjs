import { cpSync, mkdirSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const __dirname = dirname(fileURLToPath(import.meta.url))
const pkgDir = resolve(__dirname, '..')
const distDir = resolve(pkgDir, 'dist')
const rootNodeModules = resolve(pkgDir, '../../node_modules')

const require = createRequire(import.meta.url)
const tscPath = require.resolve('typescript/bin/tsc', { paths: [pkgDir, rootNodeModules] })

rmSync(distDir, { recursive: true, force: true })
mkdirSync(distDir, { recursive: true })

// Emit ESM JS + .d.ts directly with tsc so subpaths remain tree-shakeable and React stays peer-external.
execFileSync(process.execPath, [tscPath, '-p', resolve(pkgDir, 'tsconfig.json')], {
  cwd: pkgDir,
  stdio: 'inherit'
})

// Copy stylesheets and SVG assets verbatim into dist/styles/.
cpSync(resolve(pkgDir, 'src/styles'), resolve(distDir, 'styles'), { recursive: true })
