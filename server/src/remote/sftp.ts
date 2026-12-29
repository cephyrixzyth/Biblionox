import { createHash } from 'node:crypto'
import { Client, type SFTPWrapper } from 'ssh2'
import { bad, DEEPEST, goodName, MOST_FILES, type RemoteFile, type RemoteSource } from './types.js'

export interface SftpAccess {
  /** sftp://host:port/folder */
  url: string
  username: string
  password?: string
  privateKey?: string
  /** The key the server showed when it was added; null when it is being added. */
  hostKey: string | null
}

export const keyMark = (key: Buffer) => `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`

const FOLDER = 0o040000
const FILE = 0o100000
const KIND = 0o170000

/** Connects, and says which key the server showed. Refuses a server that shows another key than before. */
export async function openSftp(access: SftpAccess): Promise<RemoteSource & { hostKey: string }> {
  const u = new URL(access.url)
  const root = decodeURIComponent(u.pathname).replace(/\/+$/, '')
  const client = new Client()
  let seen = ''
  let changed = false
  const sftp = await new Promise<SFTPWrapper>((resolve, reject) => {
    const fail = (err: Error & { level?: string; code?: string }) => {
      client.end()
      if (changed) reject(bad("The other computer shows another key than when it was added. If it was set up anew, save its password again to accept the new key."))
      else if (err.level === 'client-authentication') reject(bad('The other computer refused the name and password'))
      else reject(bad(`Could not reach the other computer: ${err.message}`))
    }
    client.on('error', fail)
    client.on('ready', () => {
      client.setNoDelay(true)
      client.sftp((err, s) => (err ? fail(err) : resolve(s)))
    })
    // Some servers ask for the password as a question.
    client.on('keyboard-interactive', (_n, _i, _l, prompts, answer) => answer(prompts.map(() => access.password ?? '')))
    try {
      client.connect({
        host: u.hostname.replace(/^\[|\]$/g, ''),
        port: Number(u.port) || 22,
        username: access.username,
        password: access.password || undefined,
        privateKey: access.privateKey || undefined,
        // With a key, the password field holds what unlocks it.
        passphrase: access.privateKey ? access.password || undefined : undefined,
        tryKeyboard: !!access.password,
        readyTimeout: 20_000,
        keepaliveInterval: 20_000,
        keepaliveCountMax: 3,
        hostVerifier: (key: Buffer) => {
          seen = keyMark(key)
          changed = !!access.hostKey && access.hostKey !== seen
          return !changed
        }
      })
    } catch (err) {
      reject(bad(access.privateKey ? "The private key can't be read" : `Could not reach the other computer: ${(err as Error).message}`))
    }
  })
  // A connection that breaks later ends whatever is waiting on it; without this it would end the server.
  let broken: ((err: Error) => void) | null = null
  client.removeAllListeners('error')
  client.on('error', (err) => broken?.(err))
  client.on('close', () => broken?.(new Error('The connection was closed')))
  const alive = <T>(work: Promise<T>) =>
    Promise.race([
      work,
      new Promise<never>((_r, reject) => {
        broken = reject
      })
    ])

  const entries = (dir: string) => new Promise<{ filename: string; attrs: { mode: number; size: number; mtime: number } }[]>((resolve, reject) => sftp.readdir(dir || '/', (err, l) => (err ? reject(err) : resolve(l))))
  // Links are followed once, so a link to a folder of books works; a loop ends at the depth limit.
  const stat = (at: string) => new Promise<{ mode: number; size: number; mtime: number } | null>((resolve) => sftp.stat(at, (err, s) => resolve(err ? null : s)))

  return {
    hostKey: seen,
    async list(signal) {
      const files: RemoteFile[] = []
      const folders: [path: string, depth: number][] = [['', 0]]
      for (let next = folders.shift(); next; next = folders.shift()) {
        signal?.throwIfAborted()
        const [path, depth] = next
        const dir = path ? `${root}/${path}` : root
        let found
        try {
          found = await alive(entries(dir))
        } catch (err) {
          if ((err as { code?: number }).code === 2) throw bad(path ? 'A folder went away while it was being read' : 'There is no such folder on the other computer')
          if ((err as { code?: number }).code === 3) throw bad(`The other computer doesn't let this account read ${dir || '/'}`)
          throw bad(`Could not reach the other computer: ${(err as Error).message}`)
        }
        for (const e of found) {
          if (!goodName(e.filename)) continue
          const at = path ? `${path}/${e.filename}` : e.filename
          let attrs: { mode: number; size: number; mtime: number } | null = e.attrs
          if (((attrs.mode ?? 0) & KIND) !== FOLDER && ((attrs.mode ?? 0) & KIND) !== FILE) attrs = await alive(stat(`${root}/${at}`))
          if (!attrs) continue
          if ((attrs.mode & KIND) === FOLDER) {
            if (depth < DEEPEST) folders.push([at, depth + 1])
          } else if ((attrs.mode & KIND) === FILE) files.push({ path: at, size: attrs.size, stamp: String(attrs.mtime), mtime: new Date(attrs.mtime * 1000) })
          if (files.length > MOST_FILES) throw bad('There are too many files on the other computer. Choose a smaller folder.')
        }
      }
      return files
    },
    // Many pieces are asked for at once: one at a time, each waits for the answer to the last.
    fetch: (file, to, signal) =>
      alive(
        new Promise<void>((resolve, reject) => {
          const stop = () => reject(signal?.reason as Error)
          signal?.addEventListener('abort', stop, { once: true })
          sftp.fastGet(`${root}/${file.path}`, to, { concurrency: 32 }, (err) => {
            signal?.removeEventListener('abort', stop)
            if (err) reject(err)
            else resolve()
          })
        })
      ),
    close: () => {
      broken = null
      client.end()
    }
  }
}
