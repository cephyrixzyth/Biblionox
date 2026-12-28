import { Download, RotateCcw, Trash2, Undo2, Upload } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { confirmRemove } from '../components/ask'
import { t } from '../i18n'
import { layoutFile, readLayoutFile, type Layout, type NamedLayout, type Screen } from './layout'
import { p } from './text'

interface Props {
  screen: Screen
  panels: { id: string; title: string; shown: boolean }[]
  presets: NamedLayout[]
  saved: NamedLayout[]
  name: string | null
  layout: Layout
  canUndo: boolean
  onUndo: () => void
  onApply: (named: NamedLayout | null) => void
  onShow: (id: string, on: boolean) => void
  /** The saved list changed; the arrangement itself didn't. */
  onSave: (list: NamedLayout[], name: string | null, message: string) => void
  onImport: (named: NamedLayout, list: NamedLayout[]) => void
  onDone: () => void
}

/** Choose, save and share layouts, and pick which panels show. */
export function ArrangeBar({ screen, panels, presets, saved, name, layout, canUndo, onUndo, onApply, onShow, onSave, onImport, onDone }: Props) {
  const [text, setText] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const file = useRef<HTMLInputElement>(null)
  useEffect(() => heading.current?.focus(), [])

  const mine = saved.find((s) => s.name === name)
  const taken = (n: string) => n === p('default') || presets.some((x) => x.name === n)
  // A layout's own name is free to use again; a different one with the same name gives way.
  const put = (list: NamedLayout[], item: NamedLayout) => [...list.filter((s) => s.name !== item.name), item]
  const full = (list: NamedLayout[]) => list.length > 30

  const save = (as: string) => {
    const n = as.trim()
    setProblem(null)
    if (!n) return
    if (taken(n)) return setProblem(p('nameTaken'))
    const list = put(saved, { name: n, layout })
    if (full(list)) return setProblem(p('tooMany'))
    onSave(list, n, p('saved', { name: n }))
    setText('')
  }
  const rename = () => {
    const n = text.trim()
    setProblem(null)
    if (!mine || !n) return
    if (taken(n) || saved.some((s) => s.name === n)) return setProblem(p('nameTaken'))
    onSave(saved.map((s) => (s === mine ? { ...s, name: n } : s)), n, p('saved', { name: n }))
    setText('')
  }
  const remove = async () => {
    if (mine && (await confirmRemove(p('deleteConfirm', { name: mine.name }), t('common.delete')))) onSave(saved.filter((s) => s !== mine), null, p('deleted', { name: mine.name }))
  }
  const download = () => {
    const url = URL.createObjectURL(new Blob([layoutFile(screen, name ?? p('default'), layout)], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `biblionox-${screen}-layout.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const load = async (f: File) => {
    setProblem(null)
    const read = f.size > 100_000 ? 'damaged' : readLayoutFile(await f.text(), screen)
    if (read === 'damaged') return setProblem(p('damaged'))
    if (read === 'other-screen') return setProblem(p('otherScreen'))
    const named = taken(read.name) ? { ...read, name: p('imported', { name: read.name }) } : read
    const list = put(saved, named)
    if (full(list)) return setProblem(p('tooMany'))
    onImport(named, list)
  }

  const choice = mine ? `s:${mine.name}` : presets.some((x) => x.name === name) ? `p:${name}` : ''
  return (
    <section className="arrange" aria-labelledby="h-arrange">
      <div className="arrange-head">
        <h2 id="h-arrange" tabIndex={-1} ref={heading}>
          {p('title')}
        </h2>
        <button type="button" className="with-icon" disabled={!canUndo} onClick={onUndo}>
          <Undo2 size={15} aria-hidden="true" /> {p('undo')}
        </button>
        <button type="button" className="primary" onClick={onDone}>
          {p('done')}
        </button>
      </div>
      <p className="muted">{p('help')}</p>
      <div className="arrange-row">
        <label>
          {p('layout')}{' '}
          <select
            value={choice}
            onChange={(e) => {
              const v = e.target.value
              onApply(v ? ((v[0] === 's' ? saved : presets).find((x) => x.name === v.slice(2)) ?? null) : null)
            }}
          >
            <option value="">{p('default')}</option>
            {presets.map((x) => (
              <option key={x.name} value={`p:${x.name}`}>
                {x.name}
              </option>
            ))}
            {saved.length > 0 && (
              <optgroup label={p('yours')}>
                {saved.map((x) => (
                  <option key={x.name} value={`s:${x.name}`}>
                    {x.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        {mine && (
          <button type="button" onClick={() => save(mine.name)}>
            {p('update', { name: mine.name })}
          </button>
        )}
        <button type="button" className="with-icon" onClick={() => onApply(null)}>
          <RotateCcw size={15} aria-hidden="true" /> {p('reset')}
        </button>
        {mine && (
          <button type="button" className="with-icon danger" onClick={() => void remove()}>
            <Trash2 size={15} aria-hidden="true" /> {t('common.delete')}
          </button>
        )}
      </div>
      <form
        className="arrange-row"
        onSubmit={(e) => {
          e.preventDefault()
          save(text)
        }}
      >
        <label>
          {p('name')} <input value={text} maxLength={60} onChange={(e) => setText(e.target.value)} />
        </label>
        <button type="submit" disabled={!text.trim()}>
          {p('saveAs')}
        </button>
        {mine && (
          <button type="button" disabled={!text.trim()} onClick={rename}>
            {p('rename')}
          </button>
        )}
        <button type="button" className="with-icon" onClick={download}>
          <Download size={15} aria-hidden="true" /> {p('export')}
        </button>
        <button type="button" className="with-icon" onClick={() => file.current?.click()}>
          <Upload size={15} aria-hidden="true" /> {p('import')}
        </button>
        <input
          ref={file}
          type="file"
          accept="application/json,.json"
          hidden
          aria-label={p('import')}
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void load(f)
          }}
        />
      </form>
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
      <fieldset>
        <legend>{p('panels')}</legend>
        <ul className="arrange-panels">
          {panels.map((x) => (
            <li key={x.id}>
              <label>
                <input type="checkbox" checked={x.shown} onChange={(e) => onShow(x.id, e.target.checked)} /> {x.title}
              </label>
            </li>
          ))}
        </ul>
      </fieldset>
    </section>
  )
}
