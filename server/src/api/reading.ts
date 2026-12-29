import { existsSync } from 'node:fs'
import { canSeeWork, holdingAllowed, requestAccess, type Access } from '../auth/access.js'
import express, { type Router } from 'express'
import { Op } from 'sequelize'
import { requireUser } from '../auth/index.js'
import { Edition, File, Holding, Job, Narration, ReaderFont, UserPreferences, VocabularyWord, Work, WORD_STATES, type WordState } from '../model/index.js'
import { buildApkg, buildCsv, buildTsv, type Flashcard } from '../reading/anki.js'
import { DictionaryShelf, wiktionary, type DictionaryEntry } from '../reading/dictionary.js'
import { applyPronunciations } from '@biblionox/api-client'
import { pronunciationsFor } from '../library/pronunciations.js'
import { chunkText, epubChapters, type Chapter } from '../reading/epub-text.js'
import { countsFor, enough, hardWords, WORDS_AT_ONCE } from '../reading/hard-words.js'
import { chosenChapters, removeNarrationFiles, startNarration, type Cast } from '../reading/narrate.js'
import { scriptOf } from '../reading/speakers.js'
import { SPEECH_MIME, speechConfig, speechVoices, synthesize } from '../reading/speech.js'
import { aiConfig } from '../reading/ai.js'
import { translate, translateConfig, translateLanguages } from '../reading/translate.js'
import { memberOnly, notGuest, wrap } from './util.js'
import type { V2Services } from './v2.js'
import { UUID } from '../ids.js'

const FONT_MAX = 5 * 1024 * 1024
const FONTS_PER_PERSON = 20
const FONT_MIME: Record<string, string> = { woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf' }

/** A demo server's guest account can look but not keep anything. */
/** The parts of the first-run walkthrough: everyday use, and running the server. */
const TOUR_PARTS = ['user', 'admin'] as const

/**
 * Which walkthrough parts a person has seen. Null when the server owner turned the walkthrough off
 * (WALKTHROUGH=off), so the apps never offer it by themselves; it can still be started by hand.
 */
function tourOf(row: UserPreferences | null): Record<string, number> | null {
  if ((process.env.WALKTHROUGH ?? '').toLowerCase() === 'off') return null
  return (row?.get('tour') as Record<string, number> | null) ?? {}
}

const onlineDictionary = () => /^(on|1|true|yes)$/i.test(process.env.DICTIONARY_ONLINE ?? '')

/** What the font file says it is, from its first bytes. */
export function fontFormat(buf: Buffer): string | null {
  const sig = buf.subarray(0, 4).toString('latin1')
  if (sig === 'wOF2') return 'woff2'
  if (sig === 'wOFF') return 'woff'
  if (sig === 'OTTO') return 'otf'
  if (sig === '\x00\x01\x00\x00' || sig === 'true') return 'ttf'
  return null
}

const cleanText = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const cleanLang = (v: unknown) => (typeof v === 'string' && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(v) ? v : null)

const wordJson = (w: VocabularyWord, titles: Map<string, string>) => ({
  id: w.get('id') as string,
  word: w.get('word') as string,
  language: w.get('language') as string,
  context: w.get('context') as string | null,
  definition: w.get('definition') as string | null,
  note: w.get('note') as string | null,
  workId: w.get('workId') as string | null,
  workTitle: w.get('workId') ? (titles.get(w.get('workId') as string) ?? null) : null,
  locator: w.get('locator') as string | null,
  state: w.get('state') as WordState,
  lookups: w.get('lookups') as number,
  createdAt: w.get('createdAt'),
  updatedAt: w.get('updatedAt')
})

async function titlesOf(words: VocabularyWord[]) {
  const ids = [...new Set(words.map((w) => w.get('workId') as string | null).filter(Boolean))] as string[]
  const works = ids.length ? await Work.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id', 'title'] }) : []
  return new Map(works.map((w) => [w.get('id') as string, w.get('title') as string]))
}

/** The most characters that can have a voice of their own. */
const MAX_CAST = 40

/** Which voice each character was given, as far as it makes sense. */
function castFrom(input: unknown): Cast | null {
  if (!input || typeof input !== 'object') return null
  const raw = input as { people?: unknown; others?: unknown }
  const voice = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 100) : null)
  const people = (Array.isArray(raw.people) ? raw.people : []).slice(0, MAX_CAST).flatMap((p: { name?: unknown; voice?: unknown } | null) => {
    const v = voice(p?.voice)
    return v && typeof p?.name === 'string' && p.name ? [{ name: p.name.slice(0, 200), voice: v }] : []
  })
  const others = voice(raw.others)
  return people.length || others ? { people, others } : null
}

