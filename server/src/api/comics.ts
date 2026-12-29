import { aboutInLanguage } from '../i18n/about.js'
import type { BrowsePage, SourceChapter, SourceSeries } from '@biblionox/sdk'
import express, { type Request, type Router } from 'express'
import { Op } from 'sequelize'
import { requireUser } from '../auth/index.js'
import { requestAccess } from '../auth/access.js'
import { needLibrary, ratedOnly, visibleComicFollows } from '../auth/listed.js'
import { arcJson, createArc, listArcs, removeArc, setArcWorks, updateArc } from '../comics/arcs.js'
import { coverPath, fetchCover } from '../comics/covers.js'
import { exportCbl, importCbl, previewCbl } from '../comics/cbl.js'
import {
  chaptersOf,
  createComicFollow,
  followJson,
  globalGroups,
  removeComicFollow,
  saveGlobalGroups,
  updateComicFollow
} from '../comics/follow.js'
import { COMIC_CHECK_JOB, queueChapters } from '../comics/jobs.js'
import { readChapterNumber } from '../comics/numbers.js'
import { isoWeek, pullList } from '../comics/pull-list.js'
import { callSource, cataloguesOf, extensionsOf, manageExtension, saveSource, sourceJson, sourceTypes, testSource } from '../comics/sources.js'
import { ComicChapter, ComicFollow, ComicListSource, SourceConnection, type FollowInfo } from '../model/index.js'
import type { V2Services } from './v2.js'
import { adminOnly, memberOnly, wrap } from './util.js'

