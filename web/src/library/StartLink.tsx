import type { WorkDetail } from '@biblionox/api-client'
import { useEffect, useRef, useState } from 'react'
import { useApp } from '../context'
import { t, type StringKey } from '../i18n'
import { tg } from '../lib/tagsText'
import { usePlayer } from '../player/Player'
import { href, replaceAddress } from '../router'
import { Notice, useAction } from '../tools/ui'

/** Writing to an NFC tag; only Chrome on Android has it, and TypeScript doesn't know it. */
interface TagWriter {
  write(message: { records: { recordType: 'url'; data: string }[] }, options: { signal: AbortSignal }): Promise<void>
}
const Writer = () => (window as unknown as { NDEFReader?: new () => TagWriter }).NDEFReader

/** The copies that open or play here, with what to call each. */
const copiesOf = (work: WorkDetail) =>
  work.editions.flatMap((e) => e.holdings.filter((h) => h.files?.length).map((h) => ({ id: h.id, sound: e.format === 'audiobook', name: t(`format.${e.format}` as StringKey) })))

/** A link that goes on with a book, to copy or to put on a tag. */
export function StartLink({ work }: { work: WorkDetail }) {
  const copies = copiesOf(work)
  const [chosen, setChosen] = useState(copies[0]?.id)
  const [copied, setCopied] = useState(false)
  const [writing, setWriting] = useState<AbortController | null>(null)
  const action = useAction()
  useEffect(() => () => writing?.abort(), [writing])
  if (!copies.length) return null
  const link = `${location.origin}${location.pathname}${href.start(work.id, chosen ?? copies[0].id)}`
  const Tag = Writer()
  return (
    <>
      <h2>{tg('title')}</h2>
      <p className="muted">{tg('help')}</p>
      {copies.length > 1 && (
        <label>
          {tg('which')}{' '}
          <select
            value={chosen}
            onChange={(e) => {
              setChosen(e.target.value)
              setCopied(false)
            }}
          >
            {copies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        {tg('link')} <input readOnly value={link} onFocus={(e) => e.target.select()} />
      </label>
      <div className="actions">
        {navigator.clipboard && (
          <button type="button" onClick={() => void navigator.clipboard.writeText(link).then(() => setCopied(true), () => undefined)}>
            {tg(copied ? 'copied' : 'copy')}
          </button>
        )}
        {Tag && !writing && (
          <button
            type="button"
            onClick={() => {
              const stop = new AbortController()
              setWriting(stop)
              void action.run(async () => {
                try {
                  await new Tag().write({ records: [{ recordType: 'url', data: link }] }, { signal: stop.signal })
                  return tg('written')
                } catch (e) {
                  if (stop.signal.aborted) return
                  throw new Error(tg((e as Error).name === 'NotAllowedError' ? 'refused' : 'failed'), { cause: e })
                } finally {
                  setWriting(null)
                }
              })
            }}
          >
            {tg('write')}
          </button>
        )}
        {writing && (
          <>
            <span role="status">{tg('hold')}</span>
            <button type="button" onClick={() => writing.abort()}>
              {tg('cancel')}
            </button>
          </>
        )}
      </div>
      <Notice message={action.message} />
    </>
  )
}

/** Where such a link leads: an ebook opens at once, and an audiobook plays as soon as the browser lets it. */
export function StartPage({ workId, holdingId }: { workId: string; holdingId: string }) {
  const { client } = useApp()
  const p = usePlayer()
  const player = useRef(p)
  player.current = p
  const [work, setWork] = useState<WorkDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let here = true
    client.work(workId).then(
      (w) => {
        if (!here) return
        const copy = copiesOf(w).find((c) => c.id === holdingId)
        if (!copy) return setError(tg('none'))
        // In place, so Back doesn't lead here again.
        if (!copy.sound) return void location.replace(href.read(workId, holdingId))
        setWork(w)
        // Already playing: tapping the tag again must not start it over.
        const now = player.current
        if (now.session?.holdingId === holdingId) {
          if (!now.playing) now.toggle()
        } else void now.playWork(workId, holdingId).catch((e: Error) => here && setError(e.message))
      },
      (e: Error) => here && setError(e.message)
    )
    return () => {
      here = false
    }
  }, [client, workId, holdingId])
  const on = p.playing && p.session?.holdingId === holdingId
  // Once it plays, this is the book's own page.
  useEffect(() => {
    if (!on) return
    replaceAddress(href.work(workId))
    window.dispatchEvent(new Event('hashchange'))
  }, [on, workId])
  if (error)
    return (
      <p className="error" role="alert">
        {error}
      </p>
    )
  if (!work) return <p aria-busy="true">{tg('loading')}</p>
  return (
    <>
      <h1>{work.title}</h1>
      <p>{tg('ready')}</p>
      <button type="button" className="primary" onClick={() => (p.session?.holdingId === holdingId ? p.toggle() : void p.playWork(workId, holdingId))}>
        {tg('play')}
      </button>
    </>
  )
}
