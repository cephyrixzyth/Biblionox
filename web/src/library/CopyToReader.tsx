import { Usb } from 'lucide-react'
import { useState } from 'react'
import { useApp } from '../context'
import { ur } from '../lib/usbReaderText'
import { apiResponse } from '../tools/api'
import { canPickFolder, copyFor, fileName, pickFolder, put, ReaderLost, recognise, type ReaderKind } from './usbReader'

interface Report {
  kind: ReaderKind
  copied: number
  there: number
  failed: { id: string; title: string; why: string }[]
  /** Set when it stopped before the last book. */
  stopped?: string
}

/** Copies books to an e-reader plugged in by USB, in browsers that can write to a folder. */
export function CopyToReader({ workIds, disabled }: { workIds: string[]; disabled?: boolean }) {
  const { client, user } = useApp()
  const [at, setAt] = useState<number | null>(null)
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!canPickFolder() || user.canDownload === false) return null

  const copy = async () => {
    setError(null)
    setReport(null)
    let root: FileSystemDirectoryHandle
    try {
      root = await pickFolder()
    } catch (e) {
      // Closing the box is an answer, not a fault.
      if ((e as Error).name !== 'AbortError') setError((e as Error).message)
      return
    }
    setAt(0)
    try {
      const { kind, into } = await recognise(root)
      const done: Report = { kind, copied: 0, there: 0, failed: [] }
      for (const [i, id] of workIds.entries()) {
        setAt(i)
        let title = ''
        try {
          const work = await client.work(id)
          title = work.title
          const file = copyFor(work, kind)
          if (!file) throw new Error(ur('noFormat'))
          const author = work.contributors.find((c) => c.role === 'author')?.name
          if (await put(into, fileName(title, author, file.extension), () => apiResponse(file.path))) done.copied++
          else done.there++
        } catch (e) {
          if (e instanceof ReaderLost) {
            done.stopped = ur('lost', { message: e.message })
            break
          }
          done.failed.push({ id, title, why: (e as Error).message })
        }
      }
      setReport(done)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setAt(null)
    }
  }

  return (
    <div className="copy-to-reader">
      <button type="button" className="with-icon" disabled={disabled || at !== null || !workIds.length} title={ur('hint')} onClick={() => void copy()}>
        <Usb size={16} aria-hidden="true" /> {ur('button')}
      </button>
      {at !== null && <p role="status">{ur('busy', { n: at + 1, total: workIds.length })}</p>}
      {error && <p role="alert">{error}</p>}
      {report && (
        <div role="status">
          <p>
            {[ur('copied', { count: report.copied }), report.there > 0 && ur('there', { count: report.there }), !report.stopped && ur(`as.${report.kind}`)].filter(Boolean).join(' ')}
          </p>
          {report.stopped && <p className="error">{report.stopped}</p>}
          {report.failed.length > 0 && (
            <ul>
              {report.failed.map((f) => (
                <li key={f.id}>
                  {f.title && <strong>{f.title}: </strong>}
                  {f.why}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
