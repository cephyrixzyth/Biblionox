import type { SocialBook, SocialFeedItem, SocialRecommendation, TogetherDetail, TogetherGroup, TogetherMember } from '@biblionox/api-client'
import { Lock } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Cover } from '../components/WorkCard'
import { useApp } from '../context'
import { shortDate } from '../journal/format'
import { Stars } from '../journal/Stars'
import { href } from '../router'
import { Notice, useAction, useLoad } from '../tools/ui'
import { achievementName, s } from './strings'

type Tab = 'feed' | 'recommended' | 'together'

const percent = (fraction: number | null) => Math.round((fraction ?? 0) * 100)

/** A cover beside a title that opens the book. */
function BookLine({ work }: { work: SocialBook }) {
  return (
    <a className="social-book" href={href.work(work.id)}>
      <Cover work={work} size="sm" />
      <span>
        <strong>{work.title}</strong>
        {work.authors.length > 0 && <span className="muted">{work.authors.join(', ')}</span>}
      </span>
    </a>
  )
}

/** Sharing between the people on this server: activity, recommendations and shared reads. */
export function CommunityPage() {
  const { client, user } = useApp()
  const [tab, setTab] = useState<Tab>('feed')
  const { data, reload, error } = useLoad(() => client.social())
  const action = useAction()
  const admin = user.role === 'admin' && !user.kidsMode

  if (error) return <p className="error">{error}</p>
  if (!data) return null

  return (
    <div className="social">
      <p className="muted">{s('intro')}</p>
      {admin && (
        <label className="checkbox">
          <input type="checkbox" checked={data.enabled} disabled={action.busy} onChange={(e) => action.run(async () => void (await client.setSocialEnabled(e.target.checked), reload()))} /> {s('server.on')}
        </label>
      )}
      {!data.enabled ? (
        <p>{s('server.off')}</p>
      ) : (
        <>
          <div className="social-share">
            <label className="checkbox">
              <input type="checkbox" checked={data.share} disabled={action.busy} onChange={(e) => action.run(async () => void (await client.setSharing(e.target.checked), reload()))} /> {s('share')}
            </label>
            <p className="muted">{s('share.help')}</p>
          </div>
          <Notice message={action.message} />
          <div className="row" role="tablist" aria-label={s('tabs')}>
            {(['feed', 'recommended', 'together'] as const).map((id) => (
              <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
                {s(`tab.${id}`)}
              </button>
            ))}
          </div>
          {tab === 'feed' && <Feed key={String(data.share)} />}
          {tab === 'recommended' && <Recommended />}
          {tab === 'together' && <Together />}
        </>
      )}
    </div>
  )
}

const VERB = { started: 'feed.started', finished: 'feed.finished', rated: 'feed.rated', reviewed: 'feed.reviewed' } as const

function FeedLine({ item }: { item: SocialFeedItem }) {
  const name = item.mine ? s('feed.you') : item.username
  if (item.kind === 'achievements') {
    const keys = item.achievements ?? []
    return (
      <li className="social-item">
        <p>
          <strong>{s('feed.achievements', { name, count: keys.length })}</strong> <span className="muted">{shortDate(item.at)}</span>
        </p>
        <ul className="social-chips">
          {keys.map((k) => (
            <li key={k} className="chip">
              {achievementName(k, Number(k.split('-').pop()) || 1)}
            </li>
          ))}
        </ul>
      </li>
    )
  }
  return (
    <li className="social-item">
      <p>
        <strong>{s(VERB[item.kind], { name })}</strong> <span className="muted">{shortDate(item.at)}</span>
      </p>
      {item.work && <BookLine work={item.work} />}
      {item.rating != null && <Stars value={item.rating} />}
      {item.review &&
        (item.reviewSpoilers ? (
          <details>
            <summary>{s('feed.spoilers')}</summary>
            <p className="description">{item.review}</p>
          </details>
        ) : (
          <p className="description">{item.review}</p>
        ))}
    </li>
  )
}

function Feed() {
  const { client } = useApp()
  const [items, setItems] = useState<SocialFeedItem[] | null>(null)
  const [next, setNext] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = (before?: string) =>
    client.socialFeed({ before, limit: 30 }).then(
      (r) => {
        setItems((old) => (before ? [...(old ?? []), ...r.items] : r.items))
        setNext(r.next)
      },
      (e: Error) => setError(e.message)
    )
  useEffect(() => {
    void load()
  }, [client])

  if (error) return <p className="error">{error}</p>
  if (!items) return null
  return (
    <section aria-label={s('tab.feed')}>
      {items.length === 0 && !next && <p className="muted">{s('feed.empty')}</p>}
      <ul className="social-list">
        {items.map((item, i) => (
          <FeedLine key={`${item.userId}/${item.kind}/${item.at}/${item.work?.id ?? i}`} item={item} />
        ))}
      </ul>
      {next && <button onClick={() => void load(next)}>{s('feed.more')}</button>}
    </section>
  )
}

