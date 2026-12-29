import type { WorkSummary } from '@biblionox/api-client'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import { ot } from '../lib/orderText'
import { addPage } from '../lib/pages'
import { api } from '../tools/api'
import './arrange.css'

/** The most the server keeps an order of. */
const MOST = 1000

/** The books of a shelf as a list to put in order. */
export function ArrangeShelf({ id, onDone, onCancel }: { id: string; onDone: () => void; onCancel: () => void }) {
  const { client } = useApp()
  const [works, setWorks] = useState<WorkSummary[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const list = useRef<HTMLOListElement>(null)
  /** The button to go back to once its row has moved. */
  const focus = useRef<string | null>(null)

  useEffect(() => {
    let gone = false
    void (async () => {
      let all: WorkSummary[] = []
      for (;;) {
        const page = await client.shelf(id, { limit: 200, offset: all.length })
        if (gone) return
        const before = all.length
        all = addPage(all, page.works)
        if (all.length === before || all.length >= Math.min(page.total, MOST)) break
      }
      setWorks(all.slice(0, MOST))
    })().catch((e: Error) => !gone && setError(e.message))
    return () => {
      gone = true
    }
  }, [client, id])

  useEffect(() => {
    if (!focus.current) return
    const [workId, way] = focus.current.split(' ')
    focus.current = null
    const row = list.current?.querySelector(`[data-work="${workId}"]`)
    const wanted = row?.querySelector<HTMLButtonElement>(`[data-way="${way}"]`)
    // At either end the button used is switched off; its partner takes over.
    ;(wanted?.disabled ? row?.querySelector<HTMLButtonElement>('button:not(:disabled)') : wanted)?.focus()
  }, [works])

  const move = (from: number, by: -1 | 1) => {
    focus.current = `${works![from].id} ${by}`
    setWorks((old) => {
      const next = [...old!]
      ;[next[from], next[from + by]] = [next[from + by], next[from]]
      return next
    })
  }
  const save = async (workIds: string[]) => {
    setBusy(true)
    setError(null)
    try {
      await api(`/shelves/${encodeURIComponent(id)}/order`, 'PUT', { workIds })
      onDone()
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <section aria-label={ot('arrange')}>
      <p className="muted">{ot('arrange.help')}</p>
      {!works && !error && <p aria-busy="true">{t('common.loading')}</p>}
      <ol className="arrange-list" ref={list}>
        {works?.map((w, i) => (
          <li key={w.id} data-work={w.id}>
            <span>{w.title}</span>
            <button type="button" data-way="-1" disabled={i === 0} aria-label={ot('arrange.up', { title: w.title })} onClick={() => move(i, -1)}>
              <ArrowUp size={16} aria-hidden="true" />
            </button>
            <button type="button" data-way="1" disabled={i === works.length - 1} aria-label={ot('arrange.down', { title: w.title })} onClick={() => move(i, 1)}>
              <ArrowDown size={16} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ol>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="button" className="primary" disabled={busy || !works} onClick={() => void save(works!.map((w) => w.id))}>
          {ot('arrange.done')}
        </button>
        <button type="button" disabled={busy || !works} onClick={() => void save([])}>
          {ot('arrange.newest')}
        </button>
        <button type="button" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </section>
  )
}
