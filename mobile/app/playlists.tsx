import { router } from 'expo-router'
import { useState } from 'react'
import { ScrollView, View } from 'react-native'
import { t } from '../src/i18n'
import { playWorkCopy } from '../src/player/controller'
import { useSession } from '../src/session'
import { space } from '../src/theme'
import { Body, Button, Field, Heading, Loading, Notice } from '../src/ui'
import { useAsync } from '../src/useAsync'

function PlaylistBooks({ id }: { id: string }) {
  const { client } = useSession()
  const { data } = useAsync(() => client.playlist(id), [client, id])
  if (!data) return null
  return (
    <View style={{ gap: space[1] }}>
      {data.works.map((w, i) => (
        <Body key={w.id} muted>
          {i + 1}. {w.title}
        </Body>
      ))}
    </View>
  )
}

/** Playlists: play one in order (its books become Up next), or start a new one. */
export default function Playlists() {
  const { client } = useSession()
  const { data, error, loading, reload } = useAsync(() => client.playlists(), [client])
  const [name, setName] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  if (!data && loading) return <Loading />
  return (
    <ScrollView contentContainerStyle={{ padding: space[4], gap: space[3] }}>
      <Body muted>{t('playlists.intro')}</Body>
      <Notice kind="error" message={error ?? problem} />
      {data && !data.playlists.length ? <Body>{t('playlists.none')}</Body> : null}
      {data?.playlists.map((p) => (
        <View key={p.id} style={{ gap: space[2] }}>
          <Heading>{p.name}</Heading>
          <Body muted>{t('playlists.count', { count: p.books })}</Body>
          <View style={{ flexDirection: 'row', gap: space[2], flexWrap: 'wrap' }}>
            <Button
              testID={`play-${p.id}`}
              label={t('playlists.play')}
              disabled={!p.books}
              onPress={() =>
                void client.playPlaylist(p.id).then(
                  // The rest of the playlist is Up next now; its first book plays.
                  async ({ next }) => {
                    if (!next) return
                    await playWorkCopy(next)
                    router.push('/player')
                  },
                  (e: Error) => setProblem(e.message)
                )
              }
            />
            <Button kind="secondary" label={open === p.id ? t('common.close') : t('playlists.show')} onPress={() => setOpen(open === p.id ? null : p.id)} />
            <Button kind="secondary" label={t('common.delete')} onPress={() => void client.deletePlaylist(p.id).then(reload)} />
          </View>
          {open === p.id ? <PlaylistBooks id={p.id} /> : null}
        </View>
      ))}
      <Field label={t('playlists.newName')} value={name} onChangeText={setName} testID="playlist-name" />
      <Button
        testID="playlist-create"
        kind="secondary"
        label={t('playlists.create')}
        disabled={!name.trim()}
        onPress={() => void client.createPlaylist({ name }).then(() => (setName(''), reload()), (e: Error) => setProblem(e.message))}
      />
    </ScrollView>
  )
}
