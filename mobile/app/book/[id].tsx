import { formatTime, type FileInfo, type HoldingInfo, type WorkDetail } from '@biblionox/api-client'
import { router, Stack, useLocalSearchParams } from 'expo-router'
import { useEffect, useState } from 'react'
import { ScrollView, View } from 'react-native'
import { mayDownload } from '../../src/downloadRules'
import { cancelSave, refreshSavedWork, removeHolding, saveHolding, savedBook, savedWork, useDownloads } from '../../src/downloads'
import { t } from '../../src/i18n'
import { audioBook, audioFiles } from '../../src/player/book'
import { playBook } from '../../src/player/controller'
import { ListenLater } from '../../src/player/panels'
import { bestPosition } from '../../src/progress'
import { readerFormat } from '../../src/reader/protocol'
import { useSession } from '../../src/session'
import { SimilarBooks } from '../../src/SimilarBooks'
import { BookSocial } from '../../src/social'
import { space } from '../../src/theme'
import { Body, Button, Cover, Heading, Loading, Notice, ProgressBar, Title } from '../../src/ui'
import { useAsync } from '../../src/useAsync'

function readableFile(h: HoldingInfo): FileInfo | null {
  return (h.files ?? []).find((f) => readerFormat(f.format, f.mime)) ?? null
}

function SaveButton({ work, holding, format }: { work: WorkDetail; holding: HoldingInfo; format: string }) {
  const { client, user } = useSession()
  const { active, failed } = useDownloads()
  const [waiting, setWaiting] = useState(false)
  const busy = active.find((a) => a.holdingId === holding.id)
  if (busy) return <Button kind="secondary" label={t('book.downloading', { percent: Math.round(busy.fraction * 100) })} onPress={() => cancelSave(holding.id)} testID={`saving-${holding.id}`} />
  if (savedBook(holding.id)) return <Button kind="secondary" label={t('book.removeDownload')} onPress={() => removeHolding(holding.id)} testID={`unsave-${holding.id}`} />
  // An admin can turn off downloads for an account; books still stream and open.
  if (user?.canDownload === false) return null
  const save = async () => {
    setWaiting(false)
    if (!(await mayDownload())) return setWaiting(true)
    await saveHolding(client, work, holding, format).catch(() => undefined)
  }
  return (
    <>
      <Button kind="secondary" label={t('book.download')} onPress={() => void save()} testID={`save-${holding.id}`} />
      {waiting ? <Notice message={t('downloads.needsWifi')} /> : null}
      {failed[holding.id] ? <Notice kind="error" message={t('book.downloadFailed', { message: failed[holding.id] })} testID={`save-failed-${holding.id}`} /> : null}
    </>
  )
}

export default function Book() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { client } = useSession()
  useDownloads()
  const { data: fresh, error, loading } = useAsync(() => client.work(id), [client, id])
  const work = fresh ?? savedWork(id)
  useEffect(() => {
    if (fresh) refreshSavedWork(fresh)
  }, [fresh])

  if (!work) return loading ? <Loading /> : <Notice kind="error" message={error} />
  const by = work.contributors.map((c) => c.name).join(', ')
  const holdings = work.editions.flatMap((e) => e.holdings.map((h) => ({ edition: e, holding: h })))

  return (
    <ScrollView contentContainerStyle={{ padding: space[4], gap: space[3] }}>
      <Stack.Screen options={{ title: work.title }} />
      <View style={{ flexDirection: 'row', gap: space[4] }}>
        <Cover title={work.title} size={84} />
        <View style={{ flex: 1, gap: space[1] }}>
          <Title>{work.title}</Title>
          {work.subtitle ? <Body muted>{work.subtitle}</Body> : null}
          {by ? <Body muted>{t('book.by', { names: by })}</Body> : null}
          {work.series.map((s) => (
            <Body key={s.id} muted>
              {s.position ? t('book.series', { name: s.name, position: s.position }) : s.name}
            </Body>
          ))}
        </View>
      </View>
      <Notice message={error && !fresh ? t('common.offline') : null} />

      {holdings.map(({ edition, holding }) => {
        const progress = work.progress?.[holding.id]
        if (holding.kind === 'physical') {
          const place = [holding.room, holding.shelf].filter(Boolean).join(', ')
          return place ? <Body key={holding.id}>{t('book.shelf', { place })}</Body> : null
        }
        if (edition.format === 'audiobook' && audioFiles(holding).length) {
          const book = audioBook(work, holding)
          const pos = bestPosition(holding.id, progress)
          const resume = pos.positionSec && pos.positionSec > 5 && !progress?.finished
          return (
            <View key={holding.id} style={{ gap: space[2] }}>
              <Heading>{t('book.duration', { time: formatTime(book.timeline.duration) })}</Heading>
              {pos.fraction > 0 ? <ProgressBar value={pos.fraction} /> : null}
              <Button
                testID={`listen-${holding.id}`}
                label={resume ? t('book.resume', { time: formatTime(pos.positionSec ?? 0) }) : t('book.listen')}
                onPress={() => {
                  void playBook(client, book, resume ? (pos.positionSec ?? 0) : 0)
                  router.push('/player')
                }}
              />
              <SaveButton work={work} holding={holding} format="audiobook" />
              <ListenLater workId={work.id} holdingId={holding.id} />
            </View>
          )
        }
        const file = readableFile(holding)
        if (!file) return null
        return (
          <View key={holding.id} style={{ gap: space[2] }}>
            {progress ? <Body muted>{progress.finished ? t('book.finished') : t('book.progress', { percent: Math.round(progress.fraction * 100) })}</Body> : null}
            <Button
              testID={`read-${holding.id}`}
              label={holdings.length > 1 ? t('book.readFormat', { format: file.format.toUpperCase() }) : t('book.read')}
              onPress={() => router.push({ pathname: '/reader/[fileId]', params: { fileId: file.id, holdingId: holding.id, workId: work.id } })}
            />
            <SaveButton work={work} holding={holding} format={edition.format} />
          </View>
        )
      })}
      {holdings.some(({ holding }) => readableFile(holding)) ? <Button testID="open-marks" kind="secondary" label={t('marks.title')} onPress={() => router.push({ pathname: '/marks/[workId]', params: { workId: work.id } })} /> : null}
      <BookSocial workId={work.id} />
      {holdings.every(({ holding }) => holding.kind === 'physical') ? <Body muted>{t('book.noFiles')}</Body> : null}
      {work.description ? <Body>{work.description.replace(/<[^>]+>/g, '')}</Body> : null}
      <SimilarBooks workId={work.id} />
    </ScrollView>
  )
}
