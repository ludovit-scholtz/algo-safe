import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { nodePolyfills } from 'vite-plugin-node-polyfills'

// The polyfill plugin injects these imports into every module, including the linked `algo-safe`
// package's own dependencies, which cannot resolve them when that project is installed standalone.
const polyfillShim = (name: string) => ({
  find: `vite-plugin-node-polyfills/shims/${name}`,
  replacement: fileURLToPath(import.meta.resolve(`vite-plugin-node-polyfills/shims/${name}`)),
})

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    tailwindcss(),
    react(),
    nodePolyfills({
      globals: {
        Buffer: true,
      },
    }),
  ],
  resolve: {
    alias: ['buffer', 'global', 'process'].map(polyfillShim),
    dedupe: ['algosdk'],
  },
  optimizeDeps: {
    include: ['@walletconnect/sign-client', '@walletconnect/modal', '@reown/walletkit', 'algosdk'],
  },
})
