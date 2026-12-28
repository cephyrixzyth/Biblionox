import type { PodcastShow } from '@biblionox/api-client'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppContext, type AppState } from '../src/context'
import { byFolder, ShowMine, ShowRules } from '../src/podcasts/ShowMine'

afterEach(cleanup)
const show = (title: string, mine?: Partial<PodcastShow['mine']>) => ({ id: title, title, mine: { folder: null, priority: false, oldestFirst: false, ...mine } }) as PodcastShow
const within = (client: object, ui: React.ReactNode) => render(<AppContext.Provider value={{ client } as unknown as AppState}>{ui}</AppContext.Provider>)

it('groups shows by folder, priority ones first, loose ones last', () => {
  const groups = byFolder([show('A'), show('B', { folder: 'Sea' }), show('C', { folder: 'Sea', priority: true }), show('D', { folder: 'Art' })])
  expect(groups.map((g) => [g.folder, g.shows.map((s) => s.title)])).toEqual([['Art', ['D']], ['Sea', ['C', 'B']], [null, ['A']]])
})

it('saves the folder, priority and order', async () => {
  const savePodcastMine = vi.fn(async (_id: string, m: object) => m)
  const onSaved = vi.fn()
  within({ savePodcastMine }, <ShowMine show={show('A')} folders={['Sea']} onSaved={onSaved} />)
  fireEvent.change(screen.getByLabelText('Folder'), { target: { value: 'Sea' } })
  fireEvent.click(screen.getByLabelText('List the oldest episode first'))
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(onSaved).toHaveBeenCalled())
  expect(savePodcastMine).toHaveBeenCalledWith('A', { folder: 'Sea', priority: false, oldestFirst: true })
})

it('turns typed words into rules', () => {
  const onChange = vi.fn()
  render(<ShowRules rules={{ exclude: ['trailer'] }} onChange={onChange} />)
  const exclude = screen.getByLabelText('No titles with any of these') as HTMLInputElement
  expect(exclude.value).toBe('trailer')
  fireEvent.change(exclude, { target: { value: 'trailer, best of,' } })
  expect(onChange).toHaveBeenLastCalledWith({ exclude: ['trailer', 'best of'] })
  // What was typed stays as typed, so a comma can be followed by the next word.
  expect(exclude.value).toBe('trailer, best of,')
})
