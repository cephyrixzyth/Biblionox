import type { WorkSummary } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { FlatList, View } from 'react-native'
import { BookRow, formatName } from '../../src/BookRow'
import { t } from '../../src/i18n'
import { useSession } from '../../src/session'
import { space } from '../../src/theme'
import { Body, Field, Notice, Segments } from '../../src/ui'
import { useAsync } from '../../src/useAsync'

const PAGE = 50
const FORMATS = ['', 'ebook', 'audiobook', 'comic', 'physical'] as const
const SORTS = ['title', 'author', 'added'] as const

export default function Library() {
  const { client } = useSession()
  const [q, setQ] = useState('')
  const [query, setQuery] = useState('')
  const [libraryId, setLibraryId] = useState('')
  const [format, setFormat] = useState<(typeof FORMATS)[number]>('')
  const [sort, setSort] = useState<(typeof SORTS)[number]>('title')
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
      const r = await client.works({ libraryId: libraryId || undefined, q: query || undefined, format: format || undefined, sort, limit: PAGE, offset })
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
  }, [client, libraryId, query, format, sort])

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
            <Segments scroll prefix="library" label={t('library.which')} value={libraryId} options={[{ id: '', label: t('library.all') }, ...libraries.data.libraries.map((l) => ({ id: l.id, label: l.name }))]} onChange={setLibraryId} />
          ) : null}
          <Segments scroll prefix="format" label={t('library.format')} value={format} options={FORMATS.map((f) => ({ id: f, label: f ? formatName(f) : t('library.anyFormat') }))} onChange={setFormat} />
          <Segments scroll prefix="sort" label={t('library.sort')} value={sort} options={SORTS.map((k) => ({ id: k, label: t(`library.sort.${k}`) }))} onChange={setSort} />
          <Notice kind="error" message={error ? t('common.offline') : null} />
          {total ? <Body muted>{t('library.count', { count: total })}</Body> : null}
        </View>
      }
      ListEmptyComponent={!loading && !error ? <Body muted>{t('library.empty')}</Body> : undefined}
      renderItem={({ item }) => <BookRow work={item} testID={`work-${item.id}`} />}
    />
  )
}
