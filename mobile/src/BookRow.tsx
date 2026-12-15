import type { WorkSummary } from '@biblionox/api-client'
import { router } from 'expo-router'
import { useState } from 'react'
import { Image, Pressable, Text, View } from 'react-native'
import { t } from './i18n'
import { useSession } from './session'
import { radius, space, typeScale, usePalette } from './theme'
import { Cover, ProgressBar } from './ui'

/** The book's cover from the server, or a coloured stand-in when it has none. */
export function BookCover({ work, size = 48 }: { work: Pick<WorkSummary, 'id' | 'title' | 'coverUrl'>; size?: number }) {
  const { client } = useSession()
  const [broken, setBroken] = useState(false)
  const base = work.coverUrl ?? `/api/v2/works/${encodeURIComponent(work.id)}/cover`
  if (broken) return <Cover title={work.title} size={size} />
  return (
    <Image
      accessible={false}
      source={{ uri: client.fileUrl({ url: `${base}${base.includes('?') ? '&' : '?'}w=240` }) }}
      onError={() => setBroken(true)}
      style={{ width: size, height: size * 1.4, borderRadius: radius.sm }}
    />
  )
}

/** Highest progress across a work's copies, 0..1. */
export function workFraction(w: Pick<WorkSummary, 'progress'>): number {
  return Math.max(0, ...Object.values(w.progress ?? {}).map((p) => (p.finished ? 1 : p.fraction)))
}

export function BookRow({ work, detail, testID }: { work: Pick<WorkSummary, 'id' | 'title' | 'contributors' | 'progress' | 'formats' | 'coverUrl'>; detail?: string; testID?: string }) {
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
      <BookCover work={work} />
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
