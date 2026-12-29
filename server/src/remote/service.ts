import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, rmdir, stat, statfs, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Op } from 'sequelize'
import { decrypt, encrypt, MASK } from '../acquisition/secrets.js'
import type { JobQueue } from '../jobs/queue.js'
import { inTurn } from '../jobs/turns.js'
import { classifyFile } from '../library/library-types.js'
import { partialName } from '../library/place.js'
import { LIBRARY_SCAN_JOB } from '../library/scan.js'
import { Job, Library, RemoteFolder, type LibraryType } from '../model/index.js'
import { dataDir } from '../noctiflux/config.js'
import { cloudAddress, finishCloudSignIn, isCloud, openCloud, readServiceKey, type Cloud } from './cloud.js'
import { openSftp } from './sftp.js'
import { bad, type RemoteFile, type RemoteSource } from './types.js'
import { openWebdav } from './webdav.js'

// Books kept on another computer: a cloud drive, a NAS over WebDAV, or any machine over SFTP.
// They are copied into a folder of their own here, which the library then treats like any other,
// so reading, searching and sending work at full speed and when the other computer is off.
// Nothing is ever changed on the other computer.

export const REMOTE_JOB = 'remote.copy'
/** What was copied, kept beside the copies: without them it means nothing. */
const NOTES = '.biblionox-remote.json'
/** Copying stops while there is still this much room on the disk. */
const SPARE = 1024 ** 3

export interface RemoteReport {
  files: number
  bytes: number
  copied: number
  removed: number
  problems: string[]
  moreProblems: number
}

export const remoteJson = (r: RemoteFolder) => ({
  id: r.get('id'),
  libraryId: r.get('libraryId'),
  kind: r.get('kind'),
  url: r.get('url'),
  username: r.get('username') ?? '',
  password: r.get('password') ? MASK : '',
  privateKey: r.get('privateKey') ? MASK : '',
  hostKey: r.get('hostKey') ?? null,
  folder: r.get('folder'),
  removeGone: !!r.get('removeGone'),
  enabled: !!r.get('enabled'),
  checkedAt: r.get('checkedAt') ? new Date(r.get('checkedAt') as Date).toISOString() : null,
  lastError: r.get('lastError') ?? null,
  report: (r.get('report') as RemoteReport | null) ?? null
})

/** The address as it is kept. A name typed into it is taken out; a password there is refused, since addresses are shown. */
function addressOf(kind: 'webdav' | 'sftp', input: unknown): { url: string; username: string | null } {
  const typed = typeof input === 'string' ? input.trim() : ''
  let u: URL
  try {
    const davs = typed.replace(/^dav(s?):\/\//i, 'http$1://')
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(davs) ? davs : `${kind === 'sftp' ? 'sftp' : 'https'}://${typed}`)
    if (!typed || !u.hostname || !(kind === 'sftp' ? u.protocol === 'sftp:' : /^https?:$/.test(u.protocol))) throw new Error('no')
  } catch {
    throw bad(kind === 'sftp' ? 'Give the address as sftp://computer/folder' : 'Give the address of the WebDAV folder')
  }
  const username = decodeURIComponent(u.username) || null
  u.username = u.password = u.hash = u.search = ''
  return { url: u.toString(), username }
}

const secret = async (sealed: unknown) => (sealed ? await decrypt(sealed as string) : '')

async function connect(r: RemoteFolder): Promise<RemoteSource & { hostKey?: string }> {
  const url = r.get('url') as string
  const username = (r.get('username') as string | null) ?? ''
  const kind = r.get('kind')
  if (isCloud(kind))
    return openCloud(kind, url, {
      appId: username,
      secret: await secret(r.get('password')),
      key: await secret(r.get('privateKey')),
      renewed: async (key) => {
        r.set('privateKey', await encrypt(key))
        // One that isn't added yet is saved whole, later.
        if (!r.isNewRecord) await r.save({ fields: ['privateKey'] })
      }
    })
  if (r.get('kind') === 'webdav') return openWebdav(url, username || null, await secret(r.get('password')))
  return openSftp({ url, username, password: await secret(r.get('password')), privateKey: await secret(r.get('privateKey')), hostKey: (r.get('hostKey') as string | null) ?? null })
}

