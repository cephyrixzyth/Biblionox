import { addPage, useShowing } from '../lib/pages'
import type { PodcastEpisode, PodcastSearchResult, PodcastShow } from '@biblionox/api-client'
import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react'
import { confirmRemove, confirmStep } from '../components/ask'
import { useApp } from '../context'
import { t } from '../i18n'
import { formatTime } from '../player/timeline'
import { usePlayer } from '../player/Player'
import { useCrumb } from '../lib/crumb'
import { href, navigate } from '../router'
import { PodcastSync } from './PodcastSync'
import { localEpisodePosition } from './progress'
import { sh } from '../lib/showsText'
import { byFolder, ShowMine, ShowRules } from './ShowMine'
import { ShowSkips } from './ShowSkips'
import { ep } from '../lib/episodesText'
import { EpisodeVideo } from './EpisodeVideo'
import { People, Support } from './People'

const PAGE = 100
const isMember = (role: string) => role === 'admin' || role === 'user'

function date(iso: string | null) {
  return iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : ''
}

/** Show notes come as HTML from the feed; they are shown as plain text, never as markup. */
export function plainNotes(html: string | null, max = 400): string {
  if (!html) return ''
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const text = (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text
}

function Artwork({ src, title, size = 120 }: { src: string | null | undefined; title: string; size?: number }) {
  const [broken, setBroken] = useState(false)
  if (!src || broken) {
    const hue = [...title].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)
    return (
      <div className="cover podcast-art" style={{ ['--hue' as string]: hue, width: size, height: size, aspectRatio: '1' }} aria-hidden="true">
        {title}
      </div>
    )
  }
  return <img className="podcast-art" src={src} alt="" width={size} height={size} loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
}

