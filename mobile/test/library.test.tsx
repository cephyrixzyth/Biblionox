import { BiblionoxClient } from '@biblionox/api-client'
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native'

const works = jest.fn(async (_: unknown) => ({ total: 1, works: [{ id: 'w1', title: 'The Keeper', contributors: [], formats: ['audiobook', 'physical'], progress: {}, coverUrl: null }] }))
const mockClient = new BiblionoxClient('http://books.test', 'token')
Object.assign(mockClient, { works, libraries: async () => ({ libraries: [{ id: 'l1', name: 'Books' }, { id: 'l2', name: 'Comics' }] }) })
jest.mock('../src/session', () => ({ useSession: () => ({ client: mockClient }) }))

import Library from '../app/(tabs)/library'

const last = () => works.mock.calls.at(-1)?.[0]

it('narrows the library by library and format, sorts it, and says which is chosen', async () => {
  await render(<Library />)
  await waitFor(() => expect(last()).toMatchObject({ sort: 'title', format: undefined, libraryId: undefined }))
  expect(await screen.findByText('Audiobook · Print')).toBeTruthy()
  await fireEvent.press(await screen.findByTestId('library-l2'))
  await fireEvent.press(screen.getByTestId('format-physical'))
  await fireEvent.press(screen.getByTestId('sort-added'))
  await waitFor(() => expect(last()).toMatchObject({ sort: 'added', format: 'physical', libraryId: 'l2' }))
  expect(screen.getByTestId('format-physical').props.accessibilityState.selected).toBe(true)
  expect(screen.getByTestId('format-').props.accessibilityState.selected).toBe(false)
})