/** Signs in to a cloud with the code it gave. What comes back is sealed, and is handed in when the folder is saved. */
export async function cloudTicket(cloud: Cloud, input: { username?: unknown; password?: unknown; code?: unknown; id?: unknown }): Promise<string> {
  const id = String(input.username ?? '').trim()
  let password = String(input.password ?? '')
  if (password === MASK) {
    const row = typeof input.id === 'string' ? await RemoteFolder.findByPk(input.id).catch(() => null) : null
    password = row && row.get('username') === id ? await secret(row.get('password')) : ''
  }
  const key = await finishCloudSignIn(cloud, { id, secret: password }, String(input.code ?? ''))
  return encrypt(JSON.stringify({ cloud, id, key }))
}

/** The sign-in of a cloud folder: Google's key file, or what a ticket holds. */
async function setCloudLogin(r: RemoteFolder, kind: Cloud, input: Record<string, unknown>, appBefore: unknown) {
  if (kind === 'gdrive') {
    const given = input.privateKey
    if (typeof given === 'string' && given !== MASK) {
      const key = readServiceKey(given)
      r.set('privateKey', await encrypt(JSON.stringify({ type: 'service_account', ...key })))
      r.set('username', key.client_email.slice(0, 200))
    }
    if (!r.get('privateKey')) throw bad('Paste the whole key file of the Google service account')
    return
  }
  if (typeof input.password === 'string' && input.password !== MASK) r.set('password', input.password ? await encrypt(input.password) : null)
  if (typeof input.ticket === 'string' && input.ticket) {
    const ticket = JSON.parse(await decrypt(input.ticket).catch(() => '{}')) as { cloud?: string; id?: string; key?: string }
    if (ticket.cloud !== kind || ticket.id !== r.get('username') || !ticket.key) throw bad('Sign in to it again')
    r.set('privateKey', await encrypt(ticket.key))
  } else if (!r.get('privateKey') || appBefore !== r.get('username')) throw bad('Sign in to it again')
}

const within = (file: string, folder: string) => file === folder || file.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep)

/** Adds a folder or changes one, after a look at it. */
export async function saveRemote(input: Record<string, unknown>, row?: RemoteFolder): Promise<RemoteFolder> {
  const asked = row ? row.get('kind') : input.kind
  const kind = isCloud(asked) ? asked : asked === 'sftp' ? 'sftp' : 'webdav'
  const r = row ?? RemoteFolder.build({ kind })
  const before = row ? (row.get('url') as string) : null
  const text = (v: unknown) => (typeof v === 'string' ? v : undefined)
  const appBefore = row?.get('username')
  let named = false
  if (!row || input.url !== undefined) {
    const { url, username } = isCloud(kind) ? { url: cloudAddress(kind, input.url), username: null } : addressOf(kind, input.url)
    r.set('url', url)
    named = !!username
    if (username) r.set('username', username)
  }
  const name = kind === 'gdrive' ? undefined : text(input.username)?.trim().slice(0, 200)
  if (name || (name === '' && !named)) r.set('username', name || null)
  if (isCloud(kind)) await setCloudLogin(r, kind, input, appBefore)
  const moved = !isCloud(kind) && before !== null && new URL(before).host !== new URL(r.get('url') as string).host
  for (const field of isCloud(kind) ? [] : (['password', 'privateKey'] as const)) {
    const given = text(input[field])
    if (given === undefined || given === MASK) {
      // A password must not follow to another server, which could be anyone's.
      if (moved && r.get(field)) throw bad('Give the password again for the new address')
      continue
    }
    r.set(field, given ? await encrypt(field === 'privateKey' ? `${given.trim()}\n` : given) : null)
    r.set('hostKey', null)
  }
  if (moved) r.set('hostKey', null)
  if (kind === 'sftp' && !r.get('username')) throw bad('Give the username for the other computer')
  if (input.removeGone !== undefined) r.set('removeGone', input.removeGone === true)
  if (input.enabled !== undefined) r.set('enabled', input.enabled !== false)

  if (!row) {
    const library = typeof input.libraryId === 'string' ? await Library.findByPk(input.libraryId).catch(() => null) : null
    if (!library || library.get('type') === 'physical') throw bad('Choose the library the books belong to')
    r.set('libraryId', library.get('id'))
    const given = text(input.folder)?.trim()
    if (given && !path.isAbsolute(given)) throw bad('Give the full path of the folder for the copies')
    const folder = path.resolve(given || path.join(dataDir(), 'remote', r.get('id') as string))
    // Copies must not land among files the library or another source already keeps.
    const taken = [...(await Library.findAll({ attributes: ['folders'] })).flatMap((l) => ((l.get('folders') as string[] | null) ?? []).map((f) => path.resolve(f))), ...(await RemoteFolder.findAll({ attributes: ['folder'] })).map((x) => x.get('folder') as string)]
    if (taken.some((t) => within(folder, t) || within(t, folder))) throw bad('Choose a folder for the copies that no library uses yet')
    if (await holdsOther(folder)) throw bad('There are files in that folder already. Choose an empty one for the copies.')
    r.set('folder', folder)
  }

  if (r.get('enabled') !== false) {
    const source = await connect(r)
    try {
      if (source.hostKey) r.set('hostKey', source.hostKey)
      await firstLook(source)
    } finally {
      source.close()
    }
  }
  if (!row) {
    try {
      await mkdir(r.get('folder') as string, { recursive: true })
    } catch (err) {
      throw bad(`The folder for the copies can't be made: ${(err as Error).message}`)
    }
  }
  await r.save()
  if (!row) {
    const library = (await Library.findByPk(r.get('libraryId') as string))!
    const folders = ((library.get('folders') as string[] | null) ?? []).slice()
    // Last, since new books that come from elsewhere go in a library's first folder.
    library.set('folders', [...folders, r.get('folder') as string])
    await library.save()
  }
  return r
}

