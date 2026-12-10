import { addNetworkStateListener } from 'expo-network'
import { Redirect, Stack, useSegments } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { useEffect } from 'react'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { t } from '../src/i18n'
import { attach } from '../src/player/controller'
import { restoreCarScreens, syncCarScreens } from '../src/player/carSync'
import { flushQueue } from '../src/progress'
import { SessionProvider, useSession } from '../src/session'
import { usePalette } from '../src/theme'
import { Loading } from '../src/ui'

function Gate() {
  const { ready, user, client } = useSession()
  const segments = useSegments()
  const p = usePalette()

  useEffect(() => {
    if (!user) return
    attach(client)
    restoreCarScreens(client)
    void flushQueue(client).then(() => syncCarScreens(client))
    // Positions saved while offline go out as soon as the connection is back.
    const sub = addNetworkStateListener((n) => {
      if (n.isInternetReachable || n.isConnected) void flushQueue(client)
    })
    return () => sub.remove()
  }, [user, client])

  if (!ready) return <Loading />
  const inSignIn = segments[0] === 'sign-in'
  if (!user && !inSignIn) return <Redirect href="/sign-in" />
  if (user && inSignIn) return <Redirect href="/" />

  return (
    <>
      <StatusBar style="auto" />
      <Stack screenOptions={{ headerTintColor: p.accent, headerStyle: { backgroundColor: p.bg }, headerTitleStyle: { color: p.text }, contentStyle: { backgroundColor: p.bg } }}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false, title: t('app.name') }} />
        <Stack.Screen name="sign-in" options={{ headerShown: false }} />
        <Stack.Screen name="book/[id]" options={{ title: '' }} />
        <Stack.Screen name="player" options={{ presentation: 'modal', title: '' }} />
        <Stack.Screen name="reader/[fileId]" options={{ headerShown: false }} />
        <Stack.Screen name="scan" options={{ title: t('scan.title') }} />
        <Stack.Screen name="requests" options={{ title: t('requests.title') }} />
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
