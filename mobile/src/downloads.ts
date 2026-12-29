import { forReading, type BiblionoxClient, type FileInfo, type HoldingInfo, type WorkDetail } from '@biblionox/api-client'
import { Directory, File, Paths } from 'expo-file-system'
import { useSyncExternalStore } from 'react'
import { kv } from './storage'

const INDEX_KEY = 'downloads.index'

export interface SavedFile extends FileInfo {
  /** file:// address on this device. */
  uri: string
}

export interface SavedBook {
  holdingId: string
  workId: string
  /** The book page as it was when saved, so it opens offline. */
  work: WorkDetail
  format: string
  files: SavedFile[]
  bytes: number
  savedAt: string
}

export interface ActiveDownload {
  holdingId: string
  fraction: number
  error: string | null
}

type Index = Record<string, SavedBook>

/**
 * Saved addresses are full paths, and on an iPhone the app's own folder gets a new path when
 * the app is updated. So each address is worked out again from where the files are kept now.
 */
function rebased(saved: Index): Index {
  try {
    for (const b of Object.values(saved)) {
      for (const f of b.files) {
        const name = decodeURIComponent(f.uri.split('/').pop() ?? '')
        if (name) f.uri = new File(folder(b.holdingId), name).uri
      }
    }
  } catch {
    // Left as saved.
  }
  return saved
}

let index: Index = rebased(kv.get<Index>(INDEX_KEY, {}))
const active = new Map<string, ActiveDownload & { abort: AbortController }>()
const listeners = new Set<() => void>()
/** Why the last save of a book failed, until it is tried again. */
let failed: Record<string, string> = {}
let snapshot = { index, active: [] as ActiveDownload[], failed }

/** `persist` is false for a progress tick: the list of saved books hasn't changed, and writing all of it out many times a second made big downloads stutter. */
function changed(persist = true) {
  if (persist) kv.set(INDEX_KEY, index)
  snapshot = { index, active: [...active.values()].map(({ holdingId, fraction, error }) => ({ holdingId, fraction, error })), failed }
  for (const l of listeners) l()
}

function subscribe(l: () => void) {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** Saved books and downloads in flight; re-renders when either changes. */
export function useDownloads() {
  return useSyncExternalStore(subscribe, () => snapshot)
}

export const savedBooks = (): SavedBook[] => Object.values(index).sort((a, b) => b.savedAt.localeCompare(a.savedAt))
export const savedBook = (holdingId: string): SavedBook | null => index[holdingId] ?? null

/** Every saved book of a work, keyed by holding. */
export function savedWork(workId: string): WorkDetail | null {
  return Object.values(index).find((b) => b.workId === workId)?.work ?? null
}

/** The answer, or an error once `ms` have passed: with a weak signal a request can hang for minutes. */
export function within<T>(ms: number, answer: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error('No answer in time')), ms)))
  return Promise.race([answer, late]).finally(() => clearTimeout(timer))
}

/** A saved copy of a file, if this device has one. */
export function localFile(fileId: string): SavedFile | null {
  for (const b of Object.values(index)) {
    const f = b.files.find((x) => x.id === fileId)
    if (f && new File(f.uri).exists) return f
  }
  return null
}

function folder(holdingId: string) {
  return new Directory(Paths.document, 'books', holdingId)
}

function extension(name: string) {
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(name)
  return m ? `.${m[1].toLowerCase()}` : ''
}

