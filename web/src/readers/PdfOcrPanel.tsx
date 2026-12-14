import { useEffect, useState } from 'react'
import { t, type StringKey } from '../i18n'
import { api, download } from '../tools/api'
import { Notice, useAction } from '../tools/ui'

type OcrState = 'idle' | 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'cancelled' | 'stale'
interface PdfOcrStatus {
  enabled: boolean
  status: OcrState
  pages: number | null
  promoted: boolean
  error: string | null
}

const pending = (status?: OcrState) => status === 'queued' || status === 'running' || status === 'paused'
export const pdfOcrPath = (fileId: string) => `/files/${encodeURIComponent(fileId)}/ocr`

export function PdfOcrPanel({ fileId, name }: { fileId: string; name: string }) {
  const [status, setStatus] = useState<PdfOcrStatus | null>(null)
  const [opened, setOpened] = useState(false)
  const [language, setLanguage] = useState('eng')
  const action = useAction()
  const route = pdfOcrPath(fileId)
  const waiting = pending(status?.status)

  useEffect(() => {
    if (!opened) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async () => {
      const next = await api<PdfOcrStatus>(route).catch(() => null)
      if (!live) return
      setStatus(next)
      if (next === null || pending(next.status)) timer = setTimeout(() => void load(), 2000)
    }
    void load()
    return () => {
      live = false
      if (timer) clearTimeout(timer)
    }
  }, [opened, route, waiting])

  const refresh = async () => setStatus(await api<PdfOcrStatus>(route))
  return (
    <details className="edition" onToggle={(e) => setOpened(e.currentTarget.open)}>
      <summary>{t('ocr.heading', { name })}</summary>
      {opened && status === null && <p aria-busy="true">{t('reader.loading')}</p>}
      {status && (
        <>
          <p role="status">{t(`ocr.${status.status}` as StringKey)}{status.pages ? ` · ${t('ocr.pages', { pages: status.pages })}` : ''}</p>
          {status.error && <p className="error" role="alert">{status.error}</p>}
          {!status.enabled && status.status !== 'done' && <p>{t('ocr.unavailable')}</p>}
          {status.enabled && !waiting && status.status !== 'done' && (
            <form className="row" onSubmit={(e) => {
              e.preventDefault()
              void action.run(async () => {
                await api(route, 'POST', { language })
                await refresh()
              })
            }}>
              <label>
                {t('ocr.language')}
                <input required maxLength={15} pattern="[a-z]{3}(?:\+[a-z]{3}){0,3}" value={language} onChange={(e) => setLanguage(e.target.value)} />
              </label>
              <button disabled={action.busy}>{t('ocr.start')}</button>
            </form>
          )}
          {waiting && <button disabled={action.busy} onClick={() => action.run(async () => {
            await api(route + '/cancel', 'POST')
            await refresh()
          })}>{t('ocr.cancel')}</button>}
          {status.status === 'done' && (
            <div className="actions">
              <button disabled={action.busy} onClick={() => action.run(() => download(route + '/download', 'searchable.pdf'))}>{t('ocr.download')}</button>
              <button disabled={action.busy} onClick={() => action.run(async () => {
                await api(route + '/promote', 'POST', { promoted: !status.promoted })
                await refresh()
              })}>{t(status.promoted ? 'ocr.revert' : 'ocr.promote')}</button>
            </div>
          )}
        </>
      )}
      <Notice message={action.message} />
    </details>
  )
}
