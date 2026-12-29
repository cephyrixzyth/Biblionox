import { FlatList, Switch, Text, View } from 'react-native'
import { BookRow } from '../../src/BookRow'
import { setDownloadRules, useDownloadRules } from '../../src/downloadRules'
import { formatBytes, removeHolding, savedBooks, totalBytes, useDownloads } from '../../src/downloads'
import { t } from '../../src/i18n'
import { space, typeScale, usePalette } from '../../src/theme'
import { Body, Button, Heading } from '../../src/ui'

/** What the phone does with saved books by itself. */
function Rules() {
  const rules = useDownloadRules()
  const p = usePalette()
  return (
    <View style={{ paddingTop: space[4] }}>
      <Heading>{t('downloads.rules')}</Heading>
      {(['wifiOnly', 'removeFinished', 'saveNext'] as const).map((k) => (
        <View key={k} style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], minHeight: 52 }}>
          <Text style={{ flex: 1, color: p.text, fontSize: typeScale.md }}>{t(`downloads.${k}`)}</Text>
          <Switch testID={`downloads-${k}`} accessibilityLabel={t(`downloads.${k}`)} value={rules[k]} onValueChange={(on) => setDownloadRules({ [k]: on })} trackColor={{ true: p.accent }} />
        </View>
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
            <BookRow work={item.work} detail={`${item.format} · ${formatBytes(item.bytes)}`} testID={`download-${item.workId}`} />
          </View>
          <Button kind="secondary" label={t('downloads.remove')} onPress={() => removeHolding(item.holdingId)} testID={`remove-${item.holdingId}`} />
        </View>
      )}
    />
  )
}
