import { act, render, screen, waitFor } from '@testing-library/react-native'
import { useEffect } from 'react'
import { Text } from 'react-native'
import { SessionProvider, useSession, type Session } from '../src/session'

const asked: (string | null)[] = []
let session: Session

beforeEach(() => {
  asked.length = 0
  let n = 0
  global.fetch = jest.fn(async (input: string, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    if (path === '/api/v2/continue') asked.push(new Headers(init?.headers).get('Authorization'))
    const body: Record<string, unknown> = {
      '/api/v2/about': { name: 'Biblionox' },
      '/api/v2/login': { token: `token-${path === '/api/v2/login' ? ++n : n}`, user: { id: 'u1', username: 'ada', role: 'user' } },
      '/api/v2/continue': { works: [] }
    }
    return new Response(JSON.stringify(body[path] ?? {}), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
})

/** Like the home screen: asks the server as soon as someone is signed in. */
function Home() {
  const s = useSession()
  session = s
  const { client, user } = s
  useEffect(() => {
    if (user) void client.continueList()
  }, [client, user])
  return <Text>{user ? `Signed in as ${user.username}` : 'Signed out'}</Text>
}

it('the first screen after signing in already has the sign-in, also the second time', async () => {
  await render(
    <SessionProvider>
      <Home />
    </SessionProvider>
  )
  await act(async () => void (await session.signIn('nas.local:3333', 'ada', 'pw')))
  await screen.findByText('Signed in as ada')
  await waitFor(() => expect(asked).toEqual(['Bearer token-1']))

  await act(async () => session.signOut())
  await screen.findByText('Signed out')
  await act(async () => void (await session.signIn('nas.local:3333', 'ada', 'pw')))
  await screen.findByText('Signed in as ada')
  await waitFor(() => expect(asked).toEqual(['Bearer token-1', 'Bearer token-2']))
})
