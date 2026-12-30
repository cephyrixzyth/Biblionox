import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { VitePWA } from 'vite-plugin-pwa'

/** The kinds of book other apps can hand over. Common ones only: this app then turns up in the menu for each. */
const BOOK_FILES: Record<string, string[]> = {
  'application/epub+zip': ['.epub'],
  'application/pdf': ['.pdf'],
  'application/vnd.comicbook+zip': ['.cbz'],
  'application/vnd.comicbook-rar': ['.cbr'],
  'application/x-mobipocket-ebook': ['.mobi', '.azw3'],
  'audio/mp4': ['.m4b', '.m4a'],
  'audio/mpeg': ['.mp3']
}

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      workbox: {
        // Takes in books shared from other apps.
        importScripts: ['share-books.js'],
        globPatterns: ['**/*.{js,css,html,woff2}'],
        // The words for switching Chinese characters are over a megabyte: kept once someone has used them.
        globIgnores: ['assets/chineseWords-*.js'],
        // pdf.js worker and reader chunks are large; keep them precached so books open offline.
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        // The app lives at the one address and tells its pages apart by the part after "#". Every other
        // address is the server's to answer: an AI assistant's sign-in, e-reader catalogues, the API.
        navigateFallbackAllowlist: [/^\/(index\.html)?(\?|$)/],
        runtimeCaching: [
          { urlPattern: /\/assets\/chineseWords-[^/]+\.js$/, handler: 'CacheFirst', options: { cacheName: 'biblionox-words', expiration: { maxEntries: 2 } } },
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
        // "Open with" on a computer, once the app is installed there.
        file_handlers: [{ action: '.', accept: BOOK_FILES }],
        // The share menu of a phone, for books and for web articles: an app has one entry there.
        share_target: {
          action: 'share-books',
          method: 'POST',
          enctype: 'multipart/form-data',
          params: { title: 'title', text: 'text', url: 'url', files: [{ name: 'books', accept: Object.entries(BOOK_FILES).flat(2) }] }
        },
        icons: [
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ]
      }
    })
  ],
  server: {
    proxy: { '/api': 'http://localhost:3333', '/healthz': 'http://localhost:3333' }
  },
  test: {
    environment: 'jsdom',
    // Read as text by the book pages, so tests need what is in it.
    css: { include: [/opendyslexic/] },
    setupFiles: ['./test/setup.ts'],
    include: ['test/**/*.test.{ts,tsx}']
  }
})
