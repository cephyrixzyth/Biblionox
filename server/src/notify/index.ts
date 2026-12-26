import { accessFor, canSeeWork } from '../auth/access.js'
import type { Notifier } from '@biblionox/sdk'
import { Op } from 'sequelize'
import type { JobQueue } from '../jobs/queue.js'
import { Notification, NotificationChannel, NotificationPrefs, PushDevice, User, UserPreferences, type ChannelKind } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { sendThrough, type Message } from './channels.js'
import { NOTIFY_EVENTS, wants, type NotifyEvent, type NotifyPrefs } from './events.js'
import { sendPush } from './push.js'
import { inLanguage, jobName, say, type Text } from '../i18n/index.js'

export const DELIVER_JOB = 'notify.deliver'
export const PUSH_JOB = 'notify.push'

let queue: JobQueue | undefined
let host: PluginHost | undefined

/** Set at startup. Without a queue (tests, the CLI) copies are sent straight away. */
export function configureNotifications(options: { queue?: JobQueue; host?: PluginHost }) {
  queue = options.queue
  host = options.host
}

export interface Publish {
  event: NotifyEvent
  title: Text
  body?: Text | null
  level?: 'info' | 'warning' | 'error'
  /** A path in the web app, such as "#/work/<id>". The phone app maps it to its own screens. */
  link?: string | null
  /** Who gets it, for events about one person; otherwise the event's audience decides. */
  userIds?: string[]
  /** The book it is about: people who may not see that book don't hear about it. */
  workId?: string
}

export async function prefsOf(userId: string): Promise<NotifyPrefs> {
  const row = await NotificationPrefs.findByPk(userId)
  return { inApp: {}, push: {}, ...((row?.get('prefs') as NotifyPrefs | undefined) ?? {}) }
}

async function recipients(p: Publish): Promise<User[]> {
  if (p.userIds) return p.userIds.length ? User.findAll({ where: { id: { [Op.in]: [...new Set(p.userIds)] } } }) : []
  const audience = NOTIFY_EVENTS[p.event].audience
  if (audience === 'admins') return User.findAll({ where: { role: 'admin' } })
  if (audience === 'everyone') return User.findAll()
  return []
}

