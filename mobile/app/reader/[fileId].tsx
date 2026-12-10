import type { Annotation, FileInfo, HoldingInfo, ProgressInfo } from '@biblionox/api-client'
import Ionicons from '@expo/vector-icons/Ionicons'
import { router, useLocalSearchParams } from 'expo-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, FlatList, Modal, Pressable, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'
import { fileForReading, savedWork } from '../../src/downloads'
import { t } from '../../src/i18n'
import { bestPosition, progressSaver } from '../../src/progress'
import { chunk, loadLook, readerLook, saveLook, type LookSettings } from '../../src/reader/look'
import { readerFormat, type FromReader, type TocEntry, type ToReader } from '../../src/reader/protocol'
import { READER_HTML } from '../../src/reader/reader-html.generated'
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
  const [panel, setPanel] = useState<null | 'toc' | 'look'>(null)
  const [selection, setSelection] = useState<string | null>(null)
  const [look, setLook] = useState<LookSettings>(loadLook)
  const [highlights, setHighlights] = useState<Annotation[]>([])
  const saver = useMemo(() => progressSaver(client, holdingId), [client, holdingId])
  const readyRef = useRef(false)
  const sentRef = useRef(false)

  const post = (msg: ToReader) => web.current?.injectJavaScript(`window.reader.receive(${JSON.stringify(msg)});true;`)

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

  const format = found ? readerFormat(found.file.format, found.file.mime) : null

  // Hand the book to the page once both are ready.
  const sendBook = async () => {
    if (!found || !format || !readyRef.current || sentRef.current) return
    sentRef.current = true
    const file = await fileForReading(client, found.file)
    const data = await file.base64()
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
        // A reloaded page needs the book again.
        sentRef.current = false
        setOpened(false)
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
      {selection && format !== 'pdf' && format !== 'comic' ? (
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
