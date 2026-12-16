import { BiblionoxClient } from '@biblionox/api-client'
import { checkServer, normaliseServer, signOnCode } from '../src/session'

describe('server address', () => {
  it('adds http:// and drops trailing slashes', () => {
    expect(normaliseServer('books.local:3333/')).toBe('http://books.local:3333')
    expect(normaliseServer(' https://books.example.org/library/ ')).toBe('https://books.example.org/library')
    expect(normaliseServer('HTTP://nas.local')).toBe('http://nas.local')
  })

  const respond = (status: number, body: unknown) => jest.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }))

  it('accepts a Biblionox server', async () => {
    const f = respond(200, { name: 'Biblionox', license: 'AGPL-3.0-only', source: null })
    await expect(checkServer('http://nas.local', f as unknown as typeof fetch)).resolves.toBeUndefined()
    expect(String((f.mock.calls[0] as unknown[])[0])).toBe('http://nas.local/api/v2/about')
  })

  it('names what went wrong', async () => {
    await expect(checkServer('http://nas.local', respond(200, { name: 'Something else' }) as unknown as typeof fetch)).rejects.toThrow("isn't a Biblionox server")
    await expect(checkServer('http://nas.local', respond(404, {}) as unknown as typeof fetch)).rejects.toThrow("isn't a Biblionox server")
    const down = jest.fn(async () => {
      throw new TypeError('Network request failed')
    })
    await expect(checkServer('http://nas.local', down as unknown as typeof fetch)).rejects.toThrow("Couldn't reach")
  })
})

describe('single sign-on', () => {
  it('reads the one-time code the browser brings back', () => {
    expect(signOnCode('biblionox://sign-in?sso=abc-123_x')).toBe('abc-123_x')
  })

  it('shows why the provider refused, and never goes on without a code', () => {
    expect(() => signOnCode('biblionox://sign-in?ssoError=This+account+is+turned+off')).toThrow('turned off')
    expect(() => signOnCode('biblionox://sign-in')).toThrow('too long')
  })
})

describe('an ended session', () => {
  const refused = () => new Response(JSON.stringify({ error: 'Sign in first' }), { status: 401, headers: { 'Content-Type': 'application/json', 'WWW-Authenticate': 'Bearer' } })

  it('signs out when the server refuses the token the client holds', async () => {
    const client = new BiblionoxClient('http://nas.local', 'old', (async () => refused()) as unknown as typeof fetch)
    const signedOut = jest.fn()
    client.onSignedOut = signedOut
    await expect(client.about()).rejects.toThrow()
    expect(signedOut).toHaveBeenCalledTimes(1)
  })

  it('keeps the sign-in when a request sent before the stored token was read comes back refused', async () => {
    let answer: (r: Response) => void = () => undefined
    const client = new BiblionoxClient('http://nas.local', undefined, (() => new Promise<Response>((r) => (answer = r))) as unknown as typeof fetch)
    const signedOut = jest.fn()
    client.onSignedOut = signedOut
    const early = client.about()
    // The app reads the token from secure storage while the first request is out.
    client.setToken('stored')
    answer(refused())
    await expect(early).rejects.toThrow()
    expect(signedOut).not.toHaveBeenCalled()
  })
})
