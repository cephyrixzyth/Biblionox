import { useContext, useEffect, useRef, useState } from 'react'
import { AppContext } from '../context'
import { t, type StringKey } from '../i18n'
import { DESIGNS, drawQuote, type Design, type Quote } from './quoteImage'
import './share.css'

export interface Shareable extends Quote {
  /** For the cover; a highlight with no book here is drawn without one. */
  workId?: string | null
}

/** A "Share as picture" button that opens the picture to download or hand to another app. */
export function ShareHighlight({ quote, className }: { quote: Shareable; className?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>
        {t('share.button')}
      </button>
      {open && <ShareDialog quote={quote} onClose={() => setOpen(false)} />}
    </>
  )
}

const fileName = (title: string) => `${title.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 60) || 'highlight'}.png`

export function ShareDialog({ quote, onClose }: { quote: Shareable; onClose: () => void }) {
  const client = useContext(AppContext)?.client
  const dialog = useRef<HTMLDialogElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [design, setDesign] = useState<Design>('paper')
  const [cover, setCover] = useState<HTMLImageElement | null>(null)
  const [error, setError] = useState<string | null>(null)
  const canShare = typeof navigator.canShare === 'function' && navigator.canShare({ files: [new File([], 'a.png', { type: 'image/png' })] })

  useEffect(() => {
    const d = dialog.current
    const before = document.activeElement as HTMLElement | null
    if (d && !d.open) {
      if (d.showModal) d.showModal()
      else d.setAttribute('open', '')
    }
    return () => before?.focus?.()
  }, [])

  useEffect(() => {
    if (!client || !quote.workId) return
    let live = true
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => live && setCover(img)
    img.src = client.fileUrl({ url: `/api/v2/works/${encodeURIComponent(quote.workId)}/cover?w=480` })
    return () => {
      live = false
    }
  }, [client, quote.workId])

  useEffect(() => {
    if (canvas.current) drawQuote(canvas.current, quote, design, cover)
  }, [quote.text, quote.title, quote.author, design, cover])

  const picture = () =>
    new Promise<Blob>((resolve, reject) => {
      canvas.current!.toBlob((b) => (b ? resolve(b) : reject(new Error(t('share.failed')))), 'image/png')
    })

  const run = async (use: (blob: Blob) => void | Promise<void>) => {
    setError(null)
    try {
      await use(await picture())
    } catch (e) {
      // Closing the system's share sheet is not a failure.
      if ((e as Error).name !== 'AbortError') setError((e as Error).message)
    }
  }

  const download = (blob: Blob) => {
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = fileName(quote.title)
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }

  return (
    <dialog
      ref={dialog}
      className="share-dialog"
      aria-labelledby="h-share"
      onClose={onClose}
      // The readers listen for keys on the whole window; typing here must not turn their pages.
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') onClose()
      }}
    >
      <h2 id="h-share">{t('share.title')}</h2>
      <canvas ref={canvas} role="img" aria-label={t('share.preview', { quote: quote.text, title: quote.title })} />
      <fieldset>
        <legend>{t('share.design')}</legend>
        {DESIGNS.map((d) => (
          <label key={d}>
            <input type="radio" name="share-design" checked={design === d} onChange={() => setDesign(d)} />
            {t(`share.design.${d}` as StringKey)}
          </label>
        ))}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <div className="share-actions">
        <button type="button" onClick={() => void run(download)}>
          {t('share.download')}
        </button>
        {canShare && (
          <button type="button" onClick={() => void run((blob) => navigator.share({ files: [new File([blob], fileName(quote.title), { type: 'image/png' })], title: quote.title }))}>
            {t('share.send')}
          </button>
        )}
        <button type="button" onClick={onClose}>
          {t('reader.close')}
        </button>
      </div>
    </dialog>
  )
}
