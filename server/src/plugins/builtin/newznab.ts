import type { Plugin, PluginManifest } from '@biblionox/sdk'
import { znabIndexer, znabSettings } from './znab.js'

export const manifest: PluginManifest = {
  id: 'builtin.newznab',
  name: 'Newznab indexer',
  version: '1.0.0',
  sdk: 1,
  description: 'Searches any indexer that offers the Newznab API for Usenet NZB files.',
  provides: ['indexer'],
  protocols: ['usenet'],
  permissions: ['network'],
  connectionSettings: znabSettings
}

const plugin: Plugin = {
  register(api) {
    api.register('indexer', znabIndexer('usenet'))
  }
}
export default plugin
