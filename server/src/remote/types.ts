/** A file on the other computer, by its place under the folder that is being copied. */
export interface RemoteFile {
  /** With forward slashes, and never leading out of the folder. */
  path: string
  size: number
  /** Changes when the file does: its date, or a mark the server gives it. */
  stamp: string
  mtime: Date | null
}

/** An open connection to the other computer. Nothing is ever written there. */
export interface RemoteSource {
  /** Every file below the folder. Throws when any part of it can't be listed. */
  list(signal?: AbortSignal): Promise<RemoteFile[]>
  /** Copies one file into a new local file. */
  fetch(file: RemoteFile, to: string, signal?: AbortSignal): Promise<void>
  close(): void
}

export const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })

/** More than this is taken for a loop of links, or a whole disk given by mistake. */
export const MOST_FILES = 200_000
export const DEEPEST = 20

/** A name that can be a file's or folder's here: no way up, no separators, nothing hidden. */
export const goodName = (name: string) => !!name && !name.startsWith('.') && !/[\\/\0]/.test(name)
