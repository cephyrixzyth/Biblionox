import { spawnSync } from 'node:child_process'
import { photoText, tesseractPath } from './progress.js'

/** What each language is called by the text recognition, for the ones most books are in. */
const NAMES: Record<string, string> = { en: 'eng', es: 'spa', fr: 'fra', de: 'deu', it: 'ita', pt: 'por', nl: 'nld', pl: 'pol', sv: 'swe', da: 'dan', no: 'nor', nb: 'nor', fi: 'fin', cs: 'ces', ru: 'rus', uk: 'ukr', el: 'ell', tr: 'tur', ja: 'jpn', ko: 'kor', zh: 'chi_sim' }

let installed: Set<string> | undefined
function languages(cmd: string): Set<string> {
  installed ??= new Set((spawnSync(cmd, ['--list-langs'], { encoding: 'utf8', timeout: 10_000 }).stdout ?? '').split('\n').map((l) => l.trim()))
  return installed
}

/**
 * The words on a photo of a page as running text: lines are joined, words cut at the end of a line
 * are made whole, and a page number on a line of its own is left out. An empty line starts a new paragraph.
 */
export function quoteFromText(text: string): string {
  return text
    .replace(/\r|\f/g, '')
    .split(/\n\s*\n/)
    .map((block) =>
      block
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !/^\W*\d{1,4}\W*$/.test(l))
        .join('\n')
        .replace(/(\p{L})[-\u00ad\u2010]\n(\p{Ll})/gu, '$1$2')
        .replace(/(\p{L}[-\u2010])\n(?=\p{Lu})/gu, '$1')
        .replace(/\s+/g, ' ')
    )
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 10_000)
}

/** Reads the words on a photo, which is not kept. The book's language is used when the server can read it. */
export async function quoteFromPhoto(photo: Buffer, language?: string | null): Promise<string> {
  const cmd = tesseractPath()
  const name = NAMES[(language ?? '').toLowerCase().split('-')[0]]
  return quoteFromText(await photoText(photo, cmd && name && languages(cmd).has(name) ? name : undefined))
}
