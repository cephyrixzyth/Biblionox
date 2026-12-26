import Constants from 'expo-constants'
import { router } from 'expo-router'
import { ScrollView } from 'react-native'
import { t } from '../../src/i18n'
import { flushQueue, pendingCount } from '../../src/progress'
import { pauseListening } from '../../src/resume'
import { useSession } from '../../src/session'
import { syncContinueWidget } from '../../src/widgets/sync'
import { space } from '../../src/theme'
import { Body, Button } from '../../src/ui'

export default function More() {
  const { server, user, client, signOut } = useSession()
  // Before the sign-in is given up: stop the book, which saves its place, and send any places
  // still waiting, for a few seconds at most. What can't be sent stays on the phone for this
  // person's next sign-in.
  const leave = async () => {
    await pauseListening().catch(() => undefined)
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([flushQueue(client).catch(() => undefined), new Promise((done) => (timer = setTimeout(done, 5000)))])
    clearTimeout(timer)
    await signOut()
    // The home screen widget would go on showing this person's books.
    syncContinueWidget([])
  }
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
      <Body muted>{t('more.server', { server: server ?? '', user: user?.username ?? '' })}</Body>
      {waiting ? <Body muted>{t('more.syncing', { count: waiting })}</Body> : null}
      <Button testID="sign-out" kind="secondary" label={t('more.signOut')} onPress={() => void leave()} />
      <Body muted>{t('more.version', { version: Constants.expoConfig?.version ?? '' })}</Body>
    </ScrollView>
  )
}
