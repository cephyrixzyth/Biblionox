import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { readTime, savedAlarm, setAlarm, stopAlarm, weekDays } from './alarm'
import { t } from './i18n'
import { radius, space, typeScale, usePalette } from './theme'
import { Body, Button, Field, Notice } from './ui'

/** Rings at a time on the days picked; a tap goes on with the audiobook. */
export function AlarmSetting() {
  const p = usePalette()
  const [saved, setSaved] = useState(savedAlarm)
  const [open, setOpen] = useState(false)
  const [time, setTime] = useState(saved?.time ?? '07:00')
  const [days, setDays] = useState(saved?.days ?? [0, 1, 2, 3, 4, 5, 6])
  const [error, setError] = useState<string | null>(null)
  const week = weekDays()

  const save = async () => {
    const at = readTime(time)
    if (!at) return setError(t('alarm.badTime'))
    setError(null)
    try {
      const alarm = { time: at, days: [...days].sort() }
      await setAlarm(alarm)
      setSaved(alarm)
      setTime(at)
      setOpen(false)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const stop = async () => {
    await stopAlarm()
    setSaved(null)
    setOpen(false)
  }

  if (!open)
    return (
      <View style={{ gap: space[2] }}>
        <Button testID="open-alarm" kind="secondary" label={t('alarm.title')} onPress={() => setOpen(true)} />
        {saved ? <Body muted>{t('alarm.saved', { time: saved.time, days: week.filter((d) => saved.days.includes(d.day)).map((d) => d.name).join(', ') })}</Body> : null}
      </View>
    )
  return (
    <View style={{ gap: space[3] }}>
      <Body muted>{t('alarm.help')}</Body>
      <Field testID="alarm-time" label={t('alarm.time')} value={time} onChangeText={setTime} keyboardType="numbers-and-punctuation" maxLength={5} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space[2] }}>
        {week.map(({ day, name }) => {
          const on = days.includes(day)
          return (
            <Pressable
              key={day}
              testID={`alarm-day-${day}`}
              accessibilityRole="checkbox"
              accessibilityLabel={name}
              accessibilityState={{ checked: on }}
              onPress={() => setDays(on ? days.filter((d) => d !== day) : [...days, day])}
              style={{ minHeight: 48, minWidth: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space[2], borderRadius: radius.full, borderWidth: 1, borderColor: p.accent, backgroundColor: on ? p.accent : 'transparent' }}
            >
              <Text style={{ color: on ? p.accentText : p.accent, fontSize: typeScale.sm }}>{name}</Text>
            </Pressable>
          )
        })}
      </View>
      <Notice kind="error" message={error} testID="alarm-error" />
      <Button testID="save-alarm" label={t('alarm.save')} disabled={!days.length} onPress={() => void save()} />
      {saved ? <Button testID="stop-alarm" kind="secondary" label={t('alarm.stop')} onPress={() => void stop()} /> : null}
      <Button kind="secondary" label={t('common.cancel')} onPress={() => setOpen(false)} />
    </View>
  )
}
