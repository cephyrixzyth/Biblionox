import { readFile } from 'node:fs/promises'
import express, { type Request, type Router } from 'express'
import type { MetadataCandidate, MetadataQuery } from '@biblionox/sdk'
import { Op } from 'sequelize'
import { requireUser } from '../auth/index.js'
import { WRITE_FILES_JOB, writesFiles } from '../jobs/metadata.js'
import { EDITABLE, applyMatch, editBook, effectiveBook, type EditableField } from '../library/book-metadata.js'
import { cleanDdc, cleanLcc } from '../library/classification.js'
import { matchBook } from '../library/match.js'
import { providerOrder } from '../library/providers.js'
import { kindOf, loadWork, queryFor } from '../library/work-query.js'
import { choicePicture, coverChoices, forgetUploadedCover, saveUploadedCover, sizedCover, type CoverChoice } from '../library/covers.js'
import { changesOf, undoChange } from '../library/work-changes.js'
import { clearOverride, setOverride, USER_SOURCE } from '../library/metadata.js'
import { MetadataValue, Work } from '../model/index.js'
import type { V2Services } from './v2.js'
import { wrap as answer, adminOnly } from './util.js'
import { UUID } from '../ids.js'

const KINDS = ['book', 'audiobook', 'comic', 'manga'] as const

/** A book that isn't there is a 404 here, whichever helper noticed. */
const wrap = (fn: Parameters<typeof answer>[0]) =>
  answer(async (req, res) => {
    try {
      await fn(req, res)
    } catch (err) {
      if (err instanceof Error && err.message === 'Work not found') throw Object.assign(err, { status: 404 })
      throw err
    }
  })

const nameOf = (req: Request) => req.user!.get('username') as string
const str = (v: unknown, max = 500) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)

