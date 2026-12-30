import { ApiError, forReading, type EditionInfo, type HoldingInfo, type WorkDetail } from '@biblionox/api-client'
import { LayoutGrid } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CoverEditor } from '../components/CoverEditor'
import { Cover, CoverBackdrop, FormatChips } from '../components/WorkCard'
import { useApp } from '../context'
import { t, type StringKey } from '../i18n'
import { s } from '../tools/strings'
import { useCoverColour } from '../lib/coverColour'
import { useCrumb } from '../lib/crumb'
import { furtherElsewhere } from '../lib/further'
import { pt } from '../lib/partsText'
import { rt } from '../lib/readingText'
import { Parts } from '../library/Parts'
import { isSaved, removeOffline, saveOffline } from '../lib/offline'
import { Board, type PanelDef } from '../panels/Board'
import { p } from '../panels/text'
import { AudioTools } from '../player/AudioTools'
import { api } from '../tools/api'
import { BookHistory } from '../tools/ActivityPage'
import { mt } from '../lib/mediaText'
import { tg } from '../lib/tagsText'
import { qt } from '../lib/quotesText'
import { KeptMedia } from '../library/KeptMedia'
import { Quotes } from '../library/Quotes'
import { StartLink } from '../library/StartLink'
import { PrintProgress } from '../tools/PrintProgress'
import { usePlayer } from '../player/Player'
import { ListenLater } from '../playlists/Playlists'
import { ReadAlongPanel } from '../readalong/ReadAlongPanel'
import { NarrationPanel } from '../readers/NarrationPanel'
import { PodcastFeed } from './PodcastFeed'
import { ShareLinks } from '../share/ShareLinks'
import { PdfOcrPanel } from '../readers/PdfOcrPanel'
import { href } from '../router'
import { SimilarBooks } from '../components/SimilarBooks'
import { JournalPanel } from '../journal/JournalPanel'
import { TextFacts } from '../journal/TextFacts'
import { BookTimeLeft } from '../journal/BookTimeLeft'
import { BookSocial } from '../social/BookSocial'
import { ShelfPicker } from '../shelves/Shelves'
import { HeldElsewhere, StoreHolding } from '../stores/HeldElsewhere'
import { Sample } from '../player/Sample'
import { ConvertBook } from '../library/ConvertBook'
import { CopyToReader } from '../library/CopyToReader'
import { rulesToQuery } from '../library/address'
import { ways } from '../lib/waysText'
import { BookDetailsPanel, BookTrackers } from '../trackers/BookExtras'
import { NoctifluxPanel } from '../noctiflux/NoctifluxPanel'

function names(e: EditionInfo, roles: string[]) {
  return e.contributors
    .filter((c) => roles.includes(c.role))
    .map((c) => c.name)
    .join(', ')
}

function OfflineButton({ holding }: { holding: HoldingInfo }) {
  const { client, user } = useApp()
  // Comics in CBR, CB7 or CBT are saved as the CBZ the reader opens.
  const files = (holding.files ?? []).map(forReading)
  const [saved, setSaved] = useState<boolean | null>(null)
  const [progress, setProgress] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    isSaved(files).then(setSaved, () => setSaved(false))
  }, [holding.id])

  // People whose downloads are off can still remove what they saved before.
  if (!files.length || saved === null || (user.canDownload === false && !saved)) return null
  if (progress !== null) return <span className="muted">{t('work.saving', { percent: String(Math.round(progress * 100)) })}</span>
  return (
    <>
      <button
        onClick={async () => {
          setError(null)
          if (saved) {
            await removeOffline(files)
            setSaved(false)
            return
          }
          setProgress(0)
          try {
            await saveOffline(client, files, setProgress)
            setSaved(true)
          } catch (e) {
            setError((e as Error).message)
          } finally {
            setProgress(null)
          }
        }}
      >
        {saved ? t('work.removeDownload') : t('work.download')}
      </button>
      {saved && <span className="muted">{t('work.downloaded')}</span>}
      {error && <span className="error">{t('error.generic', { message: error })}</span>}
    </>
  )
}

