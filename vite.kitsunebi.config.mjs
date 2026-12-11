// Builds the Sush renderer as a Kitsunebi app (out/kitsunebi): the same React
// UI, with src/kitsunebi standing in for the Electron main process and preload.
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from 'tailwindcss'
import autoprefixer from 'autoprefixer'
import { resolve } from 'path'
import { readFileSync } from 'fs'

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const manifest = JSON.parse(readFileSync('src/kitsunebi/kitsunebi.json', 'utf8'))

const shim = resolve('src/kitsunebi/index.js').replaceAll('\\', '/')
const entry = resolve('src/renderer/src/main.jsx').replaceAll('\\', '/')

export default defineConfig({
  root: 'src/renderer',
  base: './',
  publicDir: false,
  // Shared main-process modules import Node's crypto for HMAC only.
  resolve: { alias: [{ find: /^crypto$/, replacement: resolve('src/kitsunebi/node-crypto.js') }] },
  css: { postcss: { plugins: [tailwindcss(), autoprefixer()] } },
  plugins: [
    react(),
    {
      // window.sush must exist before the renderer's first import runs.
      name: 'sush-kitsunebi-shim',
      enforce: 'pre',
      transform(code, id) {
        if (id.replaceAll('\\', '/') === entry) return `import ${JSON.stringify(shim)}\n${code}`
      },
      // kitsunebi.json, stamped with package.json's version.
      generateBundle() {
        const source = JSON.stringify({ ...manifest, version: pkg.version }, null, 2) + '\n'
        this.emitFile({ type: 'asset', fileName: 'kitsunebi.json', source })
      }
    }
  ],
  build: {
    outDir: resolve('out/kitsunebi'),
    emptyOutDir: true,
    target: 'es2022',
    minify: 'esbuild'
  }
})
