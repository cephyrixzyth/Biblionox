import { BiblionoxClient } from '@biblionox/api-client'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppContext } from '../src/context'
import { PronunciationEditor } from '../src/readers/PronunciationEditor'

afterEach(cleanup)

it('saves a pronunciation for the series and lets it be removed', async () => {
  const client = new BiblionoxClient('http://test')
  const list = vi.spyOn(client, 'pronunciations').mockResolvedValue({ entries: [{ id: 'p1', term: 'Quay', say: 'key', workId: null, seriesId: null, about: null }], series: [{ id: 's1', name: 'Harbor' }], apply: [] })
  const save = vi.spyOn(client, 'savePronunciation').mockResolvedValue()
  const remove = vi.spyOn(client, 'deletePronunciation').mockResolvedValue()
  render(
    <AppContext.Provider value={{ client, user: { role: 'user' } } as never}>
      <PronunciationEditor workId="w1" serverVoices />
    </AppContext.Provider>
  )
  await screen.findByRole('option', { name: 'The series Harbor' })
  fireEvent.change(screen.getByLabelText('Say'), { target: { value: 'Ada' } })
  fireEvent.change(screen.getByLabelText('as'), { target: { value: 'Ay-da' } })
  fireEvent.change(screen.getByLabelText('For'), { target: { value: 's1' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add' }))
  await waitFor(() => expect(save).toHaveBeenCalledWith({ term: 'Ada', say: 'Ay-da', seriesId: 's1' }))
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
  fireEvent.click(screen.getByRole('button', { name: 'Remove the pronunciation of Quay' }))
  await waitFor(() => expect(remove).toHaveBeenCalledWith('p1'))
})
