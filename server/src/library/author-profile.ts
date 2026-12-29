import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Op } from 'sequelize'
import { AuthorProfile, Contributor, Work, WorkContributor } from '../model/index.js'
import { guardedFetch } from '../net/guard.js'
import { USER_AGENT } from '../plugins/builtin/meta-util.js'
import { cacheDir } from '../sync/kepub.js'
import { imageKind } from './covers.js'
import { personKey, titleKey } from './names.js'

export interface Award {
  en: string | null
  es: string | null
  year: number | null
}

export interface AuthorProfileJson {
  life: string | null
  born: string | null
  died: string | null
  awards: Award[]
  picture: boolean
  source: string
}

const BOOKS = 'https://openlibrary.org'
const FACTS = 'https://www.wikidata.org/w/api.php'
/** People of the same name whose books are compared with the ones here. */
const NAMESAKES = 4
const MAX_LIFE = 5000
const MAX_AWARDS = 50
const MAX_PICTURE = 5 * 1024 * 1024
const WRITERS = ['author', 'writer']

type Fetch = typeof fetch

async function ask<T>(url: string, fetcher?: Fetch): Promise<T | null> {
  const res = await guardedFetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) }, { fetch: fetcher })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`)
  return (await res.json()) as T
}

/** A life story as plain text: without its links, marks and list of sources. */
export function plainLife(bio: unknown): string | null {
  const raw = typeof bio === 'string' ? bio : typeof (bio as { value?: unknown } | null)?.value === 'string' ? (bio as { value: string }).value : ''
  const text = raw
    .replace(/\r\n?/g, '\n')
    .split(/\n-{4,}/)[0]
    .replace(/\(?\[Source\](\[\d+\]|\([^)]*\))\)?/gi, '')
    .replace(/^\s*\[\d+\]:.*$/gm, '')
    .replace(/\[([^\]]+)\](\([^)]*\)|\[\d+\])/g, '$1')
    .replace(/\*\*?|__/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return text.slice(0, MAX_LIFE) || null
}

async function awardsOf(entity: string, fetcher?: Fetch): Promise<Award[]> {
  interface Claim {
    mainsnak?: { datavalue?: { value?: { id?: string } } }
    qualifiers?: { P585?: { datavalue?: { value?: { time?: string } } }[] }
  }
  const said = await ask<{ claims?: { P166?: Claim[] } }>(`${FACTS}?${new URLSearchParams({ action: 'wbgetclaims', format: 'json', property: 'P166', entity })}`, fetcher)
  const given = (said?.claims?.P166 ?? [])
    .map((c) => ({ id: c.mainsnak?.datavalue?.value?.id ?? '', year: Number(/^\+?(\d{4})/.exec(c.qualifiers?.P585?.[0]?.datavalue?.value?.time ?? '')?.[1]) || null }))
    .filter((c) => /^Q\d+$/.test(c.id))
    .slice(0, MAX_AWARDS)
  if (!given.length) return []
  const ids = [...new Set(given.map((g) => g.id))].join('|')
  const named = await ask<{ entities?: Record<string, { labels?: Record<string, { value?: string }> }> }>(`${FACTS}?${new URLSearchParams({ action: 'wbgetentities', format: 'json', props: 'labels', languages: 'en|es', ids })}`, fetcher)
  return given
    .map(({ id, year }) => ({ en: named?.entities?.[id]?.labels?.en?.value ?? null, es: named?.entities?.[id]?.labels?.es?.value ?? null, year }))
    .filter((a) => a.en || a.es)
    .sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999))
}

const profileJson = (p: AuthorProfile | null): AuthorProfileJson | null =>
  p?.get('source')
    ? {
        life: p.get('life') as string | null,
        born: p.get('born') as string | null,
        died: p.get('died') as string | null,
        awards: p.get('awards') as Award[],
        picture: !!p.get('pictureUrl'),
        source: p.get('source') as string
      }
    : null

export const authorProfile = async (contributorId: string) => profileJson(await AuthorProfile.findByPk(contributorId))

const EMPTY = { source: null, life: null, born: null, died: null, awards: [], pictureUrl: null }

async function keep(contributorId: string, values: object): Promise<AuthorProfile> {
  await forgetPicture(contributorId)
  const [row, made] = await AuthorProfile.findOrCreate({ where: { contributorId }, defaults: { contributorId, ...EMPTY, ...values } })
  return made ? row : row.update({ ...EMPTY, ...values })
}

/**
 * Finds out who an author is. Many people share a name, so it has to be someone of that name who
 * wrote a book that is here. Their name is all that is sent.
 */
export async function lookUpAuthor(contributorId: string, fetcher?: Fetch): Promise<AuthorProfileJson | null> {
  const author = await Contributor.findByPk(contributorId)
  if (!author) return null
  const name = author.get('name') as string
  const credits = await WorkContributor.findAll({ attributes: ['workId'], where: { contributorId, role: { [Op.in]: WRITERS } }, limit: 500 })
  const works = await Work.findAll({ attributes: ['title'], where: { id: { [Op.in]: credits.map((c) => c.get('workId') as string) } } })
  const here = new Set(works.map((w) => titleKey(w.get('title') as string)).filter(Boolean))
  const listed = await ask<{ docs?: { key?: string; name?: string; alternate_names?: string[] }[] }>(`${BOOKS}/search/authors.json?${new URLSearchParams({ q: name, limit: '20' })}`, fetcher)
  const same = (listed?.docs ?? []).filter((d) => /^OL\d+A$/.test(d.key ?? '') && [d.name, ...(d.alternate_names ?? [])].some((n) => n && personKey(n) === personKey(name)))
  for (const { key } of same.slice(0, NAMESAKES)) {
    const wrote = await ask<{ entries?: { title?: string }[] }>(`${BOOKS}/authors/${key}/works.json?limit=500`, fetcher)
    if (!wrote?.entries?.some((e) => e.title && here.has(titleKey(e.title)))) continue
    const who = await ask<{ bio?: unknown; birth_date?: string; death_date?: string; photos?: number[]; remote_ids?: { wikidata?: string } }>(`${BOOKS}/authors/${key}.json`, fetcher)
    if (!who) continue
    const entity = who.remote_ids?.wikidata
    const photo = who.photos?.find((n) => Number.isInteger(n) && n > 0)
    return profileJson(
      await keep(contributorId, {
        source: `${BOOKS}/authors/${key}`,
        life: plainLife(who.bio),
        born: who.birth_date?.slice(0, 60) || null,
        died: who.death_date?.slice(0, 60) || null,
        awards: entity && /^Q\d+$/.test(entity) ? await awardsOf(entity, fetcher).catch(() => []) : [],
        pictureUrl: photo ? `https://covers.openlibrary.org/a/id/${photo}-L.jpg` : null
      })
    )
  }
  await keep(contributorId, {})
  return null
}

