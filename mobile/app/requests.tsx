import type { BookCandidate, RequestFormat } from '@biblionox/api-client'
import { useState } from 'react'
import { ScrollView, View } from 'react-native'
import { t, type StringKey } from '../src/i18n'
import { useSession } from '../src/session'
import { space } from '../src/theme'
import { Body, Button, Field, Heading, Notice } from '../src/ui'
import { useAsync } from '../src/useAsync'

const FORMATS: RequestFormat[] = ['ebook', 'audiobook', 'comic']

export default function Requests() {
  const { client } = useSession()
  const mine = useAsync(() => client.requests(), [client])
  const [q, setQ] = useState('')
  const [format, setFormat] = useState<RequestFormat>('ebook')
  const [candidates, setCandidates] = useState<BookCandidate[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; kind: 'info' | 'error' } | null>(null)

  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true)
    setMessage(null)
    try {
      const text = await fn()
      if (text) setMessage({ text, kind: 'info' })
    } catch (e) {
      setMessage({ text: (e as Error).message, kind: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const search = () => run(async () => setCandidates((await client.lookupRequest(q.trim(), format)).candidates))
  const ask = (candidate?: BookCandidate) =>
    run(async () => {
      const r = await client.createRequest(candidate ? { format, candidate } : { format, title: q.trim() })
      setCandidates(null)
      setQ('')
      mine.reload()
      return t('requests.asked', { title: r.title })
    })

  const quota = mine.data?.quota
  return (
    <ScrollView contentContainerStyle={{ padding: space[4], gap: space[3] }} keyboardShouldPersistTaps="handled">
      <Body muted>{t('requests.intro')}</Body>
      <View style={{ flexDirection: 'row', gap: space[2] }}>
        {FORMATS.map((f) => (
          <Button key={f} testID={`format-${f}`} kind={f === format ? 'primary' : 'secondary'} label={t(`requests.format.${f}` as StringKey)} onPress={() => setFormat(f)} />
        ))}
      </View>
      <Field testID="request-search" label={t('requests.search')} value={q} onChangeText={setQ} onSubmitEditing={() => void search()} returnKeyType="search" />
      <View style={{ flexDirection: 'row', gap: space[2] }}>
        <Button testID="request-find" label={t('scan.look')} onPress={() => void search()} busy={busy} disabled={!q.trim()} />
        <Button testID="request-title" kind="secondary" label={t('requests.ask')} onPress={() => void ask()} disabled={!q.trim() || busy} />
      </View>
      {quota && Number.isFinite(quota.limit) ? <Body muted>{t('requests.left', { left: quota.left, limit: quota.limit, days: quota.days })}</Body> : null}
      <Notice message={message?.text ?? null} kind={message?.kind} testID="request-message" />
      {candidates?.map((c, i) => (
        <View key={`${c.provider}-${i}`} style={{ gap: space[1] }}>
          <Heading>{c.title}</Heading>
          {c.authors?.length ? <Body muted>{t('book.by', { names: c.authors.join(', ') })}</Body> : null}
          <Button testID={`request-candidate-${i}`} label={t('requests.ask')} busy={busy} onPress={() => void ask(c)} />
        </View>
      ))}
      <Heading>{t('requests.mine')}</Heading>
      {mine.data && !mine.data.requests.length ? <Body muted>{t('requests.none')}</Body> : null}
      {mine.data?.requests.map((r) => (
        <View key={r.id} style={{ gap: space[1] }} testID={`request-${r.id}`}>
          <Body>
            {r.title} · {t(`requests.format.${r.format}` as StringKey)}
          </Body>
          <Body muted>{t(`requests.status.${r.status}` as StringKey)}</Body>
          {r.reply ? <Body muted>{r.reply}</Body> : null}
          {r.status === 'pending' ? <Button kind="secondary" label={t('requests.withdraw')} onPress={() => void run(async () => (await client.cancelRequest(r.id), mine.reload()))} /> : null}
        </View>
      ))}
    </ScrollView>
  )
}
