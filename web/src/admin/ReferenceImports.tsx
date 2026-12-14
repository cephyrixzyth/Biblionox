import { useState } from 'react'
import { t } from '../i18n'
import { api } from '../tools/api'
import { Notice, Section, useAction, useLoad } from '../tools/ui'

interface PreviewRow {
  index: number
  title: string
  status: 'ready' | 'existing' | 'conflict' | 'error' | 'added'
  problem: string
}

export function ReferenceImports() {
  const libraries = useLoad(() => api<{ libraries: { id: string; name: string; type: string; folders: string[] }[] }>('/admin/libraries'))
  const [libraryId, setLibrary] = useState('')
  const [format, setFormat] = useState('wallabag')
  const [draft, setDraft] = useState<{ content: string; rows: PreviewRow[] } | null>(null)
  const [selection, setSelection] = useState<number[]>([])
  const action = useAction()
  return (
    <Section title={t('referenceImport.title')}>
      <div className="tools-row">
        <label>
          {t('referenceImport.library')}
          <select value={libraryId} disabled={action.busy} onChange={(e) => { setLibrary(e.target.value); setDraft(null) }}>
            <option value="">{t('referenceImport.chooseLibrary')}</option>
            {libraries.data?.libraries.filter((library) => library.type === 'books' && library.folders.length).map((library) => (
              <option key={library.id} value={library.id}>{library.name}</option>
            ))}
          </select>
        </label>
        <label>
          {t('referenceImport.format')}
          <select value={format} disabled={action.busy} onChange={(e) => { setFormat(e.target.value); setDraft(null) }}>
            <option value="wallabag">Wallabag JSON</option>
            <option value="json">JSON</option>
            <option value="rss">RSS XML</option>
            <option value="ris">RIS</option>
          </select>
        </label>
        <input type="file" accept=".json,.xml,.rss,.ris" disabled={!libraryId || action.busy} aria-label={t('referenceImport.file')} onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (!file) return
          setDraft(null)
          void action.run(async () => {
            if (file.size > 500_000) throw new Error(t('referenceImport.size'))
            const content = await file.text()
            const { rows } = await api<{ rows: PreviewRow[] }>('/references/preview', 'POST', { libraryId, format, content })
            setSelection([])
            setDraft({ content, rows })
          })
        }} />
      </div>
      {libraries.error && <Notice message={{ text: libraries.error, error: true }} />}
      {draft && <>
        <ol className="tools-list">
          {draft.rows.map((row) => (
            <li key={row.index}>
              <label>
                <input type="checkbox" disabled={action.busy || row.status !== 'ready'} checked={selection.includes(row.index)} onChange={(event) => {
                  const checked = event.target.checked
                  setSelection((prior) => checked ? [...prior, row.index] : prior.filter((index) => index !== row.index))
                }} />
                {row.title || t('referenceImport.untitled')} · {row.problem || t(`referenceImport.status.${row.status}`)}
              </label>
            </li>
          ))}
        </ol>
        <button disabled={!selection.length || action.busy} onClick={() => action.run(async () => {
          const { rows } = await api<{ rows: PreviewRow[] }>('/references/import', 'POST', { libraryId, format, content: draft.content, selection })
          const results = new Map(rows.map((row) => [row.index, row]))
          setDraft({ ...draft, rows: draft.rows.map((row) => ({ ...row, ...results.get(row.index) })) })
          setSelection([])
        })}>{t('referenceImport.apply')}</button>
      </>}
      <Notice message={action.message} />
    </Section>
  )
}
