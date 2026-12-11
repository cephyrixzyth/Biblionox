import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { zipSync } from 'fflate'
import sqlite3 from 'sqlite3'

export interface Flashcard {
  word: string
  /** Plain text; line breaks become <br>. */
  definition: string
  context: string
  book: string
  language: string
  tags: string[]
}

const SCHEMA = `
CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null, scm integer not null, ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null, models text not null, decks text not null, dconf text not null, tags text not null);
CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null, mod integer not null, usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null, flags integer not null, data text not null);
CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null, ord integer not null, mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null, ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null);
CREATE TABLE revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null, ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null, type integer not null);
CREATE TABLE graves (usn integer not null, oid integer not null, type integer not null);
CREATE INDEX ix_notes_usn on notes (usn);
CREATE INDEX ix_cards_usn on cards (usn);
CREATE INDEX ix_revlog_usn on revlog (usn);
CREATE INDEX ix_cards_nid on cards (nid);
CREATE INDEX ix_cards_sched on cards (did, queue, due);
CREATE INDEX ix_revlog_cid on revlog (cid);
CREATE INDEX ix_notes_csum on notes (csum);
`

const FIELDS = ['Word', 'Definition', 'Context', 'Book', 'Language']

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const stripTags = (s: string) => s.replace(/<[^>]+>/g, '')

/** Anki's note checksum: the first 8 hex digits of the SHA-1 of the first field without markup. */
export const fieldChecksum = (field: string) => parseInt(createHash('sha1').update(stripTags(field)).digest('hex').slice(0, 8), 16)

/** Stable per word and language, so importing the deck again updates notes instead of adding copies. */
const guidOf = (c: Flashcard) => createHash('sha1').update(`biblionox:${c.language}:${c.word.toLowerCase()}`).digest('base64').slice(0, 10)

function run(db: sqlite3.Database, sql: string, params: unknown[] = []) {
  return new Promise<void>((resolve, reject) => db.run(sql, params, (err) => (err ? reject(err) : resolve())))
}

/**
 * An Anki deck package (.apkg): a collection database with one note type (word on the front,
 * definition and the sentence it came from on the back) and one card per word.
 */
