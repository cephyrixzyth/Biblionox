import type { SocialComment, SocialFeedItem, SocialRecommendation, TogetherDetail, TogetherGroup, TogetherMember } from '@biblionox/api-client'
import { Heart, Lock, MessageCircle } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useApp } from '../context'
import { shortDate } from '../journal/format'
import { Stars } from '../journal/Stars'
import { Notice, useAction, useLoad } from '../tools/ui'
import { BookLine } from './BookLine'
import { Club, MeetingLine } from './Club'
import { c } from './clubText'
import { achievementName, s } from './strings'
import { Taste } from './Taste'

type Tab = 'feed' | 'people' | 'recommended' | 'together'

const percent = (fraction: number | null) => Math.round((fraction ?? 0) * 100)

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
            {data.share && (
              <>
                <label className="checkbox">
                  <input type="checkbox" checked={!!data.shareHighlights} disabled={action.busy} onChange={(e) => action.run(async () => void (await client.shareHighlights(e.target.checked), reload()))} /> {s('share.marks')}
                </label>
                <p className="muted">{s('share.marks.help')}</p>
              </>
            )}
          </div>
          <Notice message={action.message} />
          <div className="row" role="tablist" aria-label={s('tabs')}>
            {(['feed', 'people', 'recommended', 'together'] as const).map((id) => (
              <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
                {s(`tab.${id}`)}
              </button>
            ))}
          </div>
          {tab === 'feed' && <Feed key={String(data.share)} />}
          {tab === 'people' && <People share={data.share} />}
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
        <Reactions item={item} />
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
      <Reactions item={item} />
    </li>
  )
}

/** The like button and comments under one line of activity. */
function Reactions({ item }: { item: SocialFeedItem }) {
  const { client } = useApp()
  const [r, setR] = useState({ likes: item.likes, liked: item.liked, likedBy: item.likedBy, comments: item.comments })
  const [open, setOpen] = useState(false)
  const action = useAction()
  const toggle = () =>
    action.run(async () => {
      if (r.liked) {
        await client.unlikeActivity(item.id)
        setR({ ...r, liked: false, likes: Math.max(0, r.likes - 1) })
      } else setR(await client.likeActivity(item.id))
    })
  return (
    <div className="social-reactions">
      <div className="actions">
        <button aria-pressed={r.liked} disabled={action.busy} onClick={toggle}>
          <Heart size={16} aria-hidden="true" fill={r.liked ? 'currentColor' : 'none'} /> {r.liked ? s('like.undo') : s('like')}
        </button>
        <button aria-expanded={open} onClick={() => setOpen(!open)}>
          <MessageCircle size={16} aria-hidden="true" /> {r.comments ? s('comments.count', { count: r.comments }) : s('comments.add')}
        </button>
        {r.likes > 0 && <span className="muted">{s('likes.count', { count: r.likes })}</span>}
      </div>
      {r.likedBy.length > 0 && <p className="muted social-liked-by">{s('likedBy', { names: r.likedBy.join(', ') })}</p>}
      <Notice message={action.message} />
      {open && <Comments itemId={item.id} onCount={(comments) => setR((old) => ({ ...old, comments }))} />}
    </div>
  )
}

