import { formatTime, type PodcastEpisode } from '@biblionox/api-client'
import { router } from 'expo-router'
import { useState } from 'react'
import { Image, Text, View } from 'react-native'
import { currentLocale, t } from './i18n'
import { episodeBook } from './player/book'
import { playBook, togglePlay, usePlayer } from './player/controller'
import { episodePlace, forgetEpisode } from './progress'
import { useSession } from './session'
import { radius, space, typeScale, usePalette } from './theme'
import { Body, Button, Cover, Notice, ProgressBar } from './ui'

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”' }

/** Show notes come as HTML from the feed; they are shown as plain text. */
export function plainNotes(html: string | null, max = 240): string {
  if (!html) return ''
  const text = html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, name: string) => {
      if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? all
      const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text
}

const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(currentLocale(), { year: 'numeric', month: 'short', day: 'numeric' }) : '')

/** A show's picture, or a coloured stand-in when it has none or it can't be loaded. */
export function Artwork({ src, title, size = 64 }: { src: string | null | undefined; title: string; size?: number }) {
  const [broken, setBroken] = useState(false)
  if (!src || broken) return <Cover title={title} size={size / 1.4} />
  return <Image accessible={false} source={{ uri: src }} onError={() => setBroken(true)} style={{ width: size, height: size, borderRadius: radius.sm }} />
}

/** One episode: play or resume it, mark it played, and have the server save it. */
export function EpisodeRow({ episode, showTitle, onChange }: { episode: PodcastEpisode; showTitle?: string; onChange: (e: PodcastEpisode) => void }) {
  const { client, user } = useSession()
  const { book, playing } = usePlayer()
  const p = usePalette()
  const [error, setError] = useState<string | null>(null)
  const loaded = book?.episode?.id === episode.id
  const place = episodePlace(episode)
  const length = episode.durationSec ?? episode.progress?.durationSec ?? null
  const member = user?.role === 'admin' || user?.role === 'user'
  const saving = episode.status === 'queued' || episode.status === 'downloading'
  const status = saving ? t('podcasts.status.downloading') : episode.status === 'failed' ? t('podcasts.status.failed') : episode.downloaded ? t('podcasts.status.downloaded') : null
  const act = (fn: () => Promise<Partial<PodcastEpisode>>) => () =>
    void fn().then(
      (patch) => (setError(null), onChange({ ...episode, ...patch })),
      (e: Error) => setError(e.message)
    )
  async function play() {
    if (loaded) return togglePlay()
    await playBook(client, episodeBook(episode, showTitle ? { title: showTitle } : undefined), place.positionSec)
    router.push('/player')
  }
  const details = [
    episode.podcastTitle,
    date(episode.publishedAt),
    length ? formatTime(length) : null,
    place.finished ? t('podcasts.played') : place.positionSec > 0 && length ? t('podcasts.left', { time: formatTime(Math.max(0, length - place.positionSec)) }) : null,
    status
  ]
  const going = loaded && playing
  return (
    <View testID={`episode-${episode.id}`} style={{ gap: space[2], paddingVertical: space[3], borderBottomWidth: 1, borderBottomColor: p.muted + '30' }}>
      <Text style={{ color: place.finished ? p.muted : p.text, fontSize: typeScale.md, fontWeight: '600' }}>{episode.title}</Text>
      <Text style={{ color: p.muted, fontSize: typeScale.sm }}>{details.filter(Boolean).join(' · ')}</Text>
      {episode.description ? <Body muted>{plainNotes(episode.description)}</Body> : null}
      {length && place.positionSec > 0 ? <ProgressBar value={place.positionSec / length} /> : null}
      <View style={{ flexDirection: 'row', gap: space[2], flexWrap: 'wrap' }}>
        <Button
          testID={`play-${episode.id}`}
          label={going ? t('player.pause') : place.positionSec > 0 ? t('podcasts.resume') : t('player.play')}
          hint={going ? t('podcasts.pauseNamed', { title: episode.title }) : t('podcasts.playNamed', { title: episode.title })}
          onPress={() => void play().catch((e: Error) => setError(e.message))}
        />
        {place.finished ? (
          <Button
            kind="secondary"
            label={t('podcasts.markUnplayed')}
            onPress={act(async () => {
              await client.clearEpisodeProgress(episode.id)
              forgetEpisode(episode.id)
              return { progress: null }
            })}
          />
        ) : (
          <Button
            testID={`played-${episode.id}`}
            kind="secondary"
            label={t('podcasts.markPlayed')}
            onPress={act(async () => {
              const r = await client.saveEpisodeProgress(episode.id, { finished: true })
              forgetEpisode(episode.id)
              return { progress: { ...r, updatedAt: new Date().toISOString() } }
            })}
          />
        )}
        {member && !episode.downloaded && !saving ? <Button kind="secondary" label={t('podcasts.download')} onPress={act(() => client.downloadEpisode(episode.id))} /> : null}
        {member && episode.downloaded ? (
          <Button kind="secondary" label={t('podcasts.removeDownload')} onPress={act(async () => (await client.removeEpisodeDownload(episode.id), { status: 'removed', downloaded: false }))} />
        ) : null}
      </View>
      <Notice kind="error" message={error ?? (episode.status === 'failed' ? episode.error : null)} />
    </View>
  )
}
