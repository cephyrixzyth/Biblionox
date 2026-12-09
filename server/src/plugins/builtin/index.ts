import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compiled } from '../compiled.js'
import type { BuiltinPlugin } from '../host.js'
import { manifest as googleBooks } from './google-books.js'
import { manifest as openLibrary } from './open-library.js'

const here = path.dirname(fileURLToPath(import.meta.url))

/** First-party plugins that ship with the server. They use the same plugin interface as any other. */
export const BUILTIN_PLUGINS: BuiltinPlugin[] = [
  { manifest: openLibrary, entry: compiled(here, 'open-library') },
  { manifest: googleBooks, entry: compiled(here, 'google-books') }
]
