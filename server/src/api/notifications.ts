import express, { type Request, type Response, type Router } from 'express'
import { Op } from 'sequelize'
import { requireUser } from '../auth/index.js'
import { CHANNEL_KINDS, Notification, NotificationChannel, NotificationPrefs, PushDevice, Setting, type ChannelKind } from '../model/index.js'
import { CHANNEL_FIELDS, maskedConfig, sealConfig } from '../notify/channels.js'
import { cleanPrefs, eventsFor, isNotifyEvent, NOTIFY_EVENTS, wants } from '../notify/events.js'
import { deliverToChannel, prefsOf, publish } from '../notify/index.js'
import { isPushToken, pushMode } from '../notify/push.js'
import { sendingEnabled } from '../sync/send.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const USER_CHANNELS = 'notifications.userChannels'

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response) => {
    fn(req, res).catch((err) => {
      if (err instanceof Error && err.name === 'BadInput') return void res.status(400).json({ error: err.message })
      console.error(err)
      if (!res.headersSent) res.status(500).json({ error: 'Server error' })
    })
  }
const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })

const noteJson = (n: Notification) => ({
  id: n.get('id'),
  event: n.get('event'),
  title: n.get('title'),
  body: n.get('body'),
  level: n.get('level'),
  link: n.get('link'),
  read: !!n.get('readAt'),
  at: n.get('createdAt')
})

const channelJson = (c: NotificationChannel) => ({
  id: c.get('id'),
  kind: c.get('kind'),
  name: c.get('name'),
  config: maskedConfig(c.get('kind') as ChannelKind, c.get('config') as Record<string, string>),
  events: c.get('events'),
  enabled: c.get('enabled'),
  lastSentAt: c.get('lastSentAt'),
  lastError: c.get('lastError')
})

/** Whether people other than admins may send copies to outside services (the server makes those requests). */
async function userChannelsAllowed() {
  return (await Setting.findByPk(USER_CHANNELS))?.get('value') === 'on'
}

/** The kinds of channel this person may add. Email goes to an address, not a server they name, so everyone may. */
async function kindsFor(role: string): Promise<ChannelKind[]> {
  const all = CHANNEL_KINDS.filter((k) => k !== 'email' || sendingEnabled())
  if (role === 'admin' || (await userChannelsAllowed())) return [...all]
  return all.filter((k) => k === 'email')
}

function cleanEvents(input: unknown, role: string): string[] | null {
  if (input == null) return null
  if (!Array.isArray(input)) throw bad('events must be a list')
  const allowed = eventsFor(role)
  return [...new Set(input.filter((e): e is string => isNotifyEvent(e) && allowed.includes(e)))]
}

