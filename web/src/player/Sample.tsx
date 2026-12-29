import type { FileInfo } from '@biblionox/api-client'
import { buildTimeline, locate } from './timeline'
import { useEffect, useRef, useState } from 'react'
import { useApp } from '../context'
import { clipText } from '../lib/clipText'
import { mediaUrl } from '../lib/offline'
import { usePlayer } from './Player'

/** How long a sample plays, in seconds. */
const LENGTH = 120

/** Where a sample starts: the second chapter when that is near the front, past the opening credits. */
export function sampleStart(duration: number, chapters: { start: number }[]): number {
  if (duration <= LENGTH * 2) return 0
  const second = chapters[1]?.start
  return second && second < Math.min(600, duration / 4) ? second : Math.min(180, Math.round(duration * 0.03))
}

/** Plays two minutes of an audiobook without starting it: no place is kept and nothing is logged. */
export function Sample({ files }: { files: FileInfo[] }) {
  const { client } = useApp()
  const player = usePlayer()
  const audio = useRef<HTMLAudioElement>(null)
  const [on, setOn] = useState(false)
  const timeline = buildTimeline(files)
  const { index, offset } = locate(timeline, sampleStart(timeline.duration, timeline.chapters))
  // Pressing play in the player ends the sample, so the two never talk over each other.
  useEffect(() => {
    if (player.playing) audio.current?.pause()
  }, [player.playing])
  const toggle = () => {
    const el = audio.current!
    if (on) return el.pause()
    if (player.playing) player.toggle()
    if (!el.getAttribute('src')) el.src = mediaUrl(client, timeline.tracks[index].file)
    el.currentTime = offset
    void el.play().catch(() => setOn(false))
  }
  return (
    <>
      <button onClick={toggle}>{clipText(on ? 'sample.stop' : 'sample.play')}</button>
      <audio
        ref={audio}
        preload="none"
        onPlay={() => setOn(true)}
        onPause={() => setOn(false)}
        onEnded={() => setOn(false)}
        onLoadedMetadata={(e) => {
          // Safari forgets a position set before it knows the file.
          if (e.currentTarget.currentTime < offset) e.currentTarget.currentTime = offset
        }}
        onTimeUpdate={(e) => e.currentTarget.currentTime > offset + LENGTH && e.currentTarget.pause()}
      />
    </>
  )
}
