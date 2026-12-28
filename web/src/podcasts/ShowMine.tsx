import type { EpisodeRules, PodcastMine, PodcastShow } from '@biblionox/api-client'
import { useId, useState } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import { sh } from '../lib/showsText'

/** Shows by folder, in name order, with the ones in no folder last. Priority shows lead each folder. */
export function byFolder(shows: PodcastShow[]): { folder: string | null; shows: PodcastShow[] }[] {
  const folders = new Map<string | null, PodcastShow[]>()
  for (const s of shows) {
    const folder = s.mine?.folder ?? null
    folders.set(folder, [...(folders.get(folder) ?? []), s])
  }
  return [...folders.entries()]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)))
    .map(([folder, list]) => ({ folder, shows: [...list].sort((a, b) => Number(!!b.mine?.priority) - Number(!!a.mine?.priority)) }))
}

/** A follower's folder, priority and episode order for a show. */
export function ShowMine({ show, folders, onSaved }: { show: PodcastShow; folders: string[]; onSaved: (mine: PodcastMine) => void }) {
  const { client } = useApp()
  const list = useId()
  const [form, setForm] = useState({ folder: show.mine?.folder ?? '', priority: !!show.mine?.priority, oldestFirst: !!show.mine?.oldestFirst })
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null)
  return (
    <details className="show-settings">
      <summary>{sh('mine')}</summary>
      <form
        className="settings"
        onSubmit={(e) => {
          e.preventDefault()
          setMessage(null)
          client.savePodcastMine(show.id, { ...form, folder: form.folder.trim() || null }).then(
            (mine) => (setMessage({ text: sh('saved') }), onSaved(mine)),
            (err: Error) => setMessage({ text: err.message, error: true })
          )
        }}
      >
        <label>
          {sh('folder')}
          <input type="text" maxLength={80} list={list} value={form.folder} onChange={(e) => setForm({ ...form, folder: e.target.value })} />
        </label>
        <datalist id={list}>
          {folders.map((f) => (
            <option key={f} value={f} />
          ))}
        </datalist>
        <p className="muted">{sh('folder.help')}</p>
        {(
          [
            ['priority', 'priority'],
            ['oldestFirst', 'oldest']
          ] as const
        ).map(([key, text]) => (
          <label key={key} className="check">
            <input type="checkbox" checked={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.checked })} /> {sh(text)}
          </label>
        ))}
        <div className="actions">
          <button className="primary" type="submit">
            {t('common.save')}
          </button>
        </div>
        {message && (
          <p className={message.error ? 'error' : undefined} role={message.error ? 'alert' : 'status'}>
            {message.text}
          </p>
        )}
      </form>
    </details>
  )
}

const words = (text: string) => text.split(',').map((w) => w.trim()).filter(Boolean)

/** Which new episodes to leave out, as part of a show's settings. */
export function ShowRules({ rules, onChange }: { rules: EpisodeRules; onChange: (rules: EpisodeRules) => void }) {
  const [typed, setTyped] = useState({ include: (rules.include ?? []).join(', '), exclude: (rules.exclude ?? []).join(', ') })
  return (
    <fieldset>
      <legend>{sh('rules')}</legend>
      <p className="muted">{sh('rules.help')}</p>
      {(['include', 'exclude'] as const).map((key) => (
        <label key={key}>
          {sh(`rules.${key}`)}
          <input
            type="text"
            value={typed[key]}
            onChange={(e) => {
              setTyped({ ...typed, [key]: e.target.value })
              onChange({ ...rules, [key]: words(e.target.value) })
            }}
          />
        </label>
      ))}
      <p className="muted">{sh('rules.words')}</p>
      {(
        [
          ['minMinutes', 'rules.min'],
          ['maxMinutes', 'rules.max']
        ] as const
      ).map(([key, text]) => (
        <label key={key}>
          {sh(text)}
          <input type="number" min={0} max={1440} value={rules[key] ?? 0} onChange={(e) => onChange({ ...rules, [key]: Math.round(Number(e.target.value)) })} />
        </label>
      ))}
    </fieldset>
  )
}
