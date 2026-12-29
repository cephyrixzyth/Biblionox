import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppContext } from '../src/context'
import { setReaderPrefs } from '../src/lib/prefs'
import { OthersMarks, useOthersMarks } from '../src/readers/OthersMarks'

afterEach(() => {
  cleanup()
  setReaderPrefs({ othersMarks: false })
})
const passages = [{ locator: 'epubcfi(/6/1)', text: 'The sea keeps its own time.', people: ['ada', 'ben'] }]
function Reader({ onGo, onShow }: { onGo: (at: string) => void; onShow: (p: unknown) => void }) {
  const { found, shown } = useOthersMarks('h')
  onShow(shown)
  return <OthersMarks found={found} onGo={onGo} />
}
const show = (client: object, onGo = vi.fn(), onShow = vi.fn()) => {
  render(
    <AppContext.Provider value={{ client } as never}>
      <Reader onGo={onGo} onShow={onShow} />
    </AppContext.Provider>
  )
  return { onGo, onShow }
}

it('lists what others marked once asked, and goes there', async () => {
  const { onGo, onShow } = show({ othersPassages: async () => ({ passages }) })
  expect(screen.queryByText(passages[0].text)).toBeNull()
  fireEvent.click(await screen.findByLabelText('Show passages others marked'))
  fireEvent.click(await screen.findByRole('button', { name: passages[0].text }))
  expect(onGo).toHaveBeenCalledWith('epubcfi(/6/1)')
  expect(screen.getByText('Marked by ada, ben')).toBeTruthy()
  await waitFor(() => expect(onShow).toHaveBeenLastCalledWith(passages))
  fireEvent.click(screen.getByLabelText('Show passages others marked'))
  await waitFor(() => expect(onShow).toHaveBeenLastCalledWith([]))
})

it('stays out of the way when nobody shares any', async () => {
  show({ othersPassages: async () => ({ passages: [] }) })
  await waitFor(() => expect(screen.queryByLabelText('Show passages others marked')).toBeNull())
})
