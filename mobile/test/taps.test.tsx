import { TAP_LAYOUTS, type TapMap } from '@biblionox/api-client'
import { fireEvent, render, screen } from '@testing-library/react-native'
import { useState } from 'react'
import { loadLook, saveLook } from '../src/reader/look'
import { TapSettings } from '../src/reader/TapSettings'

it('starts with the sides, and keeps what is chosen', async () => {
  expect(loadLook().taps).toEqual(TAP_LAYOUTS.sides)
  saveLook({ ...loadLook(), taps: [...TAP_LAYOUTS.onehand] })
  expect(loadLook().taps).toEqual(TAP_LAYOUTS.onehand)
})

it('changes one part of the page', async () => {
  let now: TapMap = []
  function Page() {
    const [taps, setTaps] = useState<TapMap>([...TAP_LAYOUTS.sides])
    now = taps
    return <TapSettings taps={taps} onChange={setTaps} />
  }
  await render(<Page />)
  await fireEvent.press(screen.getByLabelText('Top left: Back'))
  expect(now.slice(0, 4)).toEqual(['menu', 'menu', 'next', 'prev'])
  expect(screen.getByText('My own')).toBeTruthy()
  await fireEvent.press(screen.getByRole('radio', { name: 'Back at the top, on at the bottom' }))
  expect(now).toEqual(TAP_LAYOUTS.updown)
})
