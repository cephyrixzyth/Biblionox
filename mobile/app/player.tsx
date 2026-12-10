import { chapterAt, formatTime } from '@biblionox/api-client'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useState } from 'react'
import { FlatList, Modal, Pressable, Text, View, type LayoutChangeEvent } from 'react-native'
import { CastButton } from 'react-native-nitro-player'
import { SafeAreaView } from 'react-native-safe-area-context'
import { t } from '../src/i18n'
import { SKIP_SECONDS, seekBook, setSleep, setSpeed, skip, togglePlay, usePlayer } from '../src/player/controller'
import { space, typeScale, usePalette } from '../src/theme'
import { Body, Button, Cover, Title } from '../src/ui'

const SPEEDS = [0.8, 1, 1.2, 1.5, 1.75, 2]
const SLEEP_MINUTES = [15, 30, 45, 60]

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
      onAccessibilityAction={(e) => onSeek(value + (e.nativeEvent.actionName === 'increment' ? SKIP_SECONDS : -SKIP_SECONDS))}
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
  const { book, position, playing, speed, sleep } = usePlayer()
  const p = usePalette()
  const [panel, setPanel] = useState<null | 'chapters' | 'sleep'>(null)
  if (!book) return <Body muted>{t('player.nothing')}</Body>
  const tl = book.timeline
  const ci = chapterAt(tl, position)
  const ch = tl.chapters[ci]
  const iconButton = (name: keyof typeof Ionicons.glyphMap, label: string, onPress: () => void, size = 36, testID?: string) => (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} hitSlop={12} onPress={onPress}>
      <Ionicons name={name} size={size} color={p.accent} />
    </Pressable>
  )
  const sleepLabel = sleep ? (sleep.kind === 'chapter' ? t('player.sleepChapter') : t('player.sleepSet', { time: formatTime((sleep.until - Date.now()) / 1000) })) : t('player.sleep')

  return (
    <SafeAreaView edges={['bottom']} style={{ flex: 1, backgroundColor: p.bg, padding: space[5], gap: space[4] }}>
      <View style={{ alignItems: 'center', gap: space[3] }}>
        <Cover title={book.title} size={140} />
        <Title>{book.title}</Title>
        <Body muted>{book.author}</Body>
        {ch ? (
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
        <Text style={{ color: p.muted, fontSize: typeScale.sm }}>-{formatTime(tl.duration - position)}</Text>
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-evenly', alignItems: 'center' }}>
        {iconButton('play-skip-back', t('player.chapters'), () => void seekBook(position - (ch?.start ?? 0) > 3 ? (ch?.start ?? 0) : (tl.chapters[ci - 1]?.start ?? 0)), 28)}
        {iconButton('play-back', t('player.back', { seconds: SKIP_SECONDS }), () => void skip(-SKIP_SECONDS), 36, 'back')}
        {iconButton(playing ? 'pause-circle' : 'play-circle', playing ? t('player.pause') : t('player.play'), () => void togglePlay(), 72, 'toggle')}
        {iconButton('play-forward', t('player.forward', { seconds: SKIP_SECONDS }), () => void skip(SKIP_SECONDS), 36, 'forward')}
        {iconButton('play-skip-forward', t('player.chapters'), () => tl.chapters[ci + 1] && void seekBook(tl.chapters[ci + 1].start), 28)}
      </View>
      <View style={{ flexDirection: 'row', gap: space[2], justifyContent: 'center', alignItems: 'center', flexWrap: 'wrap' }}>
        <Button kind="secondary" label={t('player.speed', { speed })} onPress={() => void setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length])} testID="speed" />
        <Button kind="secondary" label={t('player.chapters')} onPress={() => setPanel('chapters')} testID="chapters" />
        <Button kind="secondary" label={sleepLabel} onPress={() => setPanel('sleep')} testID="sleep" />
        <CastButton size={28} color={p.accent} activeColor={p.accent} accessibilityLabel={t('player.cast')} />
      </View>

      <Modal visible={panel !== null} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setPanel(null)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: p.bg, padding: space[4], gap: space[3] }}>
          <Button kind="secondary" label={t('common.close')} onPress={() => setPanel(null)} />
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
          ) : (
            <View style={{ gap: space[2] }}>
              <Button kind="secondary" label={t('player.sleepOff')} onPress={() => (setSleep('off'), setPanel(null))} />
              <Button kind="secondary" label={t('player.sleepChapter')} onPress={() => (setSleep('chapter'), setPanel(null))} />
              {SLEEP_MINUTES.map((m) => (
                <Button key={m} kind="secondary" label={t('player.sleepMinutes', { minutes: m })} onPress={() => (setSleep(m), setPanel(null))} />
              ))}
            </View>
          )}
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  )
}
