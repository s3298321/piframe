import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  define: {
    'process.env.NODE_ENV': JSON.stringify('production')
  },
  build: {
    outDir: resolve(import.meta.dirname, 'dist/piframe'),
    emptyOutDir: false,
    target: 'es2022',
    minify: true,
    lib: {
      entry: resolve(import.meta.dirname, 'src/chat-block/flashcard-block.tsx'),
      formats: ['es'],
      fileName: () => 'flashcard-block.mjs'
    },
    rollupOptions: {
      output: {
        codeSplitting: false
      }
    }
  }
})
