import { chapterAt, formatTime, sleepRemaining } from '@biblionox/api-client'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useEffect, useState } from 'react'
import { FlatList, Modal, Pressable, ScrollView, Text, View, type LayoutChangeEvent } from 'react-native'
import { CastButton } from 'react-native-nitro-player'
import { SafeAreaView } from 'react-native-safe-area-context'
import { buzz } from '../src/buzz'
import { t } from '../src/i18n'
import { seekBook, setSleep, setSpeed, skip, togglePlay, usePlayer, wake } from '../src/player/controller'
import { NextBookCard } from '../src/player/NextBookCard'
import { BookmarksPanel, QueuePanel, SettingsPanel, TranscriptPanel } from '../src/player/panels'
import { GuidePanel } from '../src/reader/GuidePanel'
import { useSession } from '../src/session'
import { space, typeScale, usePalette } from '../src/theme'
import { Body, Button, Cover, SheetTop, Title } from '../src/ui'

const SPEEDS = [0.8, 1, 1.1, 1.2, 1.5, 1.75, 2, 2.5, 3]
const SHEETS = { chapters: 'player.chapters', sleep: 'player.sleep', queue: 'player.upNext', bookmarks: 'player.bookmarks', transcript: 'player.transcript', settings: 'player.settings' } as const
const SLEEP_MINUTES = [5, 10, 15, 30, 45, 60]

/** A bar you can tap or drag along to move through the chapter. Screen readers get +/- steps. */
function Scrubber({ value, max, onSeek }: { value: number; max: number; onSeek: (v: number) => void }) {
  const p = usePalette()
  const [width, setWidth] = useState(1)
  const at = (x: number) => onSeek(Math.max(0, Math.min(1, x / width)) * max)
  return (
    <View
      testID="scrubber"
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={formatTime(value)}
      accessibilityValue={{ min: 0, max: Math.round(max), now: Math.round(value), text: `${formatTime(value)} / ${formatTime(max)}` }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => onSeek(value + (e.nativeEvent.actionName === 'increment' ? 30 : -30))}
      onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}
      onStartShouldSetResponder={() => true}
      onResponderRelease={(e) => at(e.nativeEvent.locationX)}
      style={{ height: 32, justifyContent: 'center' }}
    >
      <View style={{ height: 4, borderRadius: 2, backgroundColor: p.muted + '40' }}>
        <View style={{ width: `${max ? (value / max) * 100 : 0}%`, height: 4, borderRadius: 2, backgroundColor: p.accent }} />
      </View>
    </View>
  )
}