/** Whether a folder has anything in it that isn't copies made before. */
const holdsOther = async (folder: string) => !existsSync(path.join(folder, NOTES)) && (await readdir(folder).catch(() => [])).length > 0

/** Lists for a few seconds: long enough to know the folder is there and may be read. */
async function firstLook(source: RemoteSource) {
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(new Error('enough')), 5000)
  try {
    await source.list(stop.signal)
  } catch (err) {
    // Out of time means it was answering: a big folder, not a wrong one.
    if (!stop.signal.aborted) throw err
  } finally {
    clearTimeout(timer)
  }
}

/** Forgets a folder. Its copies stay where they are, and stay in the library. */
export async function removeRemote(r: RemoteFolder) {
  await r.destroy()
}

type Notes = Record<string, { size: number; stamp: string }>

async function readNotes(folder: string): Promise<Notes> {
  try {
    const read = JSON.parse(await readFile(path.join(folder, NOTES), 'utf8')) as { files?: Notes }
    return Object.assign(Object.create(null) as Notes, read.files)
  } catch {
    return Object.create(null) as Notes
  }
}

async function writeNotes(folder: string, files: Notes) {
  const to = path.join(folder, NOTES)
  await writeFile(`${to}.part`, JSON.stringify({ files }))
  await rename(`${to}.part`, to)
}

/** Takes away folders left empty, up to the top one. */
async function tidy(dir: string, top: string) {
  while (within(dir, top) && dir !== top) {
    if (!(await rmdir(dir).then(() => true, () => false))) return
    dir = path.dirname(dir)
  }
}

