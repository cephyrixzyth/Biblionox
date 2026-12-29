import { useState } from 'react'
import { href } from '../router'
import { api, upload } from './api'
import { s } from './strings'
import { Notice, useAction, useLoad } from './ui'

interface PageInfo {
  page: number | null
  pages: number | null
  /** The server can read page numbers from photos. */
  photo: boolean
}

/** Shrinks a phone photo before sending it: the words read fine at this size, and it uploads faster. */
export async function shrink(file: File, max = 2400): Promise<Blob> {
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height))
    if (scale === 1) return file
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b ?? file), 'image/jpeg', 0.9))
  } catch {
    return file
  }
}

/** A photo drawn afresh as a JPEG: smaller, and without the place and time a phone writes into its photos. */
export async function redraw(file: File, max: number): Promise<Blob> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The photo could not be read'))), 'image/jpeg', 0.88))
}

/** Where you are in a print copy: type the page, or snap the page and let the server read the number. */
export function PrintProgress({ holdingId, onSaved }: { holdingId: string; onSaved?: () => void }) {
  const { data, reload } = useLoad(() => api<PageInfo>(`/physical/copies/${holdingId}/page`), [holdingId])
  const [page, setPage] = useState('')
  const [pages, setPages] = useState('')
  const [guesses, setGuesses] = useState<number[] | null>(null)
  const action = useAction()
  if (!data) return null
  const percent = data.page !== null && data.pages ? Math.round((data.page / data.pages) * 100) : null
  return (
    <form
      className="print-progress"
      onSubmit={(e) => {
        e.preventDefault()
        void action.run(async () => {
          await api(`/physical/copies/${holdingId}/page`, 'POST', { page: Number(page), pages: pages ? Number(pages) : undefined })
          setPage('')
          setGuesses(null)
          reload()
          onSaved?.()
          return s('print.saved')
        })
      }}
    >
      {data.page !== null && <p className="tools-muted">{s('print.at', { page: data.page, pages: data.pages ?? '?', percent: percent ?? 0 })}</p>}
      <div className="tools-row">
        <label>
          {s('print.page')}
          <input inputMode="numeric" pattern="[0-9]*" value={page} onChange={(e) => setPage(e.target.value)} required size={5} />
        </label>
        {!data.pages && (
          <label>
            {s('print.pages')}
            <input inputMode="numeric" pattern="[0-9]*" value={pages} onChange={(e) => setPages(e.target.value)} required size={5} />
          </label>
        )}
        <button type="submit" disabled={action.busy}>
          {s('print.save')}
        </button>
        {data.photo && (
          <label className="print-photo">
            {s('print.photo')}
            <input
              type="file"
              accept="image/*"
              capture="environment"
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (!file) return
                void action.run(async () => {
                  const r = await upload<{ page: number | null; candidates: number[] }>(`/physical/copies/${holdingId}/page-photo`, await shrink(file))
                  if (r.page === null) return s('print.notFound')
                  setPage(String(r.page))
                  setGuesses(r.candidates.length > 1 ? r.candidates : null)
                  return s('print.found', { page: r.page })
                })
              }}
            />
          </label>
        )}
      </div>
      {guesses && (
        <p className="tools-muted">
          {s('print.others')}{' '}
          {guesses.map((g) => (
            <button key={g} type="button" onClick={() => setPage(String(g))}>
              {g}
            </button>
          ))}
        </p>
      )}
      <Notice message={action.message} />
    </form>
  )
}

interface WishItem {
  workId: string
  title: string
  authors: string[]
  isbn: string | null
  formats: string[]
  since: string | null
}

/** Books you want to buy in print. Adding a print copy takes a book off everyone's list. */
export function PrintWishlist() {
  const { data, reload } = useLoad(() => api<{ items: WishItem[] }>('/physical/wishlist'))
  const action = useAction()
  if (!data) return null
  return (
    <>
      <p className="tools-help">{s('wish.help')}</p>
      {!data.items.length && <p>{s('wish.none')}</p>}
      {!!data.items.length && (
        <ul className="wish-list">
          {data.items.map((i) => (
            <li key={i.workId}>
              <a href={href.work(i.workId)}>{i.title}</a>
              {i.authors.length > 0 && <span className="tools-muted"> · {i.authors.join(', ')}</span>}
              {i.isbn && <span className="tools-muted"> · ISBN {i.isbn}</span>}{' '}
              <button onClick={() => action.run(async () => (await api(`/physical/wishlist/${i.workId}`, 'PUT', { want: false }), reload()))}>{s('wish.remove')}</button>
            </li>
          ))}
        </ul>
      )}
      <Notice message={action.message} />
    </>
  )
}
