import type { DiscoveryOffer, DiscoveryShelfData, DiscoveryShelfId, Money } from '@biblionox/api-client'
import { ExternalLink } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { ScrollRow } from '../components/ScrollRow'
import { coverHue } from '../components/WorkCard'
import { useApp } from '../context'
import { currentLocale, formatDate, t, type StringKey } from '../i18n'
import { href } from '../router'

export function money(m: Money): string {
  try {
    return new Intl.NumberFormat(currentLocale() === 'qps' ? 'en' : currentLocale(), { style: 'currency', currency: m.currency }).format(m.amount)
  } catch {
    return `${m.amount.toFixed(2)} ${m.currency}`
  }
}

/** A row of deals or free books from outside the library. Fills in when the sources answer. */
export function DiscoveryRow({ shelf, title, hasSources, isAdmin }: { shelf: DiscoveryShelfId; title: string; hasSources: boolean; isAdmin: boolean }) {
  const { client } = useApp()
  const [data, setData] = useState<DiscoveryShelfData | null>(null)
  const [minDiscount, setMinDiscount] = useState<number | null>(null)
  const tries = useRef(0)

  useEffect(() => {
    if (!hasSources) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const ask = () =>
      client.discover(shelf).then(
        (d) => {
          if (!live) return
          setData(d)
          // Sources that took too long are still being asked: look again shortly, a few times.
          if (d.pending && tries.current++ < 3) timer = setTimeout(ask, 6000)
        },
        () => live && setData({ shelf, items: [], problems: [], pending: false })
      )
    void ask()
    if (isAdmin) client.discoverySettings().then((s) => live && setMinDiscount(s.minDiscount), () => undefined)
    return () => {
      live = false
      if (timer) clearTimeout(timer)
    }
  }, [client, shelf, hasSources, isAdmin])

  const headingId = `h-${shelf}`
  const deals = shelf === 'deals-digital' || shelf === 'deals-print'
  const empty = data && data.items.length === 0 && !data.pending
  // People who aren't admins don't need an empty row.
  if (empty && !isAdmin) return null
  return (
    <section aria-labelledby={headingId} className="home-row discovery-row" aria-busy={!data || data.pending}>
      <div className="row-head">
        <h2 id={headingId}>{title}</h2>
        {deals && data && data.items.length > 0 && <span className="muted row-note">{t('home.offer.priceNote')}</span>}
      </div>
      {!hasSources && <p className="muted">{t('home.offer.noSources')}</p>}
      {hasSources && !data && <p className="muted">{t('home.offer.loading')}</p>}
      {empty && <p className="muted">{!deals ? t('home.offer.noFree') : t('home.offer.noDeals', { n: String(minDiscount ?? 50) })}</p>}
      {data && data.items.length > 0 && (
        <ScrollRow>
          {data.items.map((o) => (
            <OfferCard key={o.key} offer={o} canAdd={isAdmin} popular={shelf === 'popular'} />
          ))}
        </ScrollRow>
      )}
      {isAdmin && data && data.problems.length > 0 && (
        <ul className="muted discovery-problems">
          {data.problems.map((p) => (
            <li key={p.source}>{t('home.offer.problem', { source: p.source, error: p.error })}</li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** The cover from the shop; a coloured card with the title when there is none. */
function OfferCover({ offer }: { offer: DiscoveryOffer }) {
  const [state, setState] = useState<'loading' | 'shown' | 'none'>(offer.coverUrl ? 'loading' : 'none')
  return (
    <div className={`cover cover-md cover-${state}`} style={{ ['--hue' as string]: coverHue(offer.title + offer.store) }} aria-hidden="true">
      {state !== 'shown' && (
        <span className="cover-text">
          <span className="cover-title">{offer.title}</span>
          {offer.authors[0] && <span className="cover-by">{offer.authors[0]}</span>}
        </span>
      )}
      {state !== 'none' && (
        // The shop doesn't learn which page the picture was shown on.
        <img src={offer.coverUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onLoad={() => setState('shown')} onError={() => setState('none')} />
      )}
    </div>
  )
}

function OfferCard({ offer, canAdd, popular }: { offer: DiscoveryOffer; canAdd: boolean; popular: boolean }) {
  const { client } = useApp()
  const [adding, setAdding] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle')
  const [addedWork, setAddedWork] = useState<string | null>(null)
  const [error, setError] = useState('')
  // A chart gives no prices, which doesn't make its books free.
  const free = popular ? offer.price?.amount === 0 : !offer.price || offer.price.amount === 0
  const was = offer.listPrice ?? offer.wasPrice

  const add = async () => {
    setAdding('busy')
    try {
      const { jobId } = await client.addFreeBook(offer.key)
      // Downloading takes a moment; check every two seconds for up to three minutes.
      for (let i = 0; i < 90; i++) {
        await new Promise((r) => setTimeout(r, 2000))
        const s = await client.freeBookStatus(jobId)
        if (s.status === 'done') {
          setAddedWork(s.workId)
          setAdding('done')
          return
        }
        if (s.status === 'failed' || s.status === 'cancelled') throw new Error(s.error ?? s.status)
      }
      throw new Error('timeout')
    } catch (err) {
      setError((err as Error).message)
      setAdding('failed')
    }
  }

  return (
    <li className="card offer-card">
      <a href={offer.url} target="_blank" rel="noopener noreferrer">
        <span className="card-art">
          <OfferCover offer={offer} />
          {offer.discountPercent != null && offer.discountPercent > 0 && !free && <span className="deal-badge">{t('home.offer.off', { n: String(offer.discountPercent) })}</span>}
          {free && <span className="deal-badge free">{t('home.offer.free')}</span>}
        </span>
        <span className="card-title">{offer.title}</span>
        {offer.authors.length > 0 && <span className="card-by">{offer.authors.join(', ')}</span>}
        <span className="offer-price">
          {!free && offer.price && <strong>{money(offer.price)}</strong>}
          {!free && was && <s className="muted">{t('home.offer.was', { price: money(was) })}</s>}
        </span>
        <span className="card-series">
          {t(`home.offer.format.${offer.format}` as StringKey)}
          {offer.condition ? ` · ${offer.condition}` : ''}
        </span>
        <span className="card-series offer-store">
          {t('home.offer.at', { store: offer.store })} <ExternalLink size={11} aria-hidden="true" />
          <span className="sr">{t('home.offer.newTab')}</span>
        </span>
        {offer.endsAt && <span className="card-series">{t('home.offer.ends', { date: formatDate(offer.endsAt, { month: 'short', day: 'numeric' }) })}</span>}
      </a>
      {offer.ownedWorkId ? (
        <a className="offer-owned" href={href.work(offer.ownedWorkId)}>
          {t('home.offer.owned')}
        </a>
      ) : popular ? (
        <AskFor offer={offer} />
      ) : (
        canAdd &&
        offer.download && (
          <>
            {adding === 'done' && addedWork ? (
              <a className="offer-owned" href={href.work(addedWork)}>
                {t('home.offer.added')}
              </a>
            ) : (
              <button type="button" className="offer-add" onClick={() => void add()} disabled={adding === 'busy'}>
                {adding === 'busy' ? t('home.offer.adding') : t('home.offer.add')}
              </button>
            )}
            {adding === 'failed' && (
              <span className="offer-error" role="alert">
                {t('home.offer.addFailed', { error })}
              </span>
            )}
          </>
        )
      )}
    </li>
  )
}

/** Asks for a book that isn't in the library, as from the Requests page. */
function AskFor({ offer }: { offer: DiscoveryOffer }) {
  const { client, user } = useApp()
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle')
  const [error, setError] = useState<string | null>(null)
  if (user.role === 'guest' || user.kidsMode) return null
  const ask = async () => {
    setState('busy')
    setError(null)
    try {
      await client.createRequest({ format: offer.format === 'audiobook' ? 'audiobook' : 'ebook', title: offer.title, author: offer.authors[0], candidate: { title: offer.title, ...(offer.authors.length ? { authors: offer.authors } : {}) } })
      setState('done')
    } catch (e) {
      setError((e as Error).message)
      setState('idle')
    }
  }
  return (
    <>
      {state === 'done' ? (
        <span className="offer-owned" role="status">
          {t('series.asked')}
        </span>
      ) : (
        <button type="button" className="offer-add" disabled={state === 'busy'} aria-label={t('home.offer.askNamed', { title: offer.title })} onClick={() => void ask()}>
          {t('home.offer.ask')}
        </button>
      )}
      {error && (
        <span className="offer-error" role="alert">
          {error}
        </span>
      )}
    </>
  )
}
