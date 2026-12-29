import { useCallback, useEffect, useState } from 'react'
import { AppState, Modal, Switch, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { t } from './i18n'
import { appMoved, canLock, lockOff, lockOn, unlock, useLock } from './lock'
import { space, typeScale, usePalette } from './theme'
import { Body, Button, Notice, Title } from './ui'

/** Covers everything, the player and reader too, until the phone knows who holds it. A book being listened to plays on. */
export function LockScreen({ onSignOut }: { onSignOut: () => Promise<void> }) {
  const p = usePalette()
  const { on, locked, covered } = useLock()
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const sub = AppState.addEventListener('change', (to) => appMoved(to))
    return () => sub.remove()
  }, [])
  const open = useCallback(async () => {
    setError(null)
    const answer = await unlock()
    if (answer !== 'open') setError(t(answer === 'changed' ? 'lock.changed' : 'lock.failed'))
  }, [])
  // Asks by itself each time it locks; after a refusal the button asks again.
  useEffect(() => {
    if (locked && !covered && AppState.currentState !== 'background') void open()
    // Not again when the check itself covers and uncovers the app.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locked, open])
  if (!on || (!locked && !covered)) return null
  return (
    <Modal visible animationType="none" onRequestClose={() => undefined} supportedOrientations={['portrait', 'landscape']}>
      <SafeAreaView testID="lock-screen" style={{ flex: 1, backgroundColor: p.bg, justifyContent: 'center', padding: space[5], gap: space[4] }}>
        <Title>{t('app.name')}</Title>
        {locked ? (
          <>
            <Body muted>{t('lock.locked')}</Body>
            <Notice kind="error" message={error} testID="lock-error" />
            <Button testID="unlock" label={t('lock.open')} onPress={() => void open()} />
            <Button testID="lock-sign-out" kind="secondary" label={t('more.signOut')} onPress={() => void onSignOut()} />
          </>
        ) : null}
      </SafeAreaView>
    </Modal>
  )
}

/** The switch for it, on phones that have a face or fingerprint set up. */
export function LockSetting() {
  const p = usePalette()
  const { on } = useLock()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!on && !canLock()) return null
  const turn = async (to: boolean) => {
    setBusy(true)
    setError(null)
    try {
      await (to ? lockOn() : lockOff())
    } catch {
      setError(t('lock.failed'))
    }
    setBusy(false)
  }
  return (
    <View style={{ gap: space[2] }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], minHeight: 48 }}>
        <Text style={{ flex: 1, color: p.text, fontSize: typeScale.md }}>{t('lock.setting')}</Text>
        <Switch testID="lock-setting" accessibilityLabel={t('lock.setting')} value={on} disabled={busy} onValueChange={(to) => void turn(to)} trackColor={{ true: p.accent }} />
      </View>
      <Body muted>{t('lock.help')}</Body>
      <Notice kind="error" message={error} testID="lock-setting-error" />
    </View>
  )
}
