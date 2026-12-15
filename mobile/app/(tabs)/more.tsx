import Constants from 'expo-constants'
import { router } from 'expo-router'
import { ScrollView } from 'react-native'
import { t } from '../../src/i18n'
import { pendingCount } from '../../src/progress'
import { useSession } from '../../src/session'
import { space } from '../../src/theme'
import { Body, Button } from '../../src/ui'

export default function More() {
  const { server, user, signOut } = useSession()
  const waiting = pendingCount()
  return (
    <ScrollView contentContainerStyle={{ padding: space[4], gap: space[3] }}>
      <Button testID="open-notifications" kind="secondary" label={t('more.notifications')} onPress={() => router.push('/notifications')} />
      <Button testID="open-scan" kind="secondary" label={t('more.scan')} onPress={() => router.push('/scan')} />
      <Button testID="open-playlists" kind="secondary" label={t('playlists.title')} onPress={() => router.push('/playlists')} />
      <Button testID="open-podcasts" kind="secondary" label={t('podcasts.title')} onPress={() => router.push('/podcasts')} />
      <Button testID="open-requests" kind="secondary" label={t('more.requests')} onPress={() => router.push('/requests')} />
      <Body muted>{t('more.server', { server: server ?? '', user: user?.username ?? '' })}</Body>
      {waiting ? <Body muted>{t('more.syncing', { count: waiting })}</Body> : null}
      <Button testID="sign-out" kind="secondary" label={t('more.signOut')} onPress={() => void signOut()} />
      <Body muted>{t('more.version', { version: Constants.expoConfig?.version ?? '' })}</Body>
    </ScrollView>
  )
}
