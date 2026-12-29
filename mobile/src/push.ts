import type { BiblionoxClient } from '@biblionox/api-client'
import Constants from 'expo-constants'
import * as Device from 'expo-device'
import * as Notifications from 'expo-notifications'
import { router } from 'expo-router'
import { Platform } from 'react-native'
import { t } from './i18n'
import { appPathFor } from './links'
import { kv } from './storage'

const TOKEN_KEY = 'push.token'


/** The Expo project id that push tokens are issued for; set in app config as extra.eas.projectId. */
function projectId(): string | undefined {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined
  return extra?.eas?.projectId ?? Constants.easConfig?.projectId ?? undefined
}

/**
 * Asks for permission (once) and tells the server where to send pushes. Simulators and builds
 * without an Expo project id can't get a token; the app still shows notifications in its list.
 */
export async function registerForPush(client: BiblionoxClient): Promise<'registered' | 'denied' | 'unavailable'> {
  if (!Device.isDevice || !projectId()) return 'unavailable'
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', { name: t('push.channel'), importance: Notifications.AndroidImportance.DEFAULT })
  }
  let { status } = await Notifications.getPermissionsAsync()
  if (status !== 'granted') status = (await Notifications.requestPermissionsAsync()).status
  if (status !== 'granted') return 'denied'
  const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId: projectId() })
  await client.registerPhone({ token, platform: Platform.OS === 'ios' ? 'ios' : 'android', name: Device.deviceName ?? undefined })
  kv.set(TOKEN_KEY, token)
  return 'registered'
}

/** On sign-out the server stops sending to this phone. */
export async function unregisterPush(client: BiblionoxClient): Promise<void> {
  const token = kv.get<string | null>(TOKEN_KEY, null)
  if (!token) return
  kv.remove(TOKEN_KEY)
  await client.forgetPhone({ token }).catch(() => undefined)
}

function open(response: Notifications.NotificationResponse | null) {
  const data = response?.notification.request.content.data as { link?: string | null } | undefined
  if (data && 'link' in data) router.push(appPathFor(data.link) as never)
}

/** Tapping a notification opens the screen it is about, also when it started the app. */
export function handleNotificationTaps(): () => void {
  // Notifications that arrive while the app is open show as a banner too.
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: true })
  })
  open(Notifications.getLastNotificationResponse())
  // Once only: the alarm's would start the book again.
  Notifications.clearLastNotificationResponse()
  const sub = Notifications.addNotificationResponseReceivedListener(open)
  return () => sub.remove()
}

export const setBadge = (count: number) => Notifications.setBadgeCountAsync(count).catch(() => false)