export default function Player() {
  const { book, position, playing, speed, sleep, settings } = usePlayer()
  const p = usePalette()
  const [panel, setPanel] = useState<null | 'chapters' | 'sleep' | 'queue' | 'bookmarks' | 'transcript' | 'guide' | 'settings'>(null)
  const { client } = useSession()
  // Whether the server's owner set up recaps.
  const [hasGuide, setHasGuide] = useState(false)
  useEffect(() => {
    let live = true
    client.readingFeatures().then(
      (f) => live && setHasGuide(!!f.guide),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [client])
  const back = settings.skipBack
  const forward = settings.skipForward
  if (!book) return <Body muted>{t('player.nothing')}</Body>
  const tl = book.timeline
  const ci = chapterAt(tl, position)
  const ch = tl.chapters[ci]
  const iconButton = (name: keyof typeof Ionicons.glyphMap, label: string, onPress: () => void, size = 36, testID?: string) => (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} hitSlop={12} onPress={() => (buzz(), onPress())}>
      <Ionicons name={name} size={size} color={p.accent} />
    </Pressable>
  )
  const sleepLabel = sleep ? t('player.sleepSet', { time: formatTime(sleepRemaining(sleep, tl, position, speed)) }) : t('player.sleep')

  return (
    <SafeAreaView edges={['bottom']} style={{ flex: 1, backgroundColor: p.bg }}>
      {/* Scrolls on a small phone, where the row of buttons wraps below the screen and was out of reach. */}
      <ScrollView testID="player-scroll" onTouchStart={wake} contentContainerStyle={{ padding: space[5], gap: space[4] }}>
      <NextBookCard />
      <View style={{ alignItems: 'center', gap: space[3] }}>
        <Cover title={book.title} size={140} />
        <Title>{book.title}</Title>
        <Body muted>{book.author}</Body>
        {ch && (!book.episode || tl.chapters.length > 1) ? (
          <Body muted testID="chapter">
            {ch.title} · {t('player.chapter', { n: ci + 1, total: tl.chapters.length })}
          </Body>
        ) : null}
      </View>
      {ch ? <Scrubber value={position - ch.start} max={ch.end - ch.start} onSeek={(v) => void seekBook(ch.start + v)} /> : null}
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text testID="position" style={{ color: p.muted, fontSize: typeScale.sm }}>
          {formatTime(position)}
        </Text>
        <Text style={{ color: p.muted, fontSize: typeScale.sm }}>{tl.duration ? `-${formatTime(tl.duration - position)}` : ''}</Text>
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-evenly', alignItems: 'center' }}>
        {iconButton('play-skip-back', t('player.prevChapter'), () => void seekBook(position - (ch?.start ?? 0) > 3 ? (ch?.start ?? 0) : (tl.chapters[ci - 1]?.start ?? 0)), 28)}
        {iconButton('play-back', t('player.back', { seconds: back }), () => void skip(-back), 36, 'back')}
        {iconButton(playing ? 'pause-circle' : 'play-circle', playing ? t('player.pause') : t('player.play'), () => void togglePlay(), 72, 'toggle')}
        {iconButton('play-forward', t('player.forward', { seconds: forward }), () => void skip(forward), 36, 'forward')}
        {iconButton('play-skip-forward', t('player.nextChapter'), () => tl.chapters[ci + 1] && void seekBook(tl.chapters[ci + 1].start), 28)}
      </View>
      <View style={{ flexDirection: 'row', gap: space[2], justifyContent: 'center', alignItems: 'center', flexWrap: 'wrap' }}>
        <Button kind="secondary" label={t('player.speed', { speed })} onPress={() => void setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length])} testID="speed" />
        <Button kind="secondary" label={t('player.chapters')} onPress={() => setPanel('chapters')} testID="chapters" />
        <Button kind="secondary" label={sleepLabel} onPress={() => setPanel('sleep')} testID="sleep" />
        <Button kind="secondary" label={t('player.upNext')} onPress={() => setPanel('queue')} testID="up-next" />
        {book.episode ? null : <Button kind="secondary" label={t('player.bookmarks')} onPress={() => setPanel('bookmarks')} testID="bookmarks" />}
        {book.episode?.transcript ? <Button kind="secondary" label={t('player.transcript')} onPress={() => setPanel('transcript')} testID="transcript" /> : null}
        {hasGuide && !book.episode ? <Button kind="secondary" label={t('guide.title')} onPress={() => setPanel('guide')} testID="player-guide" /> : null}
        <Button kind="secondary" label={t('player.settings')} onPress={() => setPanel('settings')} testID="player-settings" />
        <CastButton size={28} color={p.accent} activeColor={p.accent} accessibilityLabel={t('player.cast')} />
      </View>
      </ScrollView>

      <Modal visible={panel !== null} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setPanel(null)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: p.bg, padding: space[4], gap: space[3] }}>
          <SheetTop title={panel && panel !== 'guide' ? t(SHEETS[panel]) : null} onClose={() => setPanel(null)} />
          {panel === 'chapters' ? (
            <FlatList
              data={tl.chapters}
              keyExtractor={(_, i) => String(i)}
              initialScrollIndex={Math.max(0, ci - 3)}
              getItemLayout={(_, i) => ({ length: 48, offset: 48 * i, index: i })}
              renderItem={({ item, index }) => (
                <Pressable
                  testID={`chapter-${index}`}
                  accessibilityRole="button"
                  accessibilityLabel={`${item.title}, ${formatTime(item.start)}`}
                  onPress={() => {
                    void seekBook(item.start)
                    setPanel(null)
                  }}
                  style={{ height: 48, flexDirection: 'row', alignItems: 'center', gap: space[2] }}
                >
                  <Text style={{ flex: 1, color: index === ci ? p.accent : p.text, fontWeight: index === ci ? '700' : '400' }} numberOfLines={1}>
                    {item.title}
                  </Text>
                  <Text style={{ color: p.muted }}>{formatTime(item.start)}</Text>
                </Pressable>
              )}
            />
          ) : panel === 'queue' ? (
            <ScrollView>
              <QueuePanel />
            </ScrollView>
          ) : panel === 'bookmarks' ? (
            <ScrollView>
              <BookmarksPanel onJump={() => setPanel(null)} />
            </ScrollView>
          ) : panel === 'transcript' && book.episode ? (
            <TranscriptPanel episodeId={book.episode.id} />
          ) : panel === 'guide' ? (
            <GuidePanel source={{ holdingId: book.holdingId, place: { position } }} />
          ) : panel === 'settings' ? (
            <ScrollView>
              <SettingsPanel />
            </ScrollView>
          ) : (
            <View style={{ gap: space[2] }}>
              <Button kind="secondary" label={t('player.sleepOff')} onPress={() => (setSleep('off'), setPanel(null))} />
              {sleep?.kind === 'minutes' ? <Button kind="secondary" label={t('player.sleepRestart')} onPress={() => (setSleep(sleep.minutes), setPanel(null))} /> : null}
              <Button kind="secondary" label={t('player.sleepChapter')} onPress={() => (setSleep('chapter'), setPanel(null))} />
              {SLEEP_MINUTES.map((m) => (
                <Button key={m} kind="secondary" label={t('player.sleepMinutes', { minutes: m })} onPress={() => (setSleep(m), setPanel(null))} />
              ))}
              {settings.shakeToExtend ? <Body muted>{t('player.shakeHint')}</Body> : null}
            </View>
          )}
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  )
}
