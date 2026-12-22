import { resolve } from 'node:path'
import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    outDir: resolve(import.meta.dirname, 'dist/piframe'),
    emptyOutDir: true,
    target: 'es2022',
    minify: true,
    lib: {
      entry: resolve(import.meta.dirname, 'src/renderer/prompt.ts'),
      formats: ['es'],
      fileName: () => 'prompt.mjs'
    },
    rollupOptions: {
      output: {
        codeSplitting: false
      }
    }
  }
})
