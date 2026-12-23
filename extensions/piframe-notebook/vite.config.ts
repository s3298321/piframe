import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  resolve: {
    dedupe: ['react', 'react-dom']
  },
  define: {
    'process.env.NODE_ENV': JSON.stringify('production')
  },
  build: {
    outDir: resolve(import.meta.dirname, 'dist/piframe'),
    emptyOutDir: true,
    target: 'es2022',
    minify: true,
    lib: {
      entry: resolve(import.meta.dirname, 'src/renderer/notebook.tsx'),
      formats: ['es'],
      fileName: () => 'notebook.mjs'
    },
    rollupOptions: {
      output: {
        codeSplitting: false
      }
    }
  }
})
