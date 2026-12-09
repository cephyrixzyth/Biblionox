import type { Plugin, PluginManifest } from '@biblionox/sdk'
import { znabIndexer, znabSettings } from './znab.js'

export const manifest: PluginManifest = {
  id: 'builtin.torznab',
  name: 'Torznab indexer',
  version: '1.0.0',
  sdk: 1,
  description: 'Searches any indexer that offers the Torznab API for torrents.',
  provides: ['indexer'],
  protocols: ['torrent'],
  permissions: ['network'],
  connectionSettings: znabSettings
}

const plugin: Plugin = {
  register(api) {
    api.register('indexer', znabIndexer('torrent'))
  }
}
export default plugin
