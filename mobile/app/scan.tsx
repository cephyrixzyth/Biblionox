import type { BookCandidate, CodeLookup } from '@biblionox/api-client'
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera'
import { router } from 'expo-router'
import { useRef, useState } from 'react'
import { Keyboard, ScrollView, View } from 'react-native'
import { t } from '../src/i18n'
import { ScanMany } from '../src/ScanMany'
import { useSession } from '../src/session'
import { radius, space } from '../src/theme'
import { Body, Button, Field, Heading, Notice } from '../src/ui'

/** Book barcodes (EAN-13 carries the ISBN) and the QR codes on Biblionox shelf labels. */
const BARCODES = ['ean13', 'ean8', 'upc_a', 'upc_e', 'qr', 'code128'] as const

export default function Scan() {
  const { client } = useSession()
  const [permission, requestPermission] = useCameraPermissions()
  const [code, setCode] = useState('')
  const [lookup, setLookup] = useState<CodeLookup | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; kind: 'info' | 'error' } | null>(null)
  const [manual, setManual] = useState({ title: '', author: '' })
  const lastScan = useRef<{ value: string; at: number } | null>(null)
  const [many, setMany] = useState(false)
  const [read, setRead] = useState<{ value: string; at: number } | null>(null)

  const look = async (raw: string) => {
    const value = raw.trim()
    if (!value || busy) return
    // The result opens below, where the keyboard would cover it.
    Keyboard.dismiss()
    setBusy(true)
    setMessage(null)
    try {
      const r = await client.lookupCode(value)
      setLookup(r)
      if (r.code.kind === 'other') setMessage({ text: t('scan.notIsbn'), kind: 'error' })
      else if (r.code.kind === 'isbn' && !r.existing.length && !r.candidates.length) setMessage({ text: t('scan.noMatch'), kind: 'info' })
    } catch (e) {
      setMessage({ text: (e as Error).message, kind: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const onScan = (r: BarcodeScanningResult) => {
    // The camera reports the same code many times a second; act on it once.
    const now = Date.now()
    // Scanning many in a row, the same barcode twice running counts once however long it is held up.
    if (lastScan.current && lastScan.current.value === r.data && (many || now - lastScan.current.at < 4000)) return
    lastScan.current = { value: r.data, at: now }
    if (many) return setRead({ value: r.data, at: now })
    setCode(r.data)
    void look(r.data)
  }

  const add = async (input: { candidate?: BookCandidate; title?: string; authors?: string[] }) => {
    if (!lookup) return
    setBusy(true)
    try {
      await client.addPhysicalCopy({ isbn: lookup.code.value, ...input })
      setMessage({ text: t('scan.added', { title: input.candidate?.title ?? input.title ?? lookup.existing[0]?.title ?? '' }), kind: 'info' })
      setLookup(null)
      setManual({ title: '', author: '' })
    } catch (e) {
      setMessage({ text: (e as Error).message, kind: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const copy = lookup?.copy
  const place = copy ? [copy.room, copy.shelf].filter(Boolean).join(', ') : ''

  // Below the typed ISBN: above it, it pushed the look up button under the keyboard on a phone.
  const howMany = (
    <Button
      testID="scan-many"
      kind="secondary"
      label={t(many ? 'scan.one' : 'scan.many')}
      onPress={() => {
        setMany(!many)
        setLookup(null)
        setMessage(null)
        setRead(null)
        lastScan.current = null
      }}
    />
  )

  return (
    <ScrollView contentContainerStyle={{ padding: space[4], gap: space[3] }} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
      <Body muted>{t('scan.intro')}</Body>
      {many ? howMany : null}
      {permission?.granted ? (
        <View style={{ height: 240, borderRadius: radius.lg, overflow: 'hidden' }}>
          <CameraView testID="camera" style={{ flex: 1 }} facing="back" barcodeScannerSettings={{ barcodeTypes: [...BARCODES] }} onBarcodeScanned={lookup ? undefined : onScan} />
        </View>
      ) : (
        <View style={{ gap: space[2] }}>
          <Body muted>{t('scan.permission')}</Body>
          <Button kind="secondary" label={t('scan.allow')} onPress={() => void requestPermission()} testID="allow-camera" />
        </View>
      )}
      {many ? <ScanMany code={read} onUndone={() => (lastScan.current = null)} /> : null}
      {many ? null : (
        <>
          <Field testID="isbn" label={t('scan.typeCode')} value={code} onChangeText={setCode} keyboardType="numbers-and-punctuation" autoCapitalize="none" onSubmitEditing={() => void look(code)} />
          <Button testID="look-up" label={t('scan.look')} onPress={() => void look(code)} busy={busy} disabled={!code.trim()} />
          <Notice message={message?.text ?? null} kind={message?.kind} testID="scan-message" />
          {howMany}
        </>
      )}

      {copy ? (
        <View style={{ gap: space[2] }}>
          <Body testID="scan-copy">{place ? t('scan.copy', { title: copy.title, place }) : t('scan.copyNoShelf', { title: copy.title })}</Body>
          {copy.loan ? <Body muted>{t('book.onLoan', { name: copy.loan.borrower })}</Body> : null}
          <Button kind="secondary" label={copy.title} onPress={() => router.push({ pathname: '/book/[id]', params: { id: copy.workId } })} />
        </View>
      ) : null}

      {lookup?.code.kind === 'isbn' ? (
        <View style={{ gap: space[2] }}>
          {lookup.existing.map((e) => (
            <View key={e.workId} style={{ gap: space[1] }}>
              <Body testID="scan-existing">{t('scan.alreadyHave', { title: e.title })}</Body>
              <Button testID="add-existing" kind="secondary" label={t('scan.addCopy')} busy={busy} onPress={() => void add({})} />
            </View>
          ))}
          {!lookup.existing.length
            ? lookup.candidates.slice(0, 5).map((c, i) => (
                <View key={`${c.provider}-${i}`} style={{ gap: space[1] }}>
                  <Heading>{c.title}</Heading>
                  {c.authors?.length ? <Body muted>{t('book.by', { names: c.authors.join(', ') })}</Body> : null}
                  <Button testID={`add-candidate-${i}`} label={t('scan.addCopy')} busy={busy} onPress={() => void add({ candidate: c })} />
                </View>
              ))
            : null}
          {!lookup.existing.length && !lookup.candidates.length ? (
            <View style={{ gap: space[2] }}>
              <Field testID="manual-title" label={t('scan.title.field')} value={manual.title} onChangeText={(title) => setManual((m) => ({ ...m, title }))} />
              <Field testID="manual-author" label={t('scan.author.field')} value={manual.author} onChangeText={(author) => setManual((m) => ({ ...m, author }))} />
              <Button
                testID="add-manual"
                label={t('scan.addCopy')}
                busy={busy}
                disabled={!manual.title.trim()}
                onPress={() => void add({ title: manual.title.trim(), authors: manual.author.trim() ? [manual.author.trim()] : [] })}
              />
            </View>
          ) : null}
        </View>
      ) : null}
      {lookup ? <Button kind="secondary" label={t('scan.again')} onPress={() => (setLookup(null), setCode(''), setMessage(null))} /> : null}
    </ScrollView>
  )
}
