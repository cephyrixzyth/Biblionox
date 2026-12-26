import { randomUUID } from 'node:crypto'
import express, { type Request, type Response, type Router } from 'express'
import { accessFor, canSeeWork, requestAccess } from '../auth/access.js'
import { signInFrom } from '../auth/devices.js'
import { requireUser } from '../auth/index.js'
import { legacySignIn } from '../auth/legacy.js'
import { clearFailures, recordFailure, retryAfter } from '../auth/rate-limit.js'
import { recordProgress } from '../library/progress.js'
import { Edition, File, Holding, ImportMap, Library, ProgressEvent, User, Work } from '../model/index.js'
import { itemJson, legacyIds, listWorks, loadWork, partsOf, progressJson, resolveLibraryId, resolveWorkId } from './items.js'

/**
 * The legacy REST paths that existing mobile and desktop apps use, served from the new model,
 * so people keep listening while the new apps arrive. New features go in /api/v2 instead.
 */
export const COMPAT_SERVER_VERSION = '2.38.0'

interface Session {
  id: string
  userId: string
  workId: string
  itemId: string
  holdingId: string
  duration: number
  currentTime: number
  startedAt: number
}
const sessions = new Map<string, Session>()

async function libraryJson(lib: Library) {
  const map = await ImportMap.findOne({ where: { source: 'listening-room', sourceType: 'library', targetId: lib.get('id') } })
  const id = (map?.get('sourceId') as string) ?? (lib.get('id') as string)
  return {
    id,
    name: lib.get('name'),
    folders: ((lib.get('folders') as string[]) ?? []).map((p, i) => ({ id: `${id}-${i}`, fullPath: p, libraryId: id })),
    displayOrder: 0,
    icon: 'database',
    mediaType: lib.get('type') === 'podcasts' ? 'podcast' : 'book',
    provider: 'google',
    settings: {},
    createdAt: new Date(lib.get('createdAt') as Date).getTime(),
    lastUpdate: new Date(lib.get('updatedAt') as Date).getTime()
  }
}

async function userJson(user: User, token?: string) {
  // Only works this user has progress on.
  const works = await Work.findAll({
    attributes: ['id'],
    include: [
      {
        model: Edition,
        as: 'editions',
        attributes: [],
        required: true,
        include: [
          {
            model: Holding,
            as: 'holdings',
            attributes: [],
            required: true,
            include: [{ model: ProgressEvent, as: 'progressEvents', attributes: [], required: true, where: { userId: user.get('id') } }]
          }
        ]
      }
    ]
  })
  const progress = []
  for (const w of [...new Map(works.map((x) => [x.get('id') as string, x])).values()]) {
    const full = await loadWork(w.get('id') as string)
    const p = full && (await progressJson(user.get('id') as string, full))
    if (p) progress.push(p)
  }
  const role = user.get('role') as string
  const access = await accessFor(user)
  return {
    id: user.get('id'),
    username: user.get('username'),
    type: role === 'admin' ? 'admin' : role,
    token: token ?? null,
    mediaProgress: progress,
    seriesHideFromContinueListening: [],
    bookmarks: [],
    isActive: true,
    isLocked: false,
    permissions: {
      download: access.canDownload,
      update: role === 'admin',
      delete: role === 'admin',
      upload: role === 'admin',
      accessAllLibraries: access.libraryIds === null,
      accessAllTags: !access.hiddenTags.length,
      accessExplicitContent: access.maxAge == null
    },
    librariesAccessible: access.libraryIds ?? [],
    itemTagsSelected: []
  }
}

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response) => {
    fn(req, res).catch((err) => {
      console.error(err)
      if (!res.headersSent) res.status(500).send('Server error')
    })
  }

