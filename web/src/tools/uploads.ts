import { api, sendPart, ToolsError } from './api'
import { s } from './strings'

/** A file someone picked, with the folders it was in ("" when it was picked on its own). */
export interface Picked {
  file: File
  folder: string
}
/** What goes in together: the tracks of one audiobook, or a single file. */
export interface Unit {
  key: string
  label: string
  folder: string | null
  files: File[]
  size: number
}
export interface Rules {
  types: string[]
  maxSize: number
  partSize: number
}

const AUDIO = /\.(mp3|m4b|m4a|aac|flac|ogg|opus|wav|wma|aiff|webm|mka)$/i
const DISC = /^(cd|dis[ck]|part|teil|disco)\s*\d+$/i
/** Below this a refusal has some other reason than the size of the part. */
const SMALLEST_PART = 256 * 1024
const RETRIES = 5

/** Sorts what was picked into books, and says which files are no use. */
export function sortPicked(picked: Picked[], rules: Rules): { units: Unit[]; skipped: string[] } {
  const units = new Map<string, Unit>()
  const skipped: string[] = []
  for (const { file, folder } of picked) {
    // Files a computer leaves in every folder aren't worth a mention.
    if (file.name.startsWith('.') || /^(thumbs\.db|desktop\.ini)$/i.test(file.name)) continue
    if (!rules.types.some((type) => file.name.toLowerCase().endsWith(type)) || !file.size || file.size > rules.maxSize) {
      skipped.push(file.name)
      continue
    }
    // Only tracks need their folder: it makes them one audiobook.
    const parts = folder.split('/').filter(Boolean)
    const own = parts.at(-1)
    if (own && AUDIO.test(file.name)) {
      const name = DISC.test(own) && parts.length > 1 ? `${parts.at(-2)} - ${own}` : own
      const unit = units.get(`${folder}/`) ?? { key: `${folder}/`, label: name, folder: name, files: [], size: 0 }
      unit.files.push(file)
      unit.size += file.size
      units.set(unit.key, unit)
    } else {
      const key = `${folder}/${file.name}/${file.size}/${file.lastModified}`
      units.set(key, { key, label: file.name, folder: null, files: [file], size: file.size })
    }
  }
  return { units: [...units.values()], skipped }
}

/** Reads what was dropped, going into folders. */
export async function readDrop(items: DataTransferItemList): Promise<Picked[]> {
  const out: Picked[] = []
  const walk = async (entry: FileSystemEntry, folder: string): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((ok, no) => (entry as FileSystemFileEntry).file(ok, no))
      out.push({ file, folder })
      return
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader()
    // Gives a hundred or so at a time, and an empty list at the end.
    for (;;) {
      const some = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no))
      if (!some.length) return
      for (const e of some) await walk(e, folder ? `${folder}/${entry.name}` : entry.name)
    }
  }
  // The list empties itself once the drop event is over, so every entry is taken first.
  const entries = [...items].map((i) => (i.kind === 'file' ? (i.webkitGetAsEntry?.() ?? i.getAsFile()) : null))
  for (const e of entries) {
    if (e instanceof File) out.push({ file: e, folder: '' })
    else if (e) await walk(e, '')
  }
  return out
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => (clearTimeout(timer), reject(signal.reason)), { once: true })
  })

/** Sends one book and puts it in the inbox. Goes on after a broken connection from what had arrived. */
export async function sendUnit(unit: Unit, rules: Rules, onSent: (bytes: number) => void, signal: AbortSignal, waitMs = 1000): Promise<void> {
  const ids: string[] = []
  let before = 0
  let partSize = rules.partSize
  for (const file of unit.files) {
    const start = () => api<{ id: string; received: number }>('/uploads', 'POST', { name: file.name, folder: unit.folder, size: file.size, modified: file.lastModified })
    const { id, received } = await start()
    ids.push(id)
    let at = received
    let failures = 0
    onSent(before + at)
    while (at < file.size) {
      signal.throwIfAborted()
      let answer
      try {
        answer = await sendPart(`/uploads/${id}?offset=${at}`, file.slice(at, at + partSize), signal)
      } catch (err) {
        if (signal.aborted || err instanceof ToolsError) throw err
        // The connection broke: wait a little longer each time.
        if (++failures > RETRIES) throw new Error(s('add.unreachable'), { cause: err })
        await pause(waitMs * 2 ** (failures - 1), signal)
        continue
      }
      if (answer.status === 413) {
        // A proxy in front of the server may take less at once than the server does.
        if (partSize <= SMALLEST_PART) throw new Error(s('add.partTooBig'))
        partSize = Math.max(SMALLEST_PART, Math.floor(partSize / 2))
        continue
      }
      if (answer.status >= 502 && answer.status <= 504) {
        if (++failures > RETRIES) throw new Error(s('add.unreachable'))
        await pause(waitMs * 2 ** (failures - 1), signal)
        continue
      }
      // 409 says where the server really is, such as when an answer got lost on the way back.
      if (typeof answer.body.received !== 'number' || (answer.status !== 200 && answer.status !== 409)) throw new Error(answer.body.error ?? `${answer.status}`)
      if (answer.status === 409 && ++failures > RETRIES) throw new Error(answer.body.error)
      if (answer.status === 200) failures = 0
      at = answer.body.received
      onSent(before + at)
    }
    before += file.size
  }
  signal.throwIfAborted()
  await api('/uploads/finish', 'POST', { ids })
}
