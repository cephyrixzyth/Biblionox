import { FlatList, View } from 'react-native'
import { BookRow, formatName } from '../../src/BookRow'
import { setDownloadRules, useDownloadRules } from '../../src/downloadRules'
import { formatBytes, removeHolding, savedBooks, totalBytes, useDownloads } from '../../src/downloads'
import { t } from '../../src/i18n'
import { space } from '../../src/theme'
import { Body, Button, Heading, Toggle } from '../../src/ui'

/** What the phone does with saved books by itself. */
function Rules() {
  const rules = useDownloadRules()
  return (
    <View style={{ paddingTop: space[4] }}>
      <Heading>{t('downloads.rules')}</Heading>
      {(['wifiOnly', 'removeFinished', 'saveNext'] as const).map((k) => (
        <Toggle key={k} testID={`downloads-${k}`} label={t(`downloads.${k}`)} value={rules[k]} onChange={(on) => setDownloadRules({ [k]: on })} />
      ))}
    </View>
  )
}

export default function Downloads() {
  useDownloads()
  const books = savedBooks()
  return (
    <FlatList
      data={books}
      keyExtractor={(b) => b.holdingId}
      contentContainerStyle={{ padding: space[4], gap: space[2] }}
      ListFooterComponent={<Rules />}
      ListHeaderComponent={books.length ? <Body muted>{t('downloads.size', { size: formatBytes(totalBytes()) })}</Body> : undefined}
      ListEmptyComponent={<Body muted>{t('downloads.empty')}</Body>}
      renderItem={({ item }) => (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[2] }}>
          <View style={{ flex: 1 }}>
            <BookRow work={item.work} detail={`${formatName(item.format)} · ${formatBytes(item.bytes)}`} testID={`download-${item.workId}`} />
          </View>
          <Button kind="secondary" label={t('downloads.remove')} onPress={() => removeHolding(item.holdingId)} testID={`remove-${item.holdingId}`} />
        </View>
      )}
    />
  )
}
