import type { FileInfo, WorkDetail } from '@biblionox/api-client'

/**
 * Copying books to an e-reader plugged in by USB. The person picks its folder; what is found there
 * says which kind it is, and so where books go and in which format.
 */

export type ReaderKind = 'kobo' | 'kindle' | 'other'

/** Best first. A book without the format is turned into it where the server can. */
const FORMATS: Record<ReaderKind, readonly string[]> = {
  kobo: ['kepub', 'epub', 'pdf', 'cbz', 'cbr', 'mobi', 'txt'],
  kindle: ['azw3', 'mobi', 'pdf', 'txt'],
  other: ['epub', 'pdf', 'fb2', 'mobi', 'azw3', 'cbz', 'cbr', 'djvu', 'txt']
}

/** Chrome and Edge on a computer can; the page has to be on https or this computer. */
export const canPickFolder = () => typeof window !== 'undefined' && 'showDirectoryPicker' in window

export const pickFolder = () => (window as unknown as { showDirectoryPicker(o: object): Promise<FileSystemDirectoryHandle> }).showDirectoryPicker({ id: 'e-reader', mode: 'readwrite' })

const folder = (root: FileSystemDirectoryHandle, name: string, create = false) => root.getDirectoryHandle(name, { create }).catch(() => null)

export async function recognise(root: FileSystemDirectoryHandle): Promise<{ kind: ReaderKind; into: FileSystemDirectoryHandle }> {
  if (await folder(root, '.kobo')) return { kind: 'kobo', into: (await folder(root, 'Biblionox', true)) ?? root }
  // A Kindle has both; plenty of computers have a folder called documents.
  const documents = (await folder(root, 'system')) && (await folder(root, 'documents'))
  if (documents) return { kind: 'kindle', into: documents }
  return { kind: 'other', into: root }
}

const formatOf = (f: FileInfo) => (/\.kepub(\.epub)?$/i.test(f.name) ? 'kepub' : f.format.toLowerCase())

export interface Copy {
  path: string
  extension: string
}

/** Which file of a book goes to this kind of e-reader, and as what. Null when none can. */
export function copyFor(work: Pick<WorkDetail, 'editions'>, kind: ReaderKind): Copy | null {
  const files = work.editions.filter((e) => e.format !== 'audiobook').flatMap((e) => e.holdings.flatMap((h) => h.files ?? []))
  for (const format of FORMATS[kind]) {
    const extension = format === 'kepub' ? 'kepub.epub' : format
    const have = files.find((f) => formatOf(f) === format)
    if (have) return { path: `/files/${have.id}?download=1`, extension }
    // A PDF made into flowing text loses its pages, so it goes as it is.
    const from = files.find((f) => formatOf(f) !== 'pdf' && f.convertsTo?.includes(format))
    if (from) return { path: `/files/${from.id}/as/${format}`, extension }
  }
  return null
}

/** A name every e-reader's disk takes. */
export function fileName(title: string, author: string | undefined, extension: string): string {
  const clean = (s: string) =>
    s
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  const name = Array.from(clean(author ? `${title} - ${author}` : title)).slice(0, 80).join('').replace(/^\.+|[. ]+$/g, '')
  return `${name || 'book'}.${extension}`
}

/** Writing to the e-reader failed, for want of room or because it was unplugged; the next book would fail too. */
export class ReaderLost extends Error {}

/** Copies one file. False when the e-reader already has it. */
export async function put(into: FileSystemDirectoryHandle, name: string, fetchIt: () => Promise<Response>): Promise<boolean> {
  const there = await into.getFileHandle(name).then((h) => h.getFile(), () => null)
  if (there?.size) return false
  const res = await fetchIt()
  const lost = (e: unknown) => {
    throw new ReaderLost((e as Error).message)
  }
  const out = await into
    .getFileHandle(name, { create: true })
    .then((h) => h.createWritable())
    .catch(lost)
  try {
    const from = res.body!.getReader()
    for (;;) {
      const { done, value } = await from.read()
      if (done) break
      await out.write(value).catch(lost)
    }
    await out.close().catch(lost)
  } catch (e) {
    // Nothing half-written is left behind to look like a book.
    await out.abort().catch(() => undefined)
    await into.removeEntry(name).catch(() => undefined)
    throw e
  }
  return true
}
