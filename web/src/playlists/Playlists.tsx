import type { PlaylistPage, PlaylistSummary, QueueItem } from '@biblionox/api-client'
import { useEffect, useState, type FormEvent } from 'react'
import { WorkCard } from '../components/WorkCard'
import { confirmRemove } from '../components/ask'
import { useApp } from '../context'
import { t } from '../i18n'
import { usePlayer } from '../player/Player'
import { useCrumb } from '../lib/crumb'
import { href, navigate } from '../router'

/** Every playlist, and a form for a new one. */
export function PlaylistsPage() {
  const { client } = useApp()
  const [lists, setLists] = useState<PlaylistSummary[] | null>(null)
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    client.playlists().then((r) => setLists(r.playlists), (e) => setError((e as Error).message))
  }, [client])

  async function create(e: FormEvent) {
    e.preventDefault()
    setError(null)
    try {
      const p = await client.createPlaylist({ name })
      navigate(href.playlist(p.id))
    } catch (err) {
      setError((err as Error).message)
    }
  }

  return (
    <>
      <h1>{t('nav.playlists')}</h1>
      <p className="muted">{t('playlists.intro')}</p>
      <UpNextList />
      <h2>{t('nav.playlists')}</h2>
      {lists === null && !error && <p className="muted">{t('common.loading')}</p>}
      {lists?.length === 0 && <p>{t('playlists.none')}</p>}
      {!!lists?.length && (
        <ul className="people">
          {lists.map((p) => (
            <li key={p.id}>
              <a href={href.playlist(p.id)}>{p.name}</a> <span className="muted">{t('library.count', { count: String(p.books) })}</span>
            </li>
          ))}
        </ul>
      )}
      <form className="admin-form" onSubmit={create}>
        <h2>{t('playlists.new')}</h2>
        <label>
          {t('shelves.name')}
          <input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="primary" type="submit">
          {t('playlists.create')}
        </button>
      </form>
    </>
  )
}