export function compatRouter(): Router {
  const root = express.Router()
  root.use(express.json({ limit: '1mb' }))

  root.get('/ping', (_req, res) => {
    res.json({ success: true })
  })

  root.get(
    '/status',
    wrap(async (_req, res) => {
      res.json({ isInit: (await User.count()) > 0, language: 'en-us', authMethods: ['local'], authFormData: {}, serverVersion: COMPAT_SERVER_VERSION })
    })
  )

  root.post(
    '/login',
    wrap(async (req, res) => {
      const { username, password } = (req.body ?? {}) as { username?: string; password?: string }
      const account = String(username ?? '')
      const wait = retryAfter(req, account)
      if (wait) return void res.status(429).setHeader('Retry-After', String(wait)).send('Too many tries. Wait a few minutes.')
      const user = await legacySignIn(account, password ?? '')
      if (!user) {
        recordFailure(req, account)
        res.status(401).send('Invalid username or password. With two-step sign-in on, use an API key as the password.')
        return
      }
      clearFailures(account)
      const token = await signInFrom(res, user, { method: 'password', req })
      const access = await accessFor(user)
      const first = (await Library.findAll({ order: [['createdAt', 'ASC']] })).find((l) => access.libraryIds === null || access.libraryIds.includes(l.get('id') as string))
      res.json({
        user: await userJson(user, token),
        userDefaultLibraryId: first ? (await libraryJson(first)).id : null,
        serverSettings: { version: COMPAT_SERVER_VERSION },
        ereaderDevices: []
      })
    })
  )

  const api = express.Router()
  // /api/v2 belongs to the new API, not this layer.
  api.use((req, _res, next) => (req.path.startsWith('/v2/') ? next('router') : next()))
  api.use(requireUser)
  // Libraries and items this person may not see don't exist, as far as these apps can tell.
  const visibleLibrary = async (req: Request, raw: string) => {
    const id = await resolveLibraryId(raw)
    const a = await requestAccess(req)
    return id && (a.libraryIds === null || a.libraryIds.includes(id)) ? id : null
  }
  const visibleWork = async (req: Request, raw: string) => {
    const id = await resolveWorkId(raw)
    return id && (await canSeeWork(await requestAccess(req), id)) ? id : null
  }

  api.get(
    '/me',
    wrap(async (req, res) => {
      res.json(await userJson(req.user!))
    })
  )

  api.get(
    '/libraries',
    wrap(async (req, res) => {
      const a = await requestAccess(req)
      const libs = (await Library.findAll({ order: [['createdAt', 'ASC']] })).filter((l) => a.libraryIds === null || a.libraryIds.includes(l.get('id') as string))
      res.json({ libraries: await Promise.all(libs.map(libraryJson)) })
    })
  )

  api.get(
    '/libraries/:id',
    wrap(async (req, res) => {
      const id = await visibleLibrary(req, String(req.params.id))
      const lib = id && (await Library.findByPk(id))
      if (!lib) return void res.status(404).send('Library not found')
      res.json(await libraryJson(lib))
    })
  )

  api.get(
    '/libraries/:id/items',
    wrap(async (req, res) => {
      const id = await visibleLibrary(req, String(req.params.id))
      if (!id) return void res.status(404).send('Library not found')
      const limit = Math.max(0, Number(req.query.limit ?? 0) || 0)
      const page = Math.max(0, Number(req.query.page ?? 0) || 0)
      const { total, works } = await listWorks(id, limit, page * limit, await requestAccess(req))
      const ids = new Map<string, string>()
      // One lookup per slice of works, not one per work.
      for (let i = 0; i < works.length; i += 200) for (const [k, v] of await legacyIds(works.slice(i, i + 200).map((w) => w.get('id') as string))) ids.set(k, v)
      res.json({ results: await Promise.all(works.map((w) => itemJson(w, ids.get(w.get('id') as string) ?? (w.get('id') as string)))), total, limit, page, mediaType: 'book' })
    })
  )

  api.get(
    '/items/:id',
    wrap(async (req, res) => {
      const workId = await visibleWork(req, String(req.params.id))
      const work = workId && (await loadWork(workId))
      if (!work) return void res.status(404).send('Item not found')
      const item = await itemJson(work)
      const include = String(req.query.include ?? '')
      res.json(include.includes('progress') ? { ...item, userMediaProgress: await progressJson(req.user!.get('id') as string, work) } : item)
    })
  )

  api.get(
    '/items/:id/file/:fileId',
    wrap(async (req, res) => {
      const workId = await visibleWork(req, String(req.params.id))
      const work = workId && (await loadWork(workId))
      if (!work) return void res.status(404).send('Item not found')
      const { audio, ebook } = partsOf(work)
      const files: File[] = [...(audio?.files ?? []), ...(ebook ? [ebook.file] : [])]
      const file = files.find((f) => f.get('id') === req.params.fileId)
      if (!file) return void res.status(404).send('File not found')
      // Only files that belong to this item are ever served; range requests are handled by sendFile.
      res.sendFile(file.get('path') as string, { dotfiles: 'allow' })
    })
  )

  api.get(
    '/items/:id/ebook',
    wrap(async (req, res) => {
      const workId = await visibleWork(req, String(req.params.id))
      const work = workId && (await loadWork(workId))
      const ebook = work && partsOf(work).ebook
      if (!ebook) return void res.status(404).send('No ebook')
      res.sendFile(ebook.file.get('path') as string, { dotfiles: 'allow' })
    })
  )

  api.post(
    '/items/:id/play',
    wrap(async (req, res) => {
      const workId = await visibleWork(req, String(req.params.id))
      const work = workId && (await loadWork(workId))
      const audio = work && partsOf(work).audio
      if (!work || !audio) return void res.status(404).send('Nothing to play')
      const item = await itemJson(work)
      const progress = await progressJson(req.user!.get('id') as string, work)
      const session: Session = {
        id: randomUUID(),
        userId: req.user!.get('id') as string,
        workId: work.get('id') as string,
        itemId: item.id,
        holdingId: audio.holding.get('id') as string,
        duration: item.media.duration,
        currentTime: progress?.currentTime ?? 0,
        startedAt: Date.now()
      }
      sessions.set(session.id, session)
      res.json({
        id: session.id,
        userId: session.userId,
        libraryId: item.libraryId,
        libraryItemId: item.id,
        bookId: work.get('id'),
        episodeId: null,
        mediaType: 'book',
        mediaMetadata: item.media.metadata,
        chapters: item.media.chapters,
        displayTitle: item.media.metadata.title,
        displayAuthor: item.media.metadata.authorName,
        coverPath: null,
        duration: session.duration,
        playMethod: 0,
        mediaPlayer: (req.body?.mediaPlayer as string) ?? 'unknown',
        deviceInfo: req.body?.deviceInfo ?? null,
        serverVersion: COMPAT_SERVER_VERSION,
        date: new Date().toISOString().slice(0, 10),
        dayOfWeek: new Date().toLocaleDateString('en-US', { weekday: 'long' }),
        timeListening: 0,
        startTime: session.currentTime,
        currentTime: session.currentTime,
        startedAt: session.startedAt,
        updatedAt: session.startedAt,
        audioTracks: item.media.tracks,
        libraryItem: item
      })
    })
  )

  const syncSession = async (req: Request, res: Response, close: boolean) => {
    const session = sessions.get(String(req.params.id))
    if (!session || session.userId !== req.user!.get('id')) return void res.status(404).send('Session not found')
    const currentTime = Number(req.body?.currentTime)
    if (Number.isFinite(currentTime)) {
      session.currentTime = currentTime
      await recordProgress({
        userId: session.userId,
        holdingId: session.holdingId,
        positionSec: currentTime,
        fraction: session.duration ? currentTime / session.duration : 0,
        finished: session.duration > 0 && currentTime >= session.duration - 5,
        device: 'legacy-app'
      })
    }
    if (close) sessions.delete(session.id)
    res.sendStatus(200)
  }
  api.post('/session/:id/sync', wrap((req, res) => syncSession(req, res, false)))
  api.post('/session/:id/close', wrap((req, res) => syncSession(req, res, true)))

  api.get(
    '/me/progress/:id',
    wrap(async (req, res) => {
      const workId = await visibleWork(req, String(req.params.id))
      const work = workId && (await loadWork(workId))
      const progress = work && (await progressJson(req.user!.get('id') as string, work))
      if (!progress) return void res.status(404).send('No progress')
      res.json(progress)
    })
  )

  api.patch(
    '/me/progress/:id',
    wrap(async (req, res) => {
      const workId = await visibleWork(req, String(req.params.id))
      const work = workId && (await loadWork(workId))
      if (!work) return void res.status(404).send('Item not found')
      const { audio, ebook } = partsOf(work)
      const b = (req.body ?? {}) as Record<string, unknown>
      const userId = req.user!.get('id') as string
      if (audio && (b.currentTime !== undefined || b.isFinished !== undefined || b.progress !== undefined)) {
        const duration = Number(b.duration) || audio.files.reduce((n, f) => n + Number(f.get('durationSec') ?? 0), 0)
        const currentTime = Number(b.currentTime ?? 0)
        await recordProgress({
          userId,
          holdingId: audio.holding.get('id') as string,
          positionSec: currentTime,
          fraction: b.isFinished ? 1 : Number(b.progress ?? (duration ? currentTime / duration : 0)),
          finished: !!b.isFinished,
          device: 'legacy-app'
        })
      }
      if (ebook && (b.ebookLocation !== undefined || b.ebookProgress !== undefined)) {
        await recordProgress({
          userId,
          holdingId: ebook.holding.get('id') as string,
          fraction: Number(b.ebookProgress ?? 0),
          locator: b.ebookLocation as string | undefined,
          finished: !!b.isFinished,
          device: 'legacy-app'
        })
      }
      res.json(await progressJson(userId, work))
    })
  )

  root.use('/api', api)
  return root
}