/** Downloads every file of a holding into app storage. Resolves when all files are saved. */
export async function saveHolding(client: BiblionoxClient, work: WorkDetail, holding: HoldingInfo, format: string): Promise<SavedBook> {
  const files = holding.files ?? []
  if (!files.length) throw new Error('Nothing to save')
  if (active.has(holding.id)) throw new Error('Already saving')
  const abort = new AbortController()
  active.set(holding.id, { holdingId: holding.id, fraction: 0, error: null, abort })
  if (failed[holding.id]) {
    const { [holding.id]: _old, ...rest } = failed
    failed = rest
  }
  changed(false)
  const dir = folder(holding.id)
  try {
    if (!dir.exists) dir.create({ intermediates: true })
    const total = files.reduce((n, f) => n + (f.size ?? 0), 0)
    let done = 0
    const saved: SavedFile[] = []
    // Comics in CBR, CB7 or CBT are saved as the CBZ the reader opens.
    for (const f of files.map(forReading)) {
      const target = new File(dir, `${f.id}${extension(f.name)}`)
      if (!target.exists || (f.size && target.size !== f.size)) {
        await File.downloadFileAsync(client.fileUrl(f), target, {
          idempotent: true,
          headers: client.headersFor(client.fileUrl(f)),
          signal: abort.signal,
          onProgress: ({ bytesWritten }) => {
            const a = active.get(holding.id)
            if (!a) return
            a.fraction = total ? Math.min(1, (done + bytesWritten) / total) : saved.length / files.length
            changed(false)
          }
        })
      }
      done += f.size ?? target.size ?? 0
      saved.push({ ...f, uri: target.uri })
    }
    const book: SavedBook = {
      holdingId: holding.id,
      workId: work.id,
      work,
      format,
      files: saved,
      bytes: saved.reduce((n, f) => n + (f.size ?? new File(f.uri).size ?? 0), 0),
      savedAt: new Date().toISOString()
    }
    index = { ...index, [holding.id]: book }
    active.delete(holding.id)
    changed()
    return book
  } catch (e) {
    active.delete(holding.id)
    // Stopping a save yourself is not a failure to report.
    if (!abort.signal.aborted) failed = { ...failed, [holding.id]: (e as Error).message }
    // A stopped or failed save leaves nothing behind, unless the book was already saved before.
    try {
      if (!index[holding.id] && dir.exists) dir.delete()
    } catch {
      // Cleared with the app's storage at the latest.
    }
    changed(false)
    throw e
  }
}

export function cancelSave(holdingId: string) {
  active.get(holdingId)?.abort.abort()
}

export function removeHolding(holdingId: string) {
  // A save still running would otherwise finish and put the book back.
  active.get(holdingId)?.abort.abort()
  const dir = folder(holdingId)
  if (dir.exists) dir.delete()
  const { [holdingId]: _gone, ...rest } = index
  index = rest
  changed()
}

/** Keeps the saved book page in step with the server when it's reachable. */
export function refreshSavedWork(work: WorkDetail) {
  let touched = false
  for (const b of Object.values(index)) {
    if (b.workId === work.id) {
      b.work = work
      touched = true
    }
  }
  if (touched) {
    index = { ...index }
    changed()
  }
}

export function totalBytes(): number {
  return Object.values(index).reduce((n, b) => n + b.bytes, 0)
}

export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(2)} GB`
}

const fetching = new Map<string, Promise<File>>()

/** A copy of a file the reader can open: the saved one, or a fresh download into the cache. */
export async function fileForReading(client: BiblionoxClient, original: FileInfo): Promise<File> {
  const file = forReading(original)
  const saved = localFile(file.id)
  if (saved) return new File(saved.uri)
  const dir = new Directory(Paths.cache, 'reading')
  if (!dir.exists) dir.create({ intermediates: true })
  const target = new File(dir, `${file.id}${extension(file.name)}`)
  if (target.exists && (!file.size || target.size === file.size)) return target
  // One download per file at a time, into a name of its own: a download that was cut short
  // must not be taken for the whole book the next time it is opened.
  let running = fetching.get(file.id)
  if (!running) {
    const part = new File(dir, `${file.id}.part`)
    running = (async () => {
      if (part.exists) part.delete()
      await File.downloadFileAsync(client.fileUrl(file), part, { idempotent: true, headers: client.headersFor(client.fileUrl(file)) })
      if (target.exists) target.delete()
      await part.move(target)
      return new File(dir, `${file.id}${extension(file.name)}`)
    })().finally(() => fetching.delete(file.id))
    fetching.set(file.id, running)
  }
  return running
}
