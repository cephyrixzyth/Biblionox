import { audioLocator, cueAt, formatTime, locatorSeconds, type Annotation, type PlaylistSummary, type QueueItem, type TranscriptCue } from '@biblionox/api-client'
import { useState } from 'react'
import { FlatList, Pressable, Switch, Text, View } from 'react-native'
import { t } from '../i18n'
import { useSession } from '../session'
import { space, usePalette } from '../theme'
import { Body, Button, Field, Heading, Notice } from '../ui'
import { useAsync } from '../useAsync'
import { chapterAt } from '@biblionox/api-client'
import { playNext, saveSettings, seekBook, usePlayer } from './controller'

const BOOSTS = [1, 1.5, 2, 3]

function Row({ children }: { children: React.ReactNode }) {
  return <View style={{ flexDirection: 'row', gap: space[2], alignItems: 'center', flexWrap: 'wrap' }}>{children}</View>
}

/** Up next: the books that play after this one. */
export function QueuePanel() {
  const { client } = useSession()
  const { data, error, reload } = useAsync(() => client.queue(), [client])
  const items: QueueItem[] = data?.items ?? []
  const act = (fn: () => Promise<unknown>) => () => void fn().then(reload, reload)
  return (
    <View style={{ gap: space[2] }}>
      <Notice kind="error" message={error} />
      {data && !items.length ? <Body muted>{t('queue.empty')}</Body> : null}
      {items.map((item, i) => (
        <View key={item.id} style={{ gap: space[1] }} testID={`queue-${i}`}>
          <Body>{item.work.title}</Body>
          <Row>
            <Button kind="secondary" label={t('queue.up')} disabled={i === 0} onPress={act(() => client.reorderQueue(move(items, i, -1)))} />
            <Button kind="secondary" label={t('queue.remove')} onPress={act(() => client.removeFromQueue(item.id))} />
          </Row>
        </View>
      ))}
      {items.length ? (
        <Row>
          <Button testID="queue-next" label={t('queue.playNext')} onPress={act(() => playNext())} />
          <Button kind="secondary" label={t('queue.clear')} onPress={act(() => client.clearQueue())} />
        </Row>
      ) : null}
    </View>
  )
}

function move(items: QueueItem[], i: number, by: number) {
  const ids = items.map((x) => x.id)
  const [it] = ids.splice(i, 1)
  ids.splice(Math.max(0, i + by), 0, it)
  return ids
}

/** Bookmarks in this audiobook, with notes. */
export function BookmarksPanel({ onJump }: { onJump: () => void }) {
  const { client } = useSession()
  const { book, position } = usePlayer()
  const p = usePalette()
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const { data, reload } = useAsync(() => (book ? client.annotations(book.workId) : Promise.resolve({ annotations: [] as Annotation[] })), [client, book?.workId])
  if (!book) return null
  const marks = (data?.annotations ?? []).filter((a) => a.kind === 'bookmark' && locatorSeconds(a.locator) !== null).sort((a, b) => locatorSeconds(a.locator)! - locatorSeconds(b.locator)!)
  return (
    <View style={{ gap: space[2] }}>
      <Field label={t('bookmarks.note')} value={note} onChangeText={setNote} testID="bookmark-note" />
      <Button
        testID="bookmark-add"
        label={t('bookmarks.add', { time: formatTime(position) })}
        onPress={() =>
          void client
            .addAnnotation({ workId: book.workId, holdingId: book.holdingId, kind: 'bookmark', locator: audioLocator(position), note: note.trim() || undefined, text: book.timeline.chapters[chapterAt(book.timeline, position)]?.title })
            .then(() => (setNote(''), setError(null), reload()), (e: Error) => setError(e.message))
        }
      />
      <Notice kind="error" message={error} />
      {data && !marks.length ? <Body muted>{t('bookmarks.none')}</Body> : null}
      {marks.map((m) => {
        const at = locatorSeconds(m.locator)!
        return (
          <View key={m.id} style={{ flexDirection: 'row', gap: space[2], alignItems: 'center' }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('bookmarks.jump', { time: formatTime(at) })}
              onPress={() => {
                void seekBook(at)
                onJump()
              }}
              style={{ flex: 1 }}
            >
              <Text style={{ color: p.accent, fontWeight: '600' }}>{formatTime(at)}</Text>
              {m.note ? <Text style={{ color: p.text }}>{m.note}</Text> : null}
              {m.text ? <Text style={{ color: p.muted }}>{m.text}</Text> : null}
            </Pressable>
            <Button kind="secondary" label={t('common.delete')} onPress={() => void client.deleteAnnotation(m.id).then(reload)} />
          </View>
        )
      })}
    </View>
  )
}

