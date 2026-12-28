import { BiblionoxClient, type HomeData, type WorkSummary } from '@biblionox/api-client'
import { color, contrast } from '@biblionox/ui'
import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { ACCENTS, paletteOf, THEMES, USUAL } from '../src/look'
import { kv } from '../src/storage'

const book = (id: string, title: string): WorkSummary =>
  ({ id, title, subtitle: null, sortTitle: null, language: 'en', contributors: [{ id: 'c', name: 'Ada Example', role: 'author' }], series: [], formats: ['ebook'], addedAt: '2026-01-01T00:00:00Z', progress: {} }) as WorkSummary
const home = {
  layout: { order: ['recent', 'time-to-read', 'continue', 'deals-digital', 'want', 'favourites'], hidden: ['want'] },
  rows: [
    { id: 'recent', works: [book('w2', 'New Arrival')] },
    { id: 'time-to-read', works: [book('w1', 'Half Read')] },
    { id: 'want', works: [book('w3', 'Hidden Row Book')] },
    { id: 'favourites', works: [] }
  ]
} as unknown as HomeData

const mockClient = new BiblionoxClient('http://nas.local', 'tok', (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch)
mockClient.continueList = jest.fn(async () => ({ works: [book('w1', 'Half Read')] }))
mockClient.home = jest.fn(async () => home)

jest.mock('../src/session', () => ({
  useSession: () => ({ client: mockClient, ready: true, server: 'http://nas.local', user: { id: 'u1', username: 'reader', role: 'user' } }),
  deviceName: () => 'Biblionox for test'
}))

// The home screen widget needs native code.
jest.mock('../src/widgets/sync', () => ({ syncContinueWidget: jest.fn() }))

/* eslint-disable @typescript-eslint/no-require-imports */
const Home = require('../app/(tabs)/index').default
const Look = require('../app/look').default

describe('Home', () => {
  it('has the rows picked on the web, in that order', async () => {
    await renderRouter({ index: Home }, { initialUrl: '/' })
    expect(await screen.findByText('New Arrival')).toBeTruthy()
    expect(screen.getAllByRole('header').map((h) => h.props.children)).toEqual(['Recently added', 'Continue'])
    expect(screen.queryByText('Hidden Row Book')).toBeNull()
  })

  it('still shows Continue when the server has no rows to give', async () => {
    jest.mocked(mockClient.home).mockRejectedValueOnce(new Error('404'))
    await renderRouter({ index: Home }, { initialUrl: '/' })
    expect(await screen.findByText('Half Read')).toBeTruthy()
  })
})

describe('the look', () => {
  it('is picked, used at once and kept on the phone', async () => {
    await renderRouter({ index: Look }, { initialUrl: '/' })
    fireEvent.press(screen.getByRole('radio', { name: 'Parchment' }))
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Parchment' }).props.accessibilityState.checked).toBe(true))
    expect(screen.getByText('Theme')).toHaveStyle({ color: color.parchment.text })
    fireEvent.press(screen.getByTestId('accent-gold'))
    await waitFor(() => expect(kv.get('look', null)).toEqual({ theme: 'parchment', accent: ACCENTS.gold, titles: true }))
    fireEvent.press(screen.getByTestId('look-reset'))
    await waitFor(() => expect(kv.get('look', null)).toEqual(USUAL))
  })

  it.each(THEMES)('keeps every accent readable in %s', (theme) => {
    for (const accent of Object.values(ACCENTS)) {
      const p = paletteOf({ ...USUAL, theme, accent }, false)
      expect(contrast(p.accent, p.bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(p.accent, p.surface)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(p.accentText, p.accent)).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('follows the phone until a theme is picked', () => {
    expect(paletteOf(USUAL, true)).toBe(color.dark)
    expect(paletteOf(USUAL, false)).toBe(color.light)
  })
})