/** Takes a profile off, for one that is about someone else. It isn't looked up again by itself. */
export const forgetAuthor = async (contributorId: string): Promise<void> => void (await keep(contributorId, {}))

/** Everyone who wrote a book here and hasn't been looked up, a few seconds apart so as not to be a burden. */
export async function lookUpAuthors({ fetch: fetcher, pause = 2000, progress, stopped }: { fetch?: Fetch; pause?: number; progress?: (share: number) => Promise<unknown>; stopped?: () => boolean } = {}): Promise<{ looked: number; found: number }> {
  const done = new Set((await AuthorProfile.findAll({ attributes: ['contributorId'] })).map((p) => p.get('contributorId') as string))
  const credits = await WorkContributor.findAll({ attributes: ['contributorId'], where: { role: { [Op.in]: WRITERS } }, group: ['contributorId'] })
  const wanted = credits.map((c) => c.get('contributorId') as string).filter((id) => !done.has(id))
  let looked = 0
  let found = 0
  let failures = 0
  for (const id of wanted) {
    if (stopped?.()) break
    try {
      if (await lookUpAuthor(id, fetcher)) found++
      looked++
      failures = 0
    } catch (err) {
      // One slow answer is passed over; a service that is down ends it, to go on another time.
      if (++failures >= 5) throw err
    }
    await progress?.((looked + failures) / wanted.length)
    if (pause) await new Promise((r) => setTimeout(r, pause))
  }
  return { looked, found }
}

const TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }
const pictureDir = () => path.join(cacheDir(), 'covers', 'authors')

async function forgetPicture(contributorId: string): Promise<void> {
  const names = await readdir(pictureDir()).catch(() => [])
  for (const n of names) if (n.startsWith(`${contributorId}.`)) await rm(path.join(pictureDir(), n), { force: true })
}

/** An author's picture, fetched once and kept in the cache. */
export async function authorPicture(contributorId: string, fetcher?: Fetch): Promise<{ path: string; type: string } | null> {
  const url = (await AuthorProfile.findByPk(contributorId))?.get('pictureUrl') as string | null | undefined
  if (!url) return null
  const kept = (await readdir(pictureDir()).catch(() => [])).find((n) => n.startsWith(`${contributorId}.`))
  if (kept) return { path: path.join(pictureDir(), kept), type: TYPES[kept.split('.')[1] as keyof typeof TYPES] }
  try {
    const res = await guardedFetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(20_000) }, { fetch: fetcher })
    if (!res.ok || Number(res.headers.get('content-length') ?? 0) > MAX_PICTURE) return null
    const bytes = new Uint8Array(await res.arrayBuffer())
    const kind = imageKind(bytes)
    if (!kind || bytes.length > MAX_PICTURE) return null
    await mkdir(pictureDir(), { recursive: true })
    const file = path.join(pictureDir(), `${contributorId}.${kind}`)
    await writeFile(file, bytes)
    return { path: file, type: TYPES[kind] }
  } catch {
    return null
  }
}
