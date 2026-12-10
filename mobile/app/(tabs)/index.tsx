import { RefreshControl, ScrollView } from 'react-native'
import { BookRow } from '../../src/BookRow'
import { savedBooks, useDownloads } from '../../src/downloads'
import { t } from '../../src/i18n'
import { useSession } from '../../src/session'
import { space } from '../../src/theme'
import { Body, Heading, Notice } from '../../src/ui'
import { useAsync } from '../../src/useAsync'

export default function Home() {
  const { client } = useSession()
  useDownloads()
  const { data, error, loading, reload } = useAsync(() => client.continueList(), [client])
  const saved = savedBooks()
  return (
    <ScrollView contentContainerStyle={{ padding: space[4], gap: space[1] }} refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} />}>
      <Notice message={error ? t('common.offline') : null} testID="offline" />
      <Heading>{t('home.continue')}</Heading>
      {data?.works.length ? data.works.map((w) => <BookRow key={w.id} work={w} testID={`continue-${w.id}`} />) : !loading && !error ? <Body muted>{t('home.nothing')}</Body> : null}
      {saved.length ? <Heading>{t('home.saved')}</Heading> : null}
      {saved.map((b) => (
        <BookRow key={b.holdingId} work={b.work} detail={b.format} testID={`saved-${b.workId}`} />
      ))}
    </ScrollView>
  )
}
