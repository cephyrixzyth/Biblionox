import type { PodcastEpisode, PodcastSearchResult, PodcastShow } from '@biblionox/api-client'
import { router, useFocusEffect } from 'expo-router'
import { useCallback, useState } from 'react'
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native'
import { t } from '../../src/i18n'
import { Artwork, EpisodeRow } from '../../src/podcasts'
import { useSession } from '../../src/session'
import { space, typeScale, usePalette } from '../../src/theme'
import { Body, Button, Field, Heading, Notice } from '../../src/ui'

const open = (id: string) => router.push({ pathname: '/podcasts/[id]', params: { id } })

function ShowRow({ show }: { show: PodcastShow }) {
  const p = usePalette()
  const unplayed = show.unplayed ? t('podcasts.unplayed', { count: show.unplayed }) : t('podcasts.allPlayed')
  return (
    <Pressable
      testID={`show-${show.id}`}
      accessibilityRole="button"
      accessibilityLabel={`${show.title}, ${unplayed}`}
      onPress={() => open(show.id)}
      style={({ pressed }) => ({ flexDirection: 'row', gap: space[3], alignItems: 'center', paddingVertical: space[2], opacity: pressed ? 0.7 : 1 })}
    >
      <Artwork src={show.imageUrl} title={show.title} />
      <View style={{ flex: 1 }}>
        <Text numberOfLines={2} style={{ color: p.text, fontSize: typeScale.md, fontWeight: '600' }}>
          {show.title}
        </Text>
        <Text style={{ color: p.muted, fontSize: typeScale.sm }}>{unplayed}</Text>
      </View>
    </Pressable>
  )
}

/** Search the server's podcast directory, or paste a feed address. */
function AddShow() {
  const { client, user } = useSession()
  const [q, setQ] = useState('')
  const [feedUrl, setFeedUrl] = useState('')
  const [found, setFound] = useState<{ directory: string; results: PodcastSearchResult[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const member = user?.role === 'admin' || user?.role === 'user'
  const run = (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    void fn()
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false))
  }
  const search = () => {
    if (q.trim()) run(async () => setFound(await client.searchPodcasts(q.trim())))
  }
  const follow = (url: string, id?: string | null) =>
    run(async () => {
      if (id) await client.followPodcast(id)
      const show = id ?? (await client.subscribePodcast(url)).id
      setFeedUrl('')
      open(show)
    })
  return (
    <View style={{ gap: space[3] }}>
      <Heading>{t('podcasts.add')}</Heading>
      <Field testID="podcast-search" label={t('podcasts.search')} value={q} onChangeText={setQ} returnKeyType="search" onSubmitEditing={search} />
      <Button testID="podcast-search-go" kind="secondary" label={t('podcasts.searchButton')} busy={busy} disabled={!q.trim()} onPress={search} />
      <Notice kind="error" message={error} />
      {found?.directory === 'off' ? <Body muted>{t('podcasts.directoryOff')}</Body> : found && !found.results.length ? <Body muted>{t('podcasts.noResults')}</Body> : null}
      {found?.results.map((r) => (
        <View key={r.feedUrl} style={{ flexDirection: 'row', gap: space[3], alignItems: 'center' }}>
          <Artwork src={r.imageUrl} title={r.title} size={56} />
          <View style={{ flex: 1 }}>
            <Body>{r.title}</Body>
            {r.author ? <Body muted>{r.author}</Body> : null}
          </View>
          {r.subscribed && r.podcastId ? (
            <Button kind="secondary" label={t('podcasts.open')} hint={t('podcasts.openNamed', { title: r.title })} onPress={() => open(r.podcastId!)} />
          ) : member || r.podcastId ? (
            <Button label={t('podcasts.follow')} hint={t('podcasts.followNamed', { title: r.title })} disabled={busy} onPress={() => follow(r.feedUrl, r.podcastId)} />
          ) : null}
        </View>
      ))}
      {member ? (
        <>
          <Field testID="podcast-feed" label={t('podcasts.feedUrl')} value={feedUrl} onChangeText={setFeedUrl} autoCapitalize="none" keyboardType="url" />
          <Button testID="podcast-feed-add" kind="secondary" label={t('podcasts.follow')} busy={busy} disabled={!feedUrl.trim()} onPress={() => follow(feedUrl.trim())} />
        </>
      ) : null}
    </View>
  )
}

const swap = (list: PodcastEpisode[], e: PodcastEpisode) => list.map((x) => (x.id === e.id ? e : x))

/** Your shows, what you're partway through, what's new, and adding shows. */
export default function Podcasts() {
  const { client } = useSession()
  const [shows, setShows] = useState<PodcastShow[] | null>(null)
  const [started, setStarted] = useState<PodcastEpisode[]>([])
  const [recent, setRecent] = useState<PodcastEpisode[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [mine, going, fresh] = await Promise.all([client.podcasts(), client.episodesInProgress(), client.recentEpisodes(20)])
      setShows(mine.podcasts)
      setStarted(going.episodes)
      setRecent(fresh.episodes.filter((e) => !going.episodes.some((g) => g.id === e.id)))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }, [client])
  // Coming back from the player or a show brings the places up to date.
  useFocusEffect(
    useCallback(() => {
      void load()
    }, [load])
  )
  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: space[4], gap: space[2] }} refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />}>
      <Notice kind="error" message={error} />
      {started.length ? <Heading>{t('podcasts.continue')}</Heading> : null}
      {started.map((e) => (
        <EpisodeRow key={e.id} episode={e} onChange={(n) => setStarted((l) => swap(l, n))} />
      ))}
      <Heading>{t('podcasts.yourShows')}</Heading>
      {shows && !shows.length ? <Body muted>{t('podcasts.none')}</Body> : null}
      {shows?.map((s) => (
        <ShowRow key={s.id} show={s} />
      ))}
      {recent.length ? <Heading>{t('podcasts.newEpisodes')}</Heading> : null}
      {recent.map((e) => (
        <EpisodeRow key={e.id} episode={e} onChange={(n) => setRecent((l) => swap(l, n))} />
      ))}
      <AddShow />
    </ScrollView>
  )
}
