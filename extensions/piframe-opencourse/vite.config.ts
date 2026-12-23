import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

function copyPdfWorkerPlugin(): Plugin {
  return {
    name: 'piframe-opencourse-copy-pdf-worker',
    closeBundle() {
      const outDir = resolve(import.meta.dirname, 'dist/piframe')
      mkdirSync(outDir, { recursive: true })
      const candidates = [
        resolve(import.meta.dirname, 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs'),
        resolve(import.meta.dirname, 'node_modules/pdfjs-dist/build/pdf.worker.mjs')
      ]
      const source = candidates.find((candidate) => existsSync(candidate))
      if (!source) {
        throw new Error(
          `Could not locate PDF.js worker bundle in node_modules/pdfjs-dist/build/ (checked: ${candidates.join(', ')})`
        )
      }
      copyFileSync(source, resolve(outDir, 'pdf.worker.mjs'))
    }
  }
}

export default defineConfig({
  plugins: [react(), copyPdfWorkerPlugin()],
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      react: resolve(import.meta.dirname, 'node_modules/react'),
      'react-dom': resolve(import.meta.dirname, 'node_modules/react-dom')
    }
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
      entry: resolve(import.meta.dirname, 'src/renderer/workspace.tsx'),
      formats: ['es'],
      fileName: () => 'workspace.mjs'
    },
    rollupOptions: {
      output: {
        codeSplitting: false
      }
    }
  }
})
