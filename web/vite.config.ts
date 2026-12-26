import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      workbox: {
        // pdf.js worker and reader chunks are large; keep them precached so books open offline.
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        // Offline text keeps its typeface; other alphabets' files are fetched when a page needs them.
        globPatterns: ['**/*.{js,css,html}', 'assets/ibm-plex-sans-latin-?00-normal-*.woff2'],
        // The app lives at the one address and tells its pages apart by the part after "#". Every other
        // address is the server's to answer: an AI assistant's sign-in, e-reader catalogues, the API.
        navigateFallbackAllowlist: [/^\/(index\.html)?(\?|$)/],
        runtimeCaching: [
          {
            // Files saved for offline are put in this cache by the app; the token query is ignored when matching.
            // Nothing is added here automatically: the header below is never sent by the server.
            urlPattern: ({ url }) => url.pathname.startsWith('/api/v2/files/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'biblionox-files',
              matchOptions: { ignoreSearch: true },
              rangeRequests: true,
              cacheableResponse: { headers: { 'x-biblionox-cache': 'auto' } }
            }
          },
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/api/v2/works') || url.pathname === '/api/v2/continue',
            handler: 'NetworkFirst',
            options: { cacheName: 'biblionox-api', networkTimeoutSeconds: 4, expiration: { maxEntries: 300 } }
          }
        ]
      },
      manifest: {
        name: 'Biblionox',
        short_name: 'Biblionox',
        description: 'Your books, audiobooks, comics, podcasts and shelves in one library.',
        theme_color: '#12111A',
        background_color: '#12111A',
        display: 'standalone',
        start_url: '.',
        scope: '.',
        icons: [
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }
        ]
      }
    })
  ],
  server: {
    proxy: { '/api': 'http://localhost:3333', '/healthz': 'http://localhost:3333' }
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./test/setup.ts'],
    include: ['test/**/*.test.{ts,tsx}']
  }
})
