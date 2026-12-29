import { useRef, useState } from 'react'
import { qt } from '../lib/quotesText'
import { href } from '../router'
import { api, upload } from '../tools/api'
import { shrink } from '../tools/PrintProgress'
import { Notice, useAction, useLoad } from '../tools/ui'
import './quotes.css'

/** Keeps a passage from a print book, typed in or read from a photo of the page. */
export function Quotes({ workId }: { workId: string }) {
  const { data } = useLoad(() => api<{ photo: boolean }>('/annotations/photo'))
  const [text, setText] = useState('')
  const [page, setPage] = useState('')
  const [note, setNote] = useState('')
  const [fromPhoto, setFromPhoto] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const action = useAction()

  const read = (file: File) => {
    void action.run(async () => {
      const found = (await upload<{ text: string }>(`/annotations/photo?workId=${workId}`, await shrink(file))).text
      if (!found) return qt('nothing')
      setText((t) => (t.trim() ? `${t.trim()}\n\n${found}` : found))
      setFromPhoto(true)
    })
  }
  return (
    <>
      <h2>{qt('title')}</h2>
      <p className="muted">
        {qt('help')} <a href={href.page('annotations')}>{qt('all')}</a>
      </p>
      <form
        className="quote-form"
        onSubmit={(e) => {
          e.preventDefault()
          void action.run(async () => {
            await api('/annotations', 'POST', { kind: 'highlight', workId, text: text.trim(), note: note.trim() || undefined, chapter: page.trim() ? qt('pageName', { page: page.trim() }) : undefined })
            setText('')
            setPage('')
            setNote('')
            setFromPhoto(false)
            return qt('saved')
          })
        }}
      >
        <label>
          {qt('text')}
          <textarea ref={box} required rows={4} maxLength={10_000} value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        {fromPhoto && (
          <p className="muted">
            {qt('check')}{' '}
            <button
              type="button"
              onClick={() => {
                const el = box.current!
                const kept = text.slice(el.selectionStart, el.selectionEnd).trim()
                if (kept) setText(kept)
              }}
            >
              {qt('only')}
            </button>
          </p>
        )}
        <div className="quote-row">
          <label>
            {qt('page')}
            <input size={6} maxLength={20} value={page} onChange={(e) => setPage(e.target.value)} />
          </label>
          <label className="quote-note">
            {qt('note')}
            <input maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          {data?.photo && (
            <label className="print-photo">
              {action.busy ? qt('reading') : qt('photo')}
              <input
                type="file"
                accept="image/*"
                capture="environment"
                disabled={action.busy}
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  if (file) read(file)
                }}
              />
            </label>
          )}
          <button type="submit" className="primary" disabled={action.busy || !text.trim()}>
            {qt('save')}
          </button>
        </div>
      </form>
      <Notice message={action.message} />
    </>
  )
}