/** Brings the copies in line with the other computer. */
export async function copyRemote(id: string, options: { signal?: AbortSignal; onProgress?: (fraction: number) => Promise<void>; source?: RemoteSource } = {}): Promise<RemoteReport | null> {
  const r = await RemoteFolder.findByPk(id)
  if (!r) return null
  const { signal } = options
  const library = await Library.findByPk(r.get('libraryId') as string)
  const report: RemoteReport = { files: 0, bytes: 0, copied: 0, removed: 0, problems: [], moreProblems: 0 }
  const problem = (text: string) => (report.problems.length < 20 ? void report.problems.push(text) : void report.moreProblems++)
  let source: RemoteSource | null = null
  try {
    if (!library) throw bad('Choose the library the books belong to')
    const top = r.get('folder') as string
    await mkdir(top, { recursive: true })
    source = options.source ?? (await connect(r))
    const type = library.get('type') as LibraryType
    const wanted = new Map<string, RemoteFile>()
    for (const f of await source.list(signal)) {
      const to = path.resolve(top, ...f.path.split('/'))
      if (!within(to, top) || classifyFile(type, to).kind === 'ignored') continue
      wanted.set(f.path, f)
    }
    report.files = wanted.size
    for (const f of wanted.values()) report.bytes += f.size

    const notes = await readNotes(top)
    // A copy that was changed, renamed or taken away here stays that way: only a file that is new
    // on the other computer, or was changed there, is fetched.
    const due = [...wanted.values()].filter((f) => notes[f.path]?.stamp !== f.stamp || notes[f.path].size !== f.size)
    const total = due.reduce((n, f) => n + f.size, 0) || 1
    let done = 0
    let saved = Date.now()
    for (const f of due) {
      if (signal?.aborted) break
      const to = path.resolve(top, ...f.path.split('/'))
      const part = partialName(to)
      try {
        const room = await statfs(top).then((s) => s.bavail * s.bsize, () => Infinity)
        if (room - f.size < SPARE) throw bad('There is too little room left on the disk for the copies')
        await mkdir(path.dirname(to), { recursive: true })
        await rm(part, { force: true })
        await source.fetch(f, part, signal)
        const got = (await stat(part)).size
        if (f.size && got !== f.size) throw new Error(`Only ${got} of ${f.size} bytes arrived`)
        if (f.mtime) await utimes(part, f.mtime, f.mtime).catch(() => undefined)
        await rename(part, to)
        notes[f.path] = { size: f.size, stamp: f.stamp }
        report.copied++
      } catch (err) {
        await rm(part, { force: true }).catch(() => undefined)
        if (signal?.aborted) break
        problem(`${f.path}: ${(err as Error).message}`)
        if ((err as Error).name === 'BadInput' || /connection was closed|not connected|ECONNRE/i.test((err as Error).message)) throw err
      }
      done += f.size
      // Kept as it goes, so a copy that is cut short doesn't start over.
      if (Date.now() - saved > 15_000) {
        await writeNotes(top, notes)
        await options.onProgress?.(done / total)
        saved = Date.now()
      }
    }

    if (r.get('removeGone') && !signal?.aborted) {
      const known = Object.keys(notes)
      const gone = known.filter((p) => !wanted.has(p))
      // Most of it gone at once is a drive that isn't there, not a clear-out.
      if (gone.length && gone.length * 2 > known.length && known.length > 3) problem('More than half of the files are gone from the other computer, so nothing was removed here')
      else
        for (const p of gone) {
          const at = path.resolve(top, ...p.split('/'))
          await rm(at, { force: true })
          await tidy(path.dirname(at), top)
          delete notes[p]
          report.removed++
        }
    }
    await writeNotes(top, notes)
    await r.update({ checkedAt: new Date(), lastError: null, report })
    return report
  } catch (err) {
    if (!signal?.aborted) await r.update({ checkedAt: new Date(), lastError: (err as Error).message.slice(0, 2000), report })
    throw err
  } finally {
    source?.close()
  }
}

export const REMOTE_EVERY = 60 * 60_000

export function defineRemoteJobs(queue: JobQueue) {
  queue.every(REMOTE_JOB, REMOTE_EVERY)
  queue.define<{ remoteId?: string }, { copied?: number; errors?: number }>(REMOTE_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'copy',
        async run(ctx) {
          const one = ctx.payload.remoteId
          const rows = one ? [one] : (await RemoteFolder.findAll({ where: { enabled: true }, attributes: ['id'], order: [['checkedAt', 'ASC']] })).map((r) => r.get('id') as string)
          Object.assign(ctx.state, { copied: 0, errors: 0 })
          for (const [i, id] of rows.entries()) {
            if (ctx.signal.aborted) break
            let report: RemoteReport | null = null
            try {
              // The button and the hourly run never copy the same folder side by side.
              report = await inTurn('remote.copy', () => copyRemote(id, { signal: ctx.signal, onProgress: (f) => ctx.progress((i + f) / rows.length) }))
            } catch (err) {
              // What went wrong is kept on the folder, where an admin sees it.
              ctx.state.errors!++
              if (one) throw err
            }
            const row = await RemoteFolder.findByPk(id)
            const copied = ((row?.get('report') as RemoteReport | null)?.copied ?? 0) + (report?.removed ?? 0)
            ctx.state.copied! += report?.copied ?? 0
            if (row && copied) await scanSoon(queue, row.get('libraryId') as string)
          }
        }
      }
    ]
  })
}

async function scanSoon(queue: JobQueue, libraryId: string) {
  const waiting = await Job.findAll({ attributes: ['payload'], where: { type: LIBRARY_SCAN_JOB, status: { [Op.in]: ['queued'] } } })
  if (!waiting.some((j) => (j.get('payload') as { libraryId?: string }).libraryId === libraryId)) await queue.enqueue(LIBRARY_SCAN_JOB, { libraryId })
}