/** Up Next, as a list on the playlists page. */
function UpNextList() {
  const player = usePlayer()
  const items: QueueItem[] = player.queue
  useEffect(() => {
    void player.refreshQueue()
  }, [])
  return (
    <section aria-labelledby="upnext-h">
      <h2 id="upnext-h">{t('player.upNext')}</h2>
      {items.length === 0 ? (
        <p className="muted">{t('queue.empty')}</p>
      ) : (
        <ol className="plain">
          {items.map((i) => (
            <li key={i.id}>
              <a href={href.work(i.workId)}>{i.work.title}</a>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

/** One playlist: play it, reorder it, rename or delete it. */
export function Playlist({ id }: { id: string }) {
  const { client } = useApp()
  const player = usePlayer()
  const [list, setList] = useState<PlaylistPage | null>(null)
  useCrumb(list?.name)
  const [missing, setMissing] = useState(false)
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    client.playlist(id).then(setList, () => setMissing(true))
  }, [client, id])

  if (missing) return <p>{t('playlists.notFound')}</p>
  if (!list) return <p className="muted">{t('common.loading')}</p>

  async function act(fn: () => Promise<PlaylistPage | void>) {
    setError(null)
    try {
      const r = await fn()
      setList(r ?? (await client.playlist(id)))
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const move = (i: number, by: number) =>
    act(() => {
      const ids = list.works.map((w) => w.id)
      const [it] = ids.splice(i, 1)
      ids.splice(Math.max(0, Math.min(ids.length, i + by)), 0, it)
      return client.updatePlaylist(id, { workIds: ids })
    })

  async function play() {
    setError(null)
    try {
      const { next } = await client.playPlaylist(id)
      await player.refreshQueue()
      if (next) await player.playWork(next.workId, next.holdingId)
    } catch (err) {
      setError((err as Error).message)
    }
  }

  return (
    <>
      <p className="crumbs">
        <a href={href.page('playlists')}>{t('nav.playlists')}</a>
      </p>
      <h1>{list.name}</h1>
      {list.description && <p className="description">{list.description}</p>}
      <div className="toolbar">
        <span className="muted">{t('library.count', { count: String(list.books) })}</span>
        <button className="primary" disabled={!list.books} onClick={() => void play()}>
          {t('playlists.play')}
        </button>
        {!editing && (
          <button
            onClick={() => {
              setName(list.name)
              setDescription(list.description ?? '')
              setEditing(true)
            }}
          >
            {t('shelves.rename')}
          </button>
        )}
        <button
          className="danger"
          onClick={async () => {
            if (!(await confirmRemove(t('playlists.removeConfirm', { name: list.name }), t('playlists.remove')))) return
            try {
              await client.deletePlaylist(id)
              navigate(href.page('playlists'))
            } catch (err) {
              setError((err as Error).message)
            }
          }}
        >
          {t('playlists.remove')}
        </button>
      </div>
      {editing && (
        <form
          className="admin-form"
          onSubmit={(e) => {
            e.preventDefault()
            void act(() => client.updatePlaylist(id, { name, description: description || null })).then(() => setEditing(false))
          }}
        >
          <label>
            {t('shelves.name')}
            <input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            {t('playlists.description')}
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} />
          </label>
          <div className="actions">
            <button className="primary" type="submit">
              {t('common.save')}
            </button>
            <button type="button" onClick={() => setEditing(false)}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {list.books === 0 && <p>{t('playlists.empty')}</p>}
      <ul className="grid">
        {list.works.map((w, i) => (
          <WorkCard key={w.id} work={w}>
            <span className="row">
              <button className="link" disabled={i === 0} onClick={() => void move(i, -1)} aria-label={t('queue.up', { title: w.title })}>
                ↑
              </button>
              <button className="link" disabled={i === list.works.length - 1} onClick={() => void move(i, 1)} aria-label={t('queue.down', { title: w.title })}>
                ↓
              </button>
              <button className="link" onClick={() => void act(() => client.removeFromPlaylist(id, w.id))} aria-label={t('playlists.takeOffNamed', { title: w.title })}>
                {t('shelves.takeOff')}
              </button>
            </span>
          </WorkCard>
        ))}
      </ul>
    </>
  )
}

/** On an audiobook's page: Up Next buttons and the playlists it is on. */
export function ListenLater({ workId, holdingId }: { workId: string; holdingId: string }) {
  const { client } = useApp()
  const player = usePlayer()
  const [lists, setLists] = useState<PlaylistSummary[] | null>(null)
  const [name, setName] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = () => client.playlists(workId).then((r) => setLists(r.playlists), () => setLists([]))
  useEffect(() => {
    void load()
  }, [client, workId])
  const queued = player.queue.some((q) => q.workId === workId)

  async function run(fn: () => Promise<unknown>, done?: string) {
    setError(null)
    try {
      await fn()
      if (done) setNote(done)
    } catch (err) {
      setError((err as Error).message)
    }
  }

  return (
    <div className="listen-later">
      <div className="actions">
        {queued ? (
          <button onClick={() => void run(async () => (await client.removeFromQueue(workId), player.refreshQueue()), t('queue.removed'))}>{t('queue.takeOff')}</button>
        ) : (
          <>
            <button onClick={() => void run(async () => (await client.addToQueue(workId, { holdingId }), player.refreshQueue()), t('queue.added'))}>{t('queue.add')}</button>
            <button onClick={() => void run(async () => (await client.addToQueue(workId, { holdingId, next: true }), player.refreshQueue()), t('queue.addedNext'))}>{t('queue.addNext')}</button>
          </>
        )}
        {note && (
          <span className="muted" role="status">
            {note}
          </span>
        )}
      </div>
      {lists && (
        <details className="shelf-picker">
          <summary>{t('playlists.onPlaylists', { count: lists.filter((l) => l.contains).length })}</summary>
          <fieldset>
            <legend className="sr-only">{t('nav.playlists')}</legend>
            {lists.map((l) => (
              <label key={l.id} className="inline">
                <input
                  type="checkbox"
                  checked={!!l.contains}
                  onChange={() => {
                    // Ticked at once; put back if the server refuses.
                    const flip = (on: boolean) => setLists((all) => all!.map((x) => (x.id === l.id ? { ...x, contains: on } : x)))
                    flip(!l.contains)
                    void run(async () => {
                      try {
                        if (l.contains) await client.removeFromPlaylist(l.id, workId)
                        else await client.addToPlaylist(l.id, workId)
                      } catch (err) {
                        flip(!!l.contains)
                        throw err
                      }
                    })
                  }}
                />{' '}
                {l.name}
              </label>
            ))}
          </fieldset>
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault()
              if (!name.trim()) return
              void run(async () => {
                await client.createPlaylist({ name, workIds: [workId] })
                setName('')
                await load()
              })
            }}
          >
            <input aria-label={t('playlists.newName')} placeholder={t('playlists.newName')} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
            <button type="submit">{t('playlists.addToNew')}</button>
          </form>
        </details>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
