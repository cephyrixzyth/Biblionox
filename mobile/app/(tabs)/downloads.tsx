import { FlatList, View } from 'react-native'
import { BookRow } from '../../src/BookRow'
import { formatBytes, removeHolding, savedBooks, totalBytes, useDownloads } from '../../src/downloads'
import { t } from '../../src/i18n'
import { space } from '../../src/theme'
import { Body, Button } from '../../src/ui'

export default function Downloads() {
  useDownloads()
  const books = savedBooks()
  return (
    <FlatList
      data={books}
      keyExtractor={(b) => b.holdingId}
      contentContainerStyle={{ padding: space[4], gap: space[2] }}
      ListHeaderComponent={books.length ? <Body muted>{t('downloads.size', { size: formatBytes(totalBytes()) })}</Body> : undefined}
      ListEmptyComponent={<Body muted>{t('downloads.empty')}</Body>}
      renderItem={({ item }) => (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[2] }}>
          <View style={{ flex: 1 }}>
            <BookRow work={item.work} detail={`${item.format} · ${formatBytes(item.bytes)}`} testID={`download-${item.workId}`} />
          </View>
          <Button kind="secondary" label={t('downloads.remove')} onPress={() => removeHolding(item.holdingId)} testID={`remove-${item.holdingId}`} />
        </View>
      )}
    />
  )
}
