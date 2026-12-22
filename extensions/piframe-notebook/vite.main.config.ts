import { builtinModules } from 'node:module'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'

const nodeBuiltins = new Set([
  ...builtinModules,
  ...builtinModules.map((mod) => `node:${mod}`)
])

export default defineConfig({
  build: {
    outDir: resolve(__dirname, 'dist/piframe'),
    emptyOutDir: false,
    target: 'node22',
    minify: false,
    lib: {
      entry: resolve(__dirname, 'src/main/index.ts'),
      formats: ['es'],
      fileName: () => 'main.mjs'
    },
    rollupOptions: {
      external: (id) => nodeBuiltins.has(id),
      output: {
        inlineDynamicImports: true
      }
    }
  }
})
