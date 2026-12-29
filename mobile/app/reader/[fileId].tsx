import type { Annotation, FileInfo, GuidePlace, HoldingInfo, ProgressInfo, PronunciationRule } from '@biblionox/api-client'
import Ionicons from '@expo/vector-icons/Ionicons'
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake'
import { router, useLocalSearchParams } from 'expo-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, AppState, FlatList, Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'
import { bookDone, tidyDownloads } from '../../src/downloadRules'
import { fileForReading, savedWork, within } from '../../src/downloads'
import { t } from '../../src/i18n'
import { keptMarks, listMarks, patchMark, putMark, removeMark } from '../../src/marks'
import { MarksList } from '../../src/MarksList'
import { playerState, togglePlay } from '../../src/player/controller'
import { bestPosition, progressSaver } from '../../src/progress'
import { GuidePanel } from '../../src/reader/GuidePanel'
import { TapSettings } from '../../src/reader/TapSettings'
import { buzz } from '../../src/buzz'
import { chunk, loadLook, readerLook, saveLook, type LookSettings } from '../../src/reader/look'
import { CHINESE, inkKey, MARK_COLORS, MARKER_WIDTHS, pageFromLocator, PAGE_FONTS, PEN_WIDTHS, readerFormat, type FromReader, type PhoneMarkTool, type TocEntry, type ToReader } from '../../src/reader/protocol'
import { CHINESE_JS } from '../../src/reader/chinese.generated'
import { READER_HTML } from '../../src/reader/reader-html.generated'
import { loadSpeech, phoneSpeaker, RATES, saveSpeech, voicesFor, type SpeechSettings } from '../../src/reader/speech'
import { useSession } from '../../src/session'
import { space, typeScale, usePalette } from '../../src/theme'
import { Button, Notice } from '../../src/ui'

/** The places of the highlights a reflowable book draws itself. */
const highlightLocators = (list: Annotation[]) => list.filter((a) => (a.kind === 'highlight' || a.kind === 'note') && a.locator?.startsWith('epubcfi(')).map((a) => a.locator)

// The library's default type parameter collapses its props to `never`; name it explicitly.
const ReaderView = WebView<object>

