import { addNetworkStateListener } from 'expo-network'
import { Redirect, Stack, useSegments } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { useEffect } from 'react'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { t } from '../src/i18n'
import { isLight } from '../src/look'
import { leave } from '../src/leave'
import { LockScreen } from '../src/LockScreen'
import { addressMoved, attach, playerState } from '../src/player/controller'
import { restoreCarScreens, syncCarScreens } from '../src/player/carSync'
import { tidyDownloads } from '../src/downloadRules'
import { flushMarks } from '../src/marks'
import { flushQueue } from '../src/progress'
import { handleNotificationTaps, registerForPush } from '../src/push'
import { useShortcuts } from '../src/shortcuts'
import { useListeningActivity } from '../src/widgets/sync'
import { followAddress } from '../src/homeAddress'
import { SessionProvider, useSession } from '../src/session'
import { usePalette } from '../src/theme'
import { Loading } from '../src/ui'

function Gate() {
  const { ready, user, client, server, signOut } = useSession()
  const segments = useSegments()
  const p = usePalette()

  useEffect(() => {
    // Wait for the stored token: requests sent before it is read go out signed out.
    if (!ready || !user) return
    attach(client)
    // First, so that everything below goes to the right address.
    const leaveAddress = server ? followAddress(client, server, () => void addressMoved(client)) : undefined
    restoreCarScreens(client)
    void flushQueue(client).then(() => syncCarScreens(client))
    void flushMarks(client)
    // Finished books that were to be taken off, and next ones that waited for Wi-Fi.
    const tidy = () => void tidyDownloads(client, playerState().book?.holdingId).catch(() => undefined)
    tidy()
    // Positions saved while offline go out as soon as the connection is back.
    const sub = addNetworkStateListener((n) => {
      if (!n.isInternetReachable && !n.isConnected) return
      void flushQueue(client)
      // Highlights, notes and drawings made offline go out too.
      void flushMarks(client)
      tidy()
    })
    // Push notifications: asks once, then keeps the server's copy of this phone's token fresh.
    void registerForPush(client).catch(() => undefined)
    const taps = handleNotificationTaps()
    return () => {
      leaveAddress?.()
      sub.remove()
      taps()
    }
  }, [ready, user, client, server])
  useShortcuts(client, ready && !!user)
  useListeningActivity()

  if (!ready) return <Loading />
  const inSignIn = segments[0] === 'sign-in'
  if (!user && !inSignIn) return <Redirect href="/sign-in" />
  if (user && inSignIn) return <Redirect href="/" />

  return (
    <>
      <LockScreen onSignOut={() => leave(client, signOut)} />
      <StatusBar style={isLight(p) ? 'dark' : 'light'} />
      <Stack screenOptions={{ headerTintColor: p.accent, headerStyle: { backgroundColor: p.bg }, headerTitleStyle: { color: p.text }, contentStyle: { backgroundColor: p.bg } }}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false, title: t('app.name') }} />
        <Stack.Screen name="sign-in" options={{ headerShown: false }} />
        <Stack.Screen name="book/[id]" options={{ title: '' }} />
        <Stack.Screen name="player" options={{ presentation: 'modal', title: '' }} />
        <Stack.Screen name="reader/[fileId]" options={{ headerShown: false }} />
        <Stack.Screen name="scan" options={{ title: t('scan.title') }} />
        <Stack.Screen name="requests" options={{ title: t('requests.title') }} />
        <Stack.Screen name="playlists" options={{ title: t('playlists.title') }} />
        <Stack.Screen name="podcasts/index" options={{ title: t('podcasts.title') }} />
        <Stack.Screen name="podcasts/[id]" options={{ title: '' }} />
        <Stack.Screen name="search" options={{ title: t('search.title') }} />
        <Stack.Screen name="notifications" options={{ title: t('notify.title') }} />
        <Stack.Screen name="community" options={{ title: t('more.community') }} />
        <Stack.Screen name="achievements" options={{ title: t('more.achievements') }} />
        <Stack.Screen name="marks/[workId]" options={{ title: t('marks.title') }} />
        <Stack.Screen name="look" options={{ title: t('look.title') }} />
        <Stack.Screen name="resume" options={{ title: '' }} />
        <Stack.Screen name="feature" options={{ headerShown: false }} />
      </Stack>
    </>
  )
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <SessionProvider>
        <Gate />
      </SessionProvider>
    </SafeAreaProvider>
  )
}