function HoldingRow({ work, edition, holding, onChange }: { work: WorkDetail; edition: EditionInfo; holding: HoldingInfo; onChange: () => Promise<void> }) {
  const { user } = useApp()
  const player = usePlayer()
  const at = work.progress?.[holding.id]
  const percent = at ? Math.round(at.fraction * 100) : 0
  const resume = at && !at.finished && percent > 0
  const further = furtherElsewhere(work, holding.id, at?.finished ? 1 : (at?.fraction ?? 0))

  if (holding.kind === 'physical') {
    return (
      <>
        <p>{holding.room || holding.shelf ? t('work.shelf', { room: holding.room ?? '', shelf: holding.shelf ?? '' }) : s('physical.noShelf')}</p>
        <PrintProgress holdingId={holding.id} onSaved={onChange} />
      </>
    )
  }
  if (holding.kind === 'store') return <StoreHolding holding={holding} onRemoved={onChange} />
  if (!holding.files?.length) return <p className="muted">{t('work.noFiles')}</p>

  return (
    <div className="actions">
      {!at?.finished && percent > 0 && <BookTimeLeft workId={work.id} holdingId={holding.id} />}
      {edition.format === 'audiobook' ? (
        <button className="primary" onClick={() => player.start(work, holding.id, holding.files!, at && !at.finished ? (at.positionSec ?? 0) : 0)}>
          {resume ? t('work.resume', { percent: String(percent) }) : t('work.listen')}
        </button>
      ) : (
        <a className="button primary" href={href.read(work.id, holding.id)}>
          {resume ? t('work.resume', { percent: String(percent) }) : t('work.read')}
        </a>
      )}
      {edition.format !== 'audiobook' && (
        <a className="button" href={href.side({ workId: work.id, holdingId: holding.id })}>
          {rt('side.open')}
        </a>
      )}
      {further && edition.format === 'audiobook' && (
        <button onClick={() => player.start(work, holding.id, holding.files!, Math.round(further.fraction * (holding.files ?? []).reduce((n, f) => n + (f.durationSec ?? 0), 0)))}>
          {t('work.listenFrom', { percent: String(Math.round(further.fraction * 100)), format: t(`format.${further.format}` as StringKey).toLowerCase() })}
        </button>
      )}
      {edition.format === 'audiobook' && !at && <Sample files={holding.files} />}
      <OfflineButton holding={holding} />
      {user.role === 'admin' && holding.files.filter((f) => f.format === 'pdf').map((f) => <PdfOcrPanel key={f.id} fileId={f.id} name={f.name} />)}
      {edition.format === 'audiobook' && (
        <>
          <ListenLater workId={work.id} holdingId={holding.id} />
          {user.canDownload !== false && <PodcastFeed workId={work.id} holdingId={holding.id} />}
          <AudioTools holdingId={holding.id} files={holding.files.filter((f) => f.mime.startsWith('audio/')).length} onChanged={onChange} />
        </>
      )}
      {user.canDownload !== false && holding.files.map((f) => <ConvertBook key={f.id} file={f} onSaved={onChange} />)}
      <NoctifluxPanel holdingId={holding.id} onChanged={onChange} />
    </div>
  )
}

/** For admins: the book's age rating and tags, which the per-person limits match. */
function BookAccess({ workId }: { workId: string }) {
  const [open, setOpen] = useState(false)
  const [age, setAge] = useState('')
  const [tags, setTags] = useState('')
  const [note, setNote] = useState<string | null>(null)
  useEffect(() => {
    if (!open) return
    api<{ ageRating: number | null; tags: string[] }>(`/admin/works/${workId}/access`).then((a) => {
      setAge(a.ageRating == null ? '' : String(a.ageRating))
      setTags(a.tags.join(', '))
    })
  }, [open, workId])
  return (
    <details className="edition" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>{t('book.access')}</summary>
      <form
        className="admin-form"
        onSubmit={async (e) => {
          e.preventDefault()
          setNote(null)
          try {
            await api(`/admin/works/${workId}/access`, 'PUT', {
              ageRating: age === '' ? null : Number(age),
              tags: tags
                .split(',')
                .map((x) => x.trim())
                .filter(Boolean)
            })
            setNote(t('admin.saved'))
          } catch (err) {
            setNote((err as Error).message)
          }
        }}
      >
        <label>
          {t('book.ageRating')}
          <input type="number" min={0} max={21} value={age} onChange={(e) => setAge(e.target.value)} />
        </label>
        <label>
          {t('book.tags')}
          <input value={tags} onChange={(e) => setTags(e.target.value)} />
        </label>
        <button className="primary">{t('common.save')}</button>
        {note && <p role="status">{note}</p>}
      </form>
    </details>
  )
}

