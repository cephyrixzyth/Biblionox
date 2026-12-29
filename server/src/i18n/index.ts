import { es } from './es.js'

/**
 * Text the server writes for people: notifications and the Doctor page. It is written in English
 * with say() and put into each reader's language when it is sent, so one event can reach one
 * person in English and another in Spanish. Text without a translation stays English.
 *
 * To add a language, copy es.ts, translate the right-hand side and list it in TABLES.
 */
export interface Phrase {
  say: string
  vars: Record<string, Text | number>
}
/** Text that may still have to be translated. A list is written one per line. */
export type Text = string | Phrase | Text[]

const TABLES: Record<string, Record<string, string>> = { es }

/** English text with {names} for the parts that vary. The text itself is the key translations go by. */
export const say = (text: string, vars: Phrase['vars'] = {}): Phrase => ({ say: text, vars })

/** The text in a language, such as "es" or "es-MX"; English when there is no translation. */
export function inLanguage(text: Text, locale?: string | null): string {
  if (typeof text === 'string') return text
  if (Array.isArray(text)) return text.map((t) => inLanguage(t, locale)).join('\n')
  const table = TABLES[locale?.split('-')[0].toLowerCase() ?? '']
  return (table?.[text.say] ?? text.say).replace(/\{(\w+)\}/g, (whole, name: string) => {
    const v = text.vars[name]
    return v === undefined ? whole : typeof v === 'number' ? String(v) : inLanguage(v, locale)
  })
}

const JOBS: Record<string, string> = {
  'acquire.feed': 'Check for new releases',
  'acquire.follows': 'Check followed authors and series',
  'acquire.import': 'Import a download',
  'acquire.monitor': 'Follow downloads',
  'acquire.requests': 'Check requested books',
  'acquire.search': 'Search for a book',
  'acquire.search-missing': 'Search for missing books',
  'audio.detect-chapters': 'Find chapters',
  'audio.merge': 'Join audio files',
  'audio.probe': 'Read audiobook lengths',
  'audio.silences': 'Find pauses',
  'audio.split': 'Split an audiobook',
  'audio.write-chapters': 'Write chapters',
  'backup.check': 'Check a backup',
  'backup.run': 'Make a backup',
  'comics.check': 'Check followed comics',
  'comics.download': 'Download a chapter',
  'db.stats': 'Daily upkeep',
  'device.hash-files': 'Prepare books for reading apps',
  'device.send': 'Send to an e-reader',
  'discovery.add': 'Add a free book',
  'discovery.refresh': 'Look for deals and free books',
  'inbox.scan': 'Inbox scan',
  'library.scan': 'Library scan',
  'library.scan-all': 'Scan every library',
  'loans.remind': 'Loan reminders',
  'metadata.match-work': 'Match a book',
  'metadata.write-files': 'Write details into files',
  'pdf.ocr': 'Make a PDF searchable',
  'podcasts.download': 'Download an episode',
  'podcasts.refresh': 'Check podcasts',
  'readalong.align': 'Read-along',
  'reading.guide': 'Story so far',
  'reading.narrate': 'Make an audiobook',
  'search.index': 'Search index',
  'articles.save': 'Save a web article',
  'serials.check': 'Check web serials',
  'stores.download': 'Download a purchase',
  'stores.sync': 'Check store accounts',
  'trackers.sync': 'Tracker sync'
}
/** A background job by a name people know, or its type when it has none. */
export const jobName = (type: string): Text => (JOBS[type] ? say(JOBS[type]) : type)
/** For the test that every text has a translation. */
export const jobNames = () => Object.values(JOBS)