function Comments({ itemId, onCount }: { itemId: string; onCount: (count: number) => void }) {
  const { client } = useApp()
  const [list, setList] = useState<SocialComment[] | null>(null)
  const [text, setText] = useState('')
  const [answering, setAnswering] = useState<SocialComment | null>(null)
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const action = useAction()
  const box = useRef<HTMLTextAreaElement>(null)
  const show = (next: SocialComment[]) => {
    setList(next)
    onCount(next.length)
  }
  useEffect(() => {
    void action.run(async () => show((await client.activityComments(itemId)).comments))
  }, [client, itemId])

  const add = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      await client.addActivityComment(itemId, text, answering?.id)
      setText('')
      setAnswering(null)
      // Asked for again, since an answer goes under the comment it is for.
      show((await client.activityComments(itemId)).comments)
    })
  }
  const save = (e: FormEvent) => {
    e.preventDefault()
    if (!editing) return
    void action.run(async () => {
      const changed = await client.editActivityComment(editing.id, editing.text)
      setEditing(null)
      show((list ?? []).map((c) => (c.id === changed.id ? changed : c)))
    })
  }
  const remove = (id: string) =>
    action.run(async () => {
      await client.removeActivityComment(id)
      if (answering?.id === id) setAnswering(null)
      show((await client.activityComments(itemId)).comments)
    })
  return (
    <div className="social-detail">
      {list?.length === 0 && <p className="muted">{s('comments.none')}</p>}
      <ul className="social-notes">
        {(list ?? []).map((c) => (
          <li key={c.id} className={c.replyTo ? 'social-note reply' : 'social-note'}>
            <p className="muted">
              {c.replyTo && !(c.mine && c.replyTo.mine) ? s(c.replyTo.mine ? 'comments.answeredYou' : 'comments.answered', { name: c.mine ? s('feed.you') : c.username, to: c.replyTo.username }) : s('comments.by', { name: c.mine ? s('feed.you') : c.username })} · {shortDate(c.at)}
              {c.editedAt && ` · ${s('comments.edited')}`}
            </p>
            {editing?.id === c.id ? (
              <form className="social-form" onSubmit={save}>
                <label htmlFor={`comment-edit-${c.id}`}>{s('comments.editLabel')}</label>
                <textarea id={`comment-edit-${c.id}`} rows={2} maxLength={2000} value={editing.text} onChange={(e) => setEditing({ id: c.id, text: e.target.value })} required autoFocus />
                <div className="actions">
                  <button className="primary" disabled={action.busy || !editing.text.trim()}>
                    {s('comments.save')}
                  </button>
                  <button type="button" onClick={() => setEditing(null)}>
                    {s('comments.cancel')}
                  </button>
                </div>
              </form>
            ) : (
              <>
                <p className="description">{c.text}</p>
                <div className="actions">
                  <button className="link" aria-label={s('comments.replyTo', { name: c.mine ? s('feed.you') : c.username })} onClick={() => (setAnswering(c), box.current?.focus())}>
                    {s('comments.reply')}
                  </button>
                  {c.mine && (
                    <button className="link" disabled={action.busy} onClick={() => setEditing({ id: c.id, text: c.text })}>
                      {s('comments.edit')}
                    </button>
                  )}
                  {c.canRemove && (
                    <button className="link" disabled={action.busy} onClick={() => remove(c.id)}>
                      {s('comments.remove')}
                    </button>
                  )}
                </div>
              </>
            )}
          </li>
        ))}
      </ul>
      <form className="social-form" onSubmit={add}>
        <label htmlFor={`comment-${itemId}`}>{answering ? s(answering.mine ? 'comments.answeringYou' : 'comments.answering', { name: answering.username }) : s('comments.label')}</label>
        <textarea ref={box} id={`comment-${itemId}`} rows={2} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} required />
        <div className="actions">
          <button className="primary" disabled={action.busy || !text.trim()}>
            {s('comments.send')}
          </button>
          {answering && (
            <button type="button" onClick={() => setAnswering(null)}>
              {s('comments.cancel')}
            </button>
          )}
        </div>
      </form>
      <Notice message={action.message} />
    </div>
  )
}

/** Everyone else on the server, to follow or stop following. */
function People({ share }: { share: boolean }) {
  const { client } = useApp()
  const [compared, setCompared] = useState<string | null>(null)
  const { data, reload, error } = useLoad(() => client.socialFollowing())
  const action = useAction()

  if (error) return <p className="error">{error}</p>
  if (!data) return null
  return (
    <section aria-label={s('tab.people')}>
      <p className="muted">{s('follow.help')}</p>
      <Notice message={action.message} />
      {data.people.length === 0 && <p className="muted">{s('people.none')}</p>}
      <ul className="social-list">
        {data.people.map((p) => (
          <li key={p.id} className="social-item social-person">
            <span>
              <strong>{p.username}</strong> {p.followsYou && <span className="chip">{s('follow.followsYou')}</span>}
            </span>
            <button
              className={p.following ? undefined : 'primary'}
              aria-label={s(p.following ? 'unfollow.name' : 'follow.name', { name: p.username })}
              disabled={action.busy}
              onClick={() => action.run(async () => void (await (p.following ? client.unfollow(p.id) : client.follow(p.id)), reload()))}
            >
              {p.following ? s('unfollow') : s('follow')}
            </button>
            {share && p.shares && (
              <button className="link" aria-label={c('taste.compare.name', { name: p.username })} aria-expanded={compared === p.id} onClick={() => setCompared(compared === p.id ? null : p.id)}>
                {c(compared === p.id ? 'taste.close' : 'taste.compare')}
              </button>
            )}
            {compared === p.id && <Taste userId={p.id} />}
          </li>
        ))}
      </ul>
    </section>
  )
}

function Feed() {
  const { client } = useApp()
  const [items, setItems] = useState<SocialFeedItem[] | null>(null)
  const [next, setNext] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [only, setOnly] = useState<'everyone' | 'following'>('everyone')

  const load = (before?: string) =>
    client.socialFeed({ before, limit: 30, ...(only === 'following' ? { only } : {}) }).then(
      (r) => {
        setItems((old) => (before ? [...(old ?? []), ...r.items] : r.items))
        setNext(r.next)
      },
      (e: Error) => setError(e.message)
    )
  useEffect(() => {
    setItems(null)
    void load()
  }, [client, only])

  if (error) return <p className="error">{error}</p>
  return (
    <section aria-label={s('tab.feed')}>
      <div className="row social-filter" role="group" aria-label={s('feed.show')}>
        {(['everyone', 'following'] as const).map((id) => (
          <button key={id} aria-pressed={only === id} onClick={() => setOnly(id)}>
            {s(`feed.${id}`)}
          </button>
        ))}
      </div>
      {items?.length === 0 && !next && <p className="muted">{s(only === 'following' ? 'feed.following.empty' : 'feed.empty')}</p>}
      <ul className="social-list">
        {(items ?? []).map((item) => (
          <FeedLine key={item.id} item={item} />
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
      <Club group={data} onChanged={() => (reload(), onChanged())} />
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
            {g.plan && open !== g.id && <MeetingLine plan={g.plan} />}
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
