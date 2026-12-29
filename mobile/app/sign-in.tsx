import type { SignInMethods } from '@biblionox/api-client'
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react'
import { KeyboardAvoidingView, Platform, ScrollView, TextInput } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { t } from '../src/i18n'
import { headersText, saveHeaders } from '../src/serverHeaders'
import { signInMethods, useSession } from '../src/session'
import { space, usePalette } from '../src/theme'
import { Body, Button, Field, Notice, Title } from '../src/ui'

export default function SignIn() {
  const { signIn, confirmCode, signInWithSso, server: lastServer } = useSession()
  const p = usePalette()
  const [server, setServer] = useState(lastServer ?? '')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [askCode, setAskCode] = useState(false)
  const [code, setCode] = useState('')
  // Kept with the address it was asked of, so a button never points at another server.
  const [offer, setOffer] = useState<{ server: string; methods: SignInMethods } | null>(null)
  const asking = useRef('')
  // Null until they are typed in: ones kept for a server are never sent to another address by themselves.
  const [headers, setHeaders] = useState<string | null>(null)
  const [showHeaders, setShowHeaders] = useState(false)
  const keepHeaders = async () => {
    if (headers !== null) await saveHeaders(server, headers)
  }
  // The return key can be pressed again while a request is out; only one is sent.
  const working = useRef(false)
  const once = async (work: () => Promise<unknown>) => {
    if (working.current) return
    working.current = true
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      working.current = false
      setBusy(false)
    }
  }
  const usernameRef = useRef<ComponentRef<typeof TextInput>>(null)
  const passwordRef = useRef<ComponentRef<typeof TextInput>>(null)

  // Single sign-on shows once the address is known and the server offers it.
  const askMethods = useCallback(async (address: string) => {
    if (!address.trim()) return
    asking.current = address
    const methods = await signInMethods(address)
    if (asking.current === address) setOffer(methods && { server: address, methods })
  }, [])
  useEffect(() => {
    if (lastServer) void askMethods(lastServer)
  }, [lastServer, askMethods])
  const sso = offer?.server === server ? offer.methods.sso : null

  const signOn = () => once(async () => {
      await keepHeaders()
      await signInWithSso(server)
    })

  const submit = () =>
    once(async () => {
      await keepHeaders()
      if ((await signIn(server, username, password)) === 'code') {
        setCode('')
        setAskCode(true)
      }
    })

  const verify = () => once(() => confirmCode(code))

  if (askCode)
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: p.bg }}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <ScrollView contentContainerStyle={{ padding: space[5], gap: space[4] }} keyboardShouldPersistTaps="handled">
            <Title>{t('signin.codeTitle')}</Title>
            <Body muted>{t('signin.codeIntro')}</Body>
            <Field
              testID="code"
              label={t('signin.code')}
              value={code}
              onChangeText={setCode}
              autoCapitalize="characters"
              autoCorrect={false}
              textContentType="oneTimeCode"
              autoComplete="one-time-code"
              returnKeyType="go"
              autoFocus
              onSubmitEditing={verify}
            />
            <Notice kind="error" message={error} testID="signin-error" />
            <Button testID="verify" label={busy ? t('signin.checking') : t('signin.verify')} onPress={verify} busy={busy} disabled={!code} />
            <Button
              kind="secondary"
              testID="start-again"
              label={t('signin.back')}
              onPress={() => {
                setAskCode(false)
                setError(null)
              }}
            />
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    )

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: p.bg }}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={{ padding: space[5], gap: space[4] }} keyboardShouldPersistTaps="handled">
          <Title>{t('signin.title')}</Title>
          <Body muted>{t('signin.intro')}</Body>
          <Field
            testID="server"
            label={t('signin.server')}
            placeholder={t('signin.serverHint')}
            value={server}
            onChangeText={setServer}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            keyboardType="url"
            textContentType="URL"
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => usernameRef.current?.focus()}
            onBlur={() => void askMethods(server)}
          />
          <Field
            ref={usernameRef}
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => passwordRef.current?.focus()}
            testID="username"
            label={t('signin.username')} value={username} onChangeText={setUsername} autoCapitalize="none" autoCorrect={false} spellCheck={false} textContentType="username" autoComplete="username" />
          <Field
            ref={passwordRef}
            returnKeyType="go"
            testID="password"
            label={t('signin.password')}
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="password"
            autoComplete="current-password"
            onSubmitEditing={submit}
          />
          <Notice kind="error" message={error} testID="signin-error" />
          <Button testID="sign-in" label={busy ? t('signin.checking') : t('signin.submit')} onPress={submit} busy={busy} disabled={!server || !username} />
          {sso ? <Button testID="sso" kind="secondary" label={sso.label} onPress={signOn} disabled={busy} /> : null}
          {showHeaders ? (
            <>
              <Field
                testID="headers"
                label={t('headers.label')}
                value={headers ?? headersText()}
                onChangeText={setHeaders}
                onBlur={() =>
                  void keepHeaders().then(
                    () => askMethods(server),
                    (e: Error) => setError(e.message)
                  )
                }
                placeholder="X-Access-Token: …"
                multiline
                autoCapitalize="none"
                spellCheck={false}
              />
              <Body muted>{t('headers.help')}</Body>
            </>
          ) : (
            <Button testID="open-headers" kind="secondary" label={t('headers.title')} onPress={() => setShowHeaders(true)} />
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}
