import type { SearchHit, SearchResults } from '@biblionox/api-client'
import { useEffect, useState, type FormEvent } from 'react'
import { ScrollRow } from '../components/ScrollRow'
import { Cover, WorkCard } from '../components/WorkCard'
import { useApp } from '../context'
import { t } from '../i18n'
import { href, navigate } from '../router'

/** Formats the web reader opens at a match; other files open on the book page instead. */
const READABLE = /\.(epub|kepub|fb2|fbz|txt|md|x?html?|docx|odt|rtf)$/i

function hitLink(h: SearchHit, q: string, fileNames: Map<string, string>): string {
  const name = fileNames.get(h.fileId)
  if (name && !READABLE.test(name)) return href.work(h.workId)
  return href.find(h.workId, h.holdingId, q, h.href)
}

/** One search box for the whole library: books, people, series, shelves, highlights, and words inside books. */
export function SearchPage({ q }: { q: string }) {
  const { client } = useApp()
  const [text, setText] = useState(q)
  const [results, setResults] = useState<SearchResults | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => setText(q), [q])
  useEffect(() => {
    setResults(null)
    setError(null)
    if (!q.trim()) return
    let live = true
    client.search(q, { limit: 24 }).then(
      (r) => live && setResults(r),
      (e: Error) => live && setError(e.message)
    )
    return () => {
      live = false
    }
  }, [client, q])

  const submit = (e: FormEvent) => {
    e.preventDefault()
    navigate(href.search(text.trim()))
  }

  const words = (results?.terms ?? []).join(' ')
  const nothing =
    results && !results.works.length && !results.authors.length && !results.series.length && !results.highlights.length && !results.shelves.length && !results.inside.length

  return (
    <>
      <h1>{t('search.title')}</h1>
      <form role="search" className="toolbar search-form" onSubmit={submit}>
        <input type="search" aria-label={t('search.label')} placeholder={t('search.placeholder')} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
        <button>{t('search.go')}</button>
      </form>
      <p className="muted">
        {t('search.tip')} {t('search.fieldTip')}
      </p>
      {error && <p role="alert">{t('error.generic', { message: error })}</p>}
      {q && !results && !error && <p aria-busy="true">{t('search.searching')}</p>}
      {results && results.terms.length === 0 && <p>{t('search.tooShort')}</p>}
      {results?.corrected && <p role="status">{t('search.corrected', { q: results.corrected })}</p>}
      {nothing && results.terms.length > 0 && <p>{t('search.none', { q })}</p>}

      {results && results.works.length > 0 && (
        <section aria-labelledby="s-books">
          <h2 id="s-books">{t('search.books', { count: results.totalWorks })}</h2>
          <ScrollRow>
            {results.works.map((w) => (
              <WorkCard key={w.id} work={w} />
            ))}
          </ScrollRow>
          {results.totalWorks > results.works.length && <p className="muted">{t('search.moreBooks', { shown: String(results.works.length) })}</p>}
        </section>
      )}

      {results && (results.authors.length > 0 || results.series.length > 0) && (
        <section aria-labelledby="s-people">
          <h2 id="s-people">{t('search.people')}</h2>
          <ul className="search-chips">
            {results.authors.map((a) => (
              <li key={a.id}>
                <a href={href.person('authors', a.id)}>{a.name}</a> <span className="muted">{t('search.bookCount', { count: a.books })}</span>
              </li>
            ))}
            {results.series.map((s) => (
              <li key={s.id}>
                <a href={href.person('series', s.id)}>{s.name}</a> <span className="muted">{t('search.seriesCount', { count: s.books })}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {results && results.inside.length > 0 && <InsideBooks hits={results.inside} q={words} />}
      {results && !results.fullText && results.terms.length > 0 && <p className="muted">{t('search.fullTextOff')}</p>}

      {results && results.highlights.length > 0 && (
        <section aria-labelledby="s-highlights">
          <h2 id="s-highlights">{t('search.highlights')}</h2>
          <ul className="search-hits">
            {results.highlights.map((h) => (
              <li key={h.id}>
                {h.workId && h.holdingId && h.locator ? (
                  <a href={href.read(h.workId, h.holdingId)}>{h.bookTitle ?? t('search.untitled')}</a>
                ) : h.workId ? (
                  <a href={href.work(h.workId)}>{h.bookTitle ?? t('search.untitled')}</a>
                ) : (
                  <strong>{h.bookTitle ?? t('search.untitled')}</strong>
                )}
                {h.text && <blockquote>{h.text}</blockquote>}
                {h.note && <p className="muted">{h.note}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {results && results.shelves.length > 0 && (
        <section aria-labelledby="s-shelves">
          <h2 id="s-shelves">{t('search.shelves')}</h2>
          <ul className="search-chips">
            {results.shelves.map((s) => (
              <li key={s.id}>
                <a href={href.shelf(s.id)}>{s.name}</a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

function InsideBooks({ hits, q }: { hits: SearchHit[]; q: string }) {
  const { client } = useApp()
  const [names, setNames] = useState(new Map<string, string>())
  // The file names tell which hits the web reader can open; one request per book.
  useEffect(() => {
    let live = true
    const works = [...new Set(hits.map((h) => h.workId))]
    Promise.all(works.map((id) => client.work(id).catch(() => null))).then((list) => {
      if (!live) return
      const m = new Map<string, string>()
      for (const w of list) for (const e of w?.editions ?? []) for (const h of e.holdings) for (const f of h.files ?? []) m.set(f.id, f.name)
      setNames(m)
    })
    return () => {
      live = false
    }
  }, [client, hits])

  const byWork = new Map<string, SearchHit[]>()
  for (const h of hits) byWork.set(h.workId, [...(byWork.get(h.workId) ?? []), h])
  return (
    <section aria-labelledby="s-inside">
      <h2 id="s-inside">{t('search.inside')}</h2>
      <ul className="search-hits">
        {[...byWork.entries()].map(([workId, list]) => (
          <li key={workId}>
            <a className="hit-book" href={href.work(workId)}>
              <Cover work={{ id: workId, title: '' }} size="sm" />
              <strong>{list[0].title ?? t('search.untitled')}</strong>
            </a>
            <ul className="plain">
              {list.map((h) => (
                <li key={`${h.fileId}-${h.seq}`}>
                  <a href={hitLink(h, q, names)}>
                    {h.chapter && <span className="muted">{h.chapter}: </span>}
                    {h.snippet.before}
                    <mark>{h.snippet.match}</mark>
                    {h.snippet.after}
                  </a>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  )
}
