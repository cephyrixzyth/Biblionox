/** What can be done to a book's files, by Biblionox itself or by Noctiflux, and which files each action takes. */

export const ACTION_IDS = ['ebook-epub', 'comic-cbz', 'comic-shrink', 'unpack', 'custom', 'transcript', 'language', 'loudness'] as const
export type ActionId = (typeof ACTION_IDS)[number]

export interface ActionInfo {
  id: ActionId
  /** "flow" runs a Noctiflux flow on a file; "forge" runs a Forge task on an audiobook. */
  kind: 'flow' | 'forge'
  /** File extensions Noctiflux takes for the action (lower case, no dot); empty means any. */
  inputs: string[]
  /** File extensions Biblionox can do the action for by itself; none when it can't. */
  own: string[]
  /** The file the flow should hand back; null keeps whatever Noctiflux returns. */
  output: string | null
  /** The Noctiflux blueprint picked by default, by name. */
  flowName: string | null
  /** Blueprints Biblionox makes in Noctiflux itself. */
  built?: boolean
  /** Only offered for files in the inbox, not books already in the library. */
  inboxOnly?: boolean
  /** Changes the book's file (as opposed to adding information about it). */
  replaces: boolean
}

export const ACTIONS: Record<ActionId, ActionInfo> = {
  // Noctiflux' book converter reads EPUB, MOBI and PDF; its comic converter reads CBZ, CBR, CB7 and PDF.
  'ebook-epub': { id: 'ebook-epub', kind: 'flow', inputs: ['mobi', 'pdf'], own: ['mobi', 'azw3', 'fb2'], output: 'epub', flowName: 'Biblionox: Book to EPUB', built: true, replaces: true },
  'comic-cbz': { id: 'comic-cbz', kind: 'flow', inputs: ['cbr', 'cb7', 'pdf'], own: ['cbr', 'cb7', 'cbt'], output: 'cbz', flowName: 'Biblionox: Comic to CBZ', built: true, replaces: true },
  'comic-shrink': { id: 'comic-shrink', kind: 'flow', inputs: ['cbz', 'cbr', 'cb7'], own: ['cbz', 'cbr', 'cb7', 'cbt'], output: 'cbz', flowName: 'Biblionox: Shrink comic pages', built: true, replaces: true },
  unpack: { id: 'unpack', kind: 'flow', inputs: ['zip', '7z', 'rar'], own: ['zip', '7z', 'rar'], output: null, flowName: 'Biblionox: Unpack archive', built: true, inboxOnly: true, replaces: false },
  custom: { id: 'custom', kind: 'flow', inputs: [], own: [], output: null, flowName: null, replaces: true },
  transcript: { id: 'transcript', kind: 'forge', inputs: ['mp3', 'm4b', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac', 'wav', 'wma'], own: [], output: null, flowName: null, replaces: false },
  language: { id: 'language', kind: 'forge', inputs: ['mp3', 'm4b', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac', 'wav', 'wma'], own: [], output: null, flowName: null, replaces: false },
  loudness: { id: 'loudness', kind: 'forge', inputs: ['mp3', 'm4b', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac'], own: [], output: null, flowName: null, replaces: true }
}

export const extOf = (p: string) => {
  const m = /\.([a-z0-9]{1,8})$/i.exec(p)
  return m ? m[1].toLowerCase() : ''
}

/** Whether an action fits a file, whoever does it. Comic PDFs go to "comic-cbz" and other PDFs to "ebook-epub". */
export function fits(action: ActionInfo, file: string, format?: string | null) {
  const ext = extOf(file)
  if (action.own.includes(ext)) return true
  if (action.inputs.length && !action.inputs.includes(ext)) return false
  if (ext === 'pdf' && action.id === 'comic-cbz') return format === 'comic'
  if (ext === 'pdf' && action.id === 'ebook-epub') return format !== 'comic'
  return true
}

export function isAction(id: unknown): id is ActionId {
  return typeof id === 'string' && (ACTION_IDS as readonly string[]).includes(id)
}
