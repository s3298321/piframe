import { builtinModules } from 'node:module'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'

const nodeBuiltins = new Set([
  ...builtinModules,
  ...builtinModules.map((mod) => `node:${mod}`)
])

export default defineConfig({
  build: {
    outDir: resolve(import.meta.dirname, 'dist/piframe'),
    emptyOutDir: false,
    target: 'node22',
    minify: false,
    lib: {
      entry: resolve(import.meta.dirname, 'src/main/document-worker.ts'),
      formats: ['es'],
      fileName: () => 'document-worker.mjs'
    },
    rollupOptions: {
      external: (id) => nodeBuiltins.has(id),
      output: {
        codeSplitting: false
      }
    }
  }
})