export function Book({ id }: { id: string }) {
  const { client, user } = useApp()
  const [work, setWork] = useState<WorkDetail | null>(null)
  const [missing, setMissing] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const [arranging, setArranging] = useState(false)
  const presets = useMemo(
    () => [
      { name: p('preset.simple'), layout: { hidden: ['elsewhere', 'readalong', 'similar', 'social', 'narration', 'details', 'access', 'history'] } },
      { name: p('preset.sideBySide'), layout: { order: ['copies', 'journal', 'about', 'social', 'readalong', 'narration', 'similar', 'elsewhere', 'details', 'access', 'history'], width: { copies: 3 as const, journal: 3 as const, about: 3 as const, social: 3 as const, readalong: 3 as const, narration: 3 as const } } }
    ],
    []
  )
  useCrumb(work?.title)
  const colours = useCoverColour(work)

  const request = useRef(0)
  const reload = useCallback(async () => {
    const generation = ++request.current
    setMissing(false)
    setFailed(null)
    try {
      const next = await client.work(id)
      if (generation === request.current) setWork(next)
    } catch (e) {
      if (generation !== request.current) return
      if (e instanceof ApiError && e.status === 404) setMissing(true)
      // Anything else (the server is away, say) is said, rather than left as "Loading" for good.
      else setFailed((e as Error).message)
    }
  }, [client, id])
  useEffect(() => {
    setWork(null)
    void reload()
    return () => { request.current++ }
  }, [reload])

  if (missing) return <p>{t('work.notFound')}</p>
  if (!work && failed)
    return (
      <p className="error" role="alert">
        {t('error.generic', { message: failed })}
      </p>
    )
  if (!work) return <p aria-busy="true">{t('reader.loading')}</p>

  const authors = work.contributors.filter((c) => c.role === 'author' || c.role === 'writer').map((c) => c.name)

  const admin = user.role === 'admin' && !user.kidsMode
  const copies = work.editions.filter((e) => e.holdings.length)
  const panels: PanelDef[] = [
    { id: 'about', title: p('book.about'), content: work.description ? <p className="description">{work.description}</p> : null },
    {
      id: 'copies',
      title: p('book.copies'),
      content: copies.length
        ? copies.map((e) => (
            <section key={e.id} className="edition" aria-label={t(`format.${e.format}` as StringKey)}>
              <h2>{t(`format.${e.format}` as StringKey)}</h2>
              {e.format === 'audiobook' && names(e, ['narrator']) && <p className="muted">{t('work.narratedBy', { names: names(e, ['narrator']) })}</p>}
              {e.holdings.map((h) => (
                <HoldingRow key={h.id} work={work} edition={e} holding={h} onChange={reload} />
              ))}
            </section>
          ))
        : null
    },
    { id: 'parts', title: pt('title'), content: <Parts key={work.id} workId={work.id} admin={admin} /> },
    { id: 'quotes', title: qt('title'), content: <Quotes key={work.id} workId={work.id} /> },
    { id: 'media', title: mt('title'), content: <KeptMedia key={work.id} workId={work.id} admin={admin} /> },
    { id: 'start', title: tg('title'), content: <StartLink key={work.id} work={work} /> },
    { id: 'elsewhere', title: p('book.elsewhere'), content: <HeldElsewhere workId={work.id} onAdded={reload} /> },
    { id: 'readalong', title: p('book.readalong'), content: <ReadAlongPanel work={work} /> },
    { id: 'journal', title: t('journal.title'), content: <JournalPanel work={work} /> },
    { id: 'similar', title: t('work.similar'), content: <SimilarBooks key={work.id} workId={work.id} /> },
    { id: 'social', title: p('book.social'), content: <BookSocial workId={work.id} /> },
    { id: 'narration', title: p('book.narration'), content: <NarrationPanel work={work} onMade={reload} /> },
    { id: 'details', title: p('book.details'), content: user.role === 'admin' ? <BookDetailsPanel workId={work.id} onChange={reload} /> : null },
    { id: 'access', title: t('book.access'), content: admin ? <BookAccess workId={work.id} /> : null },
    { id: 'history', title: p('book.history'), content: admin ? <BookHistory workId={work.id} /> : null }
  ]

  return (
    <article className="book" style={colours}>
      <CoverBackdrop key={`b${work.coverUrl}`} work={work} />
      <div className="book-cover">
        <Cover key={work.coverUrl} work={work} size="lg" />
        <CoverEditor work={work} onChange={reload} />
      </div>
      <div className="book-main">
        <h1>{work.title}</h1>
        {work.subtitle && <p className="subtitle">{work.subtitle}</p>}
        {authors.length > 0 && <p className="book-by">{t('work.by', { names: authors.join(', ') })}</p>}
        {work.series.map((s) => (
          <p key={s.id} className="book-series">
            <a href={href.person('series', s.id)}>{s.position ? t('work.seriesPosition', { name: s.name, n: s.position }) : s.name}</a>
          </p>
        ))}
        {(work.ddc || work.lcc) && (
          <p className="muted">
            {work.ddc && <a href={`${href.library()}?${rulesToQuery({ ddc: work.ddc.slice(0, 3), sort: 'ddc' })}`}>{ways('classes.deweyIs', { number: work.ddc })}</a>}
            {work.ddc && work.lcc && ' · '}
            {work.lcc && <a href={`${href.library()}?${rulesToQuery({ lcc: /^[A-Z]+\d+/.exec(work.lcc)?.[0], sort: 'lcc' })}`}>{ways('classes.congressIs', { number: work.lcc })}</a>}
          </p>
        )}
        <FormatChips formats={work.formats} />
        <TextFacts workId={work.id} />
        <ShelfPicker workId={work.id} />
        <BookTrackers workId={work.id} />
        <p className="actions">
          <button type="button" className="with-icon" aria-expanded={arranging} onClick={() => setArranging((a) => !a)}>
            <LayoutGrid size={16} aria-hidden="true" /> {p('arrange')}
          </button>
        </p>
        {work.editions.some((e) => e.format !== 'audiobook' && e.holdings.some((h) => h.files?.length)) && <CopyToReader workIds={[work.id]} />}
        <ShareLinks workId={work.id} />
        <Board screen="book" panels={panels} presets={presets} arranging={arranging} onArrange={setArranging} />
      </div>
    </article>
  )
}
