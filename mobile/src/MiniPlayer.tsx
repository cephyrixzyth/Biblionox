import { formatTime } from '@biblionox/api-client'
import Ionicons from '@expo/vector-icons/Ionicons'
import { router } from 'expo-router'
import { Pressable, Text, View } from 'react-native'
import { t } from './i18n'
import { togglePlay, usePlayer } from './player/controller'
import { space, typeScale, usePalette } from './theme'
import { ProgressBar } from './ui'

/** The bar above the tabs while a book is loaded; opens the full player. */
export function MiniPlayer() {
  const { book, position, playing } = usePlayer()
  const p = usePalette()
  if (!book) return null
  const total = book.timeline.duration
  return (
    <View style={{ backgroundColor: p.surface, borderTopWidth: 1, borderTopColor: p.muted + '30' }}>
      <ProgressBar value={total ? position / total : 0} />
      <View style={{ flexDirection: 'row', alignItems: 'center', padding: space[2], gap: space[3] }}>
        <Pressable testID="mini-player" accessibilityRole="button" style={{ flex: 1 }} onPress={() => router.push('/player')}>
          <Text numberOfLines={1} style={{ color: p.text, fontWeight: '600', fontSize: typeScale.sm }}>
            {book.title}
          </Text>
          <Text style={{ color: p.muted, fontSize: typeScale.xs }}>
            {formatTime(position)} / {formatTime(total)}
          </Text>
        </Pressable>
        <Pressable testID="mini-toggle" accessibilityRole="button" accessibilityLabel={playing ? t('player.pause') : t('player.play')} hitSlop={12} onPress={() => void togglePlay()}>
          <Ionicons name={playing ? 'pause' : 'play'} size={28} color={p.accent} />
        </Pressable>
      </View>
    </View>
  )
}
