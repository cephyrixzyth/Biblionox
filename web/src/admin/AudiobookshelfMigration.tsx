import { useState, type ChangeEvent } from 'react'
import { catalogue } from '../i18n'
import en from '../i18n/locales/en/audiobookshelf.json'
import { api } from '../tools/api'
import { Notice, Section, useAction } from '../tools/ui'

const t = catalogue('audiobookshelf', en)
const endpoint = '/admin/import/audiobookshelf'
type Status = 'ready' | 'already-imported' | 'unmapped-library' | 'unavailable-file' | 'file-conflict' | 'unsupported'
interface Preview {
  version: string
  items: { id: string; title: string; status: Status; notes: string[]; tracks: number; chapters: number; mappedAccounts: number }[]
}

export function AudiobookshelfMigration() {
  const action = useAction()
  const [file, setFile] = useState<File>()
  const [draft, setDraft] = useState<{ input: Record<string, unknown>; preview: Preview }>()
  const [selected, setSelected] = useState<string[]>([])

  function choose(event: ChangeEvent<HTMLInputElement>) {
    setFile(event.target.files?.[0])
    setDraft(undefined)
    setSelected([])
    action.setMessage(null)
  }

  function preview() {
    if (!file) return
    void action.run(async () => {
      setDraft(undefined)
      setSelected([])
      if (file.size > 4 * 1024 * 1024) throw new Error(t('tooLarge'))
      const input = JSON.parse(await file.text()) as Record<string, unknown>
      const result = await api<Preview>(`${endpoint}/preview`, 'POST', input)
      setDraft({ input, preview: result })
    })
  }

  function apply() {
    if (!draft || !selected.length) return
    void action.run(async () => {
      const result = await api<{ books: number; progress: number }>(`${endpoint}/apply`, 'POST', {
        ...draft.input,
        itemIds: selected,
        previewVersion: draft.preview.version
      })
      setDraft(undefined)
      setSelected([])
      return t('imported', result)
    })
  }

  const ready = draft?.preview.items.filter((item) => item.status === 'ready') ?? []
  return (
    <Section title={t('heading')}>
      <div className="row">
        <label>
          {t('file')} <input type="file" accept="application/json,.json" onChange={choose} disabled={action.busy} />
        </label>
        <button type="button" disabled={action.busy || !file} onClick={preview}>{t('preview')}</button>
      </div>
      <Notice message={action.message} />
      {draft && (
        <>
          <div className="row">
            <button type="button" disabled={action.busy || !ready.length} onClick={() => setSelected(ready.map((item) => item.id))}>{t('selectReady')}</button>
            <button type="button" disabled={action.busy || !selected.length} onClick={apply}>{t('importSelected', { count: selected.length })}</button>
          </div>
          <ul>
            {draft.preview.items.map((item) => (
              <li key={item.id}>
                <label>
                  <input
                    type="checkbox"
                    disabled={action.busy || item.status !== 'ready'}
                    checked={selected.includes(item.id)}
                    onChange={(event) => {
                      const checked = event.target.checked
                      setSelected((ids) => checked ? [...ids, item.id] : ids.filter((id) => id !== item.id))
                    }}
                  />
                  {' '}{item.title}
                </label>
                <span className="muted">
                  {' '}{t(item.status)}
                  {item.status === 'ready' ? ` · ${t('details', { tracks: item.tracks, chapters: item.chapters, mappedAccounts: item.mappedAccounts })}` : ''}
                </span>
                {item.notes.length > 0 && <ul>{item.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>}
              </li>
            ))}
          </ul>
        </>
      )}
    </Section>
  )
}
