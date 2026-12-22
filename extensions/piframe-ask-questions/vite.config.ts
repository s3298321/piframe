import { resolve } from 'node:path'
import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    outDir: resolve(__dirname, 'dist/piframe'),
    emptyOutDir: true,
    target: 'es2022',
    minify: 'esbuild',
    lib: {
      entry: resolve(__dirname, 'src/questions.ts'),
      formats: ['es'],
      fileName: () => 'questions.mjs'
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true
      }
    }
  }
})
