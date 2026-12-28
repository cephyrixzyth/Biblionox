import type { WorkDetail } from '@biblionox/api-client'
import { useEffect, useId, useState } from 'react'
import { t } from '../i18n'
import { own, type OwnKey } from '../lib/ownText'
import { href } from '../router'
import { api } from '../tools/api'
import { CiteAndShare } from './CiteAndShare'
import './own.css'

interface Details {
  source: string | null
  status: string | null
  heat: number | null
  tropes: string[]
  fields: Record<string, string>
  thoughts: Record<string, string>
}
export interface ValueGroup {
  value: string
  works: { id: string; title: string }[]
}
export interface DetailLists {
  statuses: ValueGroup[]
  sources: ValueGroup[]
  tropes: ValueGroup[]
  fields: { name: string; values: ValueGroup[] }[]
}

export const QUESTIONS = ['stayed', 'person', 'learned', 'change', 'who'] as const
export const questionText = (id: string) => own(`ask.${id}` as OwnKey)

/** A box saved when it is left, with the values already in use to choose from. */
function Line({ label, value, options = [], onSave, max = 120 }: { label: string; value: string; options?: string[]; onSave: (v: string) => void; max?: number }) {
  const list = useId()
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  return (
    <label>
      {label}
      <input type="text" list={options.length ? list : undefined} maxLength={max} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => text.trim() !== value && onSave(text.trim())} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
      {options.length > 0 && (
        <datalist id={list}>
          {options.map((o) => (
            <option key={o} value={o} />
          ))}
        </datalist>
      )}
    </label>
  )
}

/** What a person notes about a book for themselves. */
export function OwnDetailsPanel({ work }: { work: WorkDetail }) {
  const url = `/journal/works/${work.id}/details`
  const [mine, setMine] = useState<Details | null>(null)
  const [used, setUsed] = useState<DetailLists>({ statuses: [], sources: [], tropes: [], fields: [] })
  const [trope, setTrope] = useState('')
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const names = useId()
  const tropeNames = useId()

  useEffect(() => {
    let live = true
    setMine(null)
    api<Details>(url).then((d) => live && setMine(d), () => undefined)
    api<DetailLists>('/journal/details').then((d) => live && setUsed(d), () => undefined)
    return () => {
      live = false
    }
  }, [url])
  if (!mine) return null

  const save = async (change: Partial<Details>) => {
    setError(null)
    try {
      setMine(await api<Details>(url, 'PUT', change))
      return true
    } catch (e) {
      setError((e as Error).message)
      return false
    }
  }
  const values = (groups: ValueGroup[]) => groups.map((g) => g.value)
  const valuesOf = (field: string) => values(used.fields.find((f) => f.name === field)?.values ?? [])
  const filled = !!mine.source || !!mine.status || mine.heat !== null || mine.tropes.length > 0 || Object.keys(mine.fields).length > 0

  return (
    <>
      <details className="own-details" open={filled}>
        <summary>{own('title')}</summary>
        <div className="own-body">
          <p className="muted small">
            {own('private')} <a href={href.page('own-lists')}>{own('lists')}</a>
          </p>
          <div className="own-grid">
            <Line label={own('status')} value={mine.status ?? ''} options={values(used.statuses)} max={60} onSave={(v) => void save({ status: v || null })} />
            <Line label={own('source')} value={mine.source ?? ''} options={values(used.sources)} onSave={(v) => void save({ source: v || null })} />
            <label>
              {own('heat')}
              <select value={mine.heat ?? ''} onChange={(e) => void save({ heat: e.target.value === '' ? null : Number(e.target.value) })}>
                <option value="">{own('heat.unset')}</option>
                {[0, 1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {own(`heat.${n}` as OwnKey)}
                  </option>
                ))}
              </select>
            </label>
            {Object.entries(mine.fields).map(([field, text]) => (
              <div key={field} className="own-field">
                <Line label={field} value={text} options={valuesOf(field)} max={500} onSave={(v) => void save({ fields: { ...mine.fields, [field]: v } })} />
                <button type="button" aria-label={own('field.remove', { name: field })} title={own('field.remove', { name: field })} onClick={() => void save({ fields: { ...mine.fields, [field]: '' } })}>
                  ×
                </button>
              </div>
            ))}
          </div>
          <form
            className="own-row"
            onSubmit={(e) => {
              e.preventDefault()
              if (name.trim() && value.trim()) void save({ fields: { ...mine.fields, [name.trim()]: value.trim() } }).then((ok) => ok && (setName(''), setValue('')))
            }}
          >
            <label>
              {own('field.name')}
              <input type="text" list={names} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <datalist id={names}>
              {used.fields.map((f) => (
                <option key={f.name} value={f.name} />
              ))}
            </datalist>
            <label>
              {own('field.value')}
              <input type="text" maxLength={500} value={value} onChange={(e) => setValue(e.target.value)} />
            </label>
            <button type="submit">{own('field.add')}</button>
          </form>
          <form
            className="own-row"
            onSubmit={(e) => {
              e.preventDefault()
              if (trope.trim()) void save({ tropes: [...mine.tropes, trope.trim()] }).then((ok) => ok && setTrope(''))
            }}
          >
            <label>
              {own('trope')}
              <input type="text" list={tropeNames} maxLength={60} value={trope} onChange={(e) => setTrope(e.target.value)} />
            </label>
            <datalist id={tropeNames}>
              {values(used.tropes).map((v) => (
                <option key={v} value={v} />
              ))}
            </datalist>
            <button type="submit">{own('trope.add')}</button>
          </form>
          {mine.tropes.length > 0 && (
            <ul className="chips">
              {mine.tropes.map((x) => (
                <li key={x}>
                  <button type="button" aria-label={own('trope.remove', { name: x })} onClick={() => void save({ tropes: mine.tropes.filter((y) => y !== x) })}>
                    {x} <span aria-hidden="true">×</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>
      <details className="own-details" open={Object.keys(mine.thoughts).length > 0}>
        <summary>{own('ask')}</summary>
        <div className="own-body">
          {QUESTIONS.map((q) => (
            <label key={q} className="own-question">
              {questionText(q)}
              <textarea rows={2} maxLength={4000} defaultValue={mine.thoughts[q] ?? ''} onBlur={(e) => e.target.value.trim() !== (mine.thoughts[q] ?? '') && void save({ thoughts: { ...mine.thoughts, [q]: e.target.value } })} />
            </label>
          ))}
        </div>
      </details>
      <CiteAndShare work={work} />
      {error && (
        <p className="error" role="alert">
          {t('error.generic', { message: error })}
        </p>
      )}
    </>
  )
}
