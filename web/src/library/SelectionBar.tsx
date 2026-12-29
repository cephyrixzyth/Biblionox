import type { SelectionResult, ShelfSummary, UserStatus, WorkRules, WorkSummary } from '@biblionox/api-client'
import { useEffect, useState, type FormEvent } from 'react'
import { confirmRemove } from '../components/ask'
import { useApp } from '../context'
import { t, type StringKey } from '../i18n'
import { CopyToReader } from './CopyToReader'
import type { Selection } from './selection'
import './selection.css'

/** Books one request may act on. */
const BATCH = 500
const STATUSES: UserStatus[] = ['want', 'reading', 'paused', 'finished', 'dnf']

interface Report {
  queued?: boolean
  results: SelectionResult[]
  problem?: string
}

const splitNames = (text: string) => text.split(',').map((s) => s.trim()).filter(Boolean)

/** What can be done with the books picked on the Library page, and how it went. */
export function SelectionBar({ selection, rules, works, onChanged }: { selection: Selection; rules: WorkRules; works: WorkSummary[]; onChanged: () => void }) {
  const { client, user } = useApp()
  const admin = user.role === 'admin' && !user.kidsMode
  const { ids } = selection
  const [shelves, setShelves] = useState<ShelfSummary[]>([])
  const [shelfId, setShelfId] = useState('')
  const [status, setStatus] = useState<UserStatus | ''>('finished')
  const [tags, setTags] = useState('')
  const [genres, setGenres] = useState('')
  const [series, setSeries] = useState('')
  const [start, setStart] = useState('1')
  const [busy, setBusy] = useState(false)
  const [capped, setCapped] = useState(0)
  const [report, setReport] = useState<Report | null>(null)

  useEffect(() => {
    client.shelves().then((r) => setShelves(r.shelves.filter((s) => s.kind === 'manual')), () => setShelves([]))
  }, [client])

  const titles = new Map(works.map((w) => [w.id, w.title]))

  /** Sends the selection in batches; a failed request leaves the rest untried and says so. */
  async function run(step: (batch: string[], from: number) => Promise<SelectionResult[]>, queued = false) {
    setBusy(true)
    setReport(null)
    const results: SelectionResult[] = []
    let problem: string | undefined
    for (let from = 0; from < ids.length; from += BATCH) {
      const batch = ids.slice(from, from + BATCH)
      if (problem) results.push(...batch.map((workId) => ({ workId, ok: false, error: 'not-run' })))
      else
        try {
          results.push(...(await step(batch, from)))
        } catch (e) {
          problem = (e as Error).message
          results.push(...batch.map((workId) => ({ workId, ok: false, error: 'not-run' })))
        }
    }
    setReport({ queued, results: results.map((r) => ({ ...r, title: r.title ?? titles.get(r.workId) })), problem })
    setBusy(false)
    return results
  }

  const mine = (input: { action: 'status'; status: UserStatus | null } | { action: 'shelf-add' | 'shelf-remove'; shelfId: string }) =>
    run(async (workIds) => (await client.selectionMine({ ...input, workIds })).results).then(onChanged)
  const names = (action: 'tags-add' | 'tags-remove' | 'genres-add' | 'genres-remove', text: string) =>
    run(async (workIds) => (await client.selectionBooks({ workIds, action, names: splitNames(text) })).results).then(onChanged)

  async function number(e: FormEvent) {
    e.preventDefault()
    const first = Math.max(0, Math.floor(Number(start) || 0))
    await run(async (workIds, from) => (await client.selectionBooks({ workIds, action: 'series', name: series.trim(), start: first + from })).results)
    onChanged()
  }

  async function lookUp() {
    await run(async (workIds) => {
      const queued = new Set((await client.matchWorks(workIds)).workIds)
      return workIds.map((workId) => ({ workId, ok: queued.has(workId), error: queued.has(workId) ? undefined : 'not-found' }))
    }, true)
  }

  async function remove() {
    if (!(await confirmRemove(t('select.removeConfirm', { count: ids.length }), t('select.remove')))) return
    const results = await run(async (workIds) => (await client.selectionBooks({ workIds, action: 'remove' })).results)
    // Books that could not go stay picked, so they can be tried again.
    selection.set(results.filter((r) => !r.ok && r.error !== 'not-found').map((r) => r.workId))
    onChanged()
  }

  async function all() {
    setCapped(0)
    try {
      const r = await client.workIds(rules)
      selection.set(r.ids)
      if (r.total > r.ids.length) setCapped(r.ids.length)
    } catch (e) {
      setReport({ results: [], problem: (e as Error).message })
    }
  }

  const none = busy || ids.length === 0
  const done = report?.results.filter((r) => r.ok) ?? []
  const failed = report?.results.filter((r) => !r.ok) ?? []
  const why = (r: SelectionResult) => (r.error === 'not-found' ? t('select.notFound') : r.error === 'not-run' ? t('select.notRun') : (r.error ?? ''))
  const group = (label: StringKey, value: string, set: (v: string) => void, kind: 'tags' | 'genres') => (
    <fieldset>
      <legend>{t(label)}</legend>
      <input aria-label={`${t(label)}: ${t('select.names')}`} placeholder={t('select.names')} value={value} onChange={(e) => set(e.target.value)} />
      <button type="button" disabled={none || !value.trim()} onClick={() => names(`${kind}-add`, value)} aria-label={`${t('select.add')}: ${t(label)}`}>
        {t('select.add')}
      </button>
      <button type="button" disabled={none || !value.trim()} onClick={() => names(`${kind}-remove`, value)} aria-label={`${t('select.takeAway')}: ${t(label)}`}>
        {t('select.takeAway')}
      </button>
    </fieldset>
  )

  return (
    <section className="selection-bar" aria-label={t('select.bar')}>
      <div className="selection-head">
        <strong aria-live="polite">{t('select.count', { count: ids.length })}</strong>
        <button type="button" onClick={all} disabled={busy}>
          {t('select.all')}
        </button>
        <button type="button" onClick={() => selection.set([])} disabled={none}>
          {t('select.none')}
        </button>
        <button type="button" onClick={selection.stop}>
          {t('select.done')}
        </button>
      </div>
      <p className="muted">{t('select.hint')}</p>
      {capped > 0 && <p role="status">{t('select.allCapped', { count: capped })}</p>}
      <div className="selection-actions">
        <fieldset>
          <legend>{t('select.status')}</legend>
          <select aria-label={t('select.status')} value={status} onChange={(e) => setStatus(e.target.value as UserStatus | '')}>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`shelves.status.${s}` as StringKey)}
              </option>
            ))}
            <option value="">{t('select.statusClear')}</option>
          </select>
          <button type="button" disabled={none} onClick={() => mine({ action: 'status', status: status || null })} aria-label={`${t('select.apply')}: ${t('select.status')}`}>
            {t('select.apply')}
          </button>
        </fieldset>
        {shelves.length > 0 && (
          <fieldset>
            <legend>{t('select.shelf')}</legend>
            <select aria-label={t('select.shelf')} value={shelfId} onChange={(e) => setShelfId(e.target.value)}>
              <option value="">{t('select.shelfNone')}</option>
              {shelves.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <button type="button" disabled={none || !shelfId} onClick={() => mine({ action: 'shelf-add', shelfId })}>
              {t('select.shelfAdd')}
            </button>
            <button type="button" disabled={none || !shelfId} onClick={() => mine({ action: 'shelf-remove', shelfId })}>
              {t('select.shelfRemove')}
            </button>
          </fieldset>
        )}
        <CopyToReader workIds={ids} disabled={busy} />
        {admin && (
          <>
            {group('select.tags', tags, setTags, 'tags')}
            {group('select.genres', genres, setGenres, 'genres')}
            <fieldset>
              <legend>{t('select.series')}</legend>
              <form onSubmit={number}>
                <input required aria-label={t('select.seriesName')} placeholder={t('select.seriesName')} maxLength={500} value={series} onChange={(e) => setSeries(e.target.value)} />
                <input type="number" min={0} max={100000} step={1} aria-label={t('select.seriesStart')} value={start} onChange={(e) => setStart(e.target.value)} />
                <button type="submit" disabled={none}>
                  {t('select.seriesApply')}
                </button>
              </form>
            </fieldset>
            <div className="selection-more">
              <button type="button" disabled={none} onClick={lookUp}>
                {t('select.lookUp')}
              </button>
              <button type="button" className="danger" disabled={none} onClick={remove}>
                {t('select.remove')}
              </button>
            </div>
          </>
        )}
      </div>
      <div role="status">
        {busy && <p>{t('select.working')}</p>}
        {report && report.results.length > 0 && <p>{t(report.queued ? 'select.queued' : 'select.result', { done: done.length, total: report.results.length })}</p>}
      </div>
      {report?.problem && (
        <p className="error" role="alert">
          {t('error.generic', { message: report.problem })}
        </p>
      )}
      {failed.length > 0 && (
        <div className="selection-failed">
          <p>{t('select.failed')}</p>
          <ul>
            {failed.map((r) => (
              <li key={r.workId}>
                {r.title ?? r.workId}: {why(r)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {done.length > 0 && (
        <details>
          <summary>{t('select.showDone')}</summary>
          <ul>
            {done.map((r) => (
              <li key={r.workId}>{r.title ?? r.workId}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}