/** One episode: play or resume, and the download and played controls. */
function EpisodeRow({ episode, showTitle, onChange, onOlder }: { episode: PodcastEpisode; showTitle?: boolean; onChange: (e: PodcastEpisode) => void; onOlder?: (e: PodcastEpisode) => void }) {
  const { client, user } = useApp()
  const player = usePlayer()
  const [error, setError] = useState<string | null>(null)
  const [watching, setWatching] = useState(false)
  const p = episode.progress
  const local = localEpisodePosition(episode.id)
  const at = p && !p.finished ? p.positionSec : local && !local.finished ? (local.positionSec ?? 0) : 0
  const length = episode.durationSec ?? p?.durationSec ?? null
  const playingThis = player.session?.episode?.id === episode.id
  const member = isMember(user.role)

  async function act(fn: () => Promise<Partial<PodcastEpisode> | void>) {
    setError(null)
    try {
      const patch = await fn()
      if (patch) onChange({ ...episode, ...patch })
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const status = episode.status === 'queued' || episode.status === 'downloading' ? t('podcasts.status.downloading') : episode.status === 'failed' ? t('podcasts.status.failed') : episode.downloaded ? t('podcasts.status.downloaded') : null

  return (
    <li className="episode">
      <div className="episode-head">
        <strong className={p?.finished ? 'muted' : undefined}>{episode.title}</strong>
        <span className="muted">
          {showTitle && episode.podcastTitle ? (
            <>
              <a href={href.podcast(episode.podcastId)}>{episode.podcastTitle}</a>
              {' · '}
            </>
          ) : null}
          {date(episode.publishedAt)}
          {length ? ` · ${formatTime(length)}` : ''}
          {p?.finished ? ` · ${t('podcasts.played')}` : at > 0 && length ? ` · ${t('podcasts.left', { time: formatTime(Math.max(0, length - at)) })}` : ''}
          {status ? ` · ${status}` : ''}
        </span>
      </div>
      {episode.description && <p className="episode-notes">{plainNotes(episode.description, 240)}</p>}
      <People people={episode.people} />
      <div className="actions">
        <button className="primary" onClick={() => (playingThis ? player.toggle() : player.startEpisode(episode, at))} aria-label={t('podcasts.playNamed', { title: episode.title })}>
          {playingThis && player.playing ? t('player.pause') : at > 0 ? t('podcasts.resume') : t('player.play')}
        </button>
        {episode.video && (
          <button
            aria-expanded={watching}
            aria-label={watching ? undefined : ep('watch.named', { title: episode.title })}
            onClick={() => {
              if (!watching && player.playing) player.toggle()
              const seen = watching ? localEpisodePosition(episode.id) : null
              // The list still has the place from before watching.
              if (seen) onChange({ ...episode, progress: { positionSec: seen.positionSec ?? 0, durationSec: seen.durationSec ?? length, finished: !!seen.finished, updatedAt: new Date().toISOString() } })
              setWatching(!watching)
            }}
          >
            {ep(watching ? 'watch.close' : 'watch')}
          </button>
        )}
        {p?.finished ? (
          <button onClick={() => act(async () => (await client.clearEpisodeProgress(episode.id), { progress: null }))}>{t('podcasts.markUnplayed')}</button>
        ) : (
          <button
            onClick={() =>
              act(async () => {
                const r = await client.saveEpisodeProgress(episode.id, { finished: true })
                return { progress: { ...r, updatedAt: new Date().toISOString() } }
              })
            }
          >
            {t('podcasts.markPlayed')}
          </button>
        )}
        {onOlder && !p?.finished && <button onClick={() => onOlder(episode)}>{sh('playedOlder')}</button>}
        {member && !episode.downloaded && episode.status !== 'queued' && episode.status !== 'downloading' && (
          <button onClick={() => act(async () => client.downloadEpisode(episode.id))}>{t('podcasts.download')}</button>
        )}
        {member && episode.downloaded && <button onClick={() => act(async () => (await client.removeEpisodeDownload(episode.id), { status: 'removed', downloaded: false }))}>{t('podcasts.removeDownload')}</button>}
        {member && ['new', 'failed', 'removed'].includes(episode.status) && <button onClick={() => act(async () => client.ignoreEpisode(episode.id, true))}>{t('podcasts.ignore')}</button>}
        {member && episode.status === 'ignored' && <button onClick={() => act(async () => client.ignoreEpisode(episode.id, false))}>{t('podcasts.unignore')}</button>}
        {episode.link && (
          <a href={episode.link} target="_blank" rel="noreferrer noopener">
            {t('podcasts.episodePage')}
          </a>
        )}
      </div>
      {watching && <EpisodeVideo episode={episode} at={at} onEnded={() => onChange({ ...episode, progress: { positionSec: 0, durationSec: length, finished: true, updatedAt: new Date().toISOString() } })} />}
      {(error || (episode.status === 'failed' && episode.error)) && (
        <p className="error" role="alert">
          {error ?? episode.error}
        </p>
      )}
    </li>
  )
}

function EpisodeList({ episodes, showTitle, onChange, onOlder }: { episodes: PodcastEpisode[]; showTitle?: boolean; onChange: (e: PodcastEpisode) => void; onOlder?: (e: PodcastEpisode) => void }) {
  return (
    <ul className="episodes">
      {episodes.map((e) => (
        <EpisodeRow key={e.id} episode={e} showTitle={showTitle} onChange={onChange} onOlder={onOlder} />
      ))}
    </ul>
  )
}

const replace = (list: PodcastEpisode[], e: PodcastEpisode) => list.map((x) => (x.id === e.id ? e : x))

/** Search the directory or paste a feed address. */
function AddShow({ onAdded }: { onAdded: () => void }) {
  const { client, user } = useApp()
  const [q, setQ] = useState('')
  const [results, setResults] = useState<PodcastSearchResult[] | null>(null)
  const [directoryOff, setDirectoryOff] = useState(false)
  const [feedUrl, setFeedUrl] = useState('')
  const [only, setOnly] = useState({ username: '', password: '', private: false })
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const member = isMember(user.role)

  async function search(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      const r = await client.searchPodcasts(q)
      setDirectoryOff(r.directory === 'off')
      setResults(r.results)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function add(url: string, existingId?: string | null) {
    setError(null)
    setMessage(null)
    setBusy(true)
    try {
      const show = existingId ? (await client.followPodcast(existingId), { id: existingId, title: '' }) : await client.subscribePodcast(url, url === feedUrl ? { ...(only.private && { private: true }), ...((only.username || only.password) && { login: { username: only.username, password: only.password } }) } : {})
      onAdded()
      navigate(href.podcast(show.id))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function importFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setError(null)
    setMessage(null)
    setBusy(true)
    try {
      const r = await client.importOpml(await file.text())
      setMessage(t('podcasts.imported', { added: String(r.added), existing: String(r.existing), failed: String(r.failed.length) }))
      onAdded()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-labelledby="podcasts-add">
      <h2 id="podcasts-add">{t('podcasts.add')}</h2>
      <form className="inline-form" onSubmit={search} role="search">
        <label>
          <span className="sr">{t('podcasts.search')}</span>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('podcasts.searchPlaceholder')} />
        </label>
        <button type="submit" disabled={busy || !q.trim()}>
          {t('podcasts.search')}
        </button>
      </form>
      {directoryOff && <p className="muted">{t('podcasts.directoryOff')}</p>}
      {results && !directoryOff && results.length === 0 && <p className="muted">{t('podcasts.noResults')}</p>}
      {results && results.length > 0 && (
        <ul className="podcast-results">
          {results.map((r) => (
            <li key={r.feedUrl}>
              <Artwork src={r.imageUrl} title={r.title} size={64} />
              <div>
                <strong>{r.title}</strong>
                <div className="muted">
                  {[r.author, r.episodeCount ? t('podcasts.episodeCount', { count: r.episodeCount }) : null, r.categories.slice(0, 3).join(', ')].filter(Boolean).join(' · ')}
                </div>
              </div>
              {r.subscribed && r.podcastId ? (
                <a href={href.podcast(r.podcastId)}>{t('podcasts.subscribed')}</a>
              ) : (
                <button disabled={busy || (!member && !r.podcastId)} onClick={() => add(r.feedUrl, r.podcastId)}>
                  {t('podcasts.subscribe')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {member && (
        <>
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault()
              void add(feedUrl)
            }}
          >
            <label>
              {t('podcasts.feedUrl')}
              <input type="url" value={feedUrl} onChange={(e) => setFeedUrl(e.target.value)} placeholder="https://" />
            </label>
            <button type="submit" disabled={busy || !feedUrl.trim()}>
              {t('podcasts.subscribe')}
            </button>
          </form>
          <details className="show-settings">
            <summary>{sh('login')}</summary>
            <div className="settings">
              <label>
                {sh('login.name')}
                <input type="text" autoComplete="off" maxLength={200} value={only.username} onChange={(e) => setOnly({ ...only, username: e.target.value })} />
              </label>
              <label>
                {sh('login.password')}
                <input type="password" autoComplete="off" maxLength={500} value={only.password} onChange={(e) => setOnly({ ...only, password: e.target.value })} />
              </label>
              <label className="check">
                <input type="checkbox" checked={only.private || !!only.username || !!only.password} disabled={!!only.username || !!only.password} onChange={(e) => setOnly({ ...only, private: e.target.checked })} /> {sh('login.private')}
              </label>
              <p className="muted">{sh('login.help')}</p>
            </div>
          </details>
          <p className="actions">
            <label className="file-button">
              {t('podcasts.importOpml')}
              <input type="file" accept=".opml,.xml,text/xml,text/x-opml,application/xml" onChange={importFile} disabled={busy} />
            </label>
            <a href={client.opmlUrl()} download="podcasts.opml">
              {t('podcasts.exportOpml')}
            </a>
          </p>
        </>
      )}
      {busy && <p className="muted">{t('common.loading')}</p>}
      {message && <p role="status">{message}</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}

/** Your shows, what's new, what you're partway through, and adding shows. */
export function PodcastsPage({ onEnabledChange }: { onEnabledChange?: (enabled: boolean) => void }) {
  const { client } = useApp()
  const [shows, setShows] = useState<PodcastShow[] | null>(null)
  const [enabled, setEnabled] = useState(true)
  const [recent, setRecent] = useState<PodcastEpisode[]>([])
  const [started, setStarted] = useState<PodcastEpisode[]>([])
  const [error, setError] = useState<string | null>(null)
  const [version, setVersion] = useState(0)

  useEffect(() => {
    client.podcasts().then(
      (r) => {
        setShows(r.podcasts)
        setEnabled(r.enabled)
      },
      (e) => setError((e as Error).message)
    )
    client.recentEpisodes(20).then((r) => setRecent(r.episodes), () => setRecent([]))
    client.episodesInProgress().then((r) => setStarted(r.episodes), () => setStarted([]))
  }, [client, version])

  async function toggle(on: boolean) {
    setEnabled(on)
    try {
      await client.setPodcastPreferences(on)
      onEnabledChange?.(on)
    } catch (e) {
      // Not saved: the switch goes back to what the server still has.
      setEnabled(!on)
      setError((e as Error).message)
    }
  }

  return (
    <>
      <h1>{t('nav.podcasts')}</h1>
      <p className="muted">{t('podcasts.intro')}</p>
      {shows !== null && (
        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(e) => void toggle(e.target.checked)} /> {t('podcasts.showInMenu')}
        </label>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {started.length > 0 && (
        <section aria-labelledby="podcasts-started">
          <h2 id="podcasts-started">{t('podcasts.continue')}</h2>
          <EpisodeList episodes={started} showTitle onChange={(e) => setStarted((l) => replace(l, e))} />
        </section>
      )}
      <section aria-labelledby="podcasts-shows">
        <h2 id="podcasts-shows">{t('podcasts.yourShows')}</h2>
        {shows === null && !error && <p className="muted">{t('common.loading')}</p>}
        {shows?.length === 0 && <p>{t('podcasts.none')}</p>}
        {byFolder(shows ?? []).map((group, _i, all) => (
          <section key={group.folder ?? ''} aria-label={group.folder ?? sh('other')}>
            {all.length > 1 && <h3>{group.folder ?? sh('other')}</h3>}
            <ul className="grid podcast-grid">
              {group.shows.map((s) => (
                <li key={s.id}>
                  <a className="card" href={href.podcast(s.id)}>
                    <Artwork src={s.imageUrl} title={s.title} size={160} />
                    <span className="card-title">{s.title}</span>
                    <span className="card-by">{s.unplayed ? t('podcasts.unplayed', { count: s.unplayed }) : t('podcasts.allPlayed')}</span>
                    {s.lastError && <span className="error">{t('podcasts.feedProblem')}</span>}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </section>
      {recent.length > 0 && (
        <section aria-labelledby="podcasts-recent">
          <h2 id="podcasts-recent">{t('podcasts.newEpisodes')}</h2>
          <EpisodeList episodes={recent} showTitle onChange={(e) => setRecent((l) => replace(l, e))} />
        </section>
      )}
      <AddShow onAdded={() => setVersion((v) => v + 1)} />
      <PodcastSync onChanged={() => setVersion((v) => v + 1)} />
    </>
  )
}

function ShowSettings({ show, onSaved }: { show: PodcastShow; onSaved: (s: PodcastShow) => void }) {
  const { client } = useApp()
  const [form, setForm] = useState({ autoDownload: show.autoDownload, keepEpisodes: show.keepEpisodes, keepDays: show.keepDays, removePlayed: show.removePlayed, checkEveryMinutes: show.checkEveryMinutes, rules: show.rules ?? {} })
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function save(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setMessage(null)
    try {
      const r = await client.updatePodcast(show.id, form)
      onSaved({ ...show, ...r })
      setMessage(r.removed ? t('podcasts.savedRemoved', { count: r.removed }) : t('podcasts.saved'))
    } catch (err) {
      setError((err as Error).message)
    }
  }

  return (
    <details className="show-settings">
      <summary>{t('podcasts.settings')}</summary>
      <form className="settings" onSubmit={save}>
        <label className="check">
          <input type="checkbox" checked={form.autoDownload} onChange={(e) => setForm({ ...form, autoDownload: e.target.checked })} /> {t('podcasts.autoDownload')}
        </label>
        <label>
          {t('podcasts.keepEpisodes')}
          <input type="number" min={0} max={10000} value={form.keepEpisodes} onChange={(e) => setForm({ ...form, keepEpisodes: Number(e.target.value) })} />
        </label>
        <label>
          {t('podcasts.keepDays')}
          <input type="number" min={0} max={36500} value={form.keepDays} onChange={(e) => setForm({ ...form, keepDays: Number(e.target.value) })} />
        </label>
        <label className="check">
          <input type="checkbox" checked={form.removePlayed} onChange={(e) => setForm({ ...form, removePlayed: e.target.checked })} /> {t('podcasts.removePlayed')}
        </label>
        <label>
          {t('podcasts.checkEvery')}
          <select value={form.checkEveryMinutes} onChange={(e) => setForm({ ...form, checkEveryMinutes: Number(e.target.value) })}>
            {[...new Set([15, 30, 60, 180, 360, 720, 1440, 10080, show.checkEveryMinutes])]
              .sort((a, b) => a - b)
              .map((m) => (
                <option key={m} value={m}>
                  {m < 60 ? t('podcasts.minutes', { count: m }) : m < 1440 ? t('podcasts.hours', { count: m / 60 }) : t('podcasts.days', { count: m / 1440 })}
                </option>
              ))}
          </select>
        </label>
        <p className="muted">{t('podcasts.keepHelp')}</p>
        <ShowRules rules={form.rules} onChange={(rules) => setForm({ ...form, rules })} />
        <div className="actions">
          <button className="primary" type="submit">
            {t('common.save')}
          </button>
        </div>
        {message && <p role="status">{message}</p>}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </form>
    </details>
  )
}

/** One show and its episodes. */
export function PodcastShowPage({ id }: { id: string }) {
  const { client, user } = useApp()
  const [show, setShow] = useState<(PodcastShow & { total: number }) | null>(null)
  useCrumb(show?.title)
  const [episodes, setEpisodes] = useState<PodcastEpisode[]>([])
  const [filter, setFilter] = useState<'' | 'downloaded' | 'unplayed'>('')
  const [season, setSeason] = useState('')
  const [folders, setFolders] = useState<string[]>([])
  const [missing, setMissing] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const member = isMember(user.role)

  const asked = `${id}/${filter}/${season}`
  const stillShowing = useShowing(asked)
  function load(offset = 0) {
    return client.podcast(id, { limit: PAGE, offset, filter: filter || undefined, season: season ? Number(season) : undefined }).then(
      (r) => {
        // The filter changed while this was on its way: it belongs to the other list.
        if (!stillShowing(asked)) return
        const { episodes: list, ...rest } = r
        setShow(rest)
        setEpisodes((old) => (offset ? addPage(old, list) : list))
      },
      (e: { status?: number; message: string }) => (e.status === 404 ? setMissing(true) : setError(e.message))
    )
  }

  useEffect(() => {
    void load(0)
  }, [client, id, filter, season])
  useEffect(() => {
    client.podcasts().then(
      (r) => setFolders([...new Set(r.podcasts.flatMap((s) => s.mine?.folder ?? []))].sort()),
      () => undefined
    )
  }, [client])

  if (missing) return <p>{t('podcasts.notFound')}</p>
  if (!show) return error ? <p className="error">{error}</p> : <p className="muted">{t('common.loading')}</p>

  async function run(fn: () => Promise<string | void>) {
    setError(null)
    setMessage(null)
    try {
      const m = await fn()
      if (m) setMessage(m)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const markPlayed = (through?: string) =>
    run(async () => {
      const r = await client.markPodcastPlayed(id, through)
      await load(0)
      return sh('marked', { count: r.marked })
    })

  return (
    <>
      <p className="crumbs">
        <a href={href.page('podcasts')}>{t('nav.podcasts')}</a>
      </p>
      <div className="podcast-head">
        <Artwork src={show.imageUrl} title={show.title} size={200} />
        <div>
          <h1>{show.title}</h1>
          {show.author && <p className="subtitle">{show.author}</p>}
          {show.private && <p className="muted">{sh('private')}</p>}
          {show.categories.length > 0 && (
            <ul className="chips">
              {show.categories.slice(0, 6).map((c) => (
                <li key={c} className="chip">
                  {c}
                </li>
              ))}
            </ul>
          )}
          {show.description && <p className="description">{plainNotes(show.description, 1200)}</p>}
          <People people={show.people} />
          <div className="actions">
            {show.subscribed ? (
              <button onClick={() => run(async () => (await client.unsubscribePodcast(show.id), setShow({ ...show, subscribed: false })))}>{t('podcasts.unsubscribe')}</button>
            ) : (
              <button className="primary" onClick={() => run(async () => (await client.followPodcast(show.id), setShow({ ...show, subscribed: true })))}>
                {t('podcasts.subscribe')}
              </button>
            )}
            <button
              onClick={() =>
                run(async () => {
                  const r = await client.refreshPodcast(show.id)
                  await load(0)
                  return r.found ? t('podcasts.foundNew', { count: r.found }) : t('podcasts.upToDate')
                })
              }
            >
              {t('podcasts.refresh')}
            </button>
            {show.siteUrl && (
              <a href={show.siteUrl} target="_blank" rel="noreferrer noopener">
                {t('podcasts.website')}
              </a>
            )}
            <Support funding={show.funding} />
            {(user.role === 'admin' || show.private) && (
              <button
                onClick={async () => {
                  if (!(await confirmRemove(t('podcasts.deleteConfirm', { title: show.title }), t('podcasts.delete')))) return
                  const files = await confirmRemove(t('podcasts.deleteFiles'), t('podcasts.deleteFilesYes'), t('podcasts.deleteFilesNo'))
                  void run(async () => {
                    await client.deletePodcast(show.id, files)
                    navigate(href.page('podcasts'))
                  })
                }}
              >
                {t('podcasts.delete')}
              </button>
            )}
          </div>
          {show.lastError && (
            <p className="error">
              {t('podcasts.lastError')}: {show.lastError}
            </p>
          )}
          {show.lastCheckedAt && <p className="muted">{t('podcasts.checked', { when: new Date(show.lastCheckedAt).toLocaleString() })}</p>}
          {show.subscribed && (
            <ShowMine
              show={show}
              folders={folders}
              onSaved={(mine) => {
                setShow({ ...show, mine })
                void load(0)
              }}
            />
          )}
          {show.subscribed && <ShowSkips showId={show.id} />}
          {member && <ShowSettings show={show} onSaved={(s) => setShow({ ...show, ...s })} />}
          {message && <p role="status">{message}</p>}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
      <div className="toolbar">
        <h2>{t('podcasts.episodes', { count: show.total })}</h2>
        <label>
          <span className="sr">{t('podcasts.filter')}</span>
          <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
            <option value="">{t('podcasts.filter.all')}</option>
            <option value="unplayed">{sh('unplayed')}</option>
            <option value="downloaded">{t('podcasts.filter.downloaded')}</option>
          </select>
        </label>
        {(show.seasons?.length ?? 0) > 1 && (
          <label>
            <span className="sr">{sh('season')}</span>
            <select value={season} onChange={(e) => setSeason(e.target.value)}>
              <option value="">{sh('season.all')}</option>
              {show.seasons!.map((n) => (
                <option key={n} value={n}>
                  {sh('season.n', { n })}
                </option>
              ))}
            </select>
          </label>
        )}
        <button
          onClick={async () => {
            if (await confirmStep(sh('confirm'), sh('playedAll'))) void markPlayed()
          }}
        >
          {sh('playedAll')}
        </button>
      </div>
      {episodes.length === 0 && <p className="muted">{t('podcasts.noEpisodes')}</p>}
      <EpisodeList episodes={episodes} onChange={(e) => setEpisodes((l) => replace(l, e))} onOlder={(e) => void markPlayed(e.id)} />
      {episodes.length < show.total && (
        <button className="more" onClick={() => void load(episodes.length)}>
          {t('podcasts.more')}
        </button>
      )}
    </>
  )
}
