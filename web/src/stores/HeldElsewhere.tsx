import type { HoldingInfo } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { t } from '../i18n'
import { api } from '../tools/api'
import { st, storeLabel } from './strings'

let elsewhereStores: Promise<string[]> | null = null
// A failed ask is not kept, so the next book page asks again.
const loadStores = () => (elsewhereStores ??= api<{ elsewhere: string[] }>('/stores').then((r) => r.elsewhere ?? [], () => ((elsewhereStores = null), [])))

/** A copy held at a store: its name, and a remove button for ones noted by hand. */
export function StoreHolding({ holding, onRemoved }: { holding: HoldingInfo; onRemoved: () => void }) {
  const [stores, setStores] = useState<string[]>([])
  useEffect(() => {
    void loadStores().then(setStores)
  }, [])
  const manual = !!holding.store && stores.includes(holding.store)
  return (
    <p>
      {t('work.store', { store: storeLabel(holding.store ?? 'other') })}{' '}
      {manual && (
        <button className="tools-link" onClick={() => void api(`/stores/elsewhere/${holding.id}`, 'DELETE').then(onRemoved, () => undefined)}>
          {st('elsewhere.remove')}
        </button>
      )}
    </p>
  )
}

/** Notes that you own the book at a store nothing is imported from (Kindle, Libby and so on). */
export function HeldElsewhere({ workId, onAdded }: { workId: string; onAdded: () => void }) {
  const [stores, setStores] = useState<string[]>([])
  const [store, setStore] = useState('')
  const [format, setFormat] = useState<'ebook' | 'audiobook'>('ebook')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    void loadStores().then((s) => {
      setStores(s)
      setStore(s[0] ?? '')
    })
  }, [])
  if (!stores.length) return null
  return (
    <section className="edition">
      <div className="actions">
        <label htmlFor={`elsewhere-${workId}`}>{st('elsewhere.title')}</label>
        <select id={`elsewhere-${workId}`} value={store} onChange={(e) => setStore(e.target.value)}>
            {stores.map((s) => (
              <option key={s} value={s}>
                {storeLabel(s)}
              </option>
            ))}
        </select>
        <select aria-label={t('format.ebook')} value={format} onChange={(e) => setFormat(e.target.value as 'ebook' | 'audiobook')}>
          <option value="ebook">{t('format.ebook')}</option>
          <option value="audiobook">{t('format.audiobook')}</option>
        </select>
        <button
          onClick={() => {
            setError(null)
            api('/stores/elsewhere', 'POST', { workId, store, format }).then(onAdded, (e: Error) => setError(e.message))
          }}
        >
          {st('elsewhere.add')}
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </section>
  )
}
