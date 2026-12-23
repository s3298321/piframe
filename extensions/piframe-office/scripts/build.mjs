import { rmSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { build } from 'vite'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const outDir = resolve(rootDir, 'dist/piframe')

const nodeBuiltins = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => (m.startsWith('node:') ? m : `node:${m}`))
])

rmSync(outDir, { recursive: true, force: true })

// 1. Build Node ESM backend bundle (`dist/piframe/main.mjs`)
await build({
  configFile: false,
  root: rootDir,
  resolve: {
    alias: {
      '@shared': resolve(rootDir, 'src/shared')
    }
  },
  ssr: {
    noExternal: true
  },
  build: {
    outDir,
    emptyOutDir: false,
    target: 'node22',
    minify: true,
    ssr: resolve(rootDir, 'src/main/index.ts'),
    rollupOptions: {
      external: (id) => id === 'electron' || id.startsWith('node:') || nodeBuiltins.has(id),
      output: {
        format: 'es',
        entryFileNames: 'main.mjs',
        codeSplitting: false
      }
    }
  }
})

// 2. Build Word Editor browser ESM bundle (`dist/piframe/word-editor.mjs`)
await build({
  configFile: false,
  root: rootDir,
  plugins: [react()],
  define: {
    'process.env.NODE_ENV': JSON.stringify('production')
  },
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      '@shared': resolve(rootDir, 'src/shared'),
      react: resolve(rootDir, 'node_modules/react'),
      'react-dom': resolve(rootDir, 'node_modules/react-dom')
    }
  },
  build: {
    outDir,
    emptyOutDir: false,
    target: 'es2022',
    minify: true,
    cssCodeSplit: false,
    lib: {
      entry: resolve(rootDir, 'src/renderer/word-editor.tsx'),
      formats: ['es'],
      fileName: () => 'word-editor.mjs'
    },
    rollupOptions: {
      output: {
        codeSplitting: false
      }
    }
  }
})

// 3. Build Spreadsheet Editor browser ESM bundle (`dist/piframe/spreadsheet-editor.mjs`)
await build({
  configFile: false,
  root: rootDir,
  plugins: [react()],
  define: {
    'process.env.NODE_ENV': JSON.stringify('production')
  },
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      '@shared': resolve(rootDir, 'src/shared'),
      react: resolve(rootDir, 'node_modules/react'),
      'react-dom': resolve(rootDir, 'node_modules/react-dom')
    }
  },
  build: {
    outDir,
    emptyOutDir: false,
    target: 'es2022',
    minify: true,
    cssCodeSplit: false,
    lib: {
      entry: resolve(rootDir, 'src/renderer/spreadsheet-editor.tsx'),
      formats: ['es'],
      fileName: () => 'spreadsheet-editor.mjs'
    },
    rollupOptions: {
      output: {
        codeSplitting: false
      }
    }
  }
})

// 4. Build Node ESM Pi extension bundle (`dist/piframe/pi-extension.mjs`)
await build({
  configFile: false,
  root: rootDir,
  resolve: {
    alias: {
      '@shared': resolve(rootDir, 'src/shared')
    }
  },
  ssr: {
    noExternal: true
  },
  build: {
    outDir,
    emptyOutDir: false,
    target: 'node22',
    minify: true,
    ssr: resolve(rootDir, 'src/pi/index.ts'),
    rollupOptions: {
      external: (id) => id === 'electron' || id.startsWith('node:') || nodeBuiltins.has(id),
      output: {
        format: 'es',
        entryFileNames: 'pi-extension.mjs',
        codeSplitting: false
      }
    }
  }
})
