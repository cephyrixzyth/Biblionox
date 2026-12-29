import { mkdirSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { JobQueue } from '../src/jobs/queue.js'
import { addWork } from '../src/library/catalog.js'
import { BookGuide, BookGuidePart, BookTextFile, File, Library, Work } from '../src/model/index.js'
import { aiConfig, completer, type AiConfig } from '../src/reading/ai.js'
import { defineGuideJobs, matchHref, mergeEntries, parseAnswer, planParts } from '../src/reading/guide.js'
import { bestPassages } from '../src/reading/guide-ask.js'
import { indexFile } from '../src/search/indexer.js'
import { epubSections } from '../src/search/text.js'
import { makeEpub } from './helpers/epub.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

const dir = tempDir('guide')

// Six chapters; each names its own person and its own secret, so a leak from a later chapter shows.
const PEOPLE = ['Ada', 'Bram', 'Cleo', 'Dov', 'Esme', 'Finn']
const chapterText = (i: number) => Array.from({ length: 12 }, (_, k) => `${PEOPLE[i]} walked the harbor wall in chapter ${i + 1}, sentence ${k + 1}, guarding secret-${i + 1}.`).join(' ')
const CHAPTERS = PEOPLE.map((_, i) => chapterText(i))

/** A stand-in AI service: answers in the form asked for, naming whoever is in the passage it was sent. */
const asked: { system: string; user: string; auth?: string; path?: string }[] = []
let failNext = 0
let chatter = 0
function answerFor(user: string) {
  const passage = user.slice(user.indexOf('PASSAGE:'))
  const before = user.slice(0, user.indexOf('PASSAGE:'))
  const here = PEOPLE.filter((p) => passage.includes(p))
  const story = [...new Set([...PEOPLE.filter((p) => before.split('NAMES ALREADY NOTED:')[0].includes(p)), ...here])]
  return JSON.stringify({
    part: `${here.join(' and ')} walked the wall.`,
    story: `So far: ${story.join(', ')}.`,
    entries: here.map((p) => ({ name: p, kind: 'character', aliases: [`${p} the Watcher`], note: `${p} guards ${/secret-\d+/.exec(passage)?.[0]}.` }))
  })
}
const QUIZ = `Here:\n{"questions":[{"question":"Who guards the wall first?","right":"Dora","wrong":["Bram","Cleo","Bram"],"why":"The first chapter says so."},{"question":"Only one choice?","right":"Yes","wrong":["Yes"]}]}`
const stand = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const b = JSON.parse(body)
    if (req.url === '/v1/messages') {
      asked.push({ system: b.system, user: b.messages[0].content, auth: String(req.headers['x-api-key'] ?? req.headers.authorization), path: req.url })
      return void res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: b.model, stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: answerFor(b.messages[0].content) }] })
      )
    }
    const [system, user] = b.messages as { content: string }[]
    asked.push({ system: system.content, user: user.content, auth: req.headers.authorization, path: req.url })
    if (failNext > 0) {
      failNext--
      return void res.writeHead(500).end('model crashed')
    }
    const text = system.content.includes('short quiz') ? QUIZ : system.content.includes('answer a reader') ? '<think>Bram?</think> Bram guards it.' : chatter-- > 0 ? 'Sure! Here you go.' : `<think>hmm</think>Here is the JSON:\n\`\`\`json\n${answerFor(user.content)}\n\`\`\``
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: text } }] }))
  })
})

let sequelize: Awaited<ReturnType<typeof freshDatabase>>
let queue: JobQueue
let app: ReturnType<typeof createApp>
let admin: Awaited<ReturnType<typeof userWithToken>>
let reader: Awaited<ReturnType<typeof userWithToken>>
let guest: Awaited<ReturnType<typeof userWithToken>>
let config: AiConfig | null = null
let fileId = ''
let txtId = ''
let base = ''

async function addBook(lib: Library, title: string, name: string, data: Uint8Array | string) {
  const p = path.join(dir, 'books', name)
  writeFileSync(p, data)
  await addWork(sequelize, { title, language: 'en', editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId: lib.get('id') as string, files: [{ path: p }] }] }] })
  const file = (await File.findOne({ where: { path: p } }))!
  await indexFile(sequelize, file)
  return file.get('id') as string
}

