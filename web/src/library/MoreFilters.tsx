import type { LibraryFacet, LibraryFacets, WorkRules } from '@biblionox/api-client'
import { X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useApp } from '../context'
import { t, type StringKey } from '../i18n'
import { ways } from '../lib/waysText'
import { href } from '../router'
import { languageName } from '../lib/languageName'
import './filters.css'

/** One filter that takes several values: a list to pick from, and what is picked as buttons that take it off. */
function MultiPick({ label, any, chosen, options, onChange, name }: { label: string; any: string; chosen: string[]; options: LibraryFacet[]; onChange: (v: string[] | undefined) => void; name: (value: string) => string }) {
  if (!options.length && !chosen.length) return null
  return (
    <div className="multi-pick">
      <label>
        {label}
        <select value="" onChange={(e) => e.target.value && onChange([...chosen, e.target.value])}>
          <option value="">{any}</option>
          {options
            .filter((o) => !chosen.includes(o.value))
            .map((o) => (
              <option key={o.value} value={o.value}>
                {name(o.value)} ({o.books})
              </option>
            ))}
        </select>
      </label>
      {chosen.length > 0 && (
        <ul aria-label={label}>
          {chosen.map((v) => (
            <li key={v}>
              <button
                type="button"
                aria-label={t('filters.drop', { name: name(v) })}
                onClick={() => {
                  const rest = chosen.filter((x) => x !== v)
                  onChange(rest.length ? rest : undefined)
                }}
              >
                {name(v)} <X size={14} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** A year typed in full; a half-typed one filters nothing. */
function YearField({ label, value, placeholder, onChange }: { label: string; value: number | undefined; placeholder?: number; onChange: (v: number | undefined) => void }) {
  const [text, setText] = useState(value ? String(value) : '')
  useEffect(() => setText((old) => (value ? String(value) : old.length === 4 ? '' : old)), [value])
  return (
    <label className="year-field">
      {label}
      <input
        inputMode="numeric"
        maxLength={4}
        placeholder={placeholder ? String(placeholder) : undefined}
        value={text}
        onChange={(e) => {
          const next = e.target.value.replace(/\D/g, '')
          setText(next)
          onChange(next.length === 4 ? Number(next) : undefined)
        }}
      />
    </label>
  )
}

/** The start of a class number; what isn't one yet filters nothing. */
function ClassField({ label, hint, value, ok, onChange }: { label: string; hint: string; value: string | undefined; ok: RegExp; onChange: (v: string | undefined) => void }) {
  const [text, setText] = useState(value ?? '')
  useEffect(() => setText((old) => (value ?? (ok.test(old) ? '' : old))), [value, ok.source])
  return (
    <label className="year-field">
      {label}
      <input
        maxLength={24}
        placeholder={hint}
        value={text}
        onChange={(e) => {
          const next = e.target.value.toUpperCase().replace(/\s/g, '')
          setText(next)
          onChange(ok.test(next) ? next : undefined)
        }}
      />
    </label>
  )
}

/** Genre, tag, publisher, language and year, offering what is on the books there are. */
export function MoreFilters({ rules, set }: { rules: WorkRules; set: (patch: Partial<WorkRules>) => void }) {
  const { client } = useApp()
  const [facets, setFacets] = useState<LibraryFacets | null>(null)
  useEffect(() => {
    let live = true
    client.libraryFacets().then(
      (f) => live && setFacets(f),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [client])

  const pick = (key: 'genres' | 'tags' | 'publishers' | 'languages', label: StringKey, any: StringKey) => {
    const options = facets?.[key] ?? []
    const named = new Map(options.map((o) => [o.value, o.name]))
    return <MultiPick label={t(label)} any={t(any)} chosen={rules[key] ?? []} options={options} onChange={(v) => set({ [key]: v })} name={(v) => (key === 'languages' ? languageName(v) : (named.get(v) ?? v))} />
  }
  return (
    <>
      {pick('genres', 'filters.genre', 'filters.anyGenre')}
      {pick('tags', 'filters.tag', 'filters.anyTag')}
      {pick('publishers', 'filters.publisher', 'filters.anyPublisher')}
      {pick('languages', 'filters.language', 'filters.anyLanguage')}
      <YearField label={t('filters.yearFrom')} value={rules.yearFrom} placeholder={facets?.years?.min} onChange={(yearFrom) => set({ yearFrom })} />
      <YearField label={t('filters.yearTo')} value={rules.yearTo} placeholder={facets?.years?.max} onChange={(yearTo) => set({ yearTo })} />
      <ClassField label={ways('classes.ddc')} hint="823.9" value={rules.ddc} ok={/^\d{1,3}$|^\d{3}\.\d{1,20}$/} onChange={(ddc) => set({ ddc })} />
      <ClassField label={ways('classes.lcc')} hint="QA76" value={rules.lcc} ok={/^[A-HJ-NP-VZ][A-Z]{0,2}(\d{1,4}(\.\d+)?)?$/} onChange={(lcc) => set({ lcc })} />
      <a href={href.page('classes')}>{ways('classes.browse')}</a>
    </>
  )
}
