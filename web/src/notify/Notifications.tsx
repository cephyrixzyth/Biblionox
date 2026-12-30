import type { AppNotification, ChannelKind, NotifyChannel, NotifyEvent, NotifySettings } from '@biblionox/api-client'
import { Bell } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useApp } from '../context'
import { t, type StringKey } from '../i18n'
import { href, navigate } from '../router'
import { Notice, Section, useAction, useLoad } from '../tools/ui'

const POLL_MS = 60_000
const ALERTS_KEY = 'biblionox.desktopAlerts'

const eventLabel = (e: NotifyEvent) => t(`notify.event.${e}` as StringKey)

/** The bell in the top bar: unread count, checked every minute, with optional desktop alerts while the app is open. */
export function NotificationBell() {
  const { client } = useApp()
  const [unread, setUnread] = useState(0)
  const newest = useRef<string | null>(null)

  useEffect(() => {
    let live = true
    const check = async () => {
      try {
        const r = await client.notifications({ limit: 1, unread: true })
        if (!live) return
        setUnread(r.unread)
        const top = r.notifications[0]
        if (top && newest.current && top.id !== newest.current && localStorage.getItem(ALERTS_KEY) === 'on' && 'Notification' in window && Notification.permission === 'granted') {
          const n = new Notification(top.title, { body: top.body ?? undefined, tag: top.id })
          n.onclick = () => {
            window.focus()
            if (top.link) navigate(top.link)
          }
        }
        if (top) newest.current = top.id
        else newest.current ??= ''
      } catch {
        // Offline: try again next time.
      }
    }
    void check()
    const timer = setInterval(check, POLL_MS)
    const onSeen = () => void check()
    window.addEventListener('biblionox:notifications', onSeen)
    return () => {
      live = false
      clearInterval(timer)
      window.removeEventListener('biblionox:notifications', onSeen)
    }
  }, [client])

  const label = unread ? t('notify.bellUnread', { count: unread }) : t('notify.bell')
  return (
    <a className="bell" href={href.page('notifications')} aria-label={label} title={label}>
      <Bell size={20} strokeWidth={1.8} aria-hidden="true" />
      {unread > 0 && (
        <span className="bell-count" aria-hidden="true">
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </a>
  )
}

const changed = () => window.dispatchEvent(new Event('biblionox:notifications'))

export function NotificationsPage() {
  const [tab, setTab] = useState<'list' | 'settings'>('list')
  return (
    <>
      <div className="tabs" role="tablist" aria-label={t('notify.title')}>
        <button role="tab" aria-selected={tab === 'list'} onClick={() => setTab('list')}>
          {t('notify.tab.list')}
        </button>
        <button role="tab" aria-selected={tab === 'settings'} onClick={() => setTab('settings')}>
          {t('notify.tab.settings')}
        </button>
      </div>
      {tab === 'list' ? <NotificationList /> : <NotificationSettings />}
    </>
  )
}

function NotificationList() {
  const { client } = useApp()
  const [items, setItems] = useState<AppNotification[] | null>(null)
  const [more, setMore] = useState(false)
  const action = useAction()

  const load = async (before?: string) => {
    const r = await client.notifications({ limit: 30, before })
    setItems((old) => (before ? [...(old ?? []), ...r.notifications] : r.notifications))
    setMore(r.notifications.length === 30)
  }
  useEffect(() => {
    void load()
  }, [client])

  const open = async (n: AppNotification) => {
    if (!n.read) {
      await client.markNotificationsRead([n.id])
      changed()
    }
    if (n.link) navigate(n.link)
    else setItems((l) => l?.map((x) => (x.id === n.id ? { ...x, read: true } : x)) ?? null)
  }

  return (
    <Section title={t('notify.listTitle')}>
      <div className="row">
        <button
          disabled={action.busy || !items?.some((n) => !n.read)}
          onClick={() =>
            action.run(async () => {
              await client.markNotificationsRead()
              setItems((l) => l?.map((n) => ({ ...n, read: true })) ?? null)
              changed()
            })
          }
        >
          {t('notify.markAll')}
        </button>
        <button
          disabled={action.busy || !items?.some((n) => n.read)}
          onClick={() =>
            action.run(async () => {
              await client.clearNotifications()
              setItems((l) => l?.filter((n) => !n.read) ?? null)
            })
          }
        >
          {t('notify.clearRead')}
        </button>
      </div>
      <Notice message={action.message} />
      {items && !items.length && <p>{t('notify.empty')}</p>}
      <ul className="notify-list">
        {items?.map((n) => (
          <li key={n.id} className={`${n.read ? 'read' : 'unread'} level-${n.level}`}>
            <button className="link notify-open" onClick={() => void open(n)}>
              <strong>{n.title}</strong>
              {!n.read && <span className="sr-only"> {t('notify.unread')}</span>}
              {n.body && <span className="notify-body">{n.body}</span>}
              <span className="muted">
                {eventLabel(n.event)} · {new Date(n.at).toLocaleString()}
              </span>
            </button>
            <button
              aria-label={t('notify.delete', { title: n.title })}
              onClick={() =>
                action.run(async () => {
                  await client.deleteNotification(n.id)
                  setItems((l) => l?.filter((x) => x.id !== n.id) ?? null)
                  changed()
                })
              }
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      {more && items && <button onClick={() => void load(items[items.length - 1].at)}>{t('library.loadMore')}</button>}
    </Section>
  )
}

function NotificationSettings() {
  const { client } = useApp()
  const { data, reload, error } = useLoad(() => client.notificationSettings())
  const action = useAction()
  const [alerts, setAlerts] = useState(() => localStorage.getItem(ALERTS_KEY) === 'on')
  // Ticks show at once; the server is told in the background and a failure puts them back.
  const [events, setEvents] = useState<NotifySettings['events'] | null>(null)
  useEffect(() => setEvents(data?.events ?? null), [data])

  if (error) return <p role="alert">{error}</p>
  if (!data || !events) return <p aria-busy="true">{t('reader.loading')}</p>

  const toggle = (where: 'inApp' | 'push', event: NotifyEvent, on: boolean) => {
    setEvents((list) => list?.map((e) => (e.event === event ? { ...e, [where]: on } : e)) ?? null)
    void action.run(async () => {
      try {
        await client.updateNotificationSettings({ events: { [where]: { [event]: on } } })
      } catch (err) {
        reload()
        throw err
      }
    })
  }

  return (
    <>
      <Section title={t('notify.events')}>
        <table className="notify-events">
          <thead>
            <tr>
              <th scope="col">{t('notify.event')}</th>
              <th scope="col">{t('notify.inApp')}</th>
              <th scope="col">{t('notify.push')}</th>
            </tr>
          </thead>
          <tbody>
            {events.map((e) => (
              <tr key={e.event}>
                <th scope="row">{eventLabel(e.event)}</th>
                <td>
                  <input type="checkbox" aria-label={`${eventLabel(e.event)}: ${t('notify.inApp')}`} checked={e.inApp} onChange={(ev) => toggle('inApp', e.event, ev.target.checked)} />
                </td>
                <td>
                  <input type="checkbox" aria-label={`${eventLabel(e.event)}: ${t('notify.push')}`} checked={e.push} onChange={(ev) => toggle('push', e.event, ev.target.checked)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="row">
          <button
            disabled={action.busy}
            onClick={() =>
              action.run(async () => {
                await client.testNotification()
                changed()
                return t('notify.testSent')
              })
            }
          >
            {t('notify.sendTest')}
          </button>
          {'Notification' in window && (
            <label>
              <input
                type="checkbox"
                checked={alerts}
                onChange={async (e) => {
                  const on = e.target.checked && (Notification.permission === 'granted' || (await Notification.requestPermission()) === 'granted')
                  localStorage.setItem(ALERTS_KEY, on ? 'on' : 'off')
                  setAlerts(on)
                }}
              />{' '}
              {t('notify.desktopAlerts')}
            </label>
          )}
        </div>
        <Notice message={action.message} />
      </Section>

      <Section title={t('notify.phones')}>
        <p className="muted">{data.push === 'off' ? t('notify.pushOff') : data.push === 'private' ? t('notify.pushPrivate') : t('notify.pushOn')}</p>
        {!data.phones.length && <p>{t('notify.noPhones')}</p>}
        <ul className="admin-list">
          {data.phones.map((p) => (
            <li key={p.id}>
              <div>
                <strong>{p.name ?? t(p.platform === 'ios' ? 'notify.iphone' : 'notify.android')}</strong>
                <div className="muted">{t('devices.lastSeen', { when: new Date(p.lastSeenAt).toLocaleString() })}</div>
              </div>
              <button
                onClick={() =>
                  action.run(async () => {
                    await client.forgetPhone({ id: p.id })
                    reload()
                  })
                }
              >
                {t('notify.forgetPhone')}
              </button>
            </li>
          ))}
        </ul>
      </Section>

      <Channels settings={data} />

      {data.admin && (
        <Section title={t('notify.adminTitle')}>
          <label>
            <input
              type="checkbox"
              checked={data.admin.userChannels}
              onChange={(e) =>
                action.run(async () => {
                  await client.updateNotificationSettings({ admin: { userChannels: e.target.checked } })
                  reload()
                })
              }
            />{' '}
            {t('notify.userChannels')}
          </label>
          <p className="muted">{t('notify.userChannelsHint')}</p>
        </Section>
      )}
    </>
  )
}

function Channels({ settings }: { settings: NotifySettings }) {
  const { client } = useApp()
  const { data, reload } = useLoad(() => client.notifyChannels())
  const action = useAction()
  const kinds = settings.channelKinds
  const [kind, setKind] = useState<ChannelKind | ''>(kinds[0]?.kind ?? '')
  const [name, setName] = useState('')
  const [config, setConfig] = useState<Record<string, string>>({})
  const [only, setOnly] = useState<NotifyEvent[] | null>(null)
  const fields = kinds.find((k) => k.kind === kind)?.fields ?? []

  const add = (e: FormEvent) => {
    e.preventDefault()
    if (!kind) return
    void action.run(async () => {
      await client.createNotifyChannel({ kind, name: name || undefined, config, events: only })
      setName('')
      setConfig({})
      setOnly(null)
      reload()
      return t('notify.channelAdded')
    })
  }

  return (
    <Section title={t('notify.channels')}>
      <p className="muted">{t('notify.channelsIntro')}</p>
      {data && !data.channels.length && <p>{t('notify.noChannels')}</p>}
      <ul className="admin-list">
        {data?.channels.map((c: NotifyChannel) => (
          <li key={c.id}>
            <div>
              <strong>{c.name}</strong> <span className="muted">{t(`notify.kind.${c.kind}` as StringKey)}</span>
              <div className="muted">{c.events ? c.events.map(eventLabel).join(', ') : t('notify.allEvents')}</div>
              {c.lastError && <div className="tools-error">{t('notify.lastError', { error: c.lastError })}</div>}
            </div>
            <div className="row">
              <button
                disabled={action.busy}
                onClick={() =>
                  action.run(async () => {
                    try {
                      await client.testNotifyChannel(c.id)
                      return t('notify.channelOk', { name: c.name })
                    } finally {
                      reload()
                    }
                  })
                }
              >
                {t('notify.test')}
              </button>
              <label>
                <input
                  type="checkbox"
                  checked={c.enabled}
                  onChange={(e) =>
                    action.run(async () => {
                      await client.updateNotifyChannel(c.id, { enabled: e.target.checked })
                      reload()
                    })
                  }
                />{' '}
                {t('notify.on')}
              </label>
              <button
                disabled={action.busy}
                onClick={() =>
                  action.run(async () => {
                    await client.deleteNotifyChannel(c.id)
                    reload()
                  })
                }
              >
                {t('notify.remove')}
              </button>
            </div>
          </li>
        ))}
      </ul>
      <Notice message={action.message} />
      {kinds.length > 0 ? (
        <form className="tools-form" onSubmit={add} aria-label={t('notify.addChannel')}>
          <h3>{t('notify.addChannel')}</h3>
          <label>
            {t('notify.kind')}
            <select
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as ChannelKind)
                setConfig({})
              }}
            >
              {kinds.map((k) => (
                <option key={k.kind} value={k.kind}>
                  {t(`notify.kind.${k.kind}` as StringKey)}
                </option>
              ))}
            </select>
          </label>
          <p className="muted">{t(`notify.kindHelp.${kind}` as StringKey)}</p>
          <label>
            {t('notify.name')}
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          {fields.map((f) => (
            <label key={f.name}>
              {t(`notify.field.${f.name}` as StringKey)}
              {f.required ? ' *' : ''}
              <input
                type={f.secret ? 'password' : f.kind === 'email' ? 'email' : f.kind === 'url' ? 'url' : 'text'}
                required={f.required}
                placeholder={f.default ?? ''}
                autoComplete="off"
                value={config[f.name] ?? ''}
                onChange={(e) => setConfig((c) => ({ ...c, [f.name]: e.target.value }))}
              />
            </label>
          ))}
          <fieldset>
            <legend>{t('notify.which')}</legend>
            <label>
              <input type="checkbox" checked={only === null} onChange={(e) => setOnly(e.target.checked ? null : [])} /> {t('notify.allEvents')}
            </label>
            {only !== null &&
              settings.events.map((e) => (
                <label key={e.event}>
                  <input
                    type="checkbox"
                    checked={only.includes(e.event)}
                    onChange={(ev) => setOnly((o) => (ev.target.checked ? [...(o ?? []), e.event] : (o ?? []).filter((x) => x !== e.event)))}
                  />{' '}
                  {eventLabel(e.event)}
                </label>
              ))}
          </fieldset>
          <button disabled={action.busy}>{t('notify.add')}</button>
        </form>
      ) : (
        <p className="muted">{t('notify.noKinds')}</p>
      )}
    </Section>
  )
}
