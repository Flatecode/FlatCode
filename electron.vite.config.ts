import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

const shared = { '@shared': resolve('src/shared') }

export default defineConfig({
  main: {
    resolve: { alias: shared },
    build: { rollupOptions: { input: 'src/main/index.ts' } }
  },
  preload: {
    resolve: { alias: shared },
    build: {
      rollupOptions: {
        input: 'src/preload/index.ts',
        // Sandboxed preload scripts must be a single CommonJS file.
        output: { format: 'cjs', entryFileNames: 'index.cjs' }
      }
    }
  },
  renderer: {
    root: 'src/renderer',
    resolve: { alias: shared },
    plugins: [react(), tailwindcss()],
    worker: { format: 'es' },
    build: { minify: true, rollupOptions: { input: 'src/renderer/index.html' }, chunkSizeWarningLimit: 5000 }
  }
})
