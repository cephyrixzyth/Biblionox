import type { PodcastEpisode, PodcastShow } from '@biblionox/api-client'
import { useFocusEffect, useLocalSearchParams } from 'expo-router'
import { useCallback, useState } from 'react'
import { FlatList, RefreshControl, Switch, Text, View } from 'react-native'
import { t } from '../../src/i18n'
import { Artwork, EpisodeRow, plainNotes } from '../../src/podcasts'
import { useSession } from '../../src/session'
import { space, usePalette } from '../../src/theme'
import { Body, Button, Heading, Loading, Notice, Title } from '../../src/ui'

const PAGE = 50

/** One show and its episodes, newest first. */
export default function Show() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { client, user } = useSession()
  const p = usePalette()
  const [show, setShow] = useState<(PodcastShow & { total: number }) | null>(null)
  const [episodes, setEpisodes] = useState<PodcastEpisode[]>([])
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const member = user?.role === 'admin' || user?.role === 'user'

  const load = useCallback(
    async (offset = 0) => {
      setLoading(true)
      try {
        const { episodes: list, ...rest } = await client.podcast(id, { limit: PAGE, offset })
        setShow(rest)
        // Reloading the first page keeps the older episodes already shown below it.
        setEpisodes((old) => (offset ? [...old, ...list.filter((e) => !old.some((o) => o.id === e.id))] : [...list, ...old.slice(PAGE).filter((o) => !list.some((e) => e.id === o.id))]))
        setError(null)
      } catch (e) {
        setError((e as Error).message)
      } finally {
        setLoading(false)
      }
    },
    [client, id]
  )
  useFocusEffect(
    useCallback(() => {
      void load()
    }, [load])
  )
  const run = (fn: () => Promise<string | void>) => {
    setNote(null)
    void fn().then(
      (m) => {
        setError(null)
        if (m) setNote(m)
      },
      (e: Error) => setError(e.message)
    )
  }
  const subscribe = (subscribed: boolean) =>
    run(async () => {
      await (subscribed ? client.followPodcast(id) : client.unsubscribePodcast(id))
      setShow((s) => s && { ...s, subscribed })
    })

  if (!show) return error ? <Notice kind="error" message={error} /> : <Loading />
  return (
      <FlatList
        data={episodes}
        keyExtractor={(e) => e.id}
        contentContainerStyle={{ padding: space[4] }}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />}
        renderItem={({ item }) => <EpisodeRow episode={item} showTitle={show.title} onChange={(n) => setEpisodes((l) => l.map((x) => (x.id === n.id ? n : x)))} />}
        ListHeaderComponent={
          <View style={{ gap: space[3] }}>
            <View style={{ alignItems: 'center', gap: space[2] }}>
              <Artwork src={show.imageUrl} title={show.title} size={160} />
              <Title>{show.title}</Title>
              {show.author ? <Body muted>{show.author}</Body> : null}
            </View>
            {show.description ? <Body>{plainNotes(show.description, 600)}</Body> : null}
            <View style={{ flexDirection: 'row', gap: space[2], flexWrap: 'wrap' }}>
              {show.subscribed ? <Button testID="unfollow" kind="secondary" label={t('podcasts.unfollow')} onPress={() => subscribe(false)} /> : <Button testID="follow" label={t('podcasts.follow')} onPress={() => subscribe(true)} />}
              <Button
                kind="secondary"
                label={t('podcasts.refresh')}
                onPress={() =>
                  run(async () => {
                    const { found } = await client.refreshPodcast(show.id)
                    await load()
                    return found ? t('podcasts.foundNew', { count: found }) : t('podcasts.upToDate')
                  })
                }
              />
            </View>
            {member ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3] }}>
                <Text style={{ flex: 1, color: p.text }}>{t('podcasts.autoDownload')}</Text>
                <Switch
                  accessibilityLabel={t('podcasts.autoDownload')}
                  value={show.autoDownload}
                  onValueChange={(autoDownload) =>
                    run(async () => {
                      await client.updatePodcast(show.id, { autoDownload })
                      setShow((s) => s && { ...s, autoDownload })
                    })
                  }
                />
              </View>
            ) : null}
            <Notice message={note} />
            <Notice kind="error" message={error} />
            <Heading>{t('podcasts.episodes', { count: show.total })}</Heading>
            {!episodes.length ? <Body muted>{t('podcasts.noEpisodes')}</Body> : null}
          </View>
        }
        ListFooterComponent={episodes.length < show.total ? <Button kind="secondary" label={t('podcasts.more')} busy={loading} onPress={() => void load(episodes.length)} /> : undefined}
      />
  )
}