export default function Reader() {
  // at: a mark's place to open the book at, when it was picked from the book's list of marks.
  const { fileId, holdingId, workId, at } = useLocalSearchParams<{ fileId: string; holdingId: string; workId: string; at?: string }>()
  const { client } = useSession()
  const p = usePalette()
  const web = useRef<WebView<object>>(null)
  const [marksReady, setMarksReady] = useState(false)
  const [found, setFound] = useState<{ file: FileInfo; holding: HoldingInfo; progress?: ProgressInfo } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [opened, setOpened] = useState(false)
  const [chrome, setChrome] = useState(true)
  const [where, setWhere] = useState<Extract<FromReader, { type: 'relocate' }> | null>(null)
  const [toc, setToc] = useState<TocEntry[]>([])
  const [panel, setPanel] = useState<null | 'toc' | 'look' | 'voice' | 'guide' | 'marks'>(null)
  // Whether the server's owner set up recaps.
  const [hasGuide, setHasGuide] = useState(false)
  const [selection, setSelection] = useState<string | null>(null)
  const [look, setLook] = useState<LookSettings>(loadLook)
  // Every mark on this copy: highlights, notes, bookmarks, and for a PDF the drawing on each page.
  const [marks, setMarks] = useState<Annotation[]>([])
  const marksRef = useRef(marks)
  marksRef.current = marks
  const [markup, setMarkup] = useState(false)
  const [tool, setTool] = useState<PhoneMarkTool>('none')
  const [colors, setColors] = useState<Record<'pen' | 'marker', string>>({ pen: MARK_COLORS[5], marker: MARK_COLORS[0] })
  const [sizeIx, setSizeIx] = useState(1)
  const [fingerDraws, setFingerDraws] = useState(true)
  const [inkState, setInkState] = useState({ canUndo: false, canRedo: false })
  const [noting, setNoting] = useState<null | { id: string } | { page: number; size: [number, number]; at: [number, number] }>(null)
  const [noteText, setNoteText] = useState('')
  /** Pages whose drawing has changed since it was last sent. */
  const inkDirty = useRef(new Set<number>())
  const inkTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const inkSaving = useRef<Promise<unknown>>(Promise.resolve())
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
  /** Gives the page the words for switching Chinese characters, once, if they are wanted. */
  const hasChinese = useRef(false)
  const giveChinese = (wanted: LookSettings['chinese']) => {
    if (wanted === 'book' || hasChinese.current) return
    hasChinese.current = true
    web.current?.injectJavaScript(`${CHINESE_JS};true;`)
  }

  const rules = useRef<PronunciationRule[]>([])
  const speaker = useMemo(() => phoneSpeaker(() => speechRef.current, (id, error) => post({ type: 'said', id, error }), () => rules.current), [])
  // How this person wants names said; offline, words are read as written.
  useEffect(() => {
    client.pronunciations(workId).then(
      (r) => (rules.current = r.apply),
      () => undefined
    )
  }, [client, workId])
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

  // Closed at its last page, a saved book is finished with.
  const atEnd = useRef(false)
  useEffect(
    () => () => {
      if (!atEnd.current) return
      bookDone(holdingId)
      void tidyDownloads(client, playerState().book?.holdingId).catch(() => undefined)
    },
    [client, holdingId]
  )

  // Find the file: from the server, or from the copy saved on this device.
  useEffect(() => {
    let live = true
    ;(async () => {
      // A book saved on this device opens from there when the server is slow to answer.
      const saved = savedWork(workId)
      const isSaved = !!saved?.editions.some((e) => e.holdings.some((h) => h.id === holdingId && h.files?.some((f) => f.id === fileId)))
      const soon = <T,>(answer: Promise<T>) => (isSaved ? within(4000, answer) : answer)
      const work = await soon(client.work(workId)).catch(() => saved)
      if (!work) throw new Error(t('common.offline'))
      const holding = work.editions.flatMap((e) => e.holdings).find((h) => h.id === holdingId)
      const file = holding?.files?.find((f) => f.id === fileId)
      if (!holding || !file) throw new Error('File not found')
      if (live) setFound({ file, holding, progress: work.progress?.[holdingId] })
      // Offline this is the last list the server gave, plus what is waiting to be sent.
      const list = await soon(listMarks(client, workId)).catch(() => keptMarks(workId))
      if (live) {
        setMarks(list.filter((a) => !a.holdingId || a.holdingId === holdingId))
        setMarksReady(true)
      }
    })().catch((e: Error) => live && setError(e.message))
    return () => {
      live = false
      void saver.flush()
    }
  }, [client, workId, holdingId, fileId, saver])

  const drawingOn = (page: number) => marksRef.current.find((a) => a.kind === 'drawing' && a.holdingId === holdingId && pageFromLocator(a.locator) === page)

  /** Sends the drawing on each changed page: the whole page under one key, or its removal if it was wiped clean. */
  const flushInk = () => {
    clearTimeout(inkTimer.current)
    for (const page of inkDirty.current) {
      inkSaving.current = inkSaving.current
        .then(async () => {
          const mine = drawingOn(page)
          if (!mine) return
          if (mine.data?.strokes?.length) {
            const saved = await putMark(client, { workId, holdingId, locator: mine.locator, kind: 'drawing', externalKey: inkKey(holdingId, page), data: mine.data })
            // Lines drawn while this was on its way stay; only the id is taken from the answer.
            setMarks((list) => list.map((a) => (a.id === mine.id ? { ...a, id: saved.id } : a)))
          } else {
            await removeMark(client, mine)
            setMarks((list) => list.filter((a) => a.id !== mine.id || (a.data?.strokes?.length ?? 0) > 0))
          }
        })
        .catch(() => undefined)
    }
    inkDirty.current.clear()
  }
  const flushInkRef = useRef(flushInk)
  flushInkRef.current = flushInk
  useEffect(() => () => flushInkRef.current(), [])

  // Putting the app away saves the place and the drawing at once: the phone may close the app before the next timed save.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') return
      void saver.flush()
      flushInkRef.current()
    })
    return () => sub.remove()
  }, [saver])

  const format = found ? readerFormat(found.file.format, found.file.mime) : null

  // Hand the book to the page once both are ready.
  const sendBook = async () => {
    if (!found || !format || !marksReady || !readyRef.current || sentRef.current) return
    sentRef.current = true
    const load = loadRef.current
    const file = await fileForReading(client, found.file)
    const data = await file.base64()
    // The page reloaded meanwhile and asked again: that newer send carries the book.
    if (load !== loadRef.current) return
    for (const piece of chunk(data)) post({ type: 'chunk', data: piece })
    const start = bestPosition(holdingId, found.progress)
    if (reflowable) giveChinese(look.chinese)
    post({
      type: 'open',
      format,
      name: found.file.name,
      locator: at || start.locator,
      fraction: start.fraction,
      look: readerLook(look, p),
      highlights: highlightLocators(marksRef.current),
      marks: format === 'pdf' ? marksRef.current : undefined
    })
  }

  useEffect(() => {
    sendBook().catch((e: Error) => setError(e.message))
    // Only when the file and its marks are known; the page asks again on reload.
  }, [found, marksReady])

  useEffect(() => {
    if (opened) {
      if (reflowable) giveChinese(look.chinese)
      post({ type: 'look', look: readerLook(look, p) })
    }
    saveLook(look)
  }, [look, p, opened])

  // What the page shows of the marks, as a string: the page is told only when that changes, not on every pen line.
  const pageMarks = useMemo(() => JSON.stringify(marks.filter((a) => a.kind !== 'drawing')), [marks])
  useEffect(() => {
    if (!opened) return
    if (format === 'pdf') post({ type: 'marks', marks: JSON.parse(pageMarks) as Annotation[] })
    else post({ type: 'highlights', locators: highlightLocators(JSON.parse(pageMarks) as Annotation[]) })
  }, [pageMarks, opened, format])

  const inkTool = tool === 'marker' ? 'marker' : 'pen'
  const width = (tool === 'marker' ? MARKER_WIDTHS : PEN_WIDTHS)[sizeIx]
  useEffect(() => {
    if (opened && format === 'pdf') post({ type: 'markTool', tool, color: colors[inkTool], width, fingerDraws })
  }, [opened, format, tool, colors, inkTool, width, fingerDraws])

  const noted = noting && 'id' in noting ? (marks.find((a) => a.id === noting.id) ?? null) : null
  const closeNote = () => {
    setNoting(null)
    setNoteText('')
  }
  const saveNote = () => {
    const note = noteText.trim()
    if (noted) {
      setMarks((list) => list.map((a) => (a.id === noted.id ? { ...a, note } : a)))
      void patchMark(client, noted, { note }).catch(() => undefined)
    } else if (noting && 'at' in noting && note) {
      void putMark(client, { workId, holdingId, locator: `page:${noting.page}`, kind: 'note', note, data: { size: noting.size, at: noting.at } })
        .then((a) => setMarks((list) => [...list, a]))
        .catch((e: Error) => setError(e.message))
    }
    closeNote()
  }
  const deleteNoted = () => {
    if (noted) {
      setMarks((list) => list.filter((a) => a.id !== noted.id))
      void removeMark(client, noted).catch(() => undefined)
    }
    closeNote()
  }

  const onMessage = (e: WebViewMessageEvent) => {
    const msg = JSON.parse(e.nativeEvent.data) as FromReader
    switch (msg.type) {
      case 'ready':
        readyRef.current = true
        hasChinese.current = false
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
        // A page turned by hand; scrolling and reading aloud move the place all the time.
        if (where && where.locator !== msg.locator && look.flow === 'paginated' && !reading) buzz()
        setWhere(msg)
        saver.update({ fraction: msg.fraction, locator: msg.locator, finished: msg.fraction >= 0.999 })
        atEnd.current = msg.fraction >= 0.999
        break
      case 'selection':
        setSelection(msg.text)
        break
      case 'highlighted':
        setSelection(null)
        // Kept on the phone and sent later if the server can't be reached now.
        void putMark(client, { workId, holdingId, locator: msg.locator, kind: 'highlight', text: msg.text, data: msg.data, color: msg.data ? MARK_COLORS[0] : undefined })
          .then((a) => setMarks((list) => [...list, a]))
          .catch((e: Error) => setError(e.message))
        break
      case 'ink': {
        setInkState({ canUndo: msg.canUndo, canRedo: msg.canRedo })
        if (!msg.changed) break
        const now = new Date().toISOString()
        setMarks((list) => {
          const mine = list.find((a) => a.kind === 'drawing' && a.holdingId === holdingId && pageFromLocator(a.locator) === msg.page)
          const kept: Annotation = mine ?? { id: `local:${inkKey(holdingId, msg.page)}`, workId, holdingId, locator: `page:${msg.page}`, kind: 'drawing', text: null, note: null, color: null, createdAt: now, updatedAt: now }
          // Any other drawing shown on this page is folded into this one.
          return [...list.filter((a) => !(a.kind === 'drawing' && pageFromLocator(a.locator) === msg.page)), { ...kept, data: { size: msg.size, strokes: msg.strokes }, updatedAt: now }]
        })
        inkDirty.current.add(msg.page)
        clearTimeout(inkTimer.current)
        inkTimer.current = setTimeout(() => flushInkRef.current(), 700)
        break
      }
      case 'markPoint':
        setNoteText('')
        setNoting({ page: msg.page, size: msg.size, at: msg.at })
        break
      case 'markTap':
        setNoteText(marksRef.current.find((a) => a.id === msg.id)?.note ?? '')
        setNoting({ id: msg.id })
        break
      case 'stylus':
        // The first touch of a stylus hands drawing over to it; the hand button hands it back.
        setFingerDraws(false)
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
        if (!markup) setChrome((c) => !c)
        break
      case 'error':
        setError(msg.message)
        break
    }
  }

  const reflowable = format !== null && format !== 'pdf' && format !== 'comic'
  const guidePlace = (): GuidePlace => {
    if (where?.section) return { ...where.section, fraction: where.fraction }
    // The pages before the open one are behind the reader; the open page is not.
    if (format === 'pdf' && where?.page) return { page: where.page, fraction: where.pages ? (where.page - 1) / where.pages : 0 }
    return { fraction: where?.fraction ?? 0 }
  }
  const removeFromList = (a: Annotation) => {
    setMarks((list) => list.filter((x) => x.id !== a.id))
    void removeMark(client, a).catch(() => undefined)
  }
  const editFromList = (a: Annotation) => {
    setPanel(null)
    setNoteText(a.note ?? '')
    // An iPhone won't show the note sheet while the list is still sliding away.
    setTimeout(() => setNoting({ id: a.id }), 400)
  }

  const bookmark = () => {
    if (!where) return
    void putMark(client, { workId, holdingId, locator: where.locator, kind: 'bookmark', text: where.label })
      .then((a) => setMarks((list) => [...list, a]))
      .catch(() => undefined)
  }

  const icon = (name: keyof typeof Ionicons.glyphMap, label: string, onPress: () => void, testID?: string, state?: { selected?: boolean; disabled?: boolean }) => (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={state}
      disabled={state?.disabled}
      hitSlop={10}
      onPress={onPress}
      style={{ padding: 4, borderRadius: 8, backgroundColor: state?.selected ? p.accent : 'transparent', opacity: state?.disabled ? 0.4 : 1 }}
    >
      <Ionicons name={name} size={24} color={state?.selected ? p.accentText : p.accent} />
    </Pressable>
  )
  const toolIcon = (name: keyof typeof Ionicons.glyphMap, label: string, which: PhoneMarkTool) => icon(name, label, () => setTool(tool === which ? 'none' : which), `mark-${which}`, { selected: tool === which })
  const startMarkup = () => {
    setMarkup(true)
    setChrome(false)
    setTool('pen')
  }
  const endMarkup = () => {
    setMarkup(false)
    setTool('none')
    flushInk()
  }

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
              {format === 'pdf' ? icon('create-outline', t('reader.markup'), startMarkup, 'reader-markup') : null}
              {icon('text', t('reader.settings'), () => setPanel('look'), 'reader-look')}
              {icon('bookmark-outline', t('reader.bookmark'), bookmark, 'reader-bookmark')}
            </View>
          </SafeAreaView>
          <SafeAreaView edges={['bottom']} style={{ position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: p.surface + 'f0' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: space[3] }}>
              {icon('chevron-back-circle-outline', 'Previous page', () => post({ type: 'turn', dir: 'prev' }), 'reader-prev')}
              {icon('albums-outline', t('reader.marks'), () => setPanel('marks'), 'reader-marks')}
              <Text testID="reader-where" style={{ color: p.muted, fontSize: typeScale.sm }}>
                {where?.page && where.pages ? t('reader.page', { page: where.page, total: where.pages }) : where ? `${Math.round(where.fraction * 100)}%` : ''}
              </Text>
              {hasGuide && (reflowable || format === 'pdf') ? icon('sparkles-outline', t('guide.title'), () => setPanel('guide'), 'reader-guide') : null}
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
      {markup && opened ? (
        <SafeAreaView edges={['bottom']} testID="markup-bar" style={{ position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: p.surface, paddingHorizontal: space[3], paddingTop: space[2], gap: space[2] }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            {toolIcon('pencil', t('reader.pen'), 'pen')}
            {toolIcon('brush', t('reader.marker'), 'marker')}
            {toolIcon('backspace-outline', t('reader.eraser'), 'eraser')}
            {toolIcon('chatbox-ellipses-outline', t('reader.pinNote'), 'note')}
            {icon('arrow-undo', t('reader.undo'), () => post({ type: 'markStep', dir: 'undo' }), 'mark-undo', { disabled: !inkState.canUndo })}
            {icon('arrow-redo', t('reader.redo'), () => post({ type: 'markStep', dir: 'redo' }), 'mark-redo', { disabled: !inkState.canRedo })}
            {icon('hand-left-outline', t('reader.fingerDraws'), () => setFingerDraws(!fingerDraws), 'mark-finger', { selected: fingerDraws })}
            {icon('checkmark', t('reader.done'), endMarkup, 'mark-done')}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingBottom: space[2] }}>
            {icon('chevron-back-circle-outline', t('reader.prevPage'), () => post({ type: 'turn', dir: 'prev' }), 'mark-prev')}
            {MARK_COLORS.map((c, i) => (
              <Pressable
                key={c}
                testID={`mark-color-${i}`}
                accessibilityRole="button"
                accessibilityLabel={t(`reader.color.${i}` as Parameters<typeof t>[0])}
                accessibilityState={{ selected: colors[inkTool] === c }}
                hitSlop={6}
                onPress={() => setColors({ ...colors, [inkTool]: c })}
                style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: c, borderWidth: colors[inkTool] === c ? 3 : 1, borderColor: colors[inkTool] === c ? p.text : p.muted }}
              />
            ))}
            <Pressable testID="mark-size" accessibilityRole="button" accessibilityLabel={t('reader.lineSize')} hitSlop={10} onPress={() => setSizeIx((sizeIx + 1) % 3)} style={{ width: 32, height: 26, alignItems: 'center', justifyContent: 'center' }}>
              <View style={{ width: 24, height: [2, 5, 9][sizeIx], borderRadius: 5, backgroundColor: p.accent }} />
            </Pressable>
            <Text style={{ color: p.muted, fontSize: typeScale.sm }}>{where?.page && where.pages ? `${where.page} / ${where.pages}` : ''}</Text>
            {icon('chevron-forward-circle-outline', t('reader.nextPage'), () => post({ type: 'turn', dir: 'next' }), 'mark-next')}
          </View>
        </SafeAreaView>
      ) : null}
      <Modal visible={noting !== null} transparent animationType="fade" onRequestClose={closeNote}>
        <View style={{ flex: 1, justifyContent: 'center', padding: space[5], backgroundColor: '#0008' }}>
          <View style={{ backgroundColor: p.surface, borderRadius: 12, padding: space[4], gap: space[3] }}>
            {noted?.text ? (
              <Text numberOfLines={4} style={{ color: p.muted, fontSize: typeScale.sm }}>
                {noted.text}
              </Text>
            ) : null}
            <TextInput
              testID="note-text"
              accessibilityLabel={t('reader.note')}
              placeholder={t('reader.note')}
              placeholderTextColor={p.muted}
              value={noteText}
              onChangeText={setNoteText}
              multiline
              autoFocus
              style={{ minHeight: 90, color: p.text, fontSize: typeScale.md, borderWidth: 1, borderColor: p.muted, borderRadius: 8, padding: space[2], textAlignVertical: 'top' }}
            />
            <View style={{ flexDirection: 'row', gap: space[2] }}>
              <Button testID="note-save" label={t('common.save')} onPress={saveNote} />
              {noted ? <Button testID="note-delete" kind="secondary" label={t('common.delete')} onPress={deleteNoted} /> : null}
              <Button kind="secondary" label={t('common.close')} onPress={closeNote} />
            </View>
          </View>
        </View>
      </Modal>
      {selection && !aloud && !markup && format !== 'comic' ? (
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
          ) : panel === 'guide' ? (
            <GuidePanel source={{ fileId, place: guidePlace() }} />
          ) : panel === 'marks' ? (
            <ScrollView contentContainerStyle={{ gap: space[3], paddingBottom: space[6] }}>
              <MarksList
                marks={marks}
                onOpen={(a) => {
                  post({ type: 'goto', target: a.locator })
                  setPanel(null)
                }}
                onEdit={editFromList}
                onRemove={removeFromList}
                // A drawing is rubbed out on its page, with the eraser.
                canRemove={(a) => a.kind !== 'drawing'}
              />
            </ScrollView>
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
            <ScrollView contentContainerStyle={{ gap: space[3], paddingBottom: space[6] }}>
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
              {reflowable ? (
                <>
                  <Text style={{ color: p.text, fontSize: typeScale.md }}>{t('reader.font')}</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space[2] }}>
                    {PAGE_FONTS.map((f) => (
                      <Button key={f} kind={look.font === f ? 'primary' : 'secondary'} label={t(`reader.font.${f}`)} onPress={() => setLook((l) => ({ ...l, font: f }))} />
                    ))}
                  </View>
                  <Text style={{ color: p.text, fontSize: typeScale.md }}>{t('reader.chinese')}</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space[2] }}>
                    {CHINESE.map((c) => (
                      <Button key={c} kind={look.chinese === c ? 'primary' : 'secondary'} label={t(`reader.chinese.${c}`)} onPress={() => setLook((l) => ({ ...l, chinese: c }))} />
                    ))}
                  </View>
                </>
              ) : null}
              {format === 'comic' ? (
                <>
                  <Button kind={look.rtl ? 'primary' : 'secondary'} label={t('reader.rtl')} onPress={() => setLook((l) => ({ ...l, rtl: !l.rtl }))} />
                  <Button kind={look.panels ? 'primary' : 'secondary'} label={t('reader.panels')} onPress={() => setLook((l) => ({ ...l, panels: !l.panels }))} />
                </>
              ) : null}
              <TapSettings taps={look.taps} onChange={(taps) => setLook((l) => ({ ...l, taps }))} />
            </ScrollView>
          )}
        </SafeAreaView>
      </Modal>
    </View>
  )
}
