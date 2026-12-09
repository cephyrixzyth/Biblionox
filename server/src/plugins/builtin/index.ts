import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compiled } from '../compiled.js'
import type { BuiltinPlugin } from '../host.js'
import { manifest as googleBooks } from './google-books.js'
import { manifest as torznab } from './torznab.js'
import { manifest as newznab } from './newznab.js'
import { manifest as qbittorrent } from './qbittorrent.js'
import { manifest as transmission } from './transmission.js'
import { manifest as deluge } from './deluge.js'
import { manifest as sabnzbd } from './sabnzbd.js'
import { manifest as nzbget } from './nzbget.js'
import { manifest as slskd } from './slskd.js'
import { manifest as realDebrid } from './real-debrid.js'
import { manifest as openLibrary } from './open-library.js'
import { manifest as audible } from './audible.js'
import { manifest as koboStore } from './kobo-store.js'
import { manifest as extensionHost } from './extension-host.js'

const here = path.dirname(fileURLToPath(import.meta.url))

/**
 * First-party plugins that ship with the server. They use the same plugin interface as any other.
 * The indexer and download-client plugins do nothing until someone adds a connection that uses them.
 */
export const BUILTIN_PLUGINS: BuiltinPlugin[] = [
  { manifest: openLibrary, entry: compiled(here, 'open-library') },
  { manifest: googleBooks, entry: compiled(here, 'google-books') },
  { manifest: torznab, entry: compiled(here, 'torznab') },
  { manifest: newznab, entry: compiled(here, 'newznab') },
  { manifest: qbittorrent, entry: compiled(here, 'qbittorrent') },
  { manifest: transmission, entry: compiled(here, 'transmission') },
  { manifest: deluge, entry: compiled(here, 'deluge') },
  { manifest: sabnzbd, entry: compiled(here, 'sabnzbd') },
  { manifest: nzbget, entry: compiled(here, 'nzbget') },
  { manifest: slskd, entry: compiled(here, 'slskd') },
  { manifest: realDebrid, entry: compiled(here, 'real-debrid') },
  { manifest: audible, entry: compiled(here, 'audible') },
  { manifest: koboStore, entry: compiled(here, 'kobo-store') },
  { manifest: extensionHost, entry: compiled(here, 'extension-host') }
]