beforeAll(async () => {
  sequelize = await freshDatabase()
  await new Promise<void>((r) => stand.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(stand.address() as AddressInfo).port}`
  queue = new JobQueue()
  defineGuideJobs(queue, { config: () => config })
  app = createApp(sequelize, { queue, ai: () => config })
  admin = await userWithToken('admin', 'admin')
  reader = await userWithToken('reader', 'user')
  guest = await userWithToken('visitor', 'guest')
  const lib = await Library.create({ name: 'Books', type: 'books', folders: [path.join(dir, 'books')] })
  mkdirSync(path.join(dir, 'books'), { recursive: true })
  fileId = await addBook(lib, 'The Harbor Wall', 'wall.epub', makeEpub('The Harbor Wall', CHAPTERS, false, 'Quill Marlowe'))
  txtId = await addBook(lib, 'Plain Notes', 'notes.txt', CHAPTERS.join('\n\n'))
})

afterAll(async () => {
  stand.close()
  await sequelize.close()
})

const get = (place: Record<string, string | number>, auth = reader.auth, id = fileId) => request(app).get(`/api/v2/files/${id}/guide`).query(place).set(auth)
const post = (place: Record<string, string | number>, auth = reader.auth, id = fileId) => request(app).post(`/api/v2/files/${id}/guide`).send(place).set(auth)
const useOpenAi = () => (config = aiConfig({ AI_URL: `${base}/v1/`, AI_MODEL: 'local-model', AI_API_KEY: 'k', AI_PART_CHARS: '1000' }))

describe('settings', () => {
  it('is off unless an AI service is set up', () => {
    expect(aiConfig({})).toBeNull()
    expect(aiConfig({ AI_URL: 'http://ai.local/v1' })).toBeNull()
    expect(aiConfig({ AI_API_KEY: 'x' })).toBeNull()
    expect(aiConfig({ AI_URL: 'http://ai.local/v1/', AI_MODEL: 'm' })).toMatchObject({ api: 'openai', url: 'http://ai.local/v1', model: 'm', partChars: 8000 })
    expect(aiConfig({ AI_API: 'Anthropic', AI_API_KEY: 'x' })).toMatchObject({ api: 'anthropic', apiKey: 'x' })
  })

  it('says so, and writes nothing, while it is off', async () => {
    config = null
    expect((await get({ fraction: 0.5 })).body).toEqual({ configured: false, available: false })
    expect((await post({ fraction: 0.5 })).status).toBe(409)
    expect((await request(app).get('/api/v2/reading/features').set(reader.auth)).body.guide).toBe(false)
    expect(asked).toHaveLength(0)
  })
})

describe('helpers', () => {
  it('cuts parts at section ends and at the size limit', () => {
    const passages = [
      { seq: 0, href: 'title', chapter: null, chars: 50 },
      { seq: 1, href: 'a', chapter: 'One', chars: 600 },
      { seq: 2, href: 'a', chapter: 'One', chars: 600 },
      { seq: 3, href: 'b', chapter: 'Two', chars: 500 }
    ]
    expect(planParts(passages, 1000)).toEqual([
      { fromSeq: 0, toSeq: 1, startChar: 0, chars: 650, chapter: 'One' },
      { fromSeq: 2, toSeq: 2, startChar: 650, chars: 600, chapter: 'One' },
      { fromSeq: 3, toSeq: 3, startChar: 1250, chars: 500, chapter: 'Two' }
    ])
  })

  it("matches a reader's section path to the stored one", () => {
    expect(matchHref(['text/c0.xhtml', 'text/c1.xhtml'], 'OEBPS/text/c1.xhtml')).toBe('text/c1.xhtml')
    expect(matchHref(['my%20ch.xhtml'], 'OPS/my ch.xhtml#top')).toBe('my%20ch.xhtml')
    expect(matchHref(['text/c1.xhtml'], 'OEBPS/text/xc1.xhtml')).toBeNull()
    expect(matchHref(['a/c.xhtml', 'c.xhtml'], 'x/a/c.xhtml')).toBeNull()
    expect(matchHref(['a/c.xhtml', 'c.xhtml'], 'a/c.xhtml')).toBe('a/c.xhtml')
  })

  it('reads an answer wrapped in chatter, and refuses one without the summary', () => {
    const a = parseAnswer('ok\n```json\n{"part":"P","story":"S","entries":[{"name":"Ada","kind":"Wizard","aliases":["ada","A."],"note":"n"},{"name":"","note":"x"}]}\n```')
    expect(a).toEqual({ summary: 'P', story: 'S', entries: [{ name: 'Ada', kind: 'term', aliases: ['A.'], note: 'n' }] })
    expect(() => parseAnswer('{"part":"P"}')).toThrow(/left out/)
    expect(() => parseAnswer('no json here')).toThrow(/form asked for/)
  })

  it('picks the passages a question is about', () => {
    const at = (texts: string[], question: string, room = 1000, earlier = '') => bestPassages(texts.map((text, seq) => ({ seq, text })), question, room, earlier).map((p) => p.seq)
    const book = ['Bo went to the wall.', 'The ship came to the wall.', 'The wall was cold in the rain.']
    expect(at(book, 'What did Bo do?')).toEqual([0])
    expect(at(book, 'The ship?', 30)).toEqual([1])
    expect(at(book, 'And the ship?', 30, 'Who is Bo?')).toEqual([1])
    expect(at(book, 'Dragons')).toEqual([])
    expect(at(['彼女は港へ行った。', '猫は魚を食べた。'], '猫は何を食べた？', 9)).toEqual([1])
    // One too long for the room is cut rather than left out.
    expect(bestPassages([{ seq: 0, text: 'ship '.repeat(50) }], 'ship', 40)[0].text).toHaveLength(40)
  })

  it('joins entries by name or alias', () => {
    const merged = mergeEntries([
      { idx: 0, chapter: 'One', entries: [{ name: 'Ada Vane', kind: 'character', aliases: ['the Watcher'], note: 'a' }] },
      { idx: 1, chapter: 'Two', entries: [{ name: 'The Watcher', kind: 'character', aliases: [], note: 'b' }, { name: 'Bram', kind: 'character', aliases: [], note: 'c' }] }
    ])
    expect(merged.map((e) => [e.name, e.notes.map((n) => n.note)])).toEqual([['Ada Vane', ['a', 'b']], ['Bram', ['c']]])
  })
})

describe('recap and guide', () => {
  it('does nothing until asked, then writes only up to the reader’s place', async () => {
    useOpenAi()
    expect((await request(app).get('/api/v2/reading/features').set(reader.auth)).body.guide).toBe(true)
    expect((await get({ href: 'OEBPS/text/c3.xhtml', within: 0 })).body).toMatchObject({ configured: true, available: true, state: 'none', recap: null, entries: [] })
    expect(asked).toHaveLength(0)

    // At the top of chapter 4: chapters 1 to 3 are behind the reader.
    const started = await post({ href: 'OEBPS/text/c3.xhtml', within: 0 })
    expect(started.status).toBe(202)
    expect(started.body).toMatchObject({ state: 'working', waiting: 3, recap: null })
    await queue.drain()
    expect(asked).toHaveLength(3)
    const view = (await get({ href: 'OEBPS/text/c3.xhtml', within: 0 })).body
    expect(view.state).toBe('ready')
    expect(view.recap.story).toBe('So far: Ada, Bram, Cleo.')
    expect(view.recap.recent.map((r: { summary: string }) => r.summary)).toEqual(['Ada walked the wall.', 'Bram walked the wall.', 'Cleo walked the wall.'])
    expect(view.entries.map((e: { name: string }) => e.name)).toEqual(['Ada', 'Bram', 'Cleo'])
    expect(view.entries[0]).toMatchObject({ kind: 'character', aliases: ['Ada the Watcher'], notes: [{ chapter: 'Chapter 1', note: 'Ada guards secret-1.' }] })
    expect(view.covers.chapter).toBe('Chapter 3')
    expect(view.covers.fraction).toBeCloseTo(0.5, 1)
  })

  it('never sends the AI later text, the title or the author', () => {
    expect(asked.map((a) => a.path)).toEqual(['/v1/chat/completions', '/v1/chat/completions', '/v1/chat/completions'])
    expect(asked[0].auth).toBe('Bearer k')
    asked.forEach((a, i) => {
      expect(a.user).toContain(`secret-${i + 1}`)
      for (let later = i + 2; later <= 6; later++) expect(a.user).not.toContain(`secret-${later}`)
      expect(a.system + a.user).not.toMatch(/Harbor Wall|Quill|Marlowe/)
    })
    expect(asked[2].user).toContain('So far: Ada, Bram.')
    expect(asked[2].user).toContain('Ada (character); Bram (character)')
  })

  it('shows a reader further back only what is behind them, though more is written', async () => {
    const early = (await get({ href: 'OEBPS/text/c1.xhtml', within: 0.5 })).body
    expect(early.state).toBe('ready')
    expect(early.recap.story).toBe('So far: Ada.')
    expect(early.entries.map((e: { name: string }) => e.name)).toEqual(['Ada'])
    expect(JSON.stringify(early)).not.toMatch(/Bram|Cleo|secret-[2-6]/)
    // Not yet through the first part: nothing at all.
    expect((await get({ href: 'OEBPS/text/c0.xhtml', within: 0.9 })).body).toMatchObject({ state: 'early', recap: null, entries: [] })
    expect((await get({})).body).toMatchObject({ state: 'early', recap: null })
  })

  it('counts the end of a section only once the reader has passed it', async () => {
    // On the last page of chapter 2, its last lines are still unread.
    expect((await get({ href: 'OEBPS/text/c1.xhtml', within: 0.97 })).body.recap.story).toBe('So far: Ada.')
    expect((await get({ href: 'OEBPS/text/c2.xhtml', within: 0 })).body.recap.story).toBe('So far: Ada, Bram.')
  })

  it('holds back a margin when only a fraction of the book is known', async () => {
    const half = (await get({ fraction: 0.5 })).body
    expect(half.recap.story).toBe('So far: Ada, Bram.')
    expect((await get({ fraction: 0.02 })).body.state).toBe('early')
    // A section path the text doesn't have falls back to the fraction.
    expect((await get({ href: 'OEBPS/images/plate.xhtml', within: 0.5, fraction: 0.5 })).body.recap.story).toBe('So far: Ada, Bram.')
  })

  it('answers questions and sets a quiz from what is behind the reader, and nothing later', async () => {
    const before = asked.length
    const at = { href: 'OEBPS/text/c2.xhtml', within: 0 }
    const send = (what: string, body: object, auth = reader.auth) => request(app).post(`/api/v2/files/${fileId}/guide/${what}`).send(body).set(auth)
    const res = await send('ask', { ...at, question: 'What was Bram guarding, and where is Cleo?', before: [{ question: 'Who is Ada?', answer: 'A watcher.' }] })
    expect(res.body).toEqual({ answer: 'Bram guards it.' })
    const told = asked.at(-1)!
    expect(told.user).toContain('So far: Ada, Bram.')
    expect(told.user).toContain('guarding secret-2')
    expect(told.user).toContain('READER: Who is Ada?')
    // Chapter 3 is written up, but this reader hasn't finished it.
    expect(told.user.replace(/QUESTION:[\s\S]*/, '')).not.toMatch(/Cleo|secret-[3-6]/)
    expect(told.system + told.user).not.toMatch(/Harbor Wall|Quill Marlowe/)

    const quiz = (await send('quiz', at)).body.questions
    expect(quiz).toEqual([{ question: 'Who guards the wall first?', choices: ['Bram', 'Cleo', 'Dora'], answer: 2, why: 'The first chapter says so.' }])
    expect(asked.at(-1)!.user).not.toMatch(/Cleo|secret-[3-6]/)

    expect((await send('ask', { ...at, question: '  ' })).status).toBe(400)
    expect((await send('ask', { href: 'OEBPS/text/c0.xhtml', within: 0.5, question: 'Who?' })).status).toBe(400)
    expect((await send('ask', { ...at, question: 'Who?' }, guest.auth)).status).toBe(403)
    const both = await Promise.all([send('ask', { ...at, question: 'Who?' }), send('ask', { ...at, question: 'Who?' })])
    expect(both.map((r) => r.status).sort()).toEqual([200, 429])
    asked.length = before
  })

  it('carries on from where it stopped when the reader moves forward', async () => {
    expect((await get({ fraction: 1 })).body).toMatchObject({ state: 'behind', waiting: 3 })
    expect((await get({ fraction: 1 })).body.recap.story).toBe('So far: Ada, Bram, Cleo.')
    await post({ fraction: 1 })
    // A second reader asking for less doesn't pull the target back, or start a second job.
    await post({ href: 'OEBPS/text/c4.xhtml', within: 0 }, admin.auth)
    await queue.drain()
    expect(asked).toHaveLength(6)
    const done = (await get({ fraction: 1 })).body
    expect(done.state).toBe('ready')
    expect(done.recap.story).toBe('So far: Ada, Bram, Cleo, Dov, Esme, Finn.')
    expect(done.covers.fraction).toBe(1)
    // Everything is written: asking again costs nothing.
    await post({ fraction: 1 })
    await queue.drain()
    expect(asked).toHaveLength(6)
  })

  it('tries once more when the answer is not in the form asked for, and reports a service that fails', async () => {
    await request(app).delete(`/api/v2/files/${fileId}/guide`).set(admin.auth).expect(204)
    expect(await BookGuidePart.count()).toBe(0)
    asked.length = 0
    chatter = 1
    await post({ href: 'OEBPS/text/c1.xhtml', within: 0 })
    await queue.drain()
    expect(asked).toHaveLength(2)
    expect((await get({ href: 'OEBPS/text/c1.xhtml', within: 0 })).body.state).toBe('ready')

    failNext = 99
    await post({ href: 'OEBPS/text/c2.xhtml', within: 0 })
    await queue.drain()
    const guide = (await BookGuide.findOne())!
    // Attempts after the first wait their turn; run them now.
    for (let i = 0; i < 3; i++) {
      await sequelize.query(`UPDATE jobs SET ${sequelize.getQueryInterface().quoteIdentifier('runAfter')} = '2000-01-01 00:00:00' WHERE id = '${guide.get('jobId')}'`)
      await queue.drain()
    }
    failNext = 0
    const failed = (await get({ href: 'OEBPS/text/c2.xhtml', within: 0 })).body
    expect(failed.state).toBe('failed')
    expect(failed.error).toMatch(/answered 500/)
    // What was written before still shows.
    expect(failed.recap.story).toBe('So far: Ada.')
    await post({ href: 'OEBPS/text/c2.xhtml', within: 0 })
    await queue.drain()
    expect((await get({ href: 'OEBPS/text/c2.xhtml', within: 0 })).body).toMatchObject({ state: 'ready', recap: { story: 'So far: Ada, Bram.' } })
  })

  it('starts again when the book’s text is read anew', async () => {
    const file = (await File.findByPk(fileId))!
    await new Promise((r) => setTimeout(r, 5))
    await indexFile(sequelize, file, { sections: epubSections(makeEpub('The Harbor Wall', CHAPTERS.slice(0, 2), false)) })
    expect((await get({ fraction: 1 })).body).toMatchObject({ state: 'none', recap: null, entries: [] })
    // Asking from the first page writes nothing, and the guide then waits for the reader to get somewhere.
    asked.length = 0
    await post({ fraction: 0 })
    await queue.drain()
    expect(asked).toHaveLength(0)
    expect((await get({ fraction: 0 })).body.state).toBe('early')
    expect((await get({ fraction: 1 })).body).toMatchObject({ state: 'behind', waiting: 2, recap: null })
    await post({ fraction: 1 })
    await queue.drain()
    expect(asked).toHaveLength(2)
    expect((await get({ fraction: 1 })).body.recap.story).toBe('So far: Ada, Bram.')
  })

  it('works for a book with no sections, by fraction', async () => {
    asked.length = 0
    await post({ fraction: 0.6 }, reader.auth, txtId)
    await queue.drain()
    const view = (await get({ fraction: 0.6 }, reader.auth, txtId)).body
    expect(view.state).toBe('ready')
    expect(view.covers.fraction).toBeLessThanOrEqual(0.57)
    expect(asked.length).toBeGreaterThan(0)
    for (const a of asked) expect(a.user).not.toContain('secret-6')
  })

  it('speaks to Claude through its own API', async () => {
    await request(app).delete(`/api/v2/files/${txtId}/guide`).set(admin.auth).expect(204)
    config = aiConfig({ AI_API: 'anthropic', AI_URL: base, AI_API_KEY: 'sk-test', AI_MODEL: 'claude-test', AI_PART_CHARS: '1000' })
    asked.length = 0
    expect(await completer(config!)({ system: 'S', user: 'PASSAGE: Ada secret-1' })).toContain('Ada guards secret-1.')
    expect(asked[0]).toMatchObject({ path: '/v1/messages', system: 'S' })
    expect(asked[0].auth).toContain('sk-test')
    useOpenAi()
  })
})

describe('who may use it', () => {
  it('needs a session, a book the person may see, and more than a guest account to start', async () => {
    expect((await request(app).get(`/api/v2/files/${fileId}/guide`)).status).toBe(401)
    expect((await get({ fraction: 1 }, reader.auth, '00000000-0000-4000-8000-000000000000')).status).toBe(404)
    expect((await post({ fraction: 1 }, guest.auth)).status).toBe(403)
    expect((await request(app).delete(`/api/v2/files/${fileId}/guide`).set(reader.auth)).status).toBe(403)
  })

  it('says when a book has no text to work from', async () => {
    await BookTextFile.update({ status: 'failed', passages: 0 }, { where: { fileId: txtId } })
    expect((await get({ fraction: 1 }, reader.auth, txtId)).body).toEqual({ configured: true, available: false })
    expect((await post({ fraction: 1 }, reader.auth, txtId)).status).toBe(409)
    expect(await Work.count()).toBe(2)
  })
})
