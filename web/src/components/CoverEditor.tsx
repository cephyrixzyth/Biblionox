import type { WorkSummary } from '@biblionox/api-client'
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
