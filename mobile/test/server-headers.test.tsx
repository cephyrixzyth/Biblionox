import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native'
import SignIn from '../app/sign-in'
import { headersFor, headersText, loadHeaders, readHeaders, saveHeaders, sourceOf } from '../src/serverHeaders'
import { SessionProvider, useSession, type Session } from '../src/session'

jest.setTimeout(30_000)
const seen: { host: string; path: string; token: string | null }[] = []
let session: Session

beforeEach(async () => {
  await saveHeaders('', '')
  seen.length = 0
  global.fetch = jest.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(String(input))
    seen.push({ host: url.host, path: url.pathname, token: new Headers(init?.headers).get('X-Pass') })
    const body: Record<string, unknown> = { '/api/v2/about': { name: 'Biblionox' }, '/api/v2/login': { token: 't', user: { id: 'u1', username: 'ada', role: 'user' } } }
    return new Response(JSON.stringify(body[url.pathname] ?? {}), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
})

function Screen() {
  session = useSession()
  return <SignIn />
}
const show = () =>
  render(
    <SessionProvider>
      <Screen />
    </SessionProvider>
  )

it('reads one header on each line, and says which line is not one', () => {
  expect(readHeaders('X-Pass: a:b \n\n CF-Id:1')).toEqual({ 'X-Pass': 'a:b', 'CF-Id': '1' })
  expect(() => readHeaders('X-Pass: a\nnonsense')).toThrow('nonsense')
  expect(() => readHeaders('Authorization: Basic x')).toThrow('Authorization')
})

it('goes with every request to the server it was typed for, pictures too, and to no other', async () => {
  await show()
  await fireEvent.press(screen.getByTestId('open-headers'))
  await fireEvent.changeText(screen.getByTestId('server'), 'https://books.example')
  await fireEvent.changeText(screen.getByTestId('username'), 'ada')
  await fireEvent.changeText(screen.getByTestId('headers'), 'X-Pass: secret')
  await fireEvent.press(screen.getByTestId('sign-in'))
  await waitFor(() => expect(session.user?.username).toBe('ada'))
  expect(seen.length).toBeGreaterThan(1)
  expect(seen.filter((r) => r.token !== 'secret')).toEqual([])
  expect(sourceOf(session.client, session.client.fileUrl({ url: '/cover' }))).toMatchObject({ headers: { 'X-Pass': 'secret' } })
  expect(headersFor('https://books.example.evil/x')).toEqual({})

  // Kept for the next start of the app.
  await loadHeaders()
  expect(headersText()).toBe('X-Pass: secret')

  // Another server is typed in: what was kept stays behind.
  seen.length = 0
  await act(async () => session.client.moveTo('http://nas.local:3333'))
  await act(async () => void (await session.client.about()))
  expect(seen).toEqual([{ host: 'nas.local:3333', path: '/api/v2/about', token: null }])
})

it('stops at a line that is not a header', async () => {
  await show()
  await fireEvent.press(screen.getByTestId('open-headers'))
  await fireEvent.changeText(screen.getByTestId('server'), 'https://books.example')
  await fireEvent.changeText(screen.getByTestId('username'), 'ada')
  await fireEvent.changeText(screen.getByTestId('headers'), 'oops')
  await fireEvent.press(screen.getByTestId('sign-in'))
  expect(await screen.findByText('This line isn\'t a header: oops')).toBeTruthy()
  expect(seen.filter((r) => r.path === '/api/v2/login')).toEqual([])
})
