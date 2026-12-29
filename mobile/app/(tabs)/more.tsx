import Constants from 'expo-constants'
import { router } from 'expo-router'
import { ScrollView } from 'react-native'
import { AlarmSetting } from '../../src/AlarmSetting'
import { HomeAddress } from '../../src/HomeAddressSetting'
import { t } from '../../src/i18n'
import { leave } from '../../src/leave'
import { LockSetting } from '../../src/LockScreen'
import { pendingCount } from '../../src/progress'
import { useSession } from '../../src/session'
import { space } from '../../src/theme'
import { Body, Button } from '../../src/ui'

export default function More() {
  const { server, user, client, signOut } = useSession()
  const waiting = pendingCount()
  return (
    <ScrollView contentContainerStyle={{ padding: space[4], gap: space[3] }}>
      <Button testID="open-notifications" kind="secondary" label={t('more.notifications')} onPress={() => router.push('/notifications')} />
      <Button testID="open-scan" kind="secondary" label={t('more.scan')} onPress={() => router.push('/scan')} />
      <Button testID="open-playlists" kind="secondary" label={t('playlists.title')} onPress={() => router.push('/playlists')} />
      <Button testID="open-podcasts" kind="secondary" label={t('podcasts.title')} onPress={() => router.push('/podcasts')} />
      <Button testID="open-community" kind="secondary" label={t('more.community')} onPress={() => router.push('/community')} />
      <Button testID="open-achievements" kind="secondary" label={t('more.achievements')} onPress={() => router.push('/achievements')} />
      <Button testID="open-requests" kind="secondary" label={t('more.requests')} onPress={() => router.push('/requests')} />
      <Button testID="open-look" kind="secondary" label={t('look.title')} onPress={() => router.push('/look')} />
      <AlarmSetting />
      <LockSetting />
      <HomeAddress />
      <Body muted>{t('more.server', { server: server ?? '', user: user?.username ?? '' })}</Body>
      {waiting ? <Body muted>{t('more.syncing', { count: waiting })}</Body> : null}
      <Button testID="sign-out" kind="secondary" label={t('more.signOut')} onPress={() => void leave(client, signOut)} />
      <Body muted>{t('more.version', { version: Constants.expoConfig?.version ?? '' })}</Body>
    </ScrollView>
  )
}
