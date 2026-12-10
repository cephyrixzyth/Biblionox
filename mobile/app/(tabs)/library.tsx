import type { WorkSummary } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { FlatList, Pressable, ScrollView, Text, View } from 'react-native'
import { BookRow } from '../../src/BookRow'
import { t } from '../../src/i18n'
import { useSession } from '../../src/session'
import { radius, space, typeScale, usePalette } from '../../src/theme'
import { Body, Field, Notice } from '../../src/ui'
import { useAsync } from '../../src/useAsync'

const PAGE = 50

export default function Library() {
  const { client } = useSession()
  const p = usePalette()
  const [q, setQ] = useState('')
  const [query, setQuery] = useState('')
  const [libraryId, setLibraryId] = useState<string | undefined>()
  const [works, setWorks] = useState<WorkSummary[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const libraries = useAsync(() => client.libraries(), [client])

  // Searching waits for a pause in typing.
  useEffect(() => {
    const id = setTimeout(() => setQuery(q.trim()), 300)
    return () => clearTimeout(id)
  }, [q])

  const load = async (offset: number) => {
    setLoading(true)
    try {
      const r = await client.works({ libraryId, q: query || undefined, sort: 'title', limit: PAGE, offset })
      setTotal(r.total)
      setWorks((prev) => (offset ? [...prev, ...r.works] : r.works))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load(0)
    // Reload from the top when the filter changes.
  }, [client, libraryId, query])

  const chip = (id: string | undefined, label: string) => (
    <Pressable
      key={id ?? 'all'}
      accessibilityRole="button"
      accessibilityState={{ selected: libraryId === id }}
      onPress={() => setLibraryId(id)}
      style={{ paddingHorizontal: space[3], paddingVertical: space[1], borderRadius: radius.full, borderWidth: 1, borderColor: p.accent, backgroundColor: libraryId === id ? p.accent : 'transparent' }}
    >
      <Text style={{ color: libraryId === id ? p.accentText : p.accent, fontSize: typeScale.sm }}>{label}</Text>
    </Pressable>
  )

  return (
    <FlatList
      data={works}
      keyExtractor={(w) => w.id}
      contentContainerStyle={{ padding: space[4] }}
      onEndReachedThreshold={0.5}
      onEndReached={() => !loading && works.length < total && void load(works.length)}
      refreshing={loading && works.length === 0}
      onRefresh={() => void load(0)}
      ListHeaderComponent={
        <View style={{ gap: space[3], marginBottom: space[2] }}>
          <Field testID="search" label={t('library.search')} value={q} onChangeText={setQ} returnKeyType="search" clearButtonMode="while-editing" />
          {libraries.data && libraries.data.libraries.length > 1 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space[2] }}>
              {chip(undefined, t('library.all'))}
              {libraries.data.libraries.map((l) => chip(l.id, l.name))}
            </ScrollView>
          ) : null}
          <Notice kind="error" message={error ? t('common.offline') : null} />
          {total ? <Body muted>{t('library.count', { count: total })}</Body> : null}
        </View>
      }
      ListEmptyComponent={!loading && !error ? <Body muted>{t('library.empty')}</Body> : undefined}
      renderItem={({ item }) => <BookRow work={item} testID={`work-${item.id}`} />}
    />
  )
}
