import type { SearchResults } from '@biblionox/api-client'
import { router, useLocalSearchParams } from 'expo-router'
import { useEffect, useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { BookRow } from '../src/BookRow'
import { t } from '../src/i18n'
import { useSession } from '../src/session'
import { space, typeScale, usePalette } from '../src/theme'
import { Body, Field, Heading, Loading, Notice } from '../src/ui'

/** Searches the whole library: titles, people, series, your highlights, and words inside books. */
export default function Search() {
  const { client } = useSession()
  const p = usePalette()
  const params = useLocalSearchParams<{ q?: string }>()
  const [text, setText] = useState(params.q ?? '')
  const [q, setQ] = useState(params.q ?? '')
  const [results, setResults] = useState<SearchResults | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (params.q) {
      setText(params.q)
      setQ(params.q)
    }
  }, [params.q])

  useEffect(() => {
    setResults(null)
    setError(null)
    if (q.trim().length < 2) return
    let live = true
    setBusy(true)
    client
      .search(q, { limit: 20 })
      .then(
        (r) => live && setResults(r),
        () => live && setError(t('common.offline'))
      )
      .finally(() => live && setBusy(false))
    return () => {
      live = false
    }
  }, [client, q])

  const empty = results && !results.works.length && !results.authors.length && !results.series.length && !results.highlights.length && !results.inside.length

  return (
    <ScrollView contentContainerStyle={{ padding: space[4], gap: space[2] }} keyboardShouldPersistTaps="handled">
      <Field
        testID="search-field"
        label={t('search.label')}
        placeholder={t('search.placeholder')}
        value={text}
        onChangeText={setText}
        returnKeyType="search"
        autoFocus={!params.q}
        onSubmitEditing={() => setQ(text.trim())}
      />
      <Notice message={error} kind="error" />
      {busy && <Loading />}
      {empty ? <Body muted>{t('search.none', { q })}</Body> : null}
      {results?.works.length ? <Heading>{t('search.books', { count: results.totalWorks })}</Heading> : null}
      {results?.works.map((w) => <BookRow key={w.id} work={w} testID={`result-${w.id}`} />)}
      {results && results.authors.length + results.series.length > 0 ? <Heading>{t('search.people')}</Heading> : null}
      {results?.authors.map((a) => <Body key={a.id}>{t('search.author', { name: a.name, count: a.books })}</Body>)}
      {results?.series.map((s) => <Body key={s.id}>{t('search.series', { name: s.name, count: s.books })}</Body>)}
      {results?.inside.length ? <Heading>{t('search.inside')}</Heading> : null}
      {results?.inside.map((h) => (
        <Pressable
          key={`${h.fileId}-${h.seq}`}
          accessibilityRole="button"
          onPress={() => router.push({ pathname: '/book/[id]', params: { id: h.workId } })}
          style={({ pressed }) => ({ paddingVertical: space[2], opacity: pressed ? 0.7 : 1 })}
        >
          <Text style={{ color: p.text, fontWeight: '600', fontSize: typeScale.sm }}>{[h.title, h.chapter].filter(Boolean).join(' · ')}</Text>
          <Text style={{ color: p.muted, fontSize: typeScale.sm }}>
            {h.snippet.before}
            <Text style={{ color: p.text, fontWeight: '700' }}>{h.snippet.match}</Text>
            {h.snippet.after}
          </Text>
        </Pressable>
      ))}
      {results?.highlights.length ? <Heading>{t('search.highlights')}</Heading> : null}
      {results?.highlights.map((h) => (
        <View key={h.id} style={{ paddingVertical: space[1] }}>
          <Text style={{ color: p.muted, fontSize: typeScale.xs }}>{h.bookTitle ?? ''}</Text>
          {h.text ? <Text style={{ color: p.text, fontSize: typeScale.sm, fontStyle: 'italic' }}>{h.text}</Text> : null}
          {h.note ? <Text style={{ color: p.muted, fontSize: typeScale.sm }}>{h.note}</Text> : null}
        </View>
      ))}
    </ScrollView>
  )
}
