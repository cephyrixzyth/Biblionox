import { fireEvent, render, screen, waitFor } from '@testing-library/react-native'
import * as SecureStore from 'expo-secure-store'
import * as WebBrowser from 'expo-web-browser'
import SignIn from '../app/sign-in'
import { SessionProvider } from '../src/session'

jest.mock('expo-web-browser', () => ({ openAuthSessionAsync: jest.fn() }))

const calls: { path: string; body: Record<string, unknown> }[] = []
let sso: { label: string } | null = { label: 'Sign in with Home ID' }
const answers: Record<string, () => unknown> = {
  '/api/v2/about': () => ({ name: 'Biblionox' }),
  '/api/v2/auth/methods': () => ({ password: true, sso, proxy: false }),
  '/api/v2/auth/oidc/start': () => ({ url: 'https://id.example.org/authorize?state=s', proof: 'only-this-phone' }),
  '/api/v2/auth/oidc/finish': () => ({ token: 'sso-token', user: { id: 'u1', username: 'ada', role: 'user' } })
}

beforeEach(() => {
  calls.length = 0
  global.fetch = jest.fn(async (input: string, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) : {} })
    return new Response(JSON.stringify(answers[path]?.() ?? {}), { status: answers[path] ? 200 : 404, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
})

const open = async () => {
  await render(
    <SessionProvider>
      <SignIn />
    </SessionProvider>
  )
  const field = screen.getByTestId('server')
  await fireEvent.changeText(field, 'nas.local:3333')
  await fireEvent(field, 'blur')
}

it('offers no button when the server has no single sign-on', async () => {
  sso = null
  await open()
  await waitFor(() => expect(calls.some((c) => c.path === '/api/v2/auth/methods')).toBe(true))
  expect(screen.queryByTestId('sso')).toBeNull()
  sso = { label: 'Sign in with Home ID' }
})

it('closing the browser leaves the person on the sign-in page', async () => {
  jest.mocked(WebBrowser.openAuthSessionAsync).mockResolvedValueOnce({ type: 'cancel' } as never)
  await open()
  await fireEvent.press(await screen.findByText('Sign in with Home ID'))
  await waitFor(() => expect(WebBrowser.openAuthSessionAsync).toHaveBeenCalled())
  expect(calls.some((c) => c.path === '/api/v2/auth/oidc/finish')).toBe(false)
  expect(screen.queryByTestId('signin-error')).toBeNull()
})

it('signs in through the browser and swaps the code with its proof', async () => {
  jest.mocked(WebBrowser.openAuthSessionAsync).mockResolvedValueOnce({ type: 'success', url: 'biblionox://sign-in?sso=one-time' })
  await open()
  await fireEvent.press(await screen.findByText('Sign in with Home ID'))
  await waitFor(async () => expect(await SecureStore.getItemAsync('biblionox.token')).toBe('sso-token'))
  expect(WebBrowser.openAuthSessionAsync).toHaveBeenLastCalledWith('https://id.example.org/authorize?state=s', 'biblionox://sign-in')
  expect(calls.find((c) => c.path === '/api/v2/auth/oidc/start')!.body).toEqual({ returnTo: 'biblionox://sign-in' })
  expect(calls.find((c) => c.path === '/api/v2/auth/oidc/finish')!.body).toMatchObject({ code: 'one-time', proof: 'only-this-phone' })
})
