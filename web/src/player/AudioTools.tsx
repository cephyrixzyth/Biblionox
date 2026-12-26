import type { AudioChapters, AudioJob, AudioTool, KeptOriginals } from '@biblionox/api-client'
import { useEffect, useState, useRef } from 'react'
import { confirmRemove } from '../components/ask'
import { useApp } from '../context'
import { t, type StringKey } from '../i18n'
import { formatTime } from './timeline'

/** "1:02:03", "2:03" or plain seconds, back to seconds. */
export function parseTime(text: string): number | null {
  const parts = text.trim().split(':')
  if (!parts.length || parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return null
  return parts.reduce((acc, p) => acc * 60 + Number(p), 0)
}

interface Row {
  title: string
  start: string
}

const toRows = (chapters: { title: string; start: number }[]): Row[] => chapters.map((c) => ({ title: c.title, start: formatTime(c.start) }))

/** For members, on an audiobook copy: chapter editor, merge, split and reading the files again. */
export function AudioTools({ holdingId, files, onChanged }: { holdingId: string; files: number; onChanged: () => Promise<void> }) {
  const { client, user } = useApp()
  const [data, setData] = useState<AudioChapters | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  const [job, setJob] = useState<AudioJob | null>(null)
  const [keep, setKeep] = useState(true)
  const [bitrate, setBitrate] = useState('')
  const [originals, setOriginals] = useState<KeptOriginals[]>([])
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const misses = useRef(0)

  const loadOriginals = () =>
    client.audioOriginals(holdingId).then(
      (r) => setOriginals(r.originals),
      () => setOriginals([])
    )

  const load = () => {
    void loadOriginals()
    return client.audioChapters(holdingId).then(
      (d) => {
        setData(d)
        setRows(toRows(d.chapters))
      },
      (e) => setError((e as Error).message)
    )
  }

  useEffect(() => {
    if (open) void load()
  }, [open, holdingId])

  // Follows a running tool until it ends.
  useEffect(() => {
    if (!job || job.status === 'done' || job.status === 'failed' || job.status === 'cancelled') return
    const id = setTimeout(() => {
      client.audioJob(job.id).then(
        (j) => {
          misses.current = 0
          setJob(j)
          if (j.status === 'failed') setError(j.error)
          if (j.status !== 'done') return
          if (j.chapters) {
            setRows(toRows(j.chapters))
            setMessage(t('audio.suggested', { count: String(j.chapters.length) }))
          } else {
            setMessage(t(`audio.done.${j.type.split('.')[1]}` as StringKey))
            void onChanged()
            void load()
          }
        },
        (e) => {
          // One missed answer doesn't end the watch: the tool is still running on the server, and
          // without this the buttons stayed off until the page was loaded again.
          if (++misses.current < 30) return setJob((cur) => (cur ? { ...cur } : cur))
          setJob(null)
          setError((e as Error).message)
        }
      )
    }, 1000)
    return () => clearTimeout(id)
  }, [job])

  if (!['admin', 'user'].includes(user.role)) return null

  async function removeOriginals(id: string) {
    if (!(await confirmRemove(t('audio.deleteKeptConfirm'), t('common.delete')))) return
    setError(null)
    try {
      await client.deleteAudioOriginals(holdingId, id)
      setMessage(t('audio.keptDeleted'))
    } catch (e) {
      setError((e as Error).message)
    }
    await loadOriginals()
  }

  async function putBack(id: string) {
    setError(null)
    setMessage(null)
    try {
      setJob(await client.restoreAudioOriginals(holdingId, id))
    } catch (e) {
      setError((e as Error).message)
    }
  }

  async function run(tool: AudioTool, extra: object = {}) {
    setError(null)
    setMessage(null)
    try {
      setJob(await client.runAudioTool(holdingId, tool, { keepOriginals: keep, ...extra }))
    } catch (e) {
      setError((e as Error).message)
    }
  }

  async function save() {
    setError(null)
    setMessage(null)
    const marks = []
    for (const [i, r] of rows.entries()) {
      const start = parseTime(r.start)
      if (start === null) return setError(t('audio.badTime', { n: String(i + 1) }))
      marks.push({ title: r.title, start })
    }
    try {
      const res = await client.saveAudioChapters(holdingId, marks)
      setRows(toRows(res.chapters))
      await onChanged()
      setMessage(t('audio.saved'))
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const busy = !!job && (job.status === 'queued' || job.status === 'running')
  const set = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)))

  return (
    <details className="audio-tools" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>{t('audio.tools')}</summary>
      {data && !data.lengthsKnown && <p className="muted">{t('audio.lengthsUnknown')}</p>}
      <div className="actions">
        <button disabled={busy} onClick={() => void run('probe')}>
          {t('audio.probe')}
        </button>
        {files > 1 && (
          <button disabled={busy} onClick={() => void run('merge', bitrate ? { bitrate } : {})}>
            {t('audio.merge')}
          </button>
        )}
        {files === 1 && (
          <button disabled={busy} onClick={() => void run('split')}>
            {t('audio.split')}
          </button>
        )}
        {files > 1 && (
          <label className="inline">
            {t('audio.quality')}{' '}
            <select value={bitrate} disabled={busy} onChange={(e) => setBitrate(e.target.value)}>
              <option value="">{t('audio.quality.match')}</option>
              {['48', '64', '96', '128'].map((n) => (
                <option key={n} value={`${n}k`}>
                  {t('audio.quality.kbps', { n })}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="inline">
          <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> {t('audio.keepOriginals')}
        </label>
      </div>
      {busy && (
        <p role="status">
          {t('audio.working')} <progress value={job!.progress} max={1} />
        </p>
      )}
      {message && <p role="status">{message}</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {data && (
        <fieldset className="chapter-editor">
          <legend>{t('audio.chapters', { duration: formatTime(data.duration) })}</legend>
          <table>
            <thead>
              <tr>
                <th scope="col">{t('audio.start')}</th>
                <th scope="col">{t('audio.title')}</th>
                <th scope="col">
                  <span className="sr-only">{t('audio.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td>
                    <input className="time" value={r.start} disabled={i === 0} onChange={(e) => set(i, { start: e.target.value })} aria-label={t('audio.startOf', { n: String(i + 1) })} />
                  </td>
                  <td>
                    <input value={r.title} onChange={(e) => set(i, { title: e.target.value })} aria-label={t('audio.titleOf', { n: String(i + 1) })} />
                  </td>
                  <td>
                    <button disabled={rows.length === 1} onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))} aria-label={t('audio.removeChapter', { n: String(i + 1) })}>
                      ✕
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="actions">
            <button onClick={() => setRows((rs) => [...rs, { title: t('audio.newChapter', { n: String(rs.length + 1) }), start: '' }])}>{t('audio.addChapter')}</button>
            <button disabled={busy} onClick={() => void run('chapters/detect')}>
              {t('audio.detect')}
            </button>
            <button className="primary" onClick={() => void save()}>
              {t('audio.save')}
            </button>
            {files === 1 && (
              <button disabled={busy} onClick={() => void run('chapters/write')}>
                {t('audio.writeToFile')}
              </button>
            )}
          </div>
        </fieldset>
      )}
      {originals.length > 0 && (
        <section aria-label={t('audio.kept')}>
          <h4>{t('audio.kept')}</h4>
          <ul className="plain">
            {originals.map((k) => {
              const when = new Date(k.id.replace(/T(\d\d)-(\d\d)-(\d\d)-(\d+)Z$/, 'T$1:$2:$3.$4Z')).toLocaleString()
              const size = (k.size / 1e6).toFixed(k.size < 1e7 ? 1 : 0)
              return (
                <li key={k.id} className="actions">
                  <span>
                    {when} · {k.files.length === 1 ? t('audio.keptOne', { size }) : t('audio.keptWhat', { count: String(k.files.length), size })}
                  </span>
                  <button disabled={busy} onClick={() => void putBack(k.id)} aria-label={`${t('audio.restore')}: ${when}`}>
                    {t('audio.restore')}
                  </button>
                  <button disabled={busy} onClick={() => void removeOriginals(k.id)} aria-label={`${t('audio.deleteKept')}: ${when}`}>
                    {t('audio.deleteKept')}
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </details>
  )
}
