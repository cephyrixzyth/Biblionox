import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'Biblionox',
        short_name: 'Biblionox',
        description: 'Your books, audiobooks, comics and shelves in one library.',
        theme_color: '#12111A',
        background_color: '#12111A',
        display: 'standalone',
        start_url: '.',
        scope: '.',
        icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }]
      }
    })
  ],
  server: {
    proxy: { '/api': 'http://localhost:3333', '/healthz': 'http://localhost:3333' }
  },
  test: {
    environment: 'jsdom'
  }
})
