import type { AchievementProgress } from '@biblionox/api-client'
import Ionicons from '@expo/vector-icons/Ionicons'
import { RefreshControl, ScrollView, Text, View } from 'react-native'
import { t } from '../src/i18n'
import { shortDate } from '../src/MarksList'
import { useSession } from '../src/session'
import { achievementName } from '../src/social'
import { radius, space, typeScale, usePalette } from '../src/theme'
import { Body, Heading, Loading, Notice, ProgressBar } from '../src/ui'
import { useAsync } from '../src/useAsync'

const ICONS: Record<string, keyof typeof Ionicons.glyphMap> = {
  books: 'book',
  hours: 'time',
  streak: 'flame',
  reviews: 'create',
  ratings: 'star',
  audiobooks: 'headset',
  comics: 'images',
  formats: 'shapes',
  sitting: 'timer',
  night: 'moon',
  early: 'sunny',
  goals: 'flag',
  rereads: 'repeat',
  recommendations: 'send',
  together: 'people'
}

/** The phone's time zone, so "after midnight" and streak days are counted by this person's clock. */
function localZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined
  } catch {
    return undefined
  }
}

function Tile({ a, fresh }: { a: AchievementProgress; fresh: boolean }) {
  const p = usePalette()
  const name = achievementName(a.key, a.target)
  return (
    <View testID={`achievement-${a.key}`} style={{ flexDirection: 'row', gap: space[3], alignItems: 'center', padding: space[3], borderRadius: radius.md, backgroundColor: p.surface, opacity: a.earnedAt ? 1 : 0.85 }}>
      <Ionicons accessible={false} name={ICONS[a.metric] ?? 'star'} size={28} color={a.earnedAt ? p.accent : p.muted} />
      <View style={{ flex: 1, gap: space[1] }}>
        <Text style={{ color: p.text, fontSize: typeScale.md, fontWeight: '600' }}>
          {name}
          {fresh ? ` · ${t('ach.new')}` : ''}
        </Text>
        {a.earnedAt ? (
          <Text style={{ color: p.muted, fontSize: typeScale.sm }}>{t('ach.earnedOn', { date: shortDate(a.earnedAt) })}</Text>
        ) : (
          <>
            <ProgressBar value={a.target ? a.progress / a.target : 0} />
            <Text style={{ color: p.muted, fontSize: typeScale.sm }}>{t('ach.progress', { progress: a.progress, target: a.target })}</Text>
          </>
        )}
      </View>
    </View>
  )
}

/** Everything a person has earned from their reading, and how far along the rest is. */
export default function Achievements() {
  const { client } = useSession()
  const { data, error, loading, reload } = useAsync(() => client.achievements(localZone()), [client])
  if (!data) return loading ? <Loading /> : <Notice kind="error" message={error} testID="achievements-error" />

  const earned = data.achievements.filter((a) => a.earnedAt).sort((a, b) => (b.earnedAt ?? '').localeCompare(a.earnedAt ?? ''))
  // Of each ladder (5 books, 10 books, ...) only the next rung shows, so the list stays short.
  const seen = new Set<string>()
  const next = data.achievements.filter((a) => !a.earnedAt && !seen.has(a.metric) && seen.add(a.metric))
  return (
    <ScrollView contentContainerStyle={{ padding: space[4], gap: space[2] }} refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} />}>
      <Body muted>{t('ach.intro')}</Body>
      <Body testID="achievements-count">{t('ach.count', { earned: earned.length, total: data.achievements.length })}</Body>
      {earned.length ? <Heading>{t('ach.earned')}</Heading> : null}
      {earned.map((a) => (
        <Tile key={a.key} a={a} fresh={data.fresh.includes(a.key)} />
      ))}
      {next.length ? <Heading>{t('ach.next')}</Heading> : null}
      {next.map((a) => (
        <Tile key={a.key} a={a} fresh={false} />
      ))}
    </ScrollView>
  )
}
