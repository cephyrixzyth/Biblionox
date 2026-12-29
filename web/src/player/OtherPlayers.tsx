import { useEffect, useState } from 'react'
import { ls } from '../lib/listeningText'
import { t } from '../i18n'
import { api } from '../tools/api'
import { HERE, placeNow, type Command, type OtherPlayer } from './live'
import { usePlayer } from './Player'
import { formatTime } from './timeline'

/** What the person's other devices are playing, with buttons that work them from here. */
export function OtherPlayers() {
  const p = usePlayer()
  const [found, setFound] = useState<{ players: OtherPlayer[]; at: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [asked, setAsked] = useState(0)
  useEffect(() => {
    let live = true
    const look = () => {
      if (document.visibilityState === 'hidden') return
      const at = Date.now()
      api<{ players: OtherPlayer[] }>('/listening/players').then(
        (r) => live && setFound({ players: r.players.filter((x) => x.id !== HERE), at }),
        // A server that can't be reached: what was known is too old to show.
        () => live && setFound(null)
      )
    }
    look()
    const id = setInterval(look, 3000)
    return () => {
      live = false
      clearInterval(id)
    }
  }, [asked])
  const tell = (id: string, command: Command) =>
    api(`/listening/players/${id}/do`, 'POST', command).then(
      () => (setError(null), setTimeout(() => setAsked((n) => n + 1), 400)),
      (e: Error) => setError(e.message)
    )
  if (!found?.players.length) return null
  return (
    <section className="player-panel" aria-label={ls('others')}>
      <h2>{ls('others')}</h2>
      <ul className="plain other-players">
        {found.players.map((o) => {
          const place = Math.min(o.duration || Infinity, placeNow(o, found.at - o.age, Date.now()))
          return (
            <li key={o.id}>
              <p>
                <strong>{o.title}</strong>{' '}
                <span className="muted">
                  {o.name}, {formatTime(place)}
                </span>
              </p>
              <div className="actions" role="group" aria-label={`${o.title}, ${o.name}`}>
                <button type="button" onClick={() => void tell(o.id, { do: 'back' })}>
                  {ls('others.back')}
                </button>
                <button type="button" onClick={() => void tell(o.id, { do: o.playing ? 'pause' : 'play' })}>
                  {t(o.playing ? 'player.pause' : 'player.play')}
                </button>
                <button type="button" onClick={() => void tell(o.id, { do: 'forward' })}>
                  {ls('others.forward')}
                </button>
                {o.workId && (
                  <button
                    type="button"
                    onClick={() =>
                      void tell(o.id, { do: 'pause' }).then(async () => {
                        await p.playWork(o.workId!, o.holdingId, place)
                      })
                    }
                  >
                    {ls('others.here')}
                  </button>
                )}
              </div>
            </li>
          )
        })}
      </ul>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