/** What is said in an episode. Touching a line plays from there; the line being spoken stands out. */
export function TranscriptPanel({ episodeId }: { episodeId: string }) {
  const { client } = useSession()
  const { position } = usePlayer()
  const p = usePalette()
  const { data, error } = useAsync(() => client.podcastTranscript(episodeId), [client, episodeId])
  const cues: TranscriptCue[] = data?.cues ?? []
  const current = cueAt(cues, position)
  return (
    <View style={{ flex: 1, gap: space[2] }}>
      <Notice kind="error" message={error ? t('transcript.failed', { message: error }) : null} />
      {data && !cues.length ? <Body muted>{t('transcript.empty')}</Body> : null}
      <FlatList
        data={cues}
        extraData={current}
        keyExtractor={(_, i) => String(i)}
        renderItem={({ item, index }) => {
          const words = (
            <Text style={{ flex: 1, color: p.text, fontWeight: index === current ? '700' : '400' }}>
              {item.speaker && item.speaker !== cues[index - 1]?.speaker ? <Text style={{ color: p.muted }}>{item.speaker}: </Text> : null}
              {item.text}
            </Text>
          )
          const row = { flexDirection: 'row' as const, gap: space[3], paddingVertical: space[2] }
          if (item.start === null) return <View style={row}>{words}</View>
          return (
            <Pressable testID={`cue-${index}`} accessibilityRole="button" accessibilityHint={t('transcript.playFrom', { time: formatTime(item.start) })} accessibilityState={{ selected: index === current }} onPress={() => void seekBook(item.start!)} style={row}>
              <Text style={{ color: p.accent, fontVariant: ['tabular-nums'] }}>{formatTime(item.start)}</Text>
              {words}
            </Pressable>
          )
        }}
      />
    </View>
  )
}

function Toggle({ label, value, onChange, testID }: { label: string; value: boolean; onChange: (v: boolean) => void; testID?: string }) {
  const p = usePalette()
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space[3] }}>
      <Text style={{ color: p.text, flex: 1 }}>{label}</Text>
      <Switch testID={testID} accessibilityLabel={label} value={value} onValueChange={onChange} />
    </View>
  )
}

/** Volume boost, skip silence and the rest. */
export function SettingsPanel() {
  const { book, settings: s, pausesReady } = usePlayer()
  return (
    <View style={{ gap: space[3] }}>
      <Heading>{t(book?.episode ? 'player.thisShow' : 'player.thisBook')}</Heading>
      <Body muted>{t('player.boost')}</Body>
      <Row>
        {BOOSTS.map((b) => (
          <Button key={b} testID={`boost-${b}`} kind={s.volumeBoost === b ? 'primary' : 'secondary'} label={b === 1 ? t('player.boostOff') : `${b}×`} onPress={() => void saveSettings({ volumeBoost: b }, 'book')} />
        ))}
      </Row>
      {book?.episode ? null : <Toggle testID="skip-silence" label={t('player.skipSilence')} value={s.skipSilence} onChange={(v) => void saveSettings({ skipSilence: v }, 'book')} />}
      {!book?.episode && s.skipSilence && pausesReady === false ? <Body muted>{t('player.findingPauses')}</Body> : null}
      <Button kind="secondary" label={t('player.useDefaults')} onPress={() => void saveSettings({ speed: null, volumeBoost: null, skipSilence: null }, 'book')} />
      <Heading>{t('player.everyBook')}</Heading>
      <Button kind="secondary" label={t('player.makeDefault')} onPress={() => void saveSettings({ speed: s.speed, volumeBoost: s.volumeBoost, skipSilence: s.skipSilence }, 'default')} />
      <Toggle testID="smart-rewind" label={t('player.smartRewind')} value={s.smartRewind} onChange={(v) => void saveSettings({ smartRewind: v }, 'default')} />
      <Toggle testID="shake" label={t('player.shakeToExtend')} value={s.shakeToExtend} onChange={(v) => void saveSettings({ shakeToExtend: v }, 'default')} />
      <Toggle testID="auto-advance" label={t('player.autoAdvance')} value={s.autoAdvance} onChange={(v) => void saveSettings({ autoAdvance: v }, 'default')} />
      <Toggle testID="auto-next-in-series" label={t('player.autoNextInSeries')} value={s.autoNextInSeries} onChange={(v) => void saveSettings({ autoNextInSeries: v }, 'default')} />
    </View>
  )
}

/** On an audiobook's page: Up next buttons and the playlists it is on. */
export function ListenLater({ workId, holdingId }: { workId: string; holdingId: string }) {
  const { client } = useSession()
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showLists, setShowLists] = useState(false)
  const { data, reload } = useAsync(() => client.playlists(workId), [client, workId])
  const run = (fn: () => Promise<unknown>, done: string) => () =>
    void fn().then(
      () => (setNote(done), setError(null), reload()),
      (e: Error) => setError(e.message)
    )
  const lists: PlaylistSummary[] = data?.playlists ?? []
  return (
    <View style={{ gap: space[2] }}>
      <Row>
        <Button testID={`queue-add-${holdingId}`} kind="secondary" label={t('queue.add')} onPress={run(() => client.addToQueue(workId, { holdingId }), t('queue.added'))} />
        <Button testID={`queue-next-${holdingId}`} kind="secondary" label={t('queue.addNext')} onPress={run(() => client.addToQueue(workId, { holdingId, next: true }), t('queue.addedNext'))} />
        <Button kind="secondary" label={t('playlists.onPlaylists', { count: lists.filter((l) => l.contains).length })} onPress={() => setShowLists((v) => !v)} />
      </Row>
      {note ? <Body muted>{note}</Body> : null}
      <Notice kind="error" message={error} />
      {showLists
        ? lists.map((l) => (
            <Toggle
              key={l.id}
              label={l.name}
              value={!!l.contains}
              onChange={(on) => void (on ? client.addToPlaylist(l.id, workId) : client.removeFromPlaylist(l.id, workId)).then(reload, (e: Error) => setError(e.message))}
            />
          ))
        : null}
      {showLists && !lists.length ? <Body muted>{t('playlists.none')}</Body> : null}
    </View>
  )
}
