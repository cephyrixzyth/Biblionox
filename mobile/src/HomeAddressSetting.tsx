import { useState } from 'react'
import { View } from 'react-native'
import { forgetHomeAddress, homeAddress, saveHomeAddress } from './homeAddress'
import { t } from './i18n'
import { normaliseServer, useSession } from './session'
import { space } from './theme'
import { Body, Button, Field, Notice } from './ui'

/** The second address of the server, for the Wi-Fi at home. */
export function HomeAddress() {
  const { client } = useSession()
  const [saved, setSaved] = useState(homeAddress)
  const [open, setOpen] = useState(false)
  const [address, setAddress] = useState(saved ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      const wanted = normaliseServer(address)
      await saveHomeAddress(client, wanted)
      setSaved(wanted)
      setOpen(false)
    } catch (e) {
      setError(e instanceof TypeError ? t('home.notThere') : (e as Error).message)
    }
    setBusy(false)
  }
  const forget = async () => {
    await forgetHomeAddress()
    setSaved(null)
    setAddress('')
    setOpen(false)
  }

  if (!open)
    return (
      <View style={{ gap: space[2] }}>
        <Button testID="open-home-address" kind="secondary" label={t('home.title')} onPress={() => setOpen(true)} />
        {saved ? <Body muted>{t('home.savedAddress', { address: saved })}</Body> : null}
      </View>
    )
  return (
    <View style={{ gap: space[3] }}>
      <Body muted>{t('home.help')}</Body>
      <Field testID="home-address" label={t('home.address')} value={address} onChangeText={setAddress} autoCapitalize="none" keyboardType="url" placeholder="http://nas.local:3333" />
      <Notice kind="error" message={error} testID="home-error" />
      <Button testID="save-home-address" label={t('home.save')} busy={busy} disabled={!address.trim()} onPress={() => void save()} />
      {saved ? <Button testID="forget-home-address" kind="secondary" label={t('home.forget')} onPress={() => void forget()} /> : null}
      <Button kind="secondary" label={t('common.cancel')} onPress={() => setOpen(false)} />
    </View>
  )
}