/** /api/v2/notifications: the list, settings, channels and phones. */
export function notificationsRouter(): Router {
  const r = express.Router()
  r.use('/notifications', express.json({ limit: '100kb' }), requireUser)
  const me = (req: Request) => req.user!.get('id') as string
  const role = (req: Request) => req.user!.get('role') as string

  // The phone app registers its push token after sign-in, and removes it on sign-out.
  r.post(
    '/notifications/phones',
    wrap(async (req, res) => {
      const token = req.body?.token
      if (!isPushToken(token)) throw bad('A push token is needed')
      const platform = req.body?.platform === 'ios' ? 'ios' : 'android'
      const name = typeof req.body?.name === 'string' ? req.body.name.slice(0, 120) : null
      const existing = await PushDevice.findOne({ where: { token } })
      // A phone signed in as someone else now belongs to whoever signed in last.
      if (existing) {
        existing.set({ userId: me(req), platform, name: name ?? existing.get('name'), lastSeenAt: new Date() })
        await existing.save()
        return void res.json({ id: existing.get('id') })
      }
      const d = await PushDevice.create({ userId: me(req), token, platform, name, lastSeenAt: new Date() })
      res.status(201).json({ id: d.get('id') })
    })
  )

  r.delete(
    '/notifications/phones',
    wrap(async (req, res) => {
      const token = req.body?.token ?? req.query.token
      const id = req.query.id
      if (isPushToken(token)) await PushDevice.destroy({ where: { token, userId: me(req) } })
      else if (typeof id === 'string' && UUID.test(id)) await PushDevice.destroy({ where: { id, userId: me(req) } })
      res.status(204).end()
    })
  )

  r.get(
    '/notifications',
    wrap(async (req, res) => {
      const userId = me(req)
      const limit = Math.min(100, Math.max(0, Number(req.query.limit ?? 30) || 0))
      const where: Record<string | symbol, unknown> = { userId }
      if (req.query.unread === '1') where.readAt = null
      if (typeof req.query.before === 'string' && !Number.isNaN(Date.parse(req.query.before))) where.createdAt = { [Op.lt]: new Date(req.query.before) }
      const rows = limit ? await Notification.findAll({ where, order: [['createdAt', 'DESC'], ['id', 'DESC']], limit }) : []
      res.json({ notifications: rows.map(noteJson), unread: await Notification.count({ where: { userId, readAt: null } }) })
    })
  )

  // Marks some (ids) or all notifications read.
  r.post(
    '/notifications/read',
    wrap(async (req, res) => {
      const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).filter((i): i is string => typeof i === 'string' && UUID.test(i)) : null
      const where: Record<string, unknown> = { userId: me(req), readAt: null }
      if (ids) where.id = { [Op.in]: ids }
      await Notification.update({ readAt: new Date() }, { where })
      res.json({ unread: await Notification.count({ where: { userId: me(req), readAt: null } }) })
    })
  )

  r.delete(
    '/notifications/:id',
    wrap(async (req, res) => {
      const id = String(req.params.id)
      if (UUID.test(id)) await Notification.destroy({ where: { id, userId: me(req) } })
      res.status(204).end()
    })
  )

  // Clears the list (read ones only, unless all=1).
  r.delete(
    '/notifications',
    wrap(async (req, res) => {
      await Notification.destroy({ where: { userId: me(req), ...(req.query.all === '1' ? {} : { readAt: { [Op.ne]: null } }) } })
      res.status(204).end()
    })
  )

  // What this person can be told about, what they chose, and what they may set up.
  r.get(
    '/notifications/settings',
    wrap(async (req, res) => {
      const prefs = await prefsOf(me(req))
      const events = eventsFor(role(req)).map((e) => ({ event: e, audience: NOTIFY_EVENTS[e].audience, inApp: wants(prefs, 'inApp', e), push: wants(prefs, 'push', e) }))
      res.json({
        events,
        channelKinds: (await kindsFor(role(req))).map((k) => ({ kind: k, fields: Object.entries(CHANNEL_FIELDS[k]).map(([name, f]) => ({ name, ...f })) })),
        push: pushMode(),
        phones: (await PushDevice.findAll({ where: { userId: me(req) }, order: [['lastSeenAt', 'DESC']] })).map((d) => ({ id: d.get('id'), name: d.get('name'), platform: d.get('platform'), lastSeenAt: d.get('lastSeenAt') })),
        ...(role(req) === 'admin' ? { admin: { userChannels: await userChannelsAllowed() } } : {})
      })
    })
  )

  r.put(
    '/notifications/settings',
    wrap(async (req, res) => {
      const userId = me(req)
      if (req.body?.events) {
        const current = await prefsOf(userId)
        const next = cleanPrefs(
          {
            inApp: { ...current.inApp, ...((req.body.events as { inApp?: object }).inApp ?? {}) },
            push: { ...current.push, ...((req.body.events as { push?: object }).push ?? {}) }
          },
          role(req)
        )
        await NotificationPrefs.upsert({ userId, prefs: next, updatedAt: new Date() })
      }
      if (typeof req.body?.admin?.userChannels === 'boolean') {
        if (role(req) !== 'admin') return void res.status(403).json({ error: 'Admins only' })
        await Setting.upsert({ key: USER_CHANNELS, value: req.body.admin.userChannels ? 'on' : 'off' })
      }
      res.json({ ok: true })
    })
  )

  // Sends a test to everything this person has set up.
  r.post(
    '/notifications/test',
    wrap(async (req, res) => {
      await publish({ event: 'test', title: 'Test notification', body: 'Notifications from Biblionox reach you here.', userIds: [me(req)], link: '#/notifications' })
      res.status(202).json({ ok: true })
    })
  )

  r.get(
    '/notifications/channels',
    wrap(async (req, res) => {
      const rows = await NotificationChannel.findAll({ where: { userId: me(req) }, order: [['createdAt', 'ASC']] })
      res.json({ channels: rows.map(channelJson) })
    })
  )

  r.post(
    '/notifications/channels',
    wrap(async (req, res) => {
      const kind = req.body?.kind as ChannelKind
      if (!(await kindsFor(role(req))).includes(kind)) return void res.status(403).json({ error: 'You cannot add this kind of channel' })
      const name = typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim().slice(0, 120) : kind
      const channel = await NotificationChannel.create({
        userId: me(req),
        kind,
        name,
        config: await sealConfig(kind, req.body?.config),
        events: cleanEvents(req.body?.events, role(req)),
        enabled: req.body?.enabled !== false
      })
      res.status(201).json(channelJson(channel))
    })
  )

  const own = async (req: Request) => {
    const id = String(req.params.id)
    return UUID.test(id) ? NotificationChannel.findOne({ where: { id, userId: me(req) } }) : null
  }

  r.put(
    '/notifications/channels/:id',
    wrap(async (req, res) => {
      const c = await own(req)
      if (!c) return void res.status(404).json({ error: 'Not found' })
      const kind = c.get('kind') as ChannelKind
      if (req.body?.config !== undefined) {
        if (!(await kindsFor(role(req))).includes(kind)) return void res.status(403).json({ error: 'You cannot change this kind of channel' })
        c.set('config', await sealConfig(kind, req.body.config, c.get('config') as Record<string, string>))
      }
      if (typeof req.body?.name === 'string' && req.body.name.trim()) c.set('name', req.body.name.trim().slice(0, 120))
      if (req.body?.events !== undefined) c.set('events', cleanEvents(req.body.events, role(req)))
      if (typeof req.body?.enabled === 'boolean') c.set('enabled', req.body.enabled)
      await c.save()
      res.json(channelJson(c))
    })
  )

  r.delete(
    '/notifications/channels/:id',
    wrap(async (req, res) => {
      const c = await own(req)
      if (c) await c.destroy()
      res.status(204).end()
    })
  )

  // Sends a test through one channel now and reports what the far end said.
  r.post(
    '/notifications/channels/:id/test',
    wrap(async (req, res) => {
      const c = await own(req)
      if (!c) return void res.status(404).json({ error: 'Not found' })
      try {
        await deliverToChannel(c.get('id') as string, { event: 'test', title: 'Test notification', body: 'Notifications from Biblionox reach you here.', level: 'info', url: null, at: new Date().toISOString() })
        res.json({ ok: true })
      } catch (err) {
        res.status(502).json({ ok: false, error: (err as Error).message })
      }
    })
  )

  return r
}