export function comicsRouter(services: V2Services): Router {
  const r = express.Router()
  const read = [express.json({ limit: '1mb' }), requireUser]
  const member = [...read, memberOnly]
  const admin = [...read, adminOnly]
  const host = () => {
    if (!services.plugins) throw new Error('Plugins are not available')
    return services.plugins
  }
  const queue = () => {
    if (!services.queue) throw new Error('Job queue is not running')
    return services.queue
  }
  const source = async (id: string) => {
    const c = await SourceConnection.findByPk(id)
    if (!c) throw new Error('Source not found')
    return c
  }
  const follow = async (req: Request) => {
    const f = await ComicFollow.findByPk(String(req.params.id))
    if (!f || !(await visibleComicFollows(await requestAccess(req), [f])).length) throw new Error('Followed series not found')
    return f
  }
  // Nothing at a source carries an age rating, so accounts that only see rated books can't look there.
  const sourcesAllowed = async (req: Request) => {
    if (ratedOnly(await requestAccess(req))) throw new Error("Comic sources have no age ratings, so this account can't browse them")
  }
  const withCover = <T extends { coverUrl?: string | null }>(connectionId: string, s: T) => ({ ...s, coverUrl: coverPath(connectionId, s.coverUrl) })
  const followOut = async (f: ComicFollow) => {
    const json = await followJson(f)
    return { ...json, info: { ...json.info, coverUrl: coverPath(json.connectionId, json.info.coverUrl) } }
  }
  const ids = (req: Request) => {
    const list = req.body?.ids
    if (!Array.isArray(list) || !list.length || list.some((x) => typeof x !== 'string')) throw new Error('Send the chapter ids as a list')
    return list as string[]
  }
  /** The chapters asked for, without those of series this person can't see. */
  const chapterIds = async (req: Request) => {
    const asked = ids(req)
    const access = await requestAccess(req)
    if (access.unrestricted) return asked
    const follows = await visibleComicFollows(access, await ComicFollow.findAll())
    return (await ComicChapter.findAll({ where: { id: { [Op.in]: asked }, followId: { [Op.in]: follows.map((f) => f.get('id') as string) } }, attributes: ['id'] })).map((c) => c.get('id') as string)
  }

  // ---- Sources ----

  r.get(
    '/comics/source-types',
    ...admin,
    wrap(async (req, res) => res.json(aboutInLanguage(req, { types: await sourceTypes() })))
  )

  r.get(
    '/comics/sources',
    ...read,
    wrap(async (_req, res) => {
      const list = await SourceConnection.findAll({ order: [['priority', 'ASC'], ['name', 'ASC']] })
      res.json({ sources: await Promise.all(list.map(sourceJson)) })
    })
  )

  r.post(
    '/comics/sources',
    ...admin,
    wrap(async (req, res) => res.status(201).json(await sourceJson(await saveSource(req.body ?? {}))))
  )

  r.put(
    '/comics/sources/:id',
    ...admin,
    wrap(async (req, res) => res.json(await sourceJson(await saveSource(req.body ?? {}, String(req.params.id)))))
  )

  r.delete(
    '/comics/sources/:id',
    ...admin,
    wrap(async (req, res) => {
      const c = await source(String(req.params.id))
      const follows = await ComicFollow.findAll({ where: { connectionId: c.get('id') }, attributes: ['id'] })
      const sequelize = c.sequelize
      for (const f of follows) await removeComicFollow(sequelize, f.get('id') as string)
      await c.destroy()
      res.json({ removed: true, follows: follows.length })
    })
  )

  r.post(
    '/comics/sources/:id/test',
    ...admin,
    wrap(async (req, res) => res.json(await testSource(host(), await source(String(req.params.id)))))
  )

  r.get(
    '/comics/sources/:id/catalogues',
    ...read,
    wrap(async (req, res) => {
      const c = await source(String(req.params.id))
      const list = await cataloguesOf(host(), c)
      res.json({ catalogues: list.map((cat) => ({ ...cat, iconUrl: coverPath(c.get('id') as string, cat.iconUrl) })) })
    })
  )

  r.get(
    '/comics/sources/:id/extensions',
    ...admin,
    wrap(async (req, res) => {
      const c = await source(String(req.params.id))
      const list = await extensionsOf(host(), c)
      res.json({ supported: list !== null, extensions: (list ?? []).map((e) => ({ ...e, iconUrl: coverPath(c.get('id') as string, e.iconUrl) })) })
    })
  )

  r.post(
    '/comics/sources/:id/extensions/:ext',
    ...admin,
    wrap(async (req, res) => {
      const c = await source(String(req.params.id))
      res.json({ extension: await manageExtension(host(), c, String(req.params.ext), req.body?.action) })
    })
  )

  r.get(
    '/comics/sources/:id/browse',
    ...read,
    wrap(async (req, res) => {
      await sourcesAllowed(req)
      const c = await source(String(req.params.id))
      const catalogue = String(req.query.catalogue ?? '')
      if (!catalogue) throw new Error('Pick a catalogue')
      const mode = String(req.query.mode ?? 'popular') as 'popular' | 'latest' | 'search'
      if (!['popular', 'latest', 'search'].includes(mode)) throw new Error('Browse mode must be popular, latest or search')
      const q = String(req.query.q ?? '').trim()
      if (mode === 'search' && !q) throw new Error('Type something to search for')
      const page = Math.max(1, Math.min(500, Number(req.query.page ?? 1) || 1))
      const allowed = await cataloguesOf(host(), c)
      if (!allowed.some((cat) => cat.id === catalogue)) throw new Error('That catalogue is not available')
      const result = await callSource<BrowsePage>(host(), c, 'browse', { catalogue, mode, query: q || undefined, page })
      const followed = new Map(
        (await visibleComicFollows(await requestAccess(req), await ComicFollow.findAll({ where: { connectionId: c.get('id'), catalogueId: catalogue } }))).map((f) => [f.get('seriesKey') as string, f.get('id') as string])
      )
      res.json({
        items: (result?.items ?? []).filter((s) => s?.key && s.title).map((s) => ({ ...withCover(c.get('id') as string, s), followId: followed.get(s.key) ?? null })),
        hasMore: !!result?.hasMore,
        page
      })
    })
  )

  /** One series at a source, with its chapter list, before following it. */
  r.get(
    '/comics/sources/:id/series',
    ...read,
    wrap(async (req, res) => {
      await sourcesAllowed(req)
      const c = await source(String(req.params.id))
      const catalogue = String(req.query.catalogue ?? '')
      const key = String(req.query.key ?? '')
      if (!catalogue || !key) throw new Error('Pick a series')
      const [details, chapters] = await Promise.all([
        callSource<SourceSeries>(host(), c, 'series', catalogue, key),
        callSource<SourceChapter[]>(host(), c, 'chapters', catalogue, key)
      ])
      const [f] = await visibleComicFollows(await requestAccess(req), await ComicFollow.findAll({ where: { connectionId: c.get('id'), catalogueId: catalogue, seriesKey: key } }))
      res.json({
        series: withCover(c.get('id') as string, details),
        chapters: (chapters ?? [])
          .map((ch) => {
            const n = readChapterNumber(ch.name ?? '', ch.number)
            return { key: ch.key, name: ch.name, number: n.number ?? null, numberText: n.text ?? null, volume: ch.volume ?? n.volume ?? null, scanlator: ch.scanlator ?? null, uploadedAt: ch.uploadedAt ?? null }
          })
          .sort((a, b) => (b.number ?? -1) - (a.number ?? -1)),
        followId: (f?.get('id') as string | undefined) ?? null
      })
    })
  )

  r.get(
    '/comics/covers/:token',
    // The token is a capability handed out with a source's answer; it needs no sign-in, so <img> works.
    wrap(async (req, res) => {
      const cover = await fetchCover(host(), String(req.params.token))
      if (!cover) return void res.status(404).end()
      res.set({ 'Content-Type': cover.mime, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' })
      res.send(cover.data)
    })
  )

  // ---- Followed series ----

  r.get(
    '/comics/follows',
    ...read,
    wrap(async (req, res) => {
      const list = await visibleComicFollows(await requestAccess(req), await ComicFollow.findAll({ order: [['title', 'ASC']] }))
      res.json({ follows: await Promise.all(list.map(followOut)) })
    })
  )

  r.post(
    '/comics/follows',
    ...member,
    wrap(async (req, res) => {
      const b = req.body ?? {}
      const access = await requestAccess(req)
      await sourcesAllowed(req)
      needLibrary(access, b.libraryId)
      const f = await createComicFollow(host(), {
        connectionId: String(b.connectionId ?? ''),
        catalogueId: String(b.catalogueId ?? ''),
        seriesKey: String(b.seriesKey ?? ''),
        libraryId: b.libraryId ?? null,
        monitor: b.monitor,
        groups: b.groups,
        smartChecks: b.smartChecks,
        createdBy: req.user!.get('id') as string
      })
      if (!(await visibleComicFollows(access, [f])).length) return void res.status(403).json({ error: "This account's limits hide that series" })
      const job = services.queue ? await queue().enqueue(COMIC_CHECK_JOB, { followId: f.get('id') }) : null
      res.status(201).json({ follow: await followOut(f), jobId: job })
    })
  )

  r.get(
    '/comics/follows/:id',
    ...read,
    wrap(async (req, res) => {
      const f = await follow(req)
      res.json({ follow: await followOut(f), chapters: await chaptersOf(f.get('id') as string, await requestAccess(req)) })
    })
  )

  r.put(
    '/comics/follows/:id',
    ...member,
    wrap(async (req, res) => {
      const b = req.body ?? {}
      await follow(req)
      needLibrary(await requestAccess(req), b.libraryId)
      const f = await updateComicFollow(String(req.params.id), { libraryId: b.libraryId, monitor: b.monitor, groups: b.groups, smartChecks: b.smartChecks })
      res.json({ follow: await followOut(f) })
    })
  )

  r.delete(
    '/comics/follows/:id',
    ...member,
    wrap(async (req, res) => {
      const f = await follow(req)
      await removeComicFollow(f.sequelize, f.get('id') as string)
      res.json({ removed: true })
    })
  )

  r.post(
    '/comics/follows/:id/check',
    ...member,
    wrap(async (req, res) => {
      const f = await follow(req)
      res.status(202).json({ jobId: await queue().enqueue(COMIC_CHECK_JOB, { followId: f.get('id') }) })
    })
  )

  r.post(
    '/comics/chapters/download',
    ...member,
    wrap(async (req, res) => res.json({ queued: await queueChapters(queue(), await chapterIds(req)) }))
  )

  r.post(
    '/comics/chapters/ignore',
    ...member,
    wrap(async (req, res) => {
      const [n] = await ComicChapter.update({ status: 'ignored', reason: null }, { where: { id: { [Op.in]: await chapterIds(req) }, status: { [Op.notIn]: ['queued', 'downloading', 'downloaded'] } } })
      res.json({ ignored: n })
    })
  )

  r.post(
    '/comics/chapters/unignore',
    ...member,
    wrap(async (req, res) => {
      const [n] = await ComicChapter.update({ status: 'new', reason: null }, { where: { id: { [Op.in]: await chapterIds(req) }, status: 'ignored' } })
      res.json({ restored: n })
    })
  )

  // ---- Scanlator preferences for every series ----

  r.get(
    '/comics/groups',
    ...read,
    wrap(async (_req, res) => res.json({ groups: await globalGroups() }))
  )

  r.put(
    '/comics/groups',
    ...admin,
    wrap(async (req, res) => res.json({ groups: await saveGlobalGroups(req.body?.groups ?? req.body) }))
  )

  // ---- Pull list ----

  r.get(
    '/comics/pull-list',
    ...read,
    wrap(async (req, res) => {
      const week = typeof req.query.week === 'string' && req.query.week ? req.query.week : isoWeek(new Date())
      const list = await pullList(await requestAccess(req), week)
      const covers = new Map((await ComicFollow.findAll({ attributes: ['id', 'connectionId', 'info'] })).map((f) => [f.get('id') as string, f]))
      res.json({
        ...list,
        chapters: list.chapters.map((c) => {
          const f = covers.get(c.followId)
          return { ...c, coverUrl: f ? coverPath(f.get('connectionId') as string, (f.get('info') as FollowInfo).coverUrl) : null }
        })
      })
    })
  )

  // ---- Story arcs ----

  r.post('/comics/arcs/cbl/preview', ...member, wrap(async (req, res) => {
    res.json(await previewCbl(req.body?.xml, await requestAccess(req)))
  }))

  r.post('/comics/arcs/cbl', ...member, wrap(async (req, res) => {
    const access = await requestAccess(req)
    const result = await importCbl(req.body?.xml, req.body?.selections, access)
    res.status(result.created ? 201 : 200).json(await arcJson(result.id, access))
  }))

  r.get('/comics/arcs/:id/cbl', ...read, wrap(async (req, res) => {
    const xml = await exportCbl(String(req.params.id), await requestAccess(req))
    if (xml === null) return void res.status(404).json({ error: 'Story arc not found' })
    res.attachment('reading-list.cbl').type('application/xml').send(xml)
  }))

  r.get('/comics/arcs/:id/cbl/source', ...member, wrap(async (req, res) => {
    const access = await requestAccess(req)
    const source = access.kidsMode ? null : await ComicListSource.findOne({ where: { arcId: String(req.params.id), userId: access.userId } })
    if (!source) return void res.status(404).json({ error: 'Source list not found' })
    res.set('Cache-Control', 'private, no-store').attachment('original-reading-list.cbl').type('application/xml').send(source.get('xml'))
  }))

  r.get(
    '/comics/arcs',
    ...read,
    wrap(async (req, res) => res.json({ arcs: await listArcs(await requestAccess(req)) }))
  )

  r.post(
    '/comics/arcs',
    ...member,
    wrap(async (req, res) => {
      const access = await requestAccess(req)
      const arc = await createArc(req.body ?? {})
      if (Array.isArray(req.body?.workIds)) await setArcWorks(arc.sequelize, arc.get('id') as string, req.body.workIds, access)
      res.status(201).json(await arcJson(arc.get('id') as string, access))
    })
  )

  r.get(
    '/comics/arcs/:id',
    ...read,
    wrap(async (req, res) => res.json(await arcJson(String(req.params.id), await requestAccess(req))))
  )

  r.put(
    '/comics/arcs/:id',
    ...member,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const access = await requestAccess(req)
      if (!access.unrestricted && !(await arcJson(id, access)).canEdit) return void res.status(403).json({ error: 'Some issues in this arc are unavailable to this account' })
      const arc = await updateArc(id, req.body ?? {})
      if (Array.isArray(req.body?.workIds)) await setArcWorks(arc.sequelize, id, req.body.workIds, access)
      res.json(await arcJson(id, access))
    })
  )

  r.delete(
    '/comics/arcs/:id',
    ...member,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const access = await requestAccess(req)
      if (!access.unrestricted && !(await arcJson(id, access)).canEdit) return void res.status(403).json({ error: 'Some issues in this arc are unavailable to this account' })
      await removeArc(SourceConnection.sequelize!, id)
      res.json({ removed: true })
    })
  )

  return r
}
