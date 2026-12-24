import type { SocialBook } from '@biblionox/api-client'
import { router } from 'expo-router'
import { useEffect, useState } from 'react'
import { Pressable, Switch, Text, View } from 'react-native'
import { BookCover } from './BookRow'
import { t, type StringKey } from './i18n'
import { useSession } from './session'
import { space, typeScale, usePalette } from './theme'
import { Body, Button, Field, Notice } from './ui'

export const percent = (fraction: number | null) => Math.round((fraction ?? 0) * 100)

/** An achievement's name: tiered ones say their number, the rest have their own line. */
export function achievementName(key: string, target: number): string {
  const tier = /^(books|hours|streak|reviews|ratings)-\d+$/.exec(key)
  return tier ? t(`ach.${tier[1]}` as StringKey, { count: target }) : t(`ach.${key}` as StringKey)
}

export function Toggle({ label, value, onChange, disabled, testID }: { label: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean; testID?: string }) {
  const p = usePalette()
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space[3] }}>
      <Text style={{ color: p.text, flex: 1, fontSize: typeScale.md }}>{label}</Text>
      <Switch testID={testID} accessibilityLabel={label} value={value} disabled={disabled} onValueChange={onChange} />
    </View>
  )
}

/** A cover beside a title that opens the book. */
export function BookLine({ work }: { work: SocialBook }) {
  const p = usePalette()
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={work.title} onPress={() => router.push(`/book/${encodeURIComponent(work.id)}` as never)} style={({ pressed }) => ({ flexDirection: 'row', gap: space[3], alignItems: 'center', opacity: pressed ? 0.7 : 1 })}>
      <BookCover work={work} size={36} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: p.text, fontSize: typeScale.md, fontWeight: '600' }}>{work.title}</Text>
        {work.authors.length ? <Text style={{ color: p.muted, fontSize: typeScale.sm }}>{work.authors.join(', ')}</Text> : null}
      </View>
    </Pressable>
  )
}

type Mode = 'recommend' | 'together'

/** On a book's page: recommend it to someone on this server, or start reading it together. */
export function BookSocial({ workId }: { workId: string }) {
  const { client, user } = useSession()
  const allowed = !!user && ['admin', 'user'].includes(user.role) && !user.kidsMode
  const [enabled, setEnabled] = useState(false)
  const [mode, setMode] = useState<Mode | null>(null)
  const [people, setPeople] = useState<{ id: string; username: string }[] | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null)

  useEffect(() => {
    if (!allowed) return
    let live = true
    // Offline, or sharing turned off: the buttons simply don't show.
    client.social().then(
      (r) => live && setEnabled(r.enabled),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [client, allowed])

  if (!allowed || !enabled) return null

  const open = (m: Mode) => {
    setMessage(null)
    setPicked([])
    setText('')
    setMode(mode === m ? null : m)
    if (!people)
      client.socialPeople().then(
        (r) => setPeople(r.people),
        (e: Error) => setMessage({ text: e.message, error: true })
      )
  }

  const send = async () => {
    if (!picked.length) return setMessage({ text: t('social.people.pick'), error: true })
    setBusy(true)
    try {
      if (mode === 'recommend') await client.recommend(workId, picked, text.trim() || undefined)
      else await client.startReadingTogether({ workId, userIds: picked, name: text.trim() || undefined })
      setMessage({ text: mode === 'recommend' ? t('social.rec.sent.done') : t('social.together.started') })
      setMode(null)
    } catch (e) {
      setMessage({ text: t('common.error', { message: (e as Error).message }), error: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <View style={{ gap: space[2] }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space[2] }}>
        <Button testID="book-recommend" kind={mode === 'recommend' ? 'primary' : 'secondary'} label={t('social.rec.button')} onPress={() => open('recommend')} />
        <Button testID="book-together" kind={mode === 'together' ? 'primary' : 'secondary'} label={t('social.together.button')} onPress={() => open('together')} />
      </View>
      {mode && people ? (
        people.length === 0 ? (
          <Body muted>{t('social.people.none')}</Body>
        ) : (
          <View style={{ gap: space[2] }}>
            {people.map((p) => (
              <Toggle key={p.id} testID={`pick-${p.id}`} label={p.username} value={picked.includes(p.id)} onChange={(on) => setPicked(on ? [...picked, p.id] : picked.filter((id) => id !== p.id))} />
            ))}
            <Field label={mode === 'recommend' ? t('social.rec.note') : t('social.together.name')} value={text} onChangeText={setText} maxLength={mode === 'recommend' ? 1000 : 120} multiline={mode === 'recommend'} autoCorrect testID="social-text" />
            <Button testID="social-send" busy={busy} label={mode === 'recommend' ? t('social.rec.send') : t('social.together.start')} onPress={() => void send()} />
          </View>
        )
      ) : null}
      <Notice testID="social-message" kind={message?.error ? 'error' : 'info'} message={message?.text ?? null} />
    </View>
  )
}
