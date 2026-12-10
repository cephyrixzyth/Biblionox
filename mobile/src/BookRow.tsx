import type { WorkSummary } from '@biblionox/api-client'
import { router } from 'expo-router'
import { Pressable, Text, View } from 'react-native'
import { t } from './i18n'
import { space, typeScale, usePalette } from './theme'
import { Cover, ProgressBar } from './ui'

/** Highest progress across a work's copies, 0..1. */
export function workFraction(w: Pick<WorkSummary, 'progress'>): number {
  return Math.max(0, ...Object.values(w.progress ?? {}).map((p) => (p.finished ? 1 : p.fraction)))
}

export function BookRow({ work, detail, testID }: { work: Pick<WorkSummary, 'id' | 'title' | 'contributors' | 'progress' | 'formats'>; detail?: string; testID?: string }) {
  const p = usePalette()
  const fraction = workFraction(work)
  const by = work.contributors.slice(0, 2).map((c) => c.name).join(', ')
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={[work.title, by, fraction ? t('book.progress', { percent: Math.round(fraction * 100) }) : ''].filter(Boolean).join(', ')}
      onPress={() => router.push({ pathname: '/book/[id]', params: { id: work.id } })}
      style={({ pressed }) => ({ flexDirection: 'row', gap: space[3], paddingVertical: space[2], opacity: pressed ? 0.7 : 1 })}
    >
      <Cover title={work.title} size={48} />
      <View style={{ flex: 1, gap: 2, justifyContent: 'center' }}>
        <Text numberOfLines={2} style={{ color: p.text, fontSize: typeScale.md, fontWeight: '600' }}>
          {work.title}
        </Text>
        {by ? (
          <Text numberOfLines={1} style={{ color: p.muted, fontSize: typeScale.sm }}>
            {by}
          </Text>
        ) : null}
        <Text style={{ color: p.muted, fontSize: typeScale.xs }}>{detail ?? work.formats.join(' · ')}</Text>
        {fraction > 0 && fraction < 1 ? <ProgressBar value={fraction} /> : null}
      </View>
    </Pressable>
  )
}