/** Book details: what each provider said, edits, matching by hand, and writing into files. */
export function metadataRouter(services: V2Services): Router {
  const r = express.Router()
  r.use(express.json({ limit: '2mb' }))
  const guard = [requireUser, adminOnly]
  const workId = (req: Request) => {
    const id = String(req.params.id)
    if (!UUID.test(id)) throw new Error('Work not found')
    return id
  }

  // The details shown, where each came from, and every provider's own values.
  r.get(
    '/works/:id/metadata',
    ...guard,
    wrap(async (req, res) => {
      const id = workId(req)
      const work = await loadWork(id)
      const effective = await effectiveBook(id, providerOrder())
      const rows = await MetadataValue.findAll({ where: { entityType: 'work', entityId: id }, order: [['source', 'ASC']] })
      const bySource: Record<string, Record<string, unknown>> = {}
      for (const row of rows) (bySource[row.get('source') as string] ??= {})[row.get('field') as string] = row.get('value')
      res.json({ kind: kindOf(work), query: queryFor(work), effective, sources: bySource, editable: EDITABLE, writeFiles: await writesFiles(id) })
    })
  )

  // Searches the providers. The body can change the search (another title, an ISBN, a kind).
  r.post(
    '/works/:id/metadata/search',
    ...guard,
    wrap(async (req, res) => {
      if (!services.plugins) throw new Error('Plugins are not available')
      const work = await loadWork(workId(req))
      const body = (req.body ?? {}) as Partial<MetadataQuery>
      const query: MetadataQuery = { ...queryFor(work) }
      for (const k of ['title', 'author', 'isbn', 'asin', 'series', 'issue', 'year'] as const) {
        if (body[k] !== undefined) {
          const v = str(body[k])
          if (v) query[k] = v
          else delete query[k]
        }
      }
      if (body.kind && (KINDS as readonly string[]).includes(body.kind)) query.kind = body.kind
      const result = await matchBook(services.plugins, query, providerOrder())
      res.json({ query, ...result })
    })
  )

  // Applies a match chosen by hand (from the search above).
  r.post(
    '/works/:id/metadata/apply',
    ...guard,
    wrap(async (req, res) => {
      const id = workId(req)
      const c = req.body?.candidate as (MetadataCandidate & { provider?: string }) | undefined
      if (!c || typeof c.title !== 'string' || typeof c.provider !== 'string' || !c.provider) throw new Error('Choose a match')
      if (services.plugins && !(await services.plugins.manifestOf(c.provider))) throw new Error('Unknown provider')
      const meta = await applyMatch(id, c as MetadataCandidate & { provider: string }, providerOrder(), nameOf(req))
      const job = (await writesFiles(id)) && services.queue ? await services.queue.enqueue(WRITE_FILES_JOB, { workId: id }) : null
      res.json({ effective: meta, writeJobId: job?.get('id') ?? null })
    })
  )

  // Edits. A null or empty value clears the edit and goes back to the providers and files.
  r.patch(
    '/works/:id/metadata',
    ...guard,
    wrap(async (req, res) => {
      const id = workId(req)
      const body = (req.body ?? {}) as Record<string, unknown>
      const changes: Partial<Record<EditableField, unknown>> = {}
      for (const [k, v] of Object.entries(body)) {
        if (!(EDITABLE as readonly string[]).includes(k)) throw new Error(`${k} can't be edited`)
        if (['authors', 'narrators', 'subjects', 'genres'].includes(k)) {
          if (v !== null && !(Array.isArray(v) && v.every((x) => typeof x === 'string'))) throw new Error(`${k} must be a list of names`)
          changes[k as EditableField] = v === null ? null : (v as string[]).map((x) => x.trim()).filter(Boolean).slice(0, 50)
        } else if (k === 'series') {
          const s = v as { name?: unknown; position?: unknown } | null
          changes.series = s && str(s.name) ? { name: str(s.name), position: str(s.position, 20) } : null
        } else if (k === 'ddc' || k === 'lcc') {
          const clean = str(v) ? (k === 'ddc' ? cleanDdc(v) : cleanLcc(v)) : null
          if (clean === undefined) throw new Error(k === 'ddc' ? 'A Dewey number starts with three digits, such as 823.912' : 'A Library of Congress number starts with letters and a number, such as PR6045')
          changes[k] = clean
        } else changes[k as EditableField] = v === null ? null : (str(v, k === 'description' ? 20_000 : 500) ?? null)
      }
      const meta = await editBook(id, changes, providerOrder(), nameOf(req))
      const job = (await writesFiles(id)) && services.queue ? await services.queue.enqueue(WRITE_FILES_JOB, { workId: id }) : null
      res.json({ effective: meta, writeJobId: job?.get('id') ?? null })
    })
  )

  // What the details were before each change, and putting the latest one back.
  r.get(
    '/works/:id/metadata/changes',
    ...guard,
    wrap(async (req, res) => void res.json({ changes: await changesOf(workId(req)) }))
  )
  r.post(
    '/works/:id/metadata/undo',
    ...guard,
    wrap(async (req, res) => {
      const id = workId(req)
      await undoChange(id, String(req.body?.id ?? ''))
      const job = (await writesFiles(id)) && services.queue ? await services.queue.enqueue(WRITE_FILES_JOB, { workId: id }) : null
      res.json({ changes: await changesOf(id), writeJobId: job?.get('id') ?? null })
    })
  )

  // Writes the details into one book's files now, whatever the library setting.
  r.post(
    '/works/:id/metadata/write',
    ...guard,
    wrap(async (req, res) => {
      if (!services.queue) throw new Error('Job queue is not running')
      const id = workId(req)
      await loadWork(id)
      res.status(202).json({ jobId: (await services.queue.enqueue(WRITE_FILES_JOB, { workId: id })).get('id') })
    })
  )

  // The same for many books (a selection in the library, or a whole series).
  r.post(
    '/metadata/write',
    ...guard,
    wrap(async (req, res) => {
      if (!services.queue) throw new Error('Job queue is not running')
      const ids = ((req.body?.workIds as unknown[]) ?? []).filter((x): x is string => typeof x === 'string' && UUID.test(x)).slice(0, 5000)
      if (!ids.length) throw new Error('No books chosen')
      const works = await existingWorks(ids)
      const jobs: string[] = []
      for (const w of works) jobs.push((await services.queue.enqueue(WRITE_FILES_JOB, { workId: w.get('id') })).get('id') as string)
      res.status(202).json({ jobIds: jobs })
    })
  )

  // Matches many books in the background, each with the providers for its kind.
  r.post(
    '/metadata/match',
    ...guard,
    wrap(async (req, res) => {
      if (!services.queue) throw new Error('Job queue is not running')
      const ids = ((req.body?.workIds as unknown[]) ?? []).filter((x): x is string => typeof x === 'string' && UUID.test(x)).slice(0, 5000)
      if (!ids.length) throw new Error('No books chosen')
      const works = await existingWorks(ids)
      const jobs: string[] = []
      for (const w of works) jobs.push((await services.queue.enqueue('metadata.match-work', { workId: w.get('id') })).get('id') as string)
      // Which books were queued, so the caller can say which were not.
      res.status(202).json({ jobIds: jobs, workIds: works.map((w) => w.get('id') as string) })
    })
  )

  // The cover: a picture uploaded (sent as the request body), a web address, or back to automatic.
  const chosenCover = async (id: string) =>
    (await MetadataValue.findOne({ where: { entityType: 'work', entityId: id, field: 'coverUrl', source: USER_SOURCE } }))?.get('value')
  // Lists and the apps ask for the cover with the work's change time, so the new one shows at once.
  const touch = async (id: string) => {
    const work = await Work.findByPk(id)
    if (!work) throw new Error('Work not found')
    work.changed('updatedAt' as never, true)
    await work.save()
  }
  // Covers to pick from: those in and beside the files and those matched sources gave. With
  // ?search=1 every metadata source is asked too, which takes a few seconds.
  r.get(
    '/works/:id/covers',
    ...guard,
    wrap(async (req, res) => {
      const id = workId(req)
      const work = await loadWork(id)
      const found: CoverChoice[] = await coverChoices(id)
      const errors: { provider: string; error: string }[] = []
      if (req.query.search !== undefined && services.plugins) {
        const result = await matchBook(services.plugins, queryFor(work), providerOrder())
        errors.push(...result.errors)
        for (const c of result.candidates) {
          if (!c.coverUrl || !/^https?:\/\//i.test(c.coverUrl) || found.some((f) => f.url === c.coverUrl)) continue
          found.push({ id: `search:${found.length}`, from: c.provider, url: c.coverUrl })
        }
      }
      // Sources go by their plugins' names.
      const names = new Map<string, string>()
      for (const c of found) if (c.url && !names.has(c.from)) names.set(c.from, (await services.plugins?.manifestOf(c.from).catch(() => null))?.name ?? c.from)
      res.json({
        covers: found.slice(0, 60).map((c) => (c.url ? { ...c, from: names.get(c.from) } : { ...c, url: `/api/v2/works/${id}/covers/${encodeURIComponent(c.id)}` })),
        errors
      })
    })
  )
  r.get(
    '/works/:id/covers/:choice',
    ...guard,
    wrap(async (req, res) => {
      const picture = await choicePicture(workId(req), String(req.params.choice))
      if (!picture) return void res.status(404).json({ error: 'No cover' })
      // A picture beside the files is sent as it is: smaller copies are only made inside the cache folder.
      const cover = req.params.choice === 'beside' ? picture : await sizedCover(picture, Number(req.query.w) || 0)
      res.type(cover.type)
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.sendFile(cover.path, { dotfiles: 'allow', headers: { 'Cache-Control': 'private, max-age=600' } })
    })
  )
  r.put(
    '/works/:id/cover',
    ...guard,
    express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '15mb' }),
    wrap(async (req, res) => {
      const id = workId(req)
      if (!(await Work.findByPk(id, { attributes: ['id'] }))) throw new Error('Work not found')
      let value: string
      if (Buffer.isBuffer(req.body)) value = await saveUploadedCover(id, new Uint8Array(req.body))
      else if (typeof (req.body as { choice?: unknown } | undefined)?.choice === 'string') {
        // One of the book's own pictures (see /covers above), kept as if it had been uploaded.
        const picture = await choicePicture(id, (req.body as { choice: string }).choice)
        if (!picture) throw new Error('That cover is no longer there')
        value = await saveUploadedCover(id, new Uint8Array(await readFile(picture.path)))
      } else {
        const url = str((req.body as { url?: unknown } | undefined)?.url, 2000)
        if (!url || !/^https?:\/\//i.test(url)) throw new Error('Send a JPEG, PNG or WebP picture, or { "url": "https://…" }')
        value = url
      }
      const before = await chosenCover(id)
      await setOverride('work', id, 'coverUrl', value)
      if (before !== value) await forgetUploadedCover(before)
      await touch(id)
      res.json({ coverUrl: `/api/v2/works/${id}/cover?v=${Date.now().toString(36)}` })
    })
  )
  r.delete(
    '/works/:id/cover',
    ...guard,
    wrap(async (req, res) => {
      const id = workId(req)
      await forgetUploadedCover(await chosenCover(id))
      await clearOverride('work', id, 'coverUrl')
      await touch(id)
      res.status(204).end()
    })
  )

  return r
}

/** Which of these ids are books, looked up in chunks (MSSQL takes about 2,100 parameters a query). */
async function existingWorks(ids: string[]) {
  const found: Work[] = []
  for (let i = 0; i < ids.length; i += 500) found.push(...(await Work.findAll({ where: { id: { [Op.in]: ids.slice(i, i + 500) } }, attributes: ['id'] })))
  return found
}
