import type { AudioGuidePlace, BookGuideInfo, GuideEntryInfo, GuidePlace } from '@biblionox/api-client'
import { placeOnMap } from '@biblionox/api-client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Linking, Pressable, ScrollView, Text, View } from 'react-native'
import { t, type StringKey } from '../i18n'
import { useSession } from '../session'
import { kv } from '../storage'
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
          {entry.kind === 'place' ? (
            <Pressable testID="place-on-map" accessibilityRole="link" accessibilityHint={t('guide.onMapHint')} onPress={() => void Linking.openURL(placeOnMap(entry.name)).catch(() => undefined)} style={{ minHeight: 44, justifyContent: 'center' }}>
              <Text style={{ color: p.accent, fontSize: typeScale.md }}>{t('guide.onMap')}</Text>
            </Pressable>
          ) : null}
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

/** What the recap is for: a book file that is open in the reader, or an audiobook that is playing. */
export type GuideSource = { fileId: string; place: GuidePlace } | { holdingId: string; place: Pick<AudioGuidePlace, 'position'> }

const estimateKey = (holdingId: string) => `guide.estimate.${holdingId}`

/**
 * The story so far and the guide to the book's characters, places and terms. The server only
 * ever answers with what lies before `place`, so nothing here can give away what comes next.
 * Writing starts when the reader asks for it; after that it keeps up as they read.
 */
export function GuidePanel({ source }: { source: GuideSource }) {
  const { client } = useSession()
  const holdingId = 'holdingId' in source ? source.holdingId : null
  const id = 'holdingId' in source ? source.holdingId : source.fileId
  // An audiobook with no read-along is placed by estimate only once the listener has said yes to that, for this book.
  const [estimate, setEstimate] = useState(() => !!holdingId && kv.get<boolean>(estimateKey(holdingId), false))
  const [guide, setGuide] = useState<BookGuideInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<'recap' | 'guide'>('recap')
  const [filter, setFilter] = useState('')
  // The place is the one the panel was opened at: the book lies behind it, and an audiobook that
  // plays on is caught up with the next time it is opened.
  const sourceRef = useRef(source)
  const ask = (what: 'look' | 'write') => {
    const s = sourceRef.current
    if ('holdingId' in s) return client[what === 'look' ? 'audioGuide' : 'writeAudioGuide'](s.holdingId, { ...s.place, estimate })
    return client[what === 'look' ? 'bookGuide' : 'writeBookGuide'](s.fileId, s.place)
  }
  // Once the reader has asked for this book's guide, it is kept up to date without asking again.
  const started = useRef(false)

  const write = () => {
    started.current = true
    setError(null)
    ask('write').then(setGuide, (e: Error) => setError(e.message))
  }

  useEffect(() => {
    let current = true
    ask('look').then(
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
  }, [client, id, estimate])

  // While it is being written, look again every few seconds.
  useEffect(() => {
    if (guide?.state !== 'working') return
    const timer = setInterval(() => {
      ask('look').then(
        (g) => {
          setGuide(g)
          if (g.state === 'behind' && started.current) write()
        },
        () => undefined
      )
    }, 4000)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, id, estimate, guide?.state])

  const entries = useMemo(() => {
    const words = filter.trim().toLowerCase()
    const list = guide?.entries ?? []
    return words ? list.filter((e) => [e.name, ...e.aliases].some((n) => n.toLowerCase().includes(words))) : list
  }, [guide?.entries, filter])

  if (error && !guide) return <Notice kind="error" message={t('common.error', { message: error })} testID="guide-error" />
  if (!guide) return <Loading />
  if (!guide.configured) return <Body muted>{t('guide.notSetUp')}</Body>
  if (!guide.available && guide.reason === 'estimate' && holdingId) {
    return (
      <ScrollView contentContainerStyle={{ gap: space[3] }}>
        <Title>{t('guide.title')}</Title>
        <Body>{t('guide.estimateOffer')}</Body>
        <Button
          testID="guide-estimate"
          label={t('guide.estimateUse')}
          onPress={() => {
            kv.set(estimateKey(holdingId), true)
            setGuide(null)
            setEstimate(true)
          }}
        />
      </ScrollView>
    )
  }
  if (!guide.available) return <Body muted>{t(holdingId ? 'guide.noTextAudio' : 'guide.noText')}</Body>

  const percent = guide.covers ? Math.round(guide.covers.fraction * 100) : 0
  return (
    <ScrollView testID="guide" contentContainerStyle={{ gap: space[3], paddingBottom: space[6] }} keyboardShouldPersistTaps="handled">
      <Title>{t('guide.title')}</Title>
      <Notice kind="error" message={error ? t('common.error', { message: error }) : null} />
      {guide.state === 'none' ? (
        <>
          <Body>{t(holdingId ? 'guide.introAudio' : 'guide.intro')}</Body>
          <Body muted>{t('guide.privacy')}</Body>
          <Button testID="guide-start" label={t('guide.start')} onPress={write} />
        </>
      ) : null}
      {guide.state === 'early' ? <Body muted>{t(holdingId ? 'guide.earlyAudio' : 'guide.early')}</Body> : null}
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
            {guide.covers?.chapter ? t('guide.coversChapter', { chapter: guide.covers.chapter, percent }) : t('guide.covers', { percent })} {t(holdingId ? 'guide.noSpoilersAudio' : 'guide.noSpoilers')}
          </Body>
          {guide.exact === false ? <Body muted>{t('guide.estimated')}</Body> : null}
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
