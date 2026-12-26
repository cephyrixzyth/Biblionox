import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TopicEditor } from '../src/tools/TopicEditor'
import { TopicsPage } from '../src/tools/TopicsPage'

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

it('adds several topics at once and takes one off', async () => {
  const save = vi.fn(async (next: string[]) => next.map((x) => x.trim()))
  render(<TopicEditor topics={['Sea']} all={['Sea', 'Time']} onSave={save} />)
  fireEvent.change(screen.getByRole('combobox', { name: 'Add a topic' }), { target: { value: 'Time, Light' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add' }))
  expect(await screen.findByText('Light')).toBeDefined()
  expect(save).toHaveBeenLastCalledWith(['Sea', 'Time', ' Light'])
  fireEvent.click(screen.getByRole('button', { name: 'Remove the topic Sea' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove the topic Sea' })).toBeNull())
})

it('lists topics and filters the highlights by the one picked', async () => {
  localStorage.setItem('biblionox.token', 'test')
  const asked: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    asked.push(url)
    if (url.endsWith('/annotations/topics')) return new Response(JSON.stringify({ topics: [{ name: 'Sea', count: 2 }] }))
    return new Response(JSON.stringify({ annotations: [{ id: 'a', workId: 'w', workTitle: 'Harbor Signal', kind: 'highlight', text: 'Tides keep time.', topics: ['Sea'] }] }))
  }))
  render(<TopicsPage />)
  expect(await screen.findByText('Tides keep time.')).toBeDefined()
  expect(screen.getByRole('link', { name: 'Harbor Signal' }).getAttribute('href')).toBe('#/work/w')
  fireEvent.click(screen.getByRole('button', { name: 'Sea (2)' }))
  await waitFor(() => expect(asked.at(-1)).toContain('topic=Sea'))
})
