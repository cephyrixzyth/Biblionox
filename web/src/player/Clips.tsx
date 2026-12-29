import { clipLocator, formatTime } from '@biblionox/api-client'
import { useState } from 'react'
import { clipText } from '../lib/clipText'
import { download } from '../tools/api'
import { usePlayer } from './Player'

/** The server cuts no more than this. */
const MAX_CLIP = 300

/** Buttons that keep a stretch of the book: the last half minute, or from here to there. */
export function ClipButtons({ onClip }: { onClip: (locator: string, from: number) => Promise<void> }) {
  const { position } = usePlayer()
  const [from, setFrom] = useState<number | null>(null)
  const keep = async (a: number, b: number) => {
    await onClip(clipLocator(a, b), a)
    setFrom(null)
  }
  if (from === null)
    return (
      <div className="row wrap">
        <button disabled={position < 5} onClick={() => void keep(Math.max(0, position - 30), position)}>
          {clipText('last30')}
        </button>
        <button onClick={() => setFrom(position)}>{clipText('start')}</button>
      </div>
    )
  const long = position - from > MAX_CLIP
  return (
    <>
      <p role="status">{clipText(long ? 'tooLong' : 'started', { time: formatTime(from) })}</p>
      <div className="row wrap">
        <button className="primary" disabled={long || position - from < 1} onClick={() => void keep(from, position)}>
          {clipText('end', { time: formatTime(position) })}
        </button>
        <button onClick={() => setFrom(null)}>{clipText('cancel')}</button>
      </div>
    </>
  )
}

/** Plays one clip, and hands it over as a sound file. */
export function ClipActions({ from, to, onError }: { from: number; to: number; onError: (message: string) => void }) {
  const { playPart, session } = usePlayer()
  const [busy, setBusy] = useState(false)
  const name = `${(session!.title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Clip').slice(0, 80)} ${formatTime(from).replaceAll(':', '.')}.mp3`
  return (
    <>
      <button onClick={() => playPart(from, to)} aria-label={clipText('play', { from: formatTime(from), to: formatTime(to) })}>
        {formatTime(from)} – {formatTime(to)}
      </button>
      {session!.holdingId && (
        <button
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            try {
              await download(`/holdings/${session!.holdingId}/clip?from=${from}&to=${to}`, name)
            } catch (e) {
              onError((e as Error).message)
            } finally {
              setBusy(false)
            }
          }}
        >
          {clipText('download')}
        </button>
      )}
    </>
  )
}