async function narrationJson(row: Narration) {
  const job = row.get('jobId') ? await Job.findByPk(row.get('jobId') as string) : null
  const jobStatus = job?.get('status') as string | undefined
  let state: string
  if (row.get('status') === 'ready') state = 'ready'
  else if (jobStatus && ['queued', 'running', 'paused'].includes(jobStatus)) state = jobStatus
  else state = jobStatus === 'cancelled' ? 'cancelled' : 'failed'
  return {
    id: row.get('id') as string,
    workId: row.get('workId') as string,
    textFileId: row.get('textFileId') as string,
    voice: row.get('voice') as string,
    voices: (row.get('voices') as Cast | null) ?? null,
    speed: row.get('speed') as number,
    state,
    stage: state === 'running' ? (row.get('stage') as string | null) : null,
    progress: state === 'ready' ? 1 : (row.get('progress') as number),
    error: state === 'failed' ? ((job?.get('error') as string | null) ?? (row.get('error') as string | null) ?? 'The narration did not finish') : null,
    holdingId: row.get('holdingId') as string | null,
    jobId: row.get('jobId') as string | null,
    createdAt: row.get('createdAt')
  }
}

/** Pages of the web app a person can arrange. */
const LAYOUT_PAGES = ['home', 'book', 'player']

/** EPUB files of a work this person may use, for read-aloud audiobooks. */
export async function epubFilesOf(workId: string, access: Access) {
  const editions = await Edition.findAll({ where: { workId, format: 'ebook' }, include: [{ model: Holding, as: 'holdings', include: [{ model: File, as: 'files' }] }] })
  return editions.flatMap((e) =>
    ((e.get('holdings') as Holding[]) ?? [])
      .filter((h) => holdingAllowed(access, h.get('libraryId') as string | null))
      .flatMap((h) => ((h.get('files') as File[]) ?? []).filter((f) => /\.(epub|kepub)$/i.test(f.get('path') as string)))
  )
}

/** The first words of the first chapter with some text, for hearing a voice before making a book. */
function sampleOf(chapters: Chapter[], language: string): string {
  const read = chosenChapters(chapters, null)
  const from = read.find((c) => c.text.length > 200) ?? read[0]
  return from ? (chunkText(from.text, language, 240)[0] ?? '') : ''
}

/**
 * Reading helpers: preferences, uploaded fonts, word lookup, translation, read-aloud voices,
 * saved words with flashcard export, and audiobooks made by read-aloud voices.
 */
