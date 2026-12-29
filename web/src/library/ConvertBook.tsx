import type { FileInfo } from '@biblionox/api-client'
import { useEffect, useRef, useState } from 'react'
import { ways } from '../lib/waysText'
import { api, download } from '../tools/api'
import { Notice, useAction } from '../tools/ui'

/** A book's file in another format: downloaded, or kept in the library as one more copy. */
export function ConvertBook({ file, onSaved }: { file: FileInfo; onSaved: () => Promise<void> }) {
  const action = useAction()
  const formats = file.convertsTo ?? []
  const [format, setFormat] = useState(formats[0] ?? '')
  // Only people who may add books are offered to keep it; asked for when the panel is opened.
  const [canSave, setCanSave] = useState(false)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => void (live.current = false)
  }, [])
  if (!formats.length) return null
  const fetchIt = () =>
    action.run(async () => {
      await download(`/files/${file.id}/as/${format}`, `${file.name.replace(/(\.kepub)?\.[^.]+$/i, '')}.${format === 'kepub' ? 'kepub.epub' : format}`)
    })
  const keep = () =>
    action.run(async () => {
      const { jobId } = await api<{ jobId: string }>(`/files/${file.id}/as/${format}`, 'POST')
      while (live.current) {
        await new Promise((r) => setTimeout(r, 700))
        const job = await api<{ status: string; error: string | null; holdingId: string | null }>(`/files/conversions/${jobId}`)
        if (job.status === 'failed' || job.status === 'cancelled') throw new Error(job.error ?? job.status)
        if (job.holdingId) {
          await onSaved()
          return ways('conv.kept', { format: format.toUpperCase() })
        }
      }
    })
  return (
    <details
      className="convert-book"
      onToggle={(e) => {
        if (e.currentTarget.open) api<{ allowed: boolean }>('/uploads').then((u) => setCanSave(u.allowed), () => undefined)
      }}
    >
      <summary>{ways('conv.title', { format: file.format.toUpperCase() })}</summary>
      <div className="web-form">
        <label>
          {ways('conv.to')}
          <select value={format} onChange={(e) => setFormat(e.target.value)} disabled={action.busy}>
            {formats.map((f) => (
              <option key={f} value={f}>
                {f === 'txt' ? ways('conv.text') : f.toUpperCase()}
              </option>
            ))}
          </select>
        </label>
        <button type="button" disabled={action.busy} onClick={() => void fetchIt()}>
          {ways('conv.download')}
        </button>
        {canSave && (
          <button type="button" disabled={action.busy} onClick={() => void keep()}>
            {ways('conv.keep')}
          </button>
        )}
      </div>
      {action.busy && <p role="status">{ways('conv.busy')}</p>}
      <Notice message={action.message} />
    </details>
  )
}
