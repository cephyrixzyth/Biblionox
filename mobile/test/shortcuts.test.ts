import { actionForIntent } from '../src/shortcuts'
import { appPathFor, featurePath } from '../src/links'
import { registerForPush, unregisterPush } from '../src/push'
import { BiblionoxClient } from '@biblionox/api-client'

jest.mock('expo-constants', () => {
  const actual = jest.requireActual('expo-constants').default
  // A plain copy, so a test can give it an Expo project id.
  return { __esModule: true, default: { ...actual, expoConfig: { ...actual.expoConfig, extra: {} }, easConfig: null } }
})

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { shortcutsXml, FEATURES } = require('../plugins/with-app-actions')

describe('links from the server', () => {
  it('open the matching screen, or the notification list', () => {
    expect(appPathFor('#/work/abc')).toBe('/book/abc')
    expect(appPathFor('#/read/abc/def/find/harbor')).toBe('/book/abc')
    expect(appPathFor('#/requests')).toBe('/requests')
    expect(appPathFor('#/search/sea%20salt')).toBe('/search?q=sea%20salt')
    expect(appPathFor('#/admin')).toBe('/notifications')
    expect(appPathFor(null)).toBe('/')
  })
})

describe('shortcuts', () => {
  it('Siri requests map to app actions', () => {
    expect(actionForIntent('resumeListening', {})).toEqual({ kind: 'resume' })
    expect(actionForIntent('searchLibrary', { query: 'dune' })).toEqual({ kind: 'search', query: 'dune' })
    expect(actionForIntent('searchLibrary', { query: 3 })).toEqual({ kind: 'search', query: undefined })
    expect(actionForIntent('somethingElse', {})).toBeNull()
  })

  it('Google Assistant feature names map to screens', () => {
    expect(featurePath('Resume listening')).toBe('/resume')
    expect(featurePath('offline books')).toBe('/downloads')
    expect(featurePath('alerts')).toBe('/notifications')
    expect(featurePath(undefined)).toBe('/')
  })

  it('the App Actions file declares the deep links the app handles', () => {
    const xml: string = shortcutsXml('biblionox', 'com.biblionox.app', FEATURES)
    expect(xml).toContain('<url-template android:value="biblionox://search{?q}" />')
    expect(xml).toContain('android:data="biblionox://resume"')
    expect(xml).toContain('actions.intent.GET_THING')
  })
})

describe('push registration', () => {
  const calls: { method: string; url: string; body: unknown }[] = []
  const client = new BiblionoxClient('http://server', 'token', (async (url: URL, init: RequestInit) => {
    calls.push({ method: init.method!, url: String(url), body: init.body ? JSON.parse(init.body as string) : null })
    return new Response(init.method === 'DELETE' ? null : JSON.stringify({ id: 'p1' }), { status: init.method === 'DELETE' ? 204 : 201 })
  }) as typeof fetch)

  it('needs an Expo project id', async () => {
    expect(await registerForPush(client)).toBe('unavailable')
    expect(calls).toHaveLength(0)
  })

  it('sends the token to the server, and takes it back on sign-out', async () => {
    require('expo-constants').default.expoConfig.extra = { eas: { projectId: 'p' } }
    expect(await registerForPush(client)).toBe('registered')
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'http://server/api/v2/notifications/phones', body: { token: 'ExponentPushToken[test-token-1234]', name: 'Test phone' } })
    await unregisterPush(client)
    expect(calls[1]).toMatchObject({ method: 'DELETE', body: { token: 'ExponentPushToken[test-token-1234]' } })
  })
})
