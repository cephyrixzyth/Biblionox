import { Readability } from '@mozilla/readability'
import { parseHTML } from 'linkedom'
import { cleanHtml, blocksOf, plainText } from '../documents/markup.js'

/** The part of a web page worth reading, as plain data so that a helper thread can hand it back. */
export interface Extracted {
  title: string
  author?: string
  site?: string
  language?: string
  /** YYYY-MM-DD */
  date?: string
  summary?: string
  /** The page's own address for itself, when it gives one on the same site. */
  canonical?: string
  /** The article as HTML; its pictures are named "bnx-picture-1" and so on. */
  html: string
  pictures: { name: string; url: string }[]
  cover?: string
  /** Characters of text found. */
  length: number
}

const MOST_PICTURES = 150

function web(address: string | null | undefined, base: string): string | undefined {
  if (!address?.trim()) return undefined
  try {
    const u = new URL(address.trim(), base)
    return /^https?:$/.test(u.protocol) ? u.toString() : undefined
  } catch {
    return undefined
  }
}

const short = (s: string | null | undefined, most: number) => s?.replace(/\s+/g, ' ').trim().slice(0, most).trim() || undefined

/** The largest picture a srcset offers. */
function largest(srcset: string | null): string | undefined {
  const all = [...(srcset ?? '').matchAll(/(\S+)(?:\s+([\d.]+)[wx])?\s*(?:,\s+|$)/g)].map((m) => ({ url: m[1].replace(/,$/, ''), size: Number(m[2] ?? 1) }))
  return all.sort((a, b) => b.size - a.size)[0]?.url
}

/** For offload(): finds the article in a web page, without the menus, adverts and comments around it. */
export function extractArticle(source: string, address: string): Extracted {
  const { document } = parseHTML(/<html[\s>]/i.test(source) ? source : `<!DOCTYPE html><html><body>${source}</body></html>`)
  const base = web(document.querySelector('base')?.getAttribute('href'), address) ?? address
  const meta = (...names: string[]) => {
    for (const n of names) {
      const value = document.querySelector(`meta[property="${n}"], meta[name="${n}"], meta[itemprop="${n}"]`)?.getAttribute('content')?.trim()
      if (value) return value
    }
    return undefined
  }
  const language = short(document.documentElement?.getAttribute('lang') ?? meta('og:locale')?.replace('_', '-'), 35)
  const date = /^\d{4}-\d{2}-\d{2}/.exec(meta('article:published_time', 'datePublished', 'date', 'dc.date', 'parsely-pub-date') ?? document.querySelector('time[datetime]')?.getAttribute('datetime') ?? '')?.[0]
  const canonical = web(document.querySelector('link[rel="canonical"]')?.getAttribute('href'), base)
  const cover = web(meta('og:image:secure_url', 'og:image', 'twitter:image'), base)
  const writer = meta('author', 'article:author', 'parsely-author')
  // Links and pictures are made whole first, as the reader has no address to complete them from.
  for (const a of document.querySelectorAll('a[href]')) {
    const to = a.getAttribute('href')!
    const whole = to.startsWith('#') ? undefined : web(to, base)
    if (whole) a.setAttribute('href', whole)
    else if (!/^mailto:/i.test(to)) a.removeAttribute('href')
  }
  for (const img of document.querySelectorAll('img')) {
    const picks = [largest(img.getAttribute('data-srcset')), img.getAttribute('data-src'), img.getAttribute('data-original'), img.getAttribute('data-lazy-src'), largest(img.getAttribute('srcset')), img.getAttribute('src')]
    const url = picks.map((p) => web(p, base)).find(Boolean)
    if (url) img.setAttribute('src', url)
    else img.remove()
    img.removeAttribute('srcset')
  }
  const found = new Readability(document as never, { charThreshold: 200 }).parse()
  if (!found?.content) return { title: '', html: '', pictures: [], length: 0 }

  const pictures: Extracted['pictures'] = []
  const inside = parseHTML(`<!DOCTYPE html><html><body>${found.content}</body></html>`).document
  for (const img of inside.querySelectorAll('img')) {
    const url = web(img.getAttribute('src'), base)
    if (!url || pictures.length >= MOST_PICTURES) {
      img.remove()
      continue
    }
    const known = pictures.find((p) => p.url === url)
    const name = known?.name ?? `bnx-picture-${pictures.length + 1}`
    if (!known) pictures.push({ name, url })
    img.setAttribute('src', name)
  }
  const site = short(found.siteName ?? meta('og:site_name'), 200)
  let title = short(found.title, 300) ?? ''
  // "The Last Lamp | Harbour Post"
  if (site && title.toLowerCase().endsWith(site.toLowerCase())) title = title.slice(0, -site.length).replace(/\s*[|\-–—:·»]\s*$/, '').trim() || title
  const author = short((writer && !/^https?:/i.test(writer) ? writer : found.byline)?.replace(/^\s*(?:by|por|von|par|di)\s+/i, ''), 200)
  return {
    title,
    author: author && author.length <= 100 ? author : undefined,
    site,
    language,
    date,
    summary: short(found.excerpt, 1000),
    canonical: canonical && new URL(canonical).host === new URL(address).host ? canonical : undefined,
    html: inside.body.innerHTML,
    pictures,
    cover,
    length: found.length ?? 0
  }
}

/** Lines that only lead to the chapter before or after, or ask for a share or a comment. */
const LEADS_AWAY = /^[\s|«»<>←→‹›·•-]*(?:(?:previous|prev|next|last|first|anterior|siguiente|table of contents|contents|index|toc|share this|like this|leave a comment|subscribe|vote)(?:\s+(?:chapter|part|episode|page|post|cap[ií]tulo))?[\s|«»<>←→‹›·•:.-]*)+$/i

/** Cleaned blocks of a chapter, without the links to its neighbours. */
export const chapterBlocks = (html: string, images: ReadonlySet<string>) => blocksOf(cleanHtml(html, images)).filter((b) => b.includes('<img') || !LEADS_AWAY.test(plainText(b)))
