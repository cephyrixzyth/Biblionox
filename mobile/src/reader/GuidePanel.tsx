import type { BookGuideInfo, GuideEntryInfo, GuidePlace } from '@biblionox/api-client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { t, type StringKey } from '../i18n'
import { useSession } from '../session'
import { space, typeScale, usePalette } from '../theme'
import { Body, Button, Field, Heading, Loading, Notice, Segments, Title } from '../ui'

const KINDS: { kind: GuideEntryInfo['kind']; label: StringKey }[] = [
  { kind: 'character', label: 'guide.characters' },
  { kind: 'place', label: 'guide.places' },
  { kind: 'group', label: 'guide.groups' },
  { kind: 'term', label: 'guide.terms' }
]

function Entry({ entry }: { entry: GuideEntryInfo }) {
  const p = usePalette()
  const [open, setOpen] = useState(false)
  return (
    <View style={{ gap: space[1] }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={{ paddingVertical: space[1] }}>
        <Text style={{ color: p.text, fontSize: typeScale.md, fontWeight: '600' }}>{entry.name}</Text>
        {!open && entry.notes[0] ? (
          <Text numberOfLines={2} style={{ color: p.muted, fontSize: typeScale.sm }}>
            {entry.notes[0].note}
          </Text>
        ) : null}
      </Pressable>
      {open ? (
        <View style={{ gap: space[2], paddingLeft: space[3] }}>
          {entry.aliases.length ? <Text style={{ color: p.muted, fontSize: typeScale.sm }}>{t('guide.also', { names: entry.aliases.join(', ') })}</Text> : null}
          {entry.notes.map((n, i) => (
            <View key={i} style={{ gap: 2 }}>
              {i === 1 && entry.earlierNotes > 0 ? <Text style={{ color: p.muted, fontSize: typeScale.sm }}>{t('guide.earlier', { count: entry.earlierNotes })}</Text> : null}
              {n.chapter ? <Text style={{ color: p.muted, fontSize: typeScale.sm }}>{n.chapter}</Text> : null}
              <Body>{n.note}</Body>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  )
}

/**
 * The story so far and the guide to the book's characters, places and terms. The server only
 * ever answers with what lies before `place`, so nothing here can give away what comes next.
 * Writing starts when the reader asks for it; after that it keeps up as they read.
 */
export function GuidePanel({ fileId, place }: { fileId: string; place: GuidePlace }) {
  const { client } = useSession()
  const [guide, setGuide] = useState<BookGuideInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<'recap' | 'guide'>('recap')
  const [filter, setFilter] = useState('')
  // The panel lies over the book, so the place can't move while it is open.
  const placeRef = useRef(place)
  // Once the reader has asked for this book's guide, it is kept up to date without asking again.
  const started = useRef(false)

  const write = () => {
    started.current = true
    setError(null)
    client.writeBookGuide(fileId, placeRef.current).then(setGuide, (e: Error) => setError(e.message))
  }

  useEffect(() => {
    let current = true
    client.bookGuide(fileId, placeRef.current).then(
      (g) => {
        if (!current) return
        setGuide(g)
        if (g.state && g.state !== 'none') started.current = true
        if (g.state === 'behind') write()
      },
      (e: Error) => current && setError(e.message)
    )
    return () => {
      current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, fileId])

  // While it is being written, look again every few seconds.
  useEffect(() => {
    if (guide?.state !== 'working') return
    const timer = setInterval(() => {
      client.bookGuide(fileId, placeRef.current).then(
        (g) => {
          setGuide(g)
          if (g.state === 'behind' && started.current) write()
        },
        () => undefined
      )
    }, 4000)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, fileId, guide?.state])

  const entries = useMemo(() => {
    const words = filter.trim().toLowerCase()
    const list = guide?.entries ?? []
    return words ? list.filter((e) => [e.name, ...e.aliases].some((n) => n.toLowerCase().includes(words))) : list
  }, [guide?.entries, filter])

  if (error && !guide) return <Notice kind="error" message={t('common.error', { message: error })} testID="guide-error" />
  if (!guide) return <Loading />
  if (!guide.configured) return <Body muted>{t('guide.notSetUp')}</Body>
  if (!guide.available) return <Body muted>{t('guide.noText')}</Body>

  const percent = guide.covers ? Math.round(guide.covers.fraction * 100) : 0
  return (
    <ScrollView testID="guide" contentContainerStyle={{ gap: space[3], paddingBottom: space[6] }} keyboardShouldPersistTaps="handled">
      <Title>{t('guide.title')}</Title>
      <Notice kind="error" message={error ? t('common.error', { message: error }) : null} />
      {guide.state === 'none' ? (
        <>
          <Body>{t('guide.intro')}</Body>
          <Body muted>{t('guide.privacy')}</Body>
          <Button testID="guide-start" label={t('guide.start')} onPress={write} />
        </>
      ) : null}
      {guide.state === 'early' ? <Body muted>{t('guide.early')}</Body> : null}
      {guide.state === 'working' ? <Notice testID="guide-working" message={t('guide.working', { count: guide.waiting ?? 0 })} /> : null}
      {guide.state === 'failed' ? (
        <>
          <Notice kind="error" message={t('guide.failed', { message: guide.error ?? '' })} />
          <Button kind="secondary" label={t('common.retry')} onPress={write} />
        </>
      ) : null}
      {guide.recap ? (
        <>
          <Body muted>
            {guide.covers?.chapter ? t('guide.coversChapter', { chapter: guide.covers.chapter, percent }) : t('guide.covers', { percent })} {t('guide.noSpoilers')}
          </Body>
          <Segments
            label={t('guide.title')}
            value={tab}
            onChange={setTab}
            options={[
              { id: 'recap', label: t('guide.recap') },
              { id: 'guide', label: t('guide.who') }
            ]}
          />
          {tab === 'recap' ? (
            <>
              <Body testID="guide-story">{guide.recap.story}</Body>
              {guide.recap.recent.length ? <Heading>{t('guide.recent')}</Heading> : null}
              {guide.recap.recent.map((r, i) => (
                <View key={i} style={{ gap: 2 }}>
                  {r.chapter ? <Body muted>{r.chapter}</Body> : null}
                  <Body>{r.summary}</Body>
                </View>
              ))}
            </>
          ) : (
            <>
              <Field label={t('guide.find')} value={filter} onChangeText={setFilter} testID="guide-find" />
              {entries.length === 0 ? <Body muted>{t('guide.noEntries')}</Body> : null}
              {KINDS.map(({ kind, label }) => {
                const list = entries.filter((e) => e.kind === kind)
                if (!list.length) return null
                return (
                  <View key={kind} style={{ gap: space[2] }}>
                    <Heading>{t(label)}</Heading>
                    {list.map((e) => (
                      <Entry key={e.name} entry={e} />
                    ))}
                  </View>
                )
              })}
            </>
          )}
        </>
      ) : null}
      <Body muted>{t('guide.byAi')}</Body>
    </ScrollView>
  )
}