function Recommended() {
  const { client } = useApp()
  const { data, reload, error } = useLoad(() => client.recommendations())
  const action = useAction()
  const remove = (id: string) => action.run(async () => void (await client.removeRecommendation(id), reload()))

  if (error) return <p className="error">{error}</p>
  if (!data) return null
  const list = (rows: SocialRecommendation[], who: 'rec.from' | 'rec.to', button: 'rec.dismiss' | 'rec.takeBack') => (
    <ul className="social-list">
      {rows.map((r) => (
        <li key={r.id} className="social-item">
          <BookLine work={r.work} />
          <p>
            {s(who, { name: r.username })} <span className="muted">{shortDate(r.at)}</span>
          </p>
          {r.note && <p className="description">{r.note}</p>}
          <div className="actions">
            <button disabled={action.busy} onClick={() => remove(r.id)}>
              {s(button)}
            </button>
          </div>
        </li>
      ))}
    </ul>
  )
  return (
    <section aria-label={s('tab.recommended')}>
      <Notice message={action.message} />
      <h2>{s('rec.received')}</h2>
      {data.received.length ? list(data.received, 'rec.from', 'rec.dismiss') : <p className="muted">{s('rec.none')}</p>}
      {data.sent.length > 0 && (
        <>
          <h2>{s('rec.sent')}</h2>
          {list(data.sent, 'rec.to', 'rec.takeBack')}
        </>
      )}
    </section>
  )
}

function Members({ members }: { members: TogetherMember[] }) {
  return (
    <ul className="social-members" aria-label={s('together.members')}>
      {members.map((m) => (
        <li key={m.userId}>
          <span>{m.me ? s('feed.you') : m.username}</span>
          {m.joined ? (
            <>
              <span className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent(m.fraction)} aria-label={m.username}>
                <span style={{ width: `${percent(m.fraction)}%` }} />
              </span>
              <span className="row-progress">{m.finished ? s('together.finished') : `${percent(m.fraction)}%`}</span>
            </>
          ) : (
            <span className="muted social-invited">{s('together.notJoined')}</span>
          )}
        </li>
      ))}
    </ul>
  )
}

function GroupDetail({ id, onChanged }: { id: string; onChanged: () => void }) {
  const { client } = useApp()
  const { data, reload, error } = useLoad<TogetherDetail>(() => client.readingGroup(id), [id])
  const action = useAction()
  const [text, setText] = useState('')

  if (error) return <p className="error">{error}</p>
  if (!data) return null

  const add = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      await client.addGroupNote(id, text)
      setText('')
      reload()
      onChanged()
    })
  }
  return (
    <div className="social-detail">
      <h3>{s('together.notes')}</h3>
      <p className="muted">{s('together.notes.help')}</p>
      {data.notes.length === 0 && <p className="muted">{s('together.notes.none')}</p>}
      <ul className="social-notes">
        {data.notes.map((n) =>
          n.locked ? (
            <li key={n.id} className="social-note locked">
              <Lock size={14} aria-hidden="true" /> {s('together.note.locked', { name: n.username ?? s('someone'), percent: percent(n.fraction) })}
            </li>
          ) : (
            <li key={n.id} className="social-note">
              <p className="muted">
                {s('together.note.at', { name: n.mine ? s('feed.you') : (n.username ?? s('someone')), percent: percent(n.fraction) })} · {shortDate(n.at)}
              </p>
              <p className="description">{n.text}</p>
              {n.mine && (
                <button className="link" disabled={action.busy} onClick={() => action.run(async () => void (await client.removeGroupNote(n.id), reload(), onChanged()))}>
                  {s('together.note.remove')}
                </button>
              )}
            </li>
          )
        )}
      </ul>
      <form className="social-form" onSubmit={add}>
        <label htmlFor={`note-${id}`}>{s('together.note.label')}</label>
        <textarea id={`note-${id}`} rows={3} maxLength={5000} value={text} onChange={(e) => setText(e.target.value)} required />
        <div className="actions">
          <button className="primary" disabled={action.busy || !text.trim()}>
            {s('together.note.add', { percent: percent(data.place.fraction) })}
          </button>
        </div>
      </form>
      <Notice message={action.message} />
    </div>
  )
}

function Together() {
  const { client } = useApp()
  const { data, reload, error } = useLoad(() => client.readingTogether())
  const action = useAction()
  const [open, setOpen] = useState<string | null>(null)

  if (error) return <p className="error">{error}</p>
  if (!data) return null
  const act = (fn: () => Promise<unknown>) => action.run(async () => void (await fn(), reload()))
  const title = (g: TogetherGroup) => g.name || g.work.title

  return (
    <section aria-label={s('tab.together')}>
      <Notice message={action.message} />
      {data.groups.length === 0 && <p className="muted">{s('together.none')}</p>}
      <ul className="social-list">
        {data.groups.map((g) => (
          <li key={g.id} className="social-item" aria-label={title(g)}>
            {g.name && <h2>{g.name}</h2>}
            <BookLine work={g.work} />
            <Members members={g.members} />
            {g.joined ? (
              <>
                <div className="actions">
                  <button aria-expanded={open === g.id} onClick={() => setOpen(open === g.id ? null : g.id)}>
                    {open === g.id ? s('together.close') : `${s('together.open')} · ${s('together.notes.count', { count: g.notes })}`}
                  </button>
                  <button disabled={action.busy} onClick={() => act(() => client.leaveReadingGroup(g.id))}>
                    {s('together.leave')}
                  </button>
                  {g.mine && (
                    <button disabled={action.busy} onClick={() => act(() => client.endReadingGroup(g.id))}>
                      {s('together.end')}
                    </button>
                  )}
                </div>
                {open === g.id && <GroupDetail id={g.id} onChanged={reload} />}
              </>
            ) : (
              <div className="actions">
                <strong>{s('together.invited')}</strong>
                <button className="primary" disabled={action.busy} onClick={() => act(() => client.joinReadingGroup(g.id))}>
                  {s('together.join')}
                </button>
                <button disabled={action.busy} onClick={() => act(() => client.leaveReadingGroup(g.id))}>
                  {s('together.decline')}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
