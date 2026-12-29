import type { JournalPatch, ReadThrough, ReadingSessionInfo, UserStatus, WorkDetail, WorkJournal } from '@biblionox/api-client'
import { sit, type SittingKey } from '../lib/sittingText'
import { MOOD_FACES } from './SittingNote'
import { useEffect, useState, type FormEvent } from 'react'
import { useApp } from '../context'
import { t, type StringKey } from '../i18n'
import { trk } from '../lib/trackingText'
import { isIncognito, setIncognito } from '../lib/incognito'
import { api } from '../tools/api'
import { duration, shortDate } from './format'
import { FinishBy } from './FinishBy'
import { Impressions } from './Impressions'
import { LogReading } from './LogReading'
import { OwnDetailsPanel } from './OwnDetails'
import { Stars } from './Stars'

export const USER_STATUSES: UserStatus[] = ['want', 'reading', 'paused', 'finished', 'dnf']

const dateInput = (iso: string | null) => (iso ? iso.slice(0, 10) : '')

function ReadRow({ read, onSaved, onDelete }: { read: ReadThrough; onSaved: (r: ReadThrough) => void; onDelete: () => void }) {
  const { client } = useApp()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState({ outcome: read.outcome, startedAt: dateInput(read.startedAt), finishedAt: dateInput(read.finishedAt), note: read.note ?? '' })
  const [error, setError] = useState<string | null>(null)
  const when = [read.startedAt && t('journal.started', { date: shortDate(read.startedAt) }), read.finishedAt && t('journal.ended', { date: shortDate(read.finishedAt) })].filter(Boolean).join(', ')

  if (!editing)
    return (
      <li>
        <strong>{t(`journal.outcome.${read.outcome}` as StringKey)}</strong> {when && <span className="muted">{when}</span>} {read.note && <q>{read.note}</q>}{' '}
        <button className="link" onClick={() => setEditing(true)}>
          {t('journal.edit')}
        </button>
      </li>
    )
  return (
    <li>
      <form
        className="inline-form"
        onSubmit={async (e) => {
          e.preventDefault()
          setError(null)
          try {
            onSaved(await client.updateRead(read.id, { note: draft.note || null, outcome: draft.outcome, startedAt: draft.startedAt || null, finishedAt: draft.outcome === 'reading' ? null : draft.finishedAt || null }))
            setEditing(false)
          } catch (err) {
            setError((err as Error).message)
          }
        }}
      >
        <OutcomeFields draft={draft} onChange={setDraft} />
        <button className="primary" type="submit">
          {t('journal.save')}
        </button>
        <button type="button" onClick={() => setEditing(false)}>
          {t('common.cancel')}
        </button>
        <button
          type="button"
          onClick={() =>
            client.deleteRead(read.id).then(onDelete, (err: Error) => setError(err.message))
          }
        >
          {t('journal.deleteRead')}
        </button>
        {error && (
          <span className="error" role="alert">
            {error}
          </span>
        )}
      </form>
    </li>
  )
}

type Draft = { outcome: ReadThrough['outcome']; startedAt: string; finishedAt: string; note: string }

function OutcomeFields({ draft, onChange }: { draft: Draft; onChange: (d: Draft) => void }) {
  return (
    <>
      <select aria-label={t('journal.outcome')} value={draft.outcome} onChange={(e) => onChange({ ...draft, outcome: e.target.value as Draft['outcome'] })}>
        {(['finished', 'dnf', 'reading'] as const).map((o) => (
          <option key={o} value={o}>
            {t(`journal.outcome.${o}` as StringKey)}
          </option>
        ))}
      </select>
      <label>
        {t('journal.startDate')} <input type="date" value={draft.startedAt} onChange={(e) => onChange({ ...draft, startedAt: e.target.value })} />
      </label>
      {draft.outcome !== 'reading' && (
        <label>
          {t('journal.endDate')} <input type="date" value={draft.finishedAt} onChange={(e) => onChange({ ...draft, finishedAt: e.target.value })} />
        </label>
      )}
      <label className="read-note">
        {trk(draft.outcome === 'dnf' ? 'note.why' : 'note.label')} <input type="text" maxLength={2000} value={draft.note} onChange={(e) => onChange({ ...draft, note: e.target.value })} />
      </label>
    </>
  )
}