export function readingRouter(services: V2Services): Router {
  const r = express.Router()
  const dictionaries = services.dictionaries ?? new DictionaryShelf(process.env.DICT_DIR)
  const json = express.json({ limit: '200kb' })

  // ---- Preferences ----
  r.get(
    '/me/preferences',
    requireUser,
    wrap(async (req, res) => {
      const row = await UserPreferences.findByPk(req.user!.get('id') as string)
      res.json({ locale: (row?.get('locale') as string | null) ?? null, reader: (row?.get('reader') as object) ?? {}, tour: tourOf(row), layouts: (row?.get('layouts') as object | null) ?? {} })
    })
  )

  r.put(
    '/me/preferences',
    json,
    requireUser,
    notGuest,
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { locale?: unknown; reader?: unknown; tour?: unknown; layouts?: unknown }
      const userId = req.user!.get('id') as string
      const row = (await UserPreferences.findByPk(userId)) ?? UserPreferences.build({ userId, reader: {} })
      if (b.locale !== undefined) row.set('locale', b.locale === null ? null : (cleanLang(b.locale) ?? row.get('locale')))
      if (b.reader !== undefined) {
        if (!b.reader || typeof b.reader !== 'object' || Array.isArray(b.reader)) throw new Error('reader must be an object')
        if (JSON.stringify(b.reader).length > 50_000) throw new Error('Reader settings are too large')
        // Shallow merge, so one device saving its layout doesn't drop another's key bindings.
        row.set('reader', { ...((row.get('reader') as object) ?? {}), ...(b.reader as object) })
      }
      if (b.tour !== undefined) {
        if (!b.tour || typeof b.tour !== 'object' || Array.isArray(b.tour)) throw new Error('tour must be an object')
        const seen = { ...((row.get('tour') as Record<string, number> | null) ?? {}) }
        // Only the parts the walkthrough has, each with the version seen; a part can be cleared with 0.
        for (const part of TOUR_PARTS) {
          const v = (b.tour as Record<string, unknown>)[part]
          if (v === undefined) continue
          if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 1000) throw new Error('tour versions must be whole numbers')
          if (v) seen[part] = v
          else delete seen[part]
        }
        row.set('tour', seen)
      }
      if (b.layouts !== undefined) {
        if (!b.layouts || typeof b.layouts !== 'object' || Array.isArray(b.layouts)) throw new Error('layouts must be an object')
        const given = b.layouts as Record<string, unknown>
        const next = { ...((row.get('layouts') as Record<string, unknown> | null) ?? {}) }
        // Page by page, so arranging one page on one device leaves the others as they are.
        for (const page of LAYOUT_PAGES) if (given[page] !== undefined) next[page] = given[page]
        // Counted in bytes: the column holds 64 KB on some databases.
        if (Buffer.byteLength(JSON.stringify(next)) > 60_000) throw new Error('Saved layouts are too large')
        row.set('layouts', next)
      }
      await row.save()
      res.json({ locale: row.get('locale') ?? null, reader: row.get('reader') ?? {}, tour: tourOf(row), layouts: (row?.get('layouts') as object | null) ?? {} })
    })
  )

  // ---- What this server offers ----
  r.get(
    '/reading/features',
    requireUser,
    wrap(async (_req, res) => {
      const speech = speechConfig()
      const tr = translateConfig()
      res.json({
        dictionaries: dictionaries.list(),
        onlineDictionary: onlineDictionary(),
        translate: tr ? { languages: await translateLanguages(tr) } : null,
        speech: speech ? { voices: await speechVoices(speech) } : null,
        // Recaps and book guides, when the server owner set up an AI service.
        guide: !!(services.ai ?? aiConfig)()
      })
    })
  )

  // ---- Fonts ----
  r.get(
    '/fonts',
    requireUser,
    wrap(async (req, res) => {
      const rows = await ReaderFont.findAll({ where: { userId: req.user!.get('id') }, attributes: ['id', 'family', 'format', 'size', 'createdAt'], order: [['family', 'ASC']] })
      res.json({ fonts: rows.map((f) => ({ id: f.get('id'), family: f.get('family'), format: f.get('format'), size: f.get('size') })) })
    })
  )

  r.post(
    '/fonts',
    requireUser,
    notGuest,
    express.raw({ type: () => true, limit: FONT_MAX }),
    wrap(async (req, res) => {
      const userId = req.user!.get('id') as string
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
      const format = fontFormat(body)
      if (!format) throw new Error('This is not a font file (WOFF2, WOFF, TTF or OTF)')
      const family = cleanText(req.query.family, 100).replace(/["'\\;{}<>]/g, '')
      if (!family) throw new Error('Give the font a name')
      if ((await ReaderFont.count({ where: { userId } })) >= FONTS_PER_PERSON) throw new Error(`Up to ${FONTS_PER_PERSON} fonts each`)
      const existing = await ReaderFont.findOne({ where: { userId, family } })
      const row = existing ?? ReaderFont.build({ userId, family })
      row.set({ format, size: body.length, data: body.toString('base64') })
      await row.save()
      res.status(existing ? 200 : 201).json({ id: row.get('id'), family, format, size: body.length })
    })
  )

  r.get(
    '/fonts/:id/file',
    requireUser,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const row = UUID.test(id) ? await ReaderFont.findOne({ where: { id, userId: req.user!.get('id') } }) : null
      if (!row) return void res.status(404).json({ error: 'Not found' })
      res.setHeader('Content-Type', FONT_MIME[row.get('format') as string] ?? 'application/octet-stream')
      res.setHeader('Cache-Control', 'private, max-age=86400')
      res.send(Buffer.from(row.get('data') as string, 'base64'))
    })
  )

  r.delete(
    '/fonts/:id',
    requireUser,
    notGuest,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      if (UUID.test(id)) await ReaderFont.destroy({ where: { id, userId: req.user!.get('id') } })
      res.status(204).end()
    })
  )

  // ---- Dictionary and translation ----
  r.get(
    '/dictionary',
    requireUser,
    wrap(async (req, res) => {
      const word = cleanText(req.query.word, 100)
      if (!word) throw new Error('Which word?')
      const language = cleanLang(req.query.lang)
      let entries: DictionaryEntry[] = dictionaries.lookup(word, language)
      let online = false
      if (!entries.length && onlineDictionary()) {
        entries = await wiktionary(word, language).catch(() => [])
        online = entries.length > 0
      }
      res.json({ word, entries, online })
    })
  )

  // The harder words of a chapter, each with a hint of a few words from the server's dictionaries.
  r.post(
    '/reading/hard-words',
    express.json({ limit: '300kb' }),
    requireUser,
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { words?: unknown; language?: unknown; level?: unknown }
      const language = cleanLang(b.language) ?? 'en'
      const level = b.level === 1 || b.level === 3 ? b.level : 2
      const words = (Array.isArray(b.words) ? b.words.slice(0, WORDS_AT_ONCE) : []).filter((w): w is string => typeof w === 'string' && w.length > 1 && w.length <= 60)
      const counts = await countsFor(language)
      if (!enough(counts)) return void res.json({ ready: false, words: {} })
      res.json({ ready: true, words: hardWords(words, counts, level, language, (w) => dictionaries.lookup(w, language)) })
    })
  )

  r.post(
    '/translate',
    json,
    requireUser,
    wrap(async (req, res) => {
      const c = translateConfig()
      if (!c) return void res.status(501).json({ error: 'Translation is not set up on this server' })
      const b = (req.body ?? {}) as { text?: unknown; target?: unknown; source?: unknown }
      const text = cleanText(b.text, 5000)
      const target = cleanLang(b.target)
      if (!text || !target) throw new Error('Give the text and the language to translate into')
      res.json(await translate(c, { text, target, source: cleanLang(b.source) ?? undefined }))
    })
  )

  // ---- Read-aloud voices on the server ----
  r.post(
    '/speech',
    json,
    requireUser,
    notGuest,
    wrap(async (req, res) => {
      const c = speechConfig()
      if (!c) return void res.status(501).json({ error: 'Read-aloud voices are not set up on this server' })
      const b = (req.body ?? {}) as { text?: unknown; voice?: unknown; speed?: unknown }
      const text = cleanText(b.text, 4000)
      if (!text) throw new Error('Nothing to read')
      const audio = await synthesize(c, { text, voice: typeof b.voice === 'string' ? b.voice.slice(0, 100) : undefined, speed: typeof b.speed === 'number' ? b.speed : 1 })
      res.setHeader('Content-Type', SPEECH_MIME[c.format])
      res.setHeader('Cache-Control', 'private, max-age=3600')
      res.send(audio)
    })
  )

  // ---- Vocabulary ----
  r.get(
    '/vocabulary',
    requireUser,
    wrap(async (req, res) => {
      const where: Record<string | symbol, unknown> = { userId: req.user!.get('id') }
      if (typeof req.query.workId === 'string' && UUID.test(req.query.workId)) where.workId = req.query.workId
      if (typeof req.query.state === 'string' && (WORD_STATES as readonly string[]).includes(req.query.state)) where.state = req.query.state
      if (typeof req.query.language === 'string' && cleanLang(req.query.language)) where.language = req.query.language
      const q = cleanText(req.query.q, 100).toLowerCase()
      if (q) where.term = { [Op.like]: `%${q.replace(/[%_\\]/g, '')}%` }
      const words = await VocabularyWord.findAll({ where, order: [['updatedAt', 'DESC'], ['id', 'ASC']], limit: 2000 })
      const titles = await titlesOf(words)
      res.json({ words: words.map((w) => wordJson(w, titles)) })
    })
  )

  // Saving a word again updates it (new sentence, one more lookup) instead of adding a copy.
  r.post(
    '/vocabulary',
    json,
    requireUser,
    notGuest,
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as Record<string, unknown>
      const word = cleanText(b.word, 200)
      if (!word) throw new Error('Which word?')
      const userId = req.user!.get('id') as string
      const workId = typeof b.workId === 'string' && UUID.test(b.workId) ? b.workId : null
      const work = workId ? await Work.findByPk(workId, { attributes: ['id', 'language'] }) : null
      const language = cleanLang(b.language) ?? ((work?.get('language') as string | null) || 'und')
      const term = word.toLowerCase()
      const fields = {
        word,
        context: cleanText(b.context, 2000) || null,
        definition: cleanText(b.definition, 5000) || null,
        workId: work ? workId : null,
        locator: cleanText(b.locator, 2000) || null
      }
      const existing = await VocabularyWord.findOne({ where: { userId, language, term } })
      if (existing) {
        existing.set({
          ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== null)),
          lookups: (existing.get('lookups') as number) + 1
        })
        await existing.save()
        return void res.json(wordJson(existing, await titlesOf([existing])))
      }
      const row = await VocabularyWord.create({ userId, term, language, state: 'new', lookups: 1, ...fields })
      res.status(201).json(wordJson(row, await titlesOf([row])))
    })
  )

  r.patch(
    '/vocabulary/:id',
    json,
    requireUser,
    notGuest,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const row = UUID.test(id) ? await VocabularyWord.findOne({ where: { id, userId: req.user!.get('id') } }) : null
      if (!row) return void res.status(404).json({ error: 'Not found' })
      const b = (req.body ?? {}) as Record<string, unknown>
      if (b.state !== undefined) {
        if (!(WORD_STATES as readonly unknown[]).includes(b.state)) throw new Error('state is new, learning or known')
        row.set('state', b.state)
      }
      if (b.definition !== undefined) row.set('definition', cleanText(b.definition, 5000) || null)
      if (b.note !== undefined) row.set('note', cleanText(b.note, 5000) || null)
      await row.save()
      res.json(wordJson(row, await titlesOf([row])))
    })
  )

  r.delete(
    '/vocabulary/:id',
    requireUser,
    notGuest,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      if (UUID.test(id)) await VocabularyWord.destroy({ where: { id, userId: req.user!.get('id') } })
      res.status(204).end()
    })
  )

  // ?format=apkg (Anki deck), tsv (Anki text import) or csv; &state= to leave out known words.
  r.get(
    '/vocabulary/export',
    requireUser,
    wrap(async (req, res) => {
      const where: Record<string, unknown> = { userId: req.user!.get('id') }
      const states = typeof req.query.state === 'string' ? req.query.state.split(',').filter((s) => (WORD_STATES as readonly string[]).includes(s)) : []
      if (states.length) where.state = { [Op.in]: states }
      if (typeof req.query.workId === 'string' && UUID.test(req.query.workId)) where.workId = req.query.workId
      const words = await VocabularyWord.findAll({ where, order: [['createdAt', 'ASC'], ['id', 'ASC']] })
      const titles = await titlesOf(words)
      const format = String(req.query.format ?? 'apkg')
      const stamp = new Date().toISOString().slice(0, 10)
      if (format === 'csv') {
        res.setHeader('Content-Type', 'text/csv; charset=utf-8')
        res.setHeader('Content-Disposition', `attachment; filename="vocabulary-${stamp}.csv"`)
        return void res.send(
          buildCsv(
            words.map((w) => {
              const j = wordJson(w, titles)
              return { word: j.word, language: j.language, state: j.state, definition: j.definition, context: j.context, book: j.workTitle, note: j.note, lookups: j.lookups, saved: new Date(j.createdAt as string).toISOString() }
            })
          )
        )
      }
      const cards: Flashcard[] = words.map((w) => {
        const j = wordJson(w, titles)
        return { word: j.word, definition: j.definition ?? '', context: j.context ?? '', book: j.workTitle ?? '', language: j.language, tags: ['biblionox', j.state, ...(j.workTitle ? [j.workTitle] : [])] }
      })
      if (format === 'tsv') {
        res.setHeader('Content-Type', 'text/tab-separated-values; charset=utf-8')
        res.setHeader('Content-Disposition', `attachment; filename="vocabulary-${stamp}.txt"`)
        return void res.send(buildTsv(cards))
      }
      if (format !== 'apkg') throw new Error('format is apkg, tsv or csv')
      const deck = await buildApkg(cards, cleanText(req.query.deck, 100) || 'Biblionox vocabulary')
      res.setHeader('Content-Type', 'application/octet-stream')
      res.setHeader('Content-Disposition', `attachment; filename="vocabulary-${stamp}.apkg"`)
      res.send(deck)
    })
  )

  // ---- Audiobooks made by read-aloud voices ----
  r.get(
    '/works/:id/narrations',
    requireUser,
    wrap(async (req, res) => {
      const workId = String(req.params.id)
      if (!UUID.test(workId) || !(await canSeeWork(await requestAccess(req), workId))) return void res.status(404).json({ error: 'Not found' })
      const rows = await Narration.findAll({ where: { workId }, order: [['createdAt', 'ASC']] })
      const speech = speechConfig()
      res.json({ configured: !!speech, epubFiles: (await epubFilesOf(workId, await requestAccess(req))).map((f) => ({ id: f.get('id'), name: String(f.get('path')).split(/[\\/]/).pop() })), narrations: await Promise.all(rows.map(narrationJson)) })
    })
  )

  // The book's chapters, to choose what is read and to say how long it will be.
  r.get(
    '/works/:id/narrations/chapters',
    requireUser,
    memberOnly,
    wrap(async (req, res) => {
      const workId = String(req.params.id)
      const access = await requestAccess(req)
      if (!UUID.test(workId) || !(await canSeeWork(access, workId))) return void res.status(404).json({ error: 'Not found' })
      const files = await epubFilesOf(workId, access)
      const file = typeof req.query.textFileId === 'string' ? files.find((f) => f.get('id') === req.query.textFileId) : files[0]
      if (!file || !existsSync(file.get('path') as string)) return void res.status(404).json({ error: 'This book has no EPUB to read aloud' })
      const language = ((await Work.findByPk(workId))?.get('language') as string | null) || 'en'
      const chapters = epubChapters(file.get('path') as string, language)
      const read = new Set(chosenChapters(chapters, null))
      res.json({ chapters: chapters.map((c, index) => ({ index, title: c.title, characters: c.text.length, selected: read.has(c) })), sample: applyPronunciations(sampleOf(chapters, language), await pronunciationsFor(req.user!.get('id') as string, workId)) })
    })
  )

  // Who speaks in the book, so that each can be given a voice.
  r.get(
    '/works/:id/narrations/speakers',
    requireUser,
    memberOnly,
    wrap(async (req, res) => {
      const workId = String(req.params.id)
      const access = await requestAccess(req)
      if (!UUID.test(workId) || !(await canSeeWork(access, workId))) return void res.status(404).json({ error: 'Not found' })
      const files = await epubFilesOf(workId, access)
      const file = typeof req.query.textFileId === 'string' ? files.find((f) => f.get('id') === req.query.textFileId) : files[0]
      if (!file || !existsSync(file.get('path') as string)) return void res.status(404).json({ error: 'This book has no EPUB to read aloud' })
      const language = ((await Work.findByPk(workId))?.get('language') as string | null) || 'en'
      // Someone with a single line keeps the voice of the others.
      res.json({ people: scriptOf(chosenChapters(epubChapters(file.get('path') as string, language), null)).people.filter((p) => p.lines > 1).slice(0, MAX_CAST) })
    })
  )

  r.post(
    '/works/:id/narrations',
    json,
    requireUser,
    memberOnly,
    wrap(async (req, res) => {
      if (!services.queue) throw new Error('Job queue is not running')
      const speech = speechConfig()
      if (!speech) return void res.status(501).json({ error: 'Read-aloud voices are not set up on this server: set TTS_URL' })
      const workId = String(req.params.id)
      if (!UUID.test(workId) || !(await canSeeWork(await requestAccess(req), workId))) return void res.status(404).json({ error: 'Not found' })
      const b = (req.body ?? {}) as { textFileId?: unknown; voice?: unknown; speed?: unknown; chapters?: unknown; voices?: unknown }
      const chapters = b.chapters === undefined ? null : Array.isArray(b.chapters) ? [...new Set(b.chapters.filter((n): n is number => Number.isInteger(n) && n >= 0 && n < 10_000))] : []
      if (chapters && !chapters.length) throw new Error('Choose at least one chapter')
      const files = await epubFilesOf(workId, await requestAccess(req))
      const file = typeof b.textFileId === 'string' ? files.find((f) => f.get('id') === b.textFileId) : files[0]
      if (!file) throw new Error('This book has no EPUB to read aloud')
      const running = await Narration.findAll({ where: { workId, textFileId: file.get('id') } })
      for (const n of running) {
        const j = await narrationJson(n)
        if (['queued', 'running', 'paused'].includes(j.state)) return void res.status(409).json({ error: 'An audiobook of this ebook is already being made', narration: j })
      }
      const voice = typeof b.voice === 'string' && b.voice.trim() ? b.voice.trim().slice(0, 100) : speech.voices[0]
      const speed = typeof b.speed === 'number' && b.speed >= 0.5 && b.speed <= 2 ? b.speed : 1
      const row = await startNarration(services.queue, { workId, textFileId: file.get('id') as string, voice, speed, chapters, voices: castFrom(b.voices), userId: req.user!.get('id') as string })
      res.status(202).json(await narrationJson(row))
    })
  )

  // Removes the record and any half-made pieces; an audiobook already added stays in the library.
  r.delete(
    '/narrations/:id',
    requireUser,
    memberOnly,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const row = UUID.test(id) ? await Narration.findByPk(id) : null
      if (!row) return void res.status(404).json({ error: 'Not found' })
      if (row.get('jobId') && services.queue) await services.queue.cancel(row.get('jobId') as string).catch(() => false)
      removeNarrationFiles(id)
      await row.destroy()
      res.status(204).end()
    })
  )

  return r
}
