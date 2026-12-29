import { RefreshControl, ScrollView } from 'react-native'
import { BookRow, CoverStrip, formatName } from '../../src/BookRow'
import { savedBooks, useDownloads } from '../../src/downloads'
import { t, type StringKey } from '../../src/i18n'
import { useSession } from '../../src/session'
import { space } from '../../src/theme'
import { Body, Button, Heading, Notice } from '../../src/ui'
import { useAsync } from '../../src/useAsync'
import { syncContinueWidget } from '../../src/widgets/sync'
import { router } from 'expo-router'
import { Fragment, useEffect } from 'react'

function rowTitle(id: string, about?: string | null): string {
  if (id.startsWith('shelf:')) return about ?? ''
  if (id === 'because') return about ? t('home.row.because', { title: about }) : t('home.row.becauseAny')
  return t(`home.row.${id}` as StringKey)
}

/** The same rows as Home on the web, in the order picked there. Shops and libraries are left to the web app. */
export default function Home() {
  const { client } = useSession()
  useDownloads()
  const { data, error, loading, reload } = useAsync(async () => {
    // An older server has no rows to give; Continue is enough then.
    const [list, home] = await Promise.all([client.continueList(), client.home().catch(() => null)])
    return { works: list.works, home }
  }, [client])
  const rows = new Map(data?.home?.rows.map((r) => [r.id as string, r]))
  const hidden = new Set(data?.home?.layout.hidden)
  // Continue is always here, since it is what a phone is opened for; it is first unless it was moved.
  const order = data?.home?.layout.order ?? []
  const shown = [...(order.includes('continue') && !hidden.has('continue') ? [] : ['continue']), ...order.filter((id) => !hidden.has(id))]
  const saved = savedBooks()
  // The home screen widget shows the same list.
  useEffect(() => {
    if (data) syncContinueWidget(data.works)
  }, [data])
  return (
    <ScrollView contentContainerStyle={{ padding: space[4], gap: space[1] }} refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} />}>
      <Notice message={error ? t('common.offline') : null} testID="offline" />
      <Button testID="open-search" kind="secondary" label={t('search.open')} onPress={() => router.push('/search')} />
      {shown.map((id) => {
        if (id === 'continue')
          return (
            <Fragment key={id}>
              <Heading>{t('home.continue')}</Heading>
              {data?.works.length ? data.works.map((w) => <BookRow key={w.id} work={w} testID={`continue-${w.id}`} />) : !loading && !error ? <Body muted>{t('home.nothing')}</Body> : null}
            </Fragment>
          )
        // On the web this is a chooser over the books Continue already lists here.
        if (id === 'time-to-read') return null
        const row = rows.get(id)
        if (!row?.works.length) return null
        return (
          <Fragment key={id}>
            <Heading>{rowTitle(id, row.about)}</Heading>
            <CoverStrip works={row.works} testID={`row-${id}`} />
          </Fragment>
        )
      })}
      {saved.length ? <Heading>{t('home.saved')}</Heading> : null}
      {saved.map((b) => (
        <BookRow key={b.holdingId} work={b.work} detail={formatName(b.format)} testID={`saved-${b.workId}`} />
      ))}
    </ScrollView>
  )
}