/** The person's own journal for a book, on its page: status, stars, review, read-throughs and sittings. */
export function JournalPanel({ work }: { work: WorkDetail }) {
  const { client } = useApp()
  const [journal, setJournal] = useState<WorkJournal | null>(null)
  const [sessions, setSessions] = useState<ReadingSessionInfo[] | null>(null)
  const [review, setReview] = useState('')
  const [adding, setAdding] = useState<Draft | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const holdingIds = work.editions.flatMap((e) => e.holdings.map((h) => h.id))
  const [incognito, setIncog] = useState(() => holdingIds.length > 0 && holdingIds.every(isIncognito))

  useEffect(() => {
    client.journal(work.id).then(
      (j) => {
        setJournal(j)
        setReview(j.review ?? '')
      },
      () => setJournal(null)
    )
  }, [client, work.id])

  if (!journal) return null

  // What the server works out from the change: the day's share, and the place after logging.
  const refresh = () =>
    client.journal(work.id).then(
      (j) => setJournal((old) => (old ? { ...old, finishBy: j.finishBy, finishPlan: j.finishPlan } : j)),
      () => undefined
    )

  async function patch(p: JournalPatch) {
    setError(null)
    setSaved(false)
    try {
      const next = await client.updateJournal(work.id, p)
      setJournal((j) => (j ? { ...j, ...next } : j))
      setSaved(true)
    } catch (err) {
      setError((err as Error).message)
    }
  }

  async function addRead(e: FormEvent) {
    e.preventDefault()
    if (!adding) return
    setError(null)
    try {
      const read = await client.addRead(work.id, { note: adding.note || null, outcome: adding.outcome, startedAt: adding.startedAt || null, finishedAt: adding.outcome === 'reading' ? null : adding.finishedAt || null })
      setJournal((j) => (j ? { ...j, reads: [read, ...j.reads], timesRead: j.timesRead + (read.outcome === 'finished' ? 1 : 0) } : j))
      setAdding(null)
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const replaceRead = (r: ReadThrough) =>
    setJournal((j) => {
      if (!j) return j
      const reads = j.reads.map((x) => (x.id === r.id ? r : x))
      return { ...j, reads, timesRead: reads.filter((x) => x.outcome === 'finished').length }
    })
  const dropRead = (id: string) =>
    setJournal((j) => {
      if (!j) return j
      const reads = j.reads.filter((x) => x.id !== id)
      return { ...j, reads, timesRead: reads.filter((x) => x.outcome === 'finished').length }
    })

  return (
    <section className="journal" aria-labelledby="h-journal">
      <h2 id="h-journal">{t('journal.title')}</h2>
      <div className="journal-row">
        <label>
          {t('journal.status')}
          <select value={journal.status ?? ''} onChange={(e) => patch({ status: (e.target.value || null) as UserStatus | null })}>
            <option value="">{t('journal.status.auto')}</option>
            {USER_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`journal.status.${s}` as StringKey)}
              </option>
            ))}
          </select>
        </label>
        <Stars value={journal.rating} onChange={(rating) => patch({ rating })} />
        <button aria-pressed={journal.favourite} onClick={() => patch({ favourite: !journal.favourite })}>
          {journal.favourite ? t('journal.favourited') : t('journal.favourite')}
        </button>
        {!work.editions.some((e) => e.format === 'physical') && (
          <button
            aria-pressed={!!journal.wantPrint}
            title={t('journal.wantPrintHelp')}
            onClick={async () => {
              setError(null)
              try {
                await api(`/physical/wishlist/${work.id}`, 'PUT', { want: !journal.wantPrint })
                setJournal((j) => (j ? { ...j, wantPrint: !j.wantPrint } : j))
              } catch (err) {
                setError((err as Error).message)
              }
            }}
          >
            {journal.wantPrint ? t('journal.wantPrintOn') : t('journal.wantPrint')}
          </button>
        )}
      </div>
      <form
        className="journal-review"
        onSubmit={(e) => {
          e.preventDefault()
          patch({ review: review.trim() || null })
        }}
      >
        <label htmlFor="journal-review">{t('journal.review')}</label>
        <textarea id="journal-review" rows={4} maxLength={20000} value={review} onChange={(e) => setReview(e.target.value)} />
        <div className="actions">
          <label>
            <input type="checkbox" checked={journal.reviewSpoilers} onChange={(e) => patch({ reviewSpoilers: e.target.checked })} /> {t('journal.spoilers')}
          </label>
          <label>
            <input type="checkbox" checked={journal.private} onChange={(e) => patch({ private: e.target.checked })} /> {t('journal.private')}
          </label>
          <button type="submit">{t('journal.saveReview')}</button>
          {saved && (
            <span className="muted" role="status">
              {t('journal.saved')}
            </span>
          )}
        </div>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      <FinishBy finishBy={journal.finishBy ?? null} plan={journal.finishPlan ?? null} onChange={(finishBy) => void patch({ finishBy }).then(refresh)} />
      {work.editions.some((e) => e.holdings.length > 0) && (
        <LogReading
          key={`log-${work.id}`}
          workId={work.id}
          onLogged={() => {
            void refresh()
            client.readingSessions({ workId: work.id, limit: 50 }).then(
              (r) => setSessions(r.sessions),
              () => undefined
            )
          }}
        />
      )}

      <Impressions key={work.id} workId={work.id} audio={work.editions.some((e) => e.format === 'audiobook')} />

      <OwnDetailsPanel key={`own-${work.id}`} work={work} />

      <h3>{journal.timesRead > 1 ? t('journal.readTimes', { n: String(journal.timesRead) }) : t('journal.reads')}</h3>
      {journal.reads.length === 0 && <p className="muted">{t('journal.noReads')}</p>}
      <ul className="journal-reads">
        {journal.reads.map((r) => (
          <ReadRow key={r.id} read={r} onSaved={replaceRead} onDelete={() => dropRead(r.id)} />
        ))}
      </ul>
      {adding ? (
        <form className="inline-form" onSubmit={addRead}>
          <OutcomeFields draft={adding} onChange={setAdding} />
          <button className="primary" type="submit">
            {t('journal.save')}
          </button>
          <button type="button" onClick={() => setAdding(null)}>
            {t('common.cancel')}
          </button>
        </form>
      ) : (
        <button className="link" onClick={() => setAdding({ outcome: 'finished', startedAt: '', finishedAt: new Date().toISOString().slice(0, 10), note: '' })}>
          {t('journal.addRead')}
        </button>
      )}

      <details
        onToggle={(e) => {
          if ((e.target as HTMLDetailsElement).open && !sessions) client.readingSessions({ workId: work.id, limit: 50 }).then((r) => setSessions(r.sessions), () => setSessions([]))
        }}
      >
        <summary>{t('journal.sessions')}</summary>
        {sessions?.length === 0 && <p className="muted">{t('journal.noSessions')}</p>}
        <ul className="journal-sessions">
          {sessions?.map((s) => (
            <li key={s.id}>
              {new Date(s.startedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })} · {duration(s.seconds)}
              {s.fromFraction != null && s.toFraction != null && ` · ${Math.round(s.fromFraction * 100)}% → ${Math.round(s.toFraction * 100)}%`}
              {s.mood && (
                <>
                  {' · '}
                  <span aria-hidden="true">{MOOD_FACES[s.mood]}</span> {sit(`mood.${s.mood}` as SittingKey)}
                </>
              )}
              {s.device && <span className="muted"> · {s.device}</span>}{' '}
              <button
                className="link"
                aria-label={t('journal.deleteSessionOf', { date: shortDate(s.startedAt) })}
                onClick={() =>
                  client.deleteReadingSession(s.id).then(
                    () => setSessions((list) => list?.filter((x) => x.id !== s.id) ?? null),
                    (err: Error) => setError(err.message)
                  )
                }
              >
                {t('journal.deleteSession')}
              </button>
            </li>
          ))}
        </ul>
      </details>

      {holdingIds.length > 0 && (
        <label className="journal-incognito">
          <input
            type="checkbox"
            checked={incognito}
            onChange={(e) => {
              setIncognito(holdingIds, e.target.checked)
              setIncog(e.target.checked)
            }}
          />{' '}
          {t('journal.incognito')}
          <span className="muted"> {t('journal.incognitoHelp')}</span>
        </label>
      )}

      {journal.others.length > 0 && (
        <>
          <h3>{t('journal.others')}</h3>
          <ul className="journal-others">
            {journal.others.map((o, i) => (
              <li key={i}>
                <strong>{o.username ?? t('journal.someone')}</strong> <Stars value={o.rating} />
                {o.review &&
                  (o.reviewSpoilers ? (
                    <details>
                      <summary>{t('journal.spoilerReview')}</summary>
                      <p className="description">{o.review}</p>
                    </details>
                  ) : (
                    <p className="description">{o.review}</p>
                  ))}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
