import { useState } from 'react'
import { ls } from '../lib/listeningText'
import { api } from '../tools/api'
import { Notice, useAction } from '../tools/ui'
import type { RoomState } from './live'
import { usePlayer } from './Player'

/** Hearing one book with others at the same time: starts it, and gives the link to send them. */
export function TogetherPanel() {
  const p = usePlayer()
  const action = useAction()
  const [copied, setCopied] = useState(false)
  const s = p.session
  if (!s?.holdingId) return null
  const link = `${location.origin}${location.pathname}#/together/${p.room}`
  return (
    <>
      {p.room ? (
        <>
          <p role="status">{ls('together.people', { names: p.people.join(', ') })}</p>
          <label>
            {ls('together.link')}
            <input readOnly value={link} onFocus={(e) => e.target.select()} />
          </label>
          <div className="actions">
            {navigator.clipboard && (
              <button type="button" onClick={() => void navigator.clipboard.writeText(link).then(() => setCopied(true), () => undefined)}>
                {ls(copied ? 'together.copied' : 'together.copy')}
              </button>
            )}
            <button type="button" onClick={() => p.setRoom(null)}>
              {ls('together.leave')}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="muted">{ls('together.help')}</p>
          <button
            type="button"
            disabled={action.busy}
            onClick={() =>
              void action.run(async () => {
                const room = await api<RoomState>('/listening/rooms', 'POST', { holdingId: s.holdingId, state: { playing: p.playing, position: p.position, rate: p.rate } })
                setCopied(false)
                p.setRoom(room.code)
              })
            }
          >
            {ls('together.start')}
          </button>
        </>
      )}
      <Notice message={action.message} />
    </>
  )
}

/** Where the link leads. Joining waits for a press, as browsers only play sound after one. */
export function JoinTogether({ code }: { code: string }) {
  const p = usePlayer()
  return (
    <>
      <h1>{ls('together')}</h1>
      {p.room === code ? (
        <p role="status">{ls('together.people', { names: p.people.join(', ') })}</p>
      ) : (
        <>
          <p>{ls('together.invited')}</p>
          <button type="button" className="primary" onClick={() => p.setRoom(code)}>
            {ls('together.join')}
          </button>
        </>
      )}
      {p.roomEnded && (
        <p className="error" role="alert">
          {ls('together.ended')}
        </p>
      )}
    </>
  )
}
