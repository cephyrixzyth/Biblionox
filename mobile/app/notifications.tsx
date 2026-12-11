import type { AppNotification } from '@biblionox/api-client'
import { router } from 'expo-router'
import { useEffect } from 'react'
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native'
import { t } from '../src/i18n'
import { appPathFor } from '../src/links'
import { setBadge } from '../src/push'
import { useSession } from '../src/session'
import { space, typeScale, usePalette } from '../src/theme'
import { Body, Button, Notice } from '../src/ui'
import { useAsync } from '../src/useAsync'

export default function NotificationsScreen() {
  const { client } = useSession()
  const p = usePalette()
  const { data, error, loading, reload } = useAsync(() => client.notifications({ limit: 50 }), [client])
  useEffect(() => {
    if (data) void setBadge(data.unread)
  }, [data])

  const open = async (n: AppNotification) => {
    if (!n.read) await client.markNotificationsRead([n.id]).catch(() => undefined)
    reload()
    if (n.link) router.push(appPathFor(n.link) as never)
  }

  return (
    <ScrollView contentContainerStyle={{ padding: space[4], gap: space[2] }} refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} />}>
      <Notice message={error ? t('common.offline') : null} />
      {data?.unread ? (
        <Button
          kind="secondary"
          testID="mark-all-read"
          label={t('notify.markAll')}
          onPress={() =>
            void client
              .markNotificationsRead()
              .then(reload)
              .catch(() => undefined)
          }
        />
      ) : null}
      {data && !data.notifications.length ? <Body muted>{t('notify.empty')}</Body> : null}
      {data?.notifications.map((n) => (
        <Pressable
          key={n.id}
          testID={`notification-${n.id}`}
          accessibilityRole="button"
          accessibilityLabel={`${n.read ? '' : `${t('notify.unread')}, `}${n.title}${n.body ? `, ${n.body}` : ''}`}
          onPress={() => void open(n)}
          style={({ pressed }) => ({ flexDirection: 'row', gap: space[2], paddingVertical: space[2], opacity: pressed ? 0.7 : 1 })}
        >
          <View style={{ width: 8, height: 8, borderRadius: 4, marginTop: 6, backgroundColor: n.read ? 'transparent' : p.accent }} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: p.text, fontSize: typeScale.md, fontWeight: n.read ? '400' : '600' }}>{n.title}</Text>
            {n.body ? <Text style={{ color: p.muted, fontSize: typeScale.sm }}>{n.body}</Text> : null}
            <Text style={{ color: p.muted, fontSize: typeScale.xs }}>{new Date(n.at).toLocaleString()}</Text>
          </View>
        </Pressable>
      ))}
    </ScrollView>
  )
}
