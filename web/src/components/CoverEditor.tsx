import type { CoverChoice, WorkSummary } from '@biblionox/api-client'
import { ImageUp } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'

/** Under a book's cover on its page: admins can upload a picture, give an address, or go back to automatic. */
export function CoverEditor({ work, onChange }: { work: Pick<WorkSummary, 'id' | 'title'>; onChange: () => void }) {
  const { client, user } = useApp()
  const [open, setOpen] = useState(false)
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null)
  const [choices, setChoices] = useState<CoverChoice[] | null>(null)
  const [looking, setLooking] = useState(false)
  if (user.role !== 'admin' || user.kidsMode) return null

  async function run(step: () => Promise<unknown>) {
    setBusy(true)
    setNote(null)
    try {
      await step()
      setNote({ text: t('cover.saved') })
      setUrl('')
      onChange()
    } catch (e) {
      setNote({ text: (e as Error).message, error: true })
    } finally {
      setBusy(false)
    }
  }

  async function look() {
    setLooking(true)
    setNote(null)
    try {
      setChoices(await client.covers(work.id, true))
    } catch (e) {
      setNote({ text: (e as Error).message, error: true })
    } finally {
      setLooking(false)
    }
  }

  return (
    <div className="cover-editor">
      <button type="button" className="link" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <ImageUp size={16} aria-hidden="true" /> {t('cover.change')}
      </button>
      {open && (
        <div className="cover-editor-body">
          <label className="button file-pick">
            {t('cover.upload')}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) void run(() => client.setCover(work.id, file))
              }}
            />
          </label>
          <span className="muted small">{t('cover.hint')}</span>
          <form
            className="inline-form"
            onSubmit={(e: FormEvent) => {
              e.preventDefault()
              if (url.trim()) void run(() => client.setCover(work.id, { url: url.trim() }))
            }}
          >
            <input type="url" inputMode="url" required placeholder="https://…" aria-label={t('cover.url')} value={url} onChange={(e) => setUrl(e.target.value)} />
            <button type="submit" disabled={busy}>
              {t('cover.useUrl')}
            </button>
          </form>
          <button type="button" disabled={busy || looking} onClick={() => void look()}>
            {t(looking ? 'cover.looking' : 'cover.find')}
          </button>
          {choices && !choices.length && !looking && <p className="muted small">{t('cover.noneFound')}</p>}
          {!!choices?.length && (
            <ul className="cover-choices" aria-label={t('cover.found')}>
              {choices.map((c) => {
                const own = c.url.startsWith('/')
                return (
                  <li key={c.id}>
                    <button type="button" disabled={busy} title={c.from} aria-label={t('cover.use', { from: c.from })} onClick={() => void run(() => client.setCover(work.id, own ? { choice: c.id } : { url: c.url }))}>
                      <img src={own ? client.fileUrl({ url: `${c.url}?w=240` }) : c.url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(e) => e.currentTarget.closest('li')?.setAttribute('hidden', '')} />
                      <span>{c.from}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
          <button type="button" className="link" disabled={busy} onClick={() => void run(() => client.resetCover(work.id))}>
            {t('cover.reset')}
          </button>
          {note && (
            <p role={note.error ? 'alert' : 'status'} className={note.error ? 'error' : 'muted'}>
              {note.text}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
