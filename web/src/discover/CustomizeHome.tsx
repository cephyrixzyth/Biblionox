import type { HomeLayout } from '@biblionox/api-client'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { useState } from 'react'
import { t, type StringKey } from '../i18n'

const DEFAULT_ORDER = [
  'continue',
  'up-next',
  'time-to-read',
  'highlight',
  'recent',
  'deals-digital',
  'free',
  'want',
  'more-by-authors',
  'because',
  'deals-print',
  'rediscover',
  'quick-listens',
  'favourites',
  'finished',
  'libraries'
]

/** Turn rows on and off and move them, then save. Shelves use their names. */
export function CustomizeHome({
  layout,
  shelfNames,
  onSave,
  onClose
}: {
  layout: HomeLayout
  shelfNames: Record<string, string>
  onSave: (layout: HomeLayout) => Promise<void>
  onClose: () => void
}) {
  const [order, setOrder] = useState(layout.order)
  const [hidden, setHidden] = useState(new Set(layout.hidden))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const label = (id: string) => {
    if (id.startsWith('shelf:')) return t('home.row.shelf', { name: shelfNames[id] ?? '…' })
    if (id === 'because') return t('home.row.becauseAny')
    return t(`home.row.${id}` as StringKey)
  }
  const move = (i: number, by: number) => {
    const next = order.slice()
    const [item] = next.splice(i, 1)
    next.splice(i + by, 0, item)
    setOrder(next)
  }
  const toggle = (id: string, on: boolean) => {
    const next = new Set(hidden)
    if (on) next.delete(id)
    else next.add(id)
    setHidden(next)
  }
  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      await onSave({ order, hidden: order.filter((id) => hidden.has(id)) })
      onClose()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const reset = () => {
    const shelves = order.filter((id) => id.startsWith('shelf:'))
    setOrder([...DEFAULT_ORDER, ...shelves])
    setHidden(new Set(shelves))
  }

  return (
    <section className="customize-home" aria-labelledby="h-customize">
      <h2 id="h-customize">{t('home.customize')}</h2>
      <p className="muted">{t('home.customizeHelp')}</p>
      <ol className="customize-list">
        {order.map((id, i) => (
          <li key={id} className={hidden.has(id) ? 'is-hidden' : undefined}>
            <label className="check">
              <input type="checkbox" checked={!hidden.has(id)} onChange={(e) => toggle(id, e.target.checked)} aria-label={t('home.showRow', { row: label(id) })} />
              <span>{label(id)}</span>
            </label>
            <span className="customize-moves">
              <button type="button" className="icon-button" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t('home.moveUp', { row: label(id) })}>
                <ArrowUp size={16} aria-hidden="true" />
              </button>
              <button type="button" className="icon-button" disabled={i === order.length - 1} onClick={() => move(i, 1)} aria-label={t('home.moveDown', { row: label(id) })}>
                <ArrowDown size={16} aria-hidden="true" />
              </button>
            </span>
          </li>
        ))}
      </ol>
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        <button type="button" className="primary" onClick={() => void save()} disabled={busy}>
          {t('common.save')}
        </button>
        <button type="button" onClick={onClose}>
          {t('common.cancel')}
        </button>
        <button type="button" className="link" onClick={reset}>
          {t('home.resetLayout')}
        </button>
      </div>
    </section>
  )
}
