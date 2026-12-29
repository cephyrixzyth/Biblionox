import type { PodcastEpisode } from '@biblionox/api-client'
import { useEffect, useMemo, useRef } from 'react'
import { useApp } from '../context'
import { episodeSaver } from './progress'
import './episodes.css'

/** A video episode, played in the page from where it was left. It shares its place with the listening player. */
export function EpisodeVideo({ episode, at, onEnded }: { episode: PodcastEpisode; at: number; onEnded: () => void }) {
  const { client } = useApp()
  const saver = useMemo(() => episodeSaver(client, episode.id), [client, episode.id])
  const started = useRef(false)
  useEffect(() => () => void saver.flush(), [saver])

  const note = (v: HTMLVideoElement, finished = false) => {
    // Before the first place is set, the picture is at 0: saving that would lose where it was left.
    if (!started.current) return
    const durationSec = Number.isFinite(v.duration) ? v.duration : undefined
    saver.update({ positionSec: v.currentTime, durationSec, fraction: durationSec ? v.currentTime / durationSec : 0, finished })
  }
  return (
    // Captions are not part of podcast feeds; a show's transcript is offered in the player.
    <video
      className="episode-video"
      aria-label={episode.title}
      src={client.fileUrl({ url: episode.audioUrl })}
      controls
      autoPlay
      playsInline
      onLoadedMetadata={(e) => {
        if (at > 0) e.currentTarget.currentTime = at
        started.current = true
      }}
      onTimeUpdate={(e) => note(e.currentTarget)}
      onPause={(e) => {
        note(e.currentTarget)
        void saver.flush()
      }}
      onEnded={(e) => {
        note(e.currentTarget, true)
        void saver.flush()
        onEnded()
      }}
    />
  )
}
