import { resolve } from 'node:path'
import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    outDir: resolve(import.meta.dirname, 'dist/piframe'),
    emptyOutDir: false,
    target: 'es2022',
    minify: true,
    lib: {
      entry: resolve(import.meta.dirname, 'src/renderer/settings.ts'),
      formats: ['es'],
      fileName: () => 'settings.mjs'
    },
    rollupOptions: {
      output: {
        codeSplitting: false
      }
    }
  }
})
