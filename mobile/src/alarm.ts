import * as Notifications from 'expo-notifications'
import { Platform } from 'react-native'
import { currentLocale, t } from './i18n'
import { kv } from './storage'

/**
 * An alarm for the book: the phone rings at a set time, and a tap goes on with the audiobook. A
 * phone lets no app start playing by itself while it is closed, so the tap is needed.
 */
const KEY = 'alarm'
const CHANNEL = 'alarm'
const id = (day: number) => `book-alarm-${day}`

export interface Alarm {
  /** As "07:30". */
  time: string
  /** 0 is Sunday. */
  days: number[]
}

export const savedAlarm = () => kv.get<Alarm | null>(KEY, null)

/** "7:5", "7.30" or "730" as "07:30"; null when it is no time of day. */
export function readTime(text: string): string | null {
  const m = /^(\d{1,2})[:.h ]?(\d{2})$/.exec(text.trim()) ?? /^(\d{1,2})$/.exec(text.trim())
  if (!m) return null
  const [hour, minute] = [Number(m[1]), Number(m[2] ?? 0)]
  return hour < 24 && minute < 60 ? `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` : null
}

/** The days of the week, short, Monday first. */
export const weekDays = () =>
  [1, 2, 3, 4, 5, 6, 0].map((day) => ({ day, name: new Date(Date.UTC(2024, 0, 7 + day)).toLocaleDateString(currentLocale(), { weekday: 'short', timeZone: 'UTC' }) }))

const cancel = async () => {
  for (let day = 0; day < 7; day++) await Notifications.cancelScheduledNotificationAsync(id(day)).catch(() => undefined)
}

export async function setAlarm(alarm: Alarm): Promise<void> {
  if (Platform.OS === 'android') await Notifications.setNotificationChannelAsync(CHANNEL, { name: t('alarm.title'), importance: Notifications.AndroidImportance.MAX, sound: 'default' })
  let { status } = await Notifications.getPermissionsAsync()
  if (status !== 'granted') status = (await Notifications.requestPermissionsAsync()).status
  if (status !== 'granted') throw new Error(t('alarm.denied'))
  await cancel()
  const [hour, minute] = alarm.time.split(':').map(Number)
  for (const day of alarm.days)
    await Notifications.scheduleNotificationAsync({
      identifier: id(day),
      content: { title: t('alarm.rings'), body: t('alarm.tap'), sound: 'default', data: { link: '#/resume' } },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.WEEKLY, weekday: day + 1, hour, minute, channelId: CHANNEL }
    })
  kv.set(KEY, alarm)
}

export async function stopAlarm(): Promise<void> {
  kv.remove(KEY)
  await cancel()
}
