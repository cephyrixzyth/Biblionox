import { defineConfig } from 'vitepress'

// The documentation site. Build with `npm run docs:build`; preview with `npm run docs:dev`.
export default defineConfig({
  title: 'Biblionox',
  description: 'A self-hosted library for ebooks, audiobooks, comics, manga, podcasts, magazines and physical books.',
  lang: 'en',
  base: process.env.DOCS_BASE ?? '/',
  cleanUrls: true,
  appearance: 'dark',
  lastUpdated: false,
  srcExclude: ['README.md'],
  head: [['link', { rel: 'icon', href: `${process.env.DOCS_BASE ?? '/'}icon.svg` }]],
  themeConfig: {
    logo: '/icon.svg',
    search: { provider: 'local' },
    nav: [
      { text: 'Install', link: '/install' },
      { text: 'Upgrade from Listening Room', link: '/upgrade-from-listening-room' },
      { text: 'Configuration', link: '/configuration' }
    ],
    sidebar: [
      {
        text: 'Getting started',
        items: [
          { text: 'Introduction', link: '/' },
          { text: 'Install', link: '/install' },
          { text: 'Upgrade from Listening Room', link: '/upgrade-from-listening-room' },
          { text: 'Import from Audiobookshelf', link: '/upgrade-from-audiobookshelf' },
          { text: 'Configuration', link: '/configuration' },
          { text: 'Backup and rollback', link: '/backup' },
          { text: 'Run a demo server', link: '/demo' }
        ]
      },
      {
        text: 'Using Biblionox',
        items: [
          { text: 'Getting around: the walkthrough', link: '/walkthrough' },
          { text: 'Themes and the menu', link: '/appearance' },
          { text: 'Looks', link: '/looks' },
          { text: 'Arranging pages', link: '/arranging-pages' },
          { text: 'Listening', link: '/listening' },
          { text: 'Accounts, sign-in and access', link: '/accounts-and-sign-in' },
          { text: 'Home: your rows, deals and free books', link: '/home' },
          { text: 'Your reading journal and stats', link: '/journal' },
          { text: 'Community and achievements', link: '/community' },
          { text: 'The Library page', link: '/library' },
          { text: 'Search', link: '/search' },
          { text: 'Duplicates', link: '/duplicates' },
          { text: 'Notifications', link: '/notifications' },
          { text: 'Phone app shortcuts and widgets', link: '/phone-shortcuts' },
          { text: 'E-readers and reading apps', link: '/devices' },
          { text: 'Other apps and AI assistants', link: '/other-apps' },
          { text: 'Reading extras', link: '/reading' },
          { text: 'Recaps and the book guide', link: '/recaps' },
          { text: 'Read-along', link: '/read-along' },
          { text: 'Other book catalogues', link: '/catalogues' },
          { text: 'Books from the web', link: '/from-the-web' },
          { text: 'Podcasts', link: '/podcasts' },
          { text: 'Periodicals and magazines', link: '/periodicals' },
          { text: 'Physical books', link: '/physical-books' },
          { text: 'Searchable copies of scanned PDFs', link: '/pdf-ocr' },
          { text: 'Books in another format', link: '/converting-books' },
          { text: 'Books on another computer', link: '/books-elsewhere' },
          { text: 'File tools: converting and unpacking files', link: '/file-tools' },
          { text: 'Noctiflux', link: '/noctiflux' },
          { text: 'Getting books', link: '/acquisition' },
          { text: 'Comic and manga sources', link: '/comic-sources' },
          { text: 'Store import', link: '/store-import' },
          { text: 'Translate Biblionox', link: '/translating' },
          { text: 'Metadata, trackers and imports', link: '/metadata-and-trackers' },
          { text: 'API', link: '/api' }
        ]
      }
    ],
    footer: { message: 'Released under the AGPL-3.0 licence.' }
  }
})
