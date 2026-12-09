import type { ReadAlongInfo, WorkDetail } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { useApp } from '../context'
import { t, type StringKey } from '../i18n'
import { href } from '../router'

const ACTIVE = ['queued', 'aligning', 'paused']
const STAGES = ['queued', 'prepare', 'emit', 'markup', 'align', 'map']

function stateText(r: ReadAlongInfo): string {
  switch (r.state) {
    case 'aligning': {
      const stage = STAGES.includes(r.stage ?? '') ? t(`readalong.stage.${r.stage}` as StringKey) : t('readalong.stage.queued')
      return t('readalong.state.aligning', { stage, percent: String(Math.round(r.progress * 100)) })
    }
    case 'failed':
      return t('readalong.state.failed', { error: r.error ?? '' })
    case 'ready':
      return t('readalong.state.ready', { matched: String(r.stats?.matched ?? 0), total: String(r.stats?.sentences ?? 0) })
    default:
      return t(`readalong.state.${r.state}` as StringKey)
  }
}

/** On the book page when the book has both an EPUB and an audiobook. */
export function ReadAlongPanel({ work }: { work: WorkDetail }) {
  const { client, user } = useApp()
  const [list, setList] = useState<ReadAlongInfo[] | null>(null)
  const [configured, setConfigured] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const isAdmin = user.role === 'admin'

  const ebookHolding = work.editions
    .filter((e) => e.format === 'ebook')
    .flatMap((e) => e.holdings)
    .find((h) => h.files?.some((f) => ['epub', 'kepub'].includes(f.format.toLowerCase())))
  const audioHolding = work.editions
    .filter((e) => e.format === 'audiobook')
    .flatMap((e) => e.holdings)
    .find((h) => h.files?.length)

  const load = () =>
    client.readAlongs(work.id).then(
      (r) => {
        setList(r.readAlongs)
        setConfigured(r.configured)
      },
      () => setList([])
    )

  useEffect(() => {
    if (ebookHolding && audioHolding) void load()
  }, [work.id])

  // Follow progress while one is being made.
  const busy = list?.some((r) => ACTIVE.includes(r.state))
  useEffect(() => {
    if (!busy) return
    const timer = setInterval(() => void load(), 3000)
    return () => clearInterval(timer)
  }, [busy])

  if (!ebookHolding || !audioHolding || !list) return null
  if (!list.length && !isAdmin) return null

  async function make() {
    setError(null)
    try {
      await client.createReadAlong(work.id)
      await load()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <section className="edition readalong" aria-label={t('readalong.title')}>
      <h2>{t('readalong.title')}</h2>
      <p className="muted">{t('readalong.about')}</p>
      {list.map((r) => {
        const holding = work.editions.flatMap((e) => e.holdings).find((h) => h.files?.some((f) => f.id === r.textFileId))
        return (
          <div key={r.id} className="readalong">
            <p role="status">{stateText(r)}</p>
            {r.state === 'aligning' && <progress max={1} value={r.progress} aria-label={t('readalong.title')} />}
            <div className="actions">
              {r.hasMap && holding && (
                <a className="button primary" href={href.read(work.id, holding.id, true)}>
                  {t('readalong.open')}
                </a>
              )}
              {r.hasMap && (
                <a className="button" href={client.readAlongEpubUrl(r.id)} download>
                  {t('readalong.export')}
                </a>
              )}
              {isAdmin && configured && !ACTIVE.includes(r.state) && r.state !== 'ready' && <button onClick={make}>{t('readalong.remake')}</button>}
            </div>
          </div>
        )
      })}
      {isAdmin && !list.length && (configured ? <button onClick={make}>{t('readalong.make')}</button> : <p className="muted">{t('readalong.notSetUp')}</p>)}
      {error && <p className="error">{t('error.generic', { message: error })}</p>}
    </section>
  )
}
