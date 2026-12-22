import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  define: {
    'process.env.NODE_ENV': JSON.stringify('production')
  },
  build: {
    outDir: resolve(__dirname, 'dist/piframe'),
    emptyOutDir: true,
    target: 'es2022',
    minify: 'esbuild',
    lib: {
      entry: resolve(__dirname, 'src/renderer/notebook.tsx'),
      formats: ['es'],
      fileName: () => 'notebook.mjs'
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true
      }
    }
  }
})