export function absoluteLink(link: string | null | undefined): string | null {
  if (!link) return null
  if (/^https?:\/\//.test(link)) return link
  const base = process.env.PUBLIC_URL?.replace(/\/+$/, '')
  return base ? `${base}/${link.replace(/^\//, '')}` : null
}

async function dispatch(type: string, payload: Record<string, unknown>) {
  if (queue) {
    await queue.enqueue(type, payload)
    return
  }
  try {
    if (type === DELIVER_JOB) await deliverToChannel(payload.channelId as string, payload.message as Message)
    else await sendPush(payload.tokens as string[], payload.message as Message & { link: string | null })
  } catch {
    // Best effort without a queue; the channel keeps the error.
  }
}

/**
 * Tells the people an event is for: a row in each one's notification list, a push to their
 * phones and a copy to each channel they set up, as their settings say. Plugin notifiers hear
 * admin events too. Never throws: a notification failing must not undo the work it reports.
 */
export async function publish(p: Publish, pluginHost: PluginHost | undefined = host): Promise<number> {
  let told = 0
  try {
    const at = new Date().toISOString()
    // Each person reads it in the language they chose for the app.
    const written = (locale: string | null): Message => ({ event: p.event, title: inLanguage(p.title, locale).slice(0, 255), body: p.body ? inLanguage(p.body, locale) : null, level: p.level ?? 'info', url: absoluteLink(p.link), at })
    for (const user of await recipients(p)) {
      const userId = user.get('id') as string
      const role = user.get('role') as string
      if (user.get('disabled')) continue
      if (p.workId && !(await canSeeWork(await accessFor(user), p.workId))) continue
      if (NOTIFY_EVENTS[p.event].audience === 'admins' && role !== 'admin' && !p.userIds) continue
      const prefs = await prefsOf(userId)
      const message = written(((await UserPreferences.findByPk(userId, { attributes: ['userId', 'locale'] }))?.get('locale') as string | null) ?? null)
      if (wants(prefs, 'inApp', p.event)) await Notification.create({ userId, event: p.event, title: message.title, body: message.body, level: message.level, link: p.link ?? null })
      if (wants(prefs, 'push', p.event)) {
        const tokens = (await PushDevice.findAll({ where: { userId } })).map((d) => d.get('token') as string)
        if (tokens.length) {
          const unread = await Notification.count({ where: { userId, readAt: null } })
          await dispatch(PUSH_JOB, { tokens, message: { ...message, link: p.link ?? null, unread } })
        }
      }
      const channels = await NotificationChannel.findAll({ where: { userId, enabled: true } })
      for (const c of channels) {
        const events = c.get('events') as string[] | null
        if (p.event !== 'test' && events && !events.includes(p.event)) continue
        await dispatch(DELIVER_JOB, { channelId: c.get('id'), message })
      }
      told++
    }
    if (pluginHost && NOTIFY_EVENTS[p.event].audience === 'admins' && !p.userIds) {
      const message = written(null)
      const plain: Parameters<Notifier['notify']>[0] = { title: message.title, body: message.body ?? '', level: message.level }
      for (const id of await pluginHost.providers('notifier')) {
        try {
          await pluginHost.invoke(id, 'notifier', 'notify', [plain])
        } catch {
          // One notifier failing doesn't stop the rest.
        }
      }
    }
  } catch (err) {
    console.error('Notification failed', err)
  }
  return told
}

export async function deliverToChannel(channelId: string, message: Message) {
  const channel = await NotificationChannel.findByPk(channelId)
  if (!channel || !channel.get('enabled')) return
  try {
    const owner = await User.findByPk(channel.get('userId') as string, { attributes: ['role'] })
    await sendThrough(channel.get('kind') as ChannelKind, channel.get('config') as Record<string, string>, message, { allowPrivate: owner?.get('role') === 'admin' })
    channel.set({ lastSentAt: new Date(), lastError: null })
    await channel.save()
  } catch (err) {
    channel.set('lastError', (err as Error).message.slice(0, 500))
    await channel.save()
    throw err
  }
}

/** The delivery jobs, plus a notice to admins whenever any other job fails for good. */
export function defineNotifyJobs(q: JobQueue) {
  q.define<{ channelId: string; message: Message }, Record<string, never>>(DELIVER_JOB, {
    maxAttempts: 4,
    backoff: (n) => 30_000 * 2 ** (n - 1),
    stages: [{ name: 'send', run: (ctx) => deliverToChannel(ctx.payload.channelId, ctx.payload.message) }]
  })
  q.define<{ tokens: string[]; message: Message & { link: string | null } }, { accepted?: number }>(PUSH_JOB, {
    maxAttempts: 3,
    backoff: (n) => 30_000 * 2 ** (n - 1),
    stages: [
      {
        name: 'push',
        async run(ctx) {
          ctx.state.accepted = await sendPush(ctx.payload.tokens, ctx.payload.message)
        }
      }
    ]
  })
}

/** Admins hear about jobs that failed for good (not about notification jobs, to avoid a loop). */
export function watchFailedJobs(q: JobQueue) {
  q.on('failed', (id: string, error: string) => {
    void (async () => {
      const { Job } = await import('../model/index.js')
      const job = await Job.findByPk(id)
      const type = (job?.get('type') as string | undefined) ?? 'job'
      if (type.startsWith('notify.')) return
      await publish({ event: 'job.failed', title: say('A background job failed: {job}', { job: jobName(type) }), body: error, level: 'error', link: '#/admin' })
    })().catch(() => undefined)
  })
}
