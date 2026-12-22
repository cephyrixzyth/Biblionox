import type { Annotation, FileInfo, HoldingInfo, ProgressInfo } from '@biblionox/api-client'
import Ionicons from '@expo/vector-icons/Ionicons'
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake'
import { router, useLocalSearchParams } from 'expo-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, AppState, FlatList, Modal, Pressable, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'
import { fileForReading, savedWork } from '../../src/downloads'
import { t } from '../../src/i18n'
import { playerState, togglePlay } from '../../src/player/controller'
import { bestPosition, progressSaver } from '../../src/progress'
import { chunk, loadLook, readerLook, saveLook, type LookSettings } from '../../src/reader/look'
import { readerFormat, type FromReader, type TocEntry, type ToReader } from '../../src/reader/protocol'
import { READER_HTML } from '../../src/reader/reader-html.generated'
import { loadSpeech, phoneSpeaker, RATES, saveSpeech, voicesFor, type SpeechSettings } from '../../src/reader/speech'
import { useSession } from '../../src/session'
import { space, typeScale, usePalette } from '../../src/theme'
import { Button, Notice } from '../../src/ui'

// The library's default type parameter collapses its props to `never`; name it explicitly.
const ReaderView = WebView<object>

export default function Reader() {
  const { fileId, holdingId, workId } = useLocalSearchParams<{ fileId: string; holdingId: string; workId: string }>()
  const { client } = useSession()
  const p = usePalette()
  const web = useRef<WebView<object>>(null)
  const [found, setFound] = useState<{ file: FileInfo; holding: HoldingInfo; progress?: ProgressInfo } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [opened, setOpened] = useState(false)
  const [chrome, setChrome] = useState(true)
  const [where, setWhere] = useState<{ label: string | null; page: number | null; pages: number | null; fraction: number; locator: string } | null>(null)
  const [toc, setToc] = useState<TocEntry[]>([])
  const [panel, setPanel] = useState<null | 'toc' | 'look' | 'voice'>(null)
  const [selection, setSelection] = useState<string | null>(null)
  const [look, setLook] = useState<LookSettings>(loadLook)
  const [highlights, setHighlights] = useState<Annotation[]>([])
  const [aloud, setAloud] = useState<{ state: 'stopped' | 'playing' | 'paused'; text: string | null; error?: string } | null>(null)
  const [speech, setSpeech] = useState<SpeechSettings>(loadSpeech)
  const speechRef = useRef(speech)
  const [voices, setVoices] = useState<Awaited<ReturnType<typeof voicesFor>>>([])
  const bookLang = useRef<string | null>(null)
  const saver = useMemo(() => progressSaver(client, holdingId), [client, holdingId])
  const readyRef = useRef(false)
  const sentRef = useRef(false)
  /** Counts page loads, so a book still downloading for an earlier load isn't sent into a later one. */
  const loadRef = useRef(0)

  const post = (msg: ToReader) => web.current?.injectJavaScript(`window.reader.receive(${JSON.stringify(msg)});true;`)

  const speaker = useMemo(() => phoneSpeaker(() => speechRef.current, (id, error) => post({ type: 'said', id, error })), [])
  // Leaving the book stops the voice.
  useEffect(() => () => speaker.hush(), [speaker])
  const reading = aloud?.state === 'playing'
  // The phone would otherwise lock in the middle of a page and cut the voice off.
  useEffect(() => {
    if (!reading) return
    void activateKeepAwakeAsync('read-aloud').catch(() => undefined)
    return () => void deactivateKeepAwake('read-aloud').catch(() => undefined)
  }, [reading])

  const changeSpeech = (patch: Partial<SpeechSettings>) => {
    const next = { ...speechRef.current, ...patch }
    speechRef.current = next
    setSpeech(next)
    saveSpeech(next)
    // Pausing and going on says the sentence again in the new voice or speed.
    if (reading) {
      post({ type: 'aloud', do: 'toggle' })
      post({ type: 'aloud', do: 'toggle' })
    }
  }
  const startAloud = () => {
    // An audiobook playing underneath would talk over the voice.
    if (playerState().playing) void togglePlay()
    setAloud({ state: 'stopped', text: null })
    setChrome(false)
    post({ type: 'aloud', do: 'toggle' })
  }
  const stopAloud = () => {
    post({ type: 'aloud', do: 'stop' })
    setAloud(null)
  }

  // Find the file: from the server, or from the copy saved on this device.
  useEffect(() => {
    let live = true
    ;(async () => {
      const work = await client.work(workId).catch(() => savedWork(workId))
      if (!work) throw new Error(t('common.offline'))
      const holding = work.editions.flatMap((e) => e.holdings).find((h) => h.id === holdingId)
      const file = holding?.files?.find((f) => f.id === fileId)
      if (!holding || !file) throw new Error('File not found')
      if (live) setFound({ file, holding, progress: work.progress?.[holdingId] })
      const list = await client.annotations(workId).catch(() => ({ annotations: [] as Annotation[] }))
      if (live) setHighlights(list.annotations.filter((a) => a.kind === 'highlight' && (!a.holdingId || a.holdingId === holdingId)))
    })().catch((e: Error) => live && setError(e.message))
    return () => {
      live = false
      void saver.flush()
    }
  }, [client, workId, holdingId, fileId, saver])

  // Putting the app away saves the place at once: the phone may close the app before the next timed save.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') void saver.flush()
    })
    return () => sub.remove()
  }, [saver])

  const format = found ? readerFormat(found.file.format, found.file.mime) : null

  // Hand the book to the page once both are ready.
  const sendBook = async () => {
    if (!found || !format || !readyRef.current || sentRef.current) return
    sentRef.current = true
    const load = loadRef.current
    const file = await fileForReading(client, found.file)
    const data = await file.base64()
    // The page reloaded meanwhile and asked again: that newer send carries the book.
    if (load !== loadRef.current) return
    for (const piece of chunk(data)) post({ type: 'chunk', data: piece })
    const start = bestPosition(holdingId, found.progress)
    post({
      type: 'open',
      format,
      name: found.file.name,
      locator: start.locator,
      fraction: start.fraction,
      look: readerLook(look, p),
      highlights: highlights.map((h) => h.locator)
    })
  }

  useEffect(() => {
    sendBook().catch((e: Error) => setError(e.message))
    // Only when the file is known; the page asks again on reload.
  }, [found])

  useEffect(() => {
    if (opened) post({ type: 'look', look: readerLook(look, p) })
    saveLook(look)
  }, [look, p, opened])

  useEffect(() => {
    if (opened) post({ type: 'highlights', locators: highlights.map((h) => h.locator) })
  }, [highlights, opened])

  const onMessage = (e: WebViewMessageEvent) => {
    const msg = JSON.parse(e.nativeEvent.data) as FromReader
    switch (msg.type) {
      case 'ready':
        readyRef.current = true
        loadRef.current++
        // A reloaded page needs the book again.
        sentRef.current = false
        setOpened(false)
        speaker.hush()
        setAloud(null)
        sendBook().catch((err: Error) => setError(err.message))
        break
      case 'opened':
        setOpened(true)
        setToc(msg.toc)
        setChrome(false)
        break
      case 'relocate':
        setWhere(msg)
        saver.update({ fraction: msg.fraction, locator: msg.locator, finished: msg.fraction >= 0.999 })
        break
      case 'selection':
        setSelection(msg.text)
        break
      case 'highlighted':
        setSelection(null)
        void client
          .addAnnotation({ workId, holdingId, locator: msg.locator, kind: 'highlight', text: msg.text })
          .then((a) => setHighlights((h) => [...h, a]))
          .catch(() => undefined)
        break
      case 'say':
        bookLang.current = msg.lang
        speaker.say(msg.id, msg.text, msg.lang)
        break
      case 'hush':
        speaker.hush()
        break
      case 'aloud':
        setAloud((a) => a && { state: msg.state, text: msg.text, error: msg.error })
        break
      case 'tap':
        setChrome((c) => !c)
        break
      case 'error':
        setError(msg.message)
        break
    }
  }

  const bookmark = () => {
    if (!where) return
    void client.addAnnotation({ workId, holdingId, locator: where.locator, kind: 'bookmark', text: where.label }).catch(() => undefined)
  }

  const icon = (name: keyof typeof Ionicons.glyphMap, label: string, onPress: () => void, testID?: string) => (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} hitSlop={10} onPress={onPress}>
      <Ionicons name={name} size={24} color={p.accent} />
    </Pressable>
  )

  return (
    <View style={{ flex: 1, backgroundColor: p.bg }}>
      {/* Keeps the text clear of the clock and the gesture bar; the toolbars lie over it. */}
      <SafeAreaView edges={['top', 'bottom']} style={{ flex: 1 }}>
        <ReaderView
          ref={web}
          testID="reader"
          originWhitelist={['*']}
          source={{ html: READER_HTML, baseUrl: 'https://reader.invalid/' }}
          onMessage={onMessage}
          javaScriptEnabled
          allowFileAccess={false}
          setSupportMultipleWindows={false}
          style={{ flex: 1, backgroundColor: p.bg }}
          onContentProcessDidTerminate={() => web.current?.reload()}
        />
      </SafeAreaView>
      {!opened && !error ? (
        <View style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', gap: space[3], backgroundColor: p.bg }}>
          <ActivityIndicator color={p.accent} />
          <Text style={{ color: p.muted }}>{t('reader.opening')}</Text>
        </View>
      ) : null}
      {error ? (
        <SafeAreaView style={{ position: 'absolute', inset: 0, padding: space[5], gap: space[3], backgroundColor: p.bg }}>
          <Notice kind="error" message={t('reader.failed', { message: error })} testID="reader-error" />
          <Button label={t('common.close')} onPress={() => router.back()} />
        </SafeAreaView>
      ) : null}
      {chrome && opened ? (
        <>
          <SafeAreaView edges={['top']} style={{ position: 'absolute', top: 0, left: 0, right: 0, backgroundColor: p.surface + 'f0' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[4], padding: space[3] }}>
              {icon('chevron-back', t('common.close'), () => router.back(), 'reader-close')}
              <Text numberOfLines={1} style={{ flex: 1, color: p.text, fontSize: typeScale.sm }}>
                {where?.label ?? ''}
              </Text>
              {toc.length ? icon('list', t('reader.contents'), () => setPanel('toc'), 'reader-toc') : null}
              {format !== 'pdf' && format !== 'comic' && !aloud ? icon('volume-high-outline', t('readaloud.toggle'), startAloud, 'reader-aloud') : null}
              {icon('text', t('reader.settings'), () => setPanel('look'), 'reader-look')}
              {icon('bookmark-outline', t('reader.bookmark'), bookmark, 'reader-bookmark')}
            </View>
          </SafeAreaView>
          <SafeAreaView edges={['bottom']} style={{ position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: p.surface + 'f0' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: space[3] }}>
              {icon('chevron-back-circle-outline', 'Previous page', () => post({ type: 'turn', dir: 'prev' }), 'reader-prev')}
              <Text testID="reader-where" style={{ color: p.muted, fontSize: typeScale.sm }}>
                {where?.page && where.pages ? t('reader.page', { page: where.page, total: where.pages }) : where ? `${Math.round(where.fraction * 100)}%` : ''}
              </Text>
              {icon('chevron-forward-circle-outline', 'Next page', () => post({ type: 'turn', dir: 'next' }), 'reader-next')}
            </View>
          </SafeAreaView>
        </>
      ) : null}
      {aloud ? (
        <SafeAreaView edges={['bottom']} testID="aloud-bar" style={{ position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: p.surface, paddingHorizontal: space[4], paddingTop: space[3], gap: space[2] }}>
          <Text testID="aloud-text" numberOfLines={2} style={{ color: aloud.error ? p.text : p.muted, fontSize: typeScale.sm }}>
            {aloud.error ? t('readaloud.failed') : (aloud.text ?? t('readaloud.hint'))}
          </Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingBottom: space[3] }}>
            {icon('play-skip-back', t('readaloud.prev'), () => post({ type: 'aloud', do: 'prev' }), 'aloud-prev')}
            {icon(reading ? 'pause' : 'play', reading ? t('player.pause') : t('player.play'), () => post({ type: 'aloud', do: 'toggle' }), 'aloud-toggle')}
            {icon('play-skip-forward', t('readaloud.next'), () => post({ type: 'aloud', do: 'next' }), 'aloud-next')}
            <Pressable testID="aloud-rate" accessibilityRole="button" accessibilityLabel={t('player.speed', { speed: speech.rate })} hitSlop={10} onPress={() => changeSpeech({ rate: RATES[(RATES.indexOf(speech.rate) + 1) % RATES.length] })}>
              <Text style={{ color: p.accent, fontSize: typeScale.md, fontWeight: '600' }}>{speech.rate}×</Text>
            </Pressable>
            {icon(
              'person-circle-outline',
              t('readaloud.voice'),
              () => {
                void voicesFor(bookLang.current).then(setVoices, () => setVoices([]))
                setPanel('voice')
              },
              'aloud-voice'
            )}
            {icon('close', t('readaloud.stop'), stopAloud, 'aloud-stop')}
          </View>
        </SafeAreaView>
      ) : null}
      {selection && !aloud && format !== 'pdf' && format !== 'comic' ? (
        <SafeAreaView edges={['bottom']} style={{ position: 'absolute', bottom: space[6], alignSelf: 'center' }}>
          <Button testID="reader-highlight" label={t('reader.highlight')} onPress={() => post({ type: 'highlightSelection' })} />
        </SafeAreaView>
      ) : null}

      <Modal visible={panel !== null} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setPanel(null)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: p.bg, padding: space[4], gap: space[3] }}>
          <Button kind="secondary" label={t('common.close')} onPress={() => setPanel(null)} />
          {panel === 'toc' ? (
            <FlatList
              data={toc}
              keyExtractor={(_, i) => String(i)}
              renderItem={({ item }) => (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    post({ type: 'goto', target: item.href })
                    setPanel(null)
                  }}
                  style={{ paddingVertical: space[2], paddingLeft: item.depth * space[4] }}
                >
                  <Text style={{ color: p.text, fontSize: typeScale.md }}>{item.label}</Text>
                </Pressable>
              )}
            />
          ) : panel === 'voice' ? (
            <FlatList
              data={[null, ...voices]}
              keyExtractor={(v) => v?.identifier ?? ''}
              renderItem={({ item }) => {
                const chosen = (item?.identifier ?? null) === speech.voice
                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: chosen }}
                    onPress={() => {
                      changeSpeech({ voice: item?.identifier ?? null })
                      setPanel(null)
                    }}
                    style={{ paddingVertical: space[3] }}
                  >
                    <Text style={{ color: chosen ? p.accent : p.text, fontSize: typeScale.md, fontWeight: chosen ? '700' : '400' }}>{item ? `${item.name} (${item.language})` : t('readaloud.defaultVoice')}</Text>
                  </Pressable>
                )
              }}
            />
          ) : (
            <View style={{ gap: space[3] }}>
              <Text style={{ color: p.text, fontSize: typeScale.md }}>
                {t('reader.fontSize')}: {look.fontSize}%
              </Text>
              <View style={{ flexDirection: 'row', gap: space[2] }}>
                <Button kind="secondary" label="A−" onPress={() => setLook((l) => ({ ...l, fontSize: Math.max(60, l.fontSize - 10) }))} />
                <Button kind="secondary" label="A+" onPress={() => setLook((l) => ({ ...l, fontSize: Math.min(250, l.fontSize + 10) }))} />
              </View>
              <View style={{ flexDirection: 'row', gap: space[2] }}>
                <Button kind={look.flow === 'paginated' ? 'primary' : 'secondary'} label={t('reader.paged')} onPress={() => setLook((l) => ({ ...l, flow: 'paginated' }))} />
                <Button kind={look.flow === 'scrolled' ? 'primary' : 'secondary'} label={t('reader.scrolled')} onPress={() => setLook((l) => ({ ...l, flow: 'scrolled' }))} />
              </View>
              {format === 'comic' ? (
                <Button kind={look.rtl ? 'primary' : 'secondary'} label={t('reader.rtl')} onPress={() => setLook((l) => ({ ...l, rtl: !l.rtl }))} />
              ) : null}
            </View>
          )}
        </SafeAreaView>
      </Modal>
    </View>
  )
}
