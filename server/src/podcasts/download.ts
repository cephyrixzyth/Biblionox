import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { freeName } from '../acquisition/import.js'
import { safeSegment } from '../housekeeping/template.js'
import { APP_NAME } from '../meta.js'
import { Podcast, PodcastEpisode } from '../model/index.js'
import { signOf } from './login.js'
import { podcastLibrary } from './shows.js'
import { guardedFetch } from '../net/guard.js'

/** Largest episode file accepted, in bytes. Video episodes of long shows can be several GB. */
export const MAX_EPISODE_BYTES = 8 * 1024 * 1024 * 1024
/** A download that sends nothing for this long is given up. */
const STALL_MS = 120_000

const AUDIO_EXT: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/webm': 'webm',
  'video/mp4': 'mp4',
  'video/x-m4v': 'm4v',
  'video/webm': 'webm'
}
const KNOWN_EXT = new Set(Object.values(AUDIO_EXT).concat(['m4b', 'oga', 'mka']))

/** The file extension for an episode: from its address, else its stated type, else mp3. */
export function episodeExtension(url: string, type?: string | null): string {
  let fromUrl = ''
  try {
    fromUrl = path.extname(new URL(url).pathname).slice(1).toLowerCase()
  } catch {
    /* not a URL */
  }
  if (KNOWN_EXT.has(fromUrl)) return fromUrl
  return AUDIO_EXT[(type ?? '').split(';')[0].trim().toLowerCase()] ?? 'mp3'
}

/** "2026-12-10 - Episode title.mp3", in the show's own folder. */
export function episodeFileName(input: { title: string; publishedAt: Date | null; season?: number | null; episode?: number | null }, ext: string): string {
  const date = input.publishedAt ? input.publishedAt.toISOString().slice(0, 10) : null
  const title = safeSegment(input.title).slice(0, 120) || 'Episode'
  return `${date ? `${date} - ` : ''}${title}.${ext}`
}

/** Mime type for serving a downloaded episode. */
export function episodeMime(file: string): string {
  const ext = path.extname(file).slice(1).toLowerCase()
  const found = Object.entries(AUDIO_EXT).find(([, e]) => e === ext)
  if (ext === 'm4b') return 'audio/mp4'
  return found?.[0] ?? 'application/octet-stream'
}

/** Downloads one episode into its show's folder in a podcasts library. */
export async function downloadEpisode(episodeId: string, signal?: AbortSignal): Promise<string> {
  const episode = await PodcastEpisode.findByPk(episodeId)
  if (!episode) throw new Error('The episode was removed')
  const podcast = await Podcast.findByPk(episode.get('podcastId') as string)
  if (!podcast) throw new Error('The show was removed')
  const existing = episode.get('filePath') as string | null
  if (episode.get('status') === 'downloaded' && existing && existsSync(existing)) return existing
  const url = episode.get('enclosureUrl') as string | null
  if (!url) throw new Error('The feed gives no audio file for this episode')

  let folder = podcast.get('folder') as string | null
  if (!folder) {
    const library = await podcastLibrary(podcast.get('libraryId') as string | null)
    const root = library ? ((library.get('folders') as string[]) ?? [])[0] : null
    if (!library || !root) throw new Error('No podcasts library with a folder to put episodes in. Add one in Admin, or pick a library for this show.')
    folder = path.join(root, safeSegment(podcast.get('title') as string) || 'Podcast')
    podcast.set({ folder, libraryId: library.get('id') })
    await podcast.save()
  }
  mkdirSync(folder, { recursive: true })

  episode.set({ status: 'downloading', error: null })
  await episode.save()

  const target = freeName(
    folder,
    episodeFileName(
      { title: episode.get('title') as string, publishedAt: episode.get('publishedAt') as Date | null, season: episode.get('season') as number | null, episode: episode.get('episode') as number | null },
      episodeExtension(url, episode.get('enclosureType') as string | null)
    )
  )
  const partial = `${target}.part`
  // A stall timer, reset on every chunk, so a slow but steady download isn't cut off.
  const stall = new AbortController()
  let timer = setTimeout(() => stall.abort(), STALL_MS)
  const signals = signal ? AbortSignal.any([signal, stall.signal]) : stall.signal
  try {
    const res = await guardedFetch(url, { headers: { 'User-Agent': `${APP_NAME} podcast fetcher` }, signal: signals }, { headersFor: await signOf(podcast) })
    if (!res.ok || !res.body) throw new Error(`The episode server answered ${res.status}`)
    const length = Number(res.headers.get('content-length'))
    if (length > MAX_EPISODE_BYTES) throw new Error('The episode file is larger than 8 GB')
    let received = 0
    const body = Readable.fromWeb(res.body as never)
    body.on('data', (chunk: Buffer) => {
      received += chunk.length
      clearTimeout(timer)
      timer = setTimeout(() => stall.abort(), STALL_MS)
      if (received > MAX_EPISODE_BYTES) body.destroy(new Error('The episode file is larger than 8 GB'))
    })
    await pipeline(body, createWriteStream(partial))
    if (!received) throw new Error('The episode file was empty')
    renameSync(partial, target)
  } catch (err) {
    rmSync(partial, { force: true })
    if (stall.signal.aborted && !signal?.aborted) throw new Error('The episode download stalled', { cause: err })
    throw err
  } finally {
    clearTimeout(timer)
  }
  episode.set({ status: 'downloaded', filePath: target, fileSize: statSync(target).size, downloadedAt: new Date(), error: null })
  await episode.save()
  return target
}
