import { useEffect, useState } from 'react'
import { coverHue } from '../components/WorkCard'
import { t, type StringKey } from '../i18n'
import { pp } from '../lib/profilePageText'
import { addPage } from '../lib/pages'
import { api, ToolsError } from '../tools/api'
import './shared.css'

interface SharedBook {
  id: string
  title: string
  authors: string[]
  rating?: number | null
}
type Shared =
  | (SharedBook & { kind: 'book'; description: string; files: { id: string; name: string; format: string; size: number | null }[] })
  | { kind: 'shelf'; name: string; total: number; books: SharedBook[] }
  | { kind: 'profile'; name: string; finishedCount?: number; thisYear?: number; reading: SharedBook[]; favourites: SharedBook[]; finished: SharedBook[] }

const size = (bytes: number) => (bytes >= 1024 ** 2 ? `${Math.round(bytes / 1024 ** 2)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`)

function SharedCover({ base, book, wide }: { base: string; book: SharedBook; wide?: boolean }) {
  const [shown, setShown] = useState<boolean | null>(null)
  return (
    <div className={`cover cover-${wide ? 'lg' : 'md'} cover-${shown ? 'shown' : 'none'}`} style={{ ['--hue' as string]: coverHue(book.id) }} aria-hidden="true">
      {!shown && (
        <span className="cover-text">
          <span className="cover-title">{book.title}</span>
        </span>
      )}
      {shown !== false && <img src={`${base}/covers/${book.id}?w=${wide ? 480 : 240}`} alt="" loading={wide ? 'eager' : 'lazy'} onLoad={() => setShown(true)} onError={() => setShown(false)} />}
    </div>
  )
}

const SHELVES = ['reading', 'favourites', 'finished'] as const

/** Someone's reading, as far as they chose to show it. */
function SharedProfile({ base, shared }: { base: string; shared: Shared & { kind: 'profile' } }) {
  return (
    <>
      <h1>{pp('heading', { name: shared.name })}</h1>
      {shared.finishedCount !== undefined && <p className="muted">{pp('count', { count: shared.finishedCount, year: shared.thisYear ?? 0 })}</p>}
      {SHELVES.every((s) => !shared[s].length) && <p>{pp('empty')}</p>}
      {SHELVES.filter((s) => shared[s].length).map((s) => (
        <section key={s} aria-labelledby={`h-${s}`}>
          <h2 id={`h-${s}`}>{pp(s)}</h2>
          <ul className="grid">
            {shared[s].map((b) => (
              <li className="card" key={b.id}>
                <SharedCover base={base} book={b} />
                <span className="card-title">{b.title}</span>
                <span className="card-by">{b.authors.join(', ')}</span>
                {b.rating != null && (
                  <span className="card-by" role="img" aria-label={pp('stars', { stars: b.rating })}>
                    ★ {b.rating}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  )
}

/** What a share link opens: one book, one shelf or someone's reading, for anyone, with no way further into the library. */
export function SharedPage({ token }: { token: string }) {
  const [shared, setShared] = useState<Shared | null>(null)
  const [error, setError] = useState<'gone' | string | null>(null)
  const path = `/shared/${encodeURIComponent(token)}`
  const base = `/api/v2${path}`

  useEffect(() => {
    api<Shared>(path).then(setShared, (e: Error) => setError(e instanceof ToolsError && e.status === 404 ? 'gone' : e.message))
  }, [path])

  const more = () =>
    api<Shared>(`${path}?offset=${shared?.kind === 'shelf' ? shared.books.length : 0}`).then(
      (next) => setShared((now) => (now?.kind === 'shelf' && next.kind === 'shelf' ? { ...next, books: addPage(now.books, next.books) } : now)),
      (e: Error) => setError(e.message)
    )

  return (
    <main className="shared" id="main">
      <p className="wordmark">{t('app.name')}</p>
      {error === 'gone' && (
        <div role="alert">
          <h1>{t('shareLink.gone')}</h1>
          <p>{t('shareLink.goneHelp')}</p>
        </div>
      )}
      {error && error !== 'gone' && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!shared && !error && <p role="status">{t('common.loading')}</p>}
      {shared?.kind === 'book' && (
        <article className="shared-book">
          <SharedCover base={base} book={shared} wide />
          <div>
            <h1>{shared.title}</h1>
            {shared.authors.length > 0 && <p className="book-by">{t('work.by', { names: shared.authors.join(', ') })}</p>}
            {shared.description && <p className="description">{shared.description}</p>}
            {shared.files.length > 0 && (
              <ul className="shared-files">
                {shared.files.map((f) => (
                  <li key={f.id}>
                    <a className="button" href={`${base}/files/${f.id}`} download={f.name}>
                      {t('shareLink.download')}
                    </a>
                    <span>
                      {f.name} <span className="muted">{[t(`format.${f.format}` as StringKey), f.size && size(f.size)].filter(Boolean).join(' · ')}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </article>
      )}
      {shared?.kind === 'profile' && <SharedProfile base={base} shared={shared} />}
      {shared?.kind === 'shelf' && (
        <>
          <h1>{shared.name}</h1>
          <p className="muted">{t('library.count', { count: shared.total })}</p>
          <ul className="grid">
            {shared.books.map((b) => (
              <li className="card" key={b.id}>
                <SharedCover base={base} book={b} />
                <span className="card-title">{b.title}</span>
                <span className="card-by">{b.authors.join(', ')}</span>
              </li>
            ))}
          </ul>
          {shared.books.length < shared.total && (
            <button className="more" onClick={() => void more()}>
              {t('library.loadMore')}
            </button>
          )}
        </>
      )}
      {shared && <p className="muted shared-from">{t('shareLink.from')}</p>}
    </main>
  )
}