export async function buildApkg(cards: Flashcard[], deckName: string): Promise<Buffer> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bnx-anki-'))
  const file = path.join(dir, 'collection.anki2')
  const db = new sqlite3.Database(file)
  try {
    await new Promise<void>((resolve, reject) => db.exec(SCHEMA, (err) => (err ? reject(err) : resolve())))
    const now = Date.now()
    const sec = Math.floor(now / 1000)
    // Ids are millisecond times in Anki; a random part keeps two exports from clashing.
    const modelId = 1_700_000_000_000 + (randomBytes(4).readUInt32BE(0) % 100_000_000)
    const deckId = modelId + 1
    const model = {
      id: modelId,
      name: 'Biblionox vocabulary',
      type: 0,
      mod: sec,
      usn: -1,
      sortf: 0,
      did: deckId,
      tmpls: [
        {
          name: 'Word',
          ord: 0,
          qfmt: '<div class="word">{{Word}}</div>',
          afmt: '{{FrontSide}}<hr id="answer"><div class="definition">{{Definition}}</div>{{#Context}}<p class="context">{{Context}}</p>{{/Context}}{{#Book}}<p class="book">{{Book}}</p>{{/Book}}',
          did: null,
          bqfmt: '',
          bafmt: ''
        }
      ],
      flds: FIELDS.map((name, ord) => ({ name, ord, sticky: false, rtl: false, font: 'Arial', size: 20, media: [] })),
      css: '.card { font-family: serif; font-size: 20px; text-align: center; color: black; background-color: white; }\n.word { font-size: 32px; }\n.context { font-style: italic; color: #555; }\n.book { font-size: 14px; color: #777; }',
      latexPre: '\\documentclass[12pt]{article}\n\\special{papersize=3in,5in}\n\\usepackage[utf8]{inputenc}\n\\usepackage{amssymb,amsmath}\n\\pagestyle{empty}\n\\setlength{\\parindent}{0in}\n\\begin{document}\n',
      latexPost: '\\end{document}',
      tags: [],
      vers: [],
      req: [[0, 'all', [0]]]
    }
    const deck = (id: number, name: string) => ({
      id,
      name,
      mod: sec,
      usn: -1,
      lrnToday: [0, 0],
      revToday: [0, 0],
      newToday: [0, 0],
      timeToday: [0, 0],
      collapsed: false,
      desc: '',
      dyn: 0,
      conf: 1,
      extendNew: 10,
      extendRev: 50
    })
    const dconf = {
      1: {
        id: 1,
        name: 'Default',
        mod: 0,
        usn: 0,
        maxTaken: 60,
        autoplay: true,
        timer: 0,
        replayq: true,
        dyn: false,
        new: { bury: true, delays: [1, 10], initialFactor: 2500, ints: [1, 4, 7], order: 1, perDay: 20, separate: true },
        lapse: { delays: [10], leechAction: 0, leechFails: 8, minInt: 1, mult: 0 },
        rev: { bury: true, ease4: 1.3, fuzz: 0.05, ivlFct: 1, maxIvl: 36500, minSpace: 1, perDay: 100 }
      }
    }
    const conf = { nextPos: cards.length + 1, estTimes: true, activeDecks: [1], sortType: 'noteFld', timeLim: 0, sortBackwards: false, addToCur: true, curDeck: 1, newBury: true, newSpread: 0, dueCounts: true, curModel: String(modelId), collapseTime: 1200 }
    await run(db, 'INSERT INTO col VALUES (1, ?, ?, ?, 11, 0, 0, 0, ?, ?, ?, ?, ?)', [
      sec,
      now,
      now,
      JSON.stringify(conf),
      JSON.stringify({ [modelId]: model }),
      JSON.stringify({ 1: deck(1, 'Default'), [deckId]: deck(deckId, deckName) }),
      JSON.stringify(dconf),
      '{}'
    ])
    await run(db, 'BEGIN')
    for (const [i, c] of cards.entries()) {
      const id = now + i
      const fields = [esc(c.word), esc(c.definition).replace(/\n/g, '<br>'), esc(c.context), esc(c.book), esc(c.language)]
      const tags = c.tags.map((t) => t.replace(/\s+/g, '_')).join(' ')
      await run(db, 'INSERT INTO notes VALUES (?, ?, ?, ?, -1, ?, ?, ?, ?, 0, \'\')', [id, guidOf(c), modelId, sec, tags ? ` ${tags} ` : '', fields.join('\x1f'), stripTags(fields[0]), fieldChecksum(fields[0])])
      await run(db, "INSERT INTO cards VALUES (?, ?, ?, 0, ?, -1, 0, 0, ?, 0, 0, 0, 0, 0, 0, 0, 0, '')", [id, id, deckId, sec, i + 1])
    }
    await run(db, 'COMMIT')
    await new Promise<void>((resolve, reject) => db.close((err) => (err ? reject(err) : resolve())))
    return Buffer.from(zipSync({ 'collection.anki2': readFileSync(file), media: new TextEncoder().encode('{}') }))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Tab-separated text with Anki's header lines, which Anki and most flashcard apps import. */
export function buildTsv(cards: Flashcard[]): string {
  const clean = (s: string) => s.replace(/[\t\r\n]+/g, ' ').trim()
  const lines = ['#separator:tab', '#html:true', `#columns:${FIELDS.join('\t')}\tTags`, '#tags column:6']
  for (const c of cards) lines.push([esc(c.word), esc(c.definition).replace(/\n/g, '<br>'), esc(c.context), esc(c.book), c.language, c.tags.map((t) => t.replace(/\s+/g, '_')).join(' ')].map(clean).join('\t'))
  return lines.join('\n') + '\n'
}

/** Comma-separated, for spreadsheets. */
export function buildCsv(rows: Record<string, string | number | null>[]): string {
  if (!rows.length) return ''
  const cols = Object.keys(rows[0])
  const cell = (v: string | number | null) => {
    const s = v == null ? '' : String(v)
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\r\n') + '\r\n'
}
