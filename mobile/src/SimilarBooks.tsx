import { View } from 'react-native'
import { BookRow } from './BookRow'
import { t } from './i18n'
import { useSession } from './session'
import { space } from './theme'
import { Heading } from './ui'
import { useAsync } from './useAsync'

/** A few books like the one on the page. Shows nothing when there are none, or without the server. */
export function SimilarBooks({ workId }: { workId: string }) {
  const { client } = useSession()
  const { data } = useAsync(() => client.similarWorks(workId), [client, workId])
  if (!data?.works.length) return null
  return (
    <View testID="similar-books" style={{ gap: space[1] }}>
      <Heading>{t('book.similar')}</Heading>
      {data.works.slice(0, 6).map((w) => (
        <BookRow key={w.id} work={w} testID={`similar-${w.id}`} detail={w.shares.author ? t('book.similar.author', { name: w.shares.author }) : t('book.similar.tags', { tags: w.shares.tags.join(', ') })} />
      ))}
    </View>
  )
}
